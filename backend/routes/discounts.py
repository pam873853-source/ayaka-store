"""Endpoint kode diskon / redeem code.

Pelanggan : POST /api/discounts/redeem, GET /api/discounts/mine, POST /api/discounts/preview
Admin     : GET/POST /api/admin/discounts, PATCH/DELETE /api/admin/discounts/{id}, GET .../{id}/redemptions
"""
from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import Field
from sqlalchemy.orm import Session

import discounts
from auth import CurrentUser, admin_perm, get_current_user, maintenance_guard, require_admin
from database import get_db
from middleware import AppError, client_ip, ok, rate_limit
from models import ProductPackage
from schemas import Strict
from security import clean_text
from services import audit, compute_total, effective_max_qty

router = APIRouter(prefix="/api/discounts", tags=["discounts"], dependencies=[Depends(maintenance_guard)])
admin_router = APIRouter(prefix="/api/admin/discounts", tags=["admin"], dependencies=[Depends(require_admin)])


class RedeemIn(Strict):
    code: str = Field(min_length=3, max_length=40)


class PreviewIn(Strict):
    code: str = Field(min_length=3, max_length=40)
    package_id: uuid.UUID
    quantity: int = Field(default=1, ge=1, le=10_000_000)


class GenerateIn(Strict):
    count: int = Field(default=1, ge=1, le=200)
    kind: Literal["PERCENT", "FIXED"] = "PERCENT"
    value: Decimal = Field(gt=0, le=100_000_000)
    max_discount: Decimal | None = Field(default=None, gt=0, le=100_000_000)
    min_purchase: Decimal = Field(default=Decimal(0), ge=0, le=100_000_000)
    max_uses: int | None = Field(default=1, ge=1, le=1_000_000)
    per_user_limit: int = Field(default=1, ge=1, le=1000)
    category_slug: str | None = Field(default=None, max_length=60, pattern=r"^[a-z0-9-]+$")
    expires_at: datetime | None = None
    note: str | None = Field(default=None, max_length=200)
    custom_code: str | None = Field(default=None, max_length=40)


class TogglePatch(Strict):
    is_active: bool


@router.post("/redeem")
def redeem(body: RedeemIn, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    rate_limit(db, f"redeem:{cu.id}", 10, 60)   # cegah tebak-tebakan kode
    return ok(discounts.claim(db, body.code, cu.id))


@router.get("/mine")
def mine(cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    return ok(discounts.my_vouchers(db, cu.id))


@router.post("/preview")
def preview(body: PreviewIn, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    rate_limit(db, f"redeem-preview:{cu.id}", 30, 60)
    pkg = db.get(ProductPackage, body.package_id)
    if not pkg or not pkg.is_active:
        raise AppError("PACKAGE_NOT_FOUND", "Paket tidak ditemukan", 404)
    if not (pkg.min_qty <= body.quantity <= effective_max_qty(pkg)):
        raise AppError("VALIDATION_ERROR", "Jumlah tidak valid", 422)
    return ok(discounts.preview(db, body.code, cu.id, pkg.product.category.slug, compute_total(pkg, body.quantity)))


class AutoIn(Strict):
    package_id: uuid.UUID
    quantity: int = Field(default=1, ge=1, le=10_000_000)


@router.post("/auto")
def auto(body: AutoIn, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    """Diskon otomatis dari voucher yang sudah ditukar pengguna (tanpa kolom kode di halaman pembelian)."""
    rate_limit(db, f"redeem-auto:{cu.id}", 60, 60)
    pkg = db.get(ProductPackage, body.package_id)
    if not pkg or not pkg.is_active:
        raise AppError("PACKAGE_NOT_FOUND", "Paket tidak ditemukan", 404)
    if not (pkg.min_qty <= body.quantity <= effective_max_qty(pkg)):
        return ok(None)
    return ok(discounts.best_for(db, cu.id, pkg.product.category.slug, compute_total(pkg, body.quantity)))


# ------------------------------------------------------------------ admin
@admin_router.get("")
def admin_list(q: str | None = Query(None, max_length=60), page: int = Query(1, ge=1),
               per_page: int = Query(50, ge=1, le=200), db: Session = Depends(get_db),
               _: CurrentUser = Depends(admin_perm("products.manage"))):
    rows, total = discounts.admin_list(db, (q or "").strip() or None, page, per_page)
    return ok(rows, page=page, per_page=per_page, total=total)


@admin_router.post("", status_code=201)
def admin_generate(body: GenerateIn, request: Request, db: Session = Depends(get_db),
                   cu: CurrentUser = Depends(admin_perm("products.manage"))):
    made = discounts.generate(db, cu.id, count=body.count, kind=body.kind, value=body.value,
                              max_discount=body.max_discount, min_purchase=body.min_purchase, max_uses=body.max_uses,
                              per_user_limit=body.per_user_limit, category_slug=body.category_slug,
                              expires_at=body.expires_at, note=clean_text(body.note, 200) if body.note else None,
                              custom_code=body.custom_code or None)
    audit(db, cu.id, "discount.generate", "discount", made[0]["batch"] if made else None,
          {"count": len(made), "kind": body.kind, "value": str(body.value), "codes": [m["code"] for m in made][:20]},
          client_ip(request))
    db.commit()
    return ok(made)


@admin_router.patch("/{cid}")
def admin_toggle(cid: uuid.UUID, body: TogglePatch, request: Request, db: Session = Depends(get_db),
                 cu: CurrentUser = Depends(admin_perm("products.manage"))):
    d = discounts.admin_update(db, cid, body.is_active)
    audit(db, cu.id, "discount.toggle", "discount", cid, {"code": d["code"], "is_active": body.is_active}, client_ip(request))
    db.commit()
    return ok(d)


@admin_router.delete("/{cid}")
def admin_delete(cid: uuid.UUID, request: Request, db: Session = Depends(get_db),
                 cu: CurrentUser = Depends(admin_perm("products.manage"))):
    discounts.admin_delete(db, cid)
    audit(db, cu.id, "discount.delete", "discount", cid, {}, client_ip(request))
    db.commit()
    return ok({"deleted": True})


@admin_router.get("/{cid}/redemptions")
def admin_redemptions(cid: uuid.UUID, db: Session = Depends(get_db),
                      _: CurrentUser = Depends(admin_perm("products.manage"))):
    return ok(discounts.admin_redemptions(db, cid))
