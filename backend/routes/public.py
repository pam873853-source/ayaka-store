"""Konfigurasi publik frontend, verifikasi Cloudflare Turnstile, dan login GitHub & Google (OAuth)."""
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
GG_STATE_COOKIE = "ayaka_gg_state"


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
        "google_login": s.google_enabled,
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


def _login_error(code: str, provider: str = "github") -> RedirectResponse:
    resp = RedirectResponse(f"/login.html?oauth_error={code}&provider={provider}", status_code=302)
    if provider == "google":
        resp.delete_cookie(GG_STATE_COOKIE, path="/api/auth/google")
    else:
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


def _unique_username(db: Session, login: str, fallback: str = "github") -> str:
    base = re.sub(r"[^A-Za-z0-9_.]", "_", login)[:24] or fallback
    if len(base) < 3:
        base = (base + ("_gg" if fallback == "google" else "_gh"))[:24]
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


# ================================================================== Google OAuth (OpenID Connect)
GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"


def _google_redirect_uri(request: Request) -> str:
    return f"{_base_url(request)}/api/auth/google/callback"


@router.get("/auth/google/start")
def google_start(request: Request, next: str | None = Query(None, max_length=200),
                 ts: str | None = Query(None, max_length=2048), db: Session = Depends(get_db)):
    s = get_settings()
    if not s.google_enabled:
        return _login_error("google_disabled", "google")
    rate_limit(db, f"gg-start:{client_ip(request)}", 20, 300)
    try:
        verify_turnstile(ts, request)  # login Google juga wajib lolos Turnstile
    except AppError:
        return _login_error("turnstile", "google")
    state, nonce = random_token(24), random_token(16)
    params = {"client_id": s.google_client_id, "redirect_uri": _google_redirect_uri(request),
              "response_type": "code", "scope": "openid email profile", "state": state, "nonce": nonce,
              "prompt": "select_account", "access_type": "online", "include_granted_scopes": "true"}
    resp = RedirectResponse(GOOGLE_AUTH_URL + "?" + urlencode(params), status_code=302)
    resp.set_cookie(GG_STATE_COOKIE, f"{state}|{_safe_next(next)}", httponly=True, secure=s.cookie_secure,
                    samesite="lax", path="/api/auth/google", max_age=600)
    return resp


@router.get("/auth/google/callback")
def google_callback(request: Request, code: str | None = Query(None, max_length=1024),
                    state: str | None = Query(None, max_length=200), error: str | None = Query(None, max_length=100),
                    db: Session = Depends(get_db)):
    s = get_settings()
    if error:
        return _login_error("google_denied", "google")
    raw = request.cookies.get(GG_STATE_COOKIE, "")
    saved_state, _, nxt = raw.partition("|")
    if not code or not state or not saved_state or not secrets.compare_digest(saved_state, state):
        return _login_error("state", "google")
    if not s.google_enabled:
        return _login_error("google_disabled", "google")
    try:
        tok = httpx.post(GOOGLE_TOKEN_URL, headers={"Accept": "application/json"},
                         data={"client_id": s.google_client_id, "client_secret": s.google_client_secret, "code": code,
                               "grant_type": "authorization_code", "redirect_uri": _google_redirect_uri(request)},
                         timeout=15).json()
        access = tok.get("access_token")
        if not access:
            return _login_error("google_token", "google")
        # Profil diambil langsung dari endpoint userinfo Google lewat HTTPS dengan access token (tanpa decode JWT lokal)
        gu = httpx.get(GOOGLE_USERINFO_URL, headers={"Authorization": f"Bearer {access}", "Accept": "application/json"},
                       timeout=15).json()
    except (httpx.HTTPError, ValueError):
        return _login_error("google_unreachable", "google")
    gid = str(gu.get("sub") or "") if isinstance(gu, dict) else ""
    if not gid:
        return _login_error("google_profile", "google")
    raw_email = str(gu.get("email") or "").strip().lower()
    verified = gu.get("email_verified") in (True, "true")
    email = raw_email if raw_email and verified else None
    if not email:
        return _login_error("google_email", "google")  # Google selalu memberi email; wajib terverifikasi

    acct = db.scalar(select(OAuthAccount).where(OAuthAccount.provider == "google", OAuthAccount.provider_user_id == gid))
    user = db.get(User, acct.user_id) if acct else None
    if not user:
        # Tautkan ke akun pelanggan dengan email terverifikasi yang sama (akun admin tidak ditautkan otomatis)
        existing = db.scalar(select(User).where(User.email == email))
        if existing and "admin" in role_names(existing):
            return _login_error("admin_link", "google")
        user = existing
    created = False
    if not user:
        local = email.split("@", 1)[0]
        user = User(username=_unique_username(db, local, "google"), email=email,
                    password_hash=hash_password(random_token(32)),  # tidak dapat dipakai login password
                    email_verified_at=datetime.now(timezone.utc))
        db.add(user)
        db.flush()
        db.add(UserProfile(user_id=user.id, full_name=(gu.get("name") or local or "Pengguna Google")[:120],
                           avatar_url=(gu.get("picture") or None)))
        db.add(UserSetting(user_id=user.id))
        db.add(UserRole(user_id=user.id, role_id=db.scalar(select(Role.id).where(Role.name == "customer"))))
        notify(db, user.id, "Selamat datang di AYAKA STORE", "Akun Anda dibuat melalui login Google.")
        created = True
    if not user.is_active:
        return _login_error("disabled", "google")
    if user.email_verified_at is None and user.email == email:
        user.email_verified_at = datetime.now(timezone.utc)
    if not acct:
        acct = OAuthAccount(user_id=user.id, provider="google", provider_user_id=gid)
        db.add(acct)
    acct.provider_username, acct.email = (str(gu.get("name") or "")[:120] or None), email
    acct.last_login_at = user.last_login_at = datetime.now(timezone.utc)
    db.flush()
    db.refresh(user)
    resp = RedirectResponse(_safe_next(nxt), status_code=302)
    issue_session(db, user, request, resp)
    resp.delete_cookie(GG_STATE_COOKIE, path="/api/auth/google")
    audit(db, None, "auth.google.register" if created else "auth.google.login", "user", user.id, ip=client_ip(request))
    db.commit()
    return resp
