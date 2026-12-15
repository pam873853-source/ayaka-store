"""Integrasi Nokos (nomor virtual + OTP) melalui REXYZ API v1 (https://rexyzotpid.com/api/v1).

- API key HANYA dari environment variable REXYZ_API_KEY (tidak pernah dikirim ke browser).
- Katalog (negara → layanan → produk) di-cache singkat di memori server.
- Harga jual = harga API × (1 + markup%/100), dibulatkan ke atas. Harga terbaru selalu diambil sebelum membeli.
- Pesanan: saldo dipotong (PENDING) → POST /orders dengan idempotencyKey = id pesanan → PROCESSING.
  Gagal pasti (4xx/502/503) → FAILED + refund. Gangguan koneksi/500 → tetap PENDING dan diulang dengan key yang sama.
- OTP masuk → SUCCESS (nomor + OTP di catatan pengiriman). Status akhir tanpa OTP → CANCELLED + refund.
"""
from __future__ import annotations

import logging
import os
import re
import time
import uuid
from datetime import datetime, timezone
from decimal import ROUND_CEILING, Decimal
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from middleware import AppError
from models import Order, OrderItem, Product, ProductCategory, Provider, ProviderOrder, TransactionLog

log = logging.getLogger("ayaka.nokos")

PROVIDER_NAME = "REXYZ"
ANCHOR_SLUG = "nokos-rexyz"
CATEGORY_SLUG = "nokos"
KEY_ENV = "REXYZ_API_KEY"
DEFAULT_URL = "https://rexyzotpid.com/api/v1"
# Tier server yang tampil ke pelanggan (seperti di website REXYZ). Tiap tier dipetakan ke nomor
# server REXYZ API (parameter `server`) lewat pengaturan admin `server_map`.
TIERS: dict[int, dict] = {
    1: {"key": "ekonomi", "name": "Server Ekonomi", "tag": "Hemat", "cancel_after": 5,
        "desc": "Server ekonomi harga termurah, nomor Indonesia. Pembatalan diizinkan 5 menit setelah order."},
    2: {"key": "standar", "name": "Server Standar", "tag": "Stabil", "cancel_after": 2,
        "desc": "Server standar lebih stabil dan cepat, nomor Indonesia. Pembatalan diizinkan 2 menit setelah order."},
    3: {"key": "premium", "name": "Server Premium", "tag": "Terbaru", "cancel_after": 0,
        "desc": "Server premium terbaru dengan ketersediaan nomor luas. Cocok untuk layanan yang sulit "
                "ditemukan di server lain."},
}
SERVERS = {k: v["name"] for k, v in TIERS.items()}
DEFAULT_SETTINGS = {"markup_percent": 0, "enabled": True, "servers": [1, 2, 3],
                    "server_map": {"1": 1, "2": 2, "3": 3},
                    "cancel_minutes": {str(k): v["cancel_after"] for k, v in TIERS.items()}}
PROVIDER_ACTIVE = {"PENDING", "PROCESSING", "OTP_RECEIVED"}
PROVIDER_FINAL = {"SUCCESS", "CANCELLED", "EXPIRED", "FAILED", "REFUNDED"}
CATALOG_TTL = 300.0


def _now() -> datetime:
    return datetime.now(timezone.utc)


def api_key() -> str:
    return os.getenv(KEY_ENV, "").strip()


def api_url() -> str:
    return (os.getenv("REXYZ_API_URL", "").strip() or DEFAULT_URL).rstrip("/")


def configured() -> bool:
    return bool(api_key())


def nokos_settings(db: Session) -> dict:
    from services import get_setting
    raw = get_setting(db, "nokos", {}) or {}
    cfg = {**DEFAULT_SETTINGS, **raw}
    if raw.get("servers") and "server_map" not in raw:  # pengaturan lama (2 server): aktifkan Premium juga
        cfg["servers"] = sorted(set(raw["servers"]) | {3})
    env_mk = os.getenv("NOKOS_MARKUP_PERCENT", "").strip()
    if env_mk and not get_setting(db, "nokos", {}).get("markup_percent"):
        try:
            cfg["markup_percent"] = max(0.0, float(env_mk))
        except ValueError:
            pass
    cfg["servers"] = [s for s in cfg.get("servers") or [1, 2, 3] if s in SERVERS] or [1]
    smap, cmin = dict(DEFAULT_SETTINGS["server_map"]), dict(DEFAULT_SETTINGS["cancel_minutes"])
    for k, v in (cfg.get("server_map") or {}).items():
        if str(k) in smap and _num(v) and 1 <= _num(v) <= 9:
            smap[str(k)] = _num(v)
    for k, v in (cfg.get("cancel_minutes") or {}).items():
        if str(k) in cmin and _num(v) is not None and 0 <= _num(v) <= 60:
            cmin[str(k)] = _num(v)
    cfg["server_map"], cfg["cancel_minutes"] = smap, cmin
    return cfg


def rx_server(cfg: dict, tier: int) -> int:
    """Nomor server REXYZ API untuk tier pelanggan (Ekonomi/Standar/Premium)."""
    return int(cfg["server_map"].get(str(tier)) or tier)


def tiers_public(cfg: dict) -> list[dict]:
    out = []
    for t in cfg["servers"]:
        info = TIERS[t]
        mins = int(cfg["cancel_minutes"].get(str(t), info["cancel_after"]))
        desc = info["desc"]
        if t in (1, 2):
            desc = desc.rsplit(" Pembatalan", 1)[0] + (f" Pembatalan diizinkan {mins} menit setelah order." if mins else "")
        out.append({"id": t, "key": info["key"], "name": info["name"], "tag": info["tag"], "desc": desc,
                    "cancel_after": mins})
    return out

def sell_price(price: Any, markup: float) -> Decimal:
    p = _to_dec(price)
    if p <= 0:
        return Decimal(0)
    return (p * (Decimal(1) + Decimal(str(markup)) / Decimal(100))).quantize(Decimal(1), rounding=ROUND_CEILING)


def _to_dec(v: Any) -> Decimal:
    try:
        return Decimal(str(v)) if v not in (None, "") else Decimal(0)
    except Exception:
        return Decimal(0)


# ------------------------------------------------------------------ client
class RexyzError(Exception):
    def __init__(self, message: str, status: int = 0, retry_after: str | None = None):
        super().__init__(message)
        self.status, self.retry_after = status, retry_after

    @property
    def definitive(self) -> bool:
        """True bila order pasti tidak dibuat (aman untuk refund)."""
        return self.status in (400, 401, 402, 403, 404, 409, 422, 429, 502, 503)


_COOLDOWN = {"until": 0.0}


def in_cooldown() -> bool:
    return time.monotonic() < _COOLDOWN["until"]


def _retry_secs(v: Any, default: float = 20.0) -> float:
    try:
        return max(1.0, min(float(v), 120.0))
    except (TypeError, ValueError):
        return default


class RexyzClient:
    def __init__(self, key: str | None = None, url: str | None = None):
        self.key, self.url = key or api_key(), url or api_url()
        if not self.key:
            raise RexyzError("REXYZ_API_KEY belum diisi di environment server", 503)

    def _req(self, method: str, path: str, params: dict | None = None, body: dict | None = None,
             timeout: float = 25) -> dict:
        try:
            r = httpx.request(method, self.url + path, params=params, json=body, timeout=timeout,
                              headers={"Authorization": f"Bearer {self.key}", "Accept": "application/json",
                                       "User-Agent": "AYAKA-STORE/1.0"})
        except httpx.HTTPError as exc:
            raise RexyzError(f"Gagal menghubungi server nokos ({exc.__class__.__name__})", 0) from exc
        try:
            data = r.json()
        except ValueError:
            data = {}
        if r.status_code >= 400 or (isinstance(data, dict) and data.get("success") is False):
            msg = (data.get("message") if isinstance(data, dict) else None) or f"HTTP {r.status_code}"
            if r.status_code == 429:
                _COOLDOWN["until"] = time.monotonic() + _retry_secs(r.headers.get("Retry-After"))
            raise RexyzError(str(msg)[:300], r.status_code if r.status_code >= 400 else 400, r.headers.get("Retry-After"))
        return data if isinstance(data, dict) else {"data": data}

    def balance(self) -> dict:
        return self._req("GET", "/balance")

    def catalog(self, **params: Any) -> dict:
        return self._req("GET", "/catalog", params={k: v for k, v in params.items() if v not in (None, "")})

    def create_order(self, body: dict) -> dict:
        return self._req("POST", "/orders", body=body, timeout=40)

    def get_order(self, oid: str) -> dict:
        return self._req("GET", f"/orders/{oid}")

    def action(self, oid: str, action: str) -> dict:
        return self._req("POST", f"/orders/{oid}", body={"action": action})


# ------------------------------------------------------------------ katalog
_CACHE: dict[tuple, tuple[float, dict]] = {}


def _cached_catalog(server: int, country_id: str | None = None, service_id: str | None = None,
                    fresh: bool = False) -> dict:
    key = (server, country_id, service_id)
    hit = _CACHE.get(key)
    if hit and not fresh and time.monotonic() - hit[0] < CATALOG_TTL:
        return hit[1]
    try:
        data = RexyzClient().catalog(server=server, country_id=country_id, service_id=service_id)
    except RexyzError as exc:
        if hit and not fresh and time.monotonic() - hit[0] < 6 * 3600:
            return hit[1]  # provider sibuk/bermasalah: pakai katalog terakhir
        raise
    if len(_CACHE) > 1500:
        _CACHE.clear()
    _CACHE[key] = (time.monotonic(), data)
    return data


def _pick_list(data: Any, *keys: str) -> list:
    if isinstance(data, list):
        return data
    if not isinstance(data, dict):
        return []
    for k in keys:
        v = data.get(k)
        if isinstance(v, list):
            return v
    inner = data.get("data")
    if isinstance(inner, (dict, list)):
        return _pick_list(inner, *keys)
    return []


def _first(d: dict, *keys: str) -> Any:
    for k in keys:
        if d.get(k) not in (None, ""):
            return d[k]
    return None


def _num(v: Any) -> int | None:
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return None


def countries(server: int) -> list[dict]:
    out = []
    for c in _pick_list(_cached_catalog(server), "countries", "items"):
        if not isinstance(c, dict):
            continue
        cid = _first(c, "id", "country_id", "countryId")
        if cid is None:
            continue
        out.append({"id": str(cid), "name": str(_first(c, "name", "country", "title") or cid),
                    "code": _first(c, "code", "iso", "short_name", "prefix")})
    return out


def services(server: int, country_id: str) -> list[dict]:
    out = []
    for s in _pick_list(_cached_catalog(server, country_id), "services", "platforms", "items"):
        if not isinstance(s, dict):
            continue
        sid = _first(s, "id", "service_id", "platform_id", "serviceId", "platformId")
        if sid is None:
            continue
        out.append({"id": str(sid), "name": str(_first(s, "name", "service", "title") or sid),
                    "icon": _first(s, "icon", "logo", "image")})
    return out


_PAGE_KEYS = ("pagination", "meta", "paging", "page_info")


def _page_info(data: Any) -> tuple[int, int] | None:
    """(halaman_sekarang, total_halaman) bila respons katalog berhalaman."""
    for src in (data, data.get("data") if isinstance(data, dict) else None):
        if not isinstance(src, dict):
            continue
        for meta in [src] + [src.get(k) for k in _PAGE_KEYS if isinstance(src.get(k), dict)]:
            cur = _num(_first(meta, "page", "current_page", "currentPage"))
            last = _num(_first(meta, "last_page", "lastPage", "total_pages", "totalPages", "pages"))
            if last is None:
                total, per = _num(_first(meta, "total", "total_items", "totalItems")), _num(_first(meta, "per_page", "perPage", "limit"))
                if total and per:
                    last = -(-total // per)
            if cur and last:
                return cur, last
            if cur and (meta.get("has_more") or meta.get("hasMore") or meta.get("next_page") or meta.get("nextPage")):
                return cur, cur + 1
    return None


def _all_pages(server: int, country_id: str, service_id: str, fresh: bool) -> list:
    """Halaman 1 lewat cache + halaman berikutnya (maks. 10) bila API memakai paginasi."""
    first = _cached_catalog(server, country_id, service_id, fresh=fresh)
    pages, info = [first], _page_info(first)
    if not info:
        return pages
    key = ("pages", server, country_id, service_id)
    hit = _CACHE.get(key)
    if hit and not fresh and time.monotonic() - hit[0] < CATALOG_TTL:
        return pages + hit[1]
    extra, page, last = [], info[0], min(info[1], 10)
    while page < last:
        page += 1
        try:
            d = RexyzClient().catalog(server=server, country_id=country_id, service_id=service_id, page=page)
        except RexyzError:
            break
        extra.append(d)
        nxt = _page_info(d)
        if not nxt or not _pick_list(d, "products", "items"):
            break
        last = min(max(last, nxt[1]), 10)
    _CACHE[key] = (time.monotonic(), extra)
    return pages + extra


def _raw_products(data: Any) -> list[tuple[dict, Any, Any]]:
    """Produk tingkat atas + produk yang dikelompokkan per operator: (produk, operator_id, nama_operator)."""
    out = [(p, None, None) for p in _pick_list(data, "products", "items") if isinstance(p, dict)]
    for o in _pick_list(data, "operators"):
        if not isinstance(o, dict):
            continue
        oid, oname = _first(o, "id", "operator_id", "operatorId"), _first(o, "name", "title", "operator")
        for p in _pick_list(o, "products", "items", "prices"):
            if isinstance(p, dict):
                out.append((p, oid, oname))
    return out


def products(server: int, country_id: str, service_id: str, markup: float, fresh: bool = False) -> dict:
    pages = _all_pages(server, country_id, service_id, fresh)
    data = pages[0]
    ops = []
    for o in _pick_list(data, "operators"):
        if isinstance(o, dict) and _first(o, "id", "operator_id") is not None:
            ops.append({"id": str(_first(o, "id", "operator_id")), "name": str(_first(o, "name", "title") or "")})
        elif isinstance(o, (str, int)):
            ops.append({"id": str(o), "name": str(o)})
    items, seen = [], set()
    for page in pages:
        for p, g_oid, g_oname in _raw_products(page):
            pid = _first(p, "id", "product_id", "productId")
            price = _first(p, "price", "api_price", "harga")
            if pid is None or _to_dec(price) <= 0:
                continue
            stock = _first(p, "stock", "available", "count", "qty")
            op = _first(p, "operator_id", "operatorId", "operator")
            op = op if op is not None else g_oid
            k = (str(pid), str(op))
            if k in seen:
                continue
            seen.add(k)
            items.append({"id": str(pid), "name": str(_first(p, "name", "title", "productName") or f"Produk {pid}"),
                          "operator_id": str(op) if op is not None else None,
                          "operator": _first(p, "operator_name", "operatorName") or g_oname
                          or (str(op) if op is not None and not str(op).isdigit() else None),
                          "stock": _num(stock), "price": float(sell_price(price, markup)), "_api_price": float(_to_dec(price))})
    items.sort(key=lambda x: x["price"])
    return {"operators": ops, "products": items}


def raw_summary(server: int, country_id: str | None, service_id: str | None) -> dict:
    """Ringkasan struktur respons katalog REXYZ (untuk diagnosis admin, tanpa data sensitif)."""
    data = RexyzClient().catalog(server=server, country_id=country_id, service_id=service_id)

    def shape(v: Any, depth: int = 0) -> Any:
        if isinstance(v, dict):
            return {k: shape(x, depth + 1) for k, x in list(v.items())[:40]} if depth < 3 else "{…}"
        if isinstance(v, list):
            return {"_list_len": len(v), "_first": shape(v[0], depth + 1) if v else None}
        return v if not isinstance(v, str) else v[:80]
    return {"shape": shape(data), "page_info": _page_info(data), "raw_products": len(_raw_products(data))}


# ------------------------------------------------------------------ indeks layanan gabungan
# Semua layanan dari semua negara digabung (dicocokkan per nama) agar grid Nokos tampil lengkap
# tanpa memilih negara dulu. Indeks disimpan di DB (system_settings) supaya tetap ada setelah
# cold start, dibangun bertahap dengan batas waktu, dan diperbarui otomatis bila kedaluwarsa.
INDEX_TTL = 6 * 3600.0
INDEX_BUDGET = 8.0
INDEX_WORKERS = 2
INDEX_GAP = 0.25  # jeda antar request per worker
INDEX_MAX_REQ = 20  # maks. negara per pembangunan (1 pembangunan/menit) agar kuota REXYZ aman
_INDEX_MEM: dict[int, dict] = {}


def svc_key(name: str) -> str:
    import unicodedata
    n = unicodedata.normalize("NFKD", str(name or "")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", n).strip() or "-"


def _index_from_db(db: Session, server: int) -> dict | None:
    from services import get_setting
    v = get_setting(db, f"nokos_index_{server}")
    return v if v.get("services") is not None else None


def _save_index(db: Session, server: int, idx: dict) -> None:
    _save_key(db, f"nokos_index_{server}", idx)


PRIORITY_COUNTRIES = ("indonesia", "malaysia", "philippines", "vietnam", "thailand", "india", "usa",
                      "united states", "united kingdom", "england", "russia", "brazil", "canada")


def _country_rank(c: dict) -> int:
    n = str(c.get("name") or "").lower()
    return next((i for i, k in enumerate(PRIORITY_COUNTRIES) if k in n), len(PRIORITY_COUNTRIES))


def _build_index(server: int, prev: dict | None) -> dict:
    """Bangun/lanjutkan indeks. Negara yang belum sempat diambil dicatat di 'pending'."""
    from concurrent.futures import ThreadPoolExecutor, wait

    start = time.monotonic()
    clist = countries(server)
    cmap = {c["id"]: c for c in clist}
    resume = prev is not None and prev.get("pending") and prev.get("building")
    svcs: dict[str, dict] = {} if not resume else {k: dict(v) for k, v in prev["services"].items()}
    links: dict[str, list] = {} if not resume else {k: list(v) for k, v in prev["map"].items()}
    todo = [c for c in (prev["pending"] if resume else list(cmap)) if c in cmap]
    todo.sort(key=lambda c: _country_rank(cmap[c]))  # Indonesia & negara populer diambil lebih dulu
    if resume:  # buang data negara yang akan diambil ulang
        for k in links:
            links[k] = [x for x in links[k] if x[0] not in set(todo)]
    pending = list(todo)
    fails: dict[str, int] = dict(prev.get("fails") or {}) if resume else {}

    def fetch(cid: str):
        if in_cooldown():
            raise RexyzError("cooldown", 429)
        rows = services(server, cid)
        time.sleep(INDEX_GAP)
        return cid, rows

    ex = ThreadPoolExecutor(max_workers=INDEX_WORKERS)
    try:
        futs = {}
        it = iter(todo[:INDEX_MAX_REQ])
        for cid in it:
            futs[ex.submit(fetch, cid)] = cid
            if len(futs) >= INDEX_WORKERS:
                break
        while futs:
            left = INDEX_BUDGET - (time.monotonic() - start)
            if left <= 0:
                break
            done, _ = wait(futs, timeout=left, return_when="FIRST_COMPLETED")
            for f in done:
                cid = futs.pop(f)
                try:
                    _, rows = f.result()
                except RexyzError as exc:
                    rows = None
                    if exc.status != 429:
                        fails[cid] = fails.get(cid, 0) + 1
                except Exception:  # noqa: BLE001 - satu negara gagal tidak menggagalkan indeks
                    rows = None
                    fails[cid] = fails.get(cid, 0) + 1
                if rows is None and fails.get(cid, 0) >= 3 and cid in pending:
                    pending.remove(cid)  # negara bermasalah terus: lewati
                if rows is not None:
                    pending.remove(cid)
                    for r in rows:
                        k = svc_key(r["name"])
                        if k not in svcs:
                            svcs[k] = {"key": k, "name": str(r["name"]).strip(), "icon": r.get("icon")}
                        links.setdefault(k, []).append([cid, r["id"]])
                nxt = None if in_cooldown() else next(it, None)
                if nxt is not None and INDEX_BUDGET - (time.monotonic() - start) > 2:
                    futs[ex.submit(fetch, nxt)] = nxt
    finally:
        ex.shutdown(wait=False, cancel_futures=True)

    links = {k: v for k, v in links.items() if v}
    svcs = {k: v for k, v in svcs.items() if k in links}
    return {"built_at": time.time(), "server": server, "countries": clist, "services": svcs, "map": links,
            "pending": pending, "fails": fails, "building": bool(pending)}


def service_index(db: Session, server: int) -> dict:
    """Indeks lengkap disajikan apa adanya; pembaruan berjalan bertahap di kunci *_wip
    sehingga pengguna tidak pernah melihat daftar yang menyusut saat pembaruan."""
    from services import get_setting
    idx = _INDEX_MEM.get(server) or _index_from_db(db, server)
    complete = bool(idx) and not idx.get("building")
    if complete and time.time() - float(idx.get("built_at") or 0) < INDEX_TTL:
        _INDEX_MEM[server] = idx
        return idx
    if (idx and in_cooldown()) or not _build_slot(db, server):
        if idx:
            return idx
        if in_cooldown():
            raise RexyzError("Server nokos sedang sibuk, coba lagi sebentar", 429)
    wip = idx if not complete else (get_setting(db, f"nokos_index_{server}_wip") or None)
    if wip and wip.get("services") is None:
        wip = None
    try:
        new = _build_index(server, wip)
    except RexyzError:
        if not idx:
            raise
        return idx  # provider bermasalah: pakai indeks lama
    if not new["building"] or not complete:
        idx = new
        _save_index(db, server, idx)
        if complete or not new["building"]:
            _save_key(db, f"nokos_index_{server}_wip", {})
    else:
        _save_key(db, f"nokos_index_{server}_wip", new)
    _INDEX_MEM[server] = idx
    return idx


def _build_slot(db: Session, server: int, window: int = 60) -> bool:
    """True bila request ini boleh membangun indeks (maks. 1 kali per jendela waktu, semua instance)."""
    from sqlalchemy import text
    try:
        w = datetime.fromtimestamp(int(time.time()) // window * window, tz=timezone.utc)
        hits = db.execute(text("""INSERT INTO rate_limits (bucket, window_start, hits) VALUES (:b, :w, 1)
            ON CONFLICT (bucket, window_start) DO UPDATE SET hits = rate_limits.hits + 1 RETURNING hits"""),
                          {"b": f"nokos-index-{server}", "w": w}).scalar_one()
        db.commit()
        return hits == 1
    except Exception:  # noqa: BLE001
        db.rollback()
        return True


def _save_key(db: Session, key: str, value: dict) -> None:
    from services import put_setting
    try:
        put_setting(db, key, value, None)
        db.commit()
    except Exception:  # noqa: BLE001
        db.rollback()
        log.warning("Gagal menyimpan %s", key, exc_info=True)


def service_index_public(idx: dict) -> dict:
    order = sorted(idx["services"].values(), key=lambda s: (-len(idx["map"].get(s["key"], [])), s["name"].lower()))
    return {"countries": idx["countries"],
            "services": [{**s, "n": len(idx["map"][s["key"]])} for s in order],
            "map": idx["map"], "complete": not idx.get("building"), "built_at": idx.get("built_at")}


# ------------------------------------------------------------------ provider & produk jangkar
def ensure_provider(db: Session) -> Provider:
    p = db.scalar(select(Provider).where(Provider.name == PROVIDER_NAME))
    if not p:
        p = Provider(name=PROVIDER_NAME, adapter="rexyz_v1", api_url=api_url(), api_key_env=KEY_ENV, is_active=True)
        db.add(p)
        db.flush()
    return p


def ensure_catalog_rows(db: Session) -> Product:
    """Kategori 'Nokos' + produk induk (idempoten)."""
    cat = db.scalar(select(ProductCategory).where(ProductCategory.slug == CATEGORY_SLUG))
    if not cat:
        cat = ProductCategory(slug=CATEGORY_SLUG, name="Nokos", description="Nomor virtual untuk menerima OTP", sort_order=4)
        db.add(cat)
        db.flush()
    prod = db.scalar(select(Product).where(Product.slug == ANCHOR_SLUG))
    if not prod:
        prod = Product(category_id=cat.id, slug=ANCHOR_SLUG, name="Nokos (Nomor Virtual OTP)", status="AVAILABLE",
                       short_desc="Nomor virtual untuk OTP WhatsApp, Telegram, Google, TikTok, dan lainnya",
                       description="Beli nomor virtual dari berbagai negara dan terima kode OTP secara otomatis.",
                       track_stock=False, fulfillment="PROVIDER", input_fields=[], sort_order=0)
        db.add(prod)
        db.flush()
    return prod


_ROWS_OK = False


def ensure_rows_once(db: Session) -> None:
    global _ROWS_OK
    if _ROWS_OK:
        return
    try:
        ensure_catalog_rows(db)
        db.commit()
        _ROWS_OK = True
    except Exception as exc:  # pragma: no cover - jangan ganggu katalog
        db.rollback()
        log.warning("Gagal menyiapkan kategori nokos: %s", exc)


# ------------------------------------------------------------------ pesanan
def _idem(order: Order) -> str:
    return "ayaka-" + str(order.id).replace("-", "")


def _note(o: dict) -> str:
    lines = [f"Nomor: {o.get('phoneNumber') or '-'}"]
    if o.get("otpCode"):
        lines.append(f"OTP: {o['otpCode']}")
    if o.get("otpMessage"):
        lines.append(f"Pesan: {o['otpMessage']}")
    return "\n".join(lines)


def _merge_target(order: Order, o: dict) -> None:
    t = dict(order.target_data or {})
    for src, dst in (("phoneNumber", "phone"), ("otpCode", "otp"), ("otpMessage", "otp_message"),
                     ("expiresAt", "expires_at"), ("status", "provider_status"), ("notes", "notes")):
        if o.get(src) not in (None, ""):
            t[dst] = o[src] if not isinstance(o[src], str) else o[src][:1000]
    order.target_data = t


def create_order(db: Session, user_id: uuid.UUID, server: int, country_id: str, service_id: str, product_id: str,
                 operator_id: str | None = None, expected_price: float | None = None,
                 idempotency_key: str | None = None, source: str = "WEB") -> Order:
    from services import _ledger, _order_number, ensure_not_maintenance, lock_user, rupiah
    ensure_not_maintenance(db)
    if not configured():
        raise AppError("NOKOS_NOT_CONFIGURED", "Layanan nokos belum aktif (API belum dikonfigurasi admin)", 503)
    cfg = nokos_settings(db)
    if not cfg.get("enabled", True):
        raise AppError("NOKOS_DISABLED", "Layanan nokos sedang dinonaktifkan admin", 503)
    if server not in cfg["servers"]:
        raise AppError("VALIDATION_ERROR", "Server tidak tersedia", 422)
    if idempotency_key:
        ex = db.scalar(select(Order).where(Order.user_id == user_id, Order.idempotency_key == idempotency_key))
        if ex:
            return ex
    markup = float(cfg["markup_percent"])
    rs = rx_server(cfg, server)  # tier pelanggan → nomor server REXYZ
    try:
        cat = products(rs, country_id, service_id, markup, fresh=True)  # harga terbaru sebelum membeli
        country = next((c for c in countries(rs) if c["id"] == country_id), None)
        service = next((s for s in services(rs, country_id) if s["id"] == service_id), None)
    except RexyzError as exc:
        raise AppError("PROVIDER_ERROR", str(exc), 502)
    prod = next((p for p in cat["products"] if p["id"] == product_id), None)
    if not prod:
        raise AppError("PRODUCT_NOT_FOUND", "Produk nomor tidak tersedia lagi, pilih produk lain", 404)
    if prod.get("stock") is not None and prod["stock"] <= 0:
        raise AppError("OUT_OF_STOCK", "Stok nomor untuk produk ini habis", 409)
    total = Decimal(str(prod["price"]))
    if expected_price is not None and total > Decimal(str(expected_price)):
        raise AppError("PRICE_CHANGED", f"Harga berubah menjadi {rupiah(total)}. Muat ulang lalu coba lagi.", 409)
    anchor = ensure_catalog_rows(db)
    provider = ensure_provider(db)
    body: dict[str, Any] = {"productId": _num(product_id) or product_id, "countryId": _num(country_id) or country_id,
                            "platformId": _num(service_id) or service_id, "server": rs}
    if operator_id:
        body["operatorId"] = _num(operator_id) or operator_id
    cname, sname = (country or {}).get("name") or country_id, (service or {}).get("name") or service_id
    try:
        user = lock_user(db, user_id)
        if not user.is_active:
            raise AppError("ACCOUNT_DISABLED", "Akun dinonaktifkan", 403)
        if Decimal(user.balance) < total:
            raise AppError("INSUFFICIENT_BALANCE",
                           f"Saldo tidak mencukupi. Dibutuhkan {rupiah(total)}, saldo Anda {rupiah(user.balance)}", 402)
        order = Order(order_number=_order_number(), user_id=user.id, product_id=anchor.id, status="PENDING",
                      total_amount=total, source=source, idempotency_key=idempotency_key,
                      target_data={"server": server, "server_name": SERVERS.get(server), "rexyz_server": rs,
                                   "cancel_after": int(cfg["cancel_minutes"].get(str(server), 0)), "country_id": country_id, "country": str(cname)[:120],
                                   "service_id": service_id, "service": str(sname)[:120], "product_id": product_id,
                                   "product": prod["name"][:200], "operator_id": operator_id})
        db.add(order)
        db.flush()
        label = f"{sname} · {cname}"[:120]
        db.add(OrderItem(order_id=order.id, package_id=None, package_name=label, pricing_mode="FIXED",
                         unit_price=total, quantity=1, subtotal=total))
        _ledger(db, user, -total, "PURCHASE", order.id, f"Nokos {label}"[:200])
        db.add(TransactionLog(order_id=order.id, from_status=None, to_status="PENDING", actor_id=user.id,
                              actor_type="USER", message="Pesanan nokos dibuat, saldo ditahan"))
        body["idempotencyKey"] = _idem(order)
        po = ProviderOrder(order_id=order.id, provider_id=provider.id, request_payload=body, status="QUEUED",
                           charge=Decimal(str(prod["_api_price"])))
        db.add(po)
        db.commit()
    except Exception:
        db.rollback()
        raise
    _submit(db, order)
    db.commit()
    db.refresh(order)
    return order


def _submit(db: Session, order: Order) -> None:
    """Kirim (atau ulangi dengan idempotencyKey yang sama) pesanan ke REXYZ."""
    from services import set_order_status
    po = order.provider_order
    try:
        res = RexyzClient().create_order(dict(po.request_payload or {}))
        o = res.get("order") or (res.get("orders") or [None])[0]
        if not isinstance(o, dict) or not o.get("id"):
            raise RexyzError("Server nokos tidak mengembalikan ID order", 0)
        po.external_order_id, po.response_payload, po.last_checked_at = str(o["id"])[:80], o, _now()
        _apply(db, order, o, first=True)
    except RexyzError as exc:
        po.response_payload, po.last_checked_at = {"error": str(exc), "http": exc.status}, _now()
        if exc.definitive:
            po.status = "ERROR"
            set_order_status(db, order, "FAILED", None, "PROVIDER", reason=str(exc))
        else:
            po.status = "RETRY"  # status belum pasti → diulang dengan key sama saat dicek


def _apply(db: Session, order: Order, o: dict, first: bool = False) -> None:
    from services import TERMINAL, set_order_status
    po = order.provider_order
    st = str(o.get("status") or "").upper()
    po.status = st[:32] or po.status
    po.response_payload, po.last_checked_at = o, _now()
    _merge_target(order, o)
    has_otp = bool(o.get("otpCode"))
    if order.status in TERMINAL:
        if order.status == "SUCCESS" and has_otp:
            set_order_status(db, order, "SUCCESS", None, "PROVIDER", delivery_note=_note(o))
        return
    if has_otp:
        if order.status == "PENDING":
            set_order_status(db, order, "PROCESSING", None, "PROVIDER", reason="Nomor didapat")
        set_order_status(db, order, "SUCCESS", None, "PROVIDER", delivery_note=_note(o))
    elif st in PROVIDER_FINAL:
        reasons = {"EXPIRED": "Waktu habis tanpa OTP", "CANCELLED": "Dibatalkan sebelum OTP masuk",
                   "FAILED": "Gagal diproses provider", "REFUNDED": "Dana dikembalikan provider"}
        set_order_status(db, order, "CANCELLED", None, "PROVIDER",
                         reason=f"{reasons.get(st, st)}, saldo dikembalikan")
    elif o.get("phoneNumber") and order.status == "PENDING":
        set_order_status(db, order, "PROCESSING", None, "PROVIDER", reason=f"Nomor {o['phoneNumber']} didapat")


def needs_refresh(order: Order) -> bool:
    po = order.provider_order
    if not po:
        return False
    if order.status in ("PENDING", "PROCESSING"):
        return True
    return order.status == "SUCCESS" and po.status in PROVIDER_ACTIVE


def refresh(db: Session, order: Order) -> Order:
    po = order.provider_order
    if not po or not configured() or not needs_refresh(order):
        return order
    # Batas 120 request/menit per key dipakai bersama semua pelanggan → cek tiap order maks sekali per 3 detik
    if po.last_checked_at and (_now() - po.last_checked_at).total_seconds() < 3:
        return order
    if not po.external_order_id:
        _submit(db, order)
    else:
        try:
            res = RexyzClient().get_order(po.external_order_id)
            o = res.get("order")
            if isinstance(o, dict):
                _apply(db, order, o)
        except RexyzError as exc:
            log.warning("Cek order nokos gagal: %s", exc)
            if exc.status == 404 and order.status == "PENDING":
                from services import set_order_status
                set_order_status(db, order, "CANCELLED", None, "PROVIDER", reason="Order tidak ditemukan di provider")
    db.commit()
    db.refresh(order)
    return order


def cancel_at(order: Order) -> datetime | None:
    """Waktu paling cepat pesanan boleh dibatalkan (aturan per tier server)."""
    mins = _num((order.target_data or {}).get("cancel_after")) or 0
    if mins <= 0 or not order.created_at:
        return None
    from datetime import timedelta
    ca = order.created_at if order.created_at.tzinfo else order.created_at.replace(tzinfo=timezone.utc)
    return ca + timedelta(minutes=mins)


def do_action(db: Session, order: Order, action: str) -> Order:
    po = order.provider_order
    if not po or not po.external_order_id:
        raise AppError("ORDER_NOT_READY", "Nomor belum didapat, tunggu sebentar", 409)
    if action == "cancel":
        ca = cancel_at(order)
        if ca and _now() < ca:
            left = int((ca - _now()).total_seconds()) + 1
            name = (order.target_data or {}).get("server_name") or "Server ini"
            raise AppError("TOO_EARLY", f"{name}: pembatalan baru bisa dalam {left // 60} menit {left % 60} detik lagi", 409)
    try:
        res = RexyzClient().action(po.external_order_id, action)
    except RexyzError as exc:
        raise AppError("PROVIDER_ERROR" if exc.status != 409 else "TOO_EARLY", str(exc), 409 if exc.status in (400, 409) else 502)
    o = res.get("order")
    if not isinstance(o, dict):
        try:
            o = RexyzClient().get_order(po.external_order_id).get("order")
        except RexyzError:
            o = None
    if isinstance(o, dict):
        _apply(db, order, o)
    db.commit()
    db.refresh(order)
    return order


def ser(order: Order) -> dict:
    from services import ser_order
    d = ser_order(order)
    t = order.target_data or {}
    po = order.provider_order
    d["nokos"] = {"phone": t.get("phone"), "otp": t.get("otp"), "otp_message": t.get("otp_message"),
                  "expires_at": t.get("expires_at"), "provider_status": po.status if po else None,
                  "server": t.get("server"), "server_name": t.get("server_name") or SERVERS.get(t.get("server")),
                  "cancel_at": cancel_at(order).isoformat() if cancel_at(order) else None,
                  "country": t.get("country"), "service": t.get("service"),
                  "product": t.get("product"), "active": needs_refresh(order)}
    return d


def is_valid_id(v: str) -> bool:
    return bool(re.fullmatch(r"[0-9A-Za-z_-]{1,64}", v or ""))
