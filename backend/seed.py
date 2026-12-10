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


if __name__ == "__main__":
    print(bootstrap_admin())
