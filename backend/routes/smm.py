"""Endpoint SMM Panel (IndoSMM): katalog real-time, pemesanan, status, ringkasan saldo; dan admin."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

import smm
from auth import CurrentUser, admin_perm, get_current_user, maintenance_guard
from config import get_settings
from database import get_db
from middleware import AppError, client_ip, ok, rate_limit
from models import Order, Product
from schemas import SmmOrderIn, SmmSettingsIn
from services import audit, put_setting, ser_order

router = APIRouter(prefix="/api/smm", tags=["smm"], dependencies=[Depends(maintenance_guard)])
admin_router = APIRouter(prefix="/api/admin/smm", tags=["admin"])


def _status_payload(db: Session) -> dict:
    st, cfg = smm.sync_state(db), smm.smm_settings(db)
    _, total = smm.list_services(db, None, None, 1, 1, "default") if smm.configured() else ([], 0)
    return {"configured": smm.configured(), "enabled": bool(cfg.get("enabled", True)), "total_services": total,
            "last_sync_at": st.get("last_sync_at"), "sync_minutes": cfg["sync_minutes"],
            "last_error": st.get("last_error") if smm.configured() else None, "provider": smm.PROVIDER_NAME}


@router.get("/status")
def smm_status(db: Session = Depends(get_db)):
    if smm.configured():
        smm.maybe_sync(db)
    return ok(_status_payload(db))


@router.get("/categories")
def smm_categories(db: Session = Depends(get_db)):
    if not smm.configured():
        return ok([], configured=False)
    smm.maybe_sync(db)
    return ok(smm.categories(db), configured=True)


@router.get("/services")
def smm_services(q: str | None = Query(None, max_length=100), category: str | None = Query(None, max_length=300),
                 page: int = Query(1, ge=1, le=10000), per_page: int = Query(30, ge=1, le=100),
                 sort: str = Query("default", pattern="^(default|price_asc|price_desc|id)$"),
                 platform: str | None = Query(None, max_length=30, pattern="^[a-z]+$"),
                 db: Session = Depends(get_db)):
    if not smm.configured():
        # Tanpa INDOSMM_API_KEY di environment: tidak ada layanan yang ditampilkan
        return ok([], configured=False, total=0, page=page, per_page=per_page, pages=0)
    smm.maybe_sync(db)
    items, total = smm.list_services(db, (q or "").strip() or None, category or None, page, per_page, sort,
                                     platform or None)
    st = smm.sync_state(db)
    return ok(items, configured=True, total=total, page=page, per_page=per_page,
              pages=(total + per_page - 1) // per_page, last_sync_at=st.get("last_sync_at"))


@router.get("/services/{service_id}")
def smm_service(service_id: str, db: Session = Depends(get_db)):
    if not smm.configured():
        raise AppError("SMM_NOT_CONFIGURED", "Layanan SMM belum aktif", 503)
    s = smm.get_service(db, service_id[:64])
    if not s or not s.is_active:
        raise AppError("NOT_FOUND", "Layanan tidak ditemukan", 404)
    return ok(smm.ser_service(s, float(smm.smm_settings(db)["markup_percent"])))


@router.post("/order", status_code=201)
def smm_order(body: SmmOrderIn, request: Request, cu: CurrentUser = Depends(get_current_user),
              db: Session = Depends(get_db)):
    if "orders.create" not in cu.permissions:
        raise AppError("FORBIDDEN", "Akun Anda tidak diizinkan membuat pesanan", 403)
    rate_limit(db, f"smm-order:{cu.id}", 20, 60)
    o = smm.create_smm_order(db, cu.id, body.service_id, body.link, body.quantity, body.comments,
                             body.idempotency_key)
    return ok(ser_order(o))


@router.get("/orders")
def my_smm_orders(limit: int = Query(20, ge=1, le=100), cu: CurrentUser = Depends(get_current_user),
                  db: Session = Depends(get_db)):
    anchor = db.scalar(select(Product.id).where(Product.slug == smm.ANCHOR_SLUG))
    if not anchor:
        return ok([])
    rows = list(db.scalars(select(Order).where(Order.user_id == cu.id, Order.product_id == anchor)
                           .order_by(Order.created_at.desc()).limit(limit)))
    return ok([ser_order(o) for o in rows])


@router.post("/orders/refresh")
def refresh_my_orders(request: Request, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    """Perbarui status pesanan SMM aktif milik user langsung dari IndoSMM."""
    rate_limit(db, f"smm-refresh:{cu.id}", 12, 60)
    rows = list(db.scalars(select(Order).where(Order.user_id == cu.id, Order.status.in_(("PENDING", "PROCESSING")))
                           .limit(200)))
    n = smm.refresh_orders(db, rows)
    return ok({"checked": n, "summary": smm.user_summary(db, cu.id)})


@router.get("/summary")
def summary(cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    """Saldo akun & total belanja real-time (dipolling frontend)."""
    return ok(smm.user_summary(db, cu.id))


@router.get("/provider-summary")
def provider_summary(db: Session = Depends(get_db), cu: CurrentUser = Depends(get_current_user)):
    """Saldo, total belanja, dan pesanan aktif akun IndoSMM secara real-time (data di-cache singkat di server)."""
    rate_limit(db, f"smm-pv:{cu.id}", 30, 60)
    return ok(smm.provider_summary(db))


# ================================================================== admin
@admin_router.get("")
def admin_smm(db: Session = Depends(get_db), _: CurrentUser = Depends(admin_perm("providers.manage"))):
    data = {**_status_payload(db), "settings": smm.smm_settings(db), "balance": None, "balance_error": None,
            "api_url": get_settings().indosmm_api_url, "key_env": get_settings().indosmm_key_env}
    if smm.configured():
        try:
            b = smm.IndoSmmClient().balance()
            data["balance"] = {"amount": float(smm._to_dec(b.get("balance"))), "currency": b.get("currency") or "IDR"}
        except smm.IndoSmmError as exc:
            data["balance_error"] = str(exc)
        data["categories"] = len(smm.categories(db))
    return ok(data)


@admin_router.patch("")
def admin_smm_settings(body: SmmSettingsIn, request: Request, db: Session = Depends(get_db),
                       cu: CurrentUser = Depends(admin_perm("providers.manage"))):
    cur = smm.smm_settings(db)
    cur.update(body.model_dump(exclude_none=True))
    put_setting(db, "smm", cur, cu.id)
    audit(db, cu.id, "smm.settings", "system", "smm", cur, client_ip(request))
    db.commit()
    return ok(cur)


@admin_router.post("/sync")
def admin_smm_sync(request: Request, db: Session = Depends(get_db),
                   cu: CurrentUser = Depends(admin_perm("providers.manage"))):
    if not smm.configured():
        raise AppError("SMM_NOT_CONFIGURED", "Isi environment variable INDOSMM_API_KEY terlebih dahulu", 409)
    try:
        res = smm.sync_services(db, force=True)
    except smm.IndoSmmError as exc:
        raise AppError("PROVIDER_ERROR", str(exc), 502)
    if res.get("reason") == "in_progress":
        raise AppError("SYNC_IN_PROGRESS", "Sinkronisasi sedang berjalan, coba lagi sebentar", 409)
    audit(db, cu.id, "smm.sync", "provider", smm.PROVIDER_NAME, {"count": res.get("count")}, client_ip(request))
    db.commit()
    return ok(res)


@admin_router.post("/orders/refresh")
def admin_refresh(db: Session = Depends(get_db), _: CurrentUser = Depends(admin_perm("orders.manage"))):
    anchor = db.scalar(select(Product.id).where(Product.slug == smm.ANCHOR_SLUG))
    rows = list(db.scalars(select(Order).where(Order.product_id == anchor, Order.status.in_(("PENDING", "PROCESSING")))
                           .limit(500))) if anchor else []
    return ok({"checked": smm.refresh_orders(db, rows)})
