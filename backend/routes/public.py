"""Konfigurasi publik frontend, verifikasi Cloudflare Turnstile, dan login GitHub (OAuth)."""
from __future__ import annotations

import re
import secrets
from datetime import datetime, timezone
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from auth import issue_session, role_names
from config import get_settings
from database import get_db
from human import is_human, issue_human_cookie, verify_turnstile
from middleware import AppError, client_ip, ok, rate_limit
from models import OAuthAccount, Role, User, UserProfile, UserRole, UserSetting
from schemas import HumanVerifyIn
from security import hash_password, random_token
from services import audit, get_setting, notify

router = APIRouter(prefix="/api", tags=["public"])

DEFAULT_WA = {"enabled": True, "url": "https://whatsapp.com/channel/0029VbEbK4dHgZWWJmXFP52o",
              "title": "Gabung Saluran WhatsApp AYAKA STORE",
              "message": "Dapatkan info produk baru, promo, dan pengumuman layanan lebih cepat langsung dari WhatsApp."}
GH_STATE_COOKIE = "ayaka_gh_state"


_WA_CACHE: dict = {"at": 0.0, "val": None}
_WA_TTL = 30.0  # detik


def whatsapp_setting(db: Session, fresh: bool = False) -> dict:
    import time
    now = time.monotonic()
    if not fresh and _WA_CACHE["val"] is not None and now - _WA_CACHE["at"] < _WA_TTL:
        return dict(_WA_CACHE["val"])
    val = {**DEFAULT_WA, **get_setting(db, "whatsapp_channel", {})}
    _WA_CACHE.update(at=now, val=val)
    return dict(val)


@router.get("/public/config")
def public_config(request: Request, db: Session = Depends(get_db)):
    s = get_settings()
    return ok({
        "turnstile": {"enabled": s.turnstile_enabled, "site_key": s.turnstile_site_key or None},
        "human_verified": is_human(request),
        "github_login": s.github_enabled,
        "whatsapp_channel": whatsapp_setting(db),
        "smm_configured": s.indosmm_configured,
    })


@router.post("/human/verify")
def human_verify(body: HumanVerifyIn, request: Request, response: Response, db: Session = Depends(get_db)):
    if not get_settings().turnstile_enabled:
        return ok({"verified": True, "enabled": False})
    rate_limit(db, f"human:{client_ip(request)}", 30, 300)
    verify_turnstile(body.token, request)
    exp = issue_human_cookie(response)
    return ok({"verified": True, "enabled": True, "expires_at": exp})


# ================================================================== GitHub OAuth
def _base_url(request: Request) -> str:
    s = get_settings()
    if s.public_api_base:
        return s.public_api_base.rstrip("/")
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    return f"{proto}://{host}"


def _safe_next(nxt: str | None) -> str:
    if nxt and re.fullmatch(r"/[A-Za-z0-9_\-./?=&%]*", nxt) and not nxt.startswith("//"):
        return nxt
    return "/dashboard.html"


def _login_error(code: str) -> RedirectResponse:
    resp = RedirectResponse(f"/login.html?oauth_error={code}", status_code=302)
    resp.delete_cookie(GH_STATE_COOKIE, path="/api/auth/github")
    return resp


@router.get("/auth/github/start")
def github_start(request: Request, next: str | None = Query(None, max_length=200),
                 ts: str | None = Query(None, max_length=2048), db: Session = Depends(get_db)):
    s = get_settings()
    if not s.github_enabled:
        return _login_error("github_disabled")
    rate_limit(db, f"gh-start:{client_ip(request)}", 20, 300)
    try:
        verify_turnstile(ts, request)  # login GitHub juga wajib lolos Turnstile
    except AppError:
        return _login_error("turnstile")
    state = random_token(24)
    params = {"client_id": s.github_client_id, "redirect_uri": f"{_base_url(request)}/api/auth/github/callback",
              "scope": "read:user user:email", "state": state, "allow_signup": "true"}
    resp = RedirectResponse("https://github.com/login/oauth/authorize?" + urlencode(params), status_code=302)
    resp.set_cookie(GH_STATE_COOKIE, f"{state}|{_safe_next(next)}", httponly=True, secure=s.cookie_secure,
                    samesite="lax", path="/api/auth/github", max_age=600)
    return resp


def _unique_username(db: Session, login: str) -> str:
    base = re.sub(r"[^A-Za-z0-9_.]", "_", login)[:24] or "github"
    if len(base) < 3:
        base = (base + "_gh")[:24]
    cand = base
    while db.scalar(select(User.id).where(User.username == cand)):
        cand = f"{base}_{secrets.token_hex(2)}"
    return cand


@router.get("/auth/github/callback")
def github_callback(request: Request, code: str | None = Query(None, max_length=200),
                    state: str | None = Query(None, max_length=200), error: str | None = Query(None, max_length=100),
                    db: Session = Depends(get_db)):
    s = get_settings()
    if error:
        return _login_error("github_denied")
    raw = request.cookies.get(GH_STATE_COOKIE, "")
    saved_state, _, nxt = raw.partition("|")
    if not code or not state or not saved_state or not secrets.compare_digest(saved_state, state):
        return _login_error("state")
    try:
        tok = httpx.post("https://github.com/login/oauth/access_token", headers={"Accept": "application/json"},
                         data={"client_id": s.github_client_id, "client_secret": s.github_client_secret, "code": code,
                               "redirect_uri": f"{_base_url(request)}/api/auth/github/callback"}, timeout=15).json()
        access = tok.get("access_token")
        if not access:
            return _login_error("github_token")
        gh = {"Authorization": f"Bearer {access}", "Accept": "application/vnd.github+json",
              "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "AYAKA-STORE"}
        gu = httpx.get("https://api.github.com/user", headers=gh, timeout=15).json()
        emails = httpx.get("https://api.github.com/user/emails", headers=gh, timeout=15).json()
    except (httpx.HTTPError, ValueError):
        return _login_error("github_unreachable")
    gid = str(gu.get("id") or "")
    if not gid:
        return _login_error("github_profile")
    primary = next((e.get("email") for e in emails if isinstance(e, dict) and e.get("primary") and e.get("verified")), None) \
        if isinstance(emails, list) else None

    acct = db.scalar(select(OAuthAccount).where(OAuthAccount.provider == "github", OAuthAccount.provider_user_id == gid))
    user = db.get(User, acct.user_id) if acct else None
    if not user and primary:
        # Tautkan ke akun pelanggan yang memakai email terverifikasi yang sama (akun admin tidak ditautkan otomatis)
        existing = db.scalar(select(User).where(User.email == primary))
        if existing and "admin" not in role_names(existing):
            user = existing
        elif existing:
            return _login_error("admin_link")
    created = False
    if not user:
        email = primary or f"{gid}+{gu.get('login', 'github')}@users.noreply.github.com"
        if db.scalar(select(User.id).where(User.email == email)):
            return _login_error("email_conflict")
        user = User(username=_unique_username(db, str(gu.get("login") or "github")), email=email,
                    password_hash=hash_password(random_token(32)),  # tidak dapat dipakai login password
                    email_verified_at=datetime.now(timezone.utc) if primary else None)
        db.add(user)
        db.flush()
        db.add(UserProfile(user_id=user.id, full_name=(gu.get("name") or gu.get("login") or "Pengguna GitHub")[:120]))
        db.add(UserSetting(user_id=user.id))
        db.add(UserRole(user_id=user.id, role_id=db.scalar(select(Role.id).where(Role.name == "customer"))))
        notify(db, user.id, "Selamat datang di AYAKA STORE", "Akun Anda dibuat melalui login GitHub.")
        created = True
    if not user.is_active:
        return _login_error("disabled")
    if not acct:
        acct = OAuthAccount(user_id=user.id, provider="github", provider_user_id=gid)
        db.add(acct)
    acct.provider_username, acct.email = str(gu.get("login") or "")[:120], primary
    acct.last_login_at = user.last_login_at = datetime.now(timezone.utc)
    db.flush()
    db.refresh(user)
    resp = RedirectResponse(_safe_next(nxt), status_code=302)
    issue_session(db, user, request, resp)
    resp.delete_cookie(GH_STATE_COOKIE, path="/api/auth/github")
    audit(db, None, "auth.github.register" if created else "auth.github.login", "user", user.id, ip=client_ip(request))
    db.commit()
    return resp
