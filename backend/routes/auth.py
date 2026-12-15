"""Autentikasi: register, login, logout, refresh token, sesi, ganti password."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from auth import (CurrentUser, clear_auth_cookies, find_user_by_login, get_current_user, issue_session,
                  _cookie_kwargs, permission_codes, role_names, rotate_session)
from database import get_db
from middleware import AppError, client_ip, ok, rate_limit
from models import Role, User, UserProfile, UserRole, UserSession, UserSetting
from schemas import ChangePasswordIn, LoginIn, RegisterIn
from security import (CSRF_COOKIE, DUMMY_HASH, REFRESH_COOKIE, STASH_COOKIE, hash_password, needs_rehash, sha256_hex,
                      verify_password)
from human import verify_turnstile
from services import audit, notify

router = APIRouter(prefix="/api/auth", tags=["auth"])

MAX_FAILED = 5
LOCK_MINUTES = 15


def me_payload(user: User, csrf: str | None = None) -> dict:
    p, st = user.profile, user.settings
    return {
        "user": {
            "id": str(user.id), "username": user.username, "email": user.email,
            "full_name": p.full_name if p else None, "avatar_url": p.avatar_url if p else None,
            "phone": p.phone if p else None, "bio": p.bio if p else None,
            "balance": float(user.balance), "roles": role_names(user), "permissions": sorted(permission_codes(user)),
            "must_change_password": user.must_change_password, "created_at": user.created_at,
            "email_verified": user.email_verified_at is not None,
        },
        "settings": {"theme": st.theme if st else "system", "sidebar_collapsed": st.sidebar_collapsed if st else False,
                     "notify_order_email": st.notify_order_email if st else True},
        "csrf_token": csrf,
    }


@router.post("/register", status_code=201)
def register(body: RegisterIn, request: Request, response: Response, db: Session = Depends(get_db)):
    ip = client_ip(request)
    rate_limit(db, f"register:{ip}", 5, 3600)
    verify_turnstile(body.turnstile_token, request)
    if db.scalar(select(User.id).where(User.username == body.username)):
        raise AppError("USERNAME_TAKEN", "Username sudah digunakan", 409, details=[{"field": "username", "message": "Sudah digunakan"}])
    if db.scalar(select(User.id).where(User.email == body.email)):
        raise AppError("EMAIL_TAKEN", "Email sudah terdaftar", 409, details=[{"field": "email", "message": "Sudah terdaftar"}])
    user = User(username=body.username, email=body.email, password_hash=hash_password(body.password))
    db.add(user)
    db.flush()
    db.add(UserProfile(user_id=user.id, full_name=body.full_name))
    db.add(UserSetting(user_id=user.id))
    role = db.scalar(select(Role).where(Role.name == "customer"))
    db.add(UserRole(user_id=user.id, role_id=role.id))
    notify(db, user.id, "Selamat datang di AYAKA STORE", "Akun Anda berhasil dibuat.")
    db.flush()
    db.refresh(user)
    csrf = issue_session(db, user, request, response)
    user.last_login_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(user)
    return ok(me_payload(user, csrf))


@router.post("/login")
def login(body: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    ip = client_ip(request)
    rate_limit(db, f"login-ip:{ip}", 20, 300)
    rate_limit(db, f"login-id:{body.login.lower()}", 10, 300)
    verify_turnstile(body.turnstile_token, request)
    from seed import ensure_admin_on_login  # admin awal dibuat otomatis saat login pertama (tanpa email)
    user = ensure_admin_on_login(db, body.login, body.password) or find_user_by_login(db, body.login)
    now = datetime.now(timezone.utc)
    if not user:
        verify_password(DUMMY_HASH, body.password)
        raise AppError("INVALID_CREDENTIALS", "Username atau password salah", 401)
    if user.locked_until and user.locked_until > now:
        raise AppError("ACCOUNT_LOCKED", "Terlalu banyak percobaan gagal. Coba lagi dalam 15 menit.", 423)
    if not verify_password(user.password_hash, body.password):
        user.failed_login_count += 1
        if user.failed_login_count >= MAX_FAILED:
            user.locked_until, user.failed_login_count = now + timedelta(minutes=LOCK_MINUTES), 0
        db.commit()
        raise AppError("INVALID_CREDENTIALS", "Username atau password salah", 401)
    if not user.is_active:
        raise AppError("ACCOUNT_DISABLED", "Akun Anda dinonaktifkan. Hubungi admin.", 403)
    if needs_rehash(user.password_hash):
        user.password_hash = hash_password(body.password)
    user.failed_login_count, user.locked_until, user.last_login_at = 0, None, now
    prev = _valid_session(db, request.cookies.get(REFRESH_COOKIE)) if body.stash_current else None
    csrf = issue_session(db, user, request, response)
    if "admin" in role_names(user):
        audit(db, user.id, "admin.login", "user", user.id, ip=ip)
        if prev and prev.user_id != user.id:
            # Simpan sesi pelanggan agar bisa dipulihkan saat keluar dari mode admin
            secs = int((prev.expires_at - now).total_seconds())
            response.set_cookie(STASH_COOKIE, request.cookies.get(REFRESH_COOKIE), httponly=True, path="/api/auth",
                                max_age=max(60, secs), **_cookie_kwargs())
    db.commit()
    db.refresh(user)
    return ok(me_payload(user, csrf))


@router.post("/refresh")
def refresh(request: Request, response: Response, db: Session = Depends(get_db)):
    raw = request.cookies.get(REFRESH_COOKIE)
    if not raw:
        raise AppError("UNAUTHORIZED", "Refresh token tidak ada", 401)
    rate_limit(db, f"refresh:{client_ip(request)}", 60, 60)
    sess = db.scalar(select(UserSession).where(UserSession.refresh_token_hash == sha256_hex(raw)))
    now = datetime.now(timezone.utc)
    if not sess or sess.revoked_at or sess.expires_at <= now:
        clear_auth_cookies(response)
        raise AppError("UNAUTHORIZED", "Sesi berakhir. Silakan login kembali.", 401)
    user = db.get(User, sess.user_id)
    if not user or not user.is_active:
        raise AppError("UNAUTHORIZED", "Akun tidak aktif", 401)
    csrf = rotate_session(db, sess, user, response)
    db.commit()
    return ok(me_payload(user, csrf))


def _valid_session(db: Session, raw: str | None) -> UserSession | None:
    if not raw:
        return None
    sess = db.scalar(select(UserSession).where(UserSession.refresh_token_hash == sha256_hex(raw)))
    if not sess or sess.revoked_at or sess.expires_at <= datetime.now(timezone.utc):
        return None
    return sess


@router.post("/logout")
def logout(request: Request, response: Response, restore: bool = False, db: Session = Depends(get_db)):
    raw = request.cookies.get(REFRESH_COOKIE)
    if raw:
        sess = db.scalar(select(UserSession).where(UserSession.refresh_token_hash == sha256_hex(raw)))
        if sess and not sess.revoked_at:
            sess.revoked_at = datetime.now(timezone.utc)
    stash = request.cookies.get(STASH_COOKIE)
    response.delete_cookie(STASH_COOKIE, path="/api/auth", **_cookie_kwargs())
    if restore and stash:
        prev = _valid_session(db, stash)
        user = db.get(User, prev.user_id) if prev else None
        if prev and user and user.is_active:
            csrf = rotate_session(db, prev, user, response)
            db.commit()
            db.refresh(user)
            return ok({**me_payload(user, csrf), "restored": True})
    db.commit()
    clear_auth_cookies(response)
    return ok({"logged_out": True})


@router.get("/me")
def me(request: Request, cu: CurrentUser = Depends(get_current_user)):
    return ok(me_payload(cu.user, request.cookies.get(CSRF_COOKIE)))


@router.post("/change-password")
def change_password(body: ChangePasswordIn, request: Request, response: Response,
                    cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    rate_limit(db, f"chpw:{cu.id}", 10, 900)
    user = db.get(User, cu.id)
    if not verify_password(user.password_hash, body.current_password):
        raise AppError("INVALID_CREDENTIALS", "Password saat ini salah", 400,
                       details=[{"field": "current_password", "message": "Salah"}])
    if verify_password(user.password_hash, body.new_password):
        raise AppError("VALIDATION_ERROR", "Password baru harus berbeda dari password lama", 422)
    user.password_hash = hash_password(body.new_password)
    user.must_change_password = False
    # Cabut semua sesi lain
    now = datetime.now(timezone.utc)
    for s in db.scalars(select(UserSession).where(UserSession.user_id == user.id, UserSession.revoked_at.is_(None),
                                                   UserSession.id != cu.session.id)):
        s.revoked_at = now
    csrf = rotate_session(db, cu.session, user, response)
    audit(db, user.id, "user.password_changed", "user", user.id, ip=client_ip(request))
    db.commit()
    return ok(me_payload(user, csrf))


@router.get("/sessions")
def sessions(cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(UserSession).where(UserSession.user_id == cu.id, UserSession.revoked_at.is_(None),
                                                UserSession.expires_at > datetime.now(timezone.utc))
                      .order_by(UserSession.last_seen_at.desc()))
    return ok([{"id": str(s.id), "user_agent": s.user_agent, "ip_address": str(s.ip_address) if s.ip_address else None,
                "created_at": s.created_at, "last_seen_at": s.last_seen_at, "current": s.id == cu.session.id} for s in rows])


@router.delete("/sessions/{session_id}")
def revoke_session(session_id: uuid.UUID, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    s = db.get(UserSession, session_id)
    if not s or s.user_id != cu.id:
        raise AppError("NOT_FOUND", "Sesi tidak ditemukan", 404)
    s.revoked_at = datetime.now(timezone.utc)
    db.commit()
    return ok({"revoked": True})
