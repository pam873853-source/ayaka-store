"""Top Up Saldo via payment gateway BuatQris (QRIS dinamis).

Alur: pelanggan pilih nominal → backend membuat QRIS di BuatQris → pelanggan scan & bayar →
BuatQris mengirim webhook bertanda tangan (payment.success) → saldo pelanggan ditambah otomatis.
Halaman juga mengecek status ke BuatQris (maks 1x per 20 detik) sebagai cadangan bila webhook terlambat.
Pengkreditan saldo idempoten: satu transaksi hanya bisa menambah saldo sekali.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

import buatqris
from auth import CurrentUser, get_current_user, maintenance_guard
from database import get_db
from middleware import AppError, client_ip, ok, rate_limit
from models import PaymentTransaction
from schemas import TopupIn
from security import random_base62
from services import _ledger, ensure_not_maintenance, get_setting, lock_user, notify

log = logging.getLogger("ayaka")
router = APIRouter(prefix="/api/topup", tags=["topup"], dependencies=[Depends(maintenance_guard)])
webhook_router = APIRouter(prefix="/api/topup", tags=["topup"])

CHECK_EVERY = timedelta(seconds=21)  # BuatQris: maks 1 cek status / 20 detik per transaksi
_last_check: dict[str, datetime] = {}


def topup_enabled(db: Session) -> bool:
    """Aktif bila kredensial BuatQris diisi di env, kecuali admin menonaktifkannya (setting topup.disabled)."""
    return buatqris.configured() and not get_setting(db, "topup").get("disabled")


def _out(t: PaymentTransaction) -> dict:
    raw = t.raw_callback or {}
    return {"reference": t.reference, "transaction_id": t.gateway_reference, "amount": float(t.amount),
            "fee": float(t.fee), "total_amount": raw.get("total_amount", float(t.amount)),
            "status": t.status, "qr_url": raw.get("qr_url"), "qris_image": raw.get("qris_image"),
            "payment_url": t.checkout_url, "expires_at": t.expires_at, "paid_at": t.paid_at,
            "created_at": t.created_at, "is_test": bool(raw.get("is_test"))}


def _parse_dt(v) -> datetime | None:
    try:
        return datetime.fromisoformat(str(v)) if v else None
    except ValueError:
        return None


def _apply_status(db: Session, trx_id: str, status: str, payload: dict) -> PaymentTransaction | None:
    """Terapkan status dari BuatQris ke payment_transactions. Mengkredit saldo tepat sekali saat lunas."""
    t = db.scalar(select(PaymentTransaction).where(PaymentTransaction.gateway_reference == str(trx_id))
                  .with_for_update())
    if not t:
        return None
    status = (status or "").lower()
    now = datetime.now(timezone.utc)
    raw = dict(t.raw_callback or {})
    raw["last_event"] = {k: payload.get(k) for k in ("event", "status", "amount", "total_amount", "credit_amount",
                                                    "admin_fee", "paid_at", "updated_at", "is_test")}
    t.raw_callback, t.updated_at = raw, now
    if t.status != "PENDING":
        db.commit()
        return t  # sudah final (idempoten)
    if status == "success":
        paid = payload.get("amount")
        if paid is not None and Decimal(str(paid)) < t.amount:
            log.warning("Top up %s: nominal dari gateway (%s) < tagihan (%s) — tidak dikredit", t.reference, paid, t.amount)
            db.commit()
            return t
        user = lock_user(db, t.user_id)
        _ledger(db, user, Decimal(t.amount), "TOPUP", None, f"Top up saldo QRIS {t.reference}")
        t.status, t.paid_at = "PAID", _parse_dt(payload.get("paid_at") or payload.get("updated_at")) or now
        notify(db, user.id, "Top up berhasil", f"Saldo bertambah Rp{int(t.amount):,}".replace(",", ".") + f" ({t.reference}).",
               "transactions.html?tab=mutasi")
    elif status == "expired":
        t.status = "EXPIRED"
    elif status == "failed":
        t.status = "FAILED"
    db.commit()
    db.refresh(t)
    return t


@router.get("")
def topup_info(cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    enabled = topup_enabled(db)
    lo, hi = buatqris.limits()
    history = db.scalars(select(PaymentTransaction).where(PaymentTransaction.user_id == cu.id)
                         .order_by(PaymentTransaction.created_at.desc()).limit(20))
    return ok({"status": "AVAILABLE" if enabled else "COMING_SOON", "gateway": "BuatQris QRIS",
               "min": lo, "max": hi, "sandbox": buatqris.is_test(),
               "presets": [p for p in (10000, 20000, 50000, 100000, 200000, 500000) if lo <= p <= hi],
               "history": [_out(h) for h in history]})


@router.post("")
def create_topup(body: TopupIn, request: Request, cu: CurrentUser = Depends(get_current_user),
                 db: Session = Depends(get_db)):
    ensure_not_maintenance(db)
    if not topup_enabled(db):
        raise AppError("TOPUP_COMING_SOON", "Top up saldo belum tersedia", 503)
    rate_limit(db, f"topup:{cu.id}", 10, 600)
    lo, hi = buatqris.limits()
    amount = int(body.amount)
    if amount != body.amount or amount < lo or amount > hi:
        raise AppError("VALIDATION_ERROR", f"Nominal top up Rp{lo:,} – Rp{hi:,} (bilangan bulat)".replace(",", "."), 422,
                       details=[{"field": "amount", "message": "Nominal tidak valid"}])
    pending = db.scalars(select(PaymentTransaction).where(PaymentTransaction.user_id == cu.id,
                                                          PaymentTransaction.status == "PENDING")).all()
    now = datetime.now(timezone.utc)
    for p in pending:  # tagihan lama yang sudah lewat waktunya ditandai kedaluwarsa
        if p.expires_at and p.expires_at < now:
            p.status, p.updated_at = "EXPIRED", now
    if sum(1 for p in pending if p.status == "PENDING") >= 3:
        db.commit()
        raise AppError("TOO_MANY_PENDING", "Masih ada 3 tagihan top up yang belum dibayar. Bayar atau tunggu kedaluwarsa dulu.", 409)
    reference = "TU" + now.strftime("%y%m%d") + random_base62(6).upper()
    from routes.public import _base_url
    callback = _base_url(request) + "/api/topup/callback/buatqris"
    try:
        d = buatqris.create_qris(amount, f"Top up saldo AYAKA STORE {reference} @{cu.user.username}", callback)
    except buatqris.BuatQrisError as exc:
        db.commit()
        raise AppError("GATEWAY_ERROR", exc.message, 502)
    t = PaymentTransaction(user_id=cu.id, reference=reference, gateway_reference=str(d.get("transaction_id")),
                           amount=Decimal(amount), fee=Decimal(str(d.get("admin_fee") or 0)), status="PENDING",
                           checkout_url=d.get("payment_url"),
                           expires_at=_parse_dt(d.get("expired_at")) or now + timedelta(minutes=30),
                           raw_callback={"total_amount": d.get("total_amount"), "amount_uniq": d.get("amount_uniq"),
                                         "admin_fee": d.get("admin_fee"), "credit_amount": d.get("credit_amount"),
                                         "fee_by": d.get("fee_by"), "qris_method": d.get("qris_method"),
                                         "qr_url": d.get("qr_url"), "qris_image": d.get("qris_image"),
                                         "is_test": buatqris.is_test()})
    db.add(t)
    db.commit()
    db.refresh(t)
    return ok(_out(t))


@router.get("/{reference}")
def topup_status(reference: str, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    """Status top up. Bila masih PENDING, cek ke BuatQris (maks 1x / 20 detik) sebagai cadangan webhook."""
    t = db.scalar(select(PaymentTransaction).where(PaymentTransaction.reference == reference,
                                                   PaymentTransaction.user_id == cu.id))
    if not t:
        raise AppError("NOT_FOUND", "Top up tidak ditemukan", 404)
    now = datetime.now(timezone.utc)
    if t.status == "PENDING" and t.gateway_reference and buatqris.configured():
        last = _last_check.get(t.reference)
        if not last or now - last >= CHECK_EVERY:
            _last_check[t.reference] = now
            try:
                d = buatqris.check_status(t.gateway_reference)
                t = _apply_status(db, t.gateway_reference, d.get("status"), d) or t
            except buatqris.BuatQrisError as exc:
                if exc.retry_after:
                    _last_check[t.reference] = now - CHECK_EVERY + timedelta(seconds=exc.retry_after)
            if t.status == "PENDING" and t.expires_at and t.expires_at < now - timedelta(minutes=2):
                t.status, t.updated_at = "EXPIRED", now
                db.commit()
    return ok(_out(t))


@webhook_router.post("/callback/{gateway}")
async def callback(gateway: str, request: Request, db: Session = Depends(get_db)):
    """Webhook BuatQris. Tanda tangan X-BuatQris-Signature diverifikasi dari body mentah sebelum apa pun."""
    if gateway != buatqris.GATEWAY:
        raise AppError("NOT_FOUND", "Gateway tidak dikenal", 404)
    body = await request.body()
    if not buatqris.verify_signature(body, request.headers.get("x-buatqris-signature", "")):
        log.warning("Webhook BuatQris ditolak: signature tidak valid (ip=%s)", client_ip(request))
        return JSONResponse({"success": False, "message": "invalid signature"}, status_code=401)
    try:
        data = json.loads(body or b"{}")
    except ValueError:
        return JSONResponse({"success": False, "message": "invalid json"}, status_code=400)
    event = str(data.get("event") or "")
    if event.startswith("payment.") and data.get("transaction_id"):
        status = data.get("status") or event.split(".", 1)[1]
        t = _apply_status(db, str(data["transaction_id"]), status, data)
        if not t:
            log.info("Webhook BuatQris untuk transaksi tak dikenal: %s", data.get("transaction_id"))
    return {"success": True}
