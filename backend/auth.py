"""Dependency autentikasi & otorisasi (RBAC), manajemen sesi, dan cookie."""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from fastapi import Depends, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from config import get_settings
from database import get_db
from middleware import AppError, client_ip
from models import User, UserSession
from security import (ACCESS_COOKIE, CSRF_COOKIE, REFRESH_COOKIE, constant_time_eq, create_access_token,
                      decode_access_token, random_token, sha256_hex)

UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}


@dataclass
class CurrentUser:
    user: User
    session: UserSession
    roles: list[str]
    permissions: set[str]

    @property
    def id(self) -> uuid.UUID:
        return self.user.id

    @property
    def is_admin(self) -> bool:
        return "admin" in self.roles


def role_names(user: User) -> list[str]:
    return sorted(r.name for r in user.roles)


def permission_codes(user: User) -> set[str]:
    return {p.code for r in user.roles for p in r.permissions}


# ------------------------------------------------------------------ cookie
def _cookie_kwargs() -> dict:
    s = get_settings()
    return {"secure": s.cookie_secure, "samesite": s.cookie_samesite, "domain": s.cookie_domain}


def set_auth_cookies(response: Response, access: str, refresh: str, csrf: str) -> None:
    s = get_settings()
    kw = _cookie_kwargs()
    response.set_cookie(ACCESS_COOKIE, access, httponly=True, path="/api", max_age=s.access_ttl_minutes * 60, **kw)
    response.set_cookie(REFRESH_COOKIE, refresh, httponly=True, path="/api/auth", max_age=s.refresh_ttl_days * 86400, **kw)
    # Cookie CSRF tidak HttpOnly (double-submit); nilainya juga dikirim di body respons
    response.set_cookie(CSRF_COOKIE, csrf, httponly=False, path="/", max_age=s.refresh_ttl_days * 86400, **kw)


def clear_auth_cookies(response: Response) -> None:
    kw = _cookie_kwargs()
    response.delete_cookie(ACCESS_COOKIE, path="/api", **kw)
    response.delete_cookie(REFRESH_COOKIE, path="/api/auth", **kw)
    response.delete_cookie(CSRF_COOKIE, path="/", **kw)


def issue_session(db: Session, user: User, request: Request, response: Response) -> str:
    """Membuat sesi baru (refresh token disimpan sebagai hash) dan memasang cookie. Mengembalikan CSRF token."""
    s = get_settings()
    refresh = random_token(48)
    sess = UserSession(
        user_id=user.id, refresh_token_hash=sha256_hex(refresh),
        user_agent=(request.headers.get("user-agent") or "")[:400], ip_address=client_ip(request),
        expires_at=datetime.now(timezone.utc) + timedelta(days=s.refresh_ttl_days),
    )
    db.add(sess)
    db.flush()
    csrf = random_token(24)
    set_auth_cookies(response, create_access_token(user.id, sess.id, role_names(user)), refresh, csrf)
    return csrf


def rotate_session(db: Session, sess: UserSession, user: User, response: Response) -> str:
    refresh = random_token(48)
    sess.refresh_token_hash = sha256_hex(refresh)
    sess.last_seen_at = datetime.now(timezone.utc)
    csrf = random_token(24)
    set_auth_cookies(response, create_access_token(user.id, sess.id, role_names(user)), refresh, csrf)
    return csrf


# ------------------------------------------------------------------ dependency
def _verify_csrf(request: Request) -> None:
    if request.method in UNSAFE:
        cookie = request.cookies.get(CSRF_COOKIE, "")
        header = request.headers.get("x-csrf-token", "")
        if not cookie or not header or not constant_time_eq(cookie, header):
            raise AppError("CSRF_FAILED", "Token CSRF tidak valid. Muat ulang halaman.", 403)


def _resolve(request: Request, db: Session) -> CurrentUser | None:
    token = request.cookies.get(ACCESS_COOKIE)
    if not token:
        return None
    claims = decode_access_token(token)
    if not claims:
        return None
    try:
        sid, uid = uuid.UUID(claims["sid"]), uuid.UUID(claims["sub"])
    except (ValueError, KeyError):
        return None
    # Sesi diperiksa ke database pada setiap request terproteksi (bisa dicabut kapan saja).
    sess = db.get(UserSession, sid)
    now = datetime.now(timezone.utc)
    if not sess or sess.user_id != uid or sess.revoked_at is not None or sess.expires_at <= now:
        return None
    user = db.get(User, uid)
    if not user or not user.is_active:
        return None
    if (now - sess.last_seen_at).total_seconds() > 300:
        sess.last_seen_at = now
        db.commit()
    return CurrentUser(user=user, session=sess, roles=role_names(user), permissions=permission_codes(user))


def get_optional_user(request: Request, db: Session = Depends(get_db)) -> CurrentUser | None:
    cu = _resolve(request, db)
    request.state.current_user = cu
    return cu


def get_current_user(request: Request, db: Session = Depends(get_db)) -> CurrentUser:
    cu = _resolve(request, db)
    if cu is None:
        raise AppError("UNAUTHORIZED", "Sesi tidak valid atau telah berakhir. Silakan login.", 401)
    _verify_csrf(request)
    request.state.current_user = cu
    return cu


def require_permission(code: str):
    def _dep(cu: CurrentUser = Depends(get_current_user)) -> CurrentUser:
        if code not in cu.permissions:
            raise AppError("FORBIDDEN", "Anda tidak memiliki akses untuk tindakan ini", 403)
        return cu
    return _dep


def require_admin(request: Request, cu: CurrentUser = Depends(get_current_user)) -> CurrentUser:
    if "admin.access" not in cu.permissions:
        raise AppError("FORBIDDEN", "Akses khusus admin", 403)
    if cu.user.must_change_password and not request.url.path.endswith("/change-password"):
        raise AppError("PASSWORD_CHANGE_REQUIRED", "Ganti password awal admin terlebih dahulu", 403)
    return cu


def admin_perm(code: str):
    def _dep(cu: CurrentUser = Depends(require_admin)) -> CurrentUser:
        if code not in cu.permissions:
            raise AppError("FORBIDDEN", "Anda tidak memiliki izin: " + code, 403)
        return cu
    return _dep


def find_user_by_login(db: Session, login: str) -> User | None:
    login = " ".join(login.split())  # rapikan spasi ganda, mis. "OLPI  STORE"
    return db.scalar(select(User).where((User.username == login) | (User.email == login)))


def maintenance_guard(request: Request, db: Session = Depends(get_db)) -> None:
    """Dipasang di router pelanggan: saat maintenance ON, hanya admin yang boleh lewat."""
    from services import maintenance_state  # hindari import melingkar
    if not maintenance_state(db)["enabled"]:
        return
    cu = _resolve(request, db)
    if cu and cu.is_admin:
        return
    raise AppError("MAINTENANCE", "Sistem sedang dalam maintenance. Silakan coba lagi nanti.", 503)
