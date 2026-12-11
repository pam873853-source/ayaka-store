"""REST API publik AYAKA STORE v1 untuk integrasi reseller (PHP SDK, dsb.).
Autentikasi: `Authorization: Bearer ayaka_live_...` atau `X-API-Key: ayaka_live_...`."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from api_keys import ApiPrincipal, get_api_principal
from auth import maintenance_guard
from database import get_db
from middleware import AppError, ok
from models import Order, Product, ProductPackage
from schemas import ApiOrderIn
from services import create_order, effective_max_qty, ser_order, sync_provider_order

router = APIRouter(prefix="/api/v1", tags=["public-api"], dependencies=[Depends(maintenance_guard)])


def _ser_service(pkg: ProductPackage) -> dict:
    p = pkg.product
    return {"id": str(pkg.id), "name": f"{p.name} — {pkg.name}", "product": p.name, "product_slug": p.slug,
            "category": p.category.slug, "pricing_mode": pkg.pricing_mode, "price": float(pkg.price),
            "min": pkg.min_qty, "max": effective_max_qty(pkg), "duration": pkg.duration_label,
            "stock": (pkg.stock.quantity if pkg.stock else 0) if p.track_stock else None,
            "fields": p.input_fields, "description": pkg.description}


def _services_query():
    return (select(ProductPackage).join(Product, Product.id == ProductPackage.product_id)
            .where(Product.status == "AVAILABLE", ProductPackage.is_active.is_(True))
            .order_by(Product.sort_order, ProductPackage.sort_order))


@router.get("/services")
def services(category: str | None = Query(None, pattern="^(app-premium|game-topup|smm-panel)$"),
             pr: ApiPrincipal = Depends(get_api_principal), db: Session = Depends(get_db)):
    pr.require("services:read")
    rows = [p for p in db.scalars(_services_query()).unique() if not category or p.product.category.slug == category]
    return ok([_ser_service(p) for p in rows], count=len(rows))


@router.get("/services/{service_id}")
def service(service_id: uuid.UUID, pr: ApiPrincipal = Depends(get_api_principal), db: Session = Depends(get_db)):
    pr.require("services:read")
    pkg = db.scalar(_services_query().where(ProductPackage.id == service_id))
    if not pkg:
        raise AppError("SERVICE_NOT_FOUND", "Layanan tidak ditemukan atau tidak tersedia", 404)
    return ok(_ser_service(pkg))


@router.get("/balance")
def balance(pr: ApiPrincipal = Depends(get_api_principal)):
    pr.require("balance:read")
    return ok({"balance": float(pr.user.balance), "currency": "IDR"})


@router.post("/order", status_code=201)
def order(body: ApiOrderIn, pr: ApiPrincipal = Depends(get_api_principal), db: Session = Depends(get_db)):
    pr.require("orders:write")
    target = dict(body.target)
    if body.link and "link" not in target:
        target["link"] = body.link
    o = create_order(db, pr.user.id, body.service, body.quantity, target, None, "API", pr.key.id, body.idempotency_key)
    return ok(ser_order(o))


@router.get("/order/{order_id}")
def get_order(order_id: str, pr: ApiPrincipal = Depends(get_api_principal), db: Session = Depends(get_db)):
    pr.require("orders:read")
    try:
        cond = Order.id == uuid.UUID(order_id)
    except ValueError:
        cond = Order.order_number == order_id.upper()
    o = db.scalar(select(Order).where(cond, Order.user_id == pr.user.id))
    if not o:
        raise AppError("ORDER_NOT_FOUND", "Pesanan tidak ditemukan", 404)
    if o.provider_order and o.status == "PROCESSING":
        try:
            o = sync_provider_order(db, o)
        except AppError:
            pass
    return ok(ser_order(o))


@router.get("/orders")
def orders(status: str | None = Query(None, pattern="^(PENDING|PROCESSING|SUCCESS|FAILED|CANCELLED)$"),
           page: int = Query(1, ge=1), per_page: int = Query(20, ge=1, le=100),
           pr: ApiPrincipal = Depends(get_api_principal), db: Session = Depends(get_db)):
    pr.require("orders:read")
    q = select(Order).where(Order.user_id == pr.user.id)
    if status:
        q = q.where(Order.status == status)
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    rows = db.scalars(q.order_by(Order.created_at.desc()).offset((page - 1) * per_page).limit(per_page)).unique()
    return ok([ser_order(o) for o in rows], page=page, per_page=per_page, total=total)
