"""Katalog produk publik (status, harga, paket, stok real-time dari database)."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from auth import maintenance_guard
from database import get_db
from middleware import AppError, ok
from models import Product, ProductCategory
import nokos
from services import get_category_products, ser_product

router = APIRouter(prefix="/api/catalog", tags=["catalog"], dependencies=[Depends(maintenance_guard)])


@router.get("")
def catalog(category: str | None = None, db: Session = Depends(get_db)):
    nokos.ensure_rows_once(db)
    cats = list(db.scalars(select(ProductCategory).order_by(ProductCategory.sort_order)))
    products = get_category_products(db, category)
    out = []
    for c in cats:
        if category and c.slug != category:
            continue
        items = [ser_product(p, include_packages=False) for p in products
                 if p.category_id == c.id and p.status != "DISABLED"]
        out.append({"slug": c.slug, "name": c.name, "description": c.description, "products": items})
    return ok(out)


@router.get("/products/{slug}")
def product_detail(slug: str, db: Session = Depends(get_db)):
    p = db.scalar(select(Product).where(Product.slug == slug))
    if not p or p.status == "DISABLED":
        raise AppError("NOT_FOUND", "Produk tidak ditemukan", 404)
    d = ser_product(p)
    if p.status != "AVAILABLE":
        d["packages"] = []  # Produk Coming Soon / tidak tersedia tidak menampilkan form pembelian
    return ok(d)
