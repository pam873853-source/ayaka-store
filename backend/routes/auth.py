"""Autentikasi: register, login, logout, refresh token, sesi, ganti password, lupa password (kode via email)."""
from __future__ import annotations

import hmac
import logging
import secrets
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from auth import (CurrentUser, clear_auth_cookies, find_user_by_login, get_current_user, issue_session,
                  permission_codes, role_names, rotate_session)
from database import get_db
from middleware import AppError, client_ip, ok, rate_limit
from models import Role, User, UserProfile, UserRole, UserSession, UserSetting
from schemas import ChangePasswordIn, ForgotPasswordIn, LoginIn, RegisterIn, ResetPasswordIn
from security import (CSRF_COOKIE, DUMMY_HASH, REFRESH_COOKIE, hash_password, needs_rehash, sha256_hex,
                      verify_password)
from human import verify_turnstile
from mailer import email_configured, reset_code_email, send_email
from services import audit, notify

router = APIRouter(prefix="/api/auth", tags=["auth"])

MAX_FAILED = 5
LOCK_MINUTES = 15
RESET_CODE_MINUTES = 15
RESET_MAX_ATTEMPTS = 5
log = logging.getLogger("ayaka")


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
    csrf = issue_session(db, user, request, response)
    if "admin" in role_names(user):
        audit(db, user.id, "admin.login", "user", user.id, ip=ip)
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


@router.post("/logout")
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    raw = request.cookies.get(REFRESH_COOKIE)
    if raw:
        sess = db.scalar(select(UserSession).where(UserSession.refresh_token_hash == sha256_hex(raw)))
        if sess and not sess.revoked_at:
            sess.revoked_at = datetime.now(timezone.utc)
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


# ------------------------------------------------------------------ lupa password (kode 6 digit via Resend)
PASSWORD_RESETS_DDL = """CREATE TABLE IF NOT EXISTS password_resets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash   varchar(64) NOT NULL,
  attempts    integer NOT NULL DEFAULT 0,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_password_resets_user ON password_resets (user_id, created_at DESC)"""
_resets_ready = False


def _ensure_resets_table() -> None:
    global _resets_ready
    if _resets_ready:
        return
    from database import engine
    with engine.begin() as conn:
        for stmt in [x.strip() for x in PASSWORD_RESETS_DDL.split(";") if x.strip()]:
            conn.execute(text(stmt))
    _resets_ready = True


def _code_hash(user_id, code: str) -> str:
    return sha256_hex(f"pwreset:{user_id}:{code}")


def _user_by_email(db: Session, email: str) -> User | None:
    return db.scalar(select(User).where(func.lower(User.email) == email.lower()))


@router.post("/forgot-password")
def forgot_password(body: ForgotPasswordIn, request: Request, db: Session = Depends(get_db)):
    """Kirim kode reset ke email. Respons selalu sama agar tidak bisa dipakai menebak email terdaftar."""
    ip = client_ip(request)
    rate_limit(db, f"forgot-ip:{ip}", 10, 3600)
    rate_limit(db, f"forgot-email:{body.email}", 3, 900)
    if not email_configured():
        raise AppError("EMAIL_NOT_CONFIGURED", "Pengiriman email belum dikonfigurasi admin. Hubungi admin untuk reset password.", 503)
    _ensure_resets_table()
    user = _user_by_email(db, body.email)
    if user and user.is_active:
        now = datetime.now(timezone.utc)
        # Kode lama yang belum dipakai dinonaktifkan
        db.execute(text("UPDATE password_resets SET used_at = :n WHERE user_id = :u AND used_at IS NULL"),
                   {"n": now, "u": user.id})
        code = f"{secrets.randbelow(1_000_000):06d}"
        db.execute(text("INSERT INTO password_resets (user_id, code_hash, expires_at) VALUES (:u, :h, :e)"),
                   {"u": user.id, "h": _code_hash(user.id, code), "e": now + timedelta(minutes=RESET_CODE_MINUTES)})
        db.commit()
        name = (user.profile.full_name if user.profile else None) or user.username
        if not send_email(user.email, "Kode Reset Password AYAKA STORE", reset_code_email(name, code, RESET_CODE_MINUTES)):
            raise AppError("EMAIL_FAILED", "Email kode reset gagal dikirim. Coba lagi beberapa saat lagi.", 502)
    return ok({"sent": True, "expires_in_minutes": RESET_CODE_MINUTES,
               "message": "Jika email terdaftar, kode reset sudah dikirim. Periksa kotak masuk atau folder spam."})


@router.post("/reset-password")
def reset_password(body: ResetPasswordIn, request: Request, db: Session = Depends(get_db)):
    ip = client_ip(request)
    rate_limit(db, f"reset-ip:{ip}", 20, 900)
    _ensure_resets_table()
    invalid = AppError("INVALID_CODE", "Kode salah atau sudah kedaluwarsa. Minta kode baru.", 400,
                       details=[{"field": "code", "message": "Kode salah atau kedaluwarsa"}])
    user = _user_by_email(db, body.email)
    if not user or not user.is_active:
        raise invalid
    now = datetime.now(timezone.utc)
    row = db.execute(text("""SELECT id, code_hash, attempts FROM password_resets
                             WHERE user_id = :u AND used_at IS NULL AND expires_at > :n
                             ORDER BY created_at DESC LIMIT 1 FOR UPDATE"""), {"u": user.id, "n": now}).first()
    if not row:
        raise invalid
    if not hmac.compare_digest(row.code_hash, _code_hash(user.id, body.code)):
        attempts = row.attempts + 1
        db.execute(text("UPDATE password_resets SET attempts = :a, used_at = CASE WHEN :a >= :m THEN :n ELSE used_at END WHERE id = :i"),
                   {"a": attempts, "m": RESET_MAX_ATTEMPTS, "n": now, "i": row.id})
        db.commit()
        raise invalid
    user.password_hash = hash_password(body.new_password)
    user.must_change_password = False
    user.failed_login_count, user.locked_until = 0, None
    if user.email_verified_at is None:
        user.email_verified_at = now  # kode diterima di email = email terbukti milik pengguna
    db.execute(text("UPDATE password_resets SET used_at = :n WHERE id = :i"), {"n": now, "i": row.id})
    for s in db.scalars(select(UserSession).where(UserSession.user_id == user.id, UserSession.revoked_at.is_(None))):
        s.revoked_at = now  # keluarkan semua perangkat
    notify(db, user.id, "Password diganti", "Password akun Anda berhasil direset lewat kode email.")
    audit(db, user.id, "user.password_reset", "user", user.id, ip=ip)
    db.commit()
    return ok({"reset": True})
