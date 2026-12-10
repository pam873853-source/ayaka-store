"""Pembaca dashboard akun IndoSMM (Perfect Panel) untuk data yang tidak ada di API resmi.

API v2 IndoSMM hanya menyediakan saldo (action=balance). Angka "Total belanja" hanya tampil di
dashboard website, jadi modul ini login ke https://indosmm.id memakai INDOSMM_USERNAME dan
INDOSMM_PASSWORD, lalu membaca angka tersebut dari HTML.

- Cookie sesi disimpan di memori dan di tabel system_settings agar tidak login ulang tiap request.
- Hasil di-cache singkat (INDOSMM_WEB_CACHE_SECONDS, default 15 detik).
- Bila kredensial tidak diisi atau login gagal, fungsi mengembalikan None dan pemanggil memakai fallback.
"""
from __future__ import annotations

import html
import logging
import os
import re
from datetime import datetime, timezone
from typing import Any

import httpx
from sqlalchemy.orm import Session

log = logging.getLogger("ayaka.indosmm_web")

BASE = os.getenv("INDOSMM_WEB_URL", "https://indosmm.id").rstrip("/")
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
COOKIE_KEY = "indosmm_web_session"
PAGES = ("/", "/account", "/orders", "/addfunds")

# diurutkan dari label paling spesifik
SPENT_LABELS = (r"total\s*belanja", r"total\s*pengeluaran", r"total\s*spen[dt]", r"pengeluaran", r"spen[dt]", r"belanja")
BAL_LABELS = (r"saldo\s*akun", r"saldo\s*anda", r"your\s*balance", r"saldo", r"balance")
MONEY = r"(?:rp\.?|idr)?\s*([0-9][0-9.,]*)"

_cache: dict[str, Any] = {"at": None, "data": None}
_cookies: dict[str, str] = {}


def configured() -> bool:
    return bool(os.getenv("INDOSMM_USERNAME", "").strip() and os.getenv("INDOSMM_PASSWORD", "").strip())


def parse_money(raw: str) -> float | None:
    """'3,220' -> 3220, '12.079' -> 12079, '1,234.56' -> 1234.56, '1.234,56' -> 1234.56."""
    s = (raw or "").strip().strip(".,")
    if not s or not re.search(r"\d", s):
        return None
    if re.fullmatch(r"\d{1,3}(,\d{3})+(\.\d+)?", s):
        s = s.replace(",", "")
    elif re.fullmatch(r"\d{1,3}(\.\d{3})+(,\d+)?", s):
        s = s.replace(".", "").replace(",", ".")
    elif "," in s and "." not in s:
        s = s.replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return None


def _text(page: str) -> str:
    page = re.sub(r"(?is)<(script|style|noscript)[^>]*>.*?</\1>", " ", page)
    page = re.sub(r"(?s)<[^>]+>", " ", page)
    return re.sub(r"\s+", " ", html.unescape(page))


def _find(labels: tuple[str, ...], text: str) -> float | None:
    # label lalu angka uang dalam jarak dekat, mis. "Total Belanja Rp 3,220" / "Rp 3,220 Total Belanja"
    for label in labels:
        for pat in (r"\b" + label + r"\b[^0-9]{0,40}?" + MONEY, r"(?:rp\.?|idr)\s*([0-9][0-9.,]*)\s{0,3}" + label + r"\b"):
            m = re.search(pat, text, re.I)
            if m:
                v = parse_money(m.group(1))
                if v is not None:
                    return v
    return None


def extract(page_html: str) -> dict:
    text = _text(page_html)
    return {"total_spent": _find(SPENT_LABELS, text), "balance": _find(BAL_LABELS, text)}


def _logged_in(page_html: str) -> bool:
    return 'name="LoginForm[password]"' not in page_html and "/logout" in page_html


def _load_cookies(db: Session | None) -> None:
    if _cookies or db is None:
        return
    try:
        from services import get_setting
        _cookies.update(get_setting(db, COOKIE_KEY, {}).get("cookies") or {})
    except Exception:  # tabel belum siap, abaikan
        pass


def _save_cookies(db: Session | None, jar: httpx.Cookies) -> None:
    _cookies.clear()
    _cookies.update({c.name: c.value for c in jar.jar})
    if db is None:
        return
    try:
        from services import put_setting
        put_setting(db, COOKIE_KEY, {"cookies": dict(_cookies), "saved_at": datetime.now(timezone.utc).isoformat()}, None)
        db.commit()
    except Exception as exc:
        log.warning("Gagal menyimpan cookie IndoSMM: %s", exc)
        db.rollback()


def _login(client: httpx.Client) -> bool:
    r = client.get(BASE + "/")
    if _logged_in(r.text):
        return True
    m = re.search(r'name="_csrf"\s+value="([^"]+)"', r.text) or re.search(r'name="csrf-token"\s+content="([^"]+)"', r.text)
    data = {"LoginForm[username]": os.getenv("INDOSMM_USERNAME", "").strip(),
            "LoginForm[password]": os.getenv("INDOSMM_PASSWORD", "").strip(), "LoginForm[remember]": "1"}
    if m:
        data["_csrf"] = m.group(1)
    r = client.post(BASE + "/", data=data, headers={"Referer": BASE + "/", "Origin": BASE})
    ok = _logged_in(r.text)
    if not ok:
        log.warning("Login dashboard IndoSMM gagal (periksa INDOSMM_USERNAME/INDOSMM_PASSWORD atau captcha)")
    return ok


def account_stats(db: Session | None = None, max_age: float | None = None) -> dict | None:
    """{'total_spent': float|None, 'balance': float|None, 'fetched_at': iso} atau None bila tidak tersedia."""
    if not configured():
        return None
    max_age = float(os.getenv("INDOSMM_WEB_CACHE_SECONDS", "15")) if max_age is None else max_age
    now = datetime.now(timezone.utc)
    if _cache["at"] and (now - _cache["at"]).total_seconds() < max_age:
        return _cache["data"]
    _load_cookies(db)
    out: dict[str, Any] = {"total_spent": None, "balance": None}
    try:
        with httpx.Client(timeout=15, follow_redirects=True, cookies=dict(_cookies),
                          headers={"User-Agent": UA, "Accept-Language": "id-ID,id;q=0.9,en;q=0.8"}) as c:
            first = c.get(BASE + "/")
            relogged = False
            if not _logged_in(first.text):
                if not _login(c):
                    _cache.update(at=now, data=None)
                    return None
                relogged = True
                first = c.get(BASE + "/")
            pages = [first.text]
            found = extract(first.text)
            for path in PAGES[1:]:
                if found["total_spent"] is not None and found["balance"] is not None:
                    break
                try:
                    p = c.get(BASE + path).text
                except httpx.HTTPError:
                    continue
                pages.append(p)
                f = extract(p)
                found = {k: found[k] if found[k] is not None else f[k] for k in found}
            out.update(found)
            if relogged:
                _save_cookies(db, c.cookies)
    except httpx.HTTPError as exc:
        log.warning("Dashboard IndoSMM tidak dapat dihubungi: %s", exc)
        return _cache["data"]  # pakai data terakhir bila ada
    out["fetched_at"] = now.isoformat()
    _cache.update(at=now, data=out)
    return out
