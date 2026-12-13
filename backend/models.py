"""Model ORM SQLAlchemy 2.x — mencerminkan database/schema.sql (sumber kebenaran struktur)."""
from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (BigInteger, Boolean, Date, ForeignKey, Integer, LargeBinary, Numeric,
                        String, Text, text)
from sqlalchemy.dialects.postgresql import ARRAY, CITEXT, ENUM, INET, JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.types import DateTime

from database import Base

ProductStatusEnum = ENUM("AVAILABLE", "COMING_SOON", "OUT_OF_STOCK", "DISABLED", name="product_status", create_type=False)
OrderStatusEnum = ENUM("PENDING", "PROCESSING", "SUCCESS", "FAILED", "CANCELLED", name="order_status", create_type=False)
ThemeEnum = ENUM("system", "dark", "light", name="theme_mode", create_type=False)

TS = DateTime(timezone=True)


def uuid_pk() -> Mapped[uuid.UUID]:
    return mapped_column(UUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()"))


def created() -> Mapped[datetime]:
    return mapped_column(TS, server_default=text("now()"), nullable=False)


# ---------------------------------------------------------------- users
class User(Base):
    __tablename__ = "users"
    id: Mapped[uuid.UUID] = uuid_pk()
    username: Mapped[str] = mapped_column(CITEXT, unique=True)
    email: Mapped[str] = mapped_column(CITEXT, unique=True)
    password_hash: Mapped[str] = mapped_column(Text)
    balance: Mapped[Decimal] = mapped_column(Numeric(14, 2), server_default="0")
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    must_change_password: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    email_verified_at: Mapped[datetime | None] = mapped_column(TS)
    last_login_at: Mapped[datetime | None] = mapped_column(TS)
    failed_login_count: Mapped[int] = mapped_column(Integer, server_default="0")
    locked_until: Mapped[datetime | None] = mapped_column(TS)
    created_at: Mapped[datetime] = created()
    updated_at: Mapped[datetime] = created()

    profile: Mapped["UserProfile"] = relationship(back_populates="user", uselist=False, lazy="joined")
    settings: Mapped["UserSetting"] = relationship(back_populates="user", uselist=False, lazy="joined")
    roles: Mapped[list["Role"]] = relationship(secondary="user_roles", lazy="selectin")


class UserSession(Base):
    __tablename__ = "user_sessions"
    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    refresh_token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    user_agent: Mapped[str | None] = mapped_column(Text)
    ip_address: Mapped[str | None] = mapped_column(INET)
    expires_at: Mapped[datetime] = mapped_column(TS)
    revoked_at: Mapped[datetime | None] = mapped_column(TS)
    last_seen_at: Mapped[datetime] = created()
    created_at: Mapped[datetime] = created()


class UserProfile(Base):
    __tablename__ = "user_profiles"
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    full_name: Mapped[str | None] = mapped_column(String(120))
    avatar_url: Mapped[str | None] = mapped_column(Text)
    phone: Mapped[str | None] = mapped_column(String(32))
    bio: Mapped[str | None] = mapped_column(String(280))
    updated_at: Mapped[datetime] = created()
    user: Mapped[User] = relationship(back_populates="profile")


class UserSetting(Base):
    __tablename__ = "user_settings"
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    theme: Mapped[str] = mapped_column(ThemeEnum, server_default="system")
    language: Mapped[str] = mapped_column(String(8), server_default="id")
    sidebar_collapsed: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    notify_order_email: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    updated_at: Mapped[datetime] = created()
    user: Mapped[User] = relationship(back_populates="settings")


# ---------------------------------------------------------------- RBAC
class Role(Base):
    __tablename__ = "roles"
    id: Mapped[uuid.UUID] = uuid_pk()
    name: Mapped[str] = mapped_column(String(40), unique=True)
    description: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = created()
    permissions: Mapped[list["Permission"]] = relationship(secondary="role_permissions", lazy="selectin")


class Permission(Base):
    __tablename__ = "permissions"
    id: Mapped[uuid.UUID] = uuid_pk()
    code: Mapped[str] = mapped_column(String(60), unique=True)
    description: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = created()


class RolePermission(Base):
    __tablename__ = "role_permissions"
    role_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("roles.id", ondelete="CASCADE"), primary_key=True)
    permission_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("permissions.id", ondelete="CASCADE"), primary_key=True)


class UserRole(Base):
    __tablename__ = "user_roles"
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    role_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("roles.id", ondelete="CASCADE"), primary_key=True)
    granted_at: Mapped[datetime] = created()


# ---------------------------------------------------------------- catalog
class ProductCategory(Base):
    __tablename__ = "product_categories"
    id: Mapped[uuid.UUID] = uuid_pk()
    slug: Mapped[str] = mapped_column(String(40), unique=True)
    name: Mapped[str] = mapped_column(String(80))
    description: Mapped[str | None] = mapped_column(Text)
    sort_order: Mapped[int] = mapped_column(Integer, server_default="0")
    created_at: Mapped[datetime] = created()


class Product(Base):
    __tablename__ = "products"
    id: Mapped[uuid.UUID] = uuid_pk()
    category_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("product_categories.id"))
    slug: Mapped[str] = mapped_column(String(80), unique=True)
    name: Mapped[str] = mapped_column(String(120))
    short_desc: Mapped[str | None] = mapped_column(String(240))
    description: Mapped[str | None] = mapped_column(Text)
    logo_url: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(ProductStatusEnum, server_default="COMING_SOON")
    track_stock: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    fulfillment: Mapped[str] = mapped_column(String(16), server_default="MANUAL")
    input_fields: Mapped[list] = mapped_column(JSONB, server_default=text("'[]'::jsonb"))
    sort_order: Mapped[int] = mapped_column(Integer, server_default="0")
    created_at: Mapped[datetime] = created()
    updated_at: Mapped[datetime] = created()

    category: Mapped[ProductCategory] = relationship(lazy="joined")
    packages: Mapped[list["ProductPackage"]] = relationship(
        back_populates="product", lazy="selectin", order_by="ProductPackage.sort_order")


class ProductPackage(Base):
    __tablename__ = "product_packages"
    id: Mapped[uuid.UUID] = uuid_pk()
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("products.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str | None] = mapped_column(Text)
    duration_label: Mapped[str | None] = mapped_column(String(60))
    pricing_mode: Mapped[str] = mapped_column(String(10), server_default="FIXED")
    price: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    min_qty: Mapped[int] = mapped_column(Integer, server_default="1")
    max_qty: Mapped[int] = mapped_column(Integer, server_default="1")
    provider_service_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("provider_services.id", ondelete="SET NULL"))
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    sort_order: Mapped[int] = mapped_column(Integer, server_default="0")
    created_at: Mapped[datetime] = created()
    updated_at: Mapped[datetime] = created()

    product: Mapped[Product] = relationship(back_populates="packages")
    stock: Mapped["ProductStock | None"] = relationship(lazy="joined", uselist=False)
    provider_service: Mapped["ProviderService | None"] = relationship(lazy="joined")


class ProductStock(Base):
    __tablename__ = "product_stock"
    package_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("product_packages.id", ondelete="CASCADE"), primary_key=True)
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("products.id", ondelete="CASCADE"))
    quantity: Mapped[int] = mapped_column(Integer, server_default="0")
    updated_at: Mapped[datetime] = created()


class StockMovement(Base):
    __tablename__ = "stock_movements"
    id: Mapped[uuid.UUID] = uuid_pk()
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("products.id", ondelete="CASCADE"))
    package_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("product_packages.id", ondelete="SET NULL"))
    admin_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    order_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("orders.id", ondelete="SET NULL"))
    movement_type: Mapped[str] = mapped_column(String(16))
    quantity_change: Mapped[int] = mapped_column(Integer)
    quantity_before: Mapped[int] = mapped_column(Integer)
    quantity_after: Mapped[int] = mapped_column(Integer)
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = created()


class StockAccount(Base):
    """Satu unit stok berisi data akun premium yang dikirim otomatis ke pembeli."""
    __tablename__ = "stock_accounts"
    id: Mapped[uuid.UUID] = uuid_pk()
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("products.id", ondelete="CASCADE"))
    package_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("product_packages.id", ondelete="CASCADE"))
    account: Mapped[str] = mapped_column(Text)
    generator_url: Mapped[str | None] = mapped_column(Text)
    extra: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(12), server_default="AVAILABLE")
    order_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("orders.id", ondelete="SET NULL"))
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = created()
    sold_at: Mapped[datetime | None] = mapped_column(TS)


# ---------------------------------------------------------------- orders
class Order(Base):
    __tablename__ = "orders"
    id: Mapped[uuid.UUID] = uuid_pk()
    order_number: Mapped[str] = mapped_column(String(24), unique=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("products.id"))
    status: Mapped[str] = mapped_column(OrderStatusEnum, server_default="PENDING")
    total_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    payment_method: Mapped[str] = mapped_column(String(10), server_default="BALANCE")
    payment_status: Mapped[str] = mapped_column(String(12), server_default="PAID")
    paid_at: Mapped[datetime | None] = mapped_column(TS)
    source: Mapped[str] = mapped_column(String(8), server_default="WEB")
    api_key_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("api_keys.id", ondelete="SET NULL"))
    idempotency_key: Mapped[str | None] = mapped_column(String(80))
    target_data: Mapped[dict] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    customer_note: Mapped[str | None] = mapped_column(String(500))
    delivery_note: Mapped[str | None] = mapped_column(Text)
    failure_reason: Mapped[str | None] = mapped_column(Text)
    processed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = created()
    updated_at: Mapped[datetime] = created()
    completed_at: Mapped[datetime | None] = mapped_column(TS)

    product: Mapped[Product] = relationship(lazy="joined")
    user: Mapped[User] = relationship(foreign_keys=[user_id], lazy="joined")
    items: Mapped[list["OrderItem"]] = relationship(lazy="selectin", back_populates="order")
    provider_order: Mapped["ProviderOrder | None"] = relationship(lazy="selectin", uselist=False)


class OrderItem(Base):
    __tablename__ = "order_items"
    id: Mapped[uuid.UUID] = uuid_pk()
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"))
    package_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("product_packages.id", ondelete="SET NULL"))
    package_name: Mapped[str] = mapped_column(String(120))
    pricing_mode: Mapped[str] = mapped_column(String(10))
    unit_price: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    quantity: Mapped[int] = mapped_column(Integer)
    subtotal: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    created_at: Mapped[datetime] = created()
    order: Mapped[Order] = relationship(back_populates="items")


class Transaction(Base):
    __tablename__ = "transactions"
    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    order_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("orders.id", ondelete="SET NULL"))
    type: Mapped[str] = mapped_column(String(16))
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    balance_before: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    balance_after: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    description: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = created()


class TransactionLog(Base):
    __tablename__ = "transaction_logs"
    id: Mapped[uuid.UUID] = uuid_pk()
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"))
    from_status: Mapped[str | None] = mapped_column(OrderStatusEnum)
    to_status: Mapped[str] = mapped_column(OrderStatusEnum)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    actor_type: Mapped[str] = mapped_column(String(12), server_default="SYSTEM")
    message: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = created()


class PaymentMethod(Base):
    __tablename__ = "payment_methods"
    id: Mapped[uuid.UUID] = uuid_pk()
    code: Mapped[str] = mapped_column(String(40), unique=True)
    name: Mapped[str] = mapped_column(String(80))
    gateway: Mapped[str] = mapped_column(String(40))
    fee_flat: Mapped[Decimal] = mapped_column(Numeric(14, 2), server_default="0")
    fee_percent: Mapped[Decimal] = mapped_column(Numeric(6, 3), server_default="0")
    min_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), server_default="10000")
    max_amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), server_default="10000000")
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    created_at: Mapped[datetime] = created()


class PaymentTransaction(Base):
    __tablename__ = "payment_transactions"
    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    payment_method_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("payment_methods.id", ondelete="SET NULL"))
    reference: Mapped[str] = mapped_column(String(40), unique=True)
    gateway_reference: Mapped[str | None] = mapped_column(String(120))
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    fee: Mapped[Decimal] = mapped_column(Numeric(14, 2), server_default="0")
    status: Mapped[str] = mapped_column(String(12), server_default="PENDING")
    checkout_url: Mapped[str | None] = mapped_column(Text)
    raw_callback: Mapped[dict | None] = mapped_column(JSONB)
    paid_at: Mapped[datetime | None] = mapped_column(TS)
    expires_at: Mapped[datetime | None] = mapped_column(TS)
    created_at: Mapped[datetime] = created()
    updated_at: Mapped[datetime] = created()


# ---------------------------------------------------------------- providers
class Provider(Base):
    __tablename__ = "providers"
    id: Mapped[uuid.UUID] = uuid_pk()
    name: Mapped[str] = mapped_column(String(80), unique=True)
    adapter: Mapped[str] = mapped_column(String(40), server_default="smm_v2")
    api_url: Mapped[str] = mapped_column(Text)
    api_key_env: Mapped[str] = mapped_column(String(80))
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    last_balance: Mapped[Decimal | None] = mapped_column(Numeric(14, 4))
    balance_currency: Mapped[str | None] = mapped_column(String(8))
    last_checked_at: Mapped[datetime | None] = mapped_column(TS)
    last_error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = created()
    updated_at: Mapped[datetime] = created()


class ProviderService(Base):
    __tablename__ = "provider_services"
    id: Mapped[uuid.UUID] = uuid_pk()
    provider_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("providers.id", ondelete="CASCADE"))
    external_service_id: Mapped[str] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(Text)
    category: Mapped[str | None] = mapped_column(Text)
    rate_per_1000: Mapped[Decimal] = mapped_column(Numeric(14, 4), server_default="0")
    min_qty: Mapped[int] = mapped_column(Integer, server_default="1")
    max_qty: Mapped[int] = mapped_column(Integer, server_default="1")
    raw: Mapped[dict | None] = mapped_column(JSONB)
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    synced_at: Mapped[datetime] = created()
    provider: Mapped[Provider] = relationship(lazy="joined")


class ProviderOrder(Base):
    __tablename__ = "provider_orders"
    id: Mapped[uuid.UUID] = uuid_pk()
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"), unique=True)
    provider_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("providers.id"))
    provider_service_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("provider_services.id", ondelete="SET NULL"))
    external_order_id: Mapped[str | None] = mapped_column(String(80))
    status: Mapped[str] = mapped_column(String(32), server_default="SUBMITTED")
    start_count: Mapped[int | None] = mapped_column(Integer)
    remains: Mapped[int | None] = mapped_column(Integer)
    charge: Mapped[Decimal | None] = mapped_column(Numeric(14, 4))
    request_payload: Mapped[dict | None] = mapped_column(JSONB)
    response_payload: Mapped[dict | None] = mapped_column(JSONB)
    last_checked_at: Mapped[datetime | None] = mapped_column(TS)
    created_at: Mapped[datetime] = created()
    updated_at: Mapped[datetime] = created()


# ---------------------------------------------------------------- API keys & logs
class ApiKey(Base):
    __tablename__ = "api_keys"
    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(80))
    key_prefix: Mapped[str] = mapped_column(String(24))
    key_hash: Mapped[str] = mapped_column(String(64), unique=True)
    scopes: Mapped[list[str]] = mapped_column(ARRAY(Text))
    rate_limit_per_minute: Mapped[int] = mapped_column(Integer, server_default="60")
    status: Mapped[str] = mapped_column(String(10), server_default="ACTIVE")
    last_used_at: Mapped[datetime | None] = mapped_column(TS)
    last_used_ip: Mapped[str | None] = mapped_column(INET)
    revoked_at: Mapped[datetime | None] = mapped_column(TS)
    created_at: Mapped[datetime] = created()
    user: Mapped[User] = relationship(lazy="joined")


class ApiUsageLog(Base):
    __tablename__ = "api_usage_logs"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    api_key_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("api_keys.id", ondelete="CASCADE"))
    request_id: Mapped[str | None] = mapped_column(String(40))
    method: Mapped[str] = mapped_column(String(8))
    path: Mapped[str] = mapped_column(Text)
    status_code: Mapped[int] = mapped_column(Integer)
    duration_ms: Mapped[int | None] = mapped_column(Integer)
    ip_address: Mapped[str | None] = mapped_column(INET)
    created_at: Mapped[datetime] = created()


class VisitorLog(Base):
    __tablename__ = "visitor_logs"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    visitor_id: Mapped[str] = mapped_column(String(64))
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    path: Mapped[str] = mapped_column(String(255))
    referrer: Mapped[str | None] = mapped_column(Text)
    user_agent: Mapped[str | None] = mapped_column(Text)
    ip_hash: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = created()


class DailyStatistic(Base):
    __tablename__ = "daily_statistics"
    stat_date: Mapped[date] = mapped_column(Date, primary_key=True)
    unique_visitors: Mapped[int] = mapped_column(Integer, server_default="0")
    page_views: Mapped[int] = mapped_column(Integer, server_default="0")
    new_users: Mapped[int] = mapped_column(Integer, server_default="0")
    orders_total: Mapped[int] = mapped_column(Integer, server_default="0")
    orders_success: Mapped[int] = mapped_column(Integer, server_default="0")
    orders_pending: Mapped[int] = mapped_column(Integer, server_default="0")
    orders_failed: Mapped[int] = mapped_column(Integer, server_default="0")
    revenue: Mapped[Decimal] = mapped_column(Numeric(14, 2), server_default="0")
    updated_at: Mapped[datetime] = created()


class SystemSetting(Base):
    __tablename__ = "system_settings"
    key: Mapped[str] = mapped_column(String(80), primary_key=True)
    value: Mapped[dict] = mapped_column(JSONB)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_at: Mapped[datetime] = created()


class MaintenanceLog(Base):
    __tablename__ = "maintenance_logs"
    id: Mapped[uuid.UUID] = uuid_pk()
    enabled: Mapped[bool] = mapped_column(Boolean)
    message: Mapped[str | None] = mapped_column(Text)
    admin_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = created()


class AdminLog(Base):
    __tablename__ = "admin_logs"
    id: Mapped[uuid.UUID] = uuid_pk()
    admin_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    action: Mapped[str] = mapped_column(String(80))
    entity_type: Mapped[str | None] = mapped_column(String(40))
    entity_id: Mapped[str | None] = mapped_column(String(64))
    details: Mapped[dict] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    ip_address: Mapped[str | None] = mapped_column(INET)
    created_at: Mapped[datetime] = created()


class Notification(Base):
    __tablename__ = "notifications"
    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    title: Mapped[str] = mapped_column(String(140))
    body: Mapped[str | None] = mapped_column(Text)
    link: Mapped[str | None] = mapped_column(Text)
    read_at: Mapped[datetime | None] = mapped_column(TS)
    created_at: Mapped[datetime] = created()


class MediaFile(Base):
    __tablename__ = "media_files"
    id: Mapped[uuid.UUID] = uuid_pk()
    owner_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    content_type: Mapped[str] = mapped_column(String(40))
    size_bytes: Mapped[int] = mapped_column(Integer)
    data: Mapped[bytes] = mapped_column(LargeBinary)
    created_at: Mapped[datetime] = created()


class OAuthAccount(Base):
    """Akun login pihak ketiga (GitHub / Google) yang ditautkan ke user."""
    __tablename__ = "oauth_accounts"
    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    provider: Mapped[str] = mapped_column(String(20))
    provider_user_id: Mapped[str] = mapped_column(String(64))
    provider_username: Mapped[str | None] = mapped_column(String(120))
    email: Mapped[str | None] = mapped_column(String(254))
    created_at: Mapped[datetime] = created()
    last_login_at: Mapped[datetime | None] = mapped_column(TS)
