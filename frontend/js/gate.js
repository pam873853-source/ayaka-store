// Verifikasi Cloudflare Turnstile (gerbang awal + form login) dan pop-up saluran WhatsApp.
import { API_BASE } from "./config.js";

const WA_PATH = "M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z";
export const GH_PATH = "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12";
export const googleIcon = (s = 18) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><path fill="#4285F4" d="M23.52 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.47a5.53 5.53 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.57-5.17 3.57-8.82Z"/><path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.95-2.91l-3.88-3c-1.08.72-2.45 1.15-4.07 1.15-3.13 0-5.78-2.11-6.73-4.95H1.27v3.1A12 12 0 0 0 12 24Z"/><path fill="#FBBC05" d="M5.27 14.29A7.2 7.2 0 0 1 4.89 12c0-.8.14-1.57.38-2.29V6.6h-4A12 12 0 0 0 0 12c0 1.94.46 3.77 1.27 5.4l4-3.11Z"/><path fill="#EA4335" d="M12 4.77c1.76 0 3.35.61 4.6 1.8l3.44-3.44A11.5 11.5 0 0 0 12 0 12 12 0 0 0 1.27 6.6l4 3.11C6.22 6.87 8.87 4.77 12 4.77Z"/></svg>`;
export const githubIcon = (s = 18) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="currentColor" aria-hidden="true"><path d="${GH_PATH}"/></svg>`;

let cfgPromise = null;
const CFG_KEY = "ayaka_cfg";
const CFG_TTL = 6 * 60 * 60 * 1000;   // cache lintas tab 6 jam (cookie verifikasi berlaku 12 jam)
function saveCfg(d) {
  try { sessionStorage.setItem(CFG_KEY, JSON.stringify(d)); localStorage.setItem(CFG_KEY, JSON.stringify({ at: Date.now(), d })); } catch {}
}
function readCfg() {
  try {
    const ss = JSON.parse(sessionStorage.getItem(CFG_KEY) || "null"); if (ss) return ss;
    const ls = JSON.parse(localStorage.getItem(CFG_KEY) || "null");
    if (ls && Date.now() - ls.at < CFG_TTL) return ls.d;
  } catch {}
  return null;
}
function fetchConfig() {
  return fetch(API_BASE + "/api/public/config", { credentials: "include", headers: { Accept: "application/json" } })
    .then((r) => r.json()).then((j) => { const d = j.success ? j.data : {}; if (j.success) saveCfg(d); return d; })
    .catch(() => ({}));
}
/** Konfigurasi publik. Memakai cache (instan, termasuk tab baru) lalu diperbarui di latar belakang. */
export function publicConfig(force = false) {
  if (!cfgPromise || force) {
    const cached = force ? null : readCfg();
    const fresh = fetchConfig();
    cfgPromise = cached ? Promise.resolve(cached) : fresh;
  }
  return cfgPromise;
}
function markVerified() {
  const c = readCfg(); if (c) { c.human_verified = true; saveCfg(c); cfgPromise = Promise.resolve(c); }
}

let tsScript = null;
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!tsScript) {
    tsScript = new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true; s.defer = true;
      s.onload = () => res(window.turnstile);
      s.onerror = () => { tsScript = null; rej(new Error("Skrip Cloudflare Turnstile gagal dimuat")); };
      document.head.appendChild(s);
    });
  }
  return tsScript;
}

function themeName() { return document.documentElement.dataset.theme === "light" ? "light" : "dark"; }

/** Render widget Turnstile di container. Mengembalikan kontrol {token(), reset(), ready}. */
export async function turnstileWidget(container, { action = "login", onToken } = {}) {
  const cfg = await publicConfig();
  if (!cfg.turnstile?.enabled) return { enabled: false, token: () => null, reset() {} };
  let tok = null, id = null;
  container.hidden = false;
  container.classList.add("ts-box");
  try {
    const ts = await loadTurnstile();
    id = ts.render(container, {
      sitekey: cfg.turnstile.site_key, action, theme: themeName(), language: "id",
      callback: (t) => { tok = t; onToken?.(t); },
      "expired-callback": () => { tok = null; },
      "error-callback": () => { tok = null; },
    });
  } catch (e) {
    container.innerHTML = '<p class="field-error">Verifikasi Cloudflare gagal dimuat. Periksa koneksi lalu muat ulang halaman.</p>';
  }
  return { enabled: true, token: () => tok, reset() { tok = null; try { window.turnstile?.reset(id); } catch {} } };
}

/* ---------------------------------------------------------- gerbang awal */
let gatePromise = null;
export function ensureHuman(force = false) {
  if (gatePromise && !force) return gatePromise;
  gatePromise = (async () => {
    const c0 = force ? null : readCfg();
    if (!c0 || (c0.turnstile?.enabled && !c0.human_verified)) loadTurnstile().catch(() => {});  // muat paralel
    const cfg = await publicConfig(force);
    if (!cfg.turnstile?.enabled || (cfg.human_verified && !force)) return true;
    return showGate(cfg);
  })();
  return gatePromise;
}

function showGate(cfg) {
  return new Promise((resolve) => {
    document.documentElement.classList.add("gate-lock");
    const el = document.createElement("div");
    el.className = "hv-gate";
    el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-labelledby", "hv-title");
    el.innerHTML = `<div class="hv-card">
        <div class="hv-brand"><span class="brand-mark"><img src="/assets/brand/ayaka-64.png" alt="" width="30" height="30" decoding="async"></span><strong>AYAKA STORE</strong></div>
        <h1 id="hv-title">Verifikasi keamanan</h1>
        <p class="muted">Kami perlu memastikan Anda bukan bot sebelum membuka website. Proses ini biasanya selesai otomatis dalam beberapa detik.</p>
        <div class="hv-widget" data-hv-widget></div>
        <p class="hv-status muted" data-hv-status aria-live="polite">Memuat verifikasi Cloudflare...</p>
        <p class="faint hv-foot">Dilindungi Cloudflare Turnstile</p>
      </div>`;
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add("open"));
    const status = el.querySelector("[data-hv-status]");
    const done = () => {
      status.textContent = "Verifikasi berhasil. Membuka website...";
      el.classList.add("closing"); el.classList.remove("open");
      markVerified();
      setTimeout(() => { el.remove(); document.documentElement.classList.remove("gate-lock"); resolve(true); }, 420);
    };
    loadTurnstile().then((ts) => {
      status.textContent = "Selesaikan verifikasi di atas.";
      const id = ts.render(el.querySelector("[data-hv-widget]"), {
        sitekey: cfg.turnstile.site_key, action: "gate", theme: themeName(), language: "id",
        callback: async (token) => {
          status.textContent = "Memeriksa...";
          try {
            const r = await fetch(API_BASE + "/api/human/verify", { method: "POST", credentials: "include",
              headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ token }) });
            const j = await r.json();
            if (j.success) return done();
            status.textContent = j.error?.message || "Verifikasi gagal, silakan coba lagi.";
          } catch { status.textContent = "Tidak dapat terhubung ke server. Coba lagi."; }
          try { ts.reset(id); } catch {}
        },
        "error-callback": () => { status.textContent = "Verifikasi gagal. Muat ulang halaman bila berulang."; },
        "expired-callback": () => { status.textContent = "Verifikasi kedaluwarsa, ulangi."; },
      });
    }).catch(() => { status.textContent = "Skrip Cloudflare gagal dimuat. Periksa koneksi lalu muat ulang halaman."; });
  });
}

/* ------------------------------------------------- pop-up saluran WhatsApp */
const WA_SKIP = "ayaka_wa_hide_until", WA_SEEN = "ayaka_wa_seen";
const WA_SKIP_MS = 24 * 60 * 60 * 1000;   // "Jangan tampilkan lagi" berlaku 24 jam
export const ADMIN_WA = "https://wa.me/6282339430604";
const DEFAULT_CHANNEL = { enabled: true, url: "https://whatsapp.com/channel/0029VbEbK4dHgZWWJmXFP52o",
  title: "Gabung Saluran WhatsApp AYAKA STORE",
  message: "Dapatkan info produk baru, promo, dan pengumuman layanan lebih cepat langsung dari WhatsApp." };
const ADMIN_ONLY = { url: ADMIN_WA, admin_only: true, title: "Butuh bantuan?",
  message: "Hubungi admin AYAKA STORE lewat WhatsApp untuk pertanyaan produk, kendala pesanan, atau top up saldo." };

/** True bila halaman ini dibuka langsung (link luar, ketik URL, reload) — bukan pindah halaman di dalam situs. */
function isEntryVisit() {
  try {
    const nav = performance.getEntriesByType?.("navigation")?.[0];
    if (nav?.type === "reload") return true;
    if (!document.referrer) return true;
    return new URL(document.referrer).origin !== location.origin;
  } catch { return true; }
}

let waStarted = false;
export async function maybeWhatsappPopup() {
  if (waStarted) return; waStarted = true;
  try {
    // Lewati hanya bila pengguna memilih "Jangan tampilkan lagi" dalam 24 jam terakhir.
    const until = Number(localStorage.getItem(WA_SKIP) || 0);
    if (until && Date.now() < until) return;
    localStorage.removeItem("ayaka_wa_hide");   // bersihkan kunci lama (sembunyi permanen)
    // Tampil setiap kali website dibuka; navigasi antarhalaman di tab yang sama tidak memunculkan ulang.
    if (sessionStorage.getItem(WA_SEEN) && !isEntryVisit()) return;
  } catch {}
  // Konfigurasi dengan batas waktu agar pop-up tetap muncul walau API lambat/gagal.
  const cfg = await Promise.race([publicConfig().catch(() => ({})), new Promise((r) => setTimeout(() => r({}), 2500))]);
  const ch = cfg && "whatsapp_channel" in cfg ? cfg.whatsapp_channel : DEFAULT_CHANNEL;
  // Bila saluran nonaktif, pop-up tetap tampil berisi kontak WhatsApp admin.
  const wa = ch?.enabled !== false && ch?.url ? { ...DEFAULT_CHANNEL, ...ch } : ADMIN_ONLY;
  const show = () => { if (!document.querySelector(".hv-gate")) openWhatsapp(wa); else setTimeout(show, 500); };
  setTimeout(show, 700);
}

function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

function openWhatsapp(wa) {
  if (document.querySelector(".wa-pop")) return;
  const prevFocus = document.activeElement;
  const el = document.createElement("div");
  el.className = "wa-pop";
  el.innerHTML = `<div class="wa-card" role="dialog" aria-modal="true" aria-labelledby="wa-title" aria-describedby="wa-msg">
      <button class="btn btn-ghost btn-icon btn-sm wa-x" type="button" data-wa-close aria-label="Tutup">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
      <div class="wa-icon"><svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor" aria-hidden="true"><path d="${WA_PATH}"/></svg></div>
      <h2 id="wa-title">${esc(wa.title)}</h2>
      <p id="wa-msg" class="muted">${esc(wa.message)}</p>
      <div class="wa-actions">
        ${wa.admin_only ? `<a class="btn btn-primary wa-join" href="${ADMIN_WA}" target="_blank" rel="noopener noreferrer" data-wa-join>Chat Admin di WhatsApp</a>` : `<a class="btn btn-primary wa-join" href="${esc(wa.url)}" target="_blank" rel="noopener noreferrer" data-wa-join>Gabung Saluran</a>`}
        <button class="btn btn-ghost" type="button" data-wa-close>Nanti saja</button>
      </div>
      ${wa.admin_only ? "" : `<a class="wa-admin" href="${ADMIN_WA}" target="_blank" rel="noopener noreferrer" data-wa-admin>
        <span class="wa-admin-ic"><svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="${WA_PATH}"/></svg></span>
        <span><strong>Chat Admin</strong><small>+62 823-3943-0604 · bantuan & pesanan</small></span>
        <svg class="arr" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg></a>`}
      <label class="wa-skip"><input type="checkbox" data-wa-skip> Jangan tampilkan lagi hari ini</label>
    </div>`;
  document.body.appendChild(el);
  try { sessionStorage.setItem(WA_SEEN, "1"); } catch {}
  // dua frame agar transisi awal selalu berjalan mulus
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("open")));
  el.querySelector("[data-wa-join]").focus({ preventScroll: true });
  const close = () => {
    try {
      sessionStorage.setItem(WA_SEEN, "1");
      if (el.querySelector("[data-wa-skip]").checked) localStorage.setItem(WA_SKIP, String(Date.now() + WA_SKIP_MS));
    } catch {}
    el.classList.remove("open"); el.classList.add("closing");
    document.removeEventListener("keydown", onKey);
    setTimeout(() => { el.remove(); prevFocus?.focus?.({ preventScroll: true }); }, 360);
  };
  const onKey = (e) => {
    if (e.key === "Escape") close();
    if (e.key === "Tab") { // jebakan fokus sederhana
      const f = [...el.querySelectorAll("a,button,input")]; const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    }
  };
  document.addEventListener("keydown", onKey);
  el.addEventListener("click", (e) => { if (e.target === el || e.target.closest("[data-wa-close]")) close(); });
  el.querySelector("[data-wa-join]").addEventListener("click", () => setTimeout(close, 150));
}
