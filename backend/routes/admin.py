"""Panel admin (RBAC): dashboard, produk, paket, status Coming Soon, restock, transaksi, pengguna,
provider SMM, maintenance, API key, statistik, pengaturan, audit log."""
from __future__ import annotations

import re
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from fastapi import APIRouter, Depends, File, Query, Request, UploadFile
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from api_keys import serialize_key
from auth import CurrentUser, admin_perm, require_admin
from database import get_db
from middleware import AppError, client_ip, ok
from models import (AdminLog, ApiKey, ApiUsageLog, MaintenanceLog, Order, Product, ProductCategory, ProductPackage,
                    ProductStock, Provider, ProviderService, Role, StockAccount, StockMovement, Transaction, TransactionLog, User,
                    UserRole)
from schemas import (WhatsappSettingsIn, BulkStatusIn, ApiKeyAdminIn, BalanceAdjustIn, MaintenanceIn, OrderStatusIn, PackageIn, PackagePatch,
                     ProductIn, ProductPatch, ProviderIn, ProviderPatch, StockAccountsIn, StockIn, StoreSettingsIn, UserPatch)
from security import clean_text
from services import (ProviderError, _ledger, admin_overview, audit, change_stock, confirm_qris_payment,
                      deliver_stock_to_order,
                      ensure_stock_accounts_table, get_adapter, get_setting, lock_user, maintenance_state, rupiah,
                      notify, order_series, put_setting, ser_order, ser_package, ser_product, set_order_status,
                      store_image, submit_to_provider, sync_provider_order, top_products)

router = APIRouter(prefix="/api/admin", tags=["admin"], dependencies=[Depends(require_admin)])


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ================================================================ dashboard & statistik
@router.get("/overview")
def overview(db: Session = Depends(get_db), _: CurrentUser = Depends(admin_perm("stats.view"))):
    data = admin_overview(db)
    data["maintenance"] = maintenance_state(db)
    recent = db.scalars(select(Order).order_by(Order.created_at.desc()).limit(8))
    data["recent_orders"] = [ser_order(o, admin=True) for o in recent]
    return ok(data)


@router.get("/stats")
def stats(range: str = Query("7d", pattern="^(24h|7d|30d)$"), db: Session = Depends(get_db),
          _: CurrentUser = Depends(admin_perm("stats.view"))):
    return ok({"overview": admin_overview(db), "series": order_series(db, range), "top_products": top_products(db)})


# ================================================================ produk
@router.get("/products")
def products(category: str | None = None, db: Session = Depends(get_db),
             _: CurrentUser = Depends(admin_perm("products.manage"))):
    q = select(Product).join(ProductCategory).order_by(ProductCategory.sort_order, Product.sort_order)
    if category:
        q = q.where(ProductCategory.slug == category)
    return ok([ser_product(p, admin=True) for p in db.scalars(q).unique()])


@router.post("/products", status_code=201)
def create_product(body: ProductIn, request: Request, db: Session = Depends(get_db),
                   cu: CurrentUser = Depends(admin_perm("products.manage"))):
    cat = db.scalar(select(ProductCategory).where(ProductCategory.slug == body.category_slug))
    if db.scalar(select(Product.id).where(Product.slug == body.slug)):
        raise AppError("SLUG_TAKEN", "Slug produk sudah digunakan", 409)
    p = Product(category_id=cat.id, slug=body.slug, name=body.name, short_desc=body.short_desc,
                description=body.description, status=body.status, track_stock=body.track_stock,
                fulfillment=body.fulfillment, input_fields=[f.model_dump() for f in body.input_fields],
                sort_order=body.sort_order)
    db.add(p)
    db.flush()
    audit(db, cu.id, "product.create", "product", p.id, {"name": p.name}, client_ip(request))
    db.commit()
    db.refresh(p)
    return ok(ser_product(p, admin=True))


@router.post("/products/bulk-status")
def bulk_status(body: BulkStatusIn, request: Request, db: Session = Depends(get_db),
                cu: CurrentUser = Depends(admin_perm("products.manage"))):
    """Buka (AVAILABLE) atau tutup (COMING_SOON) semua produk satu kategori sekaligus.
    Produk tanpa paket aktif tidak dibuka agar tidak tampil tersedia tanpa harga."""
    rows = list(db.scalars(select(Product).join(ProductCategory).where(ProductCategory.slug == body.category)).unique())
    updated, skipped = [], []
    for p in rows:
        if p.status == body.status or p.status == "DISABLED" or p.slug == "smm-indosmm":
            continue
        if body.status == "AVAILABLE" and not any(k.is_active for k in p.packages):
            skipped.append(p.name)
            continue
        p.status = body.status
        updated.append(p.name)
    audit(db, cu.id, "product.bulk_status", "category", body.category,
          {"status": body.status, "updated": updated, "skipped": skipped}, client_ip(request))
    db.commit()
    return ok({"updated": updated, "skipped": skipped})


def _product(db: Session, pid: uuid.UUID) -> Product:
    p = db.get(Product, pid)
    if not p:
        raise AppError("NOT_FOUND", "Produk tidak ditemukan", 404)
    return p


@router.patch("/products/{pid}")
def patch_product(pid: uuid.UUID, body: ProductPatch, request: Request, db: Session = Depends(get_db),
                  cu: CurrentUser = Depends(admin_perm("products.manage"))):
    p = _product(db, pid)
    changes = body.model_dump(exclude_unset=True)
    if changes.get("status") == "AVAILABLE" and p.status != "AVAILABLE" and p.slug != "smm-indosmm":
        # Jangan tampilkan produk sebagai tersedia tanpa harga sungguhan dari admin
        priced = db.scalar(select(func.count()).select_from(ProductPackage)
                           .where(ProductPackage.product_id == p.id, ProductPackage.is_active.is_(True)))
        if not priced:
            raise AppError("PRICE_REQUIRED", "Tambahkan minimal satu paket aktif beserta harganya sebelum mengaktifkan produk", 409,
                           [{"field": "status", "message": "Belum ada paket & harga"}])
    before = {k: getattr(p, k) for k in changes if k != "input_fields"}
    for k, v in changes.items():
        setattr(p, k, v)
    audit(db, cu.id, "product.status_change" if "status" in changes else "product.update", "product", p.id,
          {"before": {k: str(v) for k, v in before.items()}, "after": {k: str(v) for k, v in changes.items()}},
          client_ip(request))
    db.commit()
    db.refresh(p)
    return ok(ser_product(p, admin=True))


@router.post("/products/{pid}/logo")
async def upload_logo(pid: uuid.UUID, request: Request, file: UploadFile = File(...), db: Session = Depends(get_db),
                      cu: CurrentUser = Depends(admin_perm("products.manage"))):
    p = _product(db, pid)
    data = await file.read(3 * 1024 * 1024 + 1)
    p.logo_url = store_image(db, cu.id, data, "logos")
    audit(db, cu.id, "product.logo", "product", p.id, {"url": p.logo_url}, client_ip(request))
    db.commit()
    return ok({"logo_url": p.logo_url})


# ================================================================ paket
@router.post("/products/{pid}/packages", status_code=201)
def create_package(pid: uuid.UUID, body: PackageIn, request: Request, db: Session = Depends(get_db),
                   cu: CurrentUser = Depends(admin_perm("products.manage"))):
    p = _product(db, pid)
    if body.max_qty < body.min_qty:
        raise AppError("VALIDATION_ERROR", "Jumlah maksimal harus ≥ jumlah minimal", 422)
    if body.provider_service_id and not db.get(ProviderService, body.provider_service_id):
        raise AppError("NOT_FOUND", "Layanan provider tidak ditemukan", 404)
    pkg = ProductPackage(product_id=p.id, **body.model_dump(exclude={"initial_stock"}))
    db.add(pkg)
    db.flush()
    db.add(ProductStock(package_id=pkg.id, product_id=p.id, quantity=0))
    db.flush()
    if body.initial_stock:
        change_stock(db, pkg, body.initial_stock, "RESTOCK", "Stok awal paket", admin_id=cu.id)
    audit(db, cu.id, "package.create", "package", pkg.id, {"product": p.name, "name": pkg.name, "price": str(pkg.price)},
          client_ip(request))
    db.commit()
    db.refresh(pkg)
    return ok(ser_package(pkg, admin=True))


def _package(db: Session, pkg_id: uuid.UUID) -> ProductPackage:
    pkg = db.get(ProductPackage, pkg_id)
    if not pkg:
        raise AppError("NOT_FOUND", "Paket tidak ditemukan", 404)
    return pkg


@router.patch("/packages/{pkg_id}")
def patch_package(pkg_id: uuid.UUID, body: PackagePatch, request: Request, db: Session = Depends(get_db),
                  cu: CurrentUser = Depends(admin_perm("products.manage"))):
    pkg = _package(db, pkg_id)
    changes = body.model_dump(exclude_unset=True)
    for k, v in changes.items():
        setattr(pkg, k, v)
    if pkg.max_qty < pkg.min_qty:
        raise AppError("VALIDATION_ERROR", "Jumlah maksimal harus ≥ jumlah minimal", 422)
    audit(db, cu.id, "package.update", "package", pkg.id, {k: str(v) for k, v in changes.items()}, client_ip(request))
    db.commit()
    db.refresh(pkg)
    return ok(ser_package(pkg, admin=True))


@router.delete("/packages/{pkg_id}")
def delete_package(pkg_id: uuid.UUID, request: Request, db: Session = Depends(get_db),
                   cu: CurrentUser = Depends(admin_perm("products.manage"))):
    pkg = _package(db, pkg_id)
    pkg.is_active = False  # soft delete — riwayat pesanan tetap utuh
    audit(db, cu.id, "package.deactivate", "package", pkg.id, {"name": pkg.name}, client_ip(request))
    db.commit()
    return ok({"deactivated": True})


# ================================================================ restock
@router.post("/stock/{pkg_id}")
def adjust_stock(pkg_id: uuid.UUID, body: StockIn, request: Request, db: Session = Depends(get_db),
                 cu: CurrentUser = Depends(admin_perm("stock.manage"))):
    pkg = _package(db, pkg_id)
    note = clean_text(body.note, 500)
    try:
        if body.action == "ADD":
            if body.quantity <= 0:
                raise AppError("VALIDATION_ERROR", "Jumlah restock harus lebih dari 0", 422)
            after = change_stock(db, pkg, body.quantity, "RESTOCK", note, admin_id=cu.id)
        elif body.action == "REDUCE":
            after = change_stock(db, pkg, -body.quantity, "REDUCE", note, admin_id=cu.id)
        else:
            after = change_stock(db, pkg, 0, "ADJUST", note, admin_id=cu.id, set_to=body.quantity)
        audit(db, cu.id, f"stock.{body.action.lower()}", "package", pkg.id,
              {"quantity": body.quantity, "after": after, "note": note}, client_ip(request))
        db.commit()
    except Exception:
        db.rollback()
        raise
    return ok({"package_id": str(pkg.id), "stock": after})


# ================================================================ stok akun premium
# Email "asli": TLD minimal 2 huruf, sehingga sandi seperti "GTnnkhvB2r@5A.a" tidak dianggap email/akun baru.
_EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$")
def _ser_account(a: StockAccount, order_number: str | None = None) -> dict:
    return {"id": str(a.id), "account": a.account, "generator_url": a.generator_url, "extra": a.extra,
            "status": a.status, "order_id": str(a.order_id) if a.order_id else None, "order_number": order_number,
            "created_at": a.created_at, "sold_at": a.sold_at}


@router.get("/stock/{pkg_id}/accounts")
def list_stock_accounts(pkg_id: uuid.UUID, db: Session = Depends(get_db),
                        _: CurrentUser = Depends(admin_perm("stock.manage"))):
    ensure_stock_accounts_table()
    pkg = _package(db, pkg_id)
    rows = db.execute(select(StockAccount, Order.order_number).outerjoin(Order, Order.id == StockAccount.order_id)
                      .where(StockAccount.package_id == pkg.id, StockAccount.status != "REMOVED")
                      .order_by(StockAccount.status, StockAccount.created_at).limit(500)).all()
    stock = db.scalar(select(ProductStock.quantity).where(ProductStock.package_id == pkg.id)) or 0
    items = [_ser_account(a, on) for a, on in rows]
    return ok({"package_id": str(pkg.id), "stock": stock, "items": items,
               "available": sum(1 for i in items if i["status"] == "AVAILABLE"),
               "sold": sum(1 for i in items if i["status"] == "SOLD")})


@router.post("/stock/{pkg_id}/accounts")
def add_stock_accounts(pkg_id: uuid.UUID, body: StockAccountsIn, request: Request, db: Session = Depends(get_db),
                       cu: CurrentUser = Depends(admin_perm("stock.manage"))):
    ensure_stock_accounts_table()
    pkg = _package(db, pkg_id)
    try:
        existing = set(db.scalars(select(StockAccount.account).where(StockAccount.package_id == pkg.id,
                                                                     StockAccount.status == "AVAILABLE")))
        added = 0
        base_ts = datetime.now(timezone.utc)
        # Pengaman: baris sandi yang terkirim sebagai "akun" (tanpa '@', tepat setelah akun email
        # yang belum punya sandi) digabung sebagai sandi akun sebelumnya, bukan stok baru.
        merged: list[dict] = []
        for it in body.items:
            acc = clean_text(it.account, 500)
            url = clean_text(it.generator_url, 1000) if it.generator_url else None
            extra = clean_text(it.extra, 1000) if it.extra else None
            prev = merged[-1] if merged else None
            if (acc and not _EMAIL_RE.match(acc) and " " not in acc and not url and not extra and prev
                    and _EMAIL_RE.match(prev["account"]) and not prev["extra"]):
                prev["extra"] = f"Password: {acc}"
                continue
            merged.append({"account": acc, "generator_url": url, "extra": extra})
        for it in merged:
            acc = it["account"]
            if not acc or acc in existing:
                continue
            url = it["generator_url"]
            if url and not url.lower().startswith(("http://", "https://")):
                raise AppError("VALIDATION_ERROR", f"Link generator untuk {acc} harus diawali http:// atau https://", 422)
            db.add(StockAccount(product_id=pkg.product_id, package_id=pkg.id, account=acc, generator_url=url,
                                extra=it["extra"], created_by=cu.id,
                                # urutan jual = urutan tempel (FIFO); beri selisih mikrodetik agar tidak sama
                                created_at=base_ts + timedelta(microseconds=added)))
            existing.add(acc)
            added += 1
        if not added:
            raise AppError("VALIDATION_ERROR", "Tidak ada akun baru (semua sudah ada di stok)", 422)
        after = change_stock(db, pkg, added, "RESTOCK", f"Tambah {added} akun premium", admin_id=cu.id)
        audit(db, cu.id, "stock.accounts_add", "package", pkg.id, {"added": added, "after": after}, client_ip(request))
        db.commit()
    except Exception:
        db.rollback()
        raise
    return ok({"package_id": str(pkg.id), "added": added, "stock": after})


@router.post("/stock/{pkg_id}/accounts/sync")
def sync_stock_accounts(pkg_id: uuid.UUID, request: Request, db: Session = Depends(get_db),
                        cu: CurrentUser = Depends(admin_perm("stock.manage"))):
    """Samakan stok paket dengan jumlah akun yang tersedia (hapus stok angka lama yang tidak punya data akun)."""
    ensure_stock_accounts_table()
    pkg = _package(db, pkg_id)
    try:
        avail = db.scalar(select(func.count()).select_from(StockAccount)
                          .where(StockAccount.package_id == pkg.id, StockAccount.status == "AVAILABLE")) or 0
        after = change_stock(db, pkg, 0, "ADJUST", f"Samakan stok dengan {avail} akun tersedia", admin_id=cu.id, set_to=avail)
        audit(db, cu.id, "stock.accounts_sync", "package", pkg.id, {"after": after}, client_ip(request))
        db.commit()
    except Exception:
        db.rollback()
        raise
    return ok({"package_id": str(pkg.id), "stock": after})


@router.delete("/stock/accounts/{acc_id}")
def delete_stock_account(acc_id: uuid.UUID, request: Request, db: Session = Depends(get_db),
                         cu: CurrentUser = Depends(admin_perm("stock.manage"))):
    ensure_stock_accounts_table()
    try:
        a = db.scalar(select(StockAccount).where(StockAccount.id == acc_id).with_for_update())
        if not a or a.status == "REMOVED":
            raise AppError("NOT_FOUND", "Akun stok tidak ditemukan", 404)
        if a.status != "AVAILABLE":
            raise AppError("CONFLICT", "Akun ini sudah terjual dan tidak bisa dihapus", 409)
        pkg = _package(db, a.package_id)
        a.status = "REMOVED"
        st = db.scalar(select(ProductStock.quantity).where(ProductStock.package_id == pkg.id)) or 0
        after = change_stock(db, pkg, -1, "REDUCE", "Hapus akun premium dari stok", admin_id=cu.id) if st > 0 else st
        audit(db, cu.id, "stock.accounts_delete", "package", pkg.id, {"account_id": str(a.id)}, client_ip(request))
        db.commit()
    except Exception:
        db.rollback()
        raise
    return ok({"id": str(acc_id), "stock": after})


@router.get("/stock/movements")
def stock_movements(product_id: uuid.UUID | None = None, limit: int = Query(50, le=200), db: Session = Depends(get_db),
                    _: CurrentUser = Depends(admin_perm("stock.manage"))):
    q = (select(StockMovement, Product.name, ProductPackage.name, User.username)
         .join(Product, Product.id == StockMovement.product_id)
         .outerjoin(ProductPackage, ProductPackage.id == StockMovement.package_id)
         .outerjoin(User, User.id == StockMovement.admin_id))
    if product_id:
        q = q.where(StockMovement.product_id == product_id)
    rows = db.execute(q.order_by(StockMovement.created_at.desc()).limit(limit)).all()
    return ok([{"id": str(m.id), "product_id": str(m.product_id), "product": pn, "package": kn,
                "admin": an, "admin_id": str(m.admin_id) if m.admin_id else None, "type": m.movement_type,
                "change": m.quantity_change, "before": m.quantity_before, "after": m.quantity_after, "note": m.note,
                "order_id": str(m.order_id) if m.order_id else None, "created_at": m.created_at}
               for m, pn, kn, an in rows])


# ================================================================ transaksi
@router.get("/orders")
def orders(status: str | None = Query(None, pattern="^(PENDING|PROCESSING|SUCCESS|FAILED|CANCELLED)$"),
           q: str | None = Query(None, max_length=80), page: int = Query(1, ge=1),
           per_page: int = Query(25, ge=1, le=100), db: Session = Depends(get_db),
           _: CurrentUser = Depends(admin_perm("orders.manage"))):
    stmt = select(Order).join(User, User.id == Order.user_id)
    if status:
        stmt = stmt.where(Order.status == status)
    if q:
        like = f"%{q}%"
        stmt = stmt.where(or_(Order.order_number.ilike(like), User.username.ilike(like), User.email.ilike(like)))
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = db.scalars(stmt.order_by(Order.created_at.desc()).offset((page - 1) * per_page).limit(per_page)).unique()
    return ok([ser_order(o, admin=True) for o in rows], page=page, per_page=per_page, total=total)


@router.get("/orders/{oid}")
def order_detail(oid: uuid.UUID, db: Session = Depends(get_db), _: CurrentUser = Depends(admin_perm("orders.manage"))):
    o = db.get(Order, oid)
    if not o:
        raise AppError("NOT_FOUND", "Pesanan tidak ditemukan", 404)
    d = ser_order(o, admin=True)
    d["timeline"] = [{"from": l.from_status, "to": l.to_status, "actor": l.actor_type, "message": l.message,
                      "at": l.created_at} for l in db.scalars(
        select(TransactionLog).where(TransactionLog.order_id == o.id).order_by(TransactionLog.created_at))]
    if o.product.track_stock and o.product.fulfillment == "MANUAL" and o.items and o.items[0].package_id:
        ensure_stock_accounts_table()
        d["stock_available"] = db.scalar(select(func.count()).select_from(StockAccount).where(
            StockAccount.package_id == o.items[0].package_id, StockAccount.status == "AVAILABLE"))
    return ok(d)


@router.post("/orders/{oid}/paid")
def order_paid(oid: uuid.UUID, request: Request, db: Session = Depends(get_db),
               cu: CurrentUser = Depends(admin_perm("orders.manage"))):
    """Tandai pembayaran QRIS sudah masuk; akun stok langsung dikirim bila tersedia."""
    o = db.scalar(select(Order).where(Order.id == oid).with_for_update(of=Order))
    if not o:
        raise AppError("NOT_FOUND", "Pesanan tidak ditemukan", 404)
    try:
        confirm_qris_payment(db, o, cu.id)
        audit(db, cu.id, "order.paid", "order", o.id, {"method": "QRIS"}, client_ip(request))
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(o)
    if o.status == "PROCESSING" and o.product.fulfillment == "PROVIDER" and not o.provider_order:
        try:
            submit_to_provider(db, o.id)
        except Exception:
            pass
        db.refresh(o)
    return ok(ser_order(o, admin=True))


@router.post("/orders/{oid}/deliver")
def order_deliver(oid: uuid.UUID, request: Request, db: Session = Depends(get_db),
                  cu: CurrentUser = Depends(admin_perm("orders.manage"))):
    """Kirim akun dari stok untuk pesanan QRIS yang sudah dibayar namun belum terkirim."""
    o = db.scalar(select(Order).where(Order.id == oid).with_for_update(of=Order))
    if not o:
        raise AppError("NOT_FOUND", "Pesanan tidak ditemukan", 404)
    if o.payment_status != "PAID":
        raise AppError("PAYMENT_UNCONFIRMED", "Konfirmasi pembayaran QRIS dulu", 409)
    try:
        deliver_stock_to_order(db, o, cu.id, "ADMIN", "Akun premium dikirim dari stok oleh admin")
        audit(db, cu.id, "order.deliver_stock", "order", o.id, {}, client_ip(request))
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(o)
    return ok(ser_order(o, admin=True))


@router.post("/orders/{oid}/status")
def order_status(oid: uuid.UUID, body: OrderStatusIn, request: Request, db: Session = Depends(get_db),
                 cu: CurrentUser = Depends(admin_perm("orders.manage"))):
    o = db.scalar(select(Order).where(Order.id == oid).with_for_update(of=Order))
    if not o:
        raise AppError("NOT_FOUND", "Pesanan tidak ditemukan", 404)
    if (o.payment_method == "QRIS" and o.payment_status != "PAID" and body.status in ("PROCESSING", "SUCCESS")):
        raise AppError("PAYMENT_UNCONFIRMED", "Konfirmasi pembayaran QRIS dulu sebelum memproses pesanan ini", 409)
    if body.status == "SUCCESS" and o.product.fulfillment == "MANUAL" and not (body.delivery_note or o.delivery_note):
        raise AppError("VALIDATION_ERROR", "Isi catatan pengiriman (detail akun/kode) sebelum menandai SUCCESS", 422)
    try:
        set_order_status(db, o, body.status, cu.id, "ADMIN", body.delivery_note, body.reason)
        audit(db, cu.id, "order.status", "order", o.id, {"to": body.status, "reason": body.reason}, client_ip(request))
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(o)
    return ok(ser_order(o, admin=True))


@router.post("/orders/{oid}/sync")
def order_sync(oid: uuid.UUID, db: Session = Depends(get_db), _: CurrentUser = Depends(admin_perm("orders.manage"))):
    o = db.get(Order, oid)
    if not o:
        raise AppError("NOT_FOUND", "Pesanan tidak ditemukan", 404)
    if not o.provider_order:
        raise AppError("NOT_PROVIDER_ORDER", "Pesanan ini tidak diproses melalui provider", 409)
    return ok(ser_order(sync_provider_order(db, o), admin=True))


# ================================================================ pengguna
@router.get("/users")
def users(q: str | None = Query(None, max_length=80), page: int = Query(1, ge=1), per_page: int = Query(25, le=100),
          db: Session = Depends(get_db), _: CurrentUser = Depends(admin_perm("users.manage"))):
    stmt = select(User)
    if q:
        stmt = stmt.where(or_(User.username.ilike(f"%{q}%"), User.email.ilike(f"%{q}%")))
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = db.scalars(stmt.order_by(User.created_at.desc()).offset((page - 1) * per_page).limit(per_page)).unique()
    counts = dict(db.execute(select(Order.user_id, func.count()).group_by(Order.user_id)).all())
    return ok([{"id": str(u.id), "username": u.username, "email": u.email,
                "full_name": u.profile.full_name if u.profile else None,
                "avatar_url": u.profile.avatar_url if u.profile else None, "balance": float(u.balance),
                "is_active": u.is_active, "roles": [r.name for r in u.roles], "orders": counts.get(u.id, 0),
                "created_at": u.created_at, "last_login_at": u.last_login_at} for u in rows], page=page, total=total)


@router.patch("/users/{uid}")
def patch_user(uid: uuid.UUID, body: UserPatch, request: Request, db: Session = Depends(get_db),
               cu: CurrentUser = Depends(admin_perm("users.manage"))):
    u = db.get(User, uid)
    if not u:
        raise AppError("NOT_FOUND", "Pengguna tidak ditemukan", 404)
    if u.id == cu.id:
        raise AppError("FORBIDDEN", "Tidak dapat mengubah status/role akun sendiri", 403)
    if body.is_active is not None:
        u.is_active = body.is_active
    if body.role:
        db.query(UserRole).filter(UserRole.user_id == u.id).delete()
        role = db.scalar(select(Role).where(Role.name == body.role))
        db.add(UserRole(user_id=u.id, role_id=role.id))
    audit(db, cu.id, "user.update", "user", u.id, body.model_dump(exclude_none=True), client_ip(request))
    db.commit()
    return ok({"updated": True})


@router.post("/users/{uid}/balance")
def adjust_balance(uid: uuid.UUID, body: BalanceAdjustIn, request: Request, db: Session = Depends(get_db),
                   cu: CurrentUser = Depends(admin_perm("users.manage"))):
    if body.amount == 0:
        raise AppError("VALIDATION_ERROR", "Nominal tidak boleh 0", 422)
    try:
        u = lock_user(db, uid)
        t = _ledger(db, u, Decimal(body.amount), "ADJUSTMENT", None, f"Penyesuaian admin: {clean_text(body.note, 300)}", cu.id)
        notify(db, u.id, "Saldo diperbarui", f"Saldo Anda {'bertambah' if body.amount > 0 else 'berkurang'} "
               f"{rupiah(abs(body.amount))}. Catatan: {clean_text(body.note, 300)}")
        audit(db, cu.id, "user.balance_adjust", "user", u.id, {"amount": str(body.amount), "note": body.note},
              client_ip(request))
        db.commit()
    except Exception:
        db.rollback()
        raise
    return ok({"balance": float(t.balance_after)})


@router.get("/users/{uid}/transactions")
def user_transactions(uid: uuid.UUID, db: Session = Depends(get_db), _: CurrentUser = Depends(admin_perm("users.manage"))):
    rows = db.scalars(select(Transaction).where(Transaction.user_id == uid).order_by(Transaction.created_at.desc()).limit(50))
    return ok([{"type": t.type, "amount": float(t.amount), "balance_after": float(t.balance_after),
                "description": t.description, "created_at": t.created_at} for t in rows])


# ================================================================ provider SMM
def _ser_provider(p: Provider, db: Session) -> dict:
    import os
    n = db.scalar(select(func.count()).select_from(ProviderService).where(ProviderService.provider_id == p.id))
    return {"id": str(p.id), "name": p.name, "adapter": p.adapter, "api_url": p.api_url, "api_key_env": p.api_key_env,
            "credential_configured": bool(os.getenv(p.api_key_env)), "is_active": p.is_active,
            "last_balance": float(p.last_balance) if p.last_balance is not None else None,
            "balance_currency": p.balance_currency, "last_checked_at": p.last_checked_at, "last_error": p.last_error,
            "services_count": n}


@router.get("/providers")
def providers(db: Session = Depends(get_db), _: CurrentUser = Depends(admin_perm("providers.manage"))):
    return ok([_ser_provider(p, db) for p in db.scalars(select(Provider).order_by(Provider.created_at))])


@router.post("/providers", status_code=201)
def create_provider(body: ProviderIn, request: Request, db: Session = Depends(get_db),
                    cu: CurrentUser = Depends(admin_perm("providers.manage"))):
    if db.scalar(select(Provider.id).where(Provider.name == body.name)):
        raise AppError("CONFLICT", "Nama provider sudah ada", 409)
    p = Provider(**body.model_dump())
    db.add(p)
    db.flush()
    audit(db, cu.id, "provider.create", "provider", p.id, {"name": p.name}, client_ip(request))
    db.commit()
    return ok(_ser_provider(p, db))


@router.patch("/providers/{pid}")
def patch_provider(pid: uuid.UUID, body: ProviderPatch, request: Request, db: Session = Depends(get_db),
                   cu: CurrentUser = Depends(admin_perm("providers.manage"))):
    p = db.get(Provider, pid)
    if not p:
        raise AppError("NOT_FOUND", "Provider tidak ditemukan", 404)
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(p, k, v)
    audit(db, cu.id, "provider.update", "provider", p.id, body.model_dump(exclude_unset=True), client_ip(request))
    db.commit()
    return ok(_ser_provider(p, db))


@router.post("/providers/{pid}/balance")
def provider_balance(pid: uuid.UUID, db: Session = Depends(get_db),
                     _: CurrentUser = Depends(admin_perm("providers.manage"))):
    p = db.get(Provider, pid)
    if not p:
        raise AppError("NOT_FOUND", "Provider tidak ditemukan", 404)
    try:
        bal, cur = get_adapter(p).balance()
        p.last_balance, p.balance_currency, p.last_error = bal, cur, None
    except ProviderError as exc:
        p.last_error = str(exc)
        db.commit()
        raise AppError("PROVIDER_ERROR", str(exc), 502)
    p.last_checked_at = _now()
    db.commit()
    return ok(_ser_provider(p, db))


@router.post("/providers/{pid}/sync")
def provider_sync(pid: uuid.UUID, request: Request, db: Session = Depends(get_db),
                  cu: CurrentUser = Depends(admin_perm("providers.manage"))):
    p = db.get(Provider, pid)
    if not p:
        raise AppError("NOT_FOUND", "Provider tidak ditemukan", 404)
    try:
        items = get_adapter(p).services()
    except ProviderError as exc:
        p.last_error = str(exc)
        db.commit()
        raise AppError("PROVIDER_ERROR", str(exc), 502)
    existing = {s.external_service_id: s for s in db.scalars(select(ProviderService).where(ProviderService.provider_id == p.id))}
    for it in items:
        s = existing.get(it["external_id"]) or ProviderService(provider_id=p.id, external_service_id=it["external_id"])
        s.name, s.category, s.rate_per_1000 = it["name"], it["category"], it["rate"]
        s.min_qty, s.max_qty, s.raw, s.synced_at = it["min"], max(it["max"], it["min"]), it["raw"], _now()
        db.add(s)
    p.last_error, p.last_checked_at = None, _now()
    audit(db, cu.id, "provider.sync", "provider", p.id, {"count": len(items)}, client_ip(request))
    db.commit()
    return ok({"synced": len(items)})


@router.get("/providers/{pid}/services")
def provider_services(pid: uuid.UUID, q: str | None = Query(None, max_length=80), db: Session = Depends(get_db),
                      _: CurrentUser = Depends(admin_perm("providers.manage"))):
    stmt = select(ProviderService).where(ProviderService.provider_id == pid)
    if q:
        stmt = stmt.where(or_(ProviderService.name.ilike(f"%{q}%"), ProviderService.category.ilike(f"%{q}%")))
    rows = db.scalars(stmt.order_by(ProviderService.category, ProviderService.name).limit(200))
    return ok([{"id": str(s.id), "external_id": s.external_service_id, "name": s.name, "category": s.category,
                "rate_per_1000": float(s.rate_per_1000), "min": s.min_qty, "max": s.max_qty} for s in rows])


# ================================================================ maintenance
@router.get("/maintenance")
def get_maintenance(db: Session = Depends(get_db), _: CurrentUser = Depends(admin_perm("settings.manage"))):
    logs = db.execute(select(MaintenanceLog, User.username).outerjoin(User, User.id == MaintenanceLog.admin_id)
                      .order_by(MaintenanceLog.created_at.desc()).limit(20)).all()
    return ok({**maintenance_state(db), "logs": [{"enabled": m.enabled, "message": m.message, "admin": u,
                                                  "created_at": m.created_at} for m, u in logs]})


@router.post("/maintenance")
def set_maintenance(body: MaintenanceIn, request: Request, db: Session = Depends(get_db),
                    cu: CurrentUser = Depends(admin_perm("settings.manage"))):
    current = get_setting(db, "maintenance")
    msg = clean_text(body.message, 500) or current.get("message") or "Sistem sedang dalam pemeliharaan."
    put_setting(db, "maintenance", {"enabled": body.enabled, "message": msg}, cu.id)
    db.add(MaintenanceLog(enabled=body.enabled, message=msg, admin_id=cu.id))
    audit(db, cu.id, "maintenance.on" if body.enabled else "maintenance.off", "system", "maintenance",
          {"message": msg}, client_ip(request))
    db.commit()
    return ok(maintenance_state(db))


# ================================================================ API key (seluruh pengguna)
@router.get("/api-keys")
def all_keys(db: Session = Depends(get_db), _: CurrentUser = Depends(admin_perm("apikeys.manage"))):
    rows = db.scalars(select(ApiKey).order_by(ApiKey.created_at.desc()).limit(200)).unique()
    usage = dict(db.execute(select(ApiUsageLog.api_key_id, func.count())
                            .where(ApiUsageLog.created_at >= func.now() - func.make_interval(0, 0, 0, 1))
                            .group_by(ApiUsageLog.api_key_id)).all())
    return ok([{**serialize_key(k, include_owner=True), "requests_24h": usage.get(k.id, 0)} for k in rows])


@router.patch("/api-keys/{kid}")
def patch_key(kid: uuid.UUID, body: ApiKeyAdminIn, request: Request, db: Session = Depends(get_db),
              cu: CurrentUser = Depends(admin_perm("apikeys.manage"))):
    k = db.get(ApiKey, kid)
    if not k:
        raise AppError("NOT_FOUND", "API key tidak ditemukan", 404)
    if body.rate_limit_per_minute is not None:
        k.rate_limit_per_minute = body.rate_limit_per_minute
    if body.scopes is not None:
        k.scopes = list(body.scopes)
    audit(db, cu.id, "apikey.update", "api_key", k.id, body.model_dump(exclude_none=True), client_ip(request))
    db.commit()
    return ok(serialize_key(k, include_owner=True))


@router.post("/api-keys/{kid}/revoke")
def admin_revoke(kid: uuid.UUID, request: Request, db: Session = Depends(get_db),
                 cu: CurrentUser = Depends(admin_perm("apikeys.manage"))):
    k = db.get(ApiKey, kid)
    if not k:
        raise AppError("NOT_FOUND", "API key tidak ditemukan", 404)
    k.status, k.revoked_at = "REVOKED", _now()
    audit(db, cu.id, "apikey.revoke", "api_key", k.id, {"name": k.name}, client_ip(request))
    db.commit()
    return ok(serialize_key(k, include_owner=True))


@router.get("/api-usage")
def api_usage(limit: int = Query(50, le=200), db: Session = Depends(get_db),
              _: CurrentUser = Depends(admin_perm("apikeys.manage"))):
    rows = db.execute(select(ApiUsageLog, ApiKey.name).outerjoin(ApiKey, ApiKey.id == ApiUsageLog.api_key_id)
                      .order_by(ApiUsageLog.created_at.desc()).limit(limit)).all()
    return ok([{"key": n, "method": l.method, "path": l.path, "status": l.status_code, "duration_ms": l.duration_ms,
                "created_at": l.created_at} for l, n in rows])


# ================================================================ pengaturan & audit
@router.get("/settings")
def settings_get(db: Session = Depends(get_db), _: CurrentUser = Depends(admin_perm("settings.manage"))):
    from routes.public import whatsapp_setting
    import buatqris
    from routes.topup import topup_enabled
    topup = {**get_setting(db, "topup"), "enabled": topup_enabled(db), "gateway": "BuatQris",
             "configured": buatqris.configured(), "sandbox": buatqris.is_test()}
    return ok({"store": get_setting(db, "store"), "topup": topup,
               "maintenance": maintenance_state(db), "whatsapp_channel": whatsapp_setting(db)})


@router.patch("/settings/whatsapp")
def settings_whatsapp(body: WhatsappSettingsIn, request: Request, db: Session = Depends(get_db),
                      cu: CurrentUser = Depends(admin_perm("settings.manage"))):
    from routes.public import whatsapp_setting
    cur = whatsapp_setting(db, fresh=True)
    cur.update(body.model_dump(exclude_none=True))
    put_setting(db, "whatsapp_channel", cur, cu.id)
    audit(db, cu.id, "settings.whatsapp", "system", "whatsapp_channel", cur, client_ip(request))
    db.commit()
    import routes.public as _pub
    _pub._WA_CACHE.update(at=0.0, val=None)  # perubahan admin langsung berlaku
    return ok(cur)


@router.patch("/settings/store")
def settings_store(body: StoreSettingsIn, request: Request, db: Session = Depends(get_db),
                   cu: CurrentUser = Depends(admin_perm("settings.manage"))):
    cur = get_setting(db, "store")
    cur.update({k: clean_text(v, 200) for k, v in body.model_dump(exclude_none=True).items()})
    put_setting(db, "store", cur, cu.id)
    audit(db, cu.id, "settings.store", "system", "store", cur, client_ip(request))
    db.commit()
    return ok(cur)


@router.get("/logs")
def logs(limit: int = Query(50, le=200), db: Session = Depends(get_db), _: CurrentUser = Depends(require_admin)):
    rows = db.execute(select(AdminLog, User.username).outerjoin(User, User.id == AdminLog.admin_id)
                      .order_by(AdminLog.created_at.desc()).limit(limit)).all()
    return ok([{"action": l.action, "entity_type": l.entity_type, "entity_id": l.entity_id, "details": l.details,
                "admin": u, "ip": str(l.ip_address) if l.ip_address else None, "created_at": l.created_at}
               for l, u in rows])
