// AYAKA STORE — inti UI: ikon SVG, utilitas, tema, toast, modal, scroll reveal, transisi halaman,
// sidebar + bottom navigation, polling maintenance, pelacakan pengunjung, dan router halaman.
import { activated, get, patch, post } from "./api.js";
import { POLL_STATUS_MS } from "./config.js";
import { currentSession, isAdmin, loadSession, logout, peekSession } from "./auth.js";
import { initTextAnim } from "./text-anim.js";

// Fungsi asli (sebelum dipantau router) untuk timer & listener tingkat aplikasi.
const appInterval = window.setInterval.bind(window), appClearInterval = window.clearInterval.bind(window);
const appDocOn = document.addEventListener.bind(document);

/* ------------------------------------------------------------------ ikon SVG (stroke, 24px) */
const P = {
  star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5"/>',
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>',
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  app: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M9 12h6M12 9v6"/>',
  game: '<path d="M6 11h4M8 9v4"/><circle cx="15.5" cy="10.5" r=".8" fill="currentColor"/><circle cx="17.5" cy="13" r=".8" fill="currentColor"/><path d="M7.5 5h9A4.5 4.5 0 0 1 21 9.5l.5 6a2.8 2.8 0 0 1-5 2L15 16H9l-1.5 1.5a2.8 2.8 0 0 1-5-2l.5-6A4.5 4.5 0 0 1 7.5 5Z"/>',
  smm: '<path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>',
  wallet: '<path d="M20 7H5a2 2 0 0 1 0-4h13v4"/><path d="M3 5v14a2 2 0 0 0 2 2h15V7"/><circle cx="16" cy="14" r="1.2" fill="currentColor"/>',
  receipt: '<path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2Z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  chart: '<path d="M3 3v18h18"/><path d="m7 15 4-5 3 3 5-7"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/>',
  monitor: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>', chevronRight: '<path d="m9 18 6-6-6-6"/>', chevronDown: '<path d="m6 9 6 6 6-6"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>', plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  checkCircle: '<circle cx="12" cy="12" r="10"/><path d="m8 12 3 3 5-6"/>', xCircle: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>',
  arrowRight: '<path d="M5 12h14M13 5l7 7-7 7"/>', arrowUpRight: '<path d="M7 17 17 7M8 7h9v9"/>',
  package: '<path d="m21 8-9-5-9 5 9 5 9-5Z"/><path d="M3 8v8l9 5 9-5V8M12 13v8"/>',
  users: '<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M16 4a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3"/>',
  wrench: '<path d="M14.7 6.3a4 4 0 0 0 5 5L22 14l-8 8-2.3-2.3a4 4 0 0 0-5-5L2 10l8-8 2.3 2.3a4 4 0 0 0 2.4 2Z"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.8-9.8M17 6l3 3M15 8l2 2"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z"/>', clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>', upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5M12 3v12"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>', box: '<path d="M21 16V8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.7Z"/><path d="M3.3 7 12 12l8.7-5M12 22V12"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7l10-5Z"/><path d="m2 17 10 5 10-5M2 12l10 5 10-5"/>', server: '<rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><path d="M6 7h.01M6 17h.01"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>', edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>', code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
  external: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>', eyeOff: '<path d="M10.7 5.1A10.6 10.6 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-2.2 3.2M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M2 2l20 20"/>', eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.7 12.4a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.5L21 7H6"/>',
  headset: '<path d="M3 14v-2a9 9 0 0 1 18 0v2"/><path d="M21 16a2 2 0 0 1-2 2h-1v-6h1a2 2 0 0 1 2 2ZM3 16a2 2 0 0 0 2 2h1v-6H5a2 2 0 0 0-2 2Z"/>',
  sparkle: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
};
export function icon(name, cls = "") {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || P.info}</svg>`;
}

/* ------------------------------------------------------------------ utilitas */
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };
export const esc = (v) => (v === null || v === undefined ? "" : String(v).replace(/[&<>"'`]/g, (c) => ESC[c]));
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const rupiah = (n) => (n === null || n === undefined ? "—" : "Rp" + Math.round(Number(n)).toLocaleString("id-ID"));
export const num = (n) => Number(n || 0).toLocaleString("id-ID");
export function dt(v, withTime = true) {
  if (!v) return "—";
  const d = new Date(v);
  return d.toLocaleString("id-ID", withTime ? { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" } : { day: "2-digit", month: "long", year: "numeric" });
}
export function ago(v) {
  if (!v) return "belum pernah";
  const s = Math.max(1, Math.round((Date.now() - new Date(v)) / 1000));
  if (s < 60) return s + " detik lalu"; if (s < 3600) return Math.round(s / 60) + " menit lalu";
  if (s < 86400) return Math.round(s / 3600) + " jam lalu"; return Math.round(s / 86400) + " hari lalu";
}
export const STATUS_LABEL = { AVAILABLE: "AVAILABLE", COMING_SOON: "COMING SOON", OUT_OF_STOCK: "STOK HABIS", DISABLED: "NONAKTIF",
  PENDING: "PENDING", PROCESSING: "PROCESSING", SUCCESS: "SUCCESS", FAILED: "FAILED", CANCELLED: "CANCELLED", PAID: "LUNAS", EXPIRED: "KEDALUWARSA" };
/* Escape lalu ubah URL http(s) menjadi link yang bisa diklik (aman: teks di-escape lebih dulu). */
export const linkify = (t) => esc(t).replace(/https?:\/\/[^\s<>"']+/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer" style="word-break:break-all">${u}</a>`);
export const badge = (s) => `<span class="badge ${esc(String(s).toLowerCase())}">${esc(STATUS_LABEL[s] || s)}</span>`;
export function initials(name) { return esc(String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase()); }

/* Logo resmi aplikasi (dipakai walau logo_url di database kosong) */
const OFFICIAL_LOGOS = [[/alight\s*motion/i, "/assets/logos/alight-motion.png"], [/cap\s*cut/i, "/assets/logos/capcut.png"],
  [/mobile\s*legends?|\bmlbb\b|^ml\b/i, "/assets/logos/mobile-legends.webp"], [/free\s*fire|\bff\b/i, "/assets/logos/free-fire.webp"],
  [/genshin/i, "/assets/logos/genshin-impact.webp"], [/honor\s*of\s*kings|\bhok\b/i, "/assets/logos/honor-of-kings.webp"],
  [/call\s*of\s*duty|\bcodm\b/i, "/assets/logos/codm.webp"],
  [/remini/i, "/assets/logos/remini.webp"], [/pics\s*art/i, "/assets/logos/picsart.webp"],
  [/netflix/i, "/assets/logos/netflix.webp"], [/pop\s*vpn/i, "/assets/logos/popvpn.png"],
  [/^smm-indosmm\b/i, "/assets/icons/smm-panel.svg"], [/^nokos-rexyz\b/i, "/assets/icons/nokos.svg"]];
/* Logo asli layanan OTP (file lokal /assets/services). Urutan penting: yang lebih spesifik dulu. */
export const SVC_LOGOS = [
  [/whats\s*app|\bwa\b/, "whatsapp"], [/tokopedia|\btokped\b/, "tokopedia"], [/lazada/, "lazada.png"], [/\bovo\b/, "ovo"], [/\bdana\b/, "dana"], [/go\s*pay/, "gopay"], [/telegram|\btg\b/, "telegram"], [/messenger/, "messenger"], [/threads/, "threads"],
  [/instagram|\big\b/, "instagram"], [/facebook|\bfb\b|\bmeta\b/, "facebook"], [/google/, "google"], [/youtube/, "youtube"], [/gmail/, "gmail"],
  [/tik\s*tok|douyin/, "tiktok"], [/shopee/, "shopee"], [/gojek|go\s*jek/, "gojek"],
  [/\bgrab/, "grab"], [/\bline\b/, "line"], [/we\s*chat|weixin/, "wechat"], [/twitter|^x$|\bx\.com\b|\bx \(twitter\)/, "x"],
  [/discord/, "discord"], [/microsoft|outlook|hotmail|\bmsn\b|\bbing\b|skype/, "microsoft"], [/apple|icloud|\bitunes\b/, "apple"],
  [/netflix/, "netflix"], [/spotify/, "spotify"], [/\buber/, "uber"], [/tinder/, "tinder"], [/snap\s*chat/, "snapchat"],
  [/signal/, "signal"], [/viber/, "viber"], [/kakao/, "kakaotalk"], [/steam/, "steam"], [/pay\s*pal/, "paypal"],
  [/linked\s*in/, "linkedin"], [/bukalapak/, "bukalapak"], [/blibli/, "blibli"], [/aliexpress/, "aliexpress"],
  [/alipay/, "alipay"], [/alibaba/, "alibabadotcom"], [/zalo/, "zalo"], [/airbnb/, "airbnb"], [/binance/, "binance"],
  [/\bokx\b|okex/, "okx"], [/coinbase/, "coinbase"], [/\bebay/, "ebay"], [/shopify/, "shopify"], [/\bvk\b|vkontakte/, "vk"],
  [/naver/, "naver"], [/\blyft/, "lyft"], [/foodpanda/, "foodpanda"], [/twitch/, "twitch"], [/pinterest/, "pinterest"],
  [/reddit/, "reddit"], [/tumblr/, "tumblr"], [/badoo/, "badoo"], [/\bzoom\b/, "zoom"], [/kucoin/, "kucoin"],
  [/soundcloud/, "soundcloud"], [/website|web traffic|\btraffic\b/, "website"], [/huawei/, "huawei"], [/xiaomi|\bmi\b account/, "xiaomi"], [/samsung/, "samsung"], [/\boppo\b/, "oppo"], [/\bvivo\b/, "vivo"],
];
/* Layanan tanpa file logo: tile monogram berwarna brand. */
const SVC_MONO = [
  [/amazon/, "a", "#232F3E"], [/yahoo/, "Y!", "#6001D2"], [/openai|chat\s*gpt/, "AI", "#10A37F"],
  [/truecaller/, "TC", "#0087FF"], [/traveloka/, "T", "#1BA0E2"], [/bigo/, "B", "#00C2FF"], [/michat/, "M", "#F8562C"],
  [/bybit/, "B", "#F7A600"], [/yandex/, "Я", "#FC3F1D"], [/\bqq\b|tencent/, "QQ", "#12B7F5"], [/bumble/, "b", "#FFC629"],
];
const svcNorm = (v) => String(v || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[_-]+/g, " ").trim();
export function svcLogo(svc, cls = "") {
  const n = svcNorm(svc?.name || svc);
  const hit = SVC_LOGOS.find(([re]) => re.test(n));
  if (hit) return `<span class="nk-logo ${cls}"><img src="/assets/services/${hit[1].includes(".") ? hit[1] : hit[1] + ".svg"}" alt="" loading="lazy" decoding="async" width="28" height="28"></span>`;
  const mono = SVC_MONO.find(([re]) => re.test(n));
  if (mono) return `<span class="nk-logo nk-mono ${cls}" style="background:${mono[2]}">${esc(mono[1])}</span>`;
  const url = svc && typeof svc === "object" ? svc.icon : null;
  if (url && /^https:\/\//.test(String(url))) return `<span class="nk-logo ${cls}"><img src="${esc(url)}" alt="" loading="lazy" decoding="async" width="28" height="28"></span>`;
  const ini = n.replace(/[^a-z0-9 ]/g, "").split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  return `<span class="nk-logo nk-mono ${cls}">${esc(ini)}</span>`;
}

export const GAME_LOGOS = [
  { slug: "mobile-legends", name: "Mobile Legends", tag: "Diamond", logo_url: "/assets/logos/mobile-legends.webp" },
  { slug: "free-fire", name: "Free Fire", tag: "Diamond", logo_url: "/assets/logos/free-fire.webp" },
  { slug: "genshin-impact", name: "Genshin Impact", tag: "Genesis Crystal", logo_url: "/assets/logos/genshin-impact.webp" },
  { slug: "honor-of-kings", name: "Honor of Kings", tag: "Token", logo_url: "/assets/logos/honor-of-kings.webp" },
  { slug: "codm", name: "Call of Duty Mobile", tag: "CP", logo_url: "/assets/logos/codm.webp" },
];
export function fillGameMarquee(el) {
  if (!el) return;
  let row = [...GAME_LOGOS]; while (row.length < 10) row = row.concat(GAME_LOGOS);
  el.innerHTML = [...row, ...row].map((g, i) => `<a class="game-chip" href="products.html?category=game-topup&q=${encodeURIComponent(g.name)}" ${i >= row.length ? 'aria-hidden="true" tabindex="-1"' : ""}><img src="${g.logo_url}" alt="${esc(g.name)}" width="44" height="44" decoding="async"><span><strong>${esc(g.name)}</strong><small>${esc(g.tag)}</small></span></a>`).join("");
}
export function logo(p, size = "") {
  const key = `${p?.slug || ""} ${p?.name || ""}`;
  const url = (OFFICIAL_LOGOS.find(([re]) => re.test(key)) || [])[1] || p?.logo_url;
  let inner;
  if (url && /^\/assets\/logos\/[a-z0-9-]+\.svg$/.test(url)) inner = `<span class="logo-mask" style="--src:url('${esc(url)}')"></span>`;
  else if (url) inner = `<img src="${esc(url)}" alt="" loading="lazy" decoding="async">`;
  else inner = `<span class="logo-mono">${initials(p?.name)}</span>`;
  return `<span class="logo-tile ${size}" role="img" aria-label="Logo ${esc(p?.name || "")}">${inner}</span>`;
}
export function avatar(user, cls = "") {
  const u = user || {};
  return `<span class="avatar ${cls}">${u.avatar_url ? `<img src="${esc(u.avatar_url)}" alt="Foto profil ${esc(u.username)}">` : initials(u.full_name || u.username)}</span>`;
}
export function setLoading(btn, on, text) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.innerHTML; btn.classList.add("is-loading"); btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>${esc(text || "Memproses…")}`; }
  else { btn.classList.remove("is-loading"); btn.disabled = false; if (btn.dataset.label) btn.innerHTML = btn.dataset.label; }
}
export function showFieldErrors(form, err) {
  $$(".field-error", form).forEach((e) => (e.textContent = ""));
  $$(".invalid", form).forEach((e) => e.classList.remove("invalid"));
  (err?.details || []).forEach((d) => {
    const name = String(d.field || "").split(".").pop();
    const input = form.querySelector(`[name="${CSS.escape(name)}"]`);
    if (input) { input.classList.add("invalid"); const fe = input.closest(".field")?.querySelector(".field-error"); if (fe) fe.textContent = d.message; }
  });
}
export const skeletonCards = (n = 6) => Array.from({ length: n }, () => '<div class="skeleton sk-card"></div>').join("");
export const emptyState = (title, sub = "", ic = "box") => `<div class="empty">${icon(ic)}<strong>${esc(title)}</strong>${sub ? `<span class="hint">${esc(sub)}</span>` : ""}</div>`;

/* ------------------------------------------------------------------ toast */
export function toast(title, body = "", type = "info") {
  let root = $(".toast-root");
  if (!root) { root = document.createElement("div"); root.className = "toast-root"; root.setAttribute("aria-live", "polite"); document.body.appendChild(root); }
  const el = document.createElement("div");
  el.className = "toast"; el.setAttribute("role", type === "error" ? "alert" : "status");
  el.innerHTML = `${icon(type === "success" ? "checkCircle" : type === "error" ? "xCircle" : "info")}<div><div class="t-title">${esc(title)}</div>${body ? `<div class="t-body">${esc(body)}</div>` : ""}</div>`;
  root.appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 250); }, type === "error" ? 5200 : 3600);
}
export const toastError = (e) => toast("Gagal", e?.message || "Terjadi kesalahan", "error");

/* ------------------------------------------------------------------ modal */
export function modal({ title, body = "", foot = "", wide = false, onOpen } = {}) {
  const bd = document.createElement("div");
  bd.className = "modal-backdrop";
  bd.innerHTML = `<div class="modal ${wide ? "wide" : ""}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="modal-head"><h3 class="h3">${esc(title)}</h3><button class="btn btn-ghost btn-icon btn-sm" data-close aria-label="Tutup">${icon("x")}</button></div>
    <div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ""}</div>`;
  const prevFocus = document.activeElement;
  const close = () => { bd.classList.remove("open"); document.removeEventListener("keydown", onKey); setTimeout(() => { bd.remove(); prevFocus?.focus?.(); }, 280); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  bd.addEventListener("click", (e) => { if (e.target === bd || e.target.closest("[data-close]")) close(); });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(bd);
  requestAnimationFrame(() => { bd.classList.add("open"); (bd.querySelector("[autofocus]") || bd.querySelector(".modal button:not([data-close]), .modal input"))?.focus(); });
  const api = { el: bd, root: bd.querySelector(".modal"), close };
  onOpen?.(api);
  return api;
}
export function qrisPaymentModal(order, qris) {
  const image = qris?.image || "";
  const amount = qris?.amount ?? order.total_amount;
  const m = modal({
    title: "Pembayaran QRIS",
    body: `<div class="stack" style="justify-items:center;text-align:center;gap:.75rem">
      <p class="muted" style="margin:0">Pesanan <span class="mono">${esc(order.order_number)}</span></p>
      <div style="font-size:1.45rem;font-weight:700">${rupiah(amount)}</div>
      <div style="background:#fff;padding:12px;border-radius:14px;line-height:0;box-shadow:0 1px 4px rgba(0,0,0,.12)">
        <img src="${image}" alt="QRIS pembayaran ${esc(order.order_number)}" width="240" height="240" style="width:min(240px,70vw);height:auto;display:block">
      </div>
      <p class="hint" style="margin:0">Scan dengan aplikasi bank atau e-wallet. Nominal sudah terisi otomatis, jangan diubah.</p>
      <div class="notice">${icon("info")}<span data-qris-status>Menunggu pembayaran dan verifikasi admin. Halaman ini mengecek status otomatis.</span></div>
    </div>`,
    foot: `<button class="btn" data-close>Tutup</button><a class="btn btn-primary" href="transactions.html?order=${esc(order.id)}">Cek status</a>`
  });

  const timer = setInterval(async () => {
    if (!document.body.contains(m.el)) { clearInterval(timer); return; }
    try {
      const { data } = await get(`/api/me/orders/${encodeURIComponent(order.id)}`);
      if (data.delivery_note) {
        clearInterval(timer);
        m.close();
        const done = modal({ title: "Pembelian berhasil", body: `<div class="stack"><div class="row">${badge(data.status)}<span class="mono">${esc(data.order_number)}</span></div>
          <p class="muted">Pembayaran diterima. Akun premium Anda sudah dikirim dan tersimpan di Riwayat Transaksi.</p>
          <div class="secret-box" style="white-space:pre-wrap;word-break:break-word">${linkify(data.delivery_note)}</div>
          <button class="btn btn-sm" data-copy-delivery style="justify-self:start">${icon("copy")} Salin detail akun</button></div>`,
          foot: `<button class="btn" data-close>Tutup</button><a class="btn btn-primary" href="transactions.html?order=${esc(data.id)}">Riwayat Transaksi</a>` });
        done.root.querySelector("[data-copy-delivery]")?.addEventListener("click", () => copyText(data.delivery_note));
      } else if (data.payment_status === "PAID") {
        const line = m.root.querySelector("[data-qris-status]");
        if (line) line.textContent = "Pembayaran diterima. Pesanan sedang diproses.";
      }
    } catch {}
  }, 6000);
  return m;
}

export function confirmDialog(title, message, okLabel = "Lanjutkan", danger = false, leadHtml = "") {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({ title, body: `${leadHtml}<p class="muted">${esc(message)}</p>`,
      foot: `<button class="btn" data-close>Batal</button><button class="btn ${danger ? "btn-danger" : "btn-primary"}" data-ok>${esc(okLabel)}</button>` });
    m.root.querySelector("[data-ok]").addEventListener("click", () => { done = true; resolve(true); m.close(); });
    m.el.addEventListener("transitionend", () => { if (!m.el.classList.contains("open") && !done) resolve(false); }, { once: false });
    m.root.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => { if (!done) { done = true; resolve(false); } }));
  });
}
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast("Disalin ke clipboard", "", "success"); }
  catch { toast("Tidak dapat menyalin otomatis", "Salin secara manual.", "error"); }
}

/* ------------------------------------------------------------------ tema (system / dark / light) */
const mq = matchMedia("(prefers-color-scheme: dark)");
export function applyTheme(pref) {
  pref = ["system", "dark", "light"].includes(pref) ? pref : "system";
  const dark = pref === "dark" || (pref === "system" && mq.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.themePref = pref;
  try { localStorage.setItem("ayaka_theme", pref); } catch {}
  $$("[data-theme-set]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.themeSet === pref)));
  window.dispatchEvent(new CustomEvent("ayaka:theme", { detail: pref }));
}
mq.addEventListener?.("change", () => { if (document.documentElement.dataset.themePref === "system") applyTheme("system"); });
export async function setTheme(pref) {
  applyTheme(pref);
  if (currentSession()) {
    try { await patch("/api/me/settings", { theme: pref }); currentSession().settings.theme = pref; }
    catch (e) { toastError(e); }
  }
}
export function themeSwitcher() {
  const p = document.documentElement.dataset.themePref || "system";
  const b = (v, ic, l) => `<button type="button" data-theme-set="${v}" aria-pressed="${p === v}" title="${l}">${icon(ic)}<span class="sr-only">${l}</span></button>`;
  return `<div class="segmented sb-theme" role="group" aria-label="Pilih tema">${b("system", "monitor", "Sistem")}${b("dark", "moon", "Gelap")}${b("light", "sun", "Terang")}</div>`;
}
document.addEventListener("click", (e) => { const t = e.target.closest("[data-theme-set]"); if (t) setTheme(t.dataset.themeSet); });

/* ------------------------------------------------------------------ scroll reveal (arah scroll) */
let lastY = scrollY, dirDown = true;
addEventListener("scroll", () => { const y = scrollY; dirDown = y >= lastY; lastY = y; }, { passive: true });
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
/* Gaya Izzxd: elemen muncul sekali (tidak berkedip saat digulir balik), naik + sedikit membesar,
   dengan jeda bertahap per elemen yang masuk layar bersamaan (maks 5 × 90ms). */
export const EASE = "cubic-bezier(.16,1,.3,1)";
const io = "IntersectionObserver" in window && !reduceMotion ? new IntersectionObserver((entries) => {
  let k = 0;
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    const el = en.target; io.unobserve(el);
    el.dataset.dir = dirDown ? "up" : "down";
    el.style.setProperty("--rd", Math.min(k++, 5) * 90 + "ms");
    requestAnimationFrame(() => el.classList.add("in"));
    setTimeout(() => el.style.removeProperty("--rd"), 1400);
  }
}, { threshold: .1, rootMargin: "0px 0px -6% 0px" }) : null;
/** Getar singkat (form gagal / input salah), gaya Izzxd. */
export function shake(el) {
  if (!el || reduceMotion) return;
  el.classList.remove("shake"); void el.offsetWidth; el.classList.add("shake");
  setTimeout(() => el.classList.remove("shake"), 450);
}
/** Animasi masuk ala Izzxd (Web Animations API, GPU): dari bawah + skala, easing expo-out. */
export function enter(el, from, ms = 620, delay = 0) {
  if (reduceMotion || !el || !el.animate) return;
  el.animate([from || { opacity: 0, transform: "translateY(20px) scale(.96)" }, { opacity: 1, transform: "none" }],
    { duration: ms, delay, easing: EASE, fill: "backwards" });
}
/* ------------------------------------------------------------------ marquee logo */
export const SOCIAL_LOGOS = [["Instagram", "instagram"], ["TikTok", "tiktok"], ["YouTube", "youtube"], ["Facebook", "facebook"], ["Telegram", "telegram"],
  ["X (Twitter)", "x"], ["Threads", "threads"], ["Spotify", "spotify"], ["Discord", "discord"], ["Twitch", "twitch"], ["Snapchat", "snapchat"],
  ["Shopee", "shopee"], ["Pinterest", "pinterest"], ["LinkedIn", "linkedin"], ["WhatsApp", "whatsapp"]].map(([name, slug]) => ({ name, logo_url: `/assets/logos/${slug}.svg` }));
/* Logo cadangan baris atas (hanya nama + logo, tanpa harga/stok) agar baris tetap tampil
   saat katalog belum termuat atau API sedang gagal. Begitu katalog tersedia, diganti data asli dari database. */
const L = (slug) => `/assets/logos/${slug}.svg`;
export const SHOWCASE_FALLBACK = [
  { name: "Alight Motion Pro", logo_url: "/assets/logos/alight-motion.png" }, { name: "Netflix", logo_url: "/assets/logos/netflix.webp" }, { name: "Spotify Premium", logo_url: L("spotify") },
  { name: "YouTube Premium", logo_url: L("youtube") }, { name: "Canva Pro", logo_url: L("canva") }, { name: "CapCut Pro", logo_url: "/assets/logos/capcut.png" },
  { name: "PicsArt", logo_url: "/assets/logos/picsart.webp" }, { name: "VSCO", logo_url: L("vsco") }, { name: "Remini", logo_url: "/assets/logos/remini.webp" },
  { name: "PopVPN", logo_url: "/assets/logos/popvpn.png" }, { name: "Mobile Legends" }, { name: "Free Fire" }, { name: "PUBG Mobile", logo_url: L("pubg") },
  { name: "Genshin Impact" }, { name: "Roblox", logo_url: L("roblox") }, { name: "Call of Duty Mobile" }, { name: "Honor of Kings" }];

/** Isi satu baris marquee. Baris diulang hingga cukup panjang lalu diduplikasi agar loop -50% mulus. */
export function fillMarquee(el, arr) {
  if (!el) return;
  if (!arr || !arr.length) arr = SHOWCASE_FALLBACK;   // baris tidak pernah dihapus/kosong
  let row = [...arr]; while (row.length < 12) row = row.concat(arr);
  el.innerHTML = [...row, ...row].map((p) => `<span class="marquee-item">${logo(p, "sm")}${esc(p.name)}</span>`).join("");
}

export function observeReveal(root = document) {
  $$(".reveal:not([data-obs])", root).forEach((el) => { el.dataset.obs = "1"; if (io) io.observe(el); else el.classList.add("in"); });
  $$(".reveal-stagger", root).forEach((g) => [...g.children].forEach((c, i) => c.style.setProperty("--i", i % 8)));
  initTextAnim(root); // Text Mask Reveal & Block Reveal (GSAP)
}

/* ------------------------------------------------------------------ tombol lihat/sembunyikan password */
function enhancePasswords(root = document) {
  $$('input[type="password"]:not([data-pw])', root).forEach((inp) => {
    inp.dataset.pw = "1";
    const wrap = document.createElement("span"); wrap.className = "pw-wrap";
    inp.parentNode.insertBefore(wrap, inp); wrap.appendChild(inp);
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "pw-toggle"; btn.setAttribute("aria-label", "Tampilkan password"); btn.setAttribute("aria-pressed", "false");
    btn.innerHTML = icon("eye");
    btn.addEventListener("mousedown", (e) => e.preventDefault()); // fokus tetap di input
    btn.addEventListener("click", () => {
      const show = inp.type === "password";
      const pos = [inp.selectionStart, inp.selectionEnd];
      inp.type = show ? "text" : "password";
      btn.innerHTML = icon(show ? "eyeOff" : "eye");
      btn.setAttribute("aria-label", show ? "Sembunyikan password" : "Tampilkan password"); btn.setAttribute("aria-pressed", String(show));
      try { inp.setSelectionRange(pos[0], pos[1]); } catch {}
    });
    wrap.appendChild(btn);
  });
}
/* Ripple halus pada tombol & menu bawah (gaya Izzxd): lingkaran membesar dari titik sentuh lalu memudar. */
document.addEventListener("pointerdown", (e) => {
  if (reduceMotion || (e.pointerType === "mouse" && e.button !== 0)) return;
  const b = e.target.closest?.(".btn:not([disabled]):not(.is-loading), .bn-item"); if (!b) return;
  const r = b.getBoundingClientRect(), d = Math.hypot(r.width, r.height) * 2;
  const dot = document.createElement("span");
  dot.className = "rp-dot"; dot.setAttribute("aria-hidden", "true");
  dot.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
  b.classList.add("rp-host"); b.appendChild(dot);
  dot.addEventListener("animationend", () => dot.remove(), { once: true });
}, { passive: true });
/* Micro-animasi kartu KPI: efek tekan + riak dari titik sentuh. Murni visual, tidak memicu aksi apa pun. */
(function kpiPress() {
  const release = (card) => { if (card) card.classList.remove("is-pressed"); };
  let active = null;
  document.addEventListener("pointerdown", (e) => {
    const card = e.target.closest?.(".kpi");
    if (!card || (e.pointerType === "mouse" && e.button !== 0)) return;
    active = card; card.classList.add("is-pressed");
    const r = card.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const far = Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y));
    for (const cls of ["kpi-ripple", "kpi-ripple ring"]) {
      const dot = document.createElement("span");
      dot.className = cls; dot.setAttribute("aria-hidden", "true");
      dot.style.left = x + "px"; dot.style.top = y + "px";
      dot.style.setProperty("--kpi-r", String(Math.ceil(far / 6) + 1));
      dot.addEventListener("animationend", () => dot.remove(), { once: true });
      card.appendChild(dot);
    }
  }, { passive: true });
  for (const ev of ["pointerup", "pointercancel", "blur"])
    (ev === "blur" ? window : document).addEventListener(ev, () => { release(active); active = null; }, { passive: true, capture: true });
})();
if (document.readyState !== "loading") enhancePasswords(); else document.addEventListener("DOMContentLoaded", () => enhancePasswords());
new MutationObserver((ms) => { for (const m of ms) if (m.addedNodes.length) { enhancePasswords(); break; } })
  .observe(document.documentElement, { childList: true, subtree: true });
// sembunyikan lagi sebelum form dikirim agar browser tetap menawarkan simpan password
document.addEventListener("submit", (e) => $$('input[data-pw]', e.target).forEach((i) => { i.type = "password"; }), true);

/* ------------------------------------------------------------------ navigasi instan + riwayat */
// Tanpa jeda animasi keluar: halaman langsung berpindah. Tautan di-prefetch saat disentuh/di-hover.
const prefetched = new Set();
function prefetch(href) {
  try {
    const u = new URL(href, location.href);
    if (u.origin !== location.origin || !/\.html$|\/$/.test(u.pathname) || prefetched.has(u.pathname)) return;
    prefetched.add(u.pathname);
    const l = document.createElement("link"); l.rel = "prefetch"; l.href = u.pathname; l.as = "document"; document.head.appendChild(l);
  } catch {}
}
const onIntent = (e) => { const a = e.target.closest?.("a[href]"); if (a && !a.target) prefetch(a.getAttribute("href")); };
document.addEventListener("pointerover", onIntent, { passive: true });
document.addEventListener("touchstart", onIntent, { passive: true });

// Tumpukan riwayat per tab untuk tombol Kembali yang kembali ke halaman sebelumnya (bukan selalu ke dashboard).
const NAV_KEY = "ayaka_nav";
const here = () => location.pathname.split("/").pop() + location.search + location.hash;
function navStack() { try { return JSON.parse(sessionStorage.getItem(NAV_KEY) || "[]"); } catch { return []; } }
function saveStack(st) { try { sessionStorage.setItem(NAV_KEY, JSON.stringify(st.slice(-30))); } catch {} }
export function recordNav() {
  const st = navStack(), cur = here();
  if (st[st.length - 1] === cur) return;                    // muat ulang
  if (st[st.length - 2] === cur) { st.pop(); saveStack(st); return; } // kembali lewat browser
  st.push(cur); saveStack(st);
}
const PARENT = {
  product: () => { const c = new URLSearchParams(location.search).get("category"); return c ? `products.html?category=${encodeURIComponent(c)}` : "products.html"; },
  products: () => (new URLSearchParams(location.search).get("category") ? "products.html" : "dashboard.html"),
  smm: () => "products.html", nokos: () => "products.html", topup: () => "transactions.html", redeem: () => "dashboard.html", settings: () => "profile.html",
  docs: () => "settings.html", chat: () => "dashboard.html",
  admin: () => ((location.hash.slice(1) || "dashboard").split("?")[0] !== "dashboard" ? "admin.html#dashboard" : "dashboard.html"),
};
export function goBack() {
  const st = navStack();
  const prev = st[st.length - 2];
  // history.back() hanya bila entri riwayat browser sebelumnya memang halaman `prev` (scroll & cache tetap terjaga)
  let fromPrev = false;
  try { const r = document.referrer && new URL(document.referrer); fromPrev = !!r && r.origin === location.origin && (r.pathname.split("/").pop() + r.search) === (prev || "").split("#")[0]; } catch {}
  const samePage = prev && prev.split("#")[0] === here().split("#")[0];   // mis. menu admin berbasis hash
  if (prev && (fromPrev || samePage || spaFrom === prev) && history.length > 1) { history.back(); return; }
  if (prev) { st.splice(-2, 2); saveStack(st); navigate(prev); return; }
  const page = document.body.dataset.page;
  navigate((PARENT[page] || (() => (page === "dashboard" ? "index.html" : "dashboard.html")))());
}
addEventListener("hashchange", () => recordNav());
addEventListener("pageshow", (e) => { if (e.persisted) { document.body.classList.remove("leaving"); recordNav(); } });

/* ------------------------------------------------------------------ status sistem & maintenance */
let systemStatus = null;
export const getSystemStatus = () => systemStatus;
async function pollStatus() {
  try {
    const { data } = await get("/api/status");
    systemStatus = data;
    window.dispatchEvent(new CustomEvent("ayaka:status", { detail: data }));
    const page = document.body.dataset.page;
    if (data.maintenance.enabled && !["admin", "maintenance"].includes(page) && !isAdmin()) location.replace("maintenance.html");
    $$("[data-sys-status]").forEach((el) => {
      const m = data.maintenance.enabled;
      el.innerHTML = `<span class="dot ${m ? "warn" : ""}"></span><span>${m ? "Mode Maintenance" : "System Online"}</span>`;
    });
  } catch {
    $$("[data-sys-status]").forEach((el) => (el.innerHTML = '<span class="dot off"></span><span>Server tidak terjangkau</span>'));
  }
}
window.addEventListener("ayaka:maintenance", () => { if (!isAdmin() && document.body.dataset.page !== "admin") location.replace("maintenance.html"); });
function startStatusPolling() {
  pollStatus();
  let t = appInterval(pollStatus, POLL_STATUS_MS);
  appDocOn("visibilitychange", () => { appClearInterval(t); if (!document.hidden) { pollStatus(); t = appInterval(pollStatus, POLL_STATUS_MS); } });
}

function track() {
  try {
    let vid = localStorage.getItem("ayaka_vid");
    if (!vid) { vid = (crypto.randomUUID?.() || String(Math.random()).slice(2) + Date.now()).replace(/[^A-Za-z0-9_-]/g, ""); localStorage.setItem("ayaka_vid", vid); }
    post("/api/track", { visitor_id: vid.slice(0, 64), path: (location.pathname + location.search).slice(0, 255), referrer: document.referrer.slice(0, 500) || null }).catch(() => {});
  } catch { /* abaikan */ }
}

/* ------------------------------------------------------------------ sidebar + bottom nav */
export const AYAKA_AVATAR = "/assets/brand/ayaka-128.png";
export const ayakaAvatar = (cls = "") => `<span class="ai-avatar ${cls}"><img src="${AYAKA_AVATAR}" alt="" decoding="async"></span>`;
export const NAV = [
  { id: "home", label: "Home", icon: "home", href: "index.html" },
  { id: "dashboard", label: "Dashboard", icon: "dashboard", href: "dashboard.html" },
  { id: "chat", label: "Chat AI", img: AYAKA_AVATAR, href: "chat.html", badge: "Baru" },
  { group: "Produk" },
  { id: "app-premium", label: "App Premium", icon: "app", href: "products.html?category=app-premium" },
  { id: "game-topup", label: "Game Top Up", icon: "game", href: "products.html?category=game-topup" },
  { id: "smm-panel", label: "SMM Panel", icon: "smm", href: "smm.html" },
  { id: "nokos", label: "Nokos", icon: "phone", href: "nokos.html", badge: "Baru" },
  { group: "Akun" },
  { id: "topup", label: "Top Up Saldo", icon: "wallet", href: "topup.html", badge: "Baru" },
  { id: "redeem", label: "Redeem Code", icon: "gift", href: "redeem.html", badge: "Baru" },
  { id: "rating", label: "Rating", icon: "star", href: "rating.html", live: "rating" },
  { id: "transactions", label: "Riwayat Transaksi", icon: "receipt", href: "transactions.html" },
  { id: "statistics", label: "Statistik", icon: "chart", href: "statistics.html" },
  { id: "profile", label: "Profil", icon: "user", href: "profile.html" },
  { id: "settings", label: "Pengaturan", icon: "settings", href: "settings.html" },
];
const BOTTOM = [
  { id: "home", label: "Home", icon: "home", href: "dashboard.html", match: ["home", "dashboard"] },
  { id: "products", label: "Produk", icon: "package", href: "products.html", match: ["products", "app-premium", "game-topup", "smm-panel", "smm", "nokos", "product"] },
  { id: "transactions", label: "Transaksi", icon: "receipt", href: "transactions.html", match: ["transactions", "topup", "redeem"] },
  { id: "statistics", label: "Statistik", icon: "chart", href: "statistics.html", match: ["statistics"] },
  { id: "profile", label: "Profil", icon: "user", href: "profile.html", match: ["profile", "settings"] },
];
export const brand = (sub = "") => `<a href="index.html" class="brand" aria-label="AYAKA STORE beranda"><span class="brand-mark"><img src="/assets/brand/ayaka-64.png" alt="" width="30" height="30" decoding="async"></span><span class="brand-text">AYAKA STORE${sub}</span></a>`;

/* Badge rating live di sidebar: rata-rata bintang dari pembeli asli (cache singkat agar ringan). */
let ratingBadgeHtml = "";
try { const c = JSON.parse(sessionStorage.getItem("ayaka_rt") || "null"); if (c?.count) ratingBadgeHtml = `★ ${Number(c.average).toFixed(1).replace(".", ",")}`; } catch { /* abaikan */ }
export function updateRatingBadge(sm) {
  if (!sm) return;
  try { sessionStorage.setItem("ayaka_rt", JSON.stringify({ average: sm.average, count: sm.count, t: Date.now() })); } catch { /* abaikan */ }
  ratingBadgeHtml = sm.count ? `★ ${Number(sm.average).toFixed(1).replace(".", ",")}` : "";
  $$("[data-rating-badge]").forEach((el) => { el.textContent = ratingBadgeHtml; el.hidden = !ratingBadgeHtml; el.title = sm.count ? `${sm.count} rating pembeli` : ""; });
}
let ratingBadgeTimer = 0;
function startRatingBadge() {
  if (ratingBadgeTimer || !$("[data-rating-badge]")) return;
  const tick = () => { if (document.hidden || document.body.dataset.page === "rating") return; get("/api/ratings/summary").then((r) => updateRatingBadge(r.data)).catch(() => {}); };
  let fresh = false; try { fresh = Date.now() - (JSON.parse(sessionStorage.getItem("ayaka_rt") || "null")?.t || 0) < 30000; } catch { /* abaikan */ }
  if (!fresh) setTimeout(tick, 1500);
  ratingBadgeTimer = appInterval(tick, 60000);
}

/* Penanda diskon di menu Home (bottom bar) + kartu promo di Home:
   besar potongan voucher aktif & hitung mundur sampai kedaluwarsa (detik demi detik). */
let vState = null, vTimer = 0, vFetchTimer = 0, vBusy = false;
const two = (n) => String(n).padStart(2, "0");
function vCountdown(ms) {
  const t = Math.max(0, Math.floor(ms / 1000)), d = Math.floor(t / 86400), h = Math.floor((t % 86400) / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  return { short: d ? `${d}h ${two(h)}j` : `${two(h)}:${two(m)}:${two(sec)}`, long: d ? `${d} hari ${two(h)}:${two(m)}:${two(sec)}` : `${two(h)}:${two(m)}:${two(sec)}` };
}
const vAmount = (v) => v.kind === "PERCENT" ? `${Number(v.value).toLocaleString("id-ID")}%` : (v.value >= 1000 ? `${Math.round(v.value / 100) / 10}rb`.replace(".", ",") : rupiah(v.value));
function pickVoucher(list) {
  const ok = (list || []).filter((v) => v.state === "AVAILABLE" && (v.expires_in == null || v.expires_in > 0));
  if (!ok.length) return null;
  // Utamakan yang paling cepat berakhir (supaya pelanggan tidak kehilangan diskon), lalu potongan terbesar
  ok.sort((a, b) => (a.expires_in ?? Infinity) - (b.expires_in ?? Infinity) || b.value - a.value);
  return { v: ok[0], count: ok.length, deadline: ok[0].expires_in == null ? null : Date.now() + ok[0].expires_in * 1000 };
}
function paintVoucher() {
  const st = vState, left = st?.deadline ? st.deadline - Date.now() : null;
  if (st && left !== null && left <= 0) { vState = null; refreshVoucherBadge(); }
  const on = !!vState;
  const cd = on && left !== null ? vCountdown(left) : null;
  $$("[data-bn-disc]").forEach((el) => {
    el.hidden = !on; if (!on) return;
    // Bottom bar cukup menampilkan besar diskon (mis. -5%), tanpa hitung mundur waktu
    el.textContent = `-${vAmount(st.v)}`;
    el.title = `${st.v.label}${cd ? ` · berakhir dalam ${cd.long}` : ""}`;
  });
  $$("[data-voucher-promo]").forEach((el) => {
    el.hidden = !on; if (!on) { el.innerHTML = ""; return; }
    const sig = `${st.v.code}|${st.count}`;
    if (el.dataset.sig !== sig) {
      el.dataset.sig = sig;
      el.innerHTML = `<span class="vp-amt"><small>Diskon</small>${esc(vAmount(st.v))}</span>
        <div class="vp-main"><strong>${esc(st.v.label)}</strong><span class="hint">Voucher <span class="mono">${esc(st.v.code)}</span>${st.count > 1 ? ` · ${st.count} voucher aktif` : ""} · harga otomatis turun saat membeli</span></div>
        <div class="vp-time"><small data-vp-lbl></small><b class="mono" data-vp-cd></b></div>`;
    }
    el.querySelector("[data-vp-lbl]").textContent = cd ? "Berakhir dalam" : "Berlaku";
    el.querySelector("[data-vp-cd]").textContent = cd ? cd.long : "Tanpa batas";
    el.classList.toggle("urgent", left !== null && left < 3600_000);
  });
}
export async function refreshVoucherBadge() {
  if (vBusy) return; vBusy = true;
  try {
    if (!currentSession()) { vState = null; return; }
    const { data } = await get("/api/discounts/mine");
    vState = pickVoucher(data);
  } catch { /* abaikan: badge opsional */ }
  finally { vBusy = false; paintVoucher(); }
}
function startVoucherBadge() {
  paintVoucher();
  if (vTimer || !currentSession()) return;
  refreshVoucherBadge();
  vTimer = appInterval(() => { if (!document.hidden) paintVoucher(); }, 1000);
  vFetchTimer = appInterval(() => { if (!document.hidden) refreshVoucherBadge(); }, 120000);
  appDocOn("visibilitychange", () => { if (!document.hidden) refreshVoucherBadge(); });
}

function renderShell(active, title) {
  const s = currentSession();
  const host = $("#app");
  const content = host.innerHTML;
  const collapsed = s?.settings?.sidebar_collapsed || localStorage.getItem("ayaka_sb") === "1";
  const links = NAV.map((n) => n.group ? `<div class="sb-group">${n.group}</div>` :
    `<a class="sb-link ${n.id === active ? "active" : ""}" href="${n.href}" ${n.id === active ? 'aria-current="page"' : ""} title="${n.label}">${n.img ? `<span class="sb-img"><img src="${n.img}" alt="" decoding="async"></span>` : icon(n.icon)}<span class="sb-label">${n.label}</span>${n.badge ? `<span class="sb-badge">${n.badge}</span>` : ""}${n.live === "rating" ? `<span class="sb-badge rt-badge" data-rating-badge ${ratingBadgeHtml ? "" : "hidden"}>${ratingBadgeHtml}</span>` : ""}</a>`).join("");
  const userBlock = s ? `<div class="sb-user">${avatar(s.user)}<div class="u-meta"><div class="u-name">${esc(s.user.full_name || s.user.username)}</div><div class="u-sub">@${esc(s.user.username)}</div></div></div>
      <button class="sb-link" data-logout title="Logout">${icon("logout")}<span class="sb-label">Logout</span></button>`
    : `<a class="btn btn-primary btn-block" href="login.html">${icon("user")}<span class="sb-label">Login / Daftar</span></a>`;
  const bActive = BOTTOM.findIndex((b) => b.match.includes(active));
  host.innerHTML = `<div class="shell ${collapsed ? "collapsed" : ""}">
    <div class="sb-backdrop" data-sb-close></div>
    <aside class="sidebar" id="sidebar" aria-label="Navigasi utama">
      <div class="sb-head">${brand()}<button class="btn btn-ghost btn-icon btn-sm sb-collapse" data-collapse aria-label="Ciutkan sidebar" title="Ciutkan sidebar">${icon("chevronLeft")}</button><button class="btn btn-ghost btn-icon btn-sm sb-close" data-sb-close aria-label="Tutup menu">${icon("x")}</button></div>
      <nav class="sb-nav">${links}<div class="sb-group">Admin</div><a class="sb-link" href="admin.html" title="Panel Admin">${icon("shield")}<span class="sb-label">Panel Admin</span>${isAdmin() ? "" : `<span class="sb-badge muted-badge">${icon("lock")}</span>`}</a></nav>
      <div class="sb-foot"><div class="sb-status" data-sys-status><span class="dot"></span><span>System Online</span></div>${themeSwitcher()}${userBlock}</div>
    </aside>
    <div class="main">
      <header class="topbar"><div class="row"><button class="btn btn-ghost btn-icon sb-burger" data-sb-open aria-label="Buka menu" aria-expanded="false" aria-controls="sidebar">${icon("menu")}</button><span class="tb-brand">${brand()}</span><h1 class="hide-mobile">${esc(title)}</h1></div>
        <div class="row" style="gap:.4rem">${s ? `<span class="badge plain mono" title="Saldo">${icon("wallet", "")}&nbsp;<span data-balance>${rupiah(s.user.balance)}</span></span>
          <div style="position:relative"><button class="btn btn-ghost btn-icon notif-btn" data-notif aria-label="Notifikasi">${icon("bell")}</button><div class="dropdown" data-notif-panel></div></div>` : `<a href="login.html" class="btn btn-primary btn-sm">Login</a>`}
          <button class="btn btn-ghost btn-icon" data-theme-cycle aria-label="Ganti tema" style="display:var(--tc,inline-flex)">${icon(document.documentElement.dataset.theme === "dark" ? "moon" : "sun")}</button></div></header>
      <div class="backbar"><button class="btn btn-ghost btn-sm back-btn" type="button" data-back aria-label="Kembali ke halaman sebelumnya">${icon("chevronLeft")}<span>Kembali</span></button><span class="backbar-title">${esc(title)}</span></div>
      <main class="content" id="main">${content}</main>
    </div>
    <nav class="bottom-nav" aria-label="Navigasi bawah"><span class="bn-indicator" style="transform:translateX(${Math.max(bActive, 0) * 100}%);${bActive < 0 ? "opacity:0" : ""}"></span>
      ${BOTTOM.map((b, i) => `<a href="${b.href}" class="bn-item ${i === bActive ? "active" : ""}" data-bn="${i}">${icon(b.icon)}<span>${b.label}</span>${b.id === "home" ? `<span class="bn-disc" data-bn-disc hidden></span>` : ""}</a>`).join("")}</nav>
  </div>`;
  startRatingBadge(); startVoucherBadge();
  // Konten statis dipindah ke dalam shell: elemen lama yang sudah diamati sudah terlepas dari DOM,
  // jadi daftarkan ulang agar judul, kotak pencarian, dll. tidak tertinggal transparan.
  $$("#main .reveal[data-obs]:not(.in)").forEach((el) => delete el.dataset.obs);
  observeReveal();
  document.body.classList.add("has-bottom-nav");
  const style = document.createElement("style");
  style.textContent = "@media(min-width:900px){[data-theme-cycle]{display:none!important}} .hide-mobile{display:none} @media(min-width:900px){.hide-mobile{display:block}} .badge svg{width:13px;height:13px} .badge.plain{color:var(--text)}";
  document.head.appendChild(style);

  $("[data-collapse]")?.addEventListener("click", async () => {
    const sh = $(".shell"); sh.classList.toggle("collapsed");
    const c = sh.classList.contains("collapsed"); localStorage.setItem("ayaka_sb", c ? "1" : "0");
    if (currentSession()) patch("/api/me/settings", { sidebar_collapsed: c }).then(() => (currentSession().settings.sidebar_collapsed = c)).catch(() => {});
  });
  // Sidebar geser dari kiri (mobile/tablet)
  const shellEl = $(".shell"), burger = $("[data-sb-open]");
  const setDrawer = (open) => {
    shellEl.classList.toggle("sb-open", open); burger?.setAttribute("aria-expanded", String(open));
    document.documentElement.classList.toggle("sb-lock", open);
  };
  burger?.addEventListener("click", () => setDrawer(true));
  $$("[data-sb-close]").forEach((b) => b.addEventListener("click", () => setDrawer(false)));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && shellEl.classList.contains("sb-open")) setDrawer(false); });
  matchMedia("(min-width: 900px)").addEventListener?.("change", (e) => { if (e.matches) setDrawer(false); });
  $("[data-logout]")?.addEventListener("click", async () => { if (await confirmDialog("Logout", "Keluar dari akun Anda?", "Logout")) logout(); });
  $("[data-theme-cycle]")?.addEventListener("click", (e) => {
    const order = ["system", "dark", "light"]; const cur = document.documentElement.dataset.themePref || "system";
    const next = order[(order.indexOf(cur) + 1) % 3]; setTheme(next);
    toast("Tema: " + { system: "Sistem", dark: "Gelap", light: "Terang" }[next]);
    e.currentTarget.innerHTML = icon(document.documentElement.dataset.theme === "dark" ? "moon" : "sun");
  });
  // Animasi indikator bottom nav sebelum pindah halaman
  const bnGo = (a) => {
    const ind = $(".bn-indicator"); ind.style.opacity = 1; ind.style.transform = `translateX(${a.dataset.bn * 100}%)`;
    $$(".bn-item").forEach((x) => x.classList.toggle("active", x === a));
  };
  $$(".bn-item").forEach((a) => {
    a.addEventListener("pointerdown", () => { bnGo(a); prefetch(a.getAttribute("href")); }, { passive: true });
    a.addEventListener("pointercancel", () => { const cur = $$(".bn-item")[bActive]; if (cur) bnGo(cur); else $(".bn-indicator").style.opacity = 0; }, { passive: true });
    a.addEventListener("click", () => bnGo(a));
  });
  $("[data-back]")?.addEventListener("click", goBack);
  smoothScrollNavs();
  if (s) setupNotifications();
}

/** Haluskan scroll daftar menu sidebar: matikan transisi hover selama digeser. */
export function smoothScrollNavs(root = document) {
  $$(".sb-nav", root).forEach((nav) => {
    if (nav.dataset.sbSmooth === "1") return;
    nav.dataset.sbSmooth = "1";
    let raf = 0, last = 0, active = false;
    const stop = () => {
      if (performance.now() - last < 180) { raf = requestAnimationFrame(stop); return; }
      nav.classList.remove("sb-scrolling");
      active = false;
      raf = 0;
    };
    nav.addEventListener("scroll", () => {
      last = performance.now();
      if (!active) { active = true; nav.classList.add("sb-scrolling"); }
      if (!raf) raf = requestAnimationFrame(stop);
    }, { passive: true });
  });
}

function notificationOrderId(href) {
  try {
    const url = new URL(href, location.href);
    if (!/(^|\/)transactions\.html$/.test(url.pathname)) return null;
    return url.searchParams.get("order") || null;
  } catch { return null; }
}

async function openNotificationOrder(id) {
  let o;
  try { o = (await get(`/api/me/orders/${encodeURIComponent(id)}`)).data; }
  catch (e) { toastError(e); return; }
  const it = o.items?.[0] || {};
  const orderInfo = [
    ...Object.entries(o.target || {}).map(([k, v]) => {
      const label = /^email$/i.test(k) ? "Email tujuan" : k.replace(/_/g, " ");
      return `<div class="stack-sm" style="gap:.1rem"><span class="label">${esc(label)}</span><span style="overflow-wrap:anywhere;line-height:1.45">${esc(v)}</span></div>`;
    }),
    ...(o.note ? [`<div class="stack-sm" style="gap:.1rem"><span class="label">Catatan pesanan</span><span style="white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.45">${esc(o.note)}</span></div>`] : [])
  ].join("");
  const m = modal({
    title: o.delivery_note ? `Akun pesanan ${o.order_number}` : `Pesanan ${o.order_number}`,
    body: `<div class="stack">
      <div class="row">${logo(o.product)}<div class="stack-sm" style="gap:.2rem"><strong>${esc(o.product?.name || "")}</strong><span>${badge(o.status)}</span></div></div>
      <dl class="kv"><dt>Paket</dt><dd>${esc(it.package_name || "")}</dd><dt>Jumlah</dt><dd>${num(it.quantity)}</dd>${o.discount_amount ? `<dt>Harga</dt><dd>${rupiah(o.subtotal)}</dd><dt>Diskon</dt><dd>−${rupiah(o.discount_amount)}</dd>` : ""}<dt>Total</dt><dd>${rupiah(o.total_amount)}</dd><dt>Dibuat</dt><dd>${dt(o.created_at)}</dd></dl>
      ${orderInfo ? `<div class="stack-sm" style="gap:.55rem">${orderInfo}</div>` : ""}
      ${o.delivery_note ? `<div class="stack-sm"><span class="label">Detail akun / pengiriman</span><div class="secret-box" style="white-space:pre-wrap;word-break:break-word">${linkify(o.delivery_note)}</div><button class="btn btn-sm" data-copy-delivery style="justify-self:start">${icon("copy")} Salin detail akun</button></div>`
        : `<div class="notice">${icon("info")}<span>Detail akun belum tersedia. Status pesanan masih ${esc(o.status)}.</span></div>`}
      ${o.payment_method === "QRIS" && o.payment_status === "PAID" && !o.delivery_note && o.status === "PROCESSING" ? `<div class="notice">${icon("clock")}<span>Pembayaran sudah diterima. Akun sedang disiapkan admin.</span></div>` : ""}
    </div>`,
    foot: `${o.qris ? '<button class="btn btn-primary" data-qris>Lihat QR pembayaran</button>' : ""}<a class="btn" href="transactions.html?order=${esc(o.id)}">Riwayat Transaksi</a><button class="btn" data-close>Tutup</button>`
  });
  m.root.querySelector("[data-copy-delivery]")?.addEventListener("click", () => copyText(o.delivery_note));
  m.root.querySelector("[data-qris]")?.addEventListener("click", () => qrisPaymentModal(o, o.qris));
}

async function setupNotifications() {
  const btn = $("[data-notif]"), panel = $("[data-notif-panel]");
  if (!btn) return;
  const load = async () => {
    try {
      const { data } = await get("/api/me/notifications");
      const unread = data.filter((n) => !n.read).length;
      btn.querySelector(".n-dot")?.remove();
      if (unread) btn.insertAdjacentHTML("beforeend", '<span class="n-dot"></span>');
      panel.innerHTML = `<div class="row-between" style="padding:.4rem .6rem .6rem"><strong>Notifikasi</strong>${unread ? '<button class="btn btn-ghost btn-sm" data-read-all>Tandai dibaca</button>' : ""}</div>` +
        (data.length ? data.map((n) => `<a class="notif-item ${n.read ? "" : "unread"}" href="${esc(n.link || "#")}"><span class="n-title" style="font-weight:600">${esc(n.title)}</span>${n.body ? `<span class="muted n-body">${esc(n.body)}</span>` : ""}<small class="faint">${ago(n.created_at)}</small></a>`).join("") : emptyState("Belum ada notifikasi", "", "bell"));
      panel.querySelector("[data-read-all]")?.addEventListener("click", async (e) => { e.stopPropagation(); await post("/api/me/notifications/read-all"); load(); });
    } catch { /* diam */ }
  };
  load();
  panel.addEventListener("click", (e) => {
    const item = e.target.closest("a.notif-item");
    if (!item) return;
    const id = notificationOrderId(item.getAttribute("href") || "");
    if (!id) return;
    e.preventDefault();
    panel.classList.remove("open");
    openNotificationOrder(id);
  });
  btn.addEventListener("click", (e) => { e.stopPropagation(); panel.classList.toggle("open"); });
  document.addEventListener("click", (e) => { if (!panel.contains(e.target)) panel.classList.remove("open"); });
  appInterval(load, 30000);
}
export function refreshBalance(v) { $$("[data-balance]").forEach((el) => (el.textContent = rupiah(v))); }


/* ------------------------------------------------------------------ navigasi instan (tanpa reload) */
// Header, sidebar & menu bawah tetap; hanya isi #main yang diganti. Template HTML tiap halaman di-cache.
const SPA = { "dashboard.html": 1, "products.html": 1, "product.html": 1, "transactions.html": 1, "statistics.html": 1,
  "topup.html": 1, "profile.html": 1, "settings.html": 1, "smm.html": 1, "nokos.html": 1, "docs.html": 1, "redeem.html": 1, "rating.html": 1 };
const MOD = { products: "./products.js?v=20261218a", product: "./products.js?v=20261218a", smm: "./smm.js?v=20261215a", nokos: "./nokos.js?v=20261215f", rating: "./ratings.js?v=20261214a" };
const tpl = new Map();          // nama file -> Promise<{title, data, html}>
let spaFrom = null, spaReady = false, navSeq = 0;
const scope = { timers: new Set(), listeners: [] };
const fileOf = (u) => u.pathname.split("/").pop() || "index.html";
function spaUrl(href) {
  try { const u = new URL(href, location.href); return u.origin === location.origin && SPA[fileOf(u)] ? u : null; } catch { return null; }
}
function loadTpl(file) {
  if (!tpl.has(file)) tpl.set(file, fetch(file, { credentials: "same-origin" }).then((r) => { if (!r.ok) throw new Error(r.status); return r.text(); }).then((h) => {
    const d = new DOMParser().parseFromString(h, "text/html");
    return { title: d.title, data: { ...d.body.dataset }, html: d.getElementById("app")?.innerHTML || "" };
  }).catch((e) => { tpl.delete(file); throw e; }));
  return tpl.get(file);
}
function warm(href) {
  const u = spaUrl(href); if (!u) return;
  loadTpl(fileOf(u)).catch(() => {});
  const pg = fileOf(u).replace(".html", ""); import(MOD[pg] || "./pages.js").catch(() => {});
}
/** Pantau timer & listener global yang dibuat halaman agar bisa dibersihkan saat pindah halaman. */
function installScope() {
  const si = window.setInterval, ci = window.clearInterval, won = window.addEventListener, don = document.addEventListener;
  window.setInterval = function (...a) { const id = si.apply(window, a); scope.timers.add(id); return id; };
  window.clearInterval = function (id) { scope.timers.delete(id); return ci.call(window, id); };
  window.addEventListener = function (t, f, o) { scope.listeners.push([window, t, f, o]); return won.call(window, t, f, o); };
  document.addEventListener = function (t, f, o) { scope.listeners.push([document, t, f, o]); return don.call(document, t, f, o); };
}
function cleanupPage() {
  scope.timers.forEach((id) => appClearInterval(id)); scope.timers.clear();
  scope.listeners.splice(0).forEach(([el, t, f, o]) => el.removeEventListener(t, f, o));
  $$(".modal-backdrop").forEach((m) => m.remove());
  $("[data-notif-panel]")?.classList.remove("open");
  $(".shell")?.classList.remove("sb-open"); document.documentElement.classList.remove("sb-lock", "modal-lock");
  try { if (window.Chart?.instances) Object.values(window.Chart.instances).forEach((c) => c.destroy()); } catch {}
}
function setActive(active, title) {
  const n = NAV.find((x) => x.id === active);
  $$(".sb-link[href]").forEach((l) => { const on = !!n && l.getAttribute("href") === n.href; l.classList.toggle("active", on); on ? l.setAttribute("aria-current", "page") : l.removeAttribute("aria-current"); });
  const i = BOTTOM.findIndex((b) => b.match.includes(active)), ind = $(".bn-indicator");
  curBn = i;
  $$(".bn-item").forEach((x, k) => x.classList.toggle("active", k === i));
  if (ind) { ind.style.opacity = i < 0 ? 0 : 1; if (i >= 0) ind.style.transform = `translateX(${i * 100}%)`; }
  $$(".topbar h1, .backbar-title").forEach((el) => (el.textContent = title));
}
export async function navigate(href, { push = true } = {}) {
  const u = spaUrl(href);
  if (!u || !spaReady || !$("#main")) { location.href = href; return; }
  const file = fileOf(u), seq = ++navSeq;
  const cached = tpl.get(file);
  let t = null;
  // Tampilkan seketika: bila template belum ada, kosongkan konten dengan kerangka dulu, isi menyusul.
  const p = loadTpl(file);
  cleanupPage();
  if (!cached) { $("#main").innerHTML = ""; mainPlaceholder(); }
  try { t = await p; } catch { location.href = u.href; return; }
  if (seq !== navSeq) return;
  if (t.data.auth === "required" && !currentSession()) { location.href = u.href; return; }
  const prev = here();
  if (push) history.pushState({ spa: 1 }, "", u.pathname.split("/").pop() + u.search + u.hash);
  spaFrom = prev;
  const b = document.body;
  ["page", "shell", "title", "auth"].forEach((k) => { if (t.data[k] !== undefined) b.dataset[k] = t.data[k]; else delete b.dataset[k]; });
  document.title = t.title;
  const shell = b.dataset.shell;
  const fromIdx = curBn;
  setActive(shell === "catalog" ? (new URLSearchParams(location.search).get("category") || "products") : shell, b.dataset.title || "");
  const main = $("#main");
  main.innerHTML = t.html; mainPlaceholder();
  playEnter(main, fromIdx, curBn, push);
  window.scrollTo({ top: 0, behavior: "instant" });
  recordNav(); observeReveal();
  if (b.dataset.page !== "admin") track();
  try { await PAGES[b.dataset.page]?.(); } catch (e) { console.error(e); toastError(e); }
  if (seq === navSeq) observeReveal();
}
/** Transisi masuk halaman: langsung berjalan bersamaan dengan konten baru (tanpa menunggu animasi keluar).
 *  Arah geser mengikuti posisi menu bawah: ke kanan = masuk dari kanan, ke kiri = dari kiri. */
let enterTimer = 0, curBn = -1;
function playEnter(main, from, to, push) {
  const root = document.documentElement;
  // Semua menu: halaman baru selalu muncul dari bawah.
  main.classList.remove("pg-enter");
  void main.offsetWidth;                         // restart animasi bila pindah cepat berturut-turut
  main.classList.add("pg-enter");
  root.classList.add("spa-enter");               // konten .reveal di layar langsung tampil, ikut animasi halaman
  // Gaya Izzxd: setiap blok di halaman masuk bergantian (stagger 60ms), naik 20px + skala .96 → 1.
  const kids = [...main.children].filter((c) => c.offsetParent !== null || c.getClientRects().length).slice(0, 14);
  (kids.length ? kids : [main]).forEach((c, k) => { c.getAnimations?.().forEach((a) => a.cancel()); enter(c, null, 620, k * 60); });
  clearTimeout(enterTimer);
  enterTimer = setTimeout(() => { root.classList.remove("spa-enter"); main.classList.remove("pg-enter"); }, 1100);
}
/* Halaman yang dibuka dengan muat ulang penuh dari menu situs ini (mis. beranda → login/produk) juga muncul dari bawah. */
function playFirstEnter() {
  const main = $("#main") || $("#app"); if (!main) return;
  let fromSite = false;
  try { fromSite = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch {}
  const nav = performance.getEntriesByType?.("navigation")?.[0];
  if (!fromSite || (nav && nav.type === "reload")) return;
  playEnter(main, -1, -1, true);
}
/* Menu bagian di beranda (#kategori, #app-premium, #faq, ...): bagian tujuan muncul dari bawah setelah digulir. */
appDocOn("click", (e) => {
  const a = e.target.closest?.('.nav-links a[href^="#"], .mobile-menu a[href^="#"], .footer a[href^="#"]'); if (!a) return;
  const sec = document.getElementById(decodeURIComponent(a.getAttribute("href").slice(1))); if (!sec) return;
  sec.classList.remove("sec-enter"); void sec.offsetWidth; sec.classList.add("sec-enter");
  setTimeout(() => sec.classList.remove("sec-enter"), 620);
});
function setupSpa() {
  if (!$("#main") || !SPA[fileOf(location)]) return;
  spaReady = true;
  curBn = $$(".bn-item").findIndex((x) => x.classList.contains("active"));
  document.documentElement.classList.add("spa");
  // Tautan internal: pindah instan. Ctrl/⌘-klik, tab baru, unduhan tetap perilaku normal.
  appDocOn("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest?.("a[href]"); if (!a || a.target || a.hasAttribute("download") || a.dataset.noSpa !== undefined) return;
    const href = a.getAttribute("href"); if (!href || href.startsWith("#")) return;
    const u = spaUrl(href); if (!u) return;
    e.preventDefault();
    if (u.href === location.href) { window.scrollTo({ top: 0, behavior: "smooth" }); return; }
    navigate(u.href);
  });
  appDocOn("pointerdown", (e) => { const a = e.target.closest?.("a[href]"); if (a) warm(a.getAttribute("href")); }, { passive: true });
  addEventListener("popstate", () => { if (spaUrl(location.href)) navigate(location.href, { push: false }); else location.reload(); });
  // Template & modul halaman di menu bawah disiapkan saat browser senggang → pindah menu langsung tampil.
  (window.requestIdleCallback || setTimeout)(() => BOTTOM.forEach((n) => warm(n.href)));
  installScope();
}

/* ------------------------------------------------------------------ boot */
const PAGES = {
  landing: () => import("./products.js?v=20261218a").then((m) => m.initLanding()),
  products: () => import("./products.js?v=20261218a").then((m) => m.initProducts()),
  product: () => import("./products.js?v=20261218a").then((m) => m.initProductDetail()),
  login: () => import("./pages.js").then((m) => m.initLogin()),
  dashboard: () => import("./pages.js").then((m) => m.initDashboard()),
  transactions: () => import("./pages.js").then((m) => m.initTransactions()),
  statistics: () => import("./pages.js").then((m) => m.initStatistics()),
  topup: () => import("./pages.js").then((m) => m.initTopup()),
  redeem: () => import("./pages.js").then((m) => m.initRedeem()),
  rating: () => import("./ratings.js?v=20261214a").then((m) => m.initRating()),
  profile: () => import("./pages.js").then((m) => m.initProfile()),
  settings: () => import("./pages.js").then((m) => m.initSettings()),
  chat: () => import("./chat.js").then((m) => m.initChat()),
  docs: () => import("./pages.js").then((m) => m.initDocs()),
  maintenance: () => import("./pages.js").then((m) => m.initMaintenance()),
  smm: () => import("./smm.js?v=20261215a").then((m) => m.initSmm()),
  nokos: () => import("./nokos.js?v=20261215f").then((m) => m.initNokos()),
  admin: () => import("./admin.js").then((m) => m.initAdmin()),
};

async function boot() {
  const page = document.body.dataset.page;
  const shell = document.body.dataset.shell;
  const needAuth = document.body.dataset.auth === "required";
  activated.then(recordNav);                      // halaman prerender dicatat saat benar-benar dibuka
  observeReveal();                                // konten statis (hero dll.) langsung tampil, tanpa menunggu API
  const shellName = () => shell === "catalog" ? (new URLSearchParams(location.search).get("category") || "products") : shell;
  // Render langsung memakai sesi tersimpan, validasi ke server berjalan di latar belakang.
  let cached = peekSession();
  // Landing tidak perlu menunggu cek login (2 request ke server): render sebagai tamu, lalu perbarui tombol.
  const fastLanding = page === "landing" && cached === undefined;
  if (fastLanding) cached = null;
  const useCache = cached !== undefined && !(needAuth && !cached);
  // Anti kedip: sidebar, header & menu bawah digambar SINKRON sebelum frame pertama (script ini render-blocking),
  // jadi saat pindah menu tidak ada layar kosong/putih di antara halaman.
  let shellDone = false;
  if (shell && useCache) {
    if (cached?.settings?.theme) applyTheme(cached.settings.theme);
    renderShell(shellName(), document.body.dataset.title || ""); shellDone = true;
    mainPlaceholder();
  }
  const gate = await import("./gate.js");
  await gate.ensureHuman();                       // instan bila sudah terverifikasi (cache tab)
  // Pop-up saluran WhatsApp + nomor admin: jalan langsung, tidak menunggu halaman/katalog selesai dimuat.
  if (page !== "admin" && page !== "maintenance") activated.then(() => gate.maybeWhatsappPopup());
  // Saat prerender pakai sesi tersimpan; validasi ke server dilakukan ketika halaman dibuka.
  const fresh = useCache && document.prerendering ? activated.then(() => loadSession(true)) : loadSession(true);
  let s = useCache ? cached : await fresh;
  if (s?.settings?.theme) applyTheme(s.settings.theme);
  if (shell && !shellDone) {
    if (needAuth && !s) { toLogin(); return; }
    renderShell(shellName(), document.body.dataset.title || "");
  }
  if (useCache) fresh.then((ns) => {
    if (needAuth && !ns) return toLogin();
    if (fastLanding) {
      $$("[data-auth-guest]").forEach((el) => el.classList.toggle("hidden", !!ns));
      $$("[data-auth-user]").forEach((el) => el.classList.toggle("hidden", !ns));
      if (ns?.settings?.theme) applyTheme(ns.settings.theme);
      if (ns && page !== "admin") startBalancePolling();
      return;
    }
    if (!!ns !== !!cached || (ns && cached && ns.user.id !== cached.user.id)) return location.reload();
    if (ns) refreshBalance(ns.user.balance);
  });
  activated.then(() => { startStatusPolling(); if (page !== "admin") track(); });
  if (shell) setupSpa();                           // pasang sebelum init halaman agar timer/listener halaman pertama ikut terpantau
  playFirstEnter();                                // dibuka dari menu situs → halaman muncul dari bawah
  try { await PAGES[page]?.(); }
  catch (e) { console.error(e); toastError(e); }
  observeReveal();
  if (s && page !== "admin") activated.then(() => startBalancePolling());
  (window.requestIdleCallback || setTimeout)(() => [...NAV, ...BOTTOM].forEach((n) => n.href && prefetch(n.href)));
}
/** Kerangka abu-abu di area konten selama modul halaman dimuat (diganti otomatis oleh isi halaman). */
function mainPlaceholder() {
  const m = $("#main");
  if (!m || m.children.length) return;
  m.innerHTML = `<div class="page-skel" aria-hidden="true"><div class="skeleton" style="height:28px;width:45%;border-radius:8px"></div>
    <div class="page-skel-grid">${'<div class="skeleton" style="height:96px;border-radius:14px"></div>'.repeat(4)}</div>
    <div class="skeleton" style="height:180px;border-radius:14px"></div></div>`;
}
function toLogin() { location.replace("login.html?next=" + encodeURIComponent(location.pathname.split("/").pop() + location.search)); }

/* Saldo real-time: perbarui semua [data-balance] berkala & saat tab aktif kembali */
let balTimer = null;
export function startBalancePolling(ms = 15000) {
  if (balTimer) return;
  const tick = async () => {
    if (document.hidden) return;
    try { const { data } = await get("/api/me/balance"); refreshBalance(data.balance); window.dispatchEvent(new CustomEvent("ayaka:balance", { detail: data })); } catch {}
  };
  balTimer = appInterval(tick, ms);
  appDocOn("visibilitychange", () => { if (!document.hidden) tick(); });
}

export function loadChartJs() {
  if (window.Chart) return Promise.resolve(window.Chart);
  return new Promise((res, rej) => {
    const sc = document.createElement("script");
    sc.src = "js/vendor/chart.umd.min.js"; // Chart.js 4.4.4 (MIT), di-host sendiri
    sc.onload = () => res(window.Chart); sc.onerror = () => rej(new Error("Chart.js gagal dimuat"));
    document.head.appendChild(sc);
  });
}
export function chartTheme() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(n).trim();
  const T = { text: v("--text"), muted: v("--muted"), border: v("--border-strong") || v("--border"), grid: v("--border"), card: v("--card"),
    faint: v("--faint"), ok: v("--ok"), warn: v("--warn"), bad: v("--bad") };
  T.fill = `color-mix(in srgb, ${T.text} 10%, transparent)`;
  T.options = ({ stacked = false, money = false, legend = true } = {}) => ({
    responsive: true, maintainAspectRatio: false, animation: { duration: 300 }, interaction: { mode: "index", intersect: false },
    plugins: { legend: { display: legend, labels: { color: T.muted, boxWidth: 10, boxHeight: 10, usePointStyle: true, font: { family: "Geist, Inter, sans-serif" } } },
      tooltip: { callbacks: money ? { label: (c) => `${c.dataset.label}: ${rupiah(c.parsed.y)}` } : {} } },
    scales: { x: { stacked, ticks: { color: T.muted, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 }, grid: { display: false }, border: { color: T.grid } },
      y: { stacked, beginAtZero: true, ticks: { color: T.muted, precision: 0, callback: money ? (x) => (x >= 1000 ? "Rp" + (x / 1000).toLocaleString("id-ID") + "rb" : "Rp" + x) : undefined }, grid: { color: T.grid }, border: { display: false } } },
  });
  return T;
}

boot();
