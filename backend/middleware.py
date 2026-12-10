"""Middleware: request ID, format respons standar, error handler, security header,
pemeriksaan Origin (CSRF lapis kedua), dan rate limiter berbasis PostgreSQL."""
from __future__ import annotations

import logging
import random
import secrets
import time
from contextvars import ContextVar
from datetime import datetime, timezone
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.orm import Session
from starlette.middleware.base import BaseHTTPMiddleware

from config import get_settings

log = logging.getLogger("ayaka")
request_id_ctx: ContextVar[str] = ContextVar("request_id", default="-")


# ------------------------------------------------------------------ respons standar
def ok(data: Any = None, **meta: Any) -> dict:
    return {"success": True, "data": data if data is not None else {}, "meta": {"request_id": request_id_ctx.get(), **meta}}


def error_body(code: str, message: str, details: Any = None) -> dict:
    err: dict = {"code": code, "message": message}
    if details is not None:
        err["details"] = details
    return {"success": False, "error": err, "meta": {"request_id": request_id_ctx.get()}}


class AppError(Exception):
    """Error domain aplikasi yang dipetakan ke format error standar."""

    def __init__(self, code: str, message: str, status: int = 400, details: Any = None, headers: dict | None = None):
        super().__init__(message)
        self.code, self.message, self.status, self.details, self.headers = code, message, status, details, headers


_HTTP_CODES = {400: "BAD_REQUEST", 401: "UNAUTHORIZED", 403: "FORBIDDEN", 404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED",
               409: "CONFLICT", 413: "PAYLOAD_TOO_LARGE", 415: "UNSUPPORTED_MEDIA_TYPE", 422: "VALIDATION_ERROR",
               429: "RATE_LIMITED", 503: "SERVICE_UNAVAILABLE"}


def _field_errors(exc: RequestValidationError) -> list[dict]:
    out = []
    for e in exc.errors():
        loc = ".".join(str(x) for x in e.get("loc", []) if x not in ("body", "query", "path"))
        msg = str(e.get("msg", "Tidak valid")).replace("Value error, ", "")
        out.append({"field": loc, "message": msg})
    return out


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(_: Request, exc: AppError):
        return JSONResponse(error_body(exc.code, exc.message, exc.details), status_code=exc.status, headers=exc.headers)

    @app.exception_handler(HTTPException)
    async def _http_error(_: Request, exc: HTTPException):
        code = _HTTP_CODES.get(exc.status_code, "ERROR")
        msg = exc.detail if isinstance(exc.detail, str) else "Permintaan tidak dapat diproses"
        if exc.status_code == 404 and msg == "Not Found":
            msg = "Endpoint tidak ditemukan"
        if exc.status_code == 405:
            msg = "Metode HTTP tidak diizinkan"
        return JSONResponse(error_body(code, msg), status_code=exc.status_code)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_: Request, exc: RequestValidationError):
        return JSONResponse(error_body("VALIDATION_ERROR", "Data yang dikirim tidak valid", _field_errors(exc)), status_code=422)

    @app.exception_handler(Exception)
    async def _unhandled(_: Request, exc: Exception):
        log.exception("Unhandled error [%s]", request_id_ctx.get())
        return JSONResponse(error_body("INTERNAL_ERROR", "Terjadi kesalahan pada server"), status_code=500)


# ------------------------------------------------------------------ middleware HTTP
class RequestContextMiddleware(BaseHTTPMiddleware):
    SAFE = {"GET", "HEAD", "OPTIONS"}

    async def dispatch(self, request: Request, call_next):
        rid = request.headers.get("x-request-id") or ("req_" + secrets.token_hex(8))
        rid = rid[:40]
        token = request_id_ctx.set(rid)
        request.state.request_id = rid
        request.state.started = time.perf_counter()
        try:
            # CSRF lapis kedua: request mutasi yang membawa cookie harus berasal dari origin terdaftar.
            if request.method not in self.SAFE and request.cookies and not request.url.path.startswith("/api/v1/"):
                origin = (request.headers.get("origin") or "").rstrip("/")
                allowed = set(get_settings().cors_origins)
                own = f"{request.url.scheme}://{request.url.netloc}"
                if origin and origin != own and origin not in allowed:
                    return JSONResponse(error_body("CSRF_FAILED", "Origin permintaan tidak diizinkan"), status_code=403)
            from human import gate_required  # import lokal: hindari import melingkar
            if gate_required(request):
                return JSONResponse(error_body("HUMAN_VERIFICATION_REQUIRED",
                                               "Selesaikan verifikasi keamanan Cloudflare terlebih dahulu"),
                                    status_code=403)
            try:
                response = await call_next(request)
            except Exception:
                log.exception("Unhandled error [%s]", rid)
                response = JSONResponse(error_body("INTERNAL_ERROR", "Terjadi kesalahan pada server"), status_code=500)
        finally:
            request_id_ctx.reset(token)
        response.headers["X-Request-ID"] = rid
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        if get_settings().cookie_secure:
            response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        return response


# ------------------------------------------------------------------ rate limiting
def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    real = request.headers.get("x-real-ip")
    if real:
        return real.strip()
    return request.client.host if request.client else "0.0.0.0"


def rate_limit(db: Session, bucket: str, limit: int, window_seconds: int = 60) -> None:
    """Fixed-window counter di PostgreSQL agar konsisten di semua instance serverless."""
    now = datetime.now(timezone.utc)
    window = int(now.timestamp()) // window_seconds * window_seconds
    window_start = datetime.fromtimestamp(window, tz=timezone.utc)
    hits = db.execute(
        text("""INSERT INTO rate_limits (bucket, window_start, hits) VALUES (:b, :w, 1)
                ON CONFLICT (bucket, window_start) DO UPDATE SET hits = rate_limits.hits + 1
                RETURNING hits"""),
        {"b": bucket[:160], "w": window_start},
    ).scalar_one()
    if random.random() < 0.01:
        db.execute(text("DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'"))
    db.commit()
    if hits > limit:
        retry = window + window_seconds - int(now.timestamp())
        raise AppError("RATE_LIMITED", "Terlalu banyak permintaan. Coba lagi sebentar lagi.", 429,
                       headers={"Retry-After": str(max(retry, 1))})
