// Panel Admin AYAKA STORE — terpisah dari halaman pelanggan, seluruh aksi diverifikasi RBAC di backend.
import { get, patch, post, del, upload } from "./api.js";
import { POLL_STATS_MS } from "./config.js";
import { changePassword, currentSession, isAdmin, login, logout } from "./auth.js";
import { goBack, $, $$, ago, avatar, badge, brand, chartTheme, confirmDialog, copyText, dt, emptyState, esc, icon, loadChartJs, logo,
         modal, num, observeReveal, rupiah, setLoading, showFieldErrors, smoothScrollNavs, themeSwitcher, toast, toastError } from "./app.js";

const MENU = [
  ["dashboard", "Admin Dashboard", "dashboard"], ["products", "Manage Products", "package"], ["app-premium", "App Premium", "app"],
  ["game-topup", "Game Top Up", "game"], ["smm", "SMM Provider", "smm"], ["nokos", "Nokos · REXYZ", "phone"], ["restock", "Restock", "layers"], ["discounts", "Kode Diskon", "gift"],
  ["orders", "Transactions", "receipt"], ["users", "Users", "users"], ["stats", "Statistics", "chart"],
  ["maintenance", "Maintenance", "wrench"], ["api", "API Management", "key"], ["settings", "Settings", "settings"],
];
const STATUSES = ["AVAILABLE", "COMING_SOON", "OUT_OF_STOCK", "DISABLED"];
const kpi = (l, v, ic, sub = "") => `<div class="card kpi"><span class="kpi-label">${icon(ic)}${esc(l)}</span><span class="kpi-value">${v}</span>${sub ? `<span class="hint">${sub}</span>` : ""}</div>`;
const head = (t, sub, act = "") => `<div class="page-head"><div><h2>${esc(t)}</h2>${sub ? `<p>${esc(sub)}</p>` : ""}</div>${act ? `<div class="row wrap">${act}</div>` : ""}</div>`;
const table = (cols, rows) => `<div class="table-wrap"><table class="table"><thead><tr>${cols.map((c) => `<th${c.startsWith("#") ? ' class="num"' : ""}>${esc(c.replace(/^#/, ""))}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
const statusBadge = (on, a = "AKTIF", b = "NONAKTIF") => `<span class="badge ${on ? "success" : "cancelled"}">${a && on ? a : b}</span>`;
let timers = [], charts = [];
const clearTimers = () => { timers.forEach(clearInterval); timers = []; charts.forEach((c) => c.destroy()); charts = []; };
const every = (fn, ms) => timers.push(setInterval(() => { if (!document.hidden) fn().catch?.(() => {}); }, ms));
const main = () => $("#main");
let routeGen = 0; // naik setiap pindah menu admin

export async function initAdmin() {
  const s = currentSession();
  if (!s || !isAdmin()) return renderLogin(s);
  if (s.user.must_change_password) return renderForceChange();
  renderShell(); route(); addEventListener("hashchange", route);
}

/* ------------------------------------------------------------------ login & ganti password awal */
function authCard(title, sub, form) {
  $("#app").innerHTML = `<div class="auth-wrap"><div class="auth-card"><div class="row-between">${brand(" <span class='badge plain'>Admin</span>")}${themeSwitcher()}</div>
    <div class="card stack"><div><h2 class="h2">${title}</h2><p class="muted">${sub}</p></div>${form}</div><p class="hint" style="text-align:center"><a href="${currentSession() ? "dashboard.html" : "index.html"}" data-back-store>← Kembali ke toko</a></p></div></div>`;
}
function renderLogin(s) {
  authCard("Login Admin", s ? "Akun Anda tidak memiliki akses admin. Masuk dengan akun admin." : "Area terbatas. Semua aktivitas dicatat di audit log.",
    `<form id="al" class="form-grid" novalidate><div class="field"><label for="a-login">Username admin</label><input class="input" id="a-login" name="login" type="text" required autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="mis. OLPI STORE" autofocus><div class="field-error"></div></div>
     <div class="field"><label for="a-pass">Password</label><input class="input" id="a-pass" name="password" type="password" required autocomplete="current-password"><div class="field-error"></div></div>
     <div data-ts hidden></div>
     <button class="btn btn-primary btn-lg btn-block" type="submit">${icon("shield")} Masuk ke panel</button></form>`);
  const tsP = import("./gate.js").then((g) => g.turnstileWidget($("[data-ts]"), { action: "admin_login" }));
  $("#al").addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.target; if (!f.reportValidity()) return;
    const ts = await tsP;
    if (ts.enabled && !ts.token()) { toast("Verifikasi diperlukan", "Selesaikan verifikasi Cloudflare terlebih dahulu.", "error"); return; }
    const b = f.querySelector("button[type=submit]"); setLoading(b, true);
    try {
      const ss = await login(f.login.value.trim(), f.password.value, ts.enabled ? ts.token() : null, { stash: !!s });
      if (!ss.user.roles.includes("admin")) { toast("Akses ditolak", "Akun ini bukan admin.", "error"); setLoading(b, false); return; }
      location.reload();
    } catch (err) { setLoading(b, false); ts.reset(); showFieldErrors(f, err); toastError(err); }
  });
}
function renderForceChange() {
  authCard("Ganti password awal", "Demi keamanan, password bootstrap wajib diganti sebelum panel admin dapat digunakan.",
    `<form id="fc" class="form-grid" novalidate><div class="field"><label for="c1">Password saat ini</label><input class="input" id="c1" name="current_password" type="password" required autocomplete="current-password"><div class="field-error"></div></div>
     <div class="field"><label for="c2">Password baru</label><input class="input" id="c2" name="new_password" type="password" minlength="8" required autocomplete="new-password"><div class="hint">Minimal 8 karakter, kombinasi huruf dan angka. Tidak boleh sama dengan password awal.</div><div class="field-error"></div></div>
     <div class="field"><label for="c3">Ulangi password baru</label><input class="input" id="c3" name="confirm" type="password" minlength="8" required autocomplete="new-password"><div class="field-error"></div></div>
     <button class="btn btn-primary btn-block" type="submit">Simpan & lanjutkan</button><button class="btn btn-ghost btn-block" type="button" data-out>Logout</button></form>`);
  $("[data-out]").addEventListener("click", () => logout("admin.html", { restore: true }));
  $("#fc").addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.target; showFieldErrors(f, null); if (!f.reportValidity()) return;
    if (f.new_password.value !== f.confirm.value) return showFieldErrors(f, { details: [{ field: "confirm", message: "Konfirmasi tidak sama" }] });
    const b = f.querySelector("[type=submit]"); setLoading(b, true);
    try { await changePassword(f.current_password.value, f.new_password.value); toast("Password diperbarui", "", "success"); location.reload(); }
    catch (err) { setLoading(b, false); showFieldErrors(f, err); toastError(err); }
  });
}

/* ------------------------------------------------------------------ shell admin */
function renderShell() {
  const u = currentSession().user;
  $("#app").innerHTML = `<div class="shell admin-shell ${localStorage.getItem("ayaka_asb") === "1" ? "collapsed" : ""}">
    <div class="sb-backdrop" data-sb-close></div>
    <aside class="sidebar" id="admin-sidebar" aria-label="Navigasi admin"><div class="sb-head">${brand("")}<button class="btn btn-ghost btn-icon btn-sm sb-collapse" data-collapse aria-label="Ciutkan sidebar" title="Ciutkan sidebar">${icon("chevronLeft")}</button><button class="btn btn-ghost btn-icon btn-sm sb-close" data-sb-close aria-label="Tutup menu">${icon("x")}</button></div>
      <nav class="sb-nav"><div class="sb-group">Panel Admin</div>${MENU.map(([id, l, ic]) => `<a class="sb-link" href="#${id}" data-menu="${id}" title="${l}">${icon(ic)}<span class="sb-label">${l}</span></a>`).join("")}
        <div class="sb-group">Toko</div><a class="sb-link" href="dashboard.html" title="Ke halaman pelanggan">${icon("home")}<span class="sb-label">Ke halaman pelanggan</span></a><a class="sb-link" href="docs.html" title="Dokumentasi API">${icon("file")}<span class="sb-label">Dokumentasi API</span></a></nav>
      <div class="sb-foot"><div class="sb-status" data-sys-status><span class="dot"></span><span>System Online</span></div>${themeSwitcher()}
        <div class="sb-user">${avatar(u)}<div class="u-meta"><div class="u-name">${esc(u.full_name || u.username)}</div><div class="u-sub">Administrator</div></div></div>
        <button class="sb-link" data-logout title="Logout">${icon("logout")}<span class="sb-label">Logout</span></button></div></aside>
    <div class="main"><header class="topbar admin-topbar"><div class="row tb-left"><button class="btn btn-ghost btn-icon sb-burger" data-sb-open aria-label="Buka menu admin" aria-expanded="false" aria-controls="admin-sidebar">${icon("menu")}</button><h1 id="a-title" class="tb-title">Admin</h1></div>
      <div class="row tb-right"><label class="mt-quick" title="Mode maintenance (real-time)"><span class="mt-quick-label">${icon("wrench")}<span>Maintenance</span><strong data-mt-text>…</strong></span><span class="switch"><input type="checkbox" data-mt-quick aria-label="Mode maintenance" disabled><span></span></span></label></div></header>
      <div class="mt-banner hidden" data-mt-banner>${icon("wrench")}<span>Mode maintenance <strong>AKTIF</strong> — pelanggan dialihkan ke halaman maintenance.</span></div>
      <main class="content" id="main"></main></div></div>`;
  const shellEl = $(".shell"), burger = $("[data-sb-open]");
  const setDrawer = (open) => { shellEl.classList.toggle("sb-open", open); burger.setAttribute("aria-expanded", String(open)); document.documentElement.classList.toggle("sb-lock", open); };
  burger.addEventListener("click", () => setDrawer(true));
  $$("[data-sb-close]").forEach((b) => b.addEventListener("click", () => setDrawer(false)));
  $$(".sidebar .sb-nav a").forEach((a) => a.addEventListener("click", () => setDrawer(false)));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && shellEl.classList.contains("sb-open")) setDrawer(false); });
  matchMedia("(min-width: 900px)").addEventListener?.("change", (e) => { if (e.matches) setDrawer(false); });
  $("[data-collapse]").addEventListener("click", () => { shellEl.classList.toggle("collapsed"); localStorage.setItem("ayaka_asb", shellEl.classList.contains("collapsed") ? "1" : "0"); });
  $("[data-logout]").addEventListener("click", async () => { if (await confirmDialog("Logout", "Keluar dari panel admin?", "Logout")) logout("admin.html", { restore: true }); });
  smoothScrollNavs();
  $("[data-mt-quick]").addEventListener("change", async (e) => {
    const sw = e.currentTarget, on = sw.checked;
    sw.checked = !on;                                   // tampilkan status asli sampai server mengonfirmasi
    await toggleMaintenance(on);
  });
  addEventListener("ayaka:status", (e) => applyMaintenanceUI(e.detail.maintenance));
  // Status maintenance real-time di panel admin: polling cepat + langsung saat tab aktif kembali
  const pollMt = async () => { try { const { data } = await get("/api/status"); applyMaintenanceUI(data.maintenance); } catch {} };
  pollMt(); setInterval(() => { if (!document.hidden) pollMt(); }, 5000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pollMt(); });
}

/* ------------------------------------------------------------------ maintenance real-time (dipakai topbar & halaman Maintenance) */
let mtState = null, mtBusy = false;
function applyMaintenanceUI(m) {
  if (!m || mtBusy) return;
  const changed = mtState && mtState.enabled !== m.enabled;
  mtState = { enabled: !!m.enabled, message: m.message || "" };
  const on = mtState.enabled;
  $$("[data-mt-quick], [data-mt-main]").forEach((sw) => { sw.checked = on; sw.disabled = false; });
  $$("[data-mt-text]").forEach((el) => (el.textContent = on ? "ON" : "OFF"));
  $$(".mt-quick").forEach((el) => el.classList.toggle("on", on));
  $("[data-mt-banner]")?.classList.toggle("hidden", !on);
  $$("[data-mt-state]").forEach((el) => { el.innerHTML = on ? '<span class="badge pending">ON — pelanggan dialihkan</span>' : '<span class="badge success">OFF — toko berjalan normal</span>'; });
  if (changed) window.dispatchEvent(new CustomEvent("ayaka:mt-changed", { detail: mtState }));
}
async function toggleMaintenance(on, message) {
  if (mtBusy) return;
  if (on && !(await confirmDialog("Aktifkan maintenance?", "Pelanggan langsung dialihkan ke halaman maintenance dan transaksi baru ditolak. Admin tetap bisa masuk.", "Aktifkan", true))) return;
  mtBusy = true; $$("[data-mt-quick], [data-mt-main]").forEach((sw) => (sw.disabled = true));
  try {
    const body = { enabled: on }; if (message !== undefined) body.message = message || null;
    const { data } = await post("/api/admin/maintenance", body);
    mtBusy = false; applyMaintenanceUI(data);
    window.dispatchEvent(new CustomEvent("ayaka:mt-changed", { detail: data }));
    toast(`Maintenance ${on ? "ON" : "OFF"}`, on ? "Pelanggan dialihkan ke halaman maintenance." : "Toko kembali normal.", "success");
  } catch (err) { mtBusy = false; if (mtState) applyMaintenanceUI(mtState); toastError(err); }
}
const VIEWS = { dashboard: vDashboard, products: () => vProducts(null), "app-premium": () => vCatalog("app-premium"), "game-topup": () => vCatalog("game-topup"),
  smm: vSmm, nokos: vNokos, restock: vRestock, discounts: vDiscounts, orders: vOrders, users: vUsers, stats: vStats, maintenance: vMaintenance, api: vApi, settings: vSettings };
async function route() {
  const gen = ++routeGen;
  const id = (location.hash.slice(1) || "dashboard").split("?")[0];
  const v = VIEWS[id] ? id : "dashboard";
  clearTimers();
  $$("[data-menu]").forEach((a) => a.classList.toggle("active", a.dataset.menu === v));
  $("#a-title").textContent = MENU.find((m) => m[0] === v)[1];
  main().innerHTML = '<div class="skeleton" style="height:90px;border-radius:14px"></div><div class="skeleton" style="height:320px;border-radius:14px"></div>';
  try { await VIEWS[v](); } catch (e) {
    if (gen !== routeGen) return; // sudah pindah menu: abaikan error dari halaman lama
    if (e.code === "PASSWORD_CHANGE_REQUIRED") return renderForceChange();
    main().innerHTML = emptyState("Gagal memuat", e.message, "alert");
  }
  observeReveal(main());
}

/* ------------------------------------------------------------------ dashboard */
async function vDashboard() {
  const g = routeGen; // pengaman: hasil request lama tidak boleh menimpa halaman lain
  const load = async () => {
    const { data: d } = await get("/api/admin/overview");
    if (g !== routeGen) return;
    main().innerHTML = head("Admin Dashboard", "Data real-time dari database — diperbarui otomatis.", `<a class="btn btn-primary" href="#orders">${icon("receipt")} Kelola transaksi</a>`) +
      `<div class="grid-kpi">${kpi("Pengunjung unik", num(d.visitors), "globe", `${num(d.visitors_today)} hari ini · ${num(d.page_views)} page view`) + kpi("Pengguna terdaftar", num(d.users), "users") +
        kpi("Total transaksi", num(d.orders_total), "receipt") + kpi("Berhasil", num(d.orders_success), "checkCircle") + kpi("Pending / proses", num(d.orders_pending), "clock") +
        kpi("Gagal / batal", num(d.orders_failed), "xCircle") + kpi("Pendapatan", rupiah(d.revenue), "wallet", "Hanya dari transaksi SUCCESS") + kpi("Produk tersedia", num(d.products_available), "package") + kpi("Total stok", num(d.stock_total), "layers")}</div>
       ${d.maintenance.enabled ? `<div class="notice">${icon("wrench")}<span>Mode maintenance aktif. Pelanggan tidak dapat bertransaksi. <a href="#maintenance">Kelola</a></span></div>` : ""}
       <section class="card stack"><div class="row-between"><h3 class="h3">Transaksi terbaru</h3><a class="btn btn-ghost btn-sm" href="#orders">Semua ${icon("arrowRight")}</a></div>
       ${d.recent_orders.length ? table(["No.", "Pelanggan", "Produk", "Status", "#Total", "Waktu"], d.recent_orders.map((o) => `<tr><td class="mono"><a href="#orders" data-order="${esc(o.id)}">${esc(o.order_number)}</a></td><td>@${esc(o.user.username)}</td><td>${esc(o.product.name)}</td><td>${badge(o.status)}</td><td class="num">${rupiah(o.total_amount)}</td><td>${ago(o.created_at)}</td></tr>`)) : emptyState("Belum ada transaksi", "", "receipt")}</section>`;
    $$("[data-order]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); orderModal(a.dataset.order, load); }));
  };
  await load(); every(load, POLL_STATS_MS);
}

/* ------------------------------------------------------------------ produk */
async function vProducts(cat) {
  const g = routeGen; // pengaman: hasil request lama tidak boleh menimpa halaman lain
  const title = cat === "app-premium" ? "App Premium" : cat === "game-topup" ? "Game Top Up" : "Manage Products";
  const load = async () => {
    const { data } = await get("/api/admin/products" + (cat ? `?category=${cat}` : ""));
    if (g !== routeGen) return;
    main().innerHTML = head(title, "Kelola produk, status, logo, paket, dan harga.",
      `<button class="btn btn-primary" data-new>${icon("plus")} Produk baru</button>`) +
      `<div class="notice">${icon("info")}<span>Cara membuka produk COMING SOON: klik <strong>Harga</strong> → tambah paket beserta harganya${cat === "game-topup" ? " (mis. 86 Diamonds — Rp20.000)" : " (mis. 1 Bulan — Rp25.000) dan isi stok bila \"Lacak stok\" aktif"} → klik <strong>Buka</strong>. Klik <strong>Coming Soon</strong> untuk menutupnya lagi. Produk tidak bisa dibuka tanpa harga.</span></div>
      <section class="card">${data.length ? table(["Produk", "Kategori", "Status", "Paket", "#Harga mulai", "#Stok", ""], data.map((p) => `<tr><td><span class="row">${logo(p, "sm")}<span><strong>${esc(p.name)}</strong><br><small class="faint mono">${esc(p.slug)}</small></span></span></td><td>${esc(p.category.name)}</td>
        <td><select class="select" style="height:34px;min-width:150px" data-status="${esc(p.id)}" aria-label="Status ${esc(p.name)}">${STATUSES.map((s) => `<option ${s === p.status ? "selected" : ""}>${s}</option>`).join("")}</select></td>
        <td>${num(p.packages.length)}</td><td class="num">${p.price_from != null ? rupiah(p.price_from) : '<span class="faint">Belum diatur</span>'}</td><td class="num">${p.track_stock ? num(p.stock_total) : "—"}</td>
        <td class="row" style="gap:.3rem;flex-wrap:nowrap"><button class="btn btn-sm" data-edit="${esc(p.id)}">${icon("edit")} Harga</button>
          ${p.slug === "smm-indosmm" ? "" : p.status !== "AVAILABLE" ? `<button class="btn btn-sm btn-primary" data-activate="${esc(p.id)}">Buka</button>` : `<button class="btn btn-sm" data-soon="${esc(p.id)}">Coming Soon</button>`}</td></tr>`)) : emptyState("Belum ada produk", "", "package")}</section>`;
    $$("[data-status]").forEach((s) => s.addEventListener("change", async () => {
      try { await patch(`/api/admin/products/${s.dataset.status}`, { status: s.value }); toast("Status diperbarui", s.value, "success"); }
      catch (e) { toastError(e); load(); }
    }));
    $$("[data-edit]").forEach((b) => b.addEventListener("click", () => productModal(data.find((p) => p.id === b.dataset.edit), load)));
    $$("[data-activate]").forEach((b) => b.addEventListener("click", async () => {
      const p = data.find((x) => x.id === b.dataset.activate);
      if (!p.packages.some((k) => k.is_active)) { toast("Atur harga dulu", `Tambahkan paket & harga untuk ${p.name}, lalu aktifkan.`, "error"); productModal(p, load, null, true); return; }
      setLoading(b, true);
      try { await patch(`/api/admin/products/${p.id}`, { status: "AVAILABLE" }); toast(`${p.name} sekarang AVAILABLE`, "Produk bisa dibeli pelanggan.", "success"); load(); }
      catch (e) { setLoading(b, false); toastError(e); }
    }));
    $$("[data-soon]").forEach((b) => b.addEventListener("click", async () => {
      setLoading(b, true);
      try { await patch(`/api/admin/products/${b.dataset.soon}`, { status: "COMING_SOON" }); toast("Status: COMING SOON", "", "success"); load(); }
      catch (e) { setLoading(b, false); toastError(e); }
    }));
    $("[data-new]").addEventListener("click", () => productModal(null, load, cat));
  };
  await load(); every(async () => { if (!$(".modal-backdrop") && !main().contains(document.activeElement)) await load(); }, POLL_STATS_MS);
}

/* ------------------------------------------------------------------ App Premium & Game Top Up: harga, stok, Coming Soon (real-time) */
/* Ubah teks tempelan menjadi daftar akun. Mendukung:
   - baris bergantian: "email" lalu "https://link-generator"
   - baris bergantian: "email" lalu "sandi" (mis. PopVPN) — baris sandi TIDAK dihitung sebagai akun baru
   - satu baris: "email | sandi | https://link", "email sandi", "email:sandi", "email | https://link"
   - berlabel: "Email: ..." / "Password: ..." / "Sandi: ..." / "Pass: ..." */
// Email "asli": domain berlabel huruf/angka & TLD minimal 2 huruf. Sandi seperti "GTnnkhvB2r@5A.a" TIDAK lolos.
const ACC_EMAIL_RE = /^[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;
const ACC_URL_RE = /^https?:\/\//i;
const ACC_PASS_LABEL = /^(?:password|passwd|pass|pw|pwd|sandi|kata\s*sandi)\s*[:=]\s*/i;
const ACC_USER_LABEL = /^(?:email|e-mail|akun|account|user(?:name)?|login)\s*[:=]\s*/i;
function parseAccounts(text) {
  const items = [];
  const last = () => items[items.length - 1];
  for (const raw of String(text || "").split(/\r?\n/)) {
    let line = raw.trim(); if (!line) continue;
    // baris berlabel sandi → sandi untuk akun sebelumnya
    if (ACC_PASS_LABEL.test(line)) {
      const pw = line.replace(ACC_PASS_LABEL, "").trim(), l = last();
      if (pw && l && !l.bad && !l.password) l.password = pw;
      else if (pw) items.push({ account: "", generator_url: null, password: pw, bad: true });
      continue;
    }
    const labeledUser = ACC_USER_LABEL.test(line);
    line = line.replace(ACC_USER_LABEL, "").trim(); if (!line) continue;
    const parts = line.split(/\s*\|\s*|\s+/).filter(Boolean);
    const url = parts.find((x) => ACC_URL_RE.test(x)) || null;
    let rest = parts.filter((x) => x !== url);
    // format "email:sandi"
    if (rest.length === 1 && !ACC_EMAIL_RE.test(rest[0])) {
      const m = rest[0].match(/^([A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}):(.+)$/);
      if (m) rest = [m[1], m[2]];
    }
    const emailIdx = rest.findIndex((x) => ACC_EMAIL_RE.test(x));
    if (emailIdx >= 0 || labeledUser || (rest.length > 1)) {
      // baris akun baru: token pertama (atau email) = akun, sisanya = sandi
      const i = emailIdx >= 0 ? emailIdx : 0;
      const account = rest[i], password = rest.filter((_, j) => j !== i).join(" ").trim() || null;
      items.push({ account, generator_url: url, password });
      continue;
    }
    if (!rest.length && url) { // hanya link generator → milik akun sebelumnya
      const l = last();
      if (l && !l.bad && !l.generator_url) l.generator_url = url; else items.push({ account: "", generator_url: url, bad: true });
      continue;
    }
    // satu token tanpa "@": sandi untuk akun sebelumnya bila belum punya sandi, selain itu akun (username) baru
    const tok = rest[0], l = last();
    if (l && !l.bad && !l.password) { l.password = tok; if (url && !l.generator_url) l.generator_url = url; }
    else items.push({ account: tok, generator_url: url, password: null });
  }
  // akun yang sama ditempel dua kali hanya dihitung sekali (lengkapi sandi/link dari salinan berikutnya)
  const seen = new Map(), out = [];
  for (const it of items) {
    if (it.bad) { out.push(it); continue; }
    const key = it.account.toLowerCase(), prev = seen.get(key);
    if (prev) { prev.password ||= it.password; prev.generator_url ||= it.generator_url; continue; }
    seen.set(key, it); out.push(it);
  }
  return out;
}

function accountsModal(p, k, onChange) {
  const m = modal({ title: `Stok akun — ${p.name} · ${k.name}`, wide: true, body: `<div class="stack">
      <p class="hint" style="margin:0">Setiap akun = 1 stok. Saat ada yang beli, akun teratas yang tersedia langsung dikirim ke pembeli beserta link generator email-nya, dan pesanan otomatis <strong>SUCCESS</strong>.</p>
      <form class="stack-sm" data-acc-form novalidate>
        <div class="field"><label>Tempel akun (email lalu sandi / link generator di baris berikutnya, atau <code>email | sandi</code> / <code>email | link</code> per baris)</label>
          <textarea class="textarea" name="bulk" rows="7" spellcheck="false" style="font-family:var(--font-mono,monospace);font-size:.85rem" placeholder="akun1@domain.com&#10;sandiAkun1&#10;akun2@domain.com&#10;https://generator.email/domain.com/akun2"></textarea></div>
        <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:.5rem"><small class="faint" data-acc-preview>0 akun terbaca</small>
          <button class="btn btn-primary" type="submit" data-acc-save>${icon("plus")} Tambah ke stok</button></div>
      </form>
      <div data-acc-list><p class="faint">Memuat…</p></div></div>` });
  const root = m.root, ta = root.querySelector("[name=bulk]"), prev = root.querySelector("[data-acc-preview]");
  ta.addEventListener("input", () => {
    const it = parseAccounts(ta.value), bad = it.filter((x) => x.bad).length, ok = it.length - bad;
    const good = it.filter((x) => !x.bad);
    prev.textContent = `${ok} akun terbaca · ${good.filter((x) => x.password).length} dengan sandi · ${good.filter((x) => x.generator_url).length} dengan link generator${bad ? ` · ${bad} baris tanpa email (diabaikan)` : ""}`;
  });
  const row = (a) => `<div class="acc-item ${a.status === "SOLD" ? "sold" : ""}" style="display:flex;gap:.75rem;align-items:center;justify-content:space-between;padding:.6rem .75rem;border:1px solid var(--border);border-radius:10px;flex-wrap:wrap">
      <div class="stack-sm" style="gap:.15rem;min-width:0;flex:1 1 220px"><strong style="word-break:break-all">${esc(a.account)}</strong>
        ${a.extra ? `<small class="faint" style="word-break:break-all">${esc(a.extra)}</small>` : ""}
        ${a.generator_url ? `<a href="${esc(a.generator_url)}" target="_blank" rel="noopener noreferrer" class="faint" style="word-break:break-all;font-size:.8rem">${esc(a.generator_url)}</a>` : '<small class="faint">Tanpa link generator</small>'}
        ${a.status === "SOLD" ? `<small class="faint">Terjual${a.order_number ? ` · ${esc(a.order_number)}` : ""}${a.sold_at ? ` · ${esc(dt(a.sold_at))}` : ""}</small>` : ""}</div>
      <div class="row" style="gap:.4rem">${a.status === "SOLD" ? '<span class="badge success">Terjual</span>' : '<span class="badge available">Tersedia</span>'}
        ${a.status === "AVAILABLE" ? `<button class="btn btn-sm btn-ghost btn-icon" data-acc-del="${esc(a.id)}" title="Hapus dari stok" aria-label="Hapus">${icon("trash")}</button>` : ""}</div></div>`;
  const loadList = async () => {
    const box = root.querySelector("[data-acc-list]");
    try {
      const { data: d } = await get(`/api/admin/stock/${k.id}/accounts`);
      const extra = d.stock - d.available;
      box.innerHTML = `<div class="row" style="gap:1rem;flex-wrap:wrap;margin-bottom:.6rem"><span><strong>${num(d.available)}</strong> tersedia</span><span><strong>${num(d.sold)}</strong> terjual</span><span class="faint">stok paket: ${num(d.stock)}</span></div>
        ${extra > 0 ? `<div class="notice" style="margin:0 0 .6rem;display:flex;gap:.6rem;align-items:center;flex-wrap:wrap"><span style="flex:1 1 220px">${num(extra)} stok lama tidak punya data akun (pembelian dari stok itu PENDING &amp; dikirim manual).</span><button class="btn btn-sm btn-danger" data-acc-sync>${icon("trash")} Hapus ${num(extra)} stok tanpa akun</button></div>` : ""}
        ${d.items.length ? `<div class="stack-sm">${d.items.map(row).join("")}</div>` : '<p class="faint">Belum ada akun di stok paket ini.</p>'}`;
      box.querySelector("[data-acc-sync]")?.addEventListener("click", async (ev) => {
        const b = ev.currentTarget;
        if (!(await confirmDialog(`Hapus ${extra} stok tanpa akun?`, `Stok paket ini akan menjadi ${d.available}, sama dengan jumlah akun yang tersedia.`, "Hapus", true))) return;
        setLoading(b, true);
        try { const { data: r } = await post(`/api/admin/stock/${k.id}/accounts/sync`, {}); toast("Stok disamakan", `${p.name} · ${k.name}: stok sekarang ${num(r.stock)}`, "success"); await loadList(); onChange?.(); }
        catch (e) { setLoading(b, false); toastError(e); }
      });
      box.querySelectorAll("[data-acc-del]").forEach((b) => b.addEventListener("click", async () => {
        if (!(await confirmDialog("Hapus akun dari stok?", "Akun ini tidak akan dikirim ke pembeli dan stok berkurang 1.", "Hapus", true))) return;
        setLoading(b, true);
        try { await del(`/api/admin/stock/accounts/${b.dataset.accDel}`); toast("Akun dihapus", "", "success"); await loadList(); onChange?.(); }
        catch (e) { setLoading(b, false); toastError(e); }
      }));
    } catch (e) { box.innerHTML = `<p class="faint">Gagal memuat: ${esc(e.message || "error")}</p>`; }
  };
  root.querySelector("[data-acc-form]").addEventListener("submit", async (e) => {
    e.preventDefault();
    const items = parseAccounts(ta.value).filter((x) => !x.bad).map(({ account, generator_url, password }) => ({ account, generator_url, extra: password ? `Password: ${password}` : null }));
    if (!items.length) { toast("Belum ada akun", "Tempel email akun (dan link generator) dulu.", "error"); ta.focus(); return; }
    const b = root.querySelector("[data-acc-save]"); setLoading(b, true);
    try {
      const { data: r } = await post(`/api/admin/stock/${k.id}/accounts`, { items });
      ta.value = ""; ta.dispatchEvent(new Event("input"));
      toast(`${num(r.added)} akun ditambahkan`, `${p.name} · ${k.name}: stok sekarang ${num(r.stock)}`, "success");
      await loadList(); onChange?.();
    } catch (err) { toastError(err); }
    finally { setLoading(b, false); }
  });
  loadList();
}

async function vCatalog(cat) {
  const g = routeGen; // pengaman: hasil request lama tidak boleh menimpa halaman lain
  const isApp = cat === "app-premium";
  const title = isApp ? "App Premium" : "Game Top Up";
  const openForms = new Set();
  let data = [];
  const isBusy = () => !!$(".modal-backdrop") || !!main().querySelector("[data-dirty], .is-loading") ||
    (main().contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName));
  const setStatus = async (p, status, btn) => {
    if (status === "AVAILABLE" && !p.packages.some((k) => k.is_active)) {
      toast("Atur harga dulu", `Tambahkan paket & harga untuk ${p.name}, lalu klik Buka.`, "error");
      openForms.add(p.id); render(); main().querySelector(`[data-addf="${p.id}"] [name=name]`)?.focus(); return;
    }
    setLoading(btn, true);
    try {
      await patch(`/api/admin/products/${p.id}`, { status });
      toast(status === "AVAILABLE" ? `${p.name} dibuka` : `${p.name} jadi Coming Soon`, status === "AVAILABLE" ? "Pelanggan sudah bisa membeli." : "Pelanggan melihat label COMING SOON.", "success");
      await load(true);
    } catch (e) { setLoading(btn, false); toastError(e); }
  };
  const pkgRow = (p, k) => `<div class="pk-row ${k.is_active ? "" : "inactive"}" data-pk="${esc(k.id)}">
      <div class="pk-name"><strong>${esc(k.name)}</strong><small class="faint">${esc(k.duration_label || "")}${k.is_active ? "" : " · nonaktif"}</small></div>
      <div class="pk-price"><span class="pk-rp">Rp</span><input class="input" type="number" min="0" step="1" inputmode="numeric" value="${Math.round(k.price)}" data-orig="${Math.round(k.price)}" data-price-in aria-label="Harga ${esc(k.name)}">
        <button class="btn btn-sm btn-primary hidden" data-price-save>${icon("check")}<span class="hide-xs">Simpan</span></button></div>
      ${p.track_stock ? `<div class="pk-stock"><span class="pk-stock-val ${k.stock > 0 ? "" : "empty"}" title="Stok saat ini">${icon("layers")}<strong>${num(k.stock)}</strong></span>
        <input class="input" type="number" min="1" step="1" inputmode="numeric" placeholder="Jml" data-rs-in aria-label="Jumlah restock ${esc(k.name)}">
        <button class="btn btn-sm" data-rs-btn>${icon("plus")}<span>Restock</span></button>${isApp ? `<button class="btn btn-sm btn-primary" data-acc-btn title="Isi akun premium yang dikirim otomatis ke pembeli">${icon("key")}<span>Akun</span></button>` : ""}</div>` : `<div class="pk-stock"><span class="faint">Tanpa stok</span></div>`}
      <label class="switch" title="Paket aktif"><input type="checkbox" data-pk-on ${k.is_active ? "checked" : ""} aria-label="Aktifkan paket ${esc(k.name)}"><span></span></label></div>`;
  const card = (p) => `<section class="card ap-card" data-p="${esc(p.id)}">
      <div class="ap-head"><div class="row" style="min-width:0">${logo(p, "sm")}<div class="ap-title"><strong>${esc(p.name)}</strong><span class="row" style="gap:.4rem;flex-wrap:wrap">${badge(p.status)}${p.price_from != null ? `<small class="faint">mulai ${rupiah(p.price_from)}</small>` : '<small class="faint">belum ada harga</small>'}${p.track_stock ? `<small class="faint">· stok ${num(p.stock_total)}</small>` : ""}</span></div></div>
        <div class="row ap-actions">${p.status !== "AVAILABLE" ? `<button class="btn btn-sm btn-primary" data-open>${icon("zap")} Buka sekarang</button>` : `<button class="btn btn-sm" data-soon>${icon("clock")} Jadikan Coming Soon</button>`}<button class="btn btn-sm btn-ghost" data-edit title="Kelola detail produk">${icon("settings")}<span class="hide-xs">Detail</span></button></div></div>
      ${p.packages.length ? `<div class="pk-list">${p.packages.map((k) => pkgRow(p, k)).join("")}</div>` : `<p class="hint">Belum ada paket. Tambahkan paket & harga agar produk bisa dibuka.</p>`}
      ${openForms.has(p.id) ? `<form class="inline-form pk-add" data-addf="${esc(p.id)}" novalidate>
        <div class="field"><label>Nama paket</label><input class="input" name="name" required maxlength="120" placeholder="${isApp ? "1 Bulan" : "86 Diamonds"}"></div>
        ${isApp ? `<div class="field"><label>Durasi</label><input class="input" name="duration_label" maxlength="60" placeholder="30 hari"></div>` : ""}
        <div class="field"><label>Harga (Rp)</label><input class="input" name="price" type="number" min="0" step="1" required inputmode="numeric" placeholder="${isApp ? "25000" : "20000"}"></div>
        ${p.track_stock ? `<div class="field"><label>Stok awal</label><input class="input" name="initial_stock" type="number" min="0" value="0" inputmode="numeric"></div>` : ""}
        <button class="btn btn-primary" type="submit">${icon("plus")} Tambah</button><button class="btn btn-ghost" type="button" data-add-cancel>Batal</button></form>`
        : `<button class="btn btn-sm btn-ghost" data-add style="justify-self:start">${icon("plus")} Tambah paket & harga</button>`}</section>`;
  const render = () => {
    const avail = data.filter((p) => p.status === "AVAILABLE").length, soon = data.filter((p) => p.status === "COMING_SOON").length;
    const stock = data.filter((p) => p.track_stock).reduce((t, p) => t + (p.stock_total || 0), 0);
    main().innerHTML = head(title, `Atur harga, ${isApp ? "tambah/restock stok, " : ""}dan buka/tutup Coming Soon. Perubahan langsung tampil di toko.`,
      `<button class="btn" data-bulk="AVAILABLE">${icon("zap")} Buka semua</button><button class="btn" data-bulk="COMING_SOON">${icon("clock")} Coming Soon semua</button><button class="btn btn-primary" data-new>${icon("plus")} Produk baru</button>`) +
      `<div class="ap-summary"><span class="live-dot"><span class="dot"></span>Live</span><span><strong>${num(avail)}</strong> dibuka</span><span><strong>${num(soon)}</strong> coming soon</span>${isApp ? `<span><strong>${num(stock)}</strong> total stok</span>` : ""}<span class="faint">diperbarui ${new Date().toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span></div>
      ${data.length ? `<div class="ap-grid">${data.map(card).join("")}</div>` : emptyState("Belum ada produk", "Klik Produk baru untuk menambahkan.", isApp ? "app" : "game")}`;
    main().querySelectorAll(".reveal").forEach((el) => el.classList.add("in"));
    bind();
  };
  const bind = () => {
    $("[data-new]").addEventListener("click", () => productModal(null, () => load(true), cat));
    $$("[data-bulk]").forEach((b) => b.addEventListener("click", async () => {
      const st = b.dataset.bulk;
      if (!(await confirmDialog(st === "AVAILABLE" ? `Buka semua ${title}?` : `Jadikan semua ${title} Coming Soon?`,
        st === "AVAILABLE" ? "Semua produk yang sudah punya harga akan bisa dibeli pelanggan. Produk tanpa harga dilewati." : "Pelanggan tidak bisa membeli produk di kategori ini sampai dibuka lagi.", "Lanjutkan", st !== "AVAILABLE"))) return;
      setLoading(b, true);
      try {
        const { data: r } = await post("/api/admin/products/bulk-status", { category: cat, status: st });
        toast(`${num(r.updated.length)} produk diperbarui`, r.skipped.length ? `Dilewati (belum ada harga): ${r.skipped.join(", ")}` : "", r.skipped.length ? "info" : "success");
        await load(true);
      } catch (e) { setLoading(b, false); toastError(e); }
    }));
    $$(".ap-card").forEach((el) => {
      const p = data.find((x) => x.id === el.dataset.p);
      el.querySelector("[data-open]")?.addEventListener("click", (e) => setStatus(p, "AVAILABLE", e.currentTarget));
      el.querySelector("[data-soon]")?.addEventListener("click", (e) => setStatus(p, "COMING_SOON", e.currentTarget));
      el.querySelector("[data-edit]").addEventListener("click", () => productModal(p, () => load(true)));
      el.querySelector("[data-add]")?.addEventListener("click", () => { openForms.add(p.id); render(); main().querySelector(`[data-addf="${p.id}"] [name=name]`)?.focus(); });
      el.querySelector("[data-add-cancel]")?.addEventListener("click", () => { openForms.delete(p.id); render(); });
      el.querySelector("[data-addf]")?.addEventListener("submit", async (e) => {
        e.preventDefault(); const fm = e.target; if (!fm.reportValidity()) return; const b = fm.querySelector("[type=submit]"); setLoading(b, true);
        try {
          await post(`/api/admin/products/${p.id}/packages`, { name: fm.name.value.trim(), duration_label: fm.duration_label?.value.trim() || null, price: fm.price.value,
            pricing_mode: "FIXED", min_qty: 1, max_qty: 1, initial_stock: Number(fm.initial_stock?.value || 0) });
          openForms.delete(p.id); toast("Paket ditambahkan", `${fm.name.value.trim()} — ${rupiah(fm.price.value)}`, "success"); await load(true);
        } catch (err) { setLoading(b, false); toastError(err); }
      });
      $$(".pk-row", el).forEach((row) => {
        const k = p.packages.find((x) => x.id === row.dataset.pk);
        const pin = row.querySelector("[data-price-in]"), psave = row.querySelector("[data-price-save]");
        pin.addEventListener("input", () => { const d = pin.value !== pin.dataset.orig && pin.value !== ""; psave.classList.toggle("hidden", !d); d ? pin.setAttribute("data-dirty", "") : pin.removeAttribute("data-dirty"); });
        const savePrice = async () => {
          if (!pin.hasAttribute("data-dirty")) return; setLoading(psave, true);
          try { await patch(`/api/admin/packages/${k.id}`, { price: pin.value }); pin.removeAttribute("data-dirty"); toast("Harga diperbarui", `${p.name} · ${k.name}: ${rupiah(pin.value)}`, "success"); await load(true); }
          catch (err) { setLoading(psave, false); toastError(err); }
        };
        psave.addEventListener("click", savePrice);
        pin.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); savePrice(); } if (e.key === "Escape") { pin.value = pin.dataset.orig; pin.dispatchEvent(new Event("input")); pin.blur(); } });
        const rin = row.querySelector("[data-rs-in]"), rbtn = row.querySelector("[data-rs-btn]");
        rin?.addEventListener("input", () => (rin.value ? rin.setAttribute("data-dirty", "") : rin.removeAttribute("data-dirty")));
        const restock = async () => {
          const qty = Number(rin.value); if (!qty || qty < 1) { toast("Isi jumlah restock", "Minimal 1.", "error"); rin.focus(); return; }
          setLoading(rbtn, true);
          try { const { data: r } = await post(`/api/admin/stock/${k.id}`, { action: "ADD", quantity: qty, note: `Restock cepat ${title}: +${qty}` }); rin.removeAttribute("data-dirty"); toast("Stok ditambah", `${p.name} · ${k.name}: stok sekarang ${num(r.stock)}`, "success"); await load(true); }
          catch (err) { setLoading(rbtn, false); toastError(err); }
        };
        rbtn?.addEventListener("click", restock);
        row.querySelector("[data-acc-btn]")?.addEventListener("click", () => accountsModal(p, k, () => load(true)));
        rin?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); restock(); } });
        row.querySelector("[data-pk-on]").addEventListener("change", async (e) => {
          try { await patch(`/api/admin/packages/${k.id}`, { is_active: e.target.checked }); toast(e.target.checked ? "Paket diaktifkan" : "Paket dinonaktifkan", k.name, "success"); await load(true); }
          catch (err) { e.target.checked = !e.target.checked; toastError(err); }
        });
      });
    });
  };
  const load = async (force) => {
    if (!force && isBusy()) return;
    const r = await get(`/api/admin/products?category=${cat}`); data = r.data;
    if (g !== routeGen) return;
    if (!force && isBusy()) return;
    const y = scrollY; render(); scrollTo(0, y);
  };
  await load(true); every(() => load(false), POLL_STATS_MS);
}

function productModal(p, reload, cat, focusPkg = false) {
  const f = p || { name: "", slug: "", short_desc: "", description: "", status: "COMING_SOON", track_stock: true, fulfillment: "MANUAL", input_fields: [], sort_order: 0, category: { slug: cat || "app-premium" }, packages: [] };
  const m = modal({ title: p ? `Kelola ${p.name}` : "Produk baru", wide: true, body: `<div class="stack">
    ${p ? `<div class="row">${logo(p, "lg")}<div class="stack-sm"><input type="file" id="logo-file" accept="image/png,image/jpeg,image/webp" class="sr-only"><label for="logo-file" class="btn btn-sm" tabindex="0">${icon("upload")} Upload logo resmi</label><span class="hint">Gunakan logo resmi sesuai izin merek. PNG/JPG/WEBP, maks 2 MB.</span></div></div>` : ""}
    <form id="pf" class="form-grid" novalidate>
      <div class="grid grid-2" style="gap:1rem">
        <div class="field"><label>Nama</label><input class="input" name="name" required minlength="2" maxlength="120" value="${esc(f.name)}"><div class="field-error"></div></div>
        <div class="field"><label>Slug</label><input class="input mono" name="slug" ${p ? "disabled" : ""} required pattern="[a-z0-9\\-]{2,80}" value="${esc(f.slug)}"><div class="field-error"></div></div>
        ${p ? "" : `<div class="field"><label>Kategori</label><select class="select" name="category_slug">${["app-premium", "game-topup", "smm-panel"].map((c) => `<option ${c === f.category.slug ? "selected" : ""}>${c}</option>`).join("")}</select></div>`}
        <div class="field"><label>Status</label><select class="select" name="status">${STATUSES.map((s) => `<option ${s === f.status ? "selected" : ""}>${s}</option>`).join("")}</select></div>
        <div class="field"><label>Pemenuhan</label><select class="select" name="fulfillment"><option value="MANUAL" ${f.fulfillment === "MANUAL" ? "selected" : ""}>MANUAL (admin)</option><option value="PROVIDER" ${f.fulfillment === "PROVIDER" ? "selected" : ""}>PROVIDER (API)</option></select></div>
        <div class="field"><label>Urutan</label><input class="input" type="number" name="sort_order" value="${f.sort_order || 0}"></div>
      </div>
      <label class="check"><input type="checkbox" name="track_stock" ${f.track_stock ? "checked" : ""}> Lacak stok (wajib untuk akun premium)</label>
      <div class="field"><label>Deskripsi singkat</label><input class="input" name="short_desc" maxlength="240" value="${esc(f.short_desc || "")}"></div>
      <div class="field"><label>Deskripsi lengkap</label><textarea class="textarea" name="description" maxlength="5000">${esc(f.description || "")}</textarea></div>
      <div class="field"><label>Field input pelanggan (JSON)</label><textarea class="textarea mono" name="input_fields" style="font-size:.8rem">${esc(JSON.stringify(f.input_fields || [], null, 1))}</textarea><div class="hint">Contoh: [{"key":"email","label":"Email akun","type":"email","required":true}]</div><div class="field-error"></div></div>
      <button class="btn btn-primary" type="submit" style="justify-self:start">${p ? "Simpan produk" : "Buat produk"}</button>
    </form>
    ${p ? `<div class="divider"></div><div class="row-between" id="pkg-head"><h3 class="h3">Paket & harga</h3>
      <span class="row" style="gap:.5rem">${badge(p.status)}${p.status !== "AVAILABLE" ? `<button class="btn btn-sm btn-primary" type="button" data-act-now>Aktifkan sekarang</button>` : ""}</span></div><div id="pkgs"></div>
      <form id="pkf" class="stack" novalidate><span class="label">Tambah paket</span><div class="inline-form">
        <div class="field"><label>Nama paket</label><input class="input" name="name" required maxlength="120" placeholder="1 Bulan"></div>
        <div class="field"><label>Durasi</label><input class="input" name="duration_label" maxlength="60" placeholder="30 hari"></div>
        <div class="field"><label>Harga (Rp)</label><input class="input" name="price" type="number" min="0" step="1" required></div>
        <div class="field"><label>Mode</label><select class="select" name="pricing_mode"><option value="FIXED">FIXED</option><option value="PER_1000">PER_1000</option></select></div>
        <div class="field"><label>Min</label><input class="input" name="min_qty" type="number" min="1" value="1"></div>
        <div class="field"><label>Maks</label><input class="input" name="max_qty" type="number" min="1" value="1"></div>
        ${f.track_stock ? `<div class="field"><label>Stok awal</label><input class="input" name="initial_stock" type="number" min="0" value="0"></div>` : ""}
        <button class="btn" type="submit">${icon("plus")} Tambah</button></div></form>` : ""}</div>` });

  const renderPkgs = () => {
    const box = m.root.querySelector("#pkgs"); if (!box) return;
    box.innerHTML = p.packages.length ? table(["Paket", "Mode", "#Harga", "Min–Maks", "#Stok", "Aktif", ""], p.packages.map((k) => `<tr><td><strong>${esc(k.name)}</strong><br><small class="faint">${esc(k.duration_label || "")}</small></td><td>${esc(k.pricing_mode)}</td><td class="num">${rupiah(k.price)}</td><td>${num(k.min_qty)}–${num(k.max_qty)}</td><td class="num">${p.track_stock ? num(k.stock) : "—"}</td>
      <td><label class="switch"><input type="checkbox" data-pk-active="${esc(k.id)}" ${k.is_active ? "checked" : ""}><span></span></label></td><td class="row" style="gap:.3rem"><button class="btn btn-sm" data-pk-price="${esc(k.id)}" title="Ubah harga">${icon("edit")}</button><button class="btn btn-sm btn-danger" data-pk-del="${esc(k.id)}" title="Hapus">${icon("trash")}</button></td></tr>`))
      : `<p class="muted">Belum ada paket. Harga tidak ditampilkan ke pelanggan sampai paket dibuat.</p>`;
    $$("[data-pk-active]", box).forEach((c) => c.addEventListener("change", async () => { try { await patch(`/api/admin/packages/${c.dataset.pkActive}`, { is_active: c.checked }); toast("Paket diperbarui", "", "success"); await refresh(); } catch (e) { toastError(e); } }));
    $$("[data-pk-del]", box).forEach((b) => b.addEventListener("click", async () => { if (!(await confirmDialog("Hapus paket?", "Paket yang sudah punya pesanan akan dinonaktifkan, bukan dihapus.", "Hapus", true))) return; try { await del(`/api/admin/packages/${b.dataset.pkDel}`); toast("Paket dihapus", "", "success"); await refresh(); } catch (e) { toastError(e); } }));
    $$("[data-pk-price]", box).forEach((b) => b.addEventListener("click", () => {
      const k = p.packages.find((x) => x.id === b.dataset.pkPrice);
      const e = modal({ title: `Edit ${k.name}`, body: `<form id="ek" class="form-grid"><div class="field"><label>Nama</label><input class="input" name="name" value="${esc(k.name)}" required></div><div class="field"><label>Durasi</label><input class="input" name="duration_label" value="${esc(k.duration_label || "")}"></div><div class="field"><label>Harga (Rp)</label><input class="input" name="price" type="number" min="0" value="${k.price}" required></div><div class="grid grid-2" style="gap:1rem"><div class="field"><label>Min</label><input class="input" name="min_qty" type="number" min="1" value="${k.min_qty}"></div><div class="field"><label>Maks</label><input class="input" name="max_qty" type="number" min="1" value="${k.max_qty}"></div></div><div class="field"><label>Deskripsi</label><textarea class="textarea" name="description">${esc(k.description || "")}</textarea></div></form>`,
        foot: `<button class="btn" data-close>Batal</button><button class="btn btn-primary" data-save>Simpan</button>` });
      e.root.querySelector("[data-save]").addEventListener("click", async (ev) => {
        const fm = e.root.querySelector("#ek"); if (!fm.reportValidity()) return; setLoading(ev.target, true);
        try { await patch(`/api/admin/packages/${k.id}`, { name: fm.name.value.trim(), duration_label: fm.duration_label.value.trim() || null, price: fm.price.value, min_qty: Number(fm.min_qty.value), max_qty: Number(fm.max_qty.value), description: fm.description.value.trim() || null }); e.close(); toast("Paket disimpan", "", "success"); await refresh(); }
        catch (err) { setLoading(ev.target, false); toastError(err); }
      });
    }));
  };
  const refresh = async () => { const { data } = await get("/api/admin/products"); p = data.find((x) => x.id === p.id); renderPkgs(); reload(); };
  renderPkgs();
  if (focusPkg) setTimeout(() => m.root.querySelector("#pkg-head")?.scrollIntoView({ behavior: "smooth", block: "start" }), 320);
  m.root.querySelector("[data-act-now]")?.addEventListener("click", async (e) => {
    const b = e.currentTarget;
    if (!p.packages.some((k) => k.is_active)) { toast("Atur harga dulu", "Tambahkan minimal satu paket aktif beserta harganya.", "error"); m.root.querySelector("#pkf [name=name]")?.focus(); return; }
    setLoading(b, true);
    try { await patch(`/api/admin/products/${p.id}`, { status: "AVAILABLE" }); toast(`${p.name} sekarang AVAILABLE`, "", "success"); m.close(); reload(); }
    catch (err) { setLoading(b, false); toastError(err); }
  });

  m.root.querySelector("#logo-file")?.addEventListener("change", async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try { await upload(`/api/admin/products/${p.id}/logo`, file); toast("Logo diunggah", "", "success"); m.close(); reload(); } catch (err) { toastError(err); }
  });
  m.root.querySelector("#pf").addEventListener("submit", async (e) => {
    e.preventDefault(); const fm = e.target; showFieldErrors(fm, null); if (!fm.reportValidity()) return;
    let fields; try { fields = JSON.parse(fm.input_fields.value || "[]"); if (!Array.isArray(fields)) throw 0; } catch { return showFieldErrors(fm, { details: [{ field: "input_fields", message: "JSON tidak valid (harus array)" }] }); }
    const body = { name: fm.name.value.trim(), short_desc: fm.short_desc.value.trim() || null, description: fm.description.value.trim() || null, status: fm.status.value,
      track_stock: fm.track_stock.checked, fulfillment: fm.fulfillment.value, input_fields: fields, sort_order: Number(fm.sort_order.value || 0) };
    const b = fm.querySelector("[type=submit]"); setLoading(b, true);
    try {
      if (p) await patch(`/api/admin/products/${p.id}`, body);
      else await post("/api/admin/products", { ...body, slug: fm.slug.value.trim(), category_slug: fm.category_slug.value });
      toast(p ? "Produk disimpan" : "Produk dibuat", "", "success"); m.close(); reload();
    } catch (err) { setLoading(b, false); showFieldErrors(fm, err); toastError(err); }
  });
  m.root.querySelector("#pkf")?.addEventListener("submit", async (e) => {
    e.preventDefault(); const fm = e.target; if (!fm.reportValidity()) return; const b = fm.querySelector("[type=submit]"); setLoading(b, true);
    try {
      await post(`/api/admin/products/${p.id}/packages`, { name: fm.name.value.trim(), duration_label: fm.duration_label.value.trim() || null, price: fm.price.value, pricing_mode: fm.pricing_mode.value,
        min_qty: Number(fm.min_qty.value || 1), max_qty: Number(fm.max_qty.value || 1), initial_stock: Number(fm.initial_stock?.value || 0) });
      fm.reset(); toast("Paket ditambahkan", "", "success"); await refresh();
    } catch (err) { toastError(err); } finally { setLoading(b, false); }
  });
}

/* ------------------------------------------------------------------ restock */
/* ------------------------------------------------------------------ kode diskon / redeem code */
const CATS = [["", "Semua produk"], ["app-premium", "App Premium"], ["game-topup", "Game Top Up"]];
async function vDiscounts(q = "") {
  const g = routeGen;
  const { data: rows, meta } = await get(`/api/admin/discounts?per_page=200${q ? `&q=${encodeURIComponent(q)}` : ""}`);
  if (g !== routeGen) return;
  const fmtVal = (d) => (d.kind === "PERCENT" ? `${d.value}%${d.max_discount ? ` · maks ${rupiah(d.max_discount)}` : ""}` : rupiah(d.value));
  const usage = (d) => `${num(d.used_count)} / ${d.max_uses == null ? "∞" : num(d.max_uses)}`;
  const expired = (d) => d.expires_at && new Date(d.expires_at) <= new Date();
  main().innerHTML = head("Kode Diskon", "Buat kode acak AYAKA-XXXXXXXX untuk memotong harga. Pelanggan menukarkan kode di menu Redeem Code lalu memakainya saat checkout; potongan dihitung di server.") + `
    <section class="card stack"><h3 class="h3">Generate kode</h3>
      <form id="dg" class="form-grid" novalidate style="grid-template-columns:repeat(auto-fit,minmax(190px,1fr))">
        <div class="field"><label for="dg-count">Jumlah kode</label><input class="input" id="dg-count" name="count" type="number" min="1" max="200" value="1" required><div class="field-error"></div></div>
        <div class="field"><label for="dg-kind">Jenis potongan</label><select class="select" id="dg-kind" name="kind"><option value="PERCENT">Persen (%)</option><option value="FIXED">Nominal (Rp)</option></select></div>
        <div class="field"><label for="dg-value" data-val-label>Besar diskon (%)</label><input class="input" id="dg-value" name="value" type="number" min="1" step="any" value="10" required><div class="field-error"></div></div>
        <div class="field" data-maxd><label for="dg-maxd">Maks potongan (Rp, opsional)</label><input class="input" id="dg-maxd" name="max_discount" type="number" min="1" placeholder="mis. 20000"><div class="field-error"></div></div>
        <div class="field"><label for="dg-min">Min. belanja (Rp)</label><input class="input" id="dg-min" name="min_purchase" type="number" min="0" value="0"><div class="field-error"></div></div>
        <div class="field"><label for="dg-uses">Kuota pemakaian per kode</label><input class="input" id="dg-uses" name="max_uses" type="number" min="1" value="1" placeholder="kosong = tanpa batas"><div class="field-error"></div></div>
        <div class="field"><label for="dg-pul">Batas per pengguna</label><input class="input" id="dg-pul" name="per_user_limit" type="number" min="1" value="1" required><div class="field-error"></div></div>
        <div class="field"><label for="dg-cat">Berlaku untuk</label><select class="select" id="dg-cat" name="category_slug">${CATS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
        <div class="field"><label for="dg-exp">Kedaluwarsa (opsional)</label><input class="input" id="dg-exp" name="expires_at" type="datetime-local"><div class="field-error"></div></div>
        <div class="field"><label for="dg-custom">Kode kustom (opsional)</label><input class="input mono" id="dg-custom" name="custom_code" maxlength="40" placeholder="kosong = acak AYAKA-…" style="text-transform:uppercase"><div class="field-error"></div></div>
        <div class="field"><label for="dg-note">Catatan</label><input class="input" id="dg-note" name="note" maxlength="200" placeholder="mis. Promo akhir tahun"></div>
        <div class="field" style="align-self:end"><button class="btn btn-primary btn-block" type="submit">${icon("gift")} Generate</button></div>
      </form></section>
    <section class="card stack"><div class="row-between wrap"><h3 class="h3">Daftar kode <span class="faint">(${num(meta?.total ?? rows.length)})</span></h3>
      <form id="ds" class="row" style="gap:.4rem"><input class="input" name="q" placeholder="Cari kode / catatan / batch" value="${esc(q)}" style="min-width:220px"><button class="btn" type="submit">${icon("search")}</button></form></div>
      ${rows.length ? table(["Kode", "Potongan", "Berlaku", "#Terpakai", "Status", "Catatan", ""], rows.map((d) => `<tr>
        <td class="mono"><b>${esc(d.code)}</b> <button class="btn btn-ghost btn-icon btn-sm" data-copy="${esc(d.code)}" aria-label="Salin">${icon("copy")}</button></td>
        <td>${esc(fmtVal(d))}${d.min_purchase ? `<br><small class="faint">min. ${rupiah(d.min_purchase)}</small>` : ""}</td>
        <td>${esc((CATS.find((c) => c[0] === (d.category_slug || "")) || [0, d.category_slug])[1])}${d.expires_at ? `<br><small class="faint">s.d. ${dt(d.expires_at)}</small>` : ""}</td>
        <td class="num">${usage(d)}</td>
        <td>${expired(d) ? `<span class="badge expired">KEDALUWARSA</span>` : statusBadge(d.is_active)}</td><td>${esc(d.note || "—")}</td>
        <td><div class="row" style="gap:.3rem;flex-wrap:nowrap"><button class="btn btn-sm" data-uses="${esc(d.id)}" data-code="${esc(d.code)}" title="Riwayat pemakaian" aria-label="Riwayat pemakaian">${icon("receipt")}</button>
          <button class="btn btn-sm" data-toggle="${esc(d.id)}" data-on="${d.is_active ? 1 : 0}">${d.is_active ? "Matikan" : "Aktifkan"}</button>
          <button class="btn btn-sm btn-ghost" data-del="${esc(d.id)}" data-code="${esc(d.code)}" aria-label="Hapus">${icon("trash")}</button></div></td></tr>`))
      : emptyState("Belum ada kode diskon", "Generate kode pertama lewat form di atas.", "gift")}</section>`;
  const f = $("#dg");
  const syncKind = () => { const pct = f.kind.value === "PERCENT"; $("[data-val-label]").textContent = pct ? "Besar diskon (%)" : "Besar potongan (Rp)"; f.value.max = pct ? "100" : ""; $("[data-maxd]").style.display = pct ? "" : "none"; };
  f.kind.addEventListener("change", syncKind); syncKind();
  f.custom_code.addEventListener("input", () => { if (f.custom_code.value) f.count.value = 1; f.count.disabled = !!f.custom_code.value; });
  f.addEventListener("submit", async (e) => {
    e.preventDefault(); if (!f.reportValidity()) return; const b = f.querySelector("[type=submit]"); setLoading(b, true, "Membuat…");
    const n = (v) => (v === "" ? null : Number(v));
    try {
      const { data } = await post("/api/admin/discounts", { count: Number(f.count.value) || 1, kind: f.kind.value, value: Number(f.value.value),
        max_discount: f.kind.value === "PERCENT" ? n(f.max_discount.value) : null, min_purchase: Number(f.min_purchase.value) || 0,
        max_uses: n(f.max_uses.value), per_user_limit: Number(f.per_user_limit.value) || 1, category_slug: f.category_slug.value || null,
        expires_at: f.expires_at.value ? new Date(f.expires_at.value).toISOString() : null, note: f.note.value.trim() || null,
        custom_code: f.custom_code.value.trim().toUpperCase() || null });
      const list = data.map((d) => d.code).join("\n");
      const m = modal({ title: `${data.length} kode diskon dibuat`, body: `<div class="stack"><p class="muted">${esc(data[0]?.label || "")}. Bagikan kode ke pelanggan — mereka menukarkannya di menu Redeem Code.</p>
        <textarea class="input mono" rows="${Math.min(10, data.length + 1)}" readonly style="resize:vertical">${esc(list)}</textarea></div>`,
        foot: `<button class="btn" data-close>Tutup</button><button class="btn btn-primary" data-copy-all>${icon("copy")} Salin semua</button>` });
      m.root.querySelector("[data-copy-all]").addEventListener("click", () => copyText(list));
      vDiscounts(q);
    } catch (err) { showFieldErrors(f, err); toastError(err); } finally { setLoading(b, false); }
  });
  $("#ds").addEventListener("submit", (e) => { e.preventDefault(); vDiscounts(e.target.q.value.trim()); });
  main().addEventListener("click", async function onClick(e) {
    if (g !== routeGen) { main().removeEventListener("click", onClick); return; }
    const c = e.target.closest("[data-copy]"); if (c) { copyText(c.dataset.copy); return; }
    const t = e.target.closest("[data-toggle]");
    if (t) { setLoading(t, true); try { await patch(`/api/admin/discounts/${t.dataset.toggle}`, { is_active: t.dataset.on !== "1" }); toast("Status kode diperbarui", "", "success"); main().removeEventListener("click", onClick); vDiscounts(q); } catch (err) { toastError(err); setLoading(t, false); } return; }
    const d = e.target.closest("[data-del]");
    if (d) { if (!(await confirmDialog("Hapus kode?", `Kode ${d.dataset.code} akan dihapus permanen.`, "Hapus", true))) return;
      try { await del(`/api/admin/discounts/${d.dataset.del}`); toast("Kode dihapus", d.dataset.code, "success"); main().removeEventListener("click", onClick); vDiscounts(q); } catch (err) { toastError(err); } return; }
    const u = e.target.closest("[data-uses]");
    if (u) { try { const { data } = await get(`/api/admin/discounts/${u.dataset.uses}/redemptions`);
      modal({ title: `Pemakaian ${u.dataset.code}`, wide: true, body: data.length ? table(["Waktu", "Pengguna", "Pesanan", "Status", "#Harga", "#Potongan"], data.map((r) => `<tr><td>${dt(r.created_at)}</td><td>${esc(r.username)}</td><td class="mono">${esc(r.order_number)}</td><td>${badge(r.status)}</td><td class="num">${rupiah(r.subtotal)}</td><td class="num">−${rupiah(r.amount)}</td></tr>`)) : emptyState("Belum dipakai", "Kode ini belum digunakan di pesanan mana pun.", "gift") });
    } catch (err) { toastError(err); } }
  });
}

async function vRestock() {
  const g = routeGen; // pengaman: hasil request lama tidak boleh menimpa halaman lain
  const [{ data: prods }, { data: moves }] = await Promise.all([get("/api/admin/products"), get("/api/admin/stock/movements?limit=50")]);
  const tracked = prods.filter((p) => p.track_stock && p.packages.length);
  main().innerHTML = head("Restock", "Setiap perubahan stok tercatat di stock_movements (produk, jumlah, waktu, admin, catatan). Diperbarui otomatis.", `<a class="btn" href="#app-premium">${icon("app")} Restock cepat App Premium</a>`) +
    `<section class="card stack"><h3 class="h3">Ubah stok</h3>${tracked.length ? `<form id="rs" class="inline-form" novalidate>
      <div class="field" style="min-width:240px"><label>Paket</label><select class="select" name="pkg" required>${tracked.map((p) => `<optgroup label="${esc(p.name)}">${p.packages.map((k) => `<option value="${esc(k.id)}">${esc(p.name)} — ${esc(k.name)} (stok ${k.stock})</option>`).join("")}</optgroup>`).join("")}</select></div>
      <div class="field"><label>Aksi</label><select class="select" name="action"><option value="ADD">Tambah (restock)</option><option value="REDUCE">Kurangi</option><option value="SET">Set ke nilai</option></select></div>
      <div class="field"><label>Jumlah</label><input class="input" name="quantity" type="number" min="0" required></div>
      <div class="field" style="min-width:220px"><label>Catatan</label><input class="input" name="note" required minlength="2" maxlength="500" placeholder="mis. Restock 10 akun batch Juni"></div>
      <button class="btn btn-primary" type="submit">${icon("layers")} Simpan</button></form>` : `<p class="muted">Belum ada paket dengan pelacakan stok. Tambahkan paket di <a href="#products">Manage Products</a>.</p>`}</section>
    <section class="card stack"><h3 class="h3">Riwayat pergerakan stok</h3>${moves.length ? table(["Waktu", "Produk", "Paket", "Jenis", "#Perubahan", "#Sebelum → Sesudah", "Admin", "Catatan"], moves.map((x) => `<tr><td>${dt(x.created_at)}</td><td>${esc(x.product)}</td><td>${esc(x.package || "")}</td><td><span class="badge plain">${esc(x.type)}</span></td><td class="num">${x.change > 0 ? "+" : ""}${num(x.change)}</td><td class="num">${num(x.before)} → ${num(x.after)}</td><td>${esc(x.admin || (x.order_id ? "Sistem (pesanan)" : "-"))}</td><td style="white-space:normal;max-width:240px">${esc(x.note || "")}</td></tr>`)) : emptyState("Belum ada pergerakan stok", "", "layers")}</section>`;
  $("#rs")?.addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.target; if (!f.reportValidity()) return; const b = f.querySelector("[type=submit]"); setLoading(b, true);
    try { const { data } = await post(`/api/admin/stock/${f.pkg.value}`, { action: f.action.value, quantity: Number(f.quantity.value), note: f.note.value.trim() }); toast("Stok diperbarui", `Stok sekarang ${data.stock}`, "success"); vRestock(); }
    catch (err) { setLoading(b, false); toastError(err); }
  });
  // Real-time: muat ulang stok & riwayat berkala selama admin tidak sedang mengisi form
  clearInterval(restockTimer);
  restockTimer = setInterval(() => {
    if (document.hidden || !location.hash.startsWith("#restock")) return;
    if ($(".modal-backdrop") || main().contains(document.activeElement) || ($("#rs") && ($("#rs").quantity.value || $("#rs").note.value))) return;
    vRestock().catch(() => {});
  }, POLL_STATS_MS);
  timers.push(restockTimer);
}
let restockTimer = null;

/* ------------------------------------------------------------------ transaksi */
async function vOrders() {
  const g = routeGen; // pengaman: hasil request lama tidak boleh menimpa halaman lain
  let status = "", q = "", page = 1;
  main().innerHTML = head("Transactions", "Konfirmasi, proses, atau gagalkan pesanan. Pesanan gagal/batal otomatis mengembalikan saldo & stok.") +
    `<section class="card stack"><div class="row-between wrap"><div class="chips" id="oc">${["", "PENDING", "PROCESSING", "SUCCESS", "FAILED", "CANCELLED"].map((s) => `<button class="chip" data-s="${s}" aria-pressed="${s === status}">${s || "Semua"}</button>`).join("")}</div>
      <input class="input" id="oq" placeholder="Cari no. pesanan / username" style="max-width:280px" maxlength="80"></div><div id="ol"></div><div class="row-between" id="op"></div></section>`;
  const load = async () => {
    const r = await get(`/api/admin/orders?page=${page}&per_page=20${status ? "&status=" + status : ""}${q ? "&q=" + encodeURIComponent(q) : ""}`);
    if (g !== routeGen || !$("#ol")) return;
    $("#ol").innerHTML = r.data.length ? table(["No.", "Pelanggan", "Produk / paket", "Sumber", "Status", "#Total", "Waktu", ""], r.data.map((o) => `<tr><td class="mono">${esc(o.order_number)}</td><td>@${esc(o.user.username)}</td><td>${esc(o.product.name)}<br><small class="faint">${esc(o.items[0]?.package_name || "")} × ${num(o.items[0]?.quantity)}</small></td><td>${esc(o.source)}</td><td>${badge(o.status)}${o.payment_method === "QRIS" && o.payment_status !== "PAID" ? '<br><small class="faint">QRIS belum dibayar</small>' : ""}</td><td class="num">${rupiah(o.total_amount)}</td><td>${dt(o.created_at)}</td><td><button class="btn btn-sm" data-o="${esc(o.id)}">Kelola</button></td></tr>`)) : emptyState("Tidak ada transaksi", "", "receipt");
    const pages = Math.max(1, Math.ceil((r.meta.total || 0) / 20));
    $("#op").innerHTML = `<span class="hint">${num(r.meta.total)} transaksi · halaman ${page}/${pages}</span><div class="row"><button class="btn btn-sm" data-pg="-1" ${page <= 1 ? "disabled" : ""}>${icon("chevronLeft")}</button><button class="btn btn-sm" data-pg="1" ${page >= pages ? "disabled" : ""}>${icon("chevronRight")}</button></div>`;
    $$("[data-pg]").forEach((b) => b.addEventListener("click", () => { page += Number(b.dataset.pg); load(); }));
    $$("[data-o]").forEach((b) => b.addEventListener("click", () => orderModal(b.dataset.o, load)));
  };
  $("#oc").addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (!c) return; status = c.dataset.s; page = 1; $$("#oc .chip").forEach((x) => x.setAttribute("aria-pressed", String(x === c))); load(); });
  let t; $("#oq").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { q = e.target.value.trim(); page = 1; load(); }, 300); });
  await load(); every(async () => { if (!$(".modal-backdrop")) await load(); }, POLL_STATS_MS * 2);
}

const NEXT = { PENDING: ["PROCESSING", "SUCCESS", "FAILED", "CANCELLED"], PROCESSING: ["SUCCESS", "FAILED"], SUCCESS: [], FAILED: [], CANCELLED: [] };
async function orderModal(id, reload) {
  let o; try { o = (await get(`/api/admin/orders/${id}`)).data; } catch (e) { return toastError(e); }
  const it = o.items[0] || {}, unpaidQris = o.payment_method === "QRIS" && o.payment_status !== "PAID",
    canStock = o.product?.track_stock && o.product?.fulfillment === "MANUAL",
    canDeliver = canStock && o.payment_status === "PAID" && !o.delivery_note && ["PENDING", "PROCESSING"].includes(o.status),
    nx = unpaidQris ? ["FAILED", "CANCELLED"].filter((s) => (NEXT[o.status] || []).includes(s)) : (NEXT[o.status] || []);
  const m = modal({ title: `Pesanan ${o.order_number}`, wide: true, body: `<div class="stack"><div class="row">${logo(o.product)}<div class="stack-sm" style="gap:.2rem"><strong>${esc(o.product.name)}</strong>${badge(o.status)}</div></div>
    <dl class="kv"><dt>Pelanggan</dt><dd>@${esc(o.user.username)} · ${esc(o.user.email)}</dd><dt>Paket</dt><dd>${esc(it.package_name)} × ${num(it.quantity)}</dd><dt>Total</dt><dd>${rupiah(o.total_amount)}</dd><dt>Pembayaran</dt><dd>${esc(o.payment_method)} · ${o.payment_status === "PAID" ? "LUNAS" : "BELUM DIBAYAR"}${o.paid_at ? ` · ${dt(o.paid_at)}` : ""}</dd><dt>Sumber</dt><dd>${esc(o.source)}</dd>
      ${Object.entries(o.target || {}).map(([k, v]) => `<dt>${esc(k)}</dt><dd class="mono">${esc(v)}</dd>`).join("")}${o.note ? `<dt>Catatan pelanggan</dt><dd>${esc(o.note)}</dd>` : ""}
      ${o.provider ? `<dt>Provider order ID</dt><dd class="mono">${esc(o.provider.external_order_id || "-")}</dd><dt>Status provider</dt><dd>${esc(o.provider.status || "-")}</dd>` : ""}<dt>Dibuat</dt><dd>${dt(o.created_at)}</dd></dl>
    ${o.delivery_note ? `<div class="stack-sm"><span class="label">Catatan pengiriman</span><div class="secret-box" style="white-space:pre-wrap">${esc(o.delivery_note)}</div></div>` : ""}
    ${canDeliver ? `<div class="notice">${icon("info")}<span>Stok akun paket ini: <strong>${num(o.stock_available ?? 0)}</strong>. ${Number(o.stock_available || 0) > 0 ? "Tekan Kirim akun dari stok untuk mengirim sekarang." : "Stok masih kosong. Tambah stok akun di menu Restock, lalu tekan Kirim akun dari stok."}</span></div>` : ""}
    ${o.failure_reason ? `<div class="notice">${icon("alert")}<span>${esc(o.failure_reason)}</span></div>` : ""}
    ${nx.length ? `<form id="osf" class="form-grid"><div class="field"><label>Ubah status</label><select class="select" name="status">${nx.map((s) => `<option>${s}</option>`).join("")}</select></div>
      <div class="field" data-dn><label>Catatan pengiriman (detail akun / kode) — wajib untuk SUCCESS manual</label><textarea class="textarea" name="delivery_note" maxlength="4000">${esc(o.delivery_note || "")}</textarea></div>
      <div class="field"><label>Alasan (untuk FAILED / CANCELLED)</label><input class="input" name="reason" maxlength="1000"></div></form>` : '<p class="hint">Status final — tidak dapat diubah lagi.</p>'}
    <div class="stack-sm"><span class="label">Timeline</span><div class="timeline">${(o.timeline || []).map((t) => `<div class="tl"><strong>${esc(t.to)}</strong> ${t.message ? "— " + esc(t.message) : ""}<small>${dt(t.at)} · ${esc(t.actor)}</small></div>`).join("")}</div></div></div>`,
    foot: `${o.payment_method === "QRIS" && o.payment_status !== "PAID" && !["SUCCESS", "FAILED", "CANCELLED"].includes(o.status) ? '<button class="btn btn-primary" data-paid>QRIS sudah dibayar</button>' : ""}${canDeliver ? '<button class="btn btn-primary" data-deliver>Kirim akun dari stok</button>' : ""}${o.provider && o.status === "PROCESSING" ? `<button class="btn" data-sync>${icon("refresh")} Sinkron provider</button>` : ""}<button class="btn" data-close>Tutup</button>${nx.length ? '<button class="btn btn-primary" data-apply>Terapkan status</button>' : ""}` });
  m.root.querySelector("[data-paid]")?.addEventListener("click", async (e) => {
    if (!(await confirmDialog("Pembayaran QRIS sudah masuk?", `Pastikan ${rupiah(o.total_amount)} untuk pesanan ${o.order_number} sudah diterima di aplikasi merchant. Akun stok akan langsung dikirim bila tersedia.`, "Ya, sudah dibayar"))) return;
    setLoading(e.target, true);
    try {
      const { data } = await post(`/api/admin/orders/${o.id}/paid`);
      m.close();
      if (data.delivery_note) toast("Pembayaran dikonfirmasi", "Akun sudah dikirim otomatis.", "success");
      else if (canStock) toast("Pembayaran dikonfirmasi", "Akun belum terkirim. Buka pesanan ini lagi, tambah stok akun bila kosong, lalu tekan Kirim akun dari stok.", "info");
      else toast("Pembayaran dikonfirmasi", `Status: ${data.status}`, "success");
      reload?.();
    } catch (err) { setLoading(e.target, false); toastError(err); }
  });
  m.root.querySelector("[data-deliver]")?.addEventListener("click", async (e) => {
    if (!(await confirmDialog("Kirim akun dari stok?", `Akun AVAILABLE tertua untuk paket ini akan dikirim ke @${o.user.username}.`, "Kirim akun"))) return;
    setLoading(e.target, true);
    try {
      const { data } = await post(`/api/admin/orders/${o.id}/deliver`);
      m.close();
      toast("Akun terkirim", data.delivery_note ? "Pelanggan dapat melihat detail akun di Riwayat Transaksi." : "Pesanan diperbarui.", "success");
      reload?.();
    } catch (err) { setLoading(e.target, false); toastError(err); }
  });
  m.root.querySelector("[data-apply]")?.addEventListener("click", async (e) => {
    const f = m.root.querySelector("#osf"); const st = f.status.value;
    if (["FAILED", "CANCELLED"].includes(st) && !(await confirmDialog(`Tandai ${st}?`, "Stok akan dipulihkan. Saldo hanya dikembalikan untuk pesanan yang dibayar dari saldo.", "Lanjutkan", true))) return;
    setLoading(e.target, true);
    try { await post(`/api/admin/orders/${o.id}/status`, { status: st, delivery_note: f.delivery_note.value.trim() || null, reason: f.reason.value.trim() || null }); m.close(); toast("Status diperbarui", st, "success"); reload?.(); }
    catch (err) { setLoading(e.target, false); toastError(err); }
  });
  m.root.querySelector("[data-sync]")?.addEventListener("click", async (e) => { setLoading(e.target, true); try { const { data } = await post(`/api/admin/orders/${o.id}/sync`); m.close(); toast("Disinkronkan", data.status, "success"); reload?.(); } catch (err) { setLoading(e.target, false); toastError(err); } });
}

/* ------------------------------------------------------------------ pengguna */
async function vUsers() {
  const g = routeGen; // pengaman: hasil request lama tidak boleh menimpa halaman lain
  let q = "", page = 1;
  main().innerHTML = head("Users", "Kelola akun, peran, dan saldo pelanggan.") + `<section class="card stack"><input class="input" id="uq" placeholder="Cari username / email" style="max-width:320px"><div id="ul"></div><div class="row-between" id="up"></div></section>`;
  const load = async () => {
    const r = await get(`/api/admin/users?page=${page}&per_page=25${q ? "&q=" + encodeURIComponent(q) : ""}`);
    if (g !== routeGen) return;
    $("#ul").innerHTML = r.data.length ? table(["Pengguna", "Email", "Peran", "#Saldo", "#Pesanan", "Status", "Login terakhir", ""], r.data.map((u) => `<tr><td><span class="row">${avatar(u)}<span><strong>${esc(u.full_name || u.username)}</strong><br><small class="faint">@${esc(u.username)}</small></span></span></td><td>${esc(u.email)}</td><td>${u.roles.map((x) => `<span class="badge plain">${esc(x)}</span>`).join(" ")}</td><td class="num">${rupiah(u.balance)}</td><td class="num">${num(u.orders)}</td><td>${statusBadge(u.is_active)}</td><td>${u.last_login_at ? ago(u.last_login_at) : "-"}</td><td><button class="btn btn-sm" data-u="${esc(u.id)}">Kelola</button></td></tr>`)) : emptyState("Tidak ada pengguna", "", "users");
    const pages = Math.max(1, Math.ceil((r.meta.total || 0) / 25));
    $("#up").innerHTML = `<span class="hint">${num(r.meta.total)} pengguna</span><div class="row"><button class="btn btn-sm" data-pg="-1" ${page <= 1 ? "disabled" : ""}>${icon("chevronLeft")}</button><button class="btn btn-sm" data-pg="1" ${page >= pages ? "disabled" : ""}>${icon("chevronRight")}</button></div>`;
    $$("[data-pg]").forEach((b) => b.addEventListener("click", () => { page += Number(b.dataset.pg); load(); }));
    $$("[data-u]").forEach((b) => b.addEventListener("click", () => userModal(r.data.find((x) => x.id === b.dataset.u), load)));
  };
  let t; $("#uq").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { q = e.target.value.trim(); page = 1; load(); }, 300); });
  await load();
}
async function userModal(u, reload) {
  let tx = []; try { tx = (await get(`/api/admin/users/${u.id}/transactions`)).data; } catch {}
  const self = u.id === currentSession().user.id;
  const m = modal({ title: `@${u.username}`, wide: true, body: `<div class="stack"><dl class="kv"><dt>Nama</dt><dd>${esc(u.full_name || "-")}</dd><dt>Email</dt><dd>${esc(u.email)}</dd><dt>Saldo</dt><dd>${rupiah(u.balance)}</dd><dt>Terdaftar</dt><dd>${dt(u.created_at)}</dd></dl>
    <div class="row wrap">${self ? '<span class="hint">Ini akun Anda sendiri.</span>' : `<button class="btn btn-sm" data-act>${u.is_active ? "Nonaktifkan akun" : "Aktifkan akun"}</button><button class="btn btn-sm" data-role>${u.roles.includes("admin") ? "Jadikan customer" : "Jadikan admin"}</button>`}</div>
    <div class="divider"></div><form id="bf" class="inline-form" novalidate><div class="field"><label>Penyesuaian saldo (Rp, negatif untuk mengurangi)</label><input class="input" name="amount" type="number" step="1" required></div><div class="field" style="min-width:220px"><label>Catatan (wajib)</label><input class="input" name="note" required minlength="3" maxlength="300" placeholder="mis. Top up manual via transfer BCA #123"></div><button class="btn btn-primary" type="submit">Terapkan</button></form>
    <p class="hint">Penyesuaian saldo tercatat di ledger transaksi pengguna dan audit log admin.</p>
    <span class="label">Mutasi saldo</span>${tx.length ? table(["Waktu", "Jenis", "Keterangan", "#Jumlah", "#Saldo akhir"], tx.map((t) => `<tr><td>${dt(t.created_at)}</td><td>${esc(t.type)}</td><td style="white-space:normal">${esc(t.description || "")}</td><td class="num">${rupiah(t.amount)}</td><td class="num">${rupiah(t.balance_after)}</td></tr>`)) : '<p class="muted">Belum ada mutasi.</p>'}</div>` });
  m.root.querySelector("[data-act]")?.addEventListener("click", async () => { try { await patch(`/api/admin/users/${u.id}`, { is_active: !u.is_active }); toast("Status akun diperbarui", "", "success"); m.close(); reload(); } catch (e) { toastError(e); } });
  m.root.querySelector("[data-role]")?.addEventListener("click", async () => { if (!(await confirmDialog("Ubah peran?", "Peran admin memberi akses penuh ke panel ini.", "Ubah", true))) return; try { await patch(`/api/admin/users/${u.id}`, { role: u.roles.includes("admin") ? "customer" : "admin" }); toast("Peran diperbarui", "", "success"); m.close(); reload(); } catch (e) { toastError(e); } });
  m.root.querySelector("#bf").addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.target; if (!f.reportValidity()) return; const amt = Number(f.amount.value);
    if (!(await confirmDialog("Konfirmasi saldo", `${amt > 0 ? "Tambah" : "Kurangi"} ${rupiah(Math.abs(amt))} untuk @${u.username}?`, "Terapkan"))) return;
    try { const { data } = await post(`/api/admin/users/${u.id}/balance`, { amount: f.amount.value, note: f.note.value.trim() }); toast("Saldo diperbarui", rupiah(data.balance), "success"); m.close(); reload(); } catch (err) { toastError(err); }
  });
}

/* ------------------------------------------------------------------ provider SMM */
async function vSmm() {
  const g = routeGen; // pengaman: hasil request lama tidak boleh menimpa halaman lain
  const { data: d } = await get("/api/admin/smm");
  if (g !== routeGen) return;
  const st = d.settings || {};
  main().innerHTML = head("SMM Provider · IndoSMM", "Semua layanan IndoSMM disinkronkan otomatis ke database dan tampil di halaman SMM Panel pelanggan.",
    `<button class="btn" data-legacy>Provider lain</button><button class="btn btn-primary" data-sync-now ${d.configured ? "" : "disabled"}>${icon("refresh")} Sinkron sekarang</button>`) +
    (d.configured ? "" : `<div class="notice">${icon("info")}<span>Integrasi belum aktif. Set environment variable <span class="mono">${esc(d.key_env || "INDOSMM_API_KEY")}</span> di Vercel → Settings → Environment Variables lalu redeploy. Selama belum diisi, tidak ada layanan SMM yang ditampilkan ke pelanggan.</span></div>`) +
    `<div class="grid-kpi">
      ${kpiBox("Status", d.configured ? (st.enabled ? "Aktif" : "Dinonaktifkan") : "Belum dikonfigurasi")}
      ${kpiBox("Saldo IndoSMM (live)", d.balance ? rupiah(d.balance.amount) : d.balance_error ? "Gagal" : "—", d.balance_error ? esc(d.balance_error) : d.balance ? esc(d.balance.currency) : "")}
      ${kpiBox("Total layanan", num(d.total_services || 0), d.categories ? num(d.categories) + " kategori" : "")}
      ${kpiBox("Sinkron terakhir", d.last_sync_at ? ago(d.last_sync_at) : "Belum pernah", d.last_error ? "Error: " + esc(d.last_error) : "")}
    </div>
    <div class="grid grid-2"><section class="card stack"><h3 class="h3">Pengaturan harga & sinkron</h3>
      <form id="smf" class="form-grid" novalidate>
        <div class="field"><label for="mk">Markup harga (%)</label><input class="input" id="mk" name="markup_percent" type="number" min="0" max="1000" step="0.1" value="${esc(st.markup_percent ?? 0)}"><div class="hint">Harga jual = harga IndoSMM × (1 + markup). 0 = sama dengan harga provider.</div></div>
        <div class="field"><label for="sm">Interval sinkron (menit)</label><input class="input" id="sm" name="sync_minutes" type="number" min="1" max="1440" step="1" value="${esc(st.sync_minutes ?? 5)}"></div>
        <label class="row" style="gap:.5rem"><input type="checkbox" name="enabled" ${st.enabled !== false ? "checked" : ""}> Pemesanan SMM aktif untuk pelanggan</label>
        <button class="btn btn-primary" type="submit" style="justify-self:start">Simpan</button></form></section>
    <section class="card stack"><h3 class="h3">Pesanan & koneksi</h3><dl class="kv"><dt>API URL</dt><dd class="mono">${esc(d.api_url || "")}</dd><dt>Env API key</dt><dd class="mono">${esc(d.key_env || "INDOSMM_API_KEY")} · ${d.configured ? "terpasang" : "belum diisi"}</dd></dl>
      <p class="hint">API key tidak pernah disimpan di database maupun dikirim ke browser.</p>
      <button class="btn" data-refresh-all style="justify-self:start" ${d.configured ? "" : "disabled"}>${icon("refresh")} Perbarui status semua pesanan aktif</button></section></div>`;
  $("[data-legacy]").addEventListener("click", () => vProviders());
  $("[data-sync-now]").addEventListener("click", async (e) => { const b = e.currentTarget; setLoading(b, true, "Menyinkronkan…");
    try { const { data } = await post("/api/admin/smm/sync"); toast("Sinkron selesai", `${num(data.count)} layanan aktif`, "success"); vSmm(); } catch (err) { setLoading(b, false); toastError(err); } });
  $("[data-refresh-all]").addEventListener("click", async (e) => { const b = e.currentTarget; setLoading(b, true);
    try { const { data } = await post("/api/admin/smm/orders/refresh"); toast("Status diperbarui", `${num(data.checked)} pesanan dicek`, "success"); } catch (err) { toastError(err); } finally { setLoading(b, false); } });
  $("#smf").addEventListener("submit", async (e) => { e.preventDefault(); const f = e.target;
    try { await patch("/api/admin/smm", { markup_percent: Number(f.markup_percent.value || 0), sync_minutes: Number(f.sync_minutes.value || 5), enabled: f.enabled.checked });
      toast("Pengaturan SMM disimpan", "", "success"); } catch (err) { toastError(err); } });
}
/* ------------------------------------------------------------------ Nokos (REXYZ) */
const NK_TIERS = [[1, "Server Ekonomi"], [2, "Server Standar"], [3, "Server Premium"]];
async function vNokos() {
  const g = routeGen; // pengaman: hasil request lama tidak boleh menimpa halaman lain
  const { data: d } = await get("/api/admin/nokos");
  if (g !== routeGen) return;
  const st = d.settings || {};
  const srv = st.servers || [1, 2, 3];
  const smap = st.server_map || {}, cmin = st.cancel_minutes || {};
  main().innerHTML = head("Nokos · REXYZ", "Nomor virtual OTP. Negara, layanan, harga, dan nomor diambil real-time dari REXYZ.") +
    (d.configured ? "" : `<div class="notice">${icon("info")}<span>Integrasi belum aktif. Set environment variable <span class="mono">${esc(d.key_env)}</span> di Vercel → Settings → Environment Variables lalu redeploy.</span></div>`) +
    `<div class="grid-kpi">
      ${kpiBox("Status", d.configured ? (st.enabled !== false ? "Aktif" : "Dinonaktifkan") : "Belum dikonfigurasi")}
      ${kpiBox("Saldo REXYZ (live)", d.balance !== null && d.balance !== undefined ? rupiah(d.balance) : d.balance_error ? "Gagal" : "—", d.balance_error ? esc(d.balance_error) : "")}
      ${kpiBox("Markup", `${esc(st.markup_percent ?? 0)}%`)}
    </div>
    <div class="grid grid-2"><section class="card stack"><h3 class="h3">Pengaturan</h3>
      <form id="nkf" class="form-grid" novalidate>
        <div class="field"><label for="nmk">Markup harga (%)</label><input class="input" id="nmk" name="markup_percent" type="number" min="0" max="1000" step="0.1" value="${esc(st.markup_percent ?? 0)}"><div class="hint">Harga jual = harga API REXYZ × (1 + markup), dibulatkan ke atas.</div></div>
        <div class="field"><label>Server untuk pelanggan</label><div class="hint">Centang tier yang aktif. "Server REXYZ" = nilai parameter <span class="mono">server</span> di API REXYZ (1 = SMSCODE, 2 = Grizzly, dst). Jeda batal = menit minimum sebelum pelanggan boleh membatalkan.</div></div>
        ${NK_TIERS.map(([t, name]) => `<div class="row wrap" style="gap:.5rem;align-items:center">
          <label class="row" style="gap:.5rem;min-width:150px"><input type="checkbox" name="s${t}" ${srv.includes(t) ? "checked" : ""}> ${name}</label>
          <label class="row" style="gap:.35rem"><span class="faint">Server REXYZ</span><input class="input" style="width:70px" type="number" min="1" max="9" name="m${t}" value="${esc(smap[t] ?? t)}"></label>
          <label class="row" style="gap:.35rem"><span class="faint">Jeda batal (menit)</span><input class="input" style="width:70px" type="number" min="0" max="60" name="c${t}" value="${esc(cmin[t] ?? 0)}"></label></div>`).join("")}
        <label class="row" style="gap:.5rem"><input type="checkbox" name="enabled" ${st.enabled !== false ? "checked" : ""}> Pembelian nokos aktif untuk pelanggan</label>
        <button class="btn btn-primary" type="submit" style="justify-self:start">Simpan</button></form></section>
    <section class="card stack"><h3 class="h3">Koneksi</h3><dl class="kv"><dt>API URL</dt><dd class="mono">${esc(d.api_url || "")}</dd><dt>Env API key</dt><dd class="mono">${esc(d.key_env)} · ${d.configured ? "terpasang" : "belum diisi"}</dd></dl>
      <p class="hint">API key tidak pernah disimpan di database maupun dikirim ke browser.</p></section></div>`;
  $("#nkf").addEventListener("submit", async (e) => { e.preventDefault(); const f = e.target;
    const servers = NK_TIERS.map(([t]) => f[`s${t}`].checked && t).filter(Boolean);
    if (!servers.length) { toast("Pilih minimal satu server", "", "error"); return; }
    const server_map = {}, cancel_minutes = {};
    NK_TIERS.forEach(([t]) => { server_map[t] = Math.min(9, Math.max(1, Number(f[`m${t}`].value) || t)); cancel_minutes[t] = Math.min(60, Math.max(0, Number(f[`c${t}`].value) || 0)); });
    try { await patch("/api/admin/nokos", { markup_percent: Number(f.markup_percent.value || 0), servers, server_map, cancel_minutes, enabled: f.enabled.checked });
      toast("Pengaturan nokos disimpan", "", "success"); vNokos(); } catch (err) { toastError(err); } });
}
const kpiBox = (label, value, sub = "") => `<div class="card kpi"><span class="kpi-label">${esc(label)}</span><span class="kpi-value" style="font-size:1.2rem">${value}</span>${sub ? `<span class="hint">${sub}</span>` : ""}</div>`;

async function vProviders() {
  const g = routeGen; // pengaman: hasil request lama tidak boleh menimpa halaman lain
  const { data } = await get("/api/admin/providers");
  if (g !== routeGen) return;
  main().innerHTML = head("SMM Provider", "Hubungkan provider SMM melalui REST API (format API v2 standar). API key disimpan di environment variable, tidak pernah di database atau ditampilkan.",
    `<button class="btn btn-primary" data-np>${icon("plus")} Tambah provider</button>`) +
    `<div class="notice">${icon("info")}<span>Isi nama environment variable (mis. <span class="mono">SMM_PROVIDER_KEY</span>) lalu set nilainya di Vercel → Settings → Environment Variables. Status "Credential" menunjukkan apakah variable tersebut sudah terpasang di server.</span></div>
    <section class="card">${data.length ? table(["Provider", "API URL", "Env API key", "Credential", "Status", "#Saldo", "#Layanan", "Cek terakhir", ""], data.map((p) => `<tr><td><strong>${esc(p.name)}</strong><br><small class="faint">${esc(p.adapter)}</small></td><td class="mono" style="max-width:220px;overflow:hidden;text-overflow:ellipsis">${esc(p.api_url)}</td><td class="mono">${esc(p.api_key_env)}</td><td>${statusBadge(p.credential_configured, "TERPASANG", "BELUM ADA")}</td><td>${statusBadge(p.is_active)}</td><td class="num">${p.last_balance != null ? esc(p.last_balance.toLocaleString("id-ID")) + " " + esc(p.balance_currency || "") : "—"}</td><td class="num">${num(p.services_count)}</td><td>${p.last_checked_at ? ago(p.last_checked_at) : "-"}${p.last_error ? `<br><small style="color:var(--bad)">${esc(p.last_error.slice(0, 80))}</small>` : ""}</td>
      <td class="row" style="gap:.3rem"><button class="btn btn-sm" data-bal="${esc(p.id)}">Cek saldo</button><button class="btn btn-sm" data-sync="${esc(p.id)}">Sinkron layanan</button><button class="btn btn-sm" data-svc="${esc(p.id)}">Layanan</button><button class="btn btn-sm" data-tog="${esc(p.id)}">${p.is_active ? "Nonaktifkan" : "Aktifkan"}</button></td></tr>`)) : emptyState("Belum ada provider", "Tambahkan provider SMM untuk mengaktifkan layanan SMM Panel.", "smm")}</section>`;
  const act = async (b, fn, msg) => { setLoading(b, true); try { const r = await fn(); toast(msg(r.data), "", "success"); vProviders(); } catch (e) { setLoading(b, false); toastError(e); } };
  $$("[data-bal]").forEach((b) => b.addEventListener("click", () => act(b, () => post(`/api/admin/providers/${b.dataset.bal}/balance`), () => "Saldo provider diperbarui")));
  $$("[data-sync]").forEach((b) => b.addEventListener("click", () => act(b, () => post(`/api/admin/providers/${b.dataset.sync}/sync`), (d) => `${d.synced} layanan disinkronkan`)));
  $$("[data-tog]").forEach((b) => b.addEventListener("click", () => { const p = data.find((x) => x.id === b.dataset.tog); act(b, () => patch(`/api/admin/providers/${p.id}`, { is_active: !p.is_active }), () => "Status provider diperbarui"); }));
  $$("[data-svc]").forEach((b) => b.addEventListener("click", async () => {
    try {
      const { data: sv } = await get(`/api/admin/providers/${b.dataset.svc}/services`);
      modal({ title: "Layanan provider", wide: true, body: sv.length ? `<p class="hint">Hubungkan layanan ke paket produk SMM melalui ID internal di bawah (field provider_service_id pada paket).</p>${table(["ID provider", "Nama", "Kategori", "#Rate/1000", "Min–Maks", "ID internal"], sv.map((s) => `<tr><td class="mono">${esc(s.external_id)}</td><td style="white-space:normal">${esc(s.name)}</td><td>${esc(s.category || "")}</td><td class="num">${esc(s.rate_per_1000)}</td><td>${num(s.min)}–${num(s.max)}</td><td class="mono" style="font-size:.72rem">${esc(s.id)}</td></tr>`))}` : emptyState("Belum ada layanan", "Klik Sinkron layanan terlebih dahulu.", "smm") });
    } catch (e) { toastError(e); }
  }));
  $("[data-np]").addEventListener("click", () => {
    const m = modal({ title: "Tambah provider SMM", body: `<form id="npf" class="form-grid" novalidate><div class="field"><label>Nama</label><input class="input" name="name" required minlength="2" maxlength="80"><div class="field-error"></div></div>
      <div class="field"><label>API URL (https)</label><input class="input mono" name="api_url" required placeholder="https://provider.example/api/v2"><div class="field-error"></div></div>
      <div class="field"><label>Nama env variable API key</label><input class="input mono" name="api_key_env" required pattern="[A-Z][A-Z0-9_]{2,79}" placeholder="SMM_PROVIDER_KEY"><div class="field-error"></div></div>
      <label class="check"><input type="checkbox" name="is_active"> Aktifkan sekarang</label></form>`, foot: `<button class="btn" data-close>Batal</button><button class="btn btn-primary" data-save>Simpan</button>` });
    m.root.querySelector("[data-save]").addEventListener("click", async (e) => {
      const f = m.root.querySelector("#npf"); if (!f.reportValidity()) return; setLoading(e.target, true);
      try { await post("/api/admin/providers", { name: f.name.value.trim(), api_url: f.api_url.value.trim(), api_key_env: f.api_key_env.value.trim(), adapter: "smm_v2", is_active: f.is_active.checked }); m.close(); toast("Provider ditambahkan", "", "success"); vProviders(); }
      catch (err) { setLoading(e.target, false); showFieldErrors(f, err); toastError(err); }
    });
  });
}

/* ------------------------------------------------------------------ statistik */
async function vStats() {
  const g = routeGen; // pengaman: hasil request lama tidak boleh menimpa halaman lain
  let range = "7d";
  main().innerHTML = head("Statistics", "Seluruh angka dihitung langsung dari database. Pendapatan hanya dari transaksi SUCCESS.",
    `<div class="segmented" role="group">${["24h", "7d", "30d"].map((r) => `<button data-r="${r}" aria-pressed="${r === range}">${{ "24h": "24 jam", "7d": "7 hari", "30d": "30 hari" }[r]}</button>`).join("")}</div>`) +
    `<div class="grid-kpi" id="sk"></div><div class="grid grid-2"><section class="card stack"><h3 class="h3">Transaksi</h3><div class="chart-box"><canvas id="ca" role="img" aria-label="Grafik transaksi"></canvas></div></section>
     <section class="card stack"><h3 class="h3">Pendapatan</h3><div class="chart-box"><canvas id="cb" role="img" aria-label="Grafik pendapatan"></canvas></div></section></div>
     <section class="card stack"><h3 class="h3">Produk terlaris</h3><div id="top"></div></section><p class="hint">Diperbarui otomatis setiap ${POLL_STATS_MS / 1000} detik.</p>`;
  const Chart = await loadChartJs().catch(() => null);
  const load = async (rebuild) => {
    const { data } = await get(`/api/admin/stats?range=${range}`); const o = data.overview, S = data.series;
    if (g !== routeGen) return;
    $("#sk").innerHTML = kpi("Pengunjung", num(o.visitors), "globe", `${num(o.visitors_today)} hari ini`) + kpi("Pengguna", num(o.users), "users") + kpi("Transaksi", num(o.orders_total), "receipt") + kpi("Berhasil", num(o.orders_success), "checkCircle") + kpi("Pending", num(o.orders_pending), "clock") + kpi("Gagal", num(o.orders_failed), "xCircle") + kpi("Pendapatan", rupiah(o.revenue), "wallet") + kpi("Produk tersedia", num(o.products_available), "package") + kpi("Total stok", num(o.stock_total), "layers");
    $("#top").innerHTML = data.top_products.length ? table(["Produk", "#Terjual", "#Pendapatan"], data.top_products.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${num(p.orders)}</td><td class="num">${rupiah(p.revenue)}</td></tr>`)) : emptyState("Belum ada penjualan", "", "chart");
    if (!Chart) return;
    if (rebuild || !charts.length) {
      charts.forEach((c) => c.destroy()); const T = chartTheme();
      charts = [new Chart($("#ca"), { type: "bar", data: { labels: S.labels, datasets: [{ label: "Berhasil", data: S.success, backgroundColor: T.text, borderRadius: 4, stack: "s" }, { label: "Pending", data: S.pending, backgroundColor: T.muted, borderRadius: 4, stack: "s" }, { label: "Gagal", data: S.failed, backgroundColor: T.border, borderRadius: 4, stack: "s" }] }, options: T.options({ stacked: true }) }),
        new Chart($("#cb"), { type: "line", data: { labels: S.labels, datasets: [{ label: "Pendapatan", data: S.revenue, borderColor: T.text, backgroundColor: T.fill, fill: true, tension: .35, pointRadius: 0 }] }, options: T.options({ money: true }) })];
    } else { charts[0].data.labels = S.labels; [S.success, S.pending, S.failed].forEach((d, i) => (charts[0].data.datasets[i].data = d)); charts[0].update("none"); charts[1].data.labels = S.labels; charts[1].data.datasets[0].data = S.revenue; charts[1].update("none"); }
  };
  $$("[data-r]").forEach((b) => b.addEventListener("click", () => { range = b.dataset.r; $$("[data-r]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); load(true); }));
  await load(true); every(() => load(false), POLL_STATS_MS);
}

/* ------------------------------------------------------------------ maintenance */
async function vMaintenance() {
  const g = routeGen; // pengaman: hasil request lama tidak boleh menimpa halaman lain
  const render = async () => {
    const { data: m } = await get("/api/admin/maintenance");
    if (g !== routeGen) return;
    const editing = document.activeElement?.id === "mt-msg";
    const msgVal = editing ? $("#mt-msg").value : (m.message || "");
    main().innerHTML = head("Maintenance", "Tombol di bawah (dan di bagian atas setiap halaman admin) langsung berlaku tanpa perlu menyimpan. Pelanggan dialihkan otomatis dalam beberapa detik.") +
      `<section class="card stack"><div class="row-between wrap"><div class="stack-sm"><strong>Mode maintenance</strong><span data-mt-state></span></div>
        <label class="switch switch-lg"><input type="checkbox" data-mt-main ${m.enabled ? "checked" : ""} aria-label="Mode maintenance"><span></span></label></div>
        <div class="row wrap" style="gap:.5rem"><button class="btn ${m.enabled ? "" : "btn-danger"}" data-mt-on ${m.enabled ? "disabled" : ""}>${icon("wrench")} Aktifkan sekarang</button><button class="btn ${m.enabled ? "btn-primary" : ""}" data-mt-off ${m.enabled ? "" : "disabled"}>${icon("checkCircle")} Matikan sekarang</button></div>
        <div class="field"><label for="mt-msg">Pesan untuk pelanggan</label><textarea class="textarea" id="mt-msg" maxlength="500" placeholder="Kami sedang meningkatkan sistem. Kembali sekitar pukul 22.00 WITA.">${esc(msgVal)}</textarea></div>
        <button class="btn" data-save-msg style="justify-self:start">Simpan pesan</button>
        <p class="hint">Status disinkronkan real-time setiap 5 detik.</p></section>
      <section class="card stack"><h3 class="h3">Riwayat</h3>${m.logs.length ? table(["Waktu", "Status", "Pesan", "Admin"], m.logs.map((l) => `<tr><td>${dt(l.created_at)}</td><td>${statusBadge(l.enabled, "ON", "OFF")}</td><td style="white-space:normal">${esc(l.message || "")}</td><td>${esc(l.admin || "-")}</td></tr>`)) : '<p class="muted">Belum ada perubahan.</p>'}</section>`;
    applyMaintenanceUI(m); observeReveal(main());
    const msg = () => $("#mt-msg").value.trim();
    $("[data-mt-main]").addEventListener("change", async (e) => { const on = e.currentTarget.checked; e.currentTarget.checked = !on; await toggleMaintenance(on, msg()); });
    $("[data-mt-on]").addEventListener("click", () => toggleMaintenance(true, msg()));
    $("[data-mt-off]").addEventListener("click", () => toggleMaintenance(false, msg()));
    $("[data-save-msg]").addEventListener("click", async (e) => {
      setLoading(e.currentTarget, true);
      try { const { data } = await post("/api/admin/maintenance", { enabled: !!mtState?.enabled, message: msg() || null }); applyMaintenanceUI(data); toast("Pesan disimpan", "", "success"); render(); }
      catch (err) { setLoading(e.currentTarget, false); toastError(err); }
    });
  };
  await render();
  const onChange = () => { if (location.hash.startsWith("#maintenance")) render().catch(() => {}); };
  addEventListener("ayaka:mt-changed", onChange);
  const off = () => { removeEventListener("ayaka:mt-changed", onChange); removeEventListener("hashchange", off); };
  addEventListener("hashchange", off);
}

/* ------------------------------------------------------------------ API management */
async function vApi() {
  const g = routeGen; // pengaman: hasil request lama tidak boleh menimpa halaman lain
  const [{ data: keys }, { data: usage }] = await Promise.all([get("/api/admin/api-keys"), get("/api/admin/api-usage?limit=50")]);
  main().innerHTML = head("API Management", "Seluruh API key pengguna (hanya prefix yang terlihat; key disimpan sebagai hash SHA-256).", `<a class="btn" href="docs.html">${icon("file")} Dokumentasi</a>`) +
    `<section class="card stack"><h3 class="h3">API key</h3>${keys.length ? table(["Pemilik", "Nama", "Prefix", "Scope", "Status", "#Req 24j", "Limit/mnt", "Terakhir dipakai", ""], keys.map((k) => `<tr><td>@${esc(k.owner.username)}</td><td>${esc(k.name)}</td><td class="mono">${esc(k.prefix)}…</td><td style="white-space:normal;max-width:200px">${k.scopes.map((s) => `<span class="badge plain">${esc(s)}</span>`).join(" ")}</td><td>${statusBadge(k.status === "ACTIVE", "ACTIVE", k.status)}</td><td class="num">${num(k.requests_24h)}</td>
      <td><input class="input" type="number" min="1" max="6000" value="${k.rate_limit_per_minute}" data-rl="${esc(k.id)}" style="width:90px;height:34px" aria-label="Rate limit" ${k.status !== "ACTIVE" ? "disabled" : ""}></td><td>${k.last_used_at ? ago(k.last_used_at) : "-"}</td><td>${k.status === "ACTIVE" ? `<button class="btn btn-sm btn-danger" data-rv="${esc(k.id)}">Cabut</button>` : ""}</td></tr>`)) : emptyState("Belum ada API key", "Pengguna membuat API key dari halaman Pengaturan.", "key")}</section>
    <section class="card stack"><h3 class="h3">Log penggunaan API terbaru</h3>${usage.length ? table(["Waktu", "Key", "Method", "Path", "Status", "#Durasi"], usage.map((l) => `<tr><td>${dt(l.created_at)}</td><td>${esc(l.key || "-")}</td><td><span class="method ${l.method === "POST" ? "post" : ""}">${esc(l.method)}</span></td><td class="mono">${esc(l.path)}</td><td>${l.status < 400 ? `<span class="badge success">${l.status}</span>` : `<span class="badge failed">${l.status}</span>`}</td><td class="num">${num(l.duration_ms)} ms</td></tr>`)) : emptyState("Belum ada request API", "", "zap")}</section>`;
  $$("[data-rl]").forEach((i) => i.addEventListener("change", async () => { try { await patch(`/api/admin/api-keys/${i.dataset.rl}`, { rate_limit_per_minute: Number(i.value) }); toast("Rate limit diperbarui", "", "success"); } catch (e) { toastError(e); } }));
  $$("[data-rv]").forEach((b) => b.addEventListener("click", async () => { if (!(await confirmDialog("Cabut API key?", "Akses aplikasi pemilik key akan langsung terputus.", "Cabut", true))) return; try { await post(`/api/admin/api-keys/${b.dataset.rv}/revoke`); toast("API key dicabut", "", "success"); vApi(); } catch (e) { toastError(e); } }));
}

/* ------------------------------------------------------------------ pengaturan & audit */
async function vSettings() {
  const g = routeGen; // pengaman: hasil request lama tidak boleh menimpa halaman lain
  const [{ data: s }, { data: logs }] = await Promise.all([get("/api/admin/settings"), get("/api/admin/logs?limit=50")]);
  main().innerHTML = head("Settings", "Pengaturan toko, keamanan akun admin, dan audit log.") +
    `<div class="grid grid-2"><section class="card stack"><h3 class="h3">Informasi toko</h3><form id="sf" class="form-grid"><div class="field"><label>Nama toko</label><input class="input" name="name" maxlength="80" value="${esc(s.store?.name || "AYAKA STORE")}"></div>
      <div class="field"><label>Kontak dukungan</label><input class="input" name="support_contact" maxlength="200" value="${esc(s.store?.support_contact || "")}" placeholder="WhatsApp / email / Telegram"></div><button class="btn btn-primary" type="submit" style="justify-self:start">Simpan</button></form></section>
    <section class="card stack"><h3 class="h3">Status integrasi</h3><dl class="kv"><dt>Top Up Saldo</dt><dd>${s.topup?.enabled ? `Aktif · BuatQris QRIS${s.topup.sandbox ? " (sandbox)" : ""}` : "Nonaktif (isi BUATQRIS_ACCOUNT_ID & BUATQRIS_SECRET_TOKEN di Vercel)"}</dd><dt>Maintenance</dt><dd>${s.maintenance.enabled ? "ON" : "OFF"}</dd></dl>
      <div class="divider"></div><h3 class="h3">Ganti password admin</h3><form id="cp" class="form-grid" novalidate><input class="input" type="password" name="current_password" placeholder="Password saat ini" required autocomplete="current-password"><input class="input" type="password" name="new_password" placeholder="Password baru (min 8)" minlength="8" required autocomplete="new-password"><button class="btn" type="submit" style="justify-self:start">Perbarui</button></form></section></div>
    <section class="card stack"><h3 class="h3">Audit log admin</h3>${logs.length ? table(["Waktu", "Admin", "Aksi", "Entitas", "IP", "Detail"], logs.map((l) => `<tr><td>${dt(l.created_at)}</td><td>${esc(l.admin || "-")}</td><td class="mono">${esc(l.action)}</td><td>${esc(l.entity_type || "")}</td><td class="mono">${esc(l.ip || "")}</td><td class="mono" style="white-space:normal;max-width:320px;font-size:.75rem">${esc(JSON.stringify(l.details || {}).slice(0, 200))}</td></tr>`)) : emptyState("Belum ada aktivitas", "", "shield")}</section>`;
  const wa = s.whatsapp_channel || {};
  main().querySelector(".grid.grid-2").insertAdjacentHTML("beforeend", `<section class="card stack"><h3 class="h3">Pop-up saluran WhatsApp</h3>
    <form id="waf" class="form-grid" novalidate>
      <label class="row" style="gap:.5rem"><input type="checkbox" name="enabled" ${wa.enabled !== false ? "checked" : ""}> Tampilkan pop-up saat website dibuka</label>
      <div class="field"><label>Link saluran</label><input class="input" name="url" maxlength="300" value="${esc(wa.url || "")}" placeholder="https://whatsapp.com/channel/..."><div class="field-error"></div></div>
      <div class="field"><label>Judul</label><input class="input" name="title" maxlength="120" value="${esc(wa.title || "")}"></div>
      <div class="field"><label>Pesan</label><textarea class="input" name="message" rows="3" maxlength="400">${esc(wa.message || "")}</textarea></div>
      <button class="btn btn-primary" type="submit" style="justify-self:start">Simpan</button></form></section>`);
  $("#waf").addEventListener("submit", async (e) => { e.preventDefault(); const f = e.target; showFieldErrors(f, null);
    try { await patch("/api/admin/settings/whatsapp", { enabled: f.enabled.checked, url: f.url.value.trim(), title: f.title.value.trim(), message: f.message.value.trim() }); toast("Pop-up WhatsApp disimpan", "", "success"); }
    catch (err) { showFieldErrors(f, err); toastError(err); } });
  $("#sf").addEventListener("submit", async (e) => { e.preventDefault(); const f = e.target; try { await patch("/api/admin/settings/store", { name: f.name.value.trim() || null, support_contact: f.support_contact.value.trim() || null }); toast("Pengaturan toko disimpan", "", "success"); } catch (err) { toastError(err); } });
  $("#cp").addEventListener("submit", async (e) => { e.preventDefault(); const f = e.target; if (!f.reportValidity()) return; try { await changePassword(f.current_password.value, f.new_password.value); f.reset(); toast("Password diperbarui", "", "success"); } catch (err) { toastError(err); } });
}
