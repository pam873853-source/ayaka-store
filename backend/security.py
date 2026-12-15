"""Primitif keamanan: Argon2 password hashing, JWT, token acak, hash SHA-256, sanitasi."""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import string
import uuid
from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

from config import get_settings

_ph = PasswordHasher(time_cost=3, memory_cost=64 * 1024, parallelism=2)
_ALPHABET = string.ascii_letters + string.digits

ACCESS_COOKIE = "ayaka_at"
REFRESH_COOKIE = "ayaka_rt"
STASH_COOKIE = "ayaka_rt_prev"  # sesi pelanggan yang disimpan saat masuk mode admin
CSRF_COOKIE = "ayaka_csrf"


def hash_password(password: str) -> str:
    return _ph.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _ph.verify(password_hash, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def needs_rehash(password_hash: str) -> bool:
    try:
        return _ph.check_needs_rehash(password_hash)
    except InvalidHashError:
        return True


# Hash dummy agar waktu respons login sama walau user tidak ditemukan (anti user-enumeration).
DUMMY_HASH = _ph.hash(secrets.token_urlsafe(16))


def sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def random_token(nbytes: int = 32) -> str:
    return secrets.token_urlsafe(nbytes)


def random_base62(length: int) -> str:
    return "".join(secrets.choice(_ALPHABET) for _ in range(length))


def constant_time_eq(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())


def hash_ip(ip: str) -> str:
    salt = get_settings().ip_hash_salt or get_settings().jwt_secret
    return hashlib.sha256((salt + ip).encode()).hexdigest()


# ------------------------------------------------------------------ JWT
def create_access_token(user_id: uuid.UUID, session_id: uuid.UUID, roles: list[str]) -> str:
    s = get_settings()
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id), "sid": str(session_id), "roles": roles, "typ": "access",
        "iss": s.jwt_issuer, "iat": now, "nbf": now, "exp": now + timedelta(minutes=s.access_ttl_minutes),
        "jti": secrets.token_hex(8),
    }
    return jwt.encode(payload, s.jwt_secret, algorithm="HS256")


def decode_access_token(token: str) -> dict | None:
    s = get_settings()
    try:
        data = jwt.decode(token, s.jwt_secret, algorithms=["HS256"], issuer=s.jwt_issuer,
                          options={"require": ["exp", "sub", "sid", "iss"]})
    except jwt.PyJWTError:
        return None
    return data if data.get("typ") == "access" else None


# ------------------------------------------------------------------ validasi
USERNAME_RE = re.compile(r"^[A-Za-z0-9_.]{3,30}$")


def password_problems(pw: str) -> str | None:
    if len(pw) < 8:
        return "Password minimal 8 karakter"
    if len(pw) > 128:
        return "Password maksimal 128 karakter"
    if not re.search(r"[A-Za-z]", pw) or not re.search(r"\d", pw):
        return "Password harus mengandung huruf dan angka"
    return None


def clean_text(value: str | None, max_len: int) -> str | None:
    """Normalisasi teks bebas: buang karakter kontrol & batasi panjang.
    Output di-escape di frontend (textContent) sehingga aman dari XSS."""
    if value is None:
        return None
    v = "".join(ch for ch in value if ch == "\n" or ch.isprintable()).strip()
    return v[:max_len] or None
