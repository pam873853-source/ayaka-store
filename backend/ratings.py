"""Rating & ulasan pelanggan AYAKA STORE.

- Hanya PEMBELI ASLI yang bisa memberi rating: wajib login dan rating terikat ke pesanan milik
  sendiri yang berstatus SUCCESS (1 pesanan = 1 rating, bisa diubah). Tidak ada rating anonim / palsu.
- Ringkasan (rata-rata, jumlah, sebaran bintang) dihitung langsung dari database.
- Real-time: klien memanggil feed dengan parameter `since` (cursor updated_at) secara berkala;
  server hanya mengirim rating baru/berubah + id yang dihapus sejak cursor tersebut.

Tabel dibuat otomatis (CREATE TABLE IF NOT EXISTS) sehingga tidak perlu migrasi manual.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import text
from sqlalchemy.orm import Session

from middleware import AppError

DDL = """CREATE TABLE IF NOT EXISTS ratings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id    uuid NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  product_id  uuid REFERENCES products(id) ON DELETE SET NULL,
  stars       smallint NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment     varchar(500),
  is_hidden   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_ratings_updated ON ratings (updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_ratings_visible_created ON ratings (created_at DESC) WHERE NOT is_hidden;
CREATE INDEX IF NOT EXISTS ix_ratings_user ON ratings (user_id)"""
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


_SELECT = """SELECT r.id, r.stars, r.comment, r.created_at, r.updated_at, r.is_hidden, r.user_id,
       u.username, p.full_name, p.avatar_url, pr.name AS product_name, pr.slug AS product_slug
  FROM ratings r JOIN users u ON u.id = r.user_id
  LEFT JOIN user_profiles p ON p.user_id = r.user_id
  LEFT JOIN products pr ON pr.id = r.product_id"""


def _ser(r, viewer_id=None) -> dict:
    return {"id": str(r.id), "stars": int(r.stars), "comment": r.comment,
            "created_at": r.created_at, "updated_at": r.updated_at, "edited": r.updated_at > r.created_at,
            "verified": True, "mine": bool(viewer_id and r.user_id == viewer_id),
            "user": {"username": r.username, "full_name": r.full_name, "avatar_url": r.avatar_url},
            "product": {"name": r.product_name, "slug": r.product_slug} if r.product_name else None}


def summary(db: Session) -> dict:
    ensure_tables()
    rows = db.execute(text("SELECT stars, count(*) AS n FROM ratings WHERE NOT is_hidden GROUP BY stars")).all()
    dist = {str(i): 0 for i in range(1, 6)}
    for r in rows:
        dist[str(int(r.stars))] = int(r.n)
    total = sum(dist.values())
    avg = round(sum(int(k) * v for k, v in dist.items()) / total, 2) if total else 0
    return {"average": avg, "count": total, "distribution": dist}


def feed(db: Session, viewer_id=None, since: datetime | None = None, before: datetime | None = None,
         limit: int = 20) -> dict:
    """Tanpa `since`: halaman pertama / berikutnya (pakai `before`). Dengan `since`: hanya perubahan."""
    ensure_tables()
    now = db.execute(text("SELECT now()")).scalar_one()
    # Cursor mundur 3 detik: transaksi yang commit sedikit terlambat tetap terambil (klien de-dup per id)
    cursor = now - timedelta(seconds=3)
    if since:
        rows = db.execute(text(_SELECT + " WHERE r.updated_at > :s ORDER BY r.updated_at ASC LIMIT 200"),
                          {"s": since}).all()
        items = [_ser(r, viewer_id) for r in rows if not r.is_hidden]
        removed = [str(r.id) for r in rows if r.is_hidden]
        has_more = None
    else:
        q = _SELECT + " WHERE NOT r.is_hidden" + (" AND r.created_at < :b" if before else "") + \
            " ORDER BY r.created_at DESC LIMIT :l"
        rows = db.execute(text(q), {"b": before, "l": limit + 1}).all()
        has_more = len(rows) > limit
        items, removed = [_ser(r, viewer_id) for r in rows[:limit]], []
    return {"summary": summary(db), "items": items, "removed": removed, "has_more": has_more,
            "cursor": cursor, "server_time": now}


def eligible(db: Session, user_id) -> list[dict]:
    """Pesanan SUCCESS milik pengguna + rating yang sudah diberikan (bila ada)."""
    ensure_tables()
    rows = db.execute(text("""SELECT o.id, o.order_number, o.completed_at, o.created_at, pr.name AS product_name,
               r.id AS rating_id, r.stars, r.comment, r.is_hidden
          FROM orders o JOIN products pr ON pr.id = o.product_id
          LEFT JOIN ratings r ON r.order_id = o.id
         WHERE o.user_id = :u AND o.status = 'SUCCESS'
         ORDER BY COALESCE(o.completed_at, o.created_at) DESC LIMIT 50"""), {"u": user_id}).all()
    return [{"order_id": str(r.id), "order_number": r.order_number, "product_name": r.product_name,
             "completed_at": r.completed_at or r.created_at,
             "rating": {"id": str(r.rating_id), "stars": int(r.stars), "comment": r.comment}
             if r.rating_id and not r.is_hidden else None} for r in rows]


def upsert(db: Session, user_id, order_id: uuid.UUID, stars: int, comment: str | None) -> dict:
    ensure_tables()
    o = db.execute(text("SELECT id, user_id, product_id, status FROM orders WHERE id = :i"), {"i": order_id}).first()
    if not o or o.user_id != user_id:
        raise AppError("ORDER_NOT_FOUND", "Pesanan tidak ditemukan", 404,
                       details=[{"field": "order_id", "message": "Pilih pesanan Anda sendiri"}])
    if o.status != "SUCCESS":
        raise AppError("RATING_NOT_ALLOWED", "Rating hanya bisa diberikan untuk pesanan yang sudah sukses", 403,
                       details=[{"field": "order_id", "message": "Pesanan belum selesai"}])
    row = db.execute(text("""INSERT INTO ratings (user_id, order_id, product_id, stars, comment)
                VALUES (:u, :o, :p, :s, :c)
           ON CONFLICT (order_id) DO UPDATE SET stars = EXCLUDED.stars, comment = EXCLUDED.comment,
                is_hidden = false, updated_at = now()
           RETURNING id"""), {"u": user_id, "o": order_id, "p": o.product_id, "s": stars, "c": comment}).first()
    db.commit()
    r = db.execute(text(_SELECT + " WHERE r.id = :i"), {"i": row.id}).first()
    return _ser(r, user_id)


def remove(db: Session, rating_id: uuid.UUID, user_id, is_admin: bool) -> None:
    """Soft delete (is_hidden) agar klien lain ikut menghapusnya lewat feed real-time."""
    ensure_tables()
    r = db.execute(text("SELECT user_id FROM ratings WHERE id = :i AND NOT is_hidden"), {"i": rating_id}).first()
    if not r:
        raise AppError("RATING_NOT_FOUND", "Rating tidak ditemukan", 404)
    if r.user_id != user_id and not is_admin:
        raise AppError("FORBIDDEN", "Anda tidak boleh menghapus rating ini", 403)
    db.execute(text("UPDATE ratings SET is_hidden = true, updated_at = now() WHERE id = :i"), {"i": rating_id})
    db.commit()


def utcnow() -> datetime:
    return datetime.now(timezone.utc)
