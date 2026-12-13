"""Klien Open API BuatQris (https://api.buatqris.site) untuk Top Up Saldo.

Semua panggilan hanya dari backend. Kredensial dari environment variable Vercel:
  BUATQRIS_ACCOUNT_ID       account_id dari dasbor → Open API → Kredensial API (wajib)
  BUATQRIS_SECRET_TOKEN     secret_token (sk_live_...) (wajib)
  BUATQRIS_SIGNING_SECRET   Signing Secret webhook dari dasbor → Open API (wajib untuk kredit otomatis)
  BUATQRIS_TEST             "1" = mode sandbox (tanpa uang asli). Default 0
  BUATQRIS_QRIS_METHOD      opsional: qris_one | qris_two | qris_three | qris_four
  BUATQRIS_FEE_BY           "user" (biaya admin dipotong dari saldo merchant, default) | "buyer"
  TOPUP_MIN / TOPUP_MAX     batas nominal top up (default 10000 / 5000000)
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import os

import httpx

log = logging.getLogger("ayaka")

BASE_URL = "https://api.buatqris.site"
GATEWAY = "buatqris"


class BuatQrisError(Exception):
    def __init__(self, message: str, retry_after: int | None = None):
        super().__init__(message)
        self.message = message
        self.retry_after = retry_after


def _env(name: str, default: str = "") -> str:
    return os.getenv(name, default).strip()


def configured() -> bool:
    return bool(_env("BUATQRIS_ACCOUNT_ID") and len(_env("BUATQRIS_SECRET_TOKEN")) >= 20)


def is_test() -> bool:
    return _env("BUATQRIS_TEST").lower() in {"1", "true", "yes", "test"}


def limits() -> tuple[int, int]:
    try:
        lo, hi = int(_env("TOPUP_MIN", "10000")), int(_env("TOPUP_MAX", "5000000"))
    except ValueError:
        lo, hi = 10000, 5000000
    return max(lo, 1000), min(max(hi, lo), 5000000)


def _call(action: str, **params) -> dict:
    data = {"action": action, "account_id": _env("BUATQRIS_ACCOUNT_ID"),
            "secret_token": _env("BUATQRIS_SECRET_TOKEN"),
            **{k: v for k, v in params.items() if v not in (None, "")}}
    try:
        r = httpx.post(BASE_URL, data=data, timeout=20,
                       headers={"X-App-Name": "AYAKA STORE", "X-App-Version": "1.0", "Accept": "application/json"})
    except httpx.HTTPError as exc:
        log.warning("BuatQris %s gagal terhubung: %s", action, exc)
        raise BuatQrisError("Payment gateway tidak dapat dihubungi. Coba lagi sebentar.") from exc
    try:
        body = r.json()
    except ValueError:
        raise BuatQrisError(f"Respons payment gateway tidak valid (HTTP {r.status_code})")
    if r.status_code == 429 or body.get("error") == "rate_limited":
        raise BuatQrisError(body.get("message") or "Terlalu sering cek status", int(body.get("retry_after") or 20))
    if not body.get("success"):
        raise BuatQrisError(body.get("message") or "Permintaan ke payment gateway ditolak")
    return body.get("data") or {}


def create_qris(amount: int, description: str, callback_url: str | None = None) -> dict:
    fee_by = _env("BUATQRIS_FEE_BY", "user").lower()
    return _call("api_create_qris", amount=str(int(amount)), description=description[:100],
                 qris_method=_env("BUATQRIS_QRIS_METHOD") or None,
                 fee_by=fee_by if fee_by in {"user", "buyer"} else "user",
                 callback_url=callback_url, test="1" if is_test() else None,
                 app_name="AYAKA STORE", app_url=callback_url)


def check_status(transaction_id: str) -> dict:
    return _call("api_check_status", transaction_id=transaction_id)


def verify_signature(body: bytes, signature: str) -> bool:
    secret = _env("BUATQRIS_SIGNING_SECRET")
    if not secret:
        log.warning("BUATQRIS_SIGNING_SECRET belum diisi — webhook ditolak")
        return False
    calc = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(calc, signature or "")
