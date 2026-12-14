"""Kode diskon / redeem code AYAKA STORE.

- Admin membuat kode (satu atau banyak sekaligus) dengan format acak: AYAKA-XXXXXXXX
  (huruf besar + angka tanpa karakter membingungkan seperti O/0/I/1).
- Pelanggan menukarkan kode di menu "Redeem Code" → kode tersimpan sebagai voucher di akunnya.
- Saat checkout produk, kode dipakai dan harga dipotong DI SERVER (frontend hanya menampilkan pratinjau).
- Pemakaian dicatat di discount_redemptions (1 baris per pesanan). Bila pesanan gagal/dibatalkan,
  kuota pemakaian dikembalikan otomatis.

Tabel dibuat otomatis (CREATE TABLE IF NOT EXISTS) sehingga tidak perlu migrasi manual.
"""
from __future__ import annotations

import re
import secrets
import uuid
from datetime import datetime, timezone
from decimal import ROUND_DOWN, Decimal

from sqlalchemy import text
from sqlalchemy.orm import Session

from middleware import AppError

ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
PREFIX = "AYAKA"
CODE_RE = re.compile(r"^[A-Z0-9][A-Z0-9-]{3,39}$")

DDL = """CREATE TABLE IF NOT EXISTS discount_codes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            varchar(40) NOT NULL UNIQUE,
  kind            varchar(8)  NOT NULL CHECK (kind IN ('PERCENT','FIXED')),
  value           numeric(14,2) NOT NULL CHECK (value > 0),
  max_discount    numeric(14,2),
  min_purchase    numeric(14,2) NOT NULL DEFAULT 0,
  max_uses        integer,
  per_user_limit  integer NOT NULL DEFAULT 1,
  used_count      integer NOT NULL DEFAULT 0,
  category_slug   varchar(60),
  expires_at      timestamptz,
  is_active       boolean NOT NULL DEFAULT true,
  note            varchar(200),
  batch           varchar(20),
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS discount_claims (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_id     uuid NOT NULL REFERENCES discount_codes(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claimed_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code_id, user_id)
);
CREATE TABLE IF NOT EXISTS discount_redemptions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_id     uuid NOT NULL REFERENCES discount_codes(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id    uuid NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  amount      numeric(14,2) NOT NULL,
  subtotal    numeric(14,2) NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_discount_redemptions_code_user ON discount_redemptions (code_id, user_id);
CREATE INDEX IF NOT EXISTS ix_discount_claims_user ON discount_claims (user_id, claimed_at DESC)"""
_ready = False


def ensure_tables() -> None:
    global _ready
    if _ready:
        return
    from database import engine
    with engine.begin() as conn:
        for stmt in [x.strip() for x in DDL.split(";") if x.strip()]:
            conn.execute(text(stmt))
    _ready = True


def normalize(code: str | None) -> str:
    return re.sub(r"\s+", "", (code or "")).upper()


def random_code(length: int = 8) -> str:
    return f"{PREFIX}-" + "".join(secrets.choice(ALPHABET) for _ in range(length))


def calc_discount(row, subtotal: Decimal) -> Decimal:
    """Potongan rupiah (dibulatkan ke bawah), tidak pernah melebihi subtotal."""
    if row.kind == "PERCENT":
        amt = (subtotal * Decimal(row.value) / Decimal(100)).quantize(Decimal("1"), rounding=ROUND_DOWN)
        if row.max_discount is not None:
            amt = min(amt, Decimal(row.max_discount))
    else:
        amt = Decimal(row.value)
    return max(Decimal(0), min(amt, subtotal))


def describe(row) -> str:
    def rp(v):
        return "Rp" + f"{Decimal(v):,.0f}".replace(",", ".")
    if row.kind == "PERCENT":
        s = f"Diskon {Decimal(row.value).normalize():f}%"
        if row.max_discount is not None:
            s += f" (maks {rp(row.max_discount)})"
    else:
        s = f"Potongan {rp(row.value)}"
    if Decimal(row.min_purchase or 0) > 0:
        s += f" · min. belanja {rp(row.min_purchase)}"
    return s


def ser(row, admin: bool = False) -> dict:
    d = {"code": row.code, "kind": row.kind, "value": float(row.value),
         "max_discount": float(row.max_discount) if row.max_discount is not None else None,
         "min_purchase": float(row.min_purchase or 0), "category_slug": row.category_slug,
         "expires_at": row.expires_at, "is_active": row.is_active, "label": describe(row)}
    if admin:
        d.update(id=str(row.id), max_uses=row.max_uses, per_user_limit=row.per_user_limit, used_count=row.used_count,
                 note=row.note, batch=row.batch, created_at=row.created_at)
    return d


def _get(db: Session, code: str, lock: bool = False):
    return db.execute(text("SELECT * FROM discount_codes WHERE code = :c" + (" FOR UPDATE" if lock else "")),
                      {"c": normalize(code)}).first()


def _user_uses(db: Session, code_id, user_id) -> int:
    return db.execute(text("SELECT count(*) FROM discount_redemptions WHERE code_id = :c AND user_id = :u"),
                      {"c": code_id, "u": user_id}).scalar_one()


def _err(msg: str, code: str = "DISCOUNT_INVALID", status: int = 400) -> AppError:
    return AppError(code, msg, status, details=[{"field": "discount_code", "message": msg}])


def check_usable(db: Session, row, user_id) -> None:
    """Validasi umum (tanpa melihat produk): ada, aktif, belum kedaluwarsa, kuota tersisa, batas per pengguna."""
    if not row or not row.is_active:
        raise _err("Kode diskon tidak ditemukan atau sudah nonaktif", "DISCOUNT_NOT_FOUND", 404)
    if row.expires_at and row.expires_at <= datetime.now(timezone.utc):
        raise _err("Kode diskon sudah kedaluwarsa", "DISCOUNT_EXPIRED", 410)
    if row.max_uses is not None and row.used_count >= row.max_uses:
        raise _err("Kuota kode diskon ini sudah habis", "DISCOUNT_EXHAUSTED", 409)
    if _user_uses(db, row.id, user_id) >= max(1, row.per_user_limit or 1):
        raise _err("Anda sudah memakai kode diskon ini", "DISCOUNT_ALREADY_USED", 409)


def check_for_product(row, category_slug: str, subtotal: Decimal) -> Decimal:
    if row.category_slug and row.category_slug != category_slug:
        raise _err("Kode diskon ini tidak berlaku untuk kategori produk ini", "DISCOUNT_NOT_APPLICABLE", 422)
    if subtotal < Decimal(row.min_purchase or 0):
        raise _err(f"Minimal belanja untuk kode ini Rp{Decimal(row.min_purchase):,.0f}".replace(",", "."),
                   "DISCOUNT_MIN_PURCHASE", 422)
    amt = calc_discount(row, subtotal)
    if amt <= 0:
        raise _err("Kode diskon tidak memberi potongan untuk pesanan ini", "DISCOUNT_NOT_APPLICABLE", 422)
    return amt


def preview(db: Session, code: str, user_id, category_slug: str, subtotal: Decimal) -> dict:
    ensure_tables()
    row = _get(db, code)
    check_usable(db, row, user_id)
    amt = check_for_product(row, category_slug, subtotal)
    exp = row.expires_at
    return {"code": row.code, "label": describe(row), "subtotal": float(subtotal), "discount": float(amt),
            "total": float(subtotal - amt),
            # Sisa waktu (detik, menurut jam server) agar form bisa mengembalikan harga normal tepat saat kode kedaluwarsa
            "expires_at": exp.isoformat() if exp else None,
            "expires_in": max(0, int((exp - datetime.now(timezone.utc)).total_seconds())) if exp else None}


def best_for(db: Session, user_id, category_slug: str, subtotal: Decimal) -> dict | None:
    """Voucher terbaik milik pengguna (yang sudah ditukar di menu Redeem Code) untuk pesanan ini.
    Dipakai otomatis di halaman pembelian — pelanggan tidak perlu mengetik kode lagi."""
    ensure_tables()
    rows = db.execute(text("""SELECT d.code FROM discount_claims c JOIN discount_codes d ON d.id = c.code_id
                               WHERE c.user_id = :u AND d.is_active
                                 AND (d.expires_at IS NULL OR d.expires_at > now())
                                 AND (d.max_uses IS NULL OR d.used_count < d.max_uses)
                                 AND (d.category_slug IS NULL OR d.category_slug = :cat)
                               ORDER BY c.claimed_at DESC LIMIT 50"""), {"u": user_id, "cat": category_slug}).all()
    best = None
    for r in rows:
        try:
            pv = preview(db, r.code, user_id, category_slug, subtotal)
        except AppError:
            continue
        # Potongan terbesar menang; bila sama, yang lebih cepat kedaluwarsa dipakai lebih dulu
        key = (pv["discount"], -(pv["expires_in"] if pv["expires_in"] is not None else 10**12))
        if best is None or key > best[0]:
            best = (key, pv)
    return best[1] if best else None


def reserve(db: Session, code: str, user_id, category_slug: str, subtotal: Decimal) -> tuple[object, Decimal]:
    """Dipanggil di dalam transaksi pembuatan pesanan: kunci baris kode (FOR UPDATE), validasi, hitung potongan."""
    ensure_tables()
    row = _get(db, code, lock=True)
    check_usable(db, row, user_id)
    return row, check_for_product(row, category_slug, subtotal)


def record(db: Session, row, user_id, order_id, amount: Decimal, subtotal: Decimal) -> None:
    db.execute(text("UPDATE discount_codes SET used_count = used_count + 1 WHERE id = :i"), {"i": row.id})
    db.execute(text("""INSERT INTO discount_redemptions (code_id, user_id, order_id, amount, subtotal)
                       VALUES (:c, :u, :o, :a, :s)"""),
               {"c": row.id, "u": user_id, "o": order_id, "a": amount, "s": subtotal})
    db.execute(text("""INSERT INTO discount_claims (code_id, user_id) VALUES (:c, :u)
                       ON CONFLICT (code_id, user_id) DO NOTHING"""), {"c": row.id, "u": user_id})


def release(db: Session, order_id) -> None:
    """Pesanan gagal/dibatalkan → kuota kode dikembalikan agar bisa dipakai lagi."""
    if not _ready:
        try:
            ensure_tables()
        except Exception:
            return
    r = db.execute(text("DELETE FROM discount_redemptions WHERE order_id = :o RETURNING code_id"),
                   {"o": order_id}).first()
    if r:
        db.execute(text("UPDATE discount_codes SET used_count = GREATEST(used_count - 1, 0) WHERE id = :i"),
                   {"i": r.code_id})


def order_discount(db: Session, order_id) -> dict | None:
    try:
        ensure_tables()
    except Exception:
        return None
    r = db.execute(text("""SELECT d.code, r.amount, r.subtotal FROM discount_redemptions r
                           JOIN discount_codes d ON d.id = r.code_id WHERE r.order_id = :o"""), {"o": order_id}).first()
    return {"code": r.code, "amount": float(r.amount), "subtotal": float(r.subtotal)} if r else None


# ------------------------------------------------------------------ voucher milik pelanggan
def claim(db: Session, code: str, user_id) -> dict:
    ensure_tables()
    code = normalize(code)
    if not CODE_RE.match(code):
        raise _err("Format kode tidak valid", "DISCOUNT_NOT_FOUND", 404)
    row = _get(db, code)
    check_usable(db, row, user_id)
    exists = db.execute(text("SELECT 1 FROM discount_claims WHERE code_id = :c AND user_id = :u"),
                        {"c": row.id, "u": user_id}).first()
    if not exists:
        db.execute(text("INSERT INTO discount_claims (code_id, user_id) VALUES (:c, :u)"), {"c": row.id, "u": user_id})
    db.commit()
    return {**ser(row), "already_claimed": bool(exists)}


def my_vouchers(db: Session, user_id) -> list[dict]:
    ensure_tables()
    rows = db.execute(text("""SELECT d.*, c.claimed_at,
                                (SELECT count(*) FROM discount_redemptions r WHERE r.code_id = d.id AND r.user_id = :u) AS my_uses
                              FROM discount_claims c JOIN discount_codes d ON d.id = c.code_id
                              WHERE c.user_id = :u ORDER BY c.claimed_at DESC LIMIT 100"""), {"u": user_id}).all()
    now = datetime.now(timezone.utc)
    out = []
    for r in rows:
        if r.my_uses >= max(1, r.per_user_limit or 1):
            state = "USED"
        elif not r.is_active:
            state = "DISABLED"
        elif r.expires_at and r.expires_at <= now:
            state = "EXPIRED"
        elif r.max_uses is not None and r.used_count >= r.max_uses:
            state = "EXHAUSTED"
        else:
            state = "AVAILABLE"
        out.append({**ser(r), "claimed_at": r.claimed_at, "state": state,
                    # sisa detik menurut jam server → hitung mundur di Home akurat walau jam HP tidak pas
                    "expires_in": max(0, int((r.expires_at - now).total_seconds())) if r.expires_at else None})
    return out


# ------------------------------------------------------------------ admin
def generate(db: Session, admin_id, *, count: int, kind: str, value: Decimal, max_discount: Decimal | None,
             min_purchase: Decimal, max_uses: int | None, per_user_limit: int, category_slug: str | None,
             expires_at: datetime | None, note: str | None, custom_code: str | None = None) -> list[dict]:
    ensure_tables()
    if kind == "PERCENT" and value > 100:
        raise AppError("VALIDATION_ERROR", "Diskon persen maksimal 100%", 422,
                       details=[{"field": "value", "message": "Maks 100"}])
    batch = secrets.token_hex(4).upper()
    made = []
    codes = [normalize(custom_code)] if custom_code else []
    if custom_code and not CODE_RE.match(codes[0]):
        raise AppError("VALIDATION_ERROR", "Kode kustom hanya huruf, angka, dan tanda minus (4–40 karakter)", 422,
                       details=[{"field": "custom_code", "message": "Format tidak valid"}])
    while len(made) < (1 if custom_code else count):
        code = codes.pop() if codes else random_code()
        r = db.execute(text("""INSERT INTO discount_codes (code, kind, value, max_discount, min_purchase, max_uses,
                                  per_user_limit, category_slug, expires_at, note, batch, created_by)
                               VALUES (:code, :kind, :value, :maxd, :minp, :maxu, :pul, :cat, :exp, :note, :batch, :by)
                               ON CONFLICT (code) DO NOTHING RETURNING *"""),
                       {"code": code, "kind": kind, "value": value, "maxd": max_discount if kind == "PERCENT" else None,
                        "minp": min_purchase, "maxu": max_uses, "pul": per_user_limit, "cat": category_slug,
                        "exp": expires_at, "note": note, "batch": batch, "by": admin_id}).first()
        if r:
            made.append(ser(r, admin=True))
        elif custom_code:
            raise AppError("CODE_TAKEN", "Kode tersebut sudah ada", 409, details=[{"field": "custom_code", "message": "Sudah dipakai"}])
    return made


def admin_list(db: Session, q: str | None, page: int, per_page: int) -> tuple[list[dict], int]:
    ensure_tables()
    where, params = "", {"lim": per_page, "off": (page - 1) * per_page}
    if q:
        where, params["q"] = "WHERE code ILIKE :q OR note ILIKE :q OR batch ILIKE :q", f"%{q}%"
    total = db.execute(text(f"SELECT count(*) FROM discount_codes {where}"), params).scalar_one()
    rows = db.execute(text(f"SELECT * FROM discount_codes {where} ORDER BY created_at DESC, code LIMIT :lim OFFSET :off"),
                      params).all()
    return [ser(r, admin=True) for r in rows], total


def admin_update(db: Session, cid: uuid.UUID, is_active: bool) -> dict:
    ensure_tables()
    r = db.execute(text("UPDATE discount_codes SET is_active = :a WHERE id = :i RETURNING *"),
                   {"a": is_active, "i": cid}).first()
    if not r:
        raise AppError("NOT_FOUND", "Kode tidak ditemukan", 404)
    return ser(r, admin=True)


def admin_delete(db: Session, cid: uuid.UUID) -> None:
    ensure_tables()
    used = db.execute(text("SELECT count(*) FROM discount_redemptions WHERE code_id = :i"), {"i": cid}).scalar_one()
    if used:
        raise AppError("CODE_IN_USE", "Kode sudah pernah dipakai di pesanan. Nonaktifkan saja (riwayat tetap tersimpan).", 409)
    if not db.execute(text("DELETE FROM discount_codes WHERE id = :i RETURNING id"), {"i": cid}).first():
        raise AppError("NOT_FOUND", "Kode tidak ditemukan", 404)


def admin_redemptions(db: Session, cid: uuid.UUID) -> list[dict]:
    ensure_tables()
    rows = db.execute(text("""SELECT r.amount, r.subtotal, r.created_at, u.username, o.order_number, o.status
                              FROM discount_redemptions r JOIN users u ON u.id = r.user_id
                              JOIN orders o ON o.id = r.order_id WHERE r.code_id = :i ORDER BY r.created_at DESC LIMIT 100"""),
                      {"i": cid}).all()
    return [{"username": r.username, "order_number": r.order_number, "status": r.status, "amount": float(r.amount),
             "subtotal": float(r.subtotal), "created_at": r.created_at} for r in rows]
