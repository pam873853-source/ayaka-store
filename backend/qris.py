"""QRIS dinamis: mengubah payload QRIS statis merchant menjadi QR dengan nominal pesanan.

Payload statis tidak disimpan di database; nilainya publik (tercetak pada QR fisik) dan bisa
diganti lewat environment variable QRIS_STATIC_PAYLOAD. Yang dihitung ulang hanya tag 01
(Point of Initiation Method), tag 54 (Amount), dan tag 63 (CRC16).
"""
from __future__ import annotations

import base64
import io
import os
from decimal import Decimal

# QRIS statis OLPI STORE (NMID ID1026559688191). Bisa dioverride lewat env.
DEFAULT_STATIC_PAYLOAD = (
    "00020101021126570011ID.DANA.WWW011893600915303359272702090335927270303UMI"
    "51440014ID.CO.QRIS.WWW0215ID10265596881910303UMI5204654053033605802ID"
    "5910OLPI STORE6012Kab. Sumbawa6105843856304A947"
)


class QrisError(ValueError):
    pass


def parse_tlv(payload: str) -> list[tuple[str, str]]:
    items: list[tuple[str, str]] = []
    i = 0
    while i < len(payload):
        if i + 4 > len(payload):
            raise QrisError("Payload QRIS terpotong")
        tag, raw_len = payload[i:i + 2], payload[i + 2:i + 4]
        if not raw_len.isdigit():
            raise QrisError("Panjang tag QRIS tidak valid")
        length = int(raw_len)
        value = payload[i + 4:i + 4 + length]
        if len(value) != length:
            raise QrisError("Nilai tag QRIS terpotong")
        items.append((tag, value))
        i += 4 + length
    return items


def serialize_tlv(items: list[tuple[str, str]]) -> str:
    return "".join(f"{tag}{len(value):02d}{value}" for tag, value in items)


def crc16(data: str) -> str:
    crc = 0xFFFF
    for byte in data.encode("utf-8"):
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return f"{crc:04X}"


def static_payload() -> str:
    payload = (os.getenv("QRIS_STATIC_PAYLOAD") or DEFAULT_STATIC_PAYLOAD).strip()
    items = parse_tlv(payload)
    tags = {tag: value for tag, value in items}
    if tags.get("00") != "01":
        raise QrisError("Payload QRIS bukan format EMVCo")
    if "01" not in tags or "63" not in tags:
        raise QrisError("Payload QRIS tidak lengkap")
    crc = payload[-4:]
    if crc16(payload[:-4]) != crc:
        raise QrisError("CRC payload QRIS statis tidak cocok")
    return payload


def amount_text(amount: Decimal | float | int) -> str:
    value = Decimal(str(amount))
    if value <= 0:
        raise QrisError("Nominal QRIS harus lebih dari 0")
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    if len(text) > 13:
        raise QrisError("Nominal QRIS terlalu besar")
    return text


def dynamic_payload(amount: Decimal | float | int, base: str | None = None) -> str:
    payload = base or static_payload()
    amount = amount_text(amount)
    items = [(tag, value) for tag, value in parse_tlv(payload) if tag not in {"54", "63"}]

    out: list[tuple[str, str]] = []
    inserted = False
    for tag, value in items:
        if tag == "01":
            value = "12"          # 12 = dynamic QR (nominal menyatu di payload)
        out.append((tag, value))
        if not inserted and tag in {"53", "52", "51"}:
            out.append(("54", amount))
            inserted = True
    if not inserted:
        out.append(("54", amount))

    body = serialize_tlv(out) + "6304"
    return body + crc16(body)


def qr_data_url(payload: str) -> str:
    """QR dalam data URL SVG (aman untuk CSP img-src data:, tanpa library JS/CDN)."""
    try:
        import qrcode
        import qrcode.image.svg
    except ImportError as exc:  # pragma: no cover - hanya bila dependency belum terpasang
        raise QrisError("Library QR belum terpasang di server") from exc
    image = qrcode.make(payload, image_factory=qrcode.image.svg.SvgPathImage, box_size=10, border=2)
    buffer = io.BytesIO()
    image.save(buffer)
    encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
    return "data:image/svg+xml;base64," + encoded


def payment_payload(amount: Decimal | float | int) -> dict:
    payload = dynamic_payload(amount)
    return {"payload": payload, "image": qr_data_url(payload)}
