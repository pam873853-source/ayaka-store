"""Area pelanggan: profil, foto profil, pengaturan (tema), dashboard, pesanan, mutasi saldo,
statistik pribadi, notifikasi, dan API key milik sendiri."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, Query, Request, UploadFile
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from api_keys import create_api_key, serialize_key
from auth import CurrentUser, get_current_user, maintenance_guard
from database import get_db
from middleware import AppError, ok, rate_limit
from models import ApiKey, Notification, Order, Product, Transaction, TransactionLog, UserProfile, UserSetting
from routes.auth import me_payload
from schemas import ApiKeyIn, OrderIn, ProfileIn, SettingsIn
from qris import QrisError, payment_payload
from security import clean_text
from services import create_order, ser_order, set_order_status, store_image, order_series, sync_provider_order

router = APIRouter(prefix="/api/me", tags=["me"], dependencies=[Depends(maintenance_guard)])


@router.patch("/profile")
def update_profile(body: ProfileIn, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    prof = db.get(UserProfile, cu.id) or UserProfile(user_id=cu.id)
    for f in ("full_name", "phone", "bio"):
        v = getattr(body, f)
        if v is not None:
            setattr(prof, f, clean_text(v, 280))
    prof.updated_at = datetime.now(timezone.utc)
    db.add(prof)
    db.commit()
    db.refresh(cu.user)
    return ok(me_payload(cu.user))


@router.post("/avatar")
async def upload_avatar(file: UploadFile = File(...), cu: CurrentUser = Depends(get_current_user),
                        db: Session = Depends(get_db)):
    rate_limit(db, f"avatar:{cu.id}", 10, 3600)
    data = await file.read(3 * 1024 * 1024 + 1)
    url = store_image(db, cu.id, data, "avatars")
    prof = db.get(UserProfile, cu.id) or UserProfile(user_id=cu.id)
    prof.avatar_url, prof.updated_at = url, datetime.now(timezone.utc)
    db.add(prof)
    db.commit()
    return ok({"avatar_url": url})


@router.get("/settings")
def get_settings_(cu: CurrentUser = Depends(get_current_user)):
    st = cu.user.settings
    return ok({"theme": st.theme if st else "system", "sidebar_collapsed": st.sidebar_collapsed if st else False,
               "notify_order_email": st.notify_order_email if st else True})


@router.patch("/settings")
def update_settings(body: SettingsIn, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    st = db.get(UserSetting, cu.id) or UserSetting(user_id=cu.id)
    for f, v in body.model_dump(exclude_none=True).items():
        setattr(st, f, v)
    st.updated_at = datetime.now(timezone.utc)
    db.add(st)
    db.commit()
    return ok({"theme": st.theme, "sidebar_collapsed": st.sidebar_collapsed, "notify_order_email": st.notify_order_email})


@router.get("/balance")
def my_balance(cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    """Saldo & total belanja real-time (dibaca langsung dari database setiap permintaan)."""
    row = db.execute(text("""
        SELECT coalesce(sum(total_amount) FILTER (WHERE status='SUCCESS'),0) AS spent,
               count(*) FILTER (WHERE status IN ('PENDING','PROCESSING')) AS active
        FROM orders WHERE user_id = :u"""), {"u": cu.id}).mappings().one()
    db.refresh(cu.user)
    return ok({"balance": float(cu.user.balance), "total_spent": float(row["spent"]), "active_orders": row["active"],
               "server_time": datetime.now(timezone.utc)})


@router.get("/dashboard")
def dashboard(cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    row = db.execute(text("""
        SELECT count(*) AS total,
               count(*) FILTER (WHERE status='SUCCESS') AS success,
               count(*) FILTER (WHERE status IN ('PENDING','PROCESSING')) AS pending,
               count(*) FILTER (WHERE status IN ('FAILED','CANCELLED')) AS failed,
               coalesce(sum(total_amount) FILTER (WHERE status='SUCCESS'),0) AS spent
        FROM orders WHERE user_id = :u"""), {"u": cu.id}).mappings().one()
    recent = db.scalars(select(Order).where(Order.user_id == cu.id).order_by(Order.created_at.desc()).limit(5))
    unread = db.scalar(select(func.count()).select_from(Notification)
                       .where(Notification.user_id == cu.id, Notification.read_at.is_(None)))
    return ok({"stats": {"total_orders": row["total"], "success_orders": row["success"], "pending_orders": row["pending"],
                         "failed_orders": row["failed"], "total_spent": float(row["spent"])},
               "balance": float(cu.user.balance), "account": {"status": "AKTIF" if cu.user.is_active else "NONAKTIF",
                                                              "member_since": cu.user.created_at},
               "recent_orders": [ser_order(o) for o in recent], "unread_notifications": unread})


@router.get("/stats")
def my_stats(range: str = Query("7d", pattern="^(24h|7d|30d)$"), cu: CurrentUser = Depends(get_current_user),
             db: Session = Depends(get_db)):
    by_cat = db.execute(text("""
        SELECT c.name, count(o.id) AS orders, coalesce(sum(o.total_amount) FILTER (WHERE o.status='SUCCESS'),0) AS spent
        FROM orders o JOIN products p ON p.id=o.product_id JOIN product_categories c ON c.id=p.category_id
        WHERE o.user_id=:u GROUP BY c.name ORDER BY orders DESC"""), {"u": cu.id}).mappings().all()
    return ok({"series": order_series(db, range, cu.id),
               "by_category": [{"name": r["name"], "orders": r["orders"], "spent": float(r["spent"])} for r in by_cat]})


# ------------------------------------------------------------------ pesanan
def _attach_qris(data: dict, order: Order) -> dict:
    if order.payment_method == "QRIS" and order.payment_status == "UNPAID":
        try:
            data["qris"] = {**payment_payload(order.total_amount), "amount": float(order.total_amount)}
        except QrisError as exc:
            raise AppError("QRIS_UNAVAILABLE", f"QR pembayaran gagal dibuat: {exc}", 503) from exc
    return data


@router.post("/orders", status_code=201)
def place_order(body: OrderIn, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    rate_limit(db, f"order:{cu.id}", 10, 60)
    order = create_order(db, cu.id, body.package_id, body.quantity, body.target, body.note, "WEB",
                         idempotency_key=body.idempotency_key, payment_method="QRIS",
                         discount_code=body.discount_code)
    return ok(_attach_qris(ser_order(order), order))


@router.get("/orders")
def my_orders(status: str | None = Query(None, pattern="^(PENDING|PROCESSING|SUCCESS|FAILED|CANCELLED)$"),
              product: str | None = Query(None, max_length=120, pattern="^[a-z0-9-]+$"),
              page: int = Query(1, ge=1), per_page: int = Query(20, ge=1, le=100),
              cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    q = select(Order).where(Order.user_id == cu.id)
    if status:
        q = q.where(Order.status == status)
    if product:
        q = q.where(Order.product_id.in_(select(Product.id).where(Product.slug == product)))
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    rows = db.scalars(q.order_by(Order.created_at.desc()).offset((page - 1) * per_page).limit(per_page))
    return ok([ser_order(o) for o in rows], page=page, per_page=per_page, total=total)


@router.get("/orders/{order_id}")
def my_order(order_id: uuid.UUID, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    o = db.get(Order, order_id)
    if not o or o.user_id != cu.id:
        raise AppError("NOT_FOUND", "Pesanan tidak ditemukan", 404)
    if o.provider_order and o.status == "PROCESSING":
        try:
            o = sync_provider_order(db, o)
        except AppError:
            pass
    logs = db.scalars(select(TransactionLog).where(TransactionLog.order_id == o.id).order_by(TransactionLog.created_at))
    d = _attach_qris(ser_order(o), o)
    d["timeline"] = [{"from": l.from_status, "to": l.to_status, "actor": l.actor_type, "message": l.message,
                      "at": l.created_at} for l in logs]
    return ok(d)


@router.post("/orders/{order_id}/cancel")
def cancel_order(order_id: uuid.UUID, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    o = db.scalar(select(Order).where(Order.id == order_id).with_for_update(of=Order))
    if not o or o.user_id != cu.id:
        raise AppError("NOT_FOUND", "Pesanan tidak ditemukan", 404)
    if o.status != "PENDING" or o.product.fulfillment != "MANUAL":
        raise AppError("CANNOT_CANCEL", "Hanya pesanan PENDING (belum diproses) yang dapat dibatalkan", 409)
    set_order_status(db, o, "CANCELLED", cu.id, "USER", reason="Dibatalkan oleh pelanggan")
    db.commit()
    return ok(ser_order(o))


@router.get("/transactions")
def my_transactions(page: int = Query(1, ge=1), per_page: int = Query(20, ge=1, le=100),
                    cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    q = select(Transaction).where(Transaction.user_id == cu.id)
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    rows = db.scalars(q.order_by(Transaction.created_at.desc()).offset((page - 1) * per_page).limit(per_page))
    return ok([{"id": str(t.id), "type": t.type, "amount": float(t.amount), "balance_after": float(t.balance_after),
                "description": t.description, "order_id": str(t.order_id) if t.order_id else None,
                "created_at": t.created_at} for t in rows], page=page, total=total)


# ------------------------------------------------------------------ notifikasi
@router.get("/notifications")
def notifications(cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(Notification).where(Notification.user_id == cu.id)
                      .order_by(Notification.created_at.desc()).limit(30))
    return ok([{"id": str(n.id), "title": n.title, "body": n.body, "link": n.link, "read": n.read_at is not None,
                "created_at": n.created_at} for n in rows])


@router.post("/notifications/read-all")
def read_all(cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    db.execute(text("UPDATE notifications SET read_at = now() WHERE user_id = :u AND read_at IS NULL"), {"u": cu.id})
    db.commit()
    return ok({"done": True})


# ------------------------------------------------------------------ API key milik sendiri
@router.get("/api-keys")
def list_keys(cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(ApiKey).where(ApiKey.user_id == cu.id).order_by(ApiKey.created_at.desc()))
    return ok([serialize_key(k) for k in rows])


@router.post("/api-keys", status_code=201)
def new_key(body: ApiKeyIn, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    if "apikeys.own" not in cu.permissions:
        raise AppError("FORBIDDEN", "Anda tidak diizinkan membuat API key", 403)
    active = db.scalar(select(func.count()).select_from(ApiKey).where(ApiKey.user_id == cu.id, ApiKey.status == "ACTIVE"))
    if active >= 5:
        raise AppError("LIMIT_REACHED", "Maksimal 5 API key aktif per akun", 409)
    key, plain = create_api_key(db, cu.user, clean_text(body.name, 80), list(body.scopes), body.rate_limit_per_minute)
    db.commit()
    return ok({**serialize_key(key), "api_key": plain,
               "warning": "Simpan API key ini sekarang. Key tidak akan ditampilkan lagi."})


def _own_key(db: Session, cu: CurrentUser, key_id: uuid.UUID) -> ApiKey:
    k = db.get(ApiKey, key_id)
    if not k or k.user_id != cu.id:
        raise AppError("NOT_FOUND", "API key tidak ditemukan", 404)
    return k


@router.post("/api-keys/{key_id}/revoke")
def revoke_key(key_id: uuid.UUID, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    k = _own_key(db, cu, key_id)
    k.status, k.revoked_at = "REVOKED", datetime.now(timezone.utc)
    db.commit()
    return ok(serialize_key(k))


@router.post("/api-keys/{key_id}/regenerate", status_code=201)
def regenerate_key(key_id: uuid.UUID, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    old = _own_key(db, cu, key_id)
    if old.status != "ACTIVE":
        raise AppError("KEY_REVOKED", "API key yang sudah dicabut tidak dapat diregenerasi", 409)
    old.status, old.revoked_at = "REVOKED", datetime.now(timezone.utc)
    key, plain = create_api_key(db, cu.user, old.name, list(old.scopes), old.rate_limit_per_minute)
    db.commit()
    return ok({**serialize_key(key), "api_key": plain,
               "warning": "Key lama sudah dicabut. Simpan key baru ini sekarang."})
