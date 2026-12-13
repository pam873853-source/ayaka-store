"""Pengiriman email transaksional lewat Resend (https://resend.com).

Env Vercel:
  RESEND_API_KEY  — API key dari dashboard Resend (wajib, jangan di-hardcode)
  RESEND_FROM     — alamat pengirim, mis. "AYAKA STORE <noreply@domainanda.com>".
                    Default "AYAKA STORE <onboarding@resend.dev>" (mode uji Resend: hanya bisa
                    mengirim ke email pemilik akun Resend sampai domain diverifikasi).
"""
from __future__ import annotations

import html
import logging
import os

log = logging.getLogger("ayaka")

DEFAULT_FROM = "AYAKA STORE <onboarding@resend.dev>"


def email_configured() -> bool:
    return bool(os.getenv("RESEND_API_KEY", "").strip())


def send_email(to: str, subject: str, html_body: str) -> bool:
    """Kirim email; True bila diterima Resend."""
    key = os.getenv("RESEND_API_KEY", "").strip()
    if not key:
        log.warning("RESEND_API_KEY belum diisi — email tidak dikirim")
        return False
    try:
        import resend
        resend.api_key = key
        r = resend.Emails.send({
            "from": os.getenv("RESEND_FROM", "").strip() or DEFAULT_FROM,
            "to": to,
            "subject": subject,
            "html": html_body,
        })
        log.info("Email terkirim via Resend id=%s", (r or {}).get("id") if isinstance(r, dict) else r)
        return True
    except Exception as exc:  # noqa: BLE001 — jangan sampai kegagalan email membocorkan detail ke klien
        log.warning("Gagal mengirim email via Resend: %s", exc)
        return False


def reset_code_email(name: str, code: str, minutes: int) -> str:
    n = html.escape(name or "Pelanggan")
    return f"""<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111">
  <h2 style="margin:0 0 12px">Kode reset password AYAKA STORE</h2>
  <p>Halo {n},</p>
  <p>Kami menerima permintaan untuk mengganti password akun Anda. Masukkan kode berikut di halaman lupa password:</p>
  <p style="font-size:32px;font-weight:700;letter-spacing:8px;background:#f4f4f5;border-radius:10px;padding:16px;text-align:center;margin:20px 0">{code}</p>
  <p>Kode berlaku selama <strong>{minutes} menit</strong> dan hanya bisa dipakai sekali.</p>
  <p style="color:#666;font-size:13px">Jika Anda tidak meminta reset password, abaikan email ini. Password Anda tidak akan berubah.</p>
  <p style="color:#666;font-size:13px">— AYAKA STORE</p>
</div>"""
