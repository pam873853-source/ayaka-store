"""Koneksi SQLAlchemy 2.x ke Neon Serverless PostgreSQL."""
from __future__ import annotations

from collections.abc import Iterator

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from config import get_settings

settings = get_settings()

_engine_kwargs: dict = {"pool_pre_ping": True, "future": True}
if settings.is_serverless:
    # Instance serverless yang "hangat" dipakai ulang oleh Vercel: simpan 1 koneksi ke pooler Neon (-pooler)
    # agar request berikutnya tidak perlu handshake TCP+TLS+auth lagi (penyebab utama API lambat).
    # pool_pre_ping menangani koneksi yang terputus saat instance dibekukan.
    _engine_kwargs.update(pool_size=1, max_overflow=4, pool_recycle=120, pool_timeout=10,
                          # pooler Neon (PgBouncer mode transaksi): matikan prepared statement otomatis psycopg
                          connect_args={"prepare_threshold": None})
else:
    _engine_kwargs.update(pool_size=5, max_overflow=5, pool_recycle=300)

engine = create_engine(settings.sqlalchemy_url, **_engine_kwargs)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
