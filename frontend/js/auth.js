// Sesi pengguna: login, register, logout, pengecekan sesi ke backend, proteksi halaman.
import { api, doRefresh, post, setCsrf, ApiError } from "./api.js";

let session = null;        // { user, settings }
let loaded = false;

const SS_KEY = "ayaka_sess";
function store(v) { try { if (v) sessionStorage.setItem(SS_KEY, JSON.stringify(v)); else sessionStorage.setItem(SS_KEY, "null"); } catch {} }
/** Sesi tersimpan dari halaman sebelumnya (tab yang sama) agar halaman bisa langsung dirender.
 *  Mengembalikan undefined bila belum ada cache. Selalu divalidasi ulang oleh loadSession(). */
export function peekSession() {
  try { const raw = sessionStorage.getItem(SS_KEY); if (raw === null) return undefined; const v = JSON.parse(raw); if (v) { session = v; setCsrf(v.csrf_token); } return v; }
  catch { return undefined; }
}

export function currentSession() { return session; }
export function isAdmin() { return !!session?.user?.roles?.includes("admin"); }

export async function loadSession(force = false) {
  if (loaded && !force) return session;
  try {
    const { data } = await api("/api/auth/me");
    setCsrf(data.csrf_token); session = data;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      // refresh token dibagi dengan klien API agar tidak terjadi dua rotasi bersamaan
      try { if (!(await doRefresh())) throw 0; const { data } = await api("/api/auth/me"); setCsrf(data.csrf_token); session = data; }
      catch { session = null; }
    } else if (e instanceof ApiError && e.code === "NETWORK_ERROR") { session = null; }
    else session = null;
  }
  loaded = true; store(session);
  window.dispatchEvent(new CustomEvent("ayaka:session", { detail: session }));
  return session;
}

function applyPayload(data) {
  setCsrf(data.csrf_token); session = data; loaded = true; store(session);
  window.dispatchEvent(new CustomEvent("ayaka:session", { detail: session }));
  return session;
}

export async function login(loginId, password, turnstile_token = null, opts = {}) {
  const body = { login: loginId, password, turnstile_token };
  if (opts.stash) body.stash_current = true;   // simpan sesi pelanggan saat masuk ke panel admin
  return applyPayload((await post("/api/auth/login", body)).data);
}
export async function register(payload) { return applyPayload((await post("/api/auth/register", payload)).data); }
export async function changePassword(current_password, new_password) {
  return applyPayload((await post("/api/auth/change-password", { current_password, new_password })).data);
}

export async function logout(redirect = "index.html", opts = {}) {
  if (opts.restore) {
    // Keluar dari mode admin: pulihkan sesi pelanggan sebelumnya bila ada
    try {
      const r = await post("/api/auth/logout?restore=1");
      if (r?.data?.restored) { applyPayload(r.data); location.href = opts.restoreTo || "dashboard.html"; return; }
    } catch { /* abaikan */ }
    session = null; loaded = true; store(null);
    try { localStorage.removeItem("ayaka_theme_user"); } catch {}
    location.href = redirect; return;
  }
  try { await post("/api/auth/logout"); } catch { /* abaikan */ }
  session = null; loaded = true; store(null);
  try { localStorage.removeItem("ayaka_theme_user"); } catch {}
  location.href = redirect;
}

/** Wajib login: periksa sesi ke backend; arahkan ke login bila tidak valid. */
export async function requireAuth() {
  const s = await loadSession();
  if (!s) {
    const next = encodeURIComponent(location.pathname.split("/").pop() + location.search);
    location.replace("login.html?next=" + next);
    return new Promise(() => {});
  }
  return s;
}

export function updateSessionUser(patch) {
  if (!session) return;
  Object.assign(session.user, patch); store(session);
  window.dispatchEvent(new CustomEvent("ayaka:session", { detail: session }));
}
