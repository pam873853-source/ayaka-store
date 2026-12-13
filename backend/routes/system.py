"""Endpoint publik sistem: status (maintenance, polling real-time), SSE, pelacakan pengunjung, media."""
from __future__ import annotations

import asyncio
import json
import uuid

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response, StreamingResponse
from sqlalchemy.orm import Session

from auth import get_optional_user
from database import SessionLocal, get_db
from middleware import AppError, client_ip, ok, rate_limit
from models import MediaFile, VisitorLog
from schemas import TrackIn
from security import hash_ip
from services import get_setting, maintenance_state, now

router = APIRouter(prefix="/api", tags=["system"])


def _topup_on(db: Session) -> bool:
    from routes.topup import topup_enabled
    return topup_enabled(db)


def _status(db: Session) -> dict:
    return {"maintenance": maintenance_state(db), "topup_enabled": _topup_on(db),
            "store": get_setting(db, "store", {"name": "AYAKA STORE"}), "server_time": now(), "online": True}


@router.get("/status")
def status(db: Session = Depends(get_db)):
    """Dipolling frontend tiap 10 detik untuk perubahan maintenance secara real-time."""
    return ok(_status(db))


@router.get("/status/stream")
async def status_stream(request: Request):
    """Server-Sent Events (untuk hosting long-running). Di Vercel serverless gunakan polling /api/status."""
    async def gen():
        for _ in range(60):  # tutup setelah ±5 menit, browser otomatis reconnect
            if await request.is_disconnected():
                break
            with SessionLocal() as db:
                payload = json.dumps(_status(db), default=str)
            yield f"event: status\ndata: {payload}\n\n"
            await asyncio.sleep(5)
    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@router.post("/track", status_code=202)
def track(body: TrackIn, request: Request, db: Session = Depends(get_db), cu=Depends(get_optional_user)):
    ip = client_ip(request)
    rate_limit(db, f"track:{ip}", 120, 60)
    db.add(VisitorLog(visitor_id=body.visitor_id, user_id=cu.id if cu else None, path=body.path[:255],
                      referrer=(body.referrer or "")[:500] or None,
                      user_agent=(request.headers.get("user-agent") or "")[:400], ip_hash=hash_ip(ip)))
    db.commit()
    return ok({"tracked": True})


@router.get("/media/{media_id}")
def media(media_id: uuid.UUID, db: Session = Depends(get_db)):
    mf = db.get(MediaFile, media_id)
    if not mf:
        raise AppError("NOT_FOUND", "File tidak ditemukan", 404)
    return Response(mf.data, media_type=mf.content_type,
                    headers={"Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff",
                             "Content-Security-Policy": "default-src 'none'; img-src 'self'"})
