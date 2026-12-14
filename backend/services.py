"""Logika bisnis AYAKA STORE: pengaturan sistem, katalog, pesanan transaction-safe,
stok, refund, adapter provider SMM, adapter payment gateway, object storage, statistik."""
from __future__ import annotations

import os
import secrets
import uuid
from abc import ABC, abstractmethod
from datetime import datetime, timezone
from decimal import ROUND_CEILING, Decimal
from typing import Any

import httpx
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from config import get_settings
from middleware import AppError
from models import (AdminLog, MediaFile, Notification, Order, OrderItem, Product, ProductCategory, ProductPackage,
                    ProductStock, Provider, ProviderOrder, ProviderService, StockAccount, StockMovement, SystemSetting, Transaction,
                    TransactionLog, User)
from qris import QrisError, dynamic_payload
from security import clean_text

TERMINAL = {"SUCCESS", "FAILED", "CANCELLED"}
TRANSITIONS = {
    "PENDING": {"PROCESSING", "SUCCESS", "FAILED", "CANCELLED"},
    "PROCESSING": {"SUCCESS", "FAILED", "CANCELLED"},
}


def now() -> datetime:
    return datetime.now(timezone.utc)


def money(v: Decimal | None) -> float:
    return float(v or 0)


def rupiah(v: Decimal | float | int) -> str:
    return "Rp" + f"{Decimal(v):,.0f}".replace(",", ".")


# =================================================================== system settings
def get_setting(db: Session, key: str, default: dict | None = None) -> dict:
    row = db.get(SystemSetting, key)
    return dict(row.value) if row else (default or {})


def put_setting(db: Session, key: str, value: dict, admin_id: uuid.UUID | None) -> None:
    row = db.get(SystemSetting, key)
    if row:
        row.value, row.updated_by, row.updated_at = value, admin_id, now()
    else:
        db.add(SystemSetting(key=key, value=value, updated_by=admin_id))


def maintenance_state(db: Session) -> dict:
    m = get_setting(db, "maintenance", {"enabled": False})
    return {"enabled": bool(m.get("enabled")), "message": m.get("message") or ""}


def ensure_not_maintenance(db: Session) -> None:
    if maintenance_state(db)["enabled"]:
        raise AppError("MAINTENANCE", "Sistem sedang maintenance. Transaksi baru ditolak sementara.", 503)


def audit(db: Session, admin_id: uuid.UUID | None, action: str, entity_type: str | None = None,
          entity_id: Any = None, details: dict | None = None, ip: str | None = None) -> None:
    db.add(AdminLog(admin_id=admin_id, action=action, entity_type=entity_type,
                    entity_id=str(entity_id) if entity_id else None, details=details or {}, ip_address=ip))


def notify(db: Session, user_id: uuid.UUID, title: str, body: str | None = None, link: str | None = None) -> None:
    db.add(Notification(user_id=user_id, title=title[:140], body=body, link=link))


# =================================================================== serializer
APP_PREMIUM_MAX_QTY = 10  # App Premium harga tetap: pembeli boleh beli beberapa akun sekaligus (tombol + / -)


def effective_max_qty(p: ProductPackage) -> int:
    """Batas jumlah per pesanan. Paket App Premium berharga tetap minimal bisa dibeli hingga 10 sekaligus."""
    try:
        if p.pricing_mode == "FIXED" and p.product.category.slug == "app-premium":
            return max(p.max_qty, APP_PREMIUM_MAX_QTY)
    except AttributeError:
        pass
    return p.max_qty


def ser_package(p: ProductPackage, admin: bool = False) -> dict:
    d = {
        "id": str(p.id), "name": p.name, "description": p.description, "duration_label": p.duration_label,
        "pricing_mode": p.pricing_mode, "price": money(p.price), "min_qty": p.min_qty,
        "max_qty": p.max_qty if admin else effective_max_qty(p),
        "is_active": p.is_active, "sort_order": p.sort_order,
        "stock": p.stock.quantity if p.stock else 0,
    }
    if admin:
        d["provider_service_id"] = str(p.provider_service_id) if p.provider_service_id else None
        if p.provider_service:
            d["provider_service"] = {"name": p.provider_service.name, "external_id": p.provider_service.external_service_id,
                                     "rate_per_1000": money(p.provider_service.rate_per_1000)}
    return d


def ser_product(p: Product, include_packages: bool = True, admin: bool = False) -> dict:
    pkgs = [x for x in p.packages if admin or x.is_active]
    stock_total = sum((x.stock.quantity if x.stock else 0) for x in pkgs if x.is_active) if p.track_stock else None
    prices = [money(x.price) for x in pkgs if x.is_active]
    d = {
        "id": str(p.id), "slug": p.slug, "name": p.name, "short_desc": p.short_desc, "description": p.description,
        "logo_url": p.logo_url, "status": p.status, "category": {"slug": p.category.slug, "name": p.category.name},
        "track_stock": p.track_stock, "fulfillment": p.fulfillment, "input_fields": p.input_fields,
        "stock_total": stock_total, "package_count": len([x for x in pkgs if x.is_active]),
        "price_from": min(prices) if prices else None, "purchasable": is_purchasable(p),
        "updated_at": p.updated_at,
    }
    if include_packages:
        d["packages"] = [ser_package(x, admin) for x in pkgs]
    return d


def is_purchasable(p: Product) -> bool:
    if p.status != "AVAILABLE":
        return False
    active = [x for x in p.packages if x.is_active]
    if not active:
        return False
    if p.track_stock and not any((x.stock.quantity if x.stock else 0) > 0 for x in active):
        return False
    return True


def ser_order(o: Order, admin: bool = False) -> dict:
    d = {
        "id": str(o.id), "order_number": o.order_number, "status": o.status, "total_amount": money(o.total_amount),
        "payment_method": o.payment_method, "payment_status": o.payment_status, "paid_at": o.paid_at,
        "source": o.source, "product": {"id": str(o.product_id), "name": o.product.name, "slug": o.product.slug,
                                         "logo_url": o.product.logo_url, "category": o.product.category.slug},
        "items": [{"package_id": str(i.package_id) if i.package_id else None, "package_name": i.package_name,
                   "pricing_mode": i.pricing_mode, "unit_price": money(i.unit_price), "quantity": i.quantity,
                   "subtotal": money(i.subtotal)} for i in o.items],
        "target": o.target_data, "note": o.customer_note, "delivery_note": o.delivery_note,
        "failure_reason": o.failure_reason, "created_at": o.created_at, "updated_at": o.updated_at,
        "completed_at": o.completed_at,
    }
    sub = sum((Decimal(i.subtotal) for i in o.items), Decimal(0))
    if sub > Decimal(o.total_amount or 0):
        d["subtotal"], d["discount_amount"] = money(sub), money(sub - Decimal(o.total_amount or 0))
    if o.provider_order:
        po = o.provider_order
        d["provider"] = {"status": po.status, "start_count": po.start_count, "remains": po.remains}
        if admin:
            d["provider"].update(external_order_id=po.external_order_id, charge=money(po.charge) if po.charge else None)
    if admin:
        d["user"] = {"id": str(o.user_id), "username": o.user.username, "email": o.user.email}
        d["product"].update(track_stock=o.product.track_stock, fulfillment=o.product.fulfillment)
    return d


def get_category_products(db: Session, slug: str | None = None) -> list[Product]:
    q = select(Product).join(ProductCategory).order_by(ProductCategory.sort_order, Product.sort_order, Product.name)
    if slug:
        q = q.where(ProductCategory.slug == slug)
    return list(db.scalars(q).unique())


# =================================================================== saldo & stok
def _ledger(db: Session, user: User, amount: Decimal, typ: str, order_id: uuid.UUID | None,
            desc: str, actor: uuid.UUID | None = None) -> Transaction:
    before = Decimal(user.balance)
    after = before + amount
    if after < 0:
        raise AppError("INSUFFICIENT_BALANCE", "Saldo tidak mencukupi", 402)
    user.balance = after
    t = Transaction(user_id=user.id, order_id=order_id, type=typ, amount=amount, balance_before=before,
                    balance_after=after, description=desc, created_by=actor)
    db.add(t)
    return t


def lock_user(db: Session, user_id: uuid.UUID) -> User:
    u = db.scalar(select(User).where(User.id == user_id).with_for_update(of=User).execution_options(populate_existing=True))
    if not u:
        raise AppError("NOT_FOUND", "Pengguna tidak ditemukan", 404)
    return u


def lock_stock(db: Session, package: ProductPackage) -> ProductStock:
    st = db.scalar(select(ProductStock).where(ProductStock.package_id == package.id).with_for_update()
                   .execution_options(populate_existing=True))
    if st is None:
        st = ProductStock(package_id=package.id, product_id=package.product_id, quantity=0)
        db.add(st)
        db.flush()
        st = db.scalar(select(ProductStock).where(ProductStock.package_id == package.id).with_for_update())
    return st


def change_stock(db: Session, package: ProductPackage, delta: int, mtype: str, note: str | None,
                 admin_id: uuid.UUID | None = None, order_id: uuid.UUID | None = None, set_to: int | None = None) -> int:
    st = lock_stock(db, package)
    before = st.quantity
    after = set_to if set_to is not None else before + delta
    if after < 0:
        raise AppError("OUT_OF_STOCK", f"Stok tidak mencukupi (tersisa {before})", 409)
    st.quantity, st.updated_at = after, now()
    db.add(StockMovement(product_id=package.product_id, package_id=package.id, admin_id=admin_id, order_id=order_id,
                         movement_type=mtype, quantity_change=after - before, quantity_before=before,
                         quantity_after=after, note=note))
    return after


# =================================================================== stok akun premium (auto delivery)
STOCK_ACCOUNTS_DDL = """CREATE TABLE IF NOT EXISTS stock_accounts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id     uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  package_id     uuid NOT NULL REFERENCES product_packages(id) ON DELETE CASCADE,
  account        text NOT NULL,
  generator_url  text,
  extra          text,
  status         varchar(12) NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','SOLD','REMOVED')),
  order_id       uuid REFERENCES orders(id) ON DELETE SET NULL,
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  sold_at        timestamptz
);
CREATE INDEX IF NOT EXISTS ix_stock_accounts_pkg ON stock_accounts (package_id, status, created_at);
CREATE INDEX IF NOT EXISTS ix_stock_accounts_order ON stock_accounts (order_id);"""
_accounts_ready = False

ORDER_PAYMENT_DDL = """ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method varchar(10) NOT NULL DEFAULT 'BALANCE';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status varchar(12) NOT NULL DEFAULT 'PAID';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_at timestamptz;
CREATE INDEX IF NOT EXISTS ix_orders_payment ON orders (payment_status, created_at DESC);"""
_order_payment_ready = False


def ensure_order_payment_columns() -> None:
    """Menambah kolom pembayaran pada orders untuk database lama (idempoten)."""
    global _order_payment_ready
    if _order_payment_ready:
        return
    from database import engine
    with engine.begin() as conn:
        for stmt in [x.strip() for x in ORDER_PAYMENT_DDL.split(";") if x.strip()]:
            conn.execute(text(stmt))
    _order_payment_ready = True


def ensure_stock_accounts_table() -> None:
    """Membuat tabel stock_accounts bila belum ada (agar tidak perlu menjalankan ulang schema.sql manual)."""
    global _accounts_ready
    if _accounts_ready:
        return
    from database import engine
    with engine.begin() as conn:
        for stmt in [x.strip() for x in STOCK_ACCOUNTS_DDL.split(";") if x.strip()]:
            conn.execute(text(stmt))
    _accounts_ready = True


def format_delivery(product: Product, pkg: ProductPackage, accounts: list[StockAccount]) -> str:
    lines = [f"{product.name} — {pkg.name}", ""]
    for i, a in enumerate(accounts, 1):
        if len(accounts) > 1:
            lines.append(f"Akun {i}")
        lines.append(f"Email akun: {a.account}")
        if a.generator_url:
            lines.append(f"Generator email: {a.generator_url}")
        if a.extra:
            lines.append(a.extra)
        lines.append("")
    if any(a.generator_url for a in accounts):
        lines.append("Login memakai email di atas, lalu buka link Generator email untuk melihat kode/link verifikasi yang masuk.")
    return "\n".join(lines).strip()


def take_stock_accounts(db: Session, pkg: ProductPackage, quantity: int, order: Order) -> list[StockAccount]:
    """Ambil akun AVAILABLE tertua (FOR UPDATE SKIP LOCKED agar dua pembeli tidak mendapat akun yang sama)."""
    accs = list(db.scalars(select(StockAccount)
                           .where(StockAccount.package_id == pkg.id, StockAccount.status == "AVAILABLE")
                           .order_by(StockAccount.created_at, StockAccount.id).limit(quantity)
                           .with_for_update(skip_locked=True)))
    if len(accs) < quantity:
        return []
    for a in accs:
        a.status, a.order_id, a.sold_at = "SOLD", order.id, now()
    return accs


# =================================================================== pesanan
def compute_total(pkg: ProductPackage, qty: int) -> Decimal:
    price = Decimal(pkg.price)
    if pkg.pricing_mode == "PER_1000":
        return (price * qty / Decimal(1000)).quantize(Decimal("1"), rounding=ROUND_CEILING)
    return (price * qty).quantize(Decimal("0.01"))


def _order_number() -> str:
    return "AYK" + now().strftime("%y%m%d") + secrets.token_hex(3).upper()


def _validate_target(product: Product, target: dict[str, str]) -> dict[str, str]:
    clean: dict[str, str] = {}
    for f in product.input_fields or []:
        key = f.get("key")
        val = clean_text(str(target.get(key, "")), 300) or ""
        if f.get("required", True) and not val:
            raise AppError("VALIDATION_ERROR", f"{f.get('label', key)} wajib diisi", 422,
                           details=[{"field": f"target.{key}", "message": "Wajib diisi"}])
        if val and f.get("type") == "email" and ("@" not in val or "." not in val.split("@")[-1]):
            raise AppError("VALIDATION_ERROR", f"{f.get('label', key)} harus berupa email", 422)
        if val and f.get("type") == "number" and not val.isdigit():
            raise AppError("VALIDATION_ERROR", f"{f.get('label', key)} harus berupa angka", 422)
        if val:
            clean[key] = val
    return clean


def create_order(db: Session, user_id: uuid.UUID, package_id: uuid.UUID, quantity: int, target: dict[str, str],
                 note: str | None, source: str = "WEB", api_key_id: uuid.UUID | None = None,
                 idempotency_key: str | None = None, payment_method: str = "BALANCE",
                 discount_code: str | None = None) -> Order:
    """Membuat pesanan secara atomik.

    Urutan: validasi maintenance → produk/paket/kuantitas/target → kunci baris user (FOR UPDATE) → cek saldo
    → kunci baris stok (FOR UPDATE) → baru kemudian saldo & stok dikurangi dalam SATU transaksi database.
    Pesanan dibuat berstatus PENDING; status SUCCESS hanya diberikan oleh admin atau konfirmasi provider.
    """
    ensure_not_maintenance(db)

    if idempotency_key:
        existing = db.scalar(select(Order).where(Order.user_id == user_id, Order.idempotency_key == idempotency_key))
        if existing:
            return existing

    pkg = db.get(ProductPackage, package_id)
    if not pkg or not pkg.is_active:
        raise AppError("PACKAGE_NOT_FOUND", "Paket tidak ditemukan atau tidak aktif", 404)
    product = pkg.product
    if product.status == "COMING_SOON":
        raise AppError("PRODUCT_COMING_SOON", "Produk ini belum tersedia (Coming Soon)", 409)
    if product.status != "AVAILABLE":
        raise AppError("PRODUCT_UNAVAILABLE", "Produk sedang tidak tersedia", 409)
    max_qty = effective_max_qty(pkg)
    if not (pkg.min_qty <= quantity <= max_qty):
        raise AppError("VALIDATION_ERROR", f"Jumlah harus antara {pkg.min_qty} dan {max_qty}", 422)
    clean_target = _validate_target(product, target)
    total = compute_total(pkg, quantity)
    if total <= 0:
        raise AppError("PRICE_NOT_CONFIGURED", "Harga paket belum dikonfigurasi admin", 409)
    subtotal, discount_amt = total, Decimal(0)
    if discount_code and discount_code.strip():
        import discounts
        # Pratinjau validasi (tanpa kunci) agar error kode tampil sebelum stok/saldo disentuh
        discount_amt = Decimal(str(discounts.preview(db, discount_code, user_id, product.category.slug, subtotal)["discount"]))
        total = subtotal - discount_amt
    pay_qris = payment_method == "QRIS" and total > 0   # total 0 (diskon 100%) → langsung lunas
    if pay_qris:
        try:
            dynamic_payload(total)   # validasi payload QRIS sebelum pesanan dibuat
        except QrisError as exc:
            raise AppError("QRIS_UNAVAILABLE", f"QRIS belum bisa dipakai: {exc}", 503) from exc

    provider = None
    if product.fulfillment == "PROVIDER":
        if not pkg.provider_service:
            raise AppError("PROVIDER_NOT_CONFIGURED", "Layanan provider untuk paket ini belum diatur admin", 409)
        provider = pkg.provider_service.provider
        if not provider.is_active:
            raise AppError("PROVIDER_INACTIVE", "Provider layanan sedang tidak aktif", 503)

    auto_accounts = product.track_stock and product.fulfillment == "MANUAL"
    if auto_accounts:
        try:
            ensure_stock_accounts_table()
        except Exception:
            auto_accounts = False

    try:
        user = lock_user(db, user_id)
        if not user.is_active:
            raise AppError("ACCOUNT_DISABLED", "Akun dinonaktifkan", 403)
        if not pay_qris and Decimal(user.balance) < total:
            raise AppError("INSUFFICIENT_BALANCE",
                           f"Saldo tidak mencukupi. Dibutuhkan {rupiah(total)}, saldo Anda {rupiah(user.balance)}", 402)

        order = Order(order_number=_order_number(), user_id=user.id, product_id=product.id, status="PENDING",
                      total_amount=total, payment_method="QRIS" if pay_qris else "BALANCE",
                      payment_status="UNPAID" if pay_qris else "PAID",
                      source=source, api_key_id=api_key_id, idempotency_key=idempotency_key,
                      target_data=clean_target, customer_note=clean_text(note, 500))
        db.add(order)
        db.flush()

        if discount_code and discount_code.strip():
            import discounts
            # Kunci baris kode (FOR UPDATE) lalu validasi ulang → aman dari pemakaian ganda bersamaan
            drow, amt = discounts.reserve(db, discount_code, user.id, product.category.slug, subtotal)
            if amt != discount_amt:
                raise AppError("DISCOUNT_CHANGED", "Kode diskon berubah. Muat ulang lalu coba lagi.", 409)
            discounts.record(db, drow, user.id, order.id, amt, subtotal)

        if product.track_stock:
            change_stock(db, pkg, -quantity, "SALE", f"Pesanan {order.order_number}", order_id=order.id)

        db.add(OrderItem(order_id=order.id, package_id=pkg.id, package_name=pkg.name, pricing_mode=pkg.pricing_mode,
                         unit_price=pkg.price, quantity=quantity, subtotal=subtotal))
        if not pay_qris and total > 0:
            _ledger(db, user, -total, "PURCHASE", order.id, f"Pembelian {product.name} — {pkg.name}")
        db.add(TransactionLog(order_id=order.id, from_status=None, to_status="PENDING", actor_id=user.id,
                              actor_type="API" if source == "API" else "USER",
                              message="Pesanan dibuat, menunggu pembayaran QRIS" if pay_qris else "Pesanan dibuat, saldo ditahan"))
        accs = take_stock_accounts(db, pkg, quantity, order) if auto_accounts and not pay_qris else []
        if accs:
            # Akun premium tersedia di stok → langsung dikirim, pesanan SUCCESS tanpa menunggu admin
            order.status, order.completed_at = "SUCCESS", now()
            order.delivery_note = format_delivery(product, pkg, accs)
            db.add(TransactionLog(order_id=order.id, from_status="PENDING", to_status="SUCCESS", actor_id=None,
                                  actor_type="SYSTEM", message="Akun premium dikirim otomatis dari stok"))
            notify(db, user.id, f"Pesanan {order.order_number} berhasil",
                   order.delivery_note, f"/transactions.html?order={order.id}")
        else:
            body = (f"{product.name} — {pkg.name}. Selesaikan pembayaran QRIS untuk memproses pesanan."
                    if pay_qris else f"{product.name} — {pkg.name}. Status: PENDING (menunggu diproses).")
            notify(db, user.id, f"Pesanan {order.order_number} dibuat", body, f"/transactions.html?order={order.id}")
        db.commit()
    except Exception:
        db.rollback()
        raise

    if provider is not None and not pay_qris:
        submit_to_provider(db, order.id)
    db.refresh(order)
    return order


def _refund(db: Session, order: Order, ratio: Decimal, reason: str, actor: uuid.UUID | None) -> None:
    charged = db.scalar(select(func.count()).select_from(Transaction)
                        .where(Transaction.order_id == order.id, Transaction.type == "PURCHASE"))
    if charged:
        already = db.scalar(select(func.coalesce(func.sum(Transaction.amount), 0))
                            .where(Transaction.order_id == order.id, Transaction.type == "REFUND"))
        max_refund = Decimal(order.total_amount) - Decimal(already or 0)
        amount = min((Decimal(order.total_amount) * ratio).quantize(Decimal("0.01")), max_refund)
        if amount > 0:
            user = lock_user(db, order.user_id)
            _ledger(db, user, amount, "REFUND", order.id, f"Refund {order.order_number}: {reason}", actor)
    # Kembalikan stok bila refund penuh
    if ratio >= 1 and order.product.track_stock:
        for it in order.items:
            if it.package_id:
                pkg = db.get(ProductPackage, it.package_id)
                if pkg:
                    change_stock(db, pkg, it.quantity, "RETURN", f"Pengembalian {order.order_number}", order_id=order.id)


def set_order_status(db: Session, order: Order, new_status: str, actor_id: uuid.UUID | None, actor_type: str,
                     delivery_note: str | None = None, reason: str | None = None,
                     partial_refund_ratio: Decimal | None = None) -> Order:
    old = order.status
    if old == new_status:
        if delivery_note:
            order.delivery_note = delivery_note
        return order
    if new_status not in TRANSITIONS.get(old, set()):
        raise AppError("INVALID_TRANSITION", f"Status {old} tidak dapat diubah menjadi {new_status}", 409)
    order.status = new_status
    if delivery_note is not None:
        order.delivery_note = clean_text(delivery_note, 4000)
    if new_status in ("FAILED", "CANCELLED"):
        order.failure_reason = clean_text(reason, 1000) or ("Dibatalkan" if new_status == "CANCELLED" else "Gagal diproses")
        _refund(db, order, Decimal(1), order.failure_reason, actor_id)
        import discounts
        discounts.release(db, order.id)   # kuota kode diskon dikembalikan
    if new_status == "SUCCESS" and partial_refund_ratio and partial_refund_ratio > 0:
        _refund(db, order, partial_refund_ratio, "Sebagian tidak terkirim (partial)", actor_id)
    if new_status in TERMINAL:
        order.completed_at = now()
    order.processed_by = actor_id if actor_type == "ADMIN" else order.processed_by
    db.add(TransactionLog(order_id=order.id, from_status=old, to_status=new_status, actor_id=actor_id,
                          actor_type=actor_type, message=reason or delivery_note and "Catatan pengiriman diperbarui"))
    labels = {"PROCESSING": "sedang diproses", "SUCCESS": "berhasil", "FAILED": "gagal",
              "CANCELLED": "dibatalkan"}
    notify(db, order.user_id, f"Pesanan {order.order_number} {labels.get(new_status, new_status)}",
           order.delivery_note if new_status == "SUCCESS" else order.failure_reason,
           f"/transactions.html?order={order.id}")
    return order


def deliver_stock_to_order(db: Session, order: Order, actor_id: uuid.UUID | None,
                           actor_type: str = "ADMIN",
                           message: str = "Akun premium dikirim dari stok") -> Order:
    """Kirim akun dari stok untuk pesanan yang sudah dibayar.

    Melempar AppError bila stok akun untuk paket tersebut kosong, sehingga admin tahu
    harus menambah stok terlebih dahulu. Tidak mengambil akun dua kali bila pesanan
    sudah punya catatan pengiriman.
    """
    if order.delivery_note:
        if order.status == "SUCCESS":
            return order
        raise AppError("DELIVERY_EXISTS", "Pesanan ini sudah memiliki catatan pengiriman", 409)
    if order.status in ("CANCELLED", "FAILED"):
        raise AppError("ORDER_CLOSED", "Pesanan sudah dibatalkan/gagal", 409)

    product = order.product
    item = order.items[0] if order.items else None
    if not item or not item.package_id:
        raise AppError("NO_ITEM", "Rincian paket pesanan tidak ditemukan", 409)
    pkg = db.get(ProductPackage, item.package_id)
    if not pkg:
        raise AppError("PACKAGE_NOT_FOUND", "Paket pesanan tidak ditemukan", 409)
    if not (product.track_stock and product.fulfillment == "MANUAL"):
        raise AppError("NOT_STOCK_FULFILLED", "Pesanan ini tidak memakai stok akun", 409)

    ensure_stock_accounts_table()
    accs = take_stock_accounts(db, pkg, item.quantity, order)
    if not accs:
        raise AppError("STOCK_EMPTY",
                       f"Stok akun {product.name} — {pkg.name} kosong. Tambah stok akun di menu Restock, lalu kirim lagi.",
                       409)

    old = order.status
    order.status, order.completed_at = "SUCCESS", now()
    order.delivery_note = format_delivery(product, pkg, accs)
    db.add(TransactionLog(order_id=order.id, from_status=old, to_status="SUCCESS", actor_id=actor_id,
                          actor_type=actor_type, message=message))
    notify(db, order.user_id, f"Pesanan {order.order_number} berhasil",
           order.delivery_note,
           f"/transactions.html?order={order.id}")
    return order


def confirm_qris_payment(db: Session, order: Order, actor_id: uuid.UUID) -> Order:
    """Admin memastikan pembayaran QRIS masuk. Akun stok langsung dikirim bila tersedia."""
    if order.payment_method != "QRIS":
        raise AppError("NOT_QRIS", "Pesanan ini bukan pembayaran QRIS", 409)
    if order.payment_status == "PAID" and order.delivery_note:
        return order
    if order.status in ("CANCELLED", "FAILED"):
        raise AppError("ORDER_CLOSED", "Pesanan sudah dibatalkan/gagal", 409)

    if order.payment_status != "PAID":
        order.payment_status, order.paid_at = "PAID", now()
    order.processed_by = actor_id
    old_status = order.status

    delivered = False
    product = order.product
    if product.track_stock and product.fulfillment == "MANUAL":
        try:
            deliver_stock_to_order(db, order, actor_id, "ADMIN",
                                   "Pembayaran QRIS diterima, akun dikirim otomatis dari stok")
            delivered = True
        except AppError:
            delivered = False

    if not delivered:
        if order.status == "PENDING":
            order.status = "PROCESSING"
        db.add(TransactionLog(order_id=order.id, from_status=old_status, to_status=order.status,
                              actor_id=actor_id, actor_type="ADMIN",
                              message="Pembayaran QRIS dikonfirmasi admin"))
        notify(db, order.user_id, f"Pembayaran {order.order_number} diterima",
               f"{product.name}. Pesanan sedang disiapkan.",
               f"/transactions.html?order={order.id}")
    return order


# =================================================================== adapter provider SMM
class ProviderError(Exception):
    pass


class ProviderAdapter(ABC):
    """Kontrak adapter. Tambahkan kelas baru & daftarkan di ADAPTERS untuk mengganti provider."""

    def __init__(self, provider: Provider):
        self.provider = provider
        key = os.getenv(provider.api_key_env, "")
        if not key:
            raise ProviderError(f"Environment variable {provider.api_key_env} belum diset di server")
        self._key = key

    @abstractmethod
    def services(self) -> list[dict]: ...

    @abstractmethod
    def add_order(self, service_id: str, link: str, quantity: int) -> str: ...

    @abstractmethod
    def status(self, external_order_id: str) -> dict: ...

    @abstractmethod
    def balance(self) -> tuple[Decimal, str]: ...


class SmmV2Adapter(ProviderAdapter):
    """Standar 'SMM Panel API v2' (POST key + action) yang dipakai mayoritas panel SMM, termasuk IndoSMM."""

    def _call(self, **params: Any) -> Any:
        try:
            r = httpx.post(self.provider.api_url, data={"key": self._key, **params}, timeout=20)
            r.raise_for_status()
            data = r.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise ProviderError(f"Gagal menghubungi provider: {exc.__class__.__name__}") from exc
        if isinstance(data, dict) and data.get("error"):
            raise ProviderError(f"Provider menolak: {data['error']}")
        return data

    def services(self) -> list[dict]:
        data = self._call(action="services")
        if not isinstance(data, list):
            raise ProviderError("Format daftar layanan provider tidak dikenali")
        out = []
        for s in data:
            out.append({"external_id": str(s.get("service")), "name": str(s.get("name", ""))[:500],
                        "category": str(s.get("category", ""))[:200], "rate": Decimal(str(s.get("rate", 0) or 0)),
                        "min": int(s.get("min", 1) or 1), "max": int(s.get("max", 1) or 1), "raw": s})
        return out

    def add_order(self, service_id: str, link: str, quantity: int) -> str:
        data = self._call(action="add", service=service_id, link=link, quantity=quantity)
        oid = data.get("order") if isinstance(data, dict) else None
        if not oid:
            raise ProviderError("Provider tidak mengembalikan ID order")
        return str(oid)

    def status(self, external_order_id: str) -> dict:
        data = self._call(action="status", order=external_order_id)
        return data if isinstance(data, dict) else {}

    def balance(self) -> tuple[Decimal, str]:
        data = self._call(action="balance")
        return Decimal(str(data.get("balance", 0))), str(data.get("currency", ""))


ADAPTERS: dict[str, type[ProviderAdapter]] = {"smm_v2": SmmV2Adapter}


def get_adapter(provider: Provider) -> ProviderAdapter:
    cls = ADAPTERS.get(provider.adapter)
    if not cls:
        raise ProviderError(f"Adapter '{provider.adapter}' tidak dikenal")
    return cls(provider)


def submit_to_provider(db: Session, order_id: uuid.UUID) -> None:
    order = db.get(Order, order_id)
    item = order.items[0]
    pkg = db.get(ProductPackage, item.package_id)
    ps = pkg.provider_service
    link = order.target_data.get("link", "")
    po = ProviderOrder(order_id=order.id, provider_id=ps.provider_id, provider_service_id=ps.id,
                       request_payload={"service": ps.external_service_id, "link": link, "quantity": item.quantity})
    db.add(po)
    try:
        ext = get_adapter(ps.provider).add_order(ps.external_service_id, link, item.quantity)
        po.external_order_id, po.status = ext, "SUBMITTED"
        set_order_status(db, order, "PROCESSING", None, "PROVIDER", reason=f"Diteruskan ke provider #{ext}")
    except ProviderError as exc:
        po.status, po.response_payload = "ERROR", {"error": str(exc)}
        set_order_status(db, order, "FAILED", None, "PROVIDER", reason=str(exc))
    db.commit()


def sync_provider_order(db: Session, order: Order) -> Order:
    po = order.provider_order
    if not po or not po.external_order_id or order.status in TERMINAL:
        return order
    provider = db.get(Provider, po.provider_id)
    try:
        data = get_adapter(provider).status(po.external_order_id)
    except ProviderError as exc:
        raise AppError("PROVIDER_ERROR", str(exc), 502) from exc
    st = str(data.get("status", "")).lower()
    po.status = st[:32] or po.status
    po.start_count = int(data["start_count"]) if str(data.get("start_count", "")).isdigit() else po.start_count
    po.remains = int(data["remains"]) if str(data.get("remains", "")).lstrip("-").isdigit() else po.remains
    po.charge = Decimal(str(data["charge"])) if data.get("charge") not in (None, "") else po.charge
    po.response_payload, po.last_checked_at = data, now()
    if st == "completed":
        set_order_status(db, order, "SUCCESS", None, "PROVIDER", delivery_note="Pesanan selesai dikirim provider")
    elif st == "partial":
        qty = order.items[0].quantity
        ratio = Decimal(max(po.remains or 0, 0)) / Decimal(qty) if qty else Decimal(0)
        set_order_status(db, order, "SUCCESS", None, "PROVIDER", delivery_note="Selesai sebagian (partial)",
                         partial_refund_ratio=ratio)
    elif st in ("canceled", "cancelled", "refunded"):
        set_order_status(db, order, "CANCELLED", None, "PROVIDER", reason="Dibatalkan oleh provider")
    db.commit()
    db.refresh(order)
    return order


# =================================================================== payment gateway (struktur)
class PaymentGatewayAdapter(ABC):
    """Kerangka adapter payment gateway untuk Top Up Saldo. Implementasikan create_invoice & verify_callback,
    daftarkan di PAYMENT_GATEWAYS, lalu aktifkan payment_methods & setting 'topup'."""

    @abstractmethod
    def create_invoice(self, reference: str, amount: Decimal, user: User) -> dict: ...

    @abstractmethod
    def verify_callback(self, headers: dict, body: bytes) -> dict: ...


PAYMENT_GATEWAYS: dict[str, type[PaymentGatewayAdapter]] = {}


# =================================================================== object storage
ALLOWED_IMAGES = {b"\x89PNG\r\n\x1a\n": "image/png", b"\xff\xd8\xff": "image/jpeg", b"RIFF": "image/webp"}


def sniff_image(data: bytes) -> str | None:
    for magic, ctype in ALLOWED_IMAGES.items():
        if data.startswith(magic):
            if ctype == "image/webp" and data[8:12] != b"WEBP":
                return None
            return ctype
    return None


def store_image(db: Session, owner_id: uuid.UUID, data: bytes, folder: str) -> str:
    """Simpan gambar ke object storage persisten. Prioritas: S3-compatible (R2/S3/B2).
    Fallback: tabel media_files di Neon (tetap persisten, tidak memakai filesystem sementara Vercel)."""
    s = get_settings()
    if len(data) > s.max_upload_bytes:
        raise AppError("PAYLOAD_TOO_LARGE", f"Ukuran file maksimal {s.max_upload_bytes // 1024} KB", 413)
    ctype = sniff_image(data)
    if not ctype:
        raise AppError("UNSUPPORTED_MEDIA_TYPE", "Hanya PNG, JPEG, atau WEBP yang diizinkan", 415)
    ext = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}[ctype]
    if s.s3_bucket:
        import boto3  # import lambat agar cold start ringan
        client = boto3.client("s3", endpoint_url=s.s3_endpoint or None, region_name=s.s3_region,
                              aws_access_key_id=s.s3_access_key, aws_secret_access_key=s.s3_secret_key)
        key = f"{folder}/{owner_id}/{uuid.uuid4().hex}.{ext}"
        client.put_object(Bucket=s.s3_bucket, Key=key, Body=data, ContentType=ctype, CacheControl="public, max-age=31536000")
        return f"{s.s3_public_base}/{key}"
    mf = MediaFile(owner_id=owner_id, content_type=ctype, size_bytes=len(data), data=data)
    db.add(mf)
    db.flush()
    return f"/api/media/{mf.id}"


# =================================================================== statistik
def admin_overview(db: Session) -> dict:
    row = db.execute(text("""
        SELECT
          (SELECT count(DISTINCT visitor_id) FROM visitor_logs) AS visitors,
          (SELECT count(DISTINCT visitor_id) FROM visitor_logs WHERE created_at >= date_trunc('day', now())) AS visitors_today,
          (SELECT count(*) FROM visitor_logs) AS page_views,
          (SELECT count(*) FROM users) AS users,
          (SELECT count(*) FROM orders) AS orders_total,
          (SELECT count(*) FROM orders WHERE status='SUCCESS') AS orders_success,
          (SELECT count(*) FROM orders WHERE status IN ('PENDING','PROCESSING')) AS orders_pending,
          (SELECT count(*) FROM orders WHERE status IN ('FAILED','CANCELLED')) AS orders_failed,
          (SELECT coalesce(sum(total_amount),0) FROM orders WHERE status='SUCCESS') AS revenue,
          (SELECT count(*) FROM products WHERE status='AVAILABLE') AS products_available,
          (SELECT coalesce(sum(s.quantity),0) FROM product_stock s JOIN product_packages p ON p.id=s.package_id WHERE p.is_active) AS stock_total
    """)).mappings().one()
    _rollup_today(db)
    return {k: (float(v) if isinstance(v, Decimal) else v) for k, v in row.items()}


def _rollup_today(db: Session) -> None:
    db.execute(text("""
        INSERT INTO daily_statistics (stat_date, unique_visitors, page_views, new_users, orders_total, orders_success,
                                      orders_pending, orders_failed, revenue, updated_at)
        SELECT d, 
          (SELECT count(DISTINCT visitor_id) FROM visitor_logs WHERE created_at::date = d),
          (SELECT count(*) FROM visitor_logs WHERE created_at::date = d),
          (SELECT count(*) FROM users WHERE created_at::date = d),
          (SELECT count(*) FROM orders WHERE created_at::date = d),
          (SELECT count(*) FROM orders WHERE created_at::date = d AND status='SUCCESS'),
          (SELECT count(*) FROM orders WHERE created_at::date = d AND status IN ('PENDING','PROCESSING')),
          (SELECT count(*) FROM orders WHERE created_at::date = d AND status IN ('FAILED','CANCELLED')),
          (SELECT coalesce(sum(total_amount),0) FROM orders WHERE created_at::date = d AND status='SUCCESS'),
          now()
        FROM (SELECT current_date AS d) x
        ON CONFLICT (stat_date) DO UPDATE SET unique_visitors=EXCLUDED.unique_visitors, page_views=EXCLUDED.page_views,
          new_users=EXCLUDED.new_users, orders_total=EXCLUDED.orders_total, orders_success=EXCLUDED.orders_success,
          orders_pending=EXCLUDED.orders_pending, orders_failed=EXCLUDED.orders_failed, revenue=EXCLUDED.revenue,
          updated_at=now()
    """))
    db.commit()


def order_series(db: Session, rng: str, user_id: uuid.UUID | None = None) -> dict:
    if rng == "24h":
        step, start, fmt = "1 hour", "date_trunc('hour', now()) - interval '23 hours'", "HH24:00"
        end, trunc = "date_trunc('hour', now())", "hour"
    else:
        days = 6 if rng == "7d" else 29
        step, start, fmt = "1 day", f"current_date - interval '{days} days'", "DD Mon"
        end, trunc = "current_date", "day"
    user_filter = "AND o.user_id = :uid" if user_id else ""
    rows = db.execute(text(f"""
        SELECT to_char(b, '{fmt}') AS label,
               count(o.id) AS total,
               count(o.id) FILTER (WHERE o.status='SUCCESS') AS success,
               count(o.id) FILTER (WHERE o.status IN ('PENDING','PROCESSING')) AS pending,
               count(o.id) FILTER (WHERE o.status IN ('FAILED','CANCELLED')) AS failed,
               coalesce(sum(o.total_amount) FILTER (WHERE o.status='SUCCESS'),0) AS revenue
        FROM generate_series({start}, {end}, interval '{step}') b
        LEFT JOIN orders o ON date_trunc('{trunc}', o.created_at) = b {user_filter}
        GROUP BY b ORDER BY b
    """), {"uid": user_id} if user_id else {}).mappings().all()
    return {"labels": [r["label"] for r in rows], "total": [r["total"] for r in rows],
            "success": [r["success"] for r in rows], "pending": [r["pending"] for r in rows],
            "failed": [r["failed"] for r in rows], "revenue": [float(r["revenue"]) for r in rows]}


def top_products(db: Session, limit: int = 5) -> list[dict]:
    rows = db.execute(text("""
        SELECT p.name, count(o.id) AS orders, coalesce(sum(o.total_amount),0) AS revenue
        FROM orders o JOIN products p ON p.id = o.product_id
        WHERE o.status = 'SUCCESS' GROUP BY p.name ORDER BY orders DESC, revenue DESC LIMIT :l
    """), {"l": limit}).mappings().all()
    return [{"name": r["name"], "orders": r["orders"], "revenue": float(r["revenue"])} for r in rows]
