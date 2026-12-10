"""Manajemen API Key AYAKA STORE.

- Format: ayaka_live_<32 karakter base62> (≈190 bit entropi, dibuat dengan modul `secrets`).
- Hanya hash SHA-256 yang disimpan; plaintext ditampilkan SATU kali saat dibuat.
- Autentikasi: `Authorization: Bearer <key>` atau `X-API-Key: <key>`.
"""
from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import datetime, timezone

from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from database import SessionLocal, get_db
from middleware import AppError, client_ip, rate_limit
from models import ApiKey, ApiUsageLog, User
from security import random_base62, sha256_hex

KEY_PREFIX = "ayaka_live_"
ALL_SCOPES = ["services:read", "orders:read", "orders:write", "balance:read"]


def generate_key() -> tuple[str, str, str]:
    """Mengembalikan (plaintext, prefix_tampilan, sha256_hash)."""
    plain = KEY_PREFIX + random_base62(32)
    return plain, plain[: len(KEY_PREFIX) + 6], sha256_hex(plain)


def create_api_key(db: Session, user: User, name: str, scopes: list[str], rate: int) -> tuple[ApiKey, str]:
    plain, prefix, digest = generate_key()
    key = ApiKey(user_id=user.id, name=name, key_prefix=prefix, key_hash=digest,
                 scopes=[s for s in scopes if s in ALL_SCOPES] or ALL_SCOPES, rate_limit_per_minute=rate)
    db.add(key)
    db.flush()
    return key, plain


def serialize_key(k: ApiKey, include_owner: bool = False) -> dict:
    d = {"id": str(k.id), "name": k.name, "prefix": k.key_prefix, "masked": k.key_prefix + "•" * 20,
         "scopes": k.scopes, "rate_limit_per_minute": k.rate_limit_per_minute, "status": k.status,
         "created_at": k.created_at, "last_used_at": k.last_used_at, "revoked_at": k.revoked_at}
    if include_owner:
        d["owner"] = {"id": str(k.user_id), "username": k.user.username}
    return d


def _extract(request: Request) -> str | None:
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return (request.headers.get("x-api-key") or "").strip() or None


@dataclass
class ApiPrincipal:
    key: ApiKey
    user: User

    def require(self, scope: str) -> None:
        if scope not in self.key.scopes:
            raise AppError("INSUFFICIENT_SCOPE", f"API key tidak memiliki scope '{scope}'", 403)


def get_api_principal(request: Request, db: Session = Depends(get_db)) -> ApiPrincipal:
    raw = _extract(request)
    if not raw or not raw.startswith(KEY_PREFIX) or len(raw) > 80:
        raise AppError("INVALID_API_KEY", "API key tidak ada atau formatnya salah", 401)
    key = db.scalar(select(ApiKey).where(ApiKey.key_hash == sha256_hex(raw)))
    if not key or key.status != "ACTIVE":
        raise AppError("INVALID_API_KEY", "API key tidak valid atau sudah dicabut", 401)
    if not key.user.is_active:
        raise AppError("ACCOUNT_DISABLED", "Akun pemilik API key dinonaktifkan", 403)
    request.state.api_key_id = key.id
    rate_limit(db, f"apikey:{key.id}", key.rate_limit_per_minute, 60)
    key.last_used_at = datetime.now(timezone.utc)
    key.last_used_ip = client_ip(request)
    db.commit()
    return ApiPrincipal(key=key, user=key.user)


async def api_usage_logger(request: Request, call_next):
    """Middleware pencatat setiap request ke /api/v1/* ke tabel api_usage_logs."""
    if not request.url.path.startswith("/api/v1/"):
        return await call_next(request)
    started = time.perf_counter()
    response = await call_next(request)
    key_id = getattr(request.state, "api_key_id", None)
    try:
        with SessionLocal() as db:
            db.add(ApiUsageLog(api_key_id=key_id, request_id=getattr(request.state, "request_id", None),
                               method=request.method, path=request.url.path[:500], status_code=response.status_code,
                               duration_ms=int((time.perf_counter() - started) * 1000), ip_address=client_ip(request)))
            db.commit()
    except Exception:  # logging tidak boleh menggagalkan request
        pass
    return response
