-- =====================================================================
--  AYAKA STORE — Skema Database Lengkap (Neon Serverless PostgreSQL)
--  Satu file untuk seluruh struktur: tabel, index, foreign key,
--  constraint, relasi, dan data referensi awal (role, permission,
--  kategori, produk katalog tanpa harga/stok).
--
--  Jalankan:  psql "$DATABASE_URL" -f database/schema.sql
--  Aman dijalankan ulang (idempotent) — memakai IF NOT EXISTS / ON CONFLICT.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;     -- email/username case-insensitive

-- ---------------------------------------------------------------------
-- Tipe enum
-- ---------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE product_status AS ENUM ('AVAILABLE','COMING_SOON','OUT_OF_STOCK','DISABLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE order_status AS ENUM ('PENDING','PROCESSING','SUCCESS','FAILED','CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE theme_mode AS ENUM ('system','dark','light');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Fungsi trigger updated_at
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $$ LANGUAGE plpgsql;

-- =====================================================================
-- 1. users
-- =====================================================================
CREATE TABLE IF NOT EXISTS users (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username              citext NOT NULL,
  email                 citext NOT NULL,
  password_hash         text   NOT NULL,
  balance               numeric(14,2) NOT NULL DEFAULT 0 CHECK (balance >= 0),
  is_active             boolean NOT NULL DEFAULT true,
  must_change_password  boolean NOT NULL DEFAULT false,
  email_verified_at     timestamptz,
  last_login_at         timestamptz,
  failed_login_count    integer NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_users_username UNIQUE (username),
  CONSTRAINT uq_users_email    UNIQUE (email)
);
CREATE INDEX IF NOT EXISTS ix_users_created_at ON users (created_at);

-- =====================================================================
-- 2. user_sessions  (refresh token disimpan sebagai hash SHA-256)
-- =====================================================================
CREATE TABLE IF NOT EXISTS user_sessions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash  char(64) NOT NULL,
  user_agent          text,
  ip_address          inet,
  expires_at          timestamptz NOT NULL,
  revoked_at          timestamptz,
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_user_sessions_token UNIQUE (refresh_token_hash)
);
CREATE INDEX IF NOT EXISTS ix_user_sessions_user ON user_sessions (user_id) WHERE revoked_at IS NULL;

-- =====================================================================
-- 3. user_profiles
-- =====================================================================
CREATE TABLE IF NOT EXISTS user_profiles (
  user_id     uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  full_name   varchar(120),
  avatar_url  text,
  phone       varchar(32),
  bio         varchar(280),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- 4. user_settings
-- =====================================================================
CREATE TABLE IF NOT EXISTS user_settings (
  user_id              uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  theme                theme_mode NOT NULL DEFAULT 'system',
  language             varchar(8) NOT NULL DEFAULT 'id',
  sidebar_collapsed    boolean NOT NULL DEFAULT false,
  notify_order_email   boolean NOT NULL DEFAULT true,
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- 5-8. RBAC: roles, permissions, role_permissions, user_roles
-- =====================================================================
CREATE TABLE IF NOT EXISTS roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        varchar(40) NOT NULL UNIQUE,
  description text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS permissions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        varchar(60) NOT NULL UNIQUE,
  description text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id       uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS user_roles (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id    uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role_id)
);
CREATE INDEX IF NOT EXISTS ix_user_roles_role ON user_roles (role_id);

-- =====================================================================
-- 9-10. product_categories, products
-- =====================================================================
CREATE TABLE IF NOT EXISTS product_categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        varchar(40) NOT NULL UNIQUE,
  name        varchar(80) NOT NULL,
  description text,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id   uuid NOT NULL REFERENCES product_categories(id) ON DELETE RESTRICT,
  slug          varchar(80) NOT NULL UNIQUE,
  name          varchar(120) NOT NULL,
  short_desc    varchar(240),
  description   text,
  logo_url      text,
  status        product_status NOT NULL DEFAULT 'COMING_SOON',
  track_stock   boolean NOT NULL DEFAULT true,
  fulfillment   varchar(16) NOT NULL DEFAULT 'MANUAL' CHECK (fulfillment IN ('MANUAL','PROVIDER')),
  -- Definisi field input pesanan, mis. [{"key":"user_id","label":"User ID","required":true}]
  input_fields  jsonb NOT NULL DEFAULT '[]'::jsonb,
  sort_order    integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_products_category ON products (category_id, sort_order);
CREATE INDEX IF NOT EXISTS ix_products_status   ON products (status);

-- =====================================================================
-- 20-21. providers, provider_services  (dibuat sebelum product_packages)
-- =====================================================================
CREATE TABLE IF NOT EXISTS providers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             varchar(80) NOT NULL UNIQUE,
  adapter          varchar(40) NOT NULL DEFAULT 'smm_v2',
  api_url          text NOT NULL,
  -- Hanya NAMA environment variable yang menyimpan API key. Key asli TIDAK disimpan di DB.
  api_key_env      varchar(80) NOT NULL,
  is_active        boolean NOT NULL DEFAULT false,
  last_balance     numeric(14,4),
  balance_currency varchar(8),
  last_checked_at  timestamptz,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS provider_services (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id         uuid NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  external_service_id varchar(64) NOT NULL,
  name                text NOT NULL,
  category            text,
  rate_per_1000       numeric(14,4) NOT NULL DEFAULT 0,
  min_qty             integer NOT NULL DEFAULT 1,
  max_qty             integer NOT NULL DEFAULT 1,
  raw                 jsonb,
  is_active           boolean NOT NULL DEFAULT true,
  synced_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_provider_service UNIQUE (provider_id, external_service_id)
);
CREATE INDEX IF NOT EXISTS ix_provider_services_provider ON provider_services (provider_id);

-- =====================================================================
-- 11. product_packages
-- =====================================================================
CREATE TABLE IF NOT EXISTS product_packages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id          uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name                varchar(120) NOT NULL,
  description         text,
  duration_label      varchar(60),
  pricing_mode        varchar(10) NOT NULL DEFAULT 'FIXED' CHECK (pricing_mode IN ('FIXED','PER_1000')),
  price               numeric(14,2) NOT NULL CHECK (price >= 0),
  min_qty             integer NOT NULL DEFAULT 1 CHECK (min_qty >= 1),
  max_qty             integer NOT NULL DEFAULT 1 CHECK (max_qty >= min_qty),
  provider_service_id uuid REFERENCES provider_services(id) ON DELETE SET NULL,
  is_active           boolean NOT NULL DEFAULT true,
  sort_order          integer NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_packages_product ON product_packages (product_id, sort_order);

-- =====================================================================
-- 12. product_stock  (stok per paket; CHECK mencegah stok minus)
-- =====================================================================
CREATE TABLE IF NOT EXISTS product_stock (
  package_id  uuid PRIMARY KEY REFERENCES product_packages(id) ON DELETE CASCADE,
  product_id  uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity    integer NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_product_stock_product ON product_stock (product_id);

-- =====================================================================
-- 13. stock_movements  (audit setiap perubahan stok)
-- =====================================================================
CREATE TABLE IF NOT EXISTS stock_movements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id      uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  package_id      uuid REFERENCES product_packages(id) ON DELETE SET NULL,
  admin_id        uuid REFERENCES users(id) ON DELETE SET NULL,
  order_id        uuid,
  movement_type   varchar(16) NOT NULL CHECK (movement_type IN ('RESTOCK','REDUCE','ADJUST','SALE','RETURN')),
  quantity_change integer NOT NULL,
  quantity_before integer NOT NULL,
  quantity_after  integer NOT NULL CHECK (quantity_after >= 0),
  note            text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_stock_movements_product ON stock_movements (product_id, created_at DESC);

-- =====================================================================
-- 23. api_keys  (dibuat sebelum orders karena direferensikan)
-- =====================================================================
CREATE TABLE IF NOT EXISTS api_keys (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                  varchar(80) NOT NULL,
  key_prefix            varchar(24) NOT NULL,
  key_hash              char(64) NOT NULL,           -- SHA-256 hex, plaintext tidak pernah disimpan
  scopes                text[] NOT NULL DEFAULT ARRAY['services:read','orders:read','orders:write','balance:read'],
  rate_limit_per_minute integer NOT NULL DEFAULT 60 CHECK (rate_limit_per_minute BETWEEN 1 AND 6000),
  status                varchar(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
  last_used_at          timestamptz,
  last_used_ip          inet,
  revoked_at            timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_api_keys_hash UNIQUE (key_hash)
);
CREATE INDEX IF NOT EXISTS ix_api_keys_user ON api_keys (user_id);

-- =====================================================================
-- 14. orders
-- =====================================================================
CREATE TABLE IF NOT EXISTS orders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number     varchar(24) NOT NULL UNIQUE,
  user_id          uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  product_id       uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  status           order_status NOT NULL DEFAULT 'PENDING',
  total_amount     numeric(14,2) NOT NULL CHECK (total_amount >= 0),
  payment_method   varchar(10) NOT NULL DEFAULT 'BALANCE',
  payment_status   varchar(12) NOT NULL DEFAULT 'PAID',
  paid_at          timestamptz,
  source           varchar(8) NOT NULL DEFAULT 'WEB' CHECK (source IN ('WEB','API')),
  api_key_id       uuid REFERENCES api_keys(id) ON DELETE SET NULL,
  idempotency_key  varchar(80),
  target_data      jsonb NOT NULL DEFAULT '{}'::jsonb,
  customer_note    varchar(500),
  delivery_note    text,           -- diisi admin/provider ketika pesanan selesai
  failure_reason   text,
  processed_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz,
  CONSTRAINT uq_orders_idempotency UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS ix_orders_user_created ON orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_orders_status       ON orders (status, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_orders_created      ON orders (created_at DESC);
CREATE INDEX IF NOT EXISTS ix_orders_product      ON orders (product_id);

-- =====================================================================
-- 15. order_items
-- =====================================================================
CREATE TABLE IF NOT EXISTS order_items (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id            uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  package_id          uuid REFERENCES product_packages(id) ON DELETE SET NULL,
  package_name        varchar(120) NOT NULL,
  pricing_mode        varchar(10) NOT NULL,
  unit_price          numeric(14,2) NOT NULL,
  quantity            integer NOT NULL CHECK (quantity > 0),
  subtotal            numeric(14,2) NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_order_items_order   ON order_items (order_id);
CREATE INDEX IF NOT EXISTS ix_order_items_package ON order_items (package_id);

-- stock_movements.order_id -> orders
DO $$ BEGIN
  ALTER TABLE stock_movements ADD CONSTRAINT fk_stock_movements_order
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- =====================================================================
-- 16. transactions  (buku besar saldo pengguna)
-- =====================================================================
CREATE TABLE IF NOT EXISTS transactions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  order_id        uuid REFERENCES orders(id) ON DELETE SET NULL,
  type            varchar(16) NOT NULL CHECK (type IN ('PURCHASE','REFUND','TOPUP','ADJUSTMENT')),
  amount          numeric(14,2) NOT NULL,        -- negatif = saldo keluar
  balance_before  numeric(14,2) NOT NULL,
  balance_after   numeric(14,2) NOT NULL CHECK (balance_after >= 0),
  description     text,
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_transactions_user ON transactions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_transactions_order ON transactions (order_id);

-- =====================================================================
-- 17. transaction_logs  (riwayat perubahan status pesanan)
-- =====================================================================
CREATE TABLE IF NOT EXISTS transaction_logs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id     uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status  order_status,
  to_status    order_status NOT NULL,
  actor_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  actor_type   varchar(12) NOT NULL DEFAULT 'SYSTEM' CHECK (actor_type IN ('USER','ADMIN','SYSTEM','PROVIDER','API')),
  message      text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_transaction_logs_order ON transaction_logs (order_id, created_at);

-- =====================================================================
-- 18-19. payment_methods, payment_transactions (struktur payment gateway)
-- =====================================================================
CREATE TABLE IF NOT EXISTS payment_methods (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         varchar(40) NOT NULL UNIQUE,
  name         varchar(80) NOT NULL,
  gateway      varchar(40) NOT NULL,       -- nama adapter gateway (mis. 'midtrans', 'xendit', 'tripay')
  fee_flat     numeric(14,2) NOT NULL DEFAULT 0,
  fee_percent  numeric(6,3)  NOT NULL DEFAULT 0,
  min_amount   numeric(14,2) NOT NULL DEFAULT 10000,
  max_amount   numeric(14,2) NOT NULL DEFAULT 10000000,
  is_active    boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payment_transactions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  payment_method_id  uuid REFERENCES payment_methods(id) ON DELETE SET NULL,
  reference          varchar(40) NOT NULL UNIQUE,
  gateway_reference  varchar(120),
  amount             numeric(14,2) NOT NULL CHECK (amount > 0),
  fee                numeric(14,2) NOT NULL DEFAULT 0,
  status             varchar(12) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PAID','EXPIRED','FAILED','CANCELLED')),
  checkout_url       text,
  raw_callback       jsonb,
  paid_at            timestamptz,
  expires_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_payment_transactions_user ON payment_transactions (user_id, created_at DESC);

-- =====================================================================
-- 22. provider_orders
-- =====================================================================
CREATE TABLE IF NOT EXISTS provider_orders (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id            uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider_id         uuid NOT NULL REFERENCES providers(id) ON DELETE RESTRICT,
  provider_service_id uuid REFERENCES provider_services(id) ON DELETE SET NULL,
  external_order_id   varchar(80),
  status              varchar(32) NOT NULL DEFAULT 'SUBMITTED',
  start_count         integer,
  remains             integer,
  charge              numeric(14,4),
  request_payload     jsonb,
  response_payload    jsonb,
  last_checked_at     timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_provider_orders_order UNIQUE (order_id)
);
CREATE INDEX IF NOT EXISTS ix_provider_orders_external ON provider_orders (provider_id, external_order_id);

-- =====================================================================
-- 24. api_usage_logs
-- =====================================================================
CREATE TABLE IF NOT EXISTS api_usage_logs (
  id           bigserial PRIMARY KEY,
  api_key_id   uuid REFERENCES api_keys(id) ON DELETE CASCADE,
  request_id   varchar(40),
  method       varchar(8) NOT NULL,
  path         text NOT NULL,
  status_code  integer NOT NULL,
  duration_ms  integer,
  ip_address   inet,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_api_usage_key_created ON api_usage_logs (api_key_id, created_at DESC);

-- =====================================================================
-- 25. visitor_logs
-- =====================================================================
CREATE TABLE IF NOT EXISTS visitor_logs (
  id          bigserial PRIMARY KEY,
  visitor_id  varchar(64) NOT NULL,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  path        varchar(255) NOT NULL,
  referrer    text,
  user_agent  text,
  ip_hash     char(64),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_visitor_logs_created ON visitor_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS ix_visitor_logs_visitor ON visitor_logs (visitor_id);

-- =====================================================================
-- 26. daily_statistics  (rekap harian, dihitung ulang dari data asli)
-- =====================================================================
CREATE TABLE IF NOT EXISTS daily_statistics (
  stat_date           date PRIMARY KEY,
  unique_visitors     integer NOT NULL DEFAULT 0,
  page_views          integer NOT NULL DEFAULT 0,
  new_users           integer NOT NULL DEFAULT 0,
  orders_total        integer NOT NULL DEFAULT 0,
  orders_success      integer NOT NULL DEFAULT 0,
  orders_pending      integer NOT NULL DEFAULT 0,
  orders_failed       integer NOT NULL DEFAULT 0,
  revenue             numeric(14,2) NOT NULL DEFAULT 0,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- 27. system_settings
-- =====================================================================
CREATE TABLE IF NOT EXISTS system_settings (
  key         varchar(80) PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- 28. maintenance_logs
-- =====================================================================
CREATE TABLE IF NOT EXISTS maintenance_logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enabled     boolean NOT NULL,
  message     text,
  admin_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_maintenance_logs_created ON maintenance_logs (created_at DESC);

-- =====================================================================
-- 29. admin_logs  (audit log)
-- =====================================================================
CREATE TABLE IF NOT EXISTS admin_logs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  action       varchar(80) NOT NULL,
  entity_type  varchar(40),
  entity_id    varchar(64),
  details      jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_address   inet,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_admin_logs_created ON admin_logs (created_at DESC);

-- =====================================================================
-- 30. notifications
-- =====================================================================
CREATE TABLE IF NOT EXISTS notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       varchar(140) NOT NULL,
  body        text,
  link        text,
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_notifications_user ON notifications (user_id, created_at DESC);

-- =====================================================================
-- Tabel pendukung: rate_limits (rate limiting lintas instance serverless)
-- dan media_files (fallback object storage di Postgres bila S3 belum diset)
-- =====================================================================
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket        varchar(160) NOT NULL,
  window_start  timestamptz NOT NULL,
  hits          integer NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);
CREATE INDEX IF NOT EXISTS ix_rate_limits_window ON rate_limits (window_start);

CREATE TABLE IF NOT EXISTS media_files (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      uuid REFERENCES users(id) ON DELETE CASCADE,
  content_type  varchar(40) NOT NULL,
  size_bytes    integer NOT NULL,
  data          bytea NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- oauth_accounts (login GitHub & Google)
-- =====================================================================
CREATE TABLE IF NOT EXISTS oauth_accounts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider          varchar(20) NOT NULL,
  provider_user_id  varchar(64) NOT NULL,
  provider_username varchar(120),
  email             varchar(254),
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_login_at     timestamptz,
  CONSTRAINT uq_oauth_provider_user UNIQUE (provider, provider_user_id)
);
CREATE INDEX IF NOT EXISTS ix_oauth_accounts_user ON oauth_accounts (user_id);

-- =====================================================================
-- Migrasi idempotent untuk database yang dibuat dari versi schema sebelumnya
-- =====================================================================
ALTER TABLE provider_services ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method varchar(10) NOT NULL DEFAULT 'BALANCE';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status varchar(12) NOT NULL DEFAULT 'PAID';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_at timestamptz;
CREATE INDEX IF NOT EXISTS ix_orders_payment ON orders (payment_status, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_provider_services_catalog ON provider_services (provider_id, is_active, category);
CREATE INDEX IF NOT EXISTS ix_provider_services_rate ON provider_services (provider_id, rate_per_1000);

-- =====================================================================
-- Trigger updated_at
-- =====================================================================
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','products','product_packages','orders','providers','payment_transactions','provider_orders']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_updated ON %I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_updated BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t, t);
  END LOOP;
END $$;

-- =====================================================================
-- DATA REFERENSI AWAL
-- (Tidak ada harga, paket, maupun stok — semuanya dikonfigurasi admin.)
-- =====================================================================
INSERT INTO roles (name, description) VALUES
  ('admin', 'Administrator dengan akses penuh panel admin'),
  ('customer', 'Pelanggan terdaftar')
ON CONFLICT (name) DO NOTHING;

INSERT INTO permissions (code, description) VALUES
  ('admin.access',      'Mengakses panel admin'),
  ('products.manage',   'Mengelola produk, paket, dan status'),
  ('stock.manage',      'Restock dan penyesuaian stok'),
  ('orders.manage',     'Memproses dan mengubah status pesanan'),
  ('users.manage',      'Mengelola pengguna dan saldo'),
  ('providers.manage',  'Mengelola provider SMM'),
  ('apikeys.manage',    'Mengelola seluruh API key'),
  ('settings.manage',   'Mengubah pengaturan sistem dan maintenance'),
  ('stats.view',        'Melihat statistik'),
  ('orders.create',     'Membuat pesanan'),
  ('apikeys.own',       'Membuat API key milik sendiri')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p WHERE r.name = 'admin'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('orders.create','apikeys.own')
WHERE r.name = 'customer'
ON CONFLICT DO NOTHING;

INSERT INTO product_categories (slug, name, description, sort_order) VALUES
  ('app-premium', 'App Premium', 'Akun dan langganan aplikasi premium', 1),
  ('game-topup',  'Game Top Up', 'Top up mata uang dan item game', 2),
  ('smm-panel',   'SMM Panel',   'Layanan media sosial melalui provider SMM', 3),
  ('nokos',       'Nokos',       'Nomor virtual untuk menerima OTP', 4)
ON CONFLICT (slug) DO NOTHING;

-- App Premium (Alight Motion AVAILABLE, sisanya COMING_SOON)
INSERT INTO products (category_id, slug, name, short_desc, description, logo_url, status, track_stock, fulfillment, input_fields, sort_order)
SELECT c.id, v.slug, v.name, v.short_desc, v.description, v.logo_url, v.status::product_status, true, 'MANUAL',
       '[{"key":"email","label":"Email akun tujuan","type":"email","required":true}]'::jsonb, v.sort_order
FROM product_categories c,
 (VALUES
  ('alight-motion','Alight Motion Pro','Editor animasi & motion graphics versi Pro','Akses fitur Pro Alight Motion: tanpa watermark, efek premium, keyframe lanjutan, dan ekspor kualitas tinggi.',NULL,'AVAILABLE',1),
  ('capcut-pro','CapCut Pro','Editor video dengan fitur Pro','Fitur Pro CapCut untuk editing video tanpa batas.',NULL,'COMING_SOON',2),
  ('canva-pro','Canva Pro','Desain grafis dengan aset premium','Akses template, elemen, dan fitur premium Canva.','/assets/logos/canva.svg','COMING_SOON',3),
  ('youtube-premium','YouTube Premium','YouTube tanpa iklan & putar latar belakang','Tonton tanpa iklan, putar di latar belakang, dan unduh video.','/assets/logos/youtube.svg','COMING_SOON',4),
  ('spotify-premium','Spotify Premium','Musik tanpa iklan','Dengarkan musik tanpa iklan dengan kualitas tinggi dan mode offline.','/assets/logos/spotify.svg','COMING_SOON',5),
  ('netflix','Netflix','Streaming film & serial','Akses katalog film dan serial Netflix.','/assets/logos/netflix.webp','COMING_SOON',6),
  ('vsco','VSCO','Filter & editor foto premium','Akses preset dan alat edit foto VSCO membership.','/assets/logos/vsco.svg','COMING_SOON',7),
  ('remini','Remini','Peningkat kualitas foto AI','Fitur Pro Remini untuk meningkatkan kualitas foto.','/assets/logos/remini.webp','COMING_SOON',8),
  ('picsart','PicsArt','Editor foto & video kreatif','Fitur Gold PicsArt untuk editing kreatif.','/assets/logos/picsart.webp','COMING_SOON',9),
  ('popvpn','PopVPN','VPN cepat & aman versi Premium','Akses PopVPN Premium: server lebih banyak, koneksi cepat dan stabil, tanpa iklan. Paket No Garansi (Nogar): tanpa garansi & tanpa penggantian bila ada kendala. Paket Garansi: bila premium hilang selama durasi paket, klaim ke admin untuk diaktifkan ulang atau diganti akun baru.','/assets/logos/popvpn.png','COMING_SOON',10)
 ) AS v(slug,name,short_desc,description,logo_url,status,sort_order)
WHERE c.slug = 'app-premium'
ON CONFLICT (slug) DO NOTHING;

-- Logo resmi Remini & PicsArt (perbarui database lama yang masih kosong / memakai logo glyph)
UPDATE products SET logo_url = '/assets/logos/remini.webp' WHERE slug = 'remini' AND (logo_url IS NULL OR logo_url = '');
UPDATE products SET logo_url = '/assets/logos/netflix.webp' WHERE slug = 'netflix' AND (logo_url IS NULL OR logo_url = '' OR logo_url = '/assets/logos/netflix.svg');
UPDATE products SET logo_url = '/assets/logos/popvpn.png' WHERE slug = 'popvpn' AND (logo_url IS NULL OR logo_url = '');
UPDATE products SET logo_url = '/assets/logos/picsart.webp' WHERE slug = 'picsart' AND (logo_url IS NULL OR logo_url = '' OR logo_url = '/assets/logos/picsart.svg');

-- Game Top Up (semua COMING_SOON)
INSERT INTO products (category_id, slug, name, short_desc, description, logo_url, status, track_stock, fulfillment, input_fields, sort_order)
SELECT c.id, v.slug, v.name, v.short_desc, v.short_desc, v.logo_url, 'COMING_SOON', false, 'MANUAL', v.fields::jsonb, v.sort_order
FROM product_categories c,
 (VALUES
  ('mobile-legends','Mobile Legends','Top up Diamond Mobile Legends',NULL,'[{"key":"user_id","label":"User ID","required":true},{"key":"zone_id","label":"Zone ID","required":true}]',1),
  ('free-fire','Free Fire','Top up Diamond Free Fire',NULL,'[{"key":"player_id","label":"Player ID","required":true}]',2),
  ('pubg-mobile','PUBG Mobile','Top up UC PUBG Mobile','/assets/logos/pubg.svg','[{"key":"player_id","label":"Player ID","required":true}]',3),
  ('genshin-impact','Genshin Impact','Top up Genesis Crystal',NULL,'[{"key":"uid","label":"UID","required":true},{"key":"server","label":"Server","required":true}]',4),
  ('roblox','Roblox','Top up Robux','/assets/logos/roblox.svg','[{"key":"username","label":"Username Roblox","required":true}]',5),
  ('honor-of-kings','Honor of Kings','Top up Token Honor of Kings',NULL,'[{"key":"player_id","label":"Player ID","required":true}]',6),
  ('call-of-duty-mobile','Call of Duty Mobile','Top up CP Call of Duty Mobile',NULL,'[{"key":"open_id","label":"Open ID","required":true}]',7)
 ) AS v(slug,name,short_desc,logo_url,fields,sort_order)
WHERE c.slug = 'game-topup'
ON CONFLICT (slug) DO NOTHING;

-- SMM Panel: satu produk induk; seluruh layanan diambil real-time dari IndoSMM (tabel provider_services).
-- Layanan hanya tampil bila environment variable INDOSMM_API_KEY diisi di server.
INSERT INTO products (category_id, slug, name, short_desc, description, logo_url, status, track_stock, fulfillment, input_fields, sort_order)
SELECT c.id, 'smm-indosmm', 'SMM Panel', 'Layanan media sosial real-time dari IndoSMM',
       'Followers, likes, views, komentar, dan layanan media sosial lainnya. Daftar layanan, harga, dan batas min/maks disinkron otomatis dari IndoSMM.',
       NULL, 'AVAILABLE', false, 'PROVIDER', '[{"key":"link","label":"Link / Username target","required":true}]'::jsonb, 0
FROM product_categories c WHERE c.slug = 'smm-panel'
ON CONFLICT (slug) DO NOTHING;

-- Versi lama membuat produk SMM per platform (Coming Soon) — dinonaktifkan karena digantikan katalog IndoSMM
UPDATE products SET status = 'DISABLED'
WHERE slug IN ('smm-instagram','smm-tiktok','smm-youtube','smm-facebook','smm-telegram') AND status = 'COMING_SOON';

-- Nokos: satu produk induk; negara, layanan, harga & nomor diambil real-time dari REXYZ (REXYZ_API_KEY).
INSERT INTO products (category_id, slug, name, short_desc, description, logo_url, status, track_stock, fulfillment, input_fields, sort_order)
SELECT c.id, 'nokos-rexyz', 'Nokos (Nomor Virtual OTP)', 'Nomor virtual untuk OTP WhatsApp, Telegram, Google, TikTok, dan lainnya',
       'Beli nomor virtual dari berbagai negara dan terima kode OTP secara otomatis.',
       NULL, 'AVAILABLE', false, 'PROVIDER', '[]'::jsonb, 0
FROM product_categories c WHERE c.slug = 'nokos'
ON CONFLICT (slug) DO NOTHING;

INSERT INTO providers (name, adapter, api_url, api_key_env, is_active)
VALUES ('REXYZ', 'rexyz_v1', 'https://rexyzotpid.com/api/v1', 'REXYZ_API_KEY', true)
ON CONFLICT (name) DO NOTHING;

INSERT INTO providers (name, adapter, api_url, api_key_env, is_active)
VALUES ('IndoSMM', 'smm_v2', 'https://indosmm.id/api/v2', 'INDOSMM_API_KEY', true)
ON CONFLICT (name) DO NOTHING;

-- =====================================================================
-- stock_accounts  (isi stok akun premium: email akun + link generator email).
-- Saat pelanggan membeli, akun AVAILABLE tertua otomatis dikirim & pesanan langsung SUCCESS.
-- =====================================================================
CREATE TABLE IF NOT EXISTS stock_accounts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id     uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  package_id     uuid NOT NULL REFERENCES product_packages(id) ON DELETE CASCADE,
  account        text NOT NULL,
  generator_url  text,
  extra          text,
  status         varchar(12) NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','SOLD','REMOVED')),
  order_id       uuid REFERENCES orders(id) ON DELETE SET NULL,
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  sold_at        timestamptz
);
CREATE INDEX IF NOT EXISTS ix_stock_accounts_pkg ON stock_accounts (package_id, status, created_at);
CREATE INDEX IF NOT EXISTS ix_stock_accounts_order ON stock_accounts (order_id);

-- Pengaturan sistem
INSERT INTO system_settings (key, value) VALUES
  ('maintenance', '{"enabled": false, "message": "Kami sedang melakukan pemeliharaan sistem. Silakan kembali beberapa saat lagi."}'::jsonb),
  ('topup', '{"enabled": false}'::jsonb),
  ('store', '{"name": "AYAKA STORE", "support_contact": ""}'::jsonb),
  ('smm', '{"markup_percent": 0, "sync_minutes": 5, "enabled": true}'::jsonb),
  ('whatsapp_channel', '{"enabled": true, "url": "https://whatsapp.com/channel/0029VbEbK4dHgZWWJmXFP52o", "title": "Gabung Saluran WhatsApp AYAKA STORE", "message": "Dapatkan info produk baru, promo, dan pengumuman layanan lebih cepat langsung dari WhatsApp."}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------ kode diskon / redeem code
-- (juga dibuat otomatis oleh backend/discounts.py saat startup)
CREATE TABLE IF NOT EXISTS discount_codes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            varchar(40) NOT NULL UNIQUE,
  kind            varchar(8)  NOT NULL CHECK (kind IN ('PERCENT','FIXED')),
  value           numeric(14,2) NOT NULL CHECK (value > 0),
  max_discount    numeric(14,2),
  min_purchase    numeric(14,2) NOT NULL DEFAULT 0,
  max_uses        integer,
  per_user_limit  integer NOT NULL DEFAULT 1,
  used_count      integer NOT NULL DEFAULT 0,
  category_slug   varchar(60),
  expires_at      timestamptz,
  is_active       boolean NOT NULL DEFAULT true,
  note            varchar(200),
  batch           varchar(20),
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS discount_claims (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_id     uuid NOT NULL REFERENCES discount_codes(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claimed_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code_id, user_id)
);
CREATE TABLE IF NOT EXISTS discount_redemptions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_id     uuid NOT NULL REFERENCES discount_codes(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id    uuid NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  amount      numeric(14,2) NOT NULL,
  subtotal    numeric(14,2) NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_discount_redemptions_code_user ON discount_redemptions (code_id, user_id);
CREATE INDEX IF NOT EXISTS ix_discount_claims_user ON discount_claims (user_id, claimed_at DESC);
