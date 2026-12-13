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
├── api/index.py         # Entry point Vercel Python Function (meneruskan ke backend/main.py)
├── frontend/            # Halaman HTML, css/style.css, js/*.js, assets/ (output statis Vercel)
├── backend/             # FastAPI: main.py, routes/, models.py, services.py, smm.py, human.py, seed.py
├── database/schema.sql  # SATU file schema (tabel, index, trigger, data awal katalog)
├── sdk/ayaka.php        # PHP SDK resmi untuk Public API v1
├── requirements.txt     # Dependency Python (dipakai Vercel & lokal)
├── vercel.json          # Build, rewrite /api, header keamanan
├── .python-version      # 3.12
├── .env.example         # Daftar environment variable
└── README.md
```

### Halaman

| Halaman | Fungsi |
|---|---|
| `index.html` | Landing: navbar, hero, showcase animasi, kategori, App Premium, Game Top Up, SMM Panel, keunggulan, FAQ, footer |
| `login.html` | Login / daftar (tab), verifikasi Cloudflare Turnstile, login dengan GitHub, rate limited |
| `smm.html` | SMM Panel: semua layanan IndoSMM (cari, kategori, urutkan, halaman), pemesanan, saldo & total belanja real-time |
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

> **Update dari versi sebelumnya:** jalankan ulang `database/schema.sql` di Neon SQL Editor. File ini idempoten (pakai `IF NOT EXISTS` + blok migrasi), jadi aman dijalankan di database yang sudah berisi data — menambah tabel `oauth_accounts`, kolom `provider_services.is_active`, produk `smm-indosmm`, dan setting baru.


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
| `ADMIN_BOOTSTRAP_USERNAME` / `_PASSWORD` (`_EMAIL` opsional) | ya | Username + password login admin di `/admin.html` |
| `COOKIE_SECURE`, `COOKIE_SAMESITE`, `COOKIE_DOMAIN` | – | Default aman: `true` / `lax` |
| `CORS_ORIGINS` | – | Hanya bila frontend & API beda domain |
| `S3_*` | disarankan | Object storage untuk avatar & logo |
| `INDOSMM_API_KEY` | untuk SMM | API key IndoSMM. Kosong = SMM Panel tidak menampilkan layanan apa pun |
| `INDOSMM_API_URL` | – | Default `https://indosmm.id/api/v2` |
| `INDOSMM_USERNAME` | untuk total belanja | Username login indosmm.id. Dipakai server untuk membaca "Total belanja" langsung dari dashboard IndoSMM |
| `REXYZ_API_KEY` | untuk Nokos | API key REXYZ (`rxz_...`). Kosong = halaman Nokos belum aktif |
| `REXYZ_API_URL` | – | Default `https://rexyzotpid.com/api/v1` |
| `NOKOS_MARKUP_PERCENT` | – | Markup harga nokos (%) bila belum diatur di admin |
| `INDOSMM_PASSWORD` | untuk total belanja | Password login indosmm.id (hanya disimpan sebagai environment variable server) |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | disarankan | Cloudflare Turnstile. Kosong = verifikasi nonaktif |
| `BUATQRIS_ACCOUNT_ID` / `BUATQRIS_SECRET_TOKEN` | untuk Top Up | Kredensial Open API BuatQris (dasbor → Open API → Kredensial API). Kosong = Top Up Saldo tampil "belum aktif" |
| `BUATQRIS_SIGNING_SECRET` | untuk Top Up | Signing Secret webhook BuatQris. Wajib agar saldo bertambah otomatis. Webhook URL: `https://<domain>/api/topup/callback/buatqris` |
| `BUATQRIS_TEST` | opsional | `1` = mode sandbox (tanpa uang asli) |
| `BUATQRIS_QRIS_METHOD` / `BUATQRIS_FEE_BY` | opsional | `qris_one`…`qris_four`; `user` (biaya admin dari saldo merchant, default) atau `buyer` |
| `TOPUP_MIN` / `TOPUP_MAX` | opsional | Batas nominal top up (default 10000 / 5000000) |
| `HUMAN_VERIFICATION_TTL_HOURS` | – | Masa berlaku verifikasi awal (default 12 jam) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | – | Login dengan GitHub. Kosong = tombol GitHub disembunyikan |
| `PUBLIC_API_BASE_URL` | disarankan | URL publik (mis. `https://ayaka-store.vercel.app`), dipakai untuk callback GitHub |
| `SMM_PROVIDER_KEY` (nama bebas) | – | API key provider SMM tambahan, hanya di server |

## 3. Admin awal (bootstrap)

Password admin **tidak ditanam di source code**. Set di environment:

```
ADMIN_BOOTSTRAP_USERNAME=OLPI STORE
ADMIN_BOOTSTRAP_PASSWORD=AYAKA12
ADMIN_BOOTSTRAP_EMAIL=admin@domain-anda.com
```

Lalu jalankan seed (sekali, dari komputer lokal yang terhubung ke Neon):

```bash
pip install -r requirements.txt uvicorn[standard]
set -a; . ./.env.local; set +a
python backend/seed.py
```

Email admin **tidak wajib**. Saat login di `/admin.html` memakai `ADMIN_BOOTSTRAP_USERNAME` + `ADMIN_BOOTSTRAP_PASSWORD`, akun tersebut otomatis dibuat/dijadikan admin dan password-nya disamakan dengan env. Untuk mengganti password admin, ubah `ADMIN_BOOTSTRAP_PASSWORD` di Vercel lalu redeploy.

Gunakan password yang kuat dan jangan bagikan nilai env tersebut.

> Backend juga mencoba bootstrap saat startup, tetapi pada Vercel (serverless) lifespan tidak selalu dijalankan — gunakan `seed.py`.

## 4. Menjalankan lokal

```bash
python3.12 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt uvicorn[standard]
cp .env.example .env.local   # isi DATABASE_URL, JWT_SECRET, dst.
# untuk lokal tanpa HTTPS: COOKIE_SECURE=false, APP_ENV=development, SERVE_FRONTEND=true
set -a; . ./.env.local; set +a
cd backend && uvicorn main:app --reload --port 8000
```

Buka `http://localhost:8000` — FastAPI ikut menyajikan folder `frontend/` dan `sdk/` saat `SERVE_FRONTEND=true`.

## 5. Deploy ke Vercel

Vercel tidak menjalankan FastAPI sebagai server permanen. Proyek ini memakai **Vercel Python Functions** dengan struktur zero-config:

- `vercel.json` → `"framework": null`, `outputDirectory: "frontend"`: seluruh isi `frontend/` disajikan sebagai file statis di root domain (`/`, `/login.html`, `/smm.html`, ...). `buildCommand` menyalin `sdk/ayaka.php` ke `/sdk/ayaka.php`.
- `api/index.py` adalah function Python; `rewrites` mengarahkan semua `/api/*` ke function ini, yang meneruskan request ke aplikasi FastAPI di `backend/` (`includeFiles: backend/**`).
- `frontend/404.html` dipakai sebagai halaman 404 kustom.
- Setiap request berjalan stateless: sesi, rate limit, maintenance, cache layanan SMM, dan statistik disimpan di PostgreSQL (bukan memori proses).
- Gunakan URL Neon **pooled** agar koneksi function tidak menghabiskan limit.

**Saat import proyek di Vercel** dan muncul pilihan beberapa aplikasi/folder, pilih yang **Root Directory `./`** (root repo). Jangan pilih `backend` — bila Root Directory = `backend`, folder `frontend/` tidak ikut ter-deploy sehingga semua halaman menjadi `404 NOT_FOUND`.

**Memperbaiki `404 NOT_FOUND`:** di Vercel → Project → Settings → General pastikan **Root Directory kosong** (root repo, bukan `frontend` atau `backend`) dan **Framework Preset = Other**. Output Directory/Build Command biarkan default (sudah diatur `vercel.json`). Lalu Redeploy.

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

## Transaksi & pembayaran QRIS

1. Checkout halaman produk memakai **QRIS**: pengguna mengisi target (mis. email tujuan) + catatan, lalu menekan **Beli Sekarang**.
2. Pesanan dibuat `PENDING` dengan `payment_status = UNPAID`; stok paket ditahan, tetapi saldo tidak dipotong. QR dinamis bernominal total langsung muncul di modal pembayaran.
3. Admin membuka pesanan di Admin → Transactions → **QRIS sudah dibayar** setelah nominal masuk ke aplikasi merchant. Bila akun stok tersedia, akun langsung diambil, `delivery_note` diisi, status menjadi `SUCCESS`, dan detail akun muncul di Riwayat Transaksi. Bila stok akun belum ada, status menjadi `PROCESSING` untuk diproses manual.
4. `FAILED` / `CANCELLED` memulihkan stok. Saldo hanya dikembalikan untuk pesanan yang memang dibayar dari saldo (mis. pesanan API); pembayaran QRIS yang perlu dibatalkan dikembalikan manual oleh admin.
5. Pesanan API (`/api/v1/order`) tetap memakai saldo seperti sebelumnya.

Status pesanan: `PENDING`, `PROCESSING`, `SUCCESS`, `FAILED`, `CANCELLED`. Status pembayaran: `UNPAID`, `PAID`.

### QRIS dinamis

Payload QRIS statis merchant ada di `backend/qris.py` (bisa diganti lewat environment variable `QRIS_STATIC_PAYLOAD`). Saat checkout, tag `01` diubah ke `12` (dynamic), nominal dimasukkan ke tag `54`, lalu CRC16 tag `63` dihitung ulang. QR dirender server-side sebagai SVG data URL, tanpa CDN/library JS.

Verifikasi pembayaran dilakukan admin karena QRIS statis tidak mengirim notifikasi transaksi ke server. Untuk otomatisasi penuh, sambungkan payment gateway yang punya webhook.

## Top Up Saldo

Status **COMING SOON**. Endpoint `/api/topup/*` menolak request selama belum ada payment gateway. Untuk integrasi: buat kelas turunan `PaymentGatewayAdapter` di `backend/services.py`, daftarkan di `PAYMENT_GATEWAYS`, aktifkan `payment_methods` dan setting `topup`. Sementara itu admin dapat menyesuaikan saldo pengguna secara manual (Admin → Users), tercatat di ledger & audit log.

## SMM Panel (IndoSMM)

- Set `INDOSMM_API_KEY` di Vercel lalu redeploy. Tanpa variable ini, halaman SMM Panel menampilkan pemberitahuan "belum aktif" dan **tidak ada layanan yang ditampilkan**.
- Backend mengambil daftar layanan dari `action=services` IndoSMM, menyimpannya ke tabel `provider_services` (upsert per 1000 baris), dan menyinkronkan ulang otomatis setiap `sync_minutes` (default 5 menit) saat halaman diakses. Layanan yang dihapus provider otomatis dinonaktifkan. Admin bisa memaksa sinkron (Admin → SMM Provider → Sinkron sekarang).
- Semua layanan ditampilkan (jumlahnya mengikuti IndoSMM, saat ini sekitar 9.773) dengan pencarian, filter kategori, urutan harga, dan paginasi 50 per halaman agar tetap ringan.
- Harga jual = harga IndoSMM × (1 + markup %) — markup diatur admin (default 0%).
- Pemesanan: saldo divalidasi & dipotong dalam transaksi DB → pesanan `PENDING` → dikirim ke IndoSMM (`action=add`). Bila IndoSMM menolak → `FAILED` dan saldo dikembalikan otomatis. Bila diterima → `PROCESSING`; status diperbarui lewat `action=status` (multi) — `Completed` → `SUCCESS`, `Partial` → `SUCCESS` dengan refund sisa, `Canceled`/`Refunded` → `CANCELLED` + refund.
- Saldo akun dan total belanja (hanya pesanan `SUCCESS`) di-polling setiap 10 detik dan saat tab aktif kembali; saldo di header semua halaman diperbarui setiap 15 detik.
- Tipe layanan yang bisa dipesan dari website: `Default`, `Package`, `Custom Comments`. Tipe lain (mis. Subscriptions, Poll) tetap ditampilkan tetapi ditandai "Belum didukung".

### Provider SMM lain (opsional)

- Admin → SMM Provider → Provider lain: isi nama, URL API, jenis adapter (`smm_v2` — format umum `key/action=services|add|status|balance`), dan **nama environment variable** yang berisi API key (mis. `SMM_PROVIDER_KEY`).
- API key provider hanya dibaca server dari environment, tidak pernah disimpan di database maupun dikirim ke browser.
- Tombol "Tes koneksi" & "Sinkron layanan" memanggil provider sungguhan; integrasi dianggap aktif hanya bila credential tersedia dan tes berhasil.
- Provider lain: tambahkan kelas `ProviderAdapter` di `services.py` dan daftarkan di `ADAPTERS`.

## Verifikasi Cloudflare Turnstile

- Saat website dibuka, pengunjung melihat layar verifikasi Turnstile. Token diverifikasi server (`/api/human/verify` → Cloudflare siteverify) lalu disimpan sebagai cookie HttpOnly `ayaka_hv` (berlaku `HUMAN_VERIFICATION_TTL_HOURS`). Selama belum terverifikasi, endpoint API (kecuali konfigurasi publik, health, dan Public API v1 ber-API key) menolak request dengan `HUMAN_VERIFICATION_REQUIRED`.
- Form login, daftar, login admin, serta tombol GitHub/Google juga wajib menyertakan token Turnstile baru yang diverifikasi di server.
- CSP sudah mengizinkan `https://challenges.cloudflare.com`.

## Login dengan GitHub

1. GitHub → Settings → Developer settings → OAuth Apps → New OAuth App.
2. Homepage URL: `https://DOMAIN-ANDA`, Authorization callback URL: `https://DOMAIN-ANDA/api/auth/github/callback`.
3. Isi `GITHUB_CLIENT_ID` & `GITHUB_CLIENT_SECRET` di Vercel, set `PUBLIC_API_BASE_URL=https://DOMAIN-ANDA`, redeploy.
- Akun GitHub ditautkan lewat tabel `oauth_accounts`. Bila email utama GitHub terverifikasi cocok dengan akun pelanggan yang sudah ada, akun ditautkan; akun admin tidak pernah bisa ditautkan otomatis (admin wajib login dengan password). Bila belum ada akun, akun pelanggan baru dibuat.

## Login dengan Google

1. [Google Cloud Console](https://console.cloud.google.com/) → APIs & Services → OAuth consent screen: isi nama aplikasi, email dukungan, domain, lalu publikasikan (scope: `openid`, `email`, `profile`).
2. APIs & Services → Credentials → Create credentials → OAuth client ID → tipe **Web application**.
3. Authorized JavaScript origins: `https://DOMAIN-ANDA`, Authorized redirect URI: `https://DOMAIN-ANDA/api/auth/google/callback`.
4. Isi `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` di Vercel, set `PUBLIC_API_BASE_URL=https://DOMAIN-ANDA`, redeploy. Tombol "Masuk dengan Google" otomatis muncul di halaman login.
- Alur: `/api/auth/google/start` (Turnstile + state anti-CSRF di cookie HttpOnly) → Google → `/api/auth/google/callback` (tukar code, baca profil dari endpoint userinfo) → sesi dibuat seperti login biasa (cookie access/refresh + CSRF) dan tampil di daftar sesi aktif.
- Hanya email Google yang terverifikasi yang diterima. Bila email cocok dengan akun pelanggan yang sudah ada, akun ditautkan (tabel `oauth_accounts`, provider `google`); akun admin tidak pernah ditautkan otomatis. Bila belum ada akun, akun pelanggan baru dibuat dengan nama dan foto profil Google.
- Tidak perlu migrasi database baru: tabel `oauth_accounts` yang sama dipakai untuk GitHub dan Google.

## Pop-up saluran WhatsApp

Pop-up muncul halus (fade + scale, blur latar) sekitar 0,6 detik setelah website terbuka, sekali per sesi browser, dengan opsi "Jangan tampilkan lagi". Link, judul, pesan, dan status aktif bisa diubah di Admin → Settings → Pop-up saluran WhatsApp (default: saluran AYAKA STORE).

## Maintenance

Admin → Maintenance: global, per kategori, atau per produk, dengan pesan & jadwal. Ditegakkan di backend — endpoint pembelian & Public API mengembalikan `503 MAINTENANCE`; frontend mengarahkan ke `maintenance.html`.

## Upload gambar (avatar & logo)

PNG/JPG/WEBP, maksimal 2 MB, divalidasi dari magic bytes. Disimpan ke object storage S3-compatible (Cloudflare R2 / AWS S3 / Backblaze B2) bila `S3_*` diisi; jika tidak, disimpan permanen di tabel `media_files` PostgreSQL. **Tidak pernah** disimpan di filesystem sementara Vercel.

## Logo produk

Logo SVG resmi dari [Simple Icons](https://simpleicons.org) (CC0) untuk Canva, Netflix, PicsArt, PUBG, Roblox, Spotify, VSCO, YouTube. Merek yang ikonnya tidak tersedia secara bebas (Alight Motion, CapCut, Remini, Mobile Legends, Free Fire, Genshin Impact, Honor of Kings, Call of Duty Mobile) ditampilkan sebagai **monogram netral**, bukan logo tiruan. Admin dapat mengunggah logo resmi (sesuai izin penggunaan) di Admin → Manage Products. Semua merek dagang milik pemiliknya masing-masing.

## Public API v1 & PHP SDK

Base URL: `https://ayakastore-panel.vercel.app/api/v1`. Autentikasi `Authorization: Bearer ayaka_live_xxx` atau `X-API-Key: ayaka_live_xxx`.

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

$ayaka = new AyakaClient(getenv('AYAKA_API_KEY'), 'https://ayakastore-panel.vercel.app');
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
- Integrasi IndoSMM diuji dengan server tiruan berformat API v2 yang sama (9.773 layanan) karena API key asli tidak tersedia saat pengembangan; respons `{"error":"Invalid API key"}` dari server IndoSMM asli sudah dikonfirmasi ditangani. Jumlah layanan yang tampil selalu mengikuti data IndoSMM saat itu.
- Refill dan cancel pesanan SMM belum disediakan untuk pelanggan (klien API sudah mendukungnya di `backend/smm.py`).
