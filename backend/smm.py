"""Integrasi IndoSMM (https://indosmm.id/api/v2) — SMM Panel API v2.

Alur:
- Seluruh layanan IndoSMM disinkron ke tabel provider_services (upsert massal). Sinkron otomatis berjalan
  saat data lebih tua dari `sync_minutes` (default 5 menit) atau manual dari panel admin, sehingga daftar,
  harga, min/max selalu mengikuti IndoSMM.
- API key dibaca HANYA dari environment variable INDOSMM_API_KEY. Bila belum diisi, tidak ada layanan SMM
  yang ditampilkan dan pemesanan ditolak.
- Harga jual = rate IndoSMM × (1 + markup%/100), dibulatkan ke atas ke rupiah penuh. Markup diatur admin.
- Pesanan: validasi → saldo dikunci & dipotong dalam satu transaksi DB (status PENDING) → diteruskan ke
  IndoSMM (action=add). Bila IndoSMM menolak → FAILED + refund otomatis. Status selanjutnya diambil dari
  IndoSMM (action=status) — SUCCESS hanya bila IndoSMM melaporkan Completed/Partial.
"""
from __future__ import annotations

import logging
import os
import uuid
from datetime import datetime, timedelta, timezone
from decimal import ROUND_CEILING, Decimal
from typing import Any

import httpx
from sqlalchemy import bindparam, func, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from config import get_settings
from middleware import AppError
from models import (Order, OrderItem, Product, ProductCategory, Provider, ProviderOrder, ProviderService,
                    TransactionLog)
from security import clean_text

log = logging.getLogger("ayaka.smm")

PROVIDER_NAME = "IndoSMM"
ANCHOR_SLUG = "smm-indosmm"
DEFAULT_SETTINGS = {"markup_percent": 0, "sync_minutes": 5, "enabled": True}
# Jenis layanan yang bisa dipesan otomatis dari website (format parameter sesuai dokumentasi IndoSMM)
SUPPORTED_TYPES = {"default", "package", "custom comments"}
SYNC_LOCK_KEY = 74321901


# ------------------------------------------------------------------ util
def _now() -> datetime:
    return datetime.now(timezone.utc)


def api_key() -> str:
    return os.getenv(get_settings().indosmm_key_env, "").strip()


def configured() -> bool:
    return bool(api_key())


def smm_settings(db: Session) -> dict:
    from services import get_setting
    return {**DEFAULT_SETTINGS, **get_setting(db, "smm", {})}


def sync_state(db: Session) -> dict:
    from services import get_setting
    return get_setting(db, "smm_sync", {})


def sell_rate(rate: Decimal, markup_percent: float) -> Decimal:
    v = Decimal(rate) * (Decimal(1) + Decimal(str(markup_percent)) / Decimal(100))
    return v.quantize(Decimal("1"), rounding=ROUND_CEILING) if v >= 1 else v.quantize(Decimal("0.01"), rounding=ROUND_CEILING)


def service_type(s: ProviderService) -> str:
    return str((s.raw or {}).get("type") or "Default")


def price_for(s: ProviderService, quantity: int, markup: float) -> Decimal:
    rate = sell_rate(Decimal(s.rate_per_1000), markup)
    if service_type(s).lower() == "package":
        return rate.quantize(Decimal("1"), rounding=ROUND_CEILING)
    return (rate * quantity / Decimal(1000)).quantize(Decimal("1"), rounding=ROUND_CEILING)


# ------------------------------------------------------------------ klien API IndoSMM
class IndoSmmError(Exception):
    pass


class IndoSmmClient:
    """Port Python dari class Api PHP IndoSMM (POST key + action, respons JSON)."""

    def __init__(self, key: str | None = None, url: str | None = None):
        self.key = key or api_key()
        self.url = url or get_settings().indosmm_api_url
        if not self.key:
            raise IndoSmmError("INDOSMM_API_KEY belum diisi di environment server")

    def _call(self, timeout: float = 20, **params: Any) -> Any:
        try:
            r = httpx.post(self.url, data={"key": self.key, **{k: str(v) for k, v in params.items()}},
                           timeout=timeout, headers={"User-Agent": "AYAKA-STORE/1.0"}, follow_redirects=True)
            data = r.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise IndoSmmError(f"Gagal menghubungi IndoSMM ({exc.__class__.__name__})") from exc
        if isinstance(data, dict) and data.get("error"):
            raise IndoSmmError(f"IndoSMM: {data['error']}")
        return data

    def services(self) -> list[dict]:
        data = self._call(timeout=45, action="services")
        if not isinstance(data, list):
            raise IndoSmmError("Format daftar layanan IndoSMM tidak dikenali")
        return data

    def balance(self) -> dict:
        return self._call(action="balance")

    def add(self, **params: Any) -> dict:
        return self._call(action="add", **params)

    def status(self, order_id: str) -> dict:
        return self._call(action="status", order=order_id)

    def multi_status(self, order_ids: list[str]) -> dict:
        return self._call(action="status", orders=",".join(order_ids))

    def refill(self, order_id: str) -> dict:
        return self._call(action="refill", order=order_id)

    def cancel(self, order_ids: list[str]) -> Any:
        return self._call(action="cancel", orders=",".join(order_ids))


# ------------------------------------------------------------------ provider & produk jangkar
def ensure_provider(db: Session) -> Provider:
    s = get_settings()
    p = db.scalar(select(Provider).where(Provider.name == PROVIDER_NAME))
    if not p:
        p = Provider(name=PROVIDER_NAME, adapter="smm_v2", api_url=s.indosmm_api_url, api_key_env=s.indosmm_key_env,
                     is_active=True)
        db.add(p)
        db.flush()
    return p


def ensure_anchor_product(db: Session) -> Product:
    """Produk induk untuk seluruh pesanan SMM IndoSMM (dipakai sebagai product_id pesanan)."""
    prod = db.scalar(select(Product).where(Product.slug == ANCHOR_SLUG))
    if not prod:
        cat = db.scalar(select(ProductCategory).where(ProductCategory.slug == "smm-panel"))
        prod = Product(category_id=cat.id, slug=ANCHOR_SLUG, name="SMM Panel", status="AVAILABLE",
                       short_desc="Layanan media sosial real-time dari IndoSMM", track_stock=False,
                       fulfillment="PROVIDER", input_fields=[{"key": "link", "label": "Link / Username target"}],
                       sort_order=0)
        db.add(prod)
        db.flush()
    return prod


# ------------------------------------------------------------------ sinkron layanan
def _to_int(v: Any, default: int) -> int:
    try:
        return int(float(str(v)))
    except (TypeError, ValueError):
        return default


def _to_dec(v: Any) -> Decimal:
    try:
        return Decimal(str(v or 0))
    except Exception:  # noqa: BLE001
        return Decimal(0)


def sync_services(db: Session, force: bool = False) -> dict:
    """Sinkron seluruh layanan IndoSMM. Aman dipanggil paralel (advisory lock)."""
    from services import put_setting
    if not configured():
        return {"synced": False, "reason": "not_configured"}
    st, cfg = sync_state(db), smm_settings(db)
    last = st.get("last_sync_at")
    if not force and last:
        try:
            if _now() - datetime.fromisoformat(last) < timedelta(minutes=int(cfg["sync_minutes"])):
                return {"synced": False, "reason": "fresh"}
        except ValueError:
            pass
    if not db.scalar(text("SELECT pg_try_advisory_xact_lock(:k)"), {"k": SYNC_LOCK_KEY}):
        return {"synced": False, "reason": "in_progress"}
    provider = ensure_provider(db)
    started = _now()
    try:
        items = IndoSmmClient().services()
    except IndoSmmError as exc:
        provider.last_error = str(exc)
        put_setting(db, "smm_sync", {**st, "last_error": str(exc), "last_attempt_at": started.isoformat()}, None)
        db.commit()
        raise
    rows, seen = [], set()
    for it in items:
        sid = str(it.get("service") or "").strip()
        if not sid or sid in seen:
            continue
        seen.add(sid)
        mn = max(_to_int(it.get("min"), 1), 1)
        rows.append({"provider_id": provider.id, "external_service_id": sid[:64],
                     "name": str(it.get("name") or "")[:1000], "category": str(it.get("category") or "Lainnya")[:300],
                     "rate_per_1000": _to_dec(it.get("rate")), "min_qty": mn,
                     "max_qty": max(_to_int(it.get("max"), mn), mn), "raw": it, "is_active": True,
                     "synced_at": started})
    for i in range(0, len(rows), 1000):
        chunk = rows[i:i + 1000]
        stmt = pg_insert(ProviderService).values(chunk)
        stmt = stmt.on_conflict_do_update(
            constraint="uq_provider_service",
            set_={c: stmt.excluded[c] for c in ("name", "category", "rate_per_1000", "min_qty", "max_qty", "raw",
                                                "is_active", "synced_at")})
        db.execute(stmt)
    # Layanan yang sudah tidak ada di IndoSMM dinonaktifkan (tidak dihapus agar riwayat pesanan tetap utuh)
    db.execute(update(ProviderService).where(ProviderService.provider_id == provider.id,
                                             ProviderService.synced_at < started).values(is_active=False))
    provider.last_error, provider.last_checked_at, provider.is_active = None, _now(), True
    state = {"last_sync_at": started.isoformat(), "count": len(rows), "last_error": None,
             "duration_ms": int((_now() - started).total_seconds() * 1000)}
    put_setting(db, "smm_sync", state, None)
    db.commit()
    log.info("IndoSMM sync: %s layanan", len(rows))
    return {"synced": True, **state}


def maybe_sync(db: Session) -> None:
    """Sinkron otomatis saat data kedaluwarsa. Kegagalan tidak memutus tampilan data terakhir."""
    try:
        sync_services(db)
    except IndoSmmError as exc:
        log.warning("Sinkron otomatis IndoSMM gagal: %s", exc)
    except Exception:  # noqa: BLE001
        db.rollback()
        log.exception("Sinkron otomatis IndoSMM error")


# ------------------------------------------------------------------ katalog
def _provider_id(db: Session) -> uuid.UUID | None:
    return db.scalar(select(Provider.id).where(Provider.name == PROVIDER_NAME))


def ser_service(s: ProviderService, markup: float) -> dict:
    raw = s.raw or {}
    typ = service_type(s)
    return {"id": s.external_service_id, "name": s.name, "category": s.category, "type": typ,
            "rate_per_1000": float(sell_rate(Decimal(s.rate_per_1000), markup)),
            "price_unit": "paket" if typ.lower() == "package" else "per 1000",
            "min": s.min_qty, "max": s.max_qty, "refill": bool(raw.get("refill")), "cancel": bool(raw.get("cancel")),
            "description": clean_text(str(raw.get("description") or raw.get("desc") or ""), 2000),
            "orderable": typ.lower() in SUPPORTED_TYPES}


# Platform sosial media untuk grid kategori di halaman SMM. Urutan penting: platform di atas
# didahulukan (mis. "Instagram Threads" masuk Threads, bukan Instagram). "lainnya" = tidak cocok semuanya.
SMM_PLATFORMS: dict[str, list[str]] = {
    "threads": ["threads"],
    "instagram": ["instagram"],
    "tiktok": ["tiktok", "tik tok"],
    "youtube": ["youtube"],
    "facebook": ["facebook"],
    "telegram": ["telegram"],
    "twitter": ["twitter", "x.com"],
    "whatsapp": ["whatsapp"],
    "shopee": ["shopee"],
    "spotify": ["spotify"],
    "discord": ["discord"],
    "twitch": ["twitch"],
    "linkedin": ["linkedin"],
    "pinterest": ["pinterest"],
    "snapchat": ["snapchat"],
    "soundcloud": ["soundcloud"],
    "google": ["google"],
    "website": ["website", "traffic", "web "],
}


def _platform_cond(platform: str):
    """Kondisi SQL kategori untuk satu platform (memperhitungkan prioritas platform sebelumnya)."""
    from sqlalchemy import and_, not_
    keys = list(SMM_PLATFORMS)
    col = ProviderService.category
    match = lambda kws: or_(*[col.ilike(f"%{k}%") for k in kws])  # noqa: E731
    if platform == "lainnya":
        return not_(or_(*[match(SMM_PLATFORMS[k]) for k in keys]))
    if platform not in SMM_PLATFORMS:
        return None
    before = keys[:keys.index(platform)]
    cond = match(SMM_PLATFORMS[platform])
    return and_(cond, not_(or_(*[match(SMM_PLATFORMS[k]) for k in before]))) if before else cond


def list_services(db: Session, q: str | None, category: str | None, page: int, per_page: int,
                  sort: str, platform: str | None = None) -> tuple[list[dict], int]:
    pid = _provider_id(db)
    if not pid:
        return [], 0
    cond = [ProviderService.provider_id == pid, ProviderService.is_active.is_(True)]
    if category:
        cond.append(ProviderService.category == category)
    if platform:
        pc = _platform_cond(platform)
        if pc is not None:
            cond.append(pc)
    if q:
        terms = [t for t in q.split() if t][:6]
        for t in terms:
            like = f"%{t}%"
            cond.append(or_(ProviderService.name.ilike(like), ProviderService.category.ilike(like),
                            ProviderService.external_service_id == t))
    total = db.scalar(select(func.count()).select_from(ProviderService).where(*cond)) or 0
    order = {"price_asc": [ProviderService.rate_per_1000.asc()], "price_desc": [ProviderService.rate_per_1000.desc()],
             "id": [func.length(ProviderService.external_service_id), ProviderService.external_service_id]
             }.get(sort, [ProviderService.category, func.length(ProviderService.external_service_id),
                          ProviderService.external_service_id])
    rows = db.scalars(select(ProviderService).where(*cond).order_by(*order)
                      .offset((page - 1) * per_page).limit(per_page))
    markup = float(smm_settings(db)["markup_percent"])
    return [ser_service(s, markup) for s in rows], total


def categories(db: Session) -> list[dict]:
    pid = _provider_id(db)
    if not pid:
        return []
    rows = db.execute(select(ProviderService.category, func.count()).where(
        ProviderService.provider_id == pid, ProviderService.is_active.is_(True))
        .group_by(ProviderService.category).order_by(ProviderService.category)).all()
    return [{"name": c, "count": n} for c, n in rows]


def get_service(db: Session, external_id: str) -> ProviderService | None:
    pid = _provider_id(db)
    if not pid:
        return None
    return db.scalar(select(ProviderService).where(ProviderService.provider_id == pid,
                                                   ProviderService.external_service_id == external_id))


# ------------------------------------------------------------------ pesanan
def _parse_comments(raw: str | None) -> list[str]:
    return [ln.strip() for ln in (raw or "").splitlines() if ln.strip()][:10000]


def create_smm_order(db: Session, user_id: uuid.UUID, service_id: str, link: str, quantity: int,
                     comments: str | None = None, idempotency_key: str | None = None,
                     source: str = "WEB", api_key_id: uuid.UUID | None = None) -> Order:
    from services import _ledger, _order_number, ensure_not_maintenance, lock_user, rupiah, set_order_status
    ensure_not_maintenance(db)
    if not configured():
        raise AppError("SMM_NOT_CONFIGURED", "Layanan SMM belum aktif (API IndoSMM belum dikonfigurasi admin)", 503)
    cfg = smm_settings(db)
    if not cfg.get("enabled", True):
        raise AppError("SMM_DISABLED", "Layanan SMM sedang dinonaktifkan admin", 503)
    if idempotency_key:
        ex = db.scalar(select(Order).where(Order.user_id == user_id, Order.idempotency_key == idempotency_key))
        if ex:
            return ex
    svc = get_service(db, service_id)
    if not svc or not svc.is_active:
        raise AppError("SERVICE_NOT_FOUND", "Layanan tidak ditemukan atau sudah tidak tersedia di IndoSMM", 404)
    typ = service_type(svc).lower()
    if typ not in SUPPORTED_TYPES:
        raise AppError("SERVICE_TYPE_UNSUPPORTED", f"Layanan bertipe '{service_type(svc)}' belum dapat dipesan dari website", 409)
    link = (clean_text(link, 500) or "").strip()
    if len(link) < 3 or any(c.isspace() for c in link):
        raise AppError("VALIDATION_ERROR", "Link / username target tidak valid", 422,
                       details=[{"field": "link", "message": "Tidak valid"}])
    params: dict[str, Any] = {"service": svc.external_service_id, "link": link}
    comment_lines: list[str] = []
    if typ == "package":
        quantity = 1
    elif typ == "custom comments":
        comment_lines = _parse_comments(comments)
        quantity = len(comment_lines)
        if not comment_lines:
            raise AppError("VALIDATION_ERROR", "Isi komentar (satu komentar per baris)", 422,
                           details=[{"field": "comments", "message": "Wajib diisi"}])
        params["comments"] = "\n".join(comment_lines)
    else:
        params["quantity"] = quantity
    if typ != "package" and not (svc.min_qty <= quantity <= svc.max_qty):
        raise AppError("VALIDATION_ERROR", f"Jumlah harus antara {svc.min_qty:,} dan {svc.max_qty:,}".replace(",", "."), 422,
                       details=[{"field": "quantity", "message": "Di luar batas min/maks"}])
    markup = float(cfg["markup_percent"])
    total = price_for(svc, quantity, markup)
    if total <= 0:
        raise AppError("PRICE_NOT_CONFIGURED", "Harga layanan tidak valid", 409)
    anchor = ensure_anchor_product(db)
    provider = ensure_provider(db)
    try:
        user = lock_user(db, user_id)
        if not user.is_active:
            raise AppError("ACCOUNT_DISABLED", "Akun dinonaktifkan", 403)
        if Decimal(user.balance) < total:
            raise AppError("INSUFFICIENT_BALANCE",
                           f"Saldo tidak mencukupi. Dibutuhkan {rupiah(total)}, saldo Anda {rupiah(user.balance)}", 402)
        order = Order(order_number=_order_number(), user_id=user.id, product_id=anchor.id, status="PENDING",
                      total_amount=total, source=source, api_key_id=api_key_id, idempotency_key=idempotency_key,
                      target_data={"link": link, "service_id": svc.external_service_id, "service": svc.name[:300],
                                   "category": (svc.category or "")[:200], **({"comments": len(comment_lines)} if comment_lines else {})})
        db.add(order)
        db.flush()
        db.add(OrderItem(order_id=order.id, package_id=None, package_name=svc.name[:120],
                         pricing_mode="FIXED" if typ == "package" else "PER_1000",
                         unit_price=sell_rate(Decimal(svc.rate_per_1000), markup), quantity=quantity, subtotal=total))
        _ledger(db, user, -total, "PURCHASE", order.id, f"SMM #{svc.external_service_id} — {svc.name[:80]}")
        db.add(TransactionLog(order_id=order.id, from_status=None, to_status="PENDING", actor_id=user.id,
                              actor_type="API" if source == "API" else "USER", message="Pesanan SMM dibuat, saldo ditahan"))
        po = ProviderOrder(order_id=order.id, provider_id=provider.id, provider_service_id=svc.id,
                           request_payload={k: (v if k != "comments" else f"{len(comment_lines)} baris") for k, v in params.items()},
                           status="QUEUED")
        db.add(po)
        db.commit()
    except Exception:
        db.rollback()
        raise

    # Teruskan ke IndoSMM setelah saldo tertahan. Gagal → FAILED + refund otomatis.
    try:
        res = IndoSmmClient().add(**params)
        ext = str(res.get("order") or "") if isinstance(res, dict) else ""
        if not ext:
            raise IndoSmmError("IndoSMM tidak mengembalikan ID order")
        po.external_order_id, po.status, po.response_payload = ext, "SUBMITTED", res
        set_order_status(db, order, "PROCESSING", None, "PROVIDER", reason=f"Diteruskan ke IndoSMM #{ext}")
    except IndoSmmError as exc:
        po.status, po.response_payload = "ERROR", {"error": str(exc)}
        set_order_status(db, order, "FAILED", None, "PROVIDER", reason=str(exc))
    db.commit()
    db.refresh(order)
    return order


def _apply_status(db: Session, order: Order, data: dict) -> None:
    from services import TERMINAL, set_order_status
    po = order.provider_order
    if not po or order.status in TERMINAL or not isinstance(data, dict) or data.get("error"):
        return
    st = str(data.get("status", "")).strip().lower()
    po.status = st[:32] or po.status
    if str(data.get("start_count", "")).lstrip("-").isdigit():
        po.start_count = int(data["start_count"])
    if str(data.get("remains", "")).lstrip("-").isdigit():
        po.remains = int(data["remains"])
    if data.get("charge") not in (None, ""):
        po.charge = _to_dec(data["charge"])
    po.response_payload, po.last_checked_at = data, _now()
    if st == "completed":
        set_order_status(db, order, "SUCCESS", None, "PROVIDER", delivery_note="Pesanan selesai diproses IndoSMM")
    elif st == "partial":
        qty = order.items[0].quantity if order.items else 0
        ratio = Decimal(max(po.remains or 0, 0)) / Decimal(qty) if qty else Decimal(0)
        set_order_status(db, order, "SUCCESS", None, "PROVIDER",
                         delivery_note=f"Selesai sebagian (partial), sisa {po.remains or 0} dikembalikan ke saldo",
                         partial_refund_ratio=min(ratio, Decimal(1)))
    elif st in ("canceled", "cancelled", "refunded"):
        set_order_status(db, order, "CANCELLED", None, "PROVIDER", reason="Dibatalkan oleh IndoSMM, saldo dikembalikan")


def refresh_orders(db: Session, orders: list[Order]) -> int:
    """Ambil status terbaru dari IndoSMM (multi status, maks 100 per panggilan)."""
    active = [o for o in orders if o.provider_order and o.provider_order.external_order_id
              and o.status in ("PENDING", "PROCESSING")]
    if not active or not configured():
        return 0
    client = IndoSmmClient()
    n = 0
    for i in range(0, len(active), 100):
        chunk = active[i:i + 100]
        ids = [o.provider_order.external_order_id for o in chunk]
        try:
            data = client.multi_status(ids) if len(ids) > 1 else {ids[0]: client.status(ids[0])}
        except IndoSmmError as exc:
            log.warning("Cek status IndoSMM gagal: %s", exc)
            continue
        for o in chunk:
            d = data.get(o.provider_order.external_order_id) if isinstance(data, dict) else None
            if isinstance(d, dict):
                _apply_status(db, o, d)
                n += 1
    db.commit()
    return n


def user_summary(db: Session, user_id: uuid.UUID) -> dict:
    row = db.execute(text("""
        SELECT u.balance,
               coalesce((SELECT sum(o.total_amount) FROM orders o WHERE o.user_id=u.id AND o.status='SUCCESS'),0) AS spent,
               coalesce((SELECT -sum(t.amount) FROM transactions t WHERE t.user_id=u.id AND t.type IN ('PURCHASE','REFUND')),0) AS net_spent,
               (SELECT count(*) FROM orders o WHERE o.user_id=u.id) AS orders,
               (SELECT count(*) FROM orders o WHERE o.user_id=u.id AND o.status IN ('PENDING','PROCESSING')) AS active
        FROM users u WHERE u.id=:u"""), {"u": user_id}).mappings().one()
    return {"balance": float(row["balance"]), "total_spent": float(row["spent"]),
            "net_spent": float(row["net_spent"]), "total_orders": row["orders"], "active_orders": row["active"],
            "server_time": _now()}


# ------------------------------------------------------------------ ringkasan akun IndoSMM (khusus admin)
_BAL_CACHE: dict[str, Any] = {"at": None, "data": None}
_ACTIVE_PROVIDER = ("submitted", "pending", "in progress", "processing", "")
_LAST_REFRESH: dict[str, Any] = {"at": None}


def provider_balance(max_age: float = 8.0) -> dict:
    """Saldo akun IndoSMM via action=balance. Cache singkat agar polling tidak membebani API provider."""
    now = _now()
    if _BAL_CACHE["at"] and (now - _BAL_CACHE["at"]).total_seconds() < max_age:
        return _BAL_CACHE["data"]
    b = IndoSmmClient().balance()
    data = {"amount": float(_to_dec(b.get("balance"))), "currency": (b.get("currency") or "IDR").upper()}
    _BAL_CACHE.update(at=now, data=data)
    return data


def provider_summary(db: Session) -> dict:
    """Saldo, total belanja, dan pesanan aktif akun IndoSMM.

    - Saldo: langsung dari IndoSMM (action=balance).
    - Pesanan aktif & total belanja: dari pesanan yang dikirim toko ke IndoSMM, statusnya diperbarui dari
      IndoSMM (action=status) maksimal tiap 20 detik. Total belanja = jumlah `charge` yang dilaporkan IndoSMM.
    """
    out: dict[str, Any] = {"configured": configured(), "balance": None, "balance_error": None, "server_time": _now()}
    if not configured():
        return out
    try:
        out["balance"] = provider_balance()
    except IndoSmmError as exc:
        out["balance_error"] = str(exc)
    now = _now()
    if not _LAST_REFRESH["at"] or (now - _LAST_REFRESH["at"]).total_seconds() >= 20:
        _LAST_REFRESH["at"] = now
        rows = list(db.scalars(select(Order).join(ProviderOrder, ProviderOrder.order_id == Order.id)
                               .where(Order.status.in_(("PENDING", "PROCESSING")),
                                      ProviderOrder.external_order_id.is_not(None)).limit(300)))
        try:
            refresh_orders(db, rows)
        except Exception as exc:  # jangan gagalkan ringkasan karena cek status
            log.warning("Refresh status IndoSMM gagal: %s", exc)
            db.rollback()
    row = db.execute(text("""
        SELECT coalesce(sum(po.charge) FILTER (WHERE lower(po.status) NOT IN ('canceled','cancelled','refunded')), 0) AS spent,
               count(*) FILTER (WHERE lower(coalesce(po.status,'')) IN :act) AS active,
               count(*) AS total
        FROM provider_orders po WHERE po.external_order_id IS NOT NULL""").bindparams(
        bindparam("act", expanding=True)), {"act": list(_ACTIVE_PROVIDER)}).mappings().one()
    out.update(total_spent=float(row["spent"]), spent_source="toko", active_orders=int(row["active"]), total_orders=int(row["total"]),
               currency=(out["balance"] or {}).get("currency", "IDR"))
    # Total belanja asli dari dashboard IndoSMM (bila INDOSMM_USERNAME/PASSWORD diisi)
    import indosmm_web
    try:
        web = indosmm_web.account_stats(db)
    except Exception as exc:
        log.warning("Dashboard IndoSMM gagal dibaca: %s", exc); web = None
    if web and web.get("total_spent") is not None:
        out.update(total_spent=web["total_spent"], spent_source="indosmm")
    if out["balance"] is None and web and web.get("balance") is not None:
        out["balance"] = {"amount": web["balance"], "currency": "IDR"}; out["balance_error"] = None
    out["web_configured"] = indosmm_web.configured()
    return out
