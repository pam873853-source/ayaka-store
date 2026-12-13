// Klien REST API: fetch + cookie HttpOnly + CSRF double-submit + auto refresh token.
import { API_BASE } from "./config.js";

let csrfToken = null;
let refreshing = null;

export class ApiError extends Error {
  constructor(code, message, status, details) {
    super(message); this.code = code; this.status = status; this.details = details;
  }
}

export function setCsrf(token) { if (token) csrfToken = token; }

function cookie(name) {
  const m = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
  return m ? decodeURIComponent(m[1]) : null;
}

/** Resolve saat halaman benar-benar dibuka (bukan sedang di-prerender browser). */
export const activated = document.prerendering
  ? new Promise((r) => document.addEventListener("prerenderingchange", () => r(), { once: true }))
  : Promise.resolve();

export async function doRefresh() {
  // Halaman prerender tidak boleh merotasi refresh token (bisa bentrok dengan tab aktif).
  if (document.prerendering) await activated;
  if (!refreshing) {
    refreshing = fetch(API_BASE + "/api/auth/refresh", { method: "POST", credentials: "include", headers: { Accept: "application/json" } })
      .then(async (r) => { const j = await r.json().catch(() => ({})); if (j.success) setCsrf(j.data.csrf_token); return !!j.success; })
      .catch(() => false)
      .finally(() => setTimeout(() => (refreshing = null), 0));
  }
  return refreshing;
}

export async function api(path, { method = "GET", body, form, retry = true, signal } = {}) {
  const headers = { Accept: "application/json" };
  const opts = { method, headers, credentials: "include", signal };
  if (form) opts.body = form;
  else if (body !== undefined) { headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
  if (method !== "GET") headers["X-CSRF-Token"] = csrfToken || cookie("ayaka_csrf") || "";

  let res;
  try { res = await fetch(API_BASE + path, opts); }
  catch (e) { if (e.name === "AbortError") throw e; throw new ApiError("NETWORK_ERROR", "Tidak dapat terhubung ke server. Periksa koneksi Anda.", 0); }

  let json = null;
  try { json = await res.json(); } catch { /* bukan JSON */ }

  if (res.status === 401 && retry && !path.startsWith("/api/auth/")) {
    if (await doRefresh()) return api(path, { method, body, form, retry: false, signal });
  }
  if (res.status === 403 && json?.error?.code === "HUMAN_VERIFICATION_REQUIRED" && retry) {
    const { ensureHuman } = await import("./gate.js");
    await ensureHuman(true);
    return api(path, { method, body, form, retry: false, signal });
  }
  if (res.status === 503 && json?.error?.code === "MAINTENANCE") {
    window.dispatchEvent(new CustomEvent("ayaka:maintenance"));
  }
  if (!json || json.success !== true) {
    const err = json?.error || {};
    throw new ApiError(err.code || "HTTP_" + res.status, err.message || "Permintaan gagal", res.status, err.details);
  }
  return { data: json.data, meta: json.meta };
}

export const get = (p, o) => api(p, { ...o, method: "GET" });
export const post = (p, body, o) => api(p, { ...o, method: "POST", body });
export const patch = (p, body, o) => api(p, { ...o, method: "PATCH", body });
export const del = (p, o) => api(p, { ...o, method: "DELETE" });
export const upload = (p, file, field = "file") => { const f = new FormData(); f.append(field, file); return api(p, { method: "POST", form: f }); };
