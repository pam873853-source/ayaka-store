"""Entry point Vercel Python Function (zero-config: folder /api).

Semua request /api/* di-rewrite ke fungsi ini (lihat vercel.json), lalu diteruskan ke
aplikasi FastAPI di folder backend/. Path asli request tetap utuh sehingga router FastAPI
(/api/auth/..., /api/smm/..., dst.) bekerja seperti di lokal.
"""
import os
import sys

BACKEND = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "backend")
if BACKEND not in sys.path:
    sys.path.insert(0, BACKEND)

from main import app  # noqa: E402,F401  (ASGI app yang dideteksi runtime Vercel)
