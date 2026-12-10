// Konfigurasi frontend. Kosongkan API_BASE bila frontend & backend satu domain (default Vercel).
// Jika backend di domain terpisah, isi misalnya: "https://api.ayakastore.com"
// (lalu set CORS_ORIGINS, COOKIE_SAMESITE=none, COOKIE_SECURE=true di backend).
export const API_BASE = "";
export const POLL_STATUS_MS = 10000;   // polling status maintenance
export const POLL_STATS_MS = 8000;     // polling statistik admin
export const POLL_PRODUCT_MS = 10000;  // polling stok/status produk
