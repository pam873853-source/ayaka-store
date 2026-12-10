"""Konfigurasi aplikasi dari environment variables. Tidak ada secret yang di-hardcode."""
from __future__ import annotations

import os
from functools import lru_cache


def _bool(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _list(name: str, default: str = "") -> list[str]:
    return [x.strip().rstrip("/") for x in os.getenv(name, default).split(",") if x.strip()]


class Settings:
    def __init__(self) -> None:
        self.env = os.getenv("APP_ENV", "production")
        self.database_url = os.getenv("DATABASE_URL", "")
        self.jwt_secret = os.getenv("JWT_SECRET", "")
        self.jwt_issuer = os.getenv("JWT_ISSUER", "ayaka-store")
        self.access_ttl_minutes = int(os.getenv("ACCESS_TOKEN_TTL_MINUTES", "15"))
        self.refresh_ttl_days = int(os.getenv("REFRESH_TOKEN_TTL_DAYS", "14"))
        self.cookie_secure = _bool("COOKIE_SECURE", True)
        self.cookie_samesite = os.getenv("COOKIE_SAMESITE", "lax").lower()  # lax | strict | none
        self.cookie_domain = os.getenv("COOKIE_DOMAIN") or None
        self.cors_origins = _list("CORS_ORIGINS")
        self.public_api_base = os.getenv("PUBLIC_API_BASE_URL", "")
        self.ip_hash_salt = os.getenv("IP_HASH_SALT", "")
        # Bootstrap admin (hanya dipakai bila belum ada admin di database)
        self.admin_bootstrap_username = os.getenv("ADMIN_BOOTSTRAP_USERNAME", "")
        self.admin_bootstrap_email = os.getenv("ADMIN_BOOTSTRAP_EMAIL", "")
        self.admin_bootstrap_password = os.getenv("ADMIN_BOOTSTRAP_PASSWORD", "")
        # Object storage S3-compatible (AWS S3, Cloudflare R2, Backblaze B2, dll.)
        self.s3_bucket = os.getenv("S3_BUCKET", "")
        self.s3_endpoint = os.getenv("S3_ENDPOINT_URL", "")
        self.s3_region = os.getenv("S3_REGION", "auto")
        self.s3_access_key = os.getenv("S3_ACCESS_KEY_ID", "")
        self.s3_secret_key = os.getenv("S3_SECRET_ACCESS_KEY", "")
        self.s3_public_base = os.getenv("S3_PUBLIC_BASE_URL", "").rstrip("/")
        self.max_upload_bytes = int(os.getenv("MAX_UPLOAD_BYTES", str(2 * 1024 * 1024)))
        # Dev: sajikan folder frontend dari FastAPI (jangan dipakai di Vercel)
        self.serve_frontend = _bool("SERVE_FRONTEND", False)
        self.is_serverless = bool(os.getenv("VERCEL")) or _bool("SERVERLESS", False)

    @property
    def sqlalchemy_url(self) -> str:
        url = self.database_url
        if url.startswith("postgres://"):
            url = "postgresql://" + url[len("postgres://"):]
        if url.startswith("postgresql://"):
            url = "postgresql+psycopg://" + url[len("postgresql://"):]
        return url

    def validate(self) -> None:
        missing = [n for n, v in (("DATABASE_URL", self.database_url), ("JWT_SECRET", self.jwt_secret)) if not v]
        if missing:
            raise RuntimeError("Environment variable wajib belum diset: " + ", ".join(missing))
        if len(self.jwt_secret) < 32:
            raise RuntimeError("JWT_SECRET minimal 32 karakter acak.")


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    s.validate()
    return s
