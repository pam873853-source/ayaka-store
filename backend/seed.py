"""Bootstrap admin awal dari environment variables.

    ADMIN_BOOTSTRAP_USERNAME="OLPI STORE" ADMIN_BOOTSTRAP_PASSWORD="..." python backend/seed.py

Admin dibuat dengan must_change_password=true sehingga wajib mengganti password saat login pertama.
Tidak melakukan apa pun bila sudah ada pengguna ber-role admin."""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from sqlalchemy import select  # noqa: E402

from config import get_settings  # noqa: E402
from database import SessionLocal  # noqa: E402
from models import Role, User, UserProfile, UserRole, UserSetting  # noqa: E402
from security import hash_password  # noqa: E402


def bootstrap_admin() -> str:
    s = get_settings()
    if not (s.admin_bootstrap_username and s.admin_bootstrap_password):
        return "ADMIN_BOOTSTRAP_USERNAME/PASSWORD tidak diset — dilewati."
    with SessionLocal() as db:
        role = db.scalar(select(Role).where(Role.name == "admin"))
        if role is None:
            return "Tabel roles kosong. Jalankan database/schema.sql terlebih dahulu."
        if db.scalar(select(UserRole).where(UserRole.role_id == role.id).limit(1)):
            return "Admin sudah ada — bootstrap dilewati."
        email = s.admin_bootstrap_email or "admin@ayaka.store"
        user = db.scalar(select(User).where(User.username == s.admin_bootstrap_username))
        if user is None:
            user = User(username=s.admin_bootstrap_username, email=email,
                        password_hash=hash_password(s.admin_bootstrap_password), must_change_password=True)
            db.add(user)
            db.flush()
            db.add(UserProfile(user_id=user.id, full_name="Administrator"))
            db.add(UserSetting(user_id=user.id, theme="dark"))
        db.add(UserRole(user_id=user.id, role_id=role.id))
        db.commit()
        return f"Admin '{s.admin_bootstrap_username}' dibuat. Wajib ganti password saat login pertama."


def _norm(v: str) -> str:
    return " ".join((v or "").split()).casefold()


def ensure_admin_on_login(db, login: str, password: str):
    """Login admin cukup username + password dari env Vercel (tanpa email).

    Bila ADMIN_BOOTSTRAP_USERNAME & ADMIN_BOOTSTRAP_PASSWORD diset dan yang diketik sama persis, akun dengan
    username itu dipastikan ada, aktif, ber-role admin, dan password-nya disamakan dengan env. Dengan begitu
    password admin selalu bisa dipulihkan cukup dengan mengubah env lalu redeploy.
    Mengembalikan User atau None. Email diisi otomatis (internal) karena kolom email wajib di database.
    """
    import hmac
    import uuid as _uuid
    from security import verify_password
    s = get_settings()
    if not (s.admin_bootstrap_username and s.admin_bootstrap_password):
        return None
    if _norm(login) != _norm(s.admin_bootstrap_username):
        return None
    if not hmac.compare_digest(password.encode(), s.admin_bootstrap_password.encode()):
        return None
    role = db.scalar(select(Role).where(Role.name == "admin"))
    if role is None:
        return None
    username = " ".join(s.admin_bootstrap_username.split())
    user = db.scalar(select(User).where(User.username == username))
    if user is None:
        email = (s.admin_bootstrap_email or "").strip().lower()
        if not email or db.scalar(select(User.id).where(User.email == email)):
            email = f"admin-{_uuid.uuid4().hex[:10]}@admin.ayaka.local"
        user = User(username=username, email=email, password_hash=hash_password(password))
        db.add(user)
        db.flush()
        db.add(UserProfile(user_id=user.id, full_name="Administrator"))
        db.add(UserSetting(user_id=user.id, theme="dark"))
    elif not verify_password(user.password_hash, password):
        user.password_hash = hash_password(password)
    user.must_change_password = False
    user.is_active, user.locked_until, user.failed_login_count = True, None, 0
    if not db.scalar(select(UserRole).where(UserRole.user_id == user.id, UserRole.role_id == role.id)):
        db.add(UserRole(user_id=user.id, role_id=role.id))
    db.flush()
    db.refresh(user)
    return user


if __name__ == "__main__":
    print(bootstrap_admin())


def ensure_extra_products() -> str:
    """Tambahkan produk katalog baru ke database lama tanpa perlu menjalankan ulang schema.sql (idempoten)."""
    from sqlalchemy import text
    from database import SessionLocal
    rows = [("popvpn", "PopVPN", "VPN cepat & aman versi Premium", POPVPN_DESC, "/assets/logos/popvpn.png", 10)]
    with SessionLocal() as db:
        n = 0
        for slug, name, short, desc, logo, order in rows:
            n += db.execute(text("""
                INSERT INTO products (category_id, slug, name, short_desc, description, logo_url, status, track_stock,
                                      fulfillment, input_fields, sort_order)
                SELECT c.id, :slug, :name, :short, :desc, :logo, 'COMING_SOON', true, 'MANUAL',
                       CAST(:fields AS jsonb), :ord
                FROM product_categories c WHERE c.slug = 'app-premium'
                ON CONFLICT (slug) DO NOTHING"""),
                {"slug": slug, "name": name, "short": short, "desc": desc, "logo": logo, "ord": order,
                 "fields": '[{"key":"email","label":"Email akun tujuan","type":"email","required":true}]'}).rowcount or 0
            db.execute(text("UPDATE products SET logo_url = :logo WHERE slug = :slug AND (logo_url IS NULL OR logo_url = '')"),
                       {"slug": slug, "logo": logo})
        # Perbarui deskripsi PopVPN lama (teks bawaan singkat) menjadi deskripsi lengkap; deskripsi buatan admin tidak ditimpa.
        db.execute(text("UPDATE products SET description = :desc WHERE slug = 'popvpn' AND (description IS NULL OR description = '' OR description = :old)"),
                   {"desc": POPVPN_DESC, "old": POPVPN_OLD_DESC})
        # Deskripsi paket PopVPN sesuai jenis: No Garansi (nogar) atau Garansi. Hanya mengisi yang masih kosong / teks otomatis.
        auto = list(POPVPN_PKG_DESC.values())
        for kind, desc in POPVPN_PKG_DESC.items():
            nogar = r"(no|non|tanpa)[\s_-]*gar"
            cond = f"k.name ~* '{nogar}'" if kind == "nogar" else f"k.name ~* 'gar' AND NOT k.name ~* '{nogar}'"
            db.execute(text(f"""
                UPDATE product_packages k SET description = :desc
                FROM products p
                WHERE k.product_id = p.id AND p.slug = 'popvpn' AND {cond}
                  AND (k.description IS NULL OR k.description = '' OR k.description = ANY(:auto))"""),
                {"desc": desc, "auto": auto})
        db.commit()
    return f"Produk tambahan: {n} baru"


POPVPN_OLD_DESC = "Akses PopVPN Premium: server lebih banyak, koneksi cepat dan stabil, tanpa iklan."

POPVPN_DESC = """Akses PopVPN Premium: server lebih banyak, koneksi cepat dan stabil, tanpa iklan.

Detail produk
• Aplikasi: PopVPN Premium
• Jenis: akun premium (email & sandi dikirim otomatis setelah pembayaran)
• Durasi: sesuai paket yang dipilih (lihat label durasi pada paket)
• Perangkat: Android / iOS / PC sesuai dukungan aplikasi PopVPN

Pilihan paket
1. No Garansi (Nogar)
   • Harga lebih murah.
   • TIDAK ADA garansi dan TIDAK ADA penggantian akun.
   • Bila ada kendala setelah akun dikirim (premium hilang, akun keluar, tidak bisa login, dll.), tidak bisa diklaim atau diganti.

2. Garansi
   • Bergaransi selama durasi paket.
   • Bila premium hilang / akun bermasalah selama masa garansi, hubungi admin untuk klaim garansi.
   • Admin akan mengaktifkan ulang premium pada akun kamu atau mengganti dengan akun baru.

Cara klaim garansi (khusus paket Garansi)
• Hubungi admin melalui WhatsApp / kontak di website.
• Sertakan nomor pesanan dan screenshot kendala (mis. status premium hilang).
• Klaim diproses oleh admin: premium diaktifkan ulang atau akun diganti yang baru.

Ketentuan
• Dilarang mengganti email/sandi akun dan dilarang membagikan akun ke orang lain; pelanggaran membuat garansi hangus.
• Garansi hanya berlaku selama masa durasi paket dan hanya untuk paket Garansi.
• Pembelian yang sudah dikirim tidak dapat dibatalkan / refund.
• Dengan membeli, kamu dianggap menyetujui ketentuan di atas."""

POPVPN_PKG_DESC = {
    "nogar": "No Garansi (Nogar): tanpa garansi & tanpa penggantian. Bila ada kendala (premium hilang, tidak bisa login, dll.), akun tidak dapat diklaim atau diganti.",
    "garansi": "Bergaransi selama durasi paket: bila premium hilang, hubungi admin untuk klaim garansi — premium diaktifkan ulang atau akun diganti yang baru.",
}
