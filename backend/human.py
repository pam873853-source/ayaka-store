"""Cloudflare Turnstile: verifikasi manusia sebelum membuka website dan saat login/daftar.

- Token widget diverifikasi di server ke https://challenges.cloudflare.com/turnstile/v0/siteverify.
- Setelah lolos gerbang, server memasang cookie HttpOnly `ayaka_hv` (JWT bertanda tangan, berlaku
  HUMAN_VERIFICATION_TTL_HOURS jam). Seluruh endpoint /api (kecuali daftar pengecualian) menolak request
  tanpa cookie ini → verifikasi tidak bisa dilewati hanya dengan menyembunyikan overlay di frontend.
- Bila TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY belum diisi, fitur ini nonaktif (tidak diklaim aktif).
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

import httpx
import jwt
from fastapi import Request, Response

from config import get_settings
from middleware import AppError, client_ip

log = logging.getLogger("ayaka")
HV_COOKIE = "ayaka_hv"
SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify"

# Endpoint yang tetap bisa diakses sebelum verifikasi
EXEMPT_PREFIXES = ("/api/v1/", "/api/public/config", "/api/human/", "/api/health", "/api/media/",
                   "/api/docs", "/api/openapi.json", "/api/topup/callback/")


def verify_turnstile(token: str | None, request: Request, action: str | None = None) -> None:
    """Melempar AppError bila token Turnstile tidak valid. No-op bila Turnstile belum dikonfigurasi."""
    s = get_settings()
    if not s.turnstile_enabled:
        return
    if not token or len(token) > 2048:
        raise AppError("TURNSTILE_REQUIRED", "Selesaikan verifikasi keamanan Cloudflare terlebih dahulu", 400)
    try:
        r = httpx.post(SITEVERIFY, data={"secret": s.turnstile_secret_key, "response": token,
                                         "remoteip": client_ip(request)}, timeout=10)
        data = r.json()
    except (httpx.HTTPError, ValueError) as exc:
        log.warning("Turnstile siteverify gagal: %s", exc)
        raise AppError("TURNSTILE_UNAVAILABLE", "Layanan verifikasi Cloudflare tidak dapat dihubungi. Coba lagi.", 503)
    if not data.get("success"):
        raise AppError("TURNSTILE_FAILED", "Verifikasi keamanan gagal atau kedaluwarsa. Silakan ulangi.", 400,
                       details=data.get("error-codes"))
    if action and data.get("action") and data.get("action") != action:
        raise AppError("TURNSTILE_FAILED", "Verifikasi keamanan tidak cocok. Silakan ulangi.", 400)


def issue_human_cookie(response: Response) -> datetime:
    s = get_settings()
    exp = datetime.now(timezone.utc) + timedelta(hours=s.human_ttl_hours)
    token = jwt.encode({"typ": "hv", "iss": s.jwt_issuer, "exp": exp}, s.jwt_secret, algorithm="HS256")
    response.set_cookie(HV_COOKIE, token, httponly=True, secure=s.cookie_secure, samesite=s.cookie_samesite,
                        domain=s.cookie_domain, path="/", max_age=s.human_ttl_hours * 3600)
    return exp


def is_human(request: Request) -> bool:
    s = get_settings()
    if not s.turnstile_enabled:
        return True
    tok = request.cookies.get(HV_COOKIE)
    if not tok:
        return False
    try:
        data = jwt.decode(tok, s.jwt_secret, algorithms=["HS256"], issuer=s.jwt_issuer)
    except jwt.PyJWTError:
        return False
    return data.get("typ") == "hv"


def gate_required(request: Request) -> bool:
    """True bila request /api ini harus ditolak karena belum lolos verifikasi."""
    path = request.url.path
    if not path.startswith("/api/") or request.method == "OPTIONS":
        return False
    if any(path.startswith(p) for p in EXEMPT_PREFIXES):
        return False
    # Integrasi server-to-server memakai API key, bukan browser
    if request.headers.get("x-api-key") or (request.headers.get("authorization") or "").startswith("Bearer ayaka_"):
        return False
    return not is_human(request)
