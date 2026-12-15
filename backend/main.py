"""AYAKA STORE — aplikasi FastAPI (entrypoint lokal & Vercel Python Function)."""
from __future__ import annotations

import logging
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from fastapi import FastAPI  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402

from api_keys import api_usage_logger  # noqa: E402
from config import get_settings  # noqa: E402
from middleware import RequestContextMiddleware, install_error_handlers, ok  # noqa: E402
from routes import admin, ai, auth, catalog, discounts as discount_routes, me, nokos as nokos_routes, public, public_v1, ratings as rating_routes, smm as smm_routes, system, topup  # noqa: E402

logging.basicConfig(level=logging.INFO)
settings = get_settings()

from contextlib import asynccontextmanager  # noqa: E402


@asynccontextmanager
async def lifespan(_: FastAPI):
    try:
        from services import ensure_order_payment_columns
        ensure_order_payment_columns()
    except Exception as exc:  # jangan gagalkan startup; kolom juga ada di schema.sql
        logging.getLogger("ayaka").warning("Migrasi kolom pembayaran gagal: %s", exc)
    try:
        import discounts
        discounts.ensure_tables()
    except Exception as exc:
        logging.getLogger("ayaka").warning("Tabel kode diskon gagal dibuat: %s", exc)
    try:
        import ratings
        ratings.ensure_tables()
    except Exception as exc:
        logging.getLogger("ayaka").warning("Tabel rating gagal dibuat: %s", exc)
    try:
        from seed import ensure_extra_products
        logging.getLogger("ayaka").info(ensure_extra_products())
    except Exception as exc:  # jangan gagalkan startup
        logging.getLogger("ayaka").warning("Produk tambahan gagal ditambahkan: %s", exc)
    try:
        from seed import bootstrap_admin
        logging.getLogger("ayaka").info(bootstrap_admin())
    except Exception as exc:  # jangan gagalkan startup karena bootstrap
        logging.getLogger("ayaka").warning("Bootstrap admin gagal: %s", exc)
    yield


app = FastAPI(title="AYAKA STORE API", version="1.0.0", docs_url="/api/docs", redoc_url=None,
              openapi_url="/api/openapi.json", lifespan=lifespan)

app.middleware("http")(api_usage_logger)
app.add_middleware(RequestContextMiddleware)
if settings.cors_origins:
    app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_credentials=True,
                       allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
                       allow_headers=["Content-Type", "X-CSRF-Token", "Authorization", "X-API-Key", "X-Request-ID"],
                       expose_headers=["X-Request-ID", "Retry-After"], max_age=600)
install_error_handlers(app)

for r in (system, public, auth, catalog, me, topup, ai, admin, public_v1, smm_routes, nokos_routes):
    app.include_router(r.router)
app.include_router(topup.webhook_router)
app.include_router(smm_routes.admin_router)
app.include_router(nokos_routes.admin_router)
app.include_router(discount_routes.router)
app.include_router(discount_routes.admin_router)
app.include_router(rating_routes.router)


@app.get("/api/health")
def health():
    return ok({"status": "ok"})


if settings.serve_frontend:  # hanya untuk development lokal
    from fastapi.staticfiles import StaticFiles

    CSP = "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://github.com https://accounts.google.com; object-src 'none'"

    @app.middleware("http")
    async def static_security_headers(request, call_next):
        resp = await call_next(request)
        if not request.url.path.startswith("/api/"):
            resp.headers.setdefault("Content-Security-Policy", CSP)
            resp.headers.setdefault("X-Frame-Options", "DENY")
        return resp

    front = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "frontend")
    sdk_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "sdk")
    app.mount("/sdk", StaticFiles(directory=sdk_dir), name="sdk")
    app.mount("/", StaticFiles(directory=front, html=True), name="frontend")
