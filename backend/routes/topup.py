"""Top Up Saldo — struktur siap dihubungkan ke payment gateway. Saat ini COMING SOON.
Tidak ada pembayaran palsu: endpoint pembuatan invoice menolak selama gateway belum aktif."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from auth import CurrentUser, get_current_user, maintenance_guard
from database import get_db
from middleware import AppError, ok
from models import PaymentMethod, PaymentTransaction
from schemas import TopupIn
from services import PAYMENT_GATEWAYS, ensure_not_maintenance, get_setting

router = APIRouter(prefix="/api/topup", tags=["topup"], dependencies=[Depends(maintenance_guard)])


@router.get("")
def topup_info(cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    enabled = bool(get_setting(db, "topup").get("enabled")) and bool(PAYMENT_GATEWAYS)
    methods = db.scalars(select(PaymentMethod).where(PaymentMethod.is_active.is_(True))) if enabled else []
    history = db.scalars(select(PaymentTransaction).where(PaymentTransaction.user_id == cu.id)
                         .order_by(PaymentTransaction.created_at.desc()).limit(20))
    return ok({"status": "AVAILABLE" if enabled else "COMING_SOON",
               "methods": [{"code": m.code, "name": m.name, "min": float(m.min_amount), "max": float(m.max_amount)}
                           for m in methods],
               "history": [{"reference": h.reference, "amount": float(h.amount), "status": h.status,
                            "created_at": h.created_at} for h in history]})


@router.post("")
def create_topup(body: TopupIn, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    ensure_not_maintenance(db)
    if not get_setting(db, "topup").get("enabled") or not PAYMENT_GATEWAYS:
        raise AppError("TOPUP_COMING_SOON", "Top up saldo belum tersedia (Coming Soon)", 503)
    method = db.scalar(select(PaymentMethod).where(PaymentMethod.code == body.method_code, PaymentMethod.is_active.is_(True)))
    if not method or method.gateway not in PAYMENT_GATEWAYS:
        raise AppError("METHOD_NOT_AVAILABLE", "Metode pembayaran tidak tersedia", 409)
    raise AppError("NOT_IMPLEMENTED", "Adapter gateway belum diimplementasikan", 501)


@router.post("/callback/{gateway}")
async def callback(gateway: str, request: Request):
    """Webhook payment gateway. Wajib memverifikasi signature via adapter sebelum mengkredit saldo."""
    if gateway not in PAYMENT_GATEWAYS:
        raise AppError("NOT_FOUND", "Gateway tidak dikenal", 404)
    raise AppError("NOT_IMPLEMENTED", "Adapter gateway belum diimplementasikan", 501)
