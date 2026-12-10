# AYAKA STORE

Platform e-commerce produk digital full-stack: aplikasi premium, game top up, dan SMM panel.

- **Frontend:** HTML5, CSS3, JavaScript ES6+ (vanilla, Fetch API), ikon SVG, Chart.js 4 (self-hosted).
- **Backend:** Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2.x, JWT (access + refresh), Argon2id.
- **Database:** PostgreSQL Neon — seluruh struktur ada di satu file `database/schema.sql`.
- **Deploy:** Vercel (static frontend + Python Function untuk `/api/*`).

---

## Struktur folder

```
ayaka-store/
├── frontend/            # Halaman HTML, css/style.css, js/*.js, assets/
├── backend/             # FastAPI: main.py, routes/, models.py, services.py, seed.py
├── database/schema.sql  # SATU file schema (tabel, index, trigger, data awal katalog)
├── sdk/ayaka.php        # PHP SDK resmi untuk Public API v1
├── vercel.json          # Build & routing Vercel
├── .python-version      # 3.12
├── .env.example         # Daftar environment variable
└── README.md
```

### Halaman

| Halaman | Fungsi |
|---|---|
| `index.html` | Landing: navbar, hero, showcase animasi, kategori, App Premium, Game Top Up, SMM Panel, keunggulan, FAQ, footer |
| `login.html` | Login / daftar (tab), rate limited |
| `products.html`, `product.html` | Katalog per kategori & detail produk + form pemesanan |
| `dashboard.html` | Ringkasan saldo & transaksi pengguna |
| `transactions.html` | Riwayat transaksi, filter, detail, pembatalan PENDING |
| `statistics.html` | Grafik pengeluaran & status transaksi (Chart.js, data asli) |
| `topup.html` | Top Up Saldo — **COMING SOON** (tidak ada pembayaran palsu) |
| `profile.html`, `settings.html` | Profil + avatar, keamanan, sesi aktif, API key, tema |
| `docs.html` | Dokumentasi Public API + PHP SDK |
| `admin.html` | Panel admin (12 menu) |
| `maintenance.html` | Halaman mode maintenance |

---

## 1. Siapkan database Neon

1. Buat project di [Neon](https://neon.tech), salin connection string **pooled** (host berisi `-pooler`) dengan `sslmode=require`.
2. Jalankan schema (satu file):

```bash
psql "$DATABASE_URL" -f database/schema.sql
```

Schema membuat 32 tabel (users, roles, sessions, products, product_packages, stock_items, stock_movements, orders, order_events, balance_ledger, api_keys, smm_providers, maintenance, audit_logs, visitor stats, media_files, dll.) beserta katalog awal:
- **Alight Motion Pro** — `AVAILABLE`, tetapi **belum memiliki paket/harga/stok**. Admin wajib menambahkan paket & stok sebelum produk bisa dibeli.
- CapCut Pro, Canva Pro, YouTube Premium, Spotify Premium, Netflix, VSCO, Remini, PicsArt — `COMING_SOON` (backend menolak pembelian).
- Mobile Legends, Free Fire, PUBG Mobile, Genshin Impact, Roblox, Honor of Kings, Call of Duty Mobile — `COMING_SOON`.

## 2. Environment variables

Salin `.env.example` dan isi nilainya (di Vercel: Project → Settings → Environment Variables).

| Variable | Wajib | Keterangan |
|---|---|---|
| `DATABASE_URL` | ya | Connection string Neon (pooled) |
| `JWT_SECRET` | ya | ≥ 32 karakter acak: `python -c "import secrets;print(secrets.token_urlsafe(48))"` |
| `IP_HASH_SALT` | ya | Salt hash IP untuk statistik pengunjung (IP mentah tidak disimpan) |
| `ADMIN_BOOTSTRAP_USERNAME` / `_EMAIL` / `_PASSWORD` | sekali | Membuat admin awal bila belum ada admin |
| `COOKIE_SECURE`, `COOKIE_SAMESITE`, `COOKIE_DOMAIN` | – | Default aman: `true` / `lax` |
| `CORS_ORIGINS` | – | Hanya bila frontend & API beda domain |
| `S3_*` | disarankan | Object storage untuk avatar & logo |
| `SMM_PROVIDER_KEY` (nama bebas) | – | API key provider SMM, hanya di server |

## 3. Admin awal (bootstrap)

Password admin **tidak ditanam di source code**. Set di environment:

```
ADMIN_BOOTSTRAP_USERNAME=OLPI STORE
ADMIN_BOOTSTRAP_PASSWORD=AYAKA12
ADMIN_BOOTSTRAP_EMAIL=admin@domain-anda.com
```

Lalu jalankan seed (sekali, dari komputer lokal yang terhubung ke Neon):

```bash
pip install -r backend/requirements.txt
set -a; . ./.env.local; set +a
python backend/seed.py
```

Admin dibuat dengan flag `must_change_password`. Saat login pertama di `/admin.html`, backend **memblokir semua endpoint admin** sampai password diganti. Setelah itu **hapus `ADMIN_BOOTSTRAP_PASSWORD`** dari environment.

> Backend juga mencoba bootstrap saat startup, tetapi pada Vercel (serverless) lifespan tidak selalu dijalankan — gunakan `seed.py`.

## 4. Menjalankan lokal

```bash
python3.12 -m venv .venv && . .venv/bin/activate
pip install -r backend/requirements.txt
cp .env.example .env.local   # isi DATABASE_URL, JWT_SECRET, dst.
# untuk lokal tanpa HTTPS: COOKIE_SECURE=false, APP_ENV=development, SERVE_FRONTEND=true
set -a; . ./.env.local; set +a
cd backend && uvicorn main:app --reload --port 8000
```

Buka `http://localhost:8000` — FastAPI ikut menyajikan folder `frontend/` dan `sdk/` saat `SERVE_FRONTEND=true`.

## 5. Deploy ke Vercel

Vercel tidak menjalankan FastAPI sebagai server permanen. Proyek ini memakai **Vercel Python Functions**:

- `vercel.json` mem-build `backend/main.py` dengan `@vercel/python` (aplikasi ASGI dibungkus sebagai function) dan menyajikan `frontend/**` serta `sdk/**` sebagai file statis.
- Semua request `/api/*` diarahkan ke function; `/` ke `frontend/index.html`.
- Setiap request berjalan stateless: sesi, rate limit, maintenance, dan statistik disimpan di PostgreSQL (bukan memori proses).
- Gunakan URL Neon **pooled** agar koneksi function tidak menghabiskan limit.

Langkah:

```bash
npm i -g vercel
vercel link
vercel env add DATABASE_URL   # ulangi untuk variable lain
vercel --prod
```

Karena frontend dan API berada di domain yang sama, cookie `HttpOnly; Secure; SameSite=Lax` bekerja tanpa konfigurasi CORS.

**Backend terpisah (opsional):** bila API di-host di Railway/Fly/Render, set `COOKIE_SAMESITE=none`, `COOKIE_SECURE=true`, `CORS_ORIGINS=https://frontend-anda`, lalu ubah `API_BASE` di `frontend/js/config.js`. Pada host long-running, endpoint SSE `/api/status/stream` aktif; di Vercel frontend memakai polling.

---

## Keamanan

- Password: Argon2id. Access token JWT 15 menit + refresh token berotasi setiap dipakai (hanya hash yang disimpan di tabel `sessions`; sesi bisa dicabut dari halaman Settings).
- Cookie `HttpOnly`, `Secure`, `SameSite`; proteksi CSRF double-submit untuk request yang mengubah data.
- Rate limiting berbasis database (login, register, API publik per key).
- Validasi Pydantic (mode strict, field ekstra ditolak), sanitasi teks, header keamanan (CSP, HSTS, X-Frame-Options, dll.).
- Role & permission (admin, user) dicek di backend untuk setiap endpoint.
- Audit log untuk setiap aksi admin.

## Transaksi & saldo

1. Pengguna memilih paket → backend memvalidasi status produk, maintenance, stok, dan saldo **dalam satu transaksi database dengan row lock**.
2. Pesanan dibuat berstatus `PENDING`; saldo ditahan melalui `balance_ledger`. Tidak ada klaim `SUCCESS` otomatis.
3. Admin (atau provider SMM via adapter) mengubah status ke `PROCESSING` → `SUCCESS` / `FAILED` / `CANCELLED`.
4. `FAILED` / `CANCELLED` → saldo dikembalikan otomatis & stok dipulihkan (tercatat di `stock_movements`).

Status yang tersedia: `PENDING`, `PROCESSING`, `SUCCESS`, `FAILED`, `CANCELLED`.

## Top Up Saldo

Status **COMING SOON**. Endpoint `/api/topup/*` menolak request selama belum ada payment gateway. Untuk integrasi: buat kelas turunan `PaymentGatewayAdapter` di `backend/services.py`, daftarkan di `PAYMENT_GATEWAYS`, aktifkan `payment_methods` dan setting `topup`. Sementara itu admin dapat menyesuaikan saldo pengguna secara manual (Admin → Users), tercatat di ledger & audit log.

## SMM Panel

- Admin → SMM Provider: isi nama, URL API, jenis adapter (`smm_v2` — format umum `key/action=services|add|status|balance`), dan **nama environment variable** yang berisi API key (mis. `SMM_PROVIDER_KEY`).
- API key provider hanya dibaca server dari environment, tidak pernah disimpan di database maupun dikirim ke browser.
- Tombol "Tes koneksi" & "Sinkron layanan" memanggil provider sungguhan; integrasi dianggap aktif hanya bila credential tersedia dan tes berhasil.
- Provider lain: tambahkan kelas `ProviderAdapter` di `services.py` dan daftarkan di `ADAPTERS`.

## Maintenance

Admin → Maintenance: global, per kategori, atau per produk, dengan pesan & jadwal. Ditegakkan di backend — endpoint pembelian & Public API mengembalikan `503 MAINTENANCE`; frontend mengarahkan ke `maintenance.html`.

## Upload gambar (avatar & logo)

PNG/JPG/WEBP, maksimal 2 MB, divalidasi dari magic bytes. Disimpan ke object storage S3-compatible (Cloudflare R2 / AWS S3 / Backblaze B2) bila `S3_*` diisi; jika tidak, disimpan permanen di tabel `media_files` PostgreSQL. **Tidak pernah** disimpan di filesystem sementara Vercel.

## Logo produk

Logo SVG resmi dari [Simple Icons](https://simpleicons.org) (CC0) untuk Canva, Netflix, PicsArt, PUBG, Roblox, Spotify, VSCO, YouTube. Merek yang ikonnya tidak tersedia secara bebas (Alight Motion, CapCut, Remini, Mobile Legends, Free Fire, Genshin Impact, Honor of Kings, Call of Duty Mobile) ditampilkan sebagai **monogram netral**, bukan logo tiruan. Admin dapat mengunggah logo resmi (sesuai izin penggunaan) di Admin → Manage Products. Semua merek dagang milik pemiliknya masing-masing.

## Public API v1 & PHP SDK

Base URL: `https://domain-anda/api/v1`. Autentikasi `Authorization: Bearer ayaka_live_xxx` atau `X-API-Key: ayaka_live_xxx`.

| Method | Endpoint | Scope |
|---|---|---|
| GET | `/services` | `services:read` |
| GET | `/services/{id}` | `services:read` |
| GET | `/balance` | `balance:read` |
| POST | `/order` | `orders:write` |
| GET | `/order/{id}` | `orders:read` |
| GET | `/orders` | `orders:read` |

API key dibuat di Profil/Settings → API Key, ditampilkan **sekali**, disimpan sebagai hash SHA-256. Bisa dicabut/regenerasi; rate limit per key.

Format respons:

```json
{"success": true, "data": {}, "meta": {"request_id": "..."}}
{"success": false, "error": {"code": "VALIDATION_ERROR", "message": "Invalid request"}, "meta": {"request_id": "..."}}
```

PHP SDK (`sdk/ayaka.php`, PHP 8.0+, ekstensi cURL):

```php
require 'ayaka.php';
use Ayaka\AyakaClient;
use Ayaka\AyakaException;

$ayaka = new AyakaClient(getenv('AYAKA_API_KEY'), 'https://domain-anda');
try {
    $saldo = $ayaka->balance();
    $layanan = $ayaka->services();
    $order = $ayaka->order('SERVICE_ID', 1, ['email' => 'pembeli@mail.com'], null, 'inv-1001');
    $status = $ayaka->orderStatus($order['id']);
} catch (AyakaException $e) {
    echo $e->errorCode . ' ' . $e->getMessage() . ' (request ' . $e->requestId . ')';
}
```

Dokumentasi lengkap dan daftar kode error: `/docs.html`.

## Catatan & batasan

- Verifikasi email belum dikirim lewat SMTP (belum ada credential email); tidak ada klaim email terkirim.
- Top Up Saldo, Game Top Up, dan produk COMING SOON memang belum bisa dibeli sampai dikonfigurasi.
- Harga & stok hanya berasal dari input admin — tidak ada angka dummy.
- Statistik (pengunjung, transaksi, pendapatan) dihitung langsung dari database.
