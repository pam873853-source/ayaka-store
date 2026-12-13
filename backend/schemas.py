"""Skema Pydantic untuk validasi input."""
from __future__ import annotations

import re
import uuid
from decimal import Decimal
from typing import Literal

from email_validator import EmailNotValidError, validate_email
from pydantic import BaseModel, ConfigDict, Field, field_validator

from security import USERNAME_RE, password_problems

ProductStatus = Literal["AVAILABLE", "COMING_SOON", "OUT_OF_STOCK", "DISABLED"]
OrderStatus = Literal["PENDING", "PROCESSING", "SUCCESS", "FAILED", "CANCELLED"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


# ------------------------------------------------------------------ auth
class RegisterIn(Strict):
    username: str = Field(min_length=3, max_length=30)
    email: str = Field(max_length=254)
    full_name: str = Field(min_length=2, max_length=120)
    password: str = Field(min_length=8, max_length=128)
    turnstile_token: str | None = Field(None, max_length=2048)

    @field_validator("username")
    @classmethod
    def _u(cls, v: str) -> str:
        if not USERNAME_RE.match(v):
            raise ValueError("Username 3-30 karakter: huruf, angka, titik, atau underscore")
        return v

    @field_validator("email")
    @classmethod
    def _e(cls, v: str) -> str:
        try:
            return validate_email(v, check_deliverability=False).normalized.lower()
        except EmailNotValidError as exc:
            raise ValueError("Format email tidak valid") from exc

    @field_validator("password")
    @classmethod
    def _p(cls, v: str) -> str:
        if (p := password_problems(v)):
            raise ValueError(p)
        return v


class LoginIn(Strict):
    login: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=128)
    turnstile_token: str | None = Field(None, max_length=2048)


class HumanVerifyIn(Strict):
    token: str = Field(min_length=1, max_length=2048)


class SmmOrderIn(Strict):
    service_id: str = Field(min_length=1, max_length=64, pattern=r"^[0-9A-Za-z_-]+$")
    link: str = Field(min_length=3, max_length=500)
    quantity: int = Field(1, ge=1, le=100_000_000)
    comments: str | None = Field(None, max_length=200_000)
    idempotency_key: str | None = Field(None, max_length=80)


class SmmSettingsIn(Strict):
    markup_percent: float | None = Field(None, ge=0, le=1000)
    sync_minutes: int | None = Field(None, ge=1, le=1440)
    enabled: bool | None = None


class NokosOrderIn(Strict):
    server: int = Field(1, ge=1, le=2)
    country_id: str = Field(min_length=1, max_length=64)
    service_id: str = Field(min_length=1, max_length=64)
    product_id: str = Field(min_length=1, max_length=64)
    operator_id: str | None = Field(None, max_length=64)
    expected_price: float | None = Field(None, ge=0)
    idempotency_key: str | None = Field(None, max_length=80)


class NokosActionIn(Strict):
    action: Literal["cancel", "finish", "resend"]


class NokosSettingsIn(Strict):
    markup_percent: float | None = Field(None, ge=0, le=1000)
    enabled: bool | None = None
    servers: list[Literal[1, 2]] | None = Field(None, min_length=1, max_length=2)


class WhatsappSettingsIn(Strict):
    enabled: bool | None = None
    url: str | None = Field(None, max_length=300, pattern=r"^https://(www\.)?(whatsapp\.com|chat\.whatsapp\.com|wa\.me)/.+")
    title: str | None = Field(None, max_length=120)
    message: str | None = Field(None, max_length=400)


class ChangePasswordIn(Strict):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)

    @field_validator("new_password")
    @classmethod
    def _p(cls, v: str) -> str:
        if (p := password_problems(v)):
            raise ValueError(p)
        return v


class ForgotPasswordIn(Strict):
    email: str = Field(min_length=3, max_length=254)

    @field_validator("email")
    @classmethod
    def _e(cls, v: str) -> str:
        try:
            return validate_email(v, check_deliverability=False).normalized.lower()
        except EmailNotValidError as exc:
            raise ValueError("Format email tidak valid") from exc


class ResetPasswordIn(ForgotPasswordIn):
    code: str = Field(min_length=6, max_length=6, pattern=r"^[0-9]{6}$")
    new_password: str = Field(min_length=8, max_length=128)

    @field_validator("new_password")
    @classmethod
    def _p(cls, v: str) -> str:
        if (p := password_problems(v)):
            raise ValueError(p)
        return v


# ------------------------------------------------------------------ profil & setting
class ProfileIn(Strict):
    full_name: str | None = Field(default=None, max_length=120)
    phone: str | None = Field(default=None, max_length=32)
    bio: str | None = Field(default=None, max_length=280)

    @field_validator("phone")
    @classmethod
    def _ph(cls, v: str | None) -> str | None:
        if v and not re.fullmatch(r"\+?[0-9 \-]{6,20}", v):
            raise ValueError("Nomor telepon tidak valid")
        return v


class SettingsIn(Strict):
    theme: Literal["system", "dark", "light"] | None = None
    sidebar_collapsed: bool | None = None
    notify_order_email: bool | None = None


# ------------------------------------------------------------------ order
class OrderIn(Strict):
    package_id: uuid.UUID
    quantity: int = Field(default=1, ge=1, le=10_000_000)
    target: dict[str, str] = Field(default_factory=dict)
    note: str | None = Field(default=None, max_length=500)
    idempotency_key: str | None = Field(default=None, max_length=80, pattern=r"^[A-Za-z0-9_\-:.]+$")

    @field_validator("target")
    @classmethod
    def _t(cls, v: dict[str, str]) -> dict[str, str]:
        if len(v) > 10:
            raise ValueError("Terlalu banyak field target")
        for k, val in v.items():
            if not re.fullmatch(r"[a-z_]{1,32}", k):
                raise ValueError(f"Nama field target tidak valid: {k}")
            if len(str(val)) > 300:
                raise ValueError(f"Nilai {k} terlalu panjang")
        return v


class ApiOrderIn(Strict):
    service: uuid.UUID = Field(description="ID layanan dari GET /services")
    quantity: int = Field(default=1, ge=1, le=10_000_000)
    target: dict[str, str] = Field(default_factory=dict)
    link: str | None = Field(default=None, max_length=300)
    idempotency_key: str | None = Field(default=None, max_length=80, pattern=r"^[A-Za-z0-9_\-:.]+$")


# ------------------------------------------------------------------ API key
class ApiKeyIn(Strict):
    name: str = Field(min_length=2, max_length=80)
    scopes: list[Literal["services:read", "orders:read", "orders:write", "balance:read"]] = Field(
        default_factory=lambda: ["services:read", "orders:read", "orders:write", "balance:read"])
    rate_limit_per_minute: int = Field(default=60, ge=1, le=600)


class ApiKeyAdminIn(Strict):
    rate_limit_per_minute: int | None = Field(default=None, ge=1, le=6000)
    scopes: list[Literal["services:read", "orders:read", "orders:write", "balance:read"]] | None = None


# ------------------------------------------------------------------ admin
class InputField(Strict):
    key: str = Field(pattern=r"^[a-z_]{1,32}$")
    label: str = Field(min_length=1, max_length=60)
    type: Literal["text", "email", "number", "url"] = "text"
    required: bool = True


class ProductIn(Strict):
    category_slug: Literal["app-premium", "game-topup", "smm-panel"]
    slug: str = Field(pattern=r"^[a-z0-9\-]{2,80}$")
    name: str = Field(min_length=2, max_length=120)
    short_desc: str | None = Field(default=None, max_length=240)
    description: str | None = Field(default=None, max_length=5000)
    status: ProductStatus = "COMING_SOON"
    track_stock: bool = True
    fulfillment: Literal["MANUAL", "PROVIDER"] = "MANUAL"
    input_fields: list[InputField] = Field(default_factory=list, max_length=6)
    sort_order: int = 0


class ProductPatch(Strict):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    short_desc: str | None = Field(default=None, max_length=240)
    description: str | None = Field(default=None, max_length=5000)
    status: ProductStatus | None = None
    track_stock: bool | None = None
    fulfillment: Literal["MANUAL", "PROVIDER"] | None = None
    input_fields: list[InputField] | None = Field(default=None, max_length=6)
    logo_url: str | None = Field(default=None, max_length=500)
    sort_order: int | None = None

    @field_validator("logo_url")
    @classmethod
    def _logo(cls, v: str | None) -> str | None:
        if v and not (v.startswith("https://") or v.startswith("/assets/") or v.startswith("/api/media/")):
            raise ValueError("URL logo harus https:// atau path aset lokal")
        return v


class PackageIn(Strict):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=1000)
    duration_label: str | None = Field(default=None, max_length=60)
    pricing_mode: Literal["FIXED", "PER_1000"] = "FIXED"
    price: Decimal = Field(ge=0, max_digits=14, decimal_places=2)
    min_qty: int = Field(default=1, ge=1)
    max_qty: int = Field(default=1, ge=1)
    provider_service_id: uuid.UUID | None = None
    is_active: bool = True
    sort_order: int = 0
    initial_stock: int = Field(default=0, ge=0, le=1_000_000)


class BulkStatusIn(Strict):
    category: Literal["app-premium", "game-topup"]
    status: Literal["AVAILABLE", "COMING_SOON"]


class StockAccountItem(Strict):
    account: str = Field(min_length=3, max_length=500)
    generator_url: str | None = Field(default=None, max_length=1000)
    extra: str | None = Field(default=None, max_length=1000)


class StockAccountsIn(Strict):
    items: list[StockAccountItem] = Field(min_length=1, max_length=500)


class PackagePatch(Strict):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=1000)
    duration_label: str | None = Field(default=None, max_length=60)
    price: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)
    min_qty: int | None = Field(default=None, ge=1)
    max_qty: int | None = Field(default=None, ge=1)
    provider_service_id: uuid.UUID | None = None
    is_active: bool | None = None
    sort_order: int | None = None


class StockIn(Strict):
    action: Literal["ADD", "REDUCE", "SET"]
    quantity: int = Field(ge=0, le=1_000_000)
    note: str = Field(min_length=2, max_length=500)


class OrderStatusIn(Strict):
    status: OrderStatus
    delivery_note: str | None = Field(default=None, max_length=4000)
    reason: str | None = Field(default=None, max_length=1000)


class BalanceAdjustIn(Strict):
    amount: Decimal = Field(max_digits=14, decimal_places=2)
    note: str = Field(min_length=3, max_length=300)


class UserPatch(Strict):
    is_active: bool | None = None
    role: Literal["admin", "customer"] | None = None


class ProviderIn(Strict):
    name: str = Field(min_length=2, max_length=80)
    adapter: Literal["smm_v2"] = "smm_v2"
    api_url: str = Field(max_length=300, pattern=r"^https://")
    api_key_env: str = Field(pattern=r"^[A-Z][A-Z0-9_]{2,79}$")
    is_active: bool = False


class ProviderPatch(Strict):
    api_url: str | None = Field(default=None, max_length=300, pattern=r"^https://")
    api_key_env: str | None = Field(default=None, pattern=r"^[A-Z][A-Z0-9_]{2,79}$")
    is_active: bool | None = None


class MaintenanceIn(Strict):
    enabled: bool
    message: str | None = Field(default=None, max_length=500)


class StoreSettingsIn(Strict):
    name: str | None = Field(default=None, max_length=80)
    support_contact: str | None = Field(default=None, max_length=200)


class TrackIn(Strict):
    visitor_id: str = Field(pattern=r"^[A-Za-z0-9_\-]{8,64}$")
    path: str = Field(max_length=255)
    referrer: str | None = Field(default=None, max_length=500)


class TopupIn(Strict):
    amount: Decimal = Field(gt=0, max_digits=14, decimal_places=2)
    method_code: str = Field(max_length=40)
