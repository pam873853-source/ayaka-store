"""Endpoint rating pelanggan.

Publik     : GET /api/ratings            (feed + ringkasan; ?since= untuk pembaruan real-time)
             GET /api/ratings/summary    (ringkasan ringan untuk badge sidebar)
Pelanggan  : GET /api/ratings/eligible   (pesanan sukses yang bisa dirating)
             POST /api/ratings           (beri / ubah rating — wajib pesanan SUCCESS milik sendiri)
             DELETE /api/ratings/{id}    (hapus rating sendiri; admin boleh menghapus rating mana pun)
"""
from __future__ import annotations

import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, Query
from pydantic import Field
from sqlalchemy.orm import Session

import ratings
from auth import CurrentUser, get_current_user, get_optional_user, maintenance_guard
from database import get_db
from middleware import ok, rate_limit
from schemas import Strict
from security import clean_text

router = APIRouter(prefix="/api/ratings", tags=["ratings"], dependencies=[Depends(maintenance_guard)])


class RatingIn(Strict):
    order_id: uuid.UUID
    stars: int = Field(ge=1, le=5)
    comment: str | None = Field(default=None, max_length=500)


@router.get("")
def list_ratings(since: datetime | None = Query(default=None), before: datetime | None = Query(default=None),
                 limit: int = Query(default=20, ge=1, le=50),
                 cu: CurrentUser | None = Depends(get_optional_user), db: Session = Depends(get_db)):
    return ok(ratings.feed(db, cu.id if cu else None, since=since, before=before, limit=limit))


@router.get("/summary")
def rating_summary(db: Session = Depends(get_db)):
    return ok(ratings.summary(db))


@router.get("/eligible")
def eligible(cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    return ok(ratings.eligible(db, cu.id))


@router.post("")
def submit(body: RatingIn, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    rate_limit(db, f"rating:{cu.id}", 10, 60)
    return ok(ratings.upsert(db, cu.id, body.order_id, body.stars, clean_text(body.comment, 500)))


@router.delete("/{rating_id}")
def delete(rating_id: uuid.UUID, cu: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)):
    ratings.remove(db, rating_id, cu.id, cu.is_admin)
    return ok({"id": str(rating_id)})
