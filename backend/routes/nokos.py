"""Endpoint Nokos (nomor virtual OTP, REXYZ): katalog, pembelian, status/OTP, aksi; dan admin."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

import nokos
from auth import CurrentUser, admin_perm, get_current_user, maintenance_guard
from database import get_db
from middleware import AppError, client_ip, ok, rate_limit
from models import Order, Product
from schemas import NokosActionIn, NokosOrderIn, NokosSettingsIn
from services import audit, put_setting

router = APIRouter(prefix="/api/nokos", tags=["nokos"], dependencies=[Depends(maintenance_guard)])
admin_router = APIRouter(prefix="/api/admin/nokos", tags=["admin"])


def _ready(db: Session) -> dict:
    if not nokos.configured():
        raise AppError("NOKOS_NOT_CONFIGURED", "Layanan nokos belum aktif", 503)
    cfg = nokos.nokos_settings(db)
    if not cfg.get("enabled", True):
        raise AppError("NOKOS_DISABLED", "Layanan nokos sedang dinonaktifkan admin", 503)
    return cfg


def _server(cfg: dict, server: int) -> int:
    """Validasi tier pelanggan lalu kembalikan nomor server REXYZ yang dipakai."""
    if server not in cfg["servers"]:
        raise AppError("VALIDATION_ERROR", "Server tidak tersedia", 422)
    return nokos.rx_server(cfg, server)


def _id(v: str, field: str) -> str:
    if not nokos.is_valid_id(v):
        raise AppError("VALIDATION_ERROR", f"{field} tidak valid", 422)
    return v


def _provider(fn, *a, retry: bool = False, **kw):
    import time
    try:
        return fn(*a, **kw)
    except nokos.RexyzError as exc:
        if exc.status == 429 and retry:
            wait = nokos._retry_secs(exc.retry_after, 2.0)
            if wait <= 4:  # sekali coba ulang bila jeda singkat
                time.sleep(wait)
                return _provider(fn, *a, retry=False, **kw)
        if exc.status == 429:
            raise AppError("PROVIDER_BUSY", "Server nokos sedang sibuk. Coba lagi dalam beberapa detik.", 429,
                           headers={"Retry-After": str(int(nokos._retry_secs(exc.retry_after, 5)))})
        raise AppError("PROVIDER_ERROR", str(exc), 502)


@router.get("/status")
def status(db: Session = Depends(get_db)):
    cfg = nokos.nokos_settings(db)
    return ok({"configured": nokos.configured(), "enabled": bool(cfg.get("enabled", True)),
               "servers": nokos.tiers_public(cfg)})


@router.get("/countries")
def countries(server: int = Query(1, ge=1, le=3), db: Session = Depends(get_db)):
    cfg = _ready(db)
    return ok(_provider(nokos.countries, _server(cfg, server)))


@router.get("/services")
def services(country_id: str, server: int = Query(1, ge=1, le=3), db: Session = Depends(get_db)):
    cfg = _ready(db)
    return ok(_provider(nokos.services, _server(cfg, server), _id(country_id, "Negara")))


@router.get("/catalog-all")
def catalog_all(response: Response, server: int = Query(1, ge=1, le=3), db: Session = Depends(get_db)):
    """Semua layanan dari semua negara + negara yang menyediakannya (dicache di DB & browser)."""
    cfg = _ready(db)
    data = nokos.service_index_public(_provider(nokos.service_index, db, _server(cfg, server)))
    response.headers["Cache-Control"] = ("private, max-age=300"
                                         if data["complete"] else "no-store")
    return ok(data)


@router.get("/products")
def products(country_id: str, service_id: str, server: int = Query(1, ge=1, le=3), db: Session = Depends(get_db)):
    cfg = _ready(db)
    data = _provider(nokos.products, _server(cfg, server), _id(country_id, "Negara"), _id(service_id, "Layanan"),
                     float(cfg["markup_percent"]), retry=True)
    data["products"] = [{k: v for k, v in p.items() if not k.startswith("_")} for p in data["products"]]
    return ok(data)


@router.post("/order", status_code=201)
def create(body: NokosOrderIn, request: Request, cu: CurrentUser = Depends(get_current_user),
           db: Session = Depends(get_db)):
    if "orders.create" not in cu.permissions:
        raise AppError("FORBIDDEN", "Akun tidak memiliki izin membuat pesanan", 403)
    rate_limit(db, f"nokos-order:{cu.id}", 10, 60)
    o = nokos.create_order(db, cu.id, body.server, _id(body.country_id, "Negara"), _id(body.service_id, "Layanan"),
                           _id(body.product_id, "Produk"), _id(body.operator_id, "Operator") if body.operator_id else None,
                           body.expected_price, body.idempotency_key)
    return ok(nokos.ser(o))


def _mine(db: Session, cu: CurrentUser, oid: str) -> Order:
    try:
        uid = uuid.UUID(oid)
    except ValueError:
        raise AppError("NOT_FOUND", "Pesanan tidak ditemukan", 404)
    anchor = db.scalar(select(Product.id).where(Product.slug == nokos.ANCHOR_SLUG))
    o = db.get(Order, uid)
    if not o or o.user_id != cu.id or o.product_id != anchor:
        raise AppError("NOT_FOUND", "Pesanan tidak ditemukan", 404)
    return o


@router.get("/orders")
def my_orders(limit: int = Query(20, ge=1, le=100), cu: CurrentUser = Depends(get_current_user),
              db: Session = Depends(get_db)):
    anchor = db.scalar(select(Product.id).where(Product.slug == nokos.ANCHOR_SLUG))
    if not anchor:
        return ok([])
    rows = list(db.scalars(select(Order).where(Order.user_id == cu.id, Order.product_id == anchor)
                           .order_by(Order.created_at.desc()).limit(limit)))
    return ok([nokos.ser(o) for o in rows])


@router.get("/orders/{oid}")
def one(oid: str, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    o = _mine(db, cu, oid)
    rate_limit(db, f"nokos-poll:{cu.id}", 40, 60)
    return ok(nokos.ser(nokos.refresh(db, o)))


@router.post("/orders/{oid}/action")
def action(oid: str, body: NokosActionIn, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    o = _mine(db, cu, oid)
    rate_limit(db, f"nokos-act:{cu.id}", 20, 60)
    return ok(nokos.ser(nokos.do_action(db, o, body.action)))


# ================================================================== admin
@admin_router.get("")
def admin_get(db: Session = Depends(get_db), _: CurrentUser = Depends(admin_perm("providers.manage"))):
    data = {"configured": nokos.configured(), "settings": nokos.nokos_settings(db), "api_url": nokos.api_url(),
            "key_env": nokos.KEY_ENV, "balance": None, "balance_error": None}
    if nokos.configured():
        try:
            data["balance"] = float(nokos._to_dec(nokos.RexyzClient().balance().get("balance")))
        except nokos.RexyzError as exc:
            data["balance_error"] = str(exc)
    return ok(data)


@admin_router.patch("")
def admin_patch(body: NokosSettingsIn, request: Request, db: Session = Depends(get_db),
                cu: CurrentUser = Depends(admin_perm("providers.manage"))):
    cur = nokos.nokos_settings(db)
    cur.update(body.model_dump(exclude_none=True))
    put_setting(db, "nokos", cur, cu.id)
    audit(db, cu.id, "nokos.settings", "system", "nokos", cur, client_ip(request))
    db.commit()
    return ok(nokos.nokos_settings(db))


@admin_router.get("/raw")
def admin_raw(server: int = Query(1, ge=1, le=9), country_id: str | None = None, service_id: str | None = None,
              db: Session = Depends(get_db), _: CurrentUser = Depends(admin_perm("providers.manage"))):
    """Diagnosis: struktur mentah respons /catalog REXYZ (server = nomor server REXYZ, bukan tier)."""
    if not nokos.configured():
        raise AppError("NOKOS_NOT_CONFIGURED", "Layanan nokos belum aktif", 503)
    return ok(_provider(nokos.raw_summary, server, _id(country_id, "Negara") if country_id else None,
                        _id(service_id, "Layanan") if service_id else None))
