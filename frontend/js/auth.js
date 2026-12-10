// Sesi pengguna: login, register, logout, pengecekan sesi ke backend, proteksi halaman.
import { api, post, setCsrf, ApiError } from "./api.js";

let session = null;        // { user, settings }
let loaded = false;

export function currentSession() { return session; }
export function isAdmin() { return !!session?.user?.roles?.includes("admin"); }

export async function loadSession(force = false) {
  if (loaded && !force) return session;
  try {
    const { data } = await api("/api/auth/me");
    setCsrf(data.csrf_token); session = data;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      try { const { data } = await post("/api/auth/refresh"); setCsrf(data.csrf_token); session = data; }
      catch { session = null; }
    } else if (e instanceof ApiError && e.code === "NETWORK_ERROR") { session = null; }
    else session = null;
  }
  loaded = true;
  window.dispatchEvent(new CustomEvent("ayaka:session", { detail: session }));
  return session;
}

function applyPayload(data) {
  setCsrf(data.csrf_token); session = data; loaded = true;
  window.dispatchEvent(new CustomEvent("ayaka:session", { detail: session }));
  return session;
}

export async function login(loginId, password, turnstile_token = null) { return applyPayload((await post("/api/auth/login", { login: loginId, password, turnstile_token })).data); }
export async function register(payload) { return applyPayload((await post("/api/auth/register", payload)).data); }
export async function changePassword(current_password, new_password) {
  return applyPayload((await post("/api/auth/change-password", { current_password, new_password })).data);
}

export async function logout(redirect = "index.html") {
  try { await post("/api/auth/logout"); } catch { /* abaikan */ }
  session = null; loaded = true;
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
  Object.assign(session.user, patch);
  window.dispatchEvent(new CustomEvent("ayaka:session", { detail: session }));
}
