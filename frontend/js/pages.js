// Halaman pengguna: login/daftar, dashboard, transaksi, statistik, top up, profil, pengaturan, docs, maintenance.
import { get, patch, post, del, upload } from "./api.js";
import { POLL_STATS_MS } from "./config.js";
import { API_BASE } from "./config.js";
import { githubIcon, googleIcon, publicConfig, turnstileWidget } from "./gate.js";
import { changePassword, currentSession, loadSession, login, logout, register, updateSessionUser } from "./auth.js";
import { $, $$, SOCIAL_LOGOS, fillMarquee, fillGameMarquee, ago, applyTheme, avatar, badge, brand, chartTheme, confirmDialog, copyText, dt, emptyState, esc, icon,
         loadChartJs, logo, modal, num, observeReveal, refreshBalance, rupiah, setLoading, setTheme, showFieldErrors,
         toast, toastError, linkify, qrisPaymentModal } from "./app.js";
import * as appNs from "./app.js";   // fitur opsional dipanggil aman (?.) bila app.js versi lama masih ter-cache

const safeNext = (n) => (n && /^[a-z0-9_-]+\.html(\?[\w=&%.\-]*)?$/i.test(n) ? n : null);
const kpi = (label, value, ic, sub = "") => `<div class="card kpi"><span class="kpi-label">${icon(ic)}${esc(label)}</span><span class="kpi-value">${value}</span>${sub ? `<span class="hint">${sub}</span>` : ""}</div>`;
const pageHead = (title, sub, actions = "") => `<div class="page-head reveal"><div><h2>${esc(title)}</h2>${sub ? `<p>${esc(sub)}</p>` : ""}</div>${actions ? `<div class="row wrap">${actions}</div>` : ""}</div>`;
const main = () => $("#main");

/* =================================================================== LOGIN / DAFTAR */
const OAUTH_ERR = {
  github_disabled: "Login GitHub belum dikonfigurasi oleh admin.",
  turnstile: "Verifikasi Cloudflare gagal atau kedaluwarsa. Silakan ulangi.",
  state: "Sesi login GitHub kedaluwarsa atau tidak valid. Silakan coba lagi.",
  github_token: "GitHub menolak permintaan login. Silakan coba lagi.",
  github_unreachable: "Tidak dapat terhubung ke GitHub. Coba beberapa saat lagi.",
  github_profile: "Profil GitHub tidak dapat dibaca.",
  admin_link: "Email GitHub ini terdaftar sebagai akun admin. Admin wajib masuk dengan password.",
  email_conflict: "Email GitHub sudah dipakai akun lain yang belum terverifikasi. Masuk dengan password terlebih dahulu.",
  disabled: "Akun Anda sedang dinonaktifkan.",
  github_denied: "Anda membatalkan izin login GitHub.",
};
const OAUTH_ERR_GOOGLE = {
  google_disabled: "Login Google belum dikonfigurasi oleh admin.",
  turnstile: "Verifikasi Cloudflare gagal atau kedaluwarsa. Silakan ulangi.",
  state: "Sesi login Google kedaluwarsa atau tidak valid. Silakan coba lagi.",
  google_token: "Google menolak permintaan login. Silakan coba lagi.",
  google_unreachable: "Tidak dapat terhubung ke Google. Coba beberapa saat lagi.",
  google_profile: "Profil Google tidak dapat dibaca.",
  google_email: "Email akun Google belum terverifikasi.",
  admin_link: "Email Google ini terdaftar sebagai akun admin. Admin wajib masuk dengan password.",
  disabled: "Akun Anda sedang dinonaktifkan.",
  google_denied: "Anda membatalkan izin login Google.",
};

let catalogCache = null;
async function fillShowcase() {
  fillMarquee(document.querySelector('[data-mq="social"]'), SOCIAL_LOGOS);
  fillMarquee(document.querySelector('[data-mq="top"]'), []);   // tampil langsung, lalu diganti katalog
  try {
    catalogCache = catalogCache || (await get("/api/catalog")).data;
    const all = catalogCache.flatMap((c) => c.products);
    // Baris atas (berjalan ke kiri): app premium + game; baris bawah (ke kanan): sosial media
    fillMarquee(document.querySelector('[data-mq="top"]'), all.filter((p) => ["app-premium", "game-topup"].includes(p.category.slug)));
  } catch { fillMarquee(document.querySelector('[data-mq="top"]'), []); }
}

export async function initLogin() {
  const params = new URLSearchParams(location.search);
  const next = safeNext(params.get("next")) || "dashboard.html";
  if (currentSession()) { location.replace(next); return; }
  let mode = params.get("mode") === "register" ? "register" : "login";
  const root = $("#app");
  let firstRender = true;
  const render = () => {
    root.innerHTML = `<div class="auth-wrap"><div class="auth-card">
      <div class="row-between">${brand()}<div class="segmented" role="group" aria-label="Tema">${["system", "dark", "light"].map((t) => `<button type="button" data-theme-set="${t}" aria-pressed="${(document.documentElement.dataset.themePref || "system") === t}" title="${{ system: "Sistem", dark: "Gelap", light: "Terang" }[t]}">${icon({ system: "monitor", dark: "moon", light: "sun" }[t])}<span class="sr-only">${t}</span></button>`).join("")}</div></div>
      <div class="card stack">
        <div class="tabs" role="tablist"><button class="tab" role="tab" data-mode="login" aria-selected="${mode === "login"}">Masuk</button><button class="tab" role="tab" data-mode="register" aria-selected="${mode === "register"}">Daftar</button></div>
        <div><h2 class="h2">${mode === "login" ? "Selamat datang kembali" : "Buat akun baru"}</h2><p class="muted">${mode === "login" ? "Masuk untuk mengelola pesanan dan saldo Anda." : "Daftar gratis untuk mulai bertransaksi di AYAKA STORE."}</p></div>
        <form id="auth-form" class="form-grid" novalidate>
          ${mode === "register" ? `
          <div class="field"><label for="full_name">Nama lengkap</label><input class="input" id="full_name" name="full_name" required minlength="2" maxlength="120" autocomplete="name"><div class="field-error"></div></div>
          <div class="field"><label for="username">Username</label><input class="input" id="username" name="username" required minlength="3" maxlength="30" pattern="[A-Za-z0-9_.]+" autocomplete="username"><div class="hint">3–30 karakter: huruf, angka, titik, garis bawah.</div><div class="field-error"></div></div>
          <div class="field"><label for="email">Email</label><input class="input" id="email" name="email" type="email" required maxlength="254" autocomplete="email"><div class="field-error"></div></div>` : `
          <div class="field"><label for="login">Username atau email</label><input class="input" id="login" name="login" required maxlength="254" autocomplete="username" autofocus><div class="field-error"></div></div>`}
          <div class="field"><label for="password">Password</label><input class="input" id="password" name="password" type="password" required minlength="${mode === "register" ? 8 : 1}" maxlength="128" autocomplete="${mode === "register" ? "new-password" : "current-password"}">${mode === "register" ? '<div class="hint">Minimal 8 karakter, kombinasi huruf dan angka.</div>' : ""}<div class="field-error"></div></div>
          ${mode === "login" ? `<label class="check-line" for="terms"><input type="checkbox" id="terms" name="terms" value="1"><span>Saya setuju dengan <b>Syarat &amp; Ketentuan</b> serta <b>Kebijakan Privasi</b> AYAKA STORE.</span></label>
          <div class="field-error" data-terms-error></div>` : ""}
          <div data-ts hidden></div>
          <button class="btn btn-primary btn-lg btn-block" type="submit">${mode === "login" ? "Masuk" : "Daftar"}</button>
        </form>
        <div data-oauth-wrap hidden><div class="oauth-sep">atau</div>
          <div class="oauth-list">
            <button class="btn btn-lg btn-github btn-google" type="button" data-gg hidden>${googleIcon()} ${mode === "login" ? "Masuk" : "Daftar"} dengan Google</button>
            <button class="btn btn-lg btn-github" type="button" data-gh hidden>${githubIcon()} ${mode === "login" ? "Masuk" : "Daftar"} dengan GitHub</button>
          </div></div>
      </div>
      <p class="hint" style="text-align:center"><a href="index.html">← Kembali ke beranda</a></p></div>
      <section class="auth-showcase" aria-label="Produk di AYAKA STORE">
        <p class="auth-showcase-title">App premium, top up game, dan layanan sosial media dalam satu akun</p>
        <div class="marquee"><div class="marquee-track" data-mq="top"></div></div>
        <div class="marquee reverse"><div class="marquee-track" data-mq="social"></div></div>
      </section></div>`;
    fillShowcase();
    // Animasi masuk gaya Izzxd: elemen kartu muncul bergantian (naik + skala, expo-out).
    // Render pertama: seluruh kartu. Ganti tab Masuk/Daftar: cukup judul & isi form agar terasa ringan.
    {
      const en = appNs.enter;
      if (en) {
        const card = root.querySelector(".auth-card > .card");
        const els = firstRender
          ? [root.querySelector(".auth-card > .row-between"), ...card.children, ...card.querySelectorAll("#auth-form > *"), root.querySelector(".auth-card > .hint"), root.querySelector(".auth-showcase")]
          : [card.children[1], ...card.querySelectorAll("#auth-form > *")];
        els.filter((el) => el && !el.hidden && el.id !== "auth-form").slice(0, 16)
          .forEach((el, k) => en(el, firstRender ? null : { opacity: 0, transform: "translateY(10px)" }, firstRender ? 620 : 420, (firstRender ? 80 : 0) + k * (firstRender ? 55 : 35)));
      }
      firstRender = false;
    }
    $$("[data-mode]").forEach((b) => b.addEventListener("click", () => { mode = b.dataset.mode; history.replaceState(null, "", mode === "register" ? "login.html?mode=register" : "login.html"); render(); }));
    const form = $("#auth-form");
    const tsP = turnstileWidget($("[data-ts]"), { action: mode });
    const needToken = async () => {
      const ts = await tsP;
      if (ts.enabled && !ts.token()) { toast("Verifikasi diperlukan", "Selesaikan verifikasi Cloudflare terlebih dahulu.", "error"); return false; }
      return ts;
    };
    // Checkbox persetujuan wajib: tanpa dicentang, login (password, Google & GitHub) digagalkan.
    const termsBox = form.querySelector("#terms");
    const termsError = form.querySelector("[data-terms-error]");
    const requireTerms = () => {
      if (mode !== "login") return true;
      if (termsBox?.checked) {
        termsBox.closest(".check-line")?.classList.remove("invalid");
        if (termsError) termsError.textContent = "";
        return true;
      }
      termsBox?.closest(".check-line")?.classList.add("invalid");
      if (termsError) termsError.textContent = "Centang persetujuan ini dulu supaya bisa masuk.";
      toast("Persetujuan diperlukan", "Centang kotak Syarat & Ketentuan sebelum masuk.", "error");
      termsBox?.focus();
      return false;
    };
    termsBox?.addEventListener("change", () => {
      if (!termsBox.checked) return;
      termsBox.closest(".check-line")?.classList.remove("invalid");
      if (termsError) termsError.textContent = "";
    });
    const oauthStart = (provider) => async () => {
      if (!requireTerms()) return;
      const ts = await needToken(); if (!ts) return;
      const q = new URLSearchParams({ next });
      if (ts.enabled) q.set("ts", ts.token());
      location.href = API_BASE + `/api/auth/${provider}/start?` + q;
    };
    publicConfig().then((cfg) => {
      if (!cfg.github_login && !cfg.google_login) return;
      $("[data-oauth-wrap]").hidden = false;
      if (cfg.google_login) { const b = $("[data-gg]"); b.hidden = false; b.addEventListener("click", oauthStart("google")); }
      if (cfg.github_login) { const b = $("[data-gh]"); b.hidden = false; b.addEventListener("click", oauthStart("github")); }
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault(); showFieldErrors(form, null);
      if (!form.reportValidity()) { appNs.shake?.(form.closest(".card")); return; }
      if (!requireTerms()) { appNs.shake?.(termsBox?.closest(".check-line")); return; }
      const ts = await needToken(); if (!ts) return;
      const btn = form.querySelector("button[type=submit]"); setLoading(btn, true);
      const fd = Object.fromEntries(new FormData(form));
      delete fd["cf-turnstile-response"];
      delete fd.terms;
      const token = ts.enabled ? ts.token() : null;
      try {
        const s = mode === "login" ? await login(fd.login.trim(), fd.password, token) : await register({ ...fd, username: fd.username.trim(), email: fd.email.trim(), turnstile_token: token });
        if (s.settings?.theme) applyTheme(s.settings.theme);
        toast(mode === "login" ? "Berhasil masuk" : "Akun dibuat", "", "success");
        const admin = s.user.roles.includes("admin");
        location.href = admin && !params.get("next") ? "admin.html" : next;
      } catch (err) { setLoading(btn, false); ts.reset(); showFieldErrors(form, err); toastError(err); appNs.shake?.(form.closest(".card")); }
    });
  };
  render();
  const oe = params.get("oauth_error");
  if (oe) {
    const google = params.get("provider") === "google";
    toast(google ? "Login Google gagal" : "Login GitHub gagal",
      (google ? OAUTH_ERR_GOOGLE : OAUTH_ERR)[oe] || `Terjadi kesalahan saat masuk dengan ${google ? "Google" : "GitHub"}.`, "error");
    params.delete("oauth_error"); params.delete("provider"); history.replaceState(null, "", "login.html" + (params.toString() ? "?" + params : ""));
  }
}

/** Ringkas user agent menjadi "Chrome · Android" agar daftar sesi tetap pas di kotak. */
function deviceInfo(ua = "") {
  ua = ua || "";
  const os = /Android/i.test(ua) ? "Android" : /iPhone|iPad|iPod/i.test(ua) ? "iOS" : /Windows/i.test(ua) ? "Windows" : /Mac OS X|Macintosh/i.test(ua) ? "macOS" : /CrOS/i.test(ua) ? "ChromeOS" : /Linux/i.test(ua) ? "Linux" : "";
  const br = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : /curl|python|okhttp|axios/i.test(ua) ? "Aplikasi / API" : "";
  const label = [br, os].filter(Boolean).join(" · ") || "Perangkat tidak dikenal";
  return { label, mobile: /Mobi|Android|iPhone|iPad/i.test(ua) };
}

/* =================================================================== DASHBOARD */
export async function initDashboard() {
  const s = currentSession();
  main().innerHTML = pageHead(`Halo, ${s.user.full_name || s.user.username}`, "Ringkasan akun dan aktivitas transaksi Anda.", `<a class="btn btn-primary" href="products.html">${icon("cart")} Belanja</a>`) +
    `<a class="card voucher-promo reveal" href="redeem.html" data-voucher-promo hidden aria-live="off"></a>
     <section class="card game-promo reveal" aria-label="Top up game populer">
       <div class="game-promo-text">
         <span class="hero-pill"><b>Top Up</b> Proses otomatis 24 jam</span>
         <h3 class="h3">Top up game favorit Anda dalam hitungan detik</h3>
         <p class="muted">Isi Diamond Mobile Legends dan Free Fire, Genesis Crystal Genshin Impact, Token Honor of Kings, serta CP Call of Duty Mobile dengan harga bersaing. Cukup masukkan ID game, pilih nominal, lalu bayar memakai saldo akun. Pesanan diproses otomatis dan statusnya bisa dipantau langsung dari menu Transaksi.</p>
         <ul class="game-promo-points"><li>${icon("checkCircle")} Proses instan dan otomatis</li><li>${icon("checkCircle")} Harga transparan tanpa biaya tersembunyi</li><li>${icon("checkCircle")} Riwayat transaksi lengkap dan real-time</li></ul>
         <div class="row wrap"><a class="btn btn-primary btn-sm" href="products.html?category=game-topup">${icon("game")} Top up sekarang</a><a class="btn btn-sm" href="products.html?category=app-premium">${icon("app")} App premium</a></div>
       </div>
       <div class="marquee game-marquee" aria-label="Game yang tersedia"><div class="marquee-track" id="game-marquee"></div></div>
     </section>
     <div class="grid-kpi reveal" id="kpis">${Array.from({ length: 6 }, () => '<div class="skeleton" style="height:96px;border-radius:14px"></div>').join("")}</div>
     <div class="grid grid-2"><section class="card stack reveal"><div class="row-between"><h3 class="h3">Transaksi terbaru</h3><a class="btn btn-ghost btn-sm" href="transactions.html">Semua ${icon("arrowRight")}</a></div><div id="recent"></div></section>
     <section class="card stack reveal"><h3 class="h3">Status akun</h3><dl class="kv" id="account"></dl><div class="divider"></div><div class="row wrap"><a class="btn btn-sm" href="profile.html">${icon("user")} Profil</a><a class="btn btn-sm" href="settings.html">${icon("key")} API Key</a><a class="btn btn-sm" href="topup.html">${icon("wallet")} Top Up</a></div></section></div>`;
  const load = async () => {
    const { data } = await get("/api/me/dashboard");
    const st = data.stats; refreshBalance(data.balance);
    $("#kpis").innerHTML = kpi("Saldo", rupiah(data.balance), "wallet") + kpi("Total transaksi", num(st.total_orders), "receipt") +
      kpi("Total pengeluaran", rupiah(st.total_spent), "chart", "Hanya transaksi SUCCESS") + kpi("Berhasil", num(st.success_orders), "checkCircle") +
      kpi("Pending / diproses", num(st.pending_orders), "clock") + kpi("Gagal / batal", num(st.failed_orders), "xCircle");
    $("#recent").innerHTML = data.recent_orders.length ? `<div class="stack-sm">${data.recent_orders.map((o) => `<a class="row-between notif-item" href="transactions.html?order=${esc(o.id)}"><span class="row">${logo(o.product, "sm")}<span class="stack-sm" style="gap:0"><strong>${esc(o.product.name)}</strong><small class="faint">${esc(o.order_number)} · ${ago(o.created_at)}</small></span></span><span class="stack-sm" style="gap:.2rem;justify-items:end">${badge(o.status)}<small class="mono">${rupiah(o.total_amount)}</small></span></a>`).join("")}</div>` : emptyState("Belum ada transaksi", "Pesanan Anda akan muncul di sini.", "receipt");
    $("#account").innerHTML = `<dt>Status</dt><dd>${badge(data.account.status === "AKTIF" ? "SUCCESS" : "FAILED").replace(/SUCCESS|FAILED/, data.account.status)}</dd><dt>Username</dt><dd>@${esc(s.user.username)}</dd><dt>Email</dt><dd>${esc(s.user.email)}</dd><dt>Bergabung</dt><dd>${dt(data.account.member_since, false)}</dd><dt>Notifikasi belum dibaca</dt><dd>${num(data.unread_notifications)}</dd>`;
  };
  appNs.refreshVoucherBadge?.();
  fillGameMarquee($("#game-marquee"));
  try { await load(); } catch (e) { toastError(e); }
  observeReveal();
  setInterval(() => { if (!document.hidden) load().catch(() => {}); }, POLL_STATS_MS);
}

/* =================================================================== TRANSAKSI */
export async function initTransactions() {
  const params = new URLSearchParams(location.search);
  let tab = params.get("tab") === "mutasi" ? "mutasi" : "orders", status = "", page = 1;
  main().innerHTML = pageHead("Riwayat Transaksi", "Semua pesanan dan mutasi saldo tercatat permanen di database.") +
    `<div class="card stack reveal"><div class="tabs" role="tablist"><button class="tab" data-tab="orders" role="tab">Pesanan</button><button class="tab" data-tab="mutasi" role="tab">Mutasi saldo</button></div>
     <div class="chips" id="status-chips"></div><div id="tx-body"></div><div class="row-between" id="pager"></div></div>`;
  const chips = $("#status-chips");
  chips.innerHTML = ["", "PENDING", "PROCESSING", "SUCCESS", "FAILED", "CANCELLED"].map((s) => `<button class="chip" data-status="${s}" aria-pressed="${s === status}">${s || "Semua"}</button>`).join("");
  chips.addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (!c) return; status = c.dataset.status; page = 1; $$(".chip", chips).forEach((x) => x.setAttribute("aria-pressed", String(x === c))); load(); });
  $$("[data-tab]").forEach((b) => b.addEventListener("click", () => { tab = b.dataset.tab; page = 1; load(); }));
  const pager = (total, per) => {
    const pages = Math.max(1, Math.ceil(total / per));
    $("#pager").innerHTML = `<span class="hint">${num(total)} data · halaman ${page}/${pages}</span><div class="row"><button class="btn btn-sm" data-pg="-1" ${page <= 1 ? "disabled" : ""}>${icon("chevronLeft")}</button><button class="btn btn-sm" data-pg="1" ${page >= pages ? "disabled" : ""}>${icon("chevronRight")}</button></div>`;
    $$("[data-pg]").forEach((b) => b.addEventListener("click", () => { page += Number(b.dataset.pg); load(); }));
  };
  const load = async () => {
    $$("[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
    chips.classList.toggle("hidden", tab !== "orders");
    const body = $("#tx-body"); body.innerHTML = '<div class="skeleton sk-line"></div><div class="skeleton sk-line"></div><div class="skeleton sk-line"></div>';
    try {
      if (tab === "orders") {
        const r = await get(`/api/me/orders?page=${page}&per_page=15${status ? "&status=" + status : ""}`);
        body.innerHTML = r.data.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>No. Pesanan</th><th>Produk</th><th>Paket</th><th>Status</th><th class="num">Total</th><th>Waktu</th><th></th></tr></thead><tbody>
          ${r.data.map((o) => `<tr><td class="mono">${esc(o.order_number)}</td><td><span class="row">${logo(o.product, "sm")}${esc(o.product.name)}</span></td><td>${esc(o.items[0]?.package_name || "")} ${o.items[0]?.quantity > 1 ? "× " + num(o.items[0].quantity) : ""}</td><td>${badge(o.status)}</td><td class="num">${rupiah(o.total_amount)}</td><td>${dt(o.created_at)}</td><td><button class="btn btn-ghost btn-sm" data-open="${esc(o.id)}">Detail</button></td></tr>`).join("")}</tbody></table></div>`
          : emptyState("Belum ada pesanan", status ? "Tidak ada pesanan dengan status ini." : "Pesanan Anda akan tercatat di sini.", "receipt");
        $$("[data-open]", body).forEach((b) => b.addEventListener("click", () => openOrder(b.dataset.open, load)));
        pager(r.meta.total ?? r.data.length, 15);
      } else {
        const r = await get(`/api/me/transactions?page=${page}&per_page=20`);
        body.innerHTML = r.data.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Waktu</th><th>Jenis</th><th>Keterangan</th><th class="num">Jumlah</th><th class="num">Saldo akhir</th></tr></thead><tbody>
          ${r.data.map((t) => `<tr><td>${dt(t.created_at)}</td><td><span class="badge plain">${esc(t.type)}</span></td><td>${esc(t.description || "")}</td><td class="num" style="color:${t.amount < 0 ? "var(--bad)" : "var(--ok)"}">${t.amount < 0 ? "−" : "+"}${rupiah(Math.abs(t.amount))}</td><td class="num">${rupiah(t.balance_after)}</td></tr>`).join("")}</tbody></table></div>`
          : emptyState("Belum ada mutasi saldo", "Penambahan dan pemotongan saldo akan tercatat di sini.", "wallet");
        pager(r.meta.total ?? r.data.length, 20);
      }
    } catch (e) { body.innerHTML = emptyState("Gagal memuat", e.message, "alert"); }
  };
  await load(); observeReveal();
  if (params.get("order")) openOrder(params.get("order"), load);
  setInterval(() => { if (!document.hidden && !$(".modal-backdrop") && tab === "orders") load(); }, POLL_STATS_MS * 2);
}

async function openOrder(id, reload) {
  let o;
  try { o = (await get(`/api/me/orders/${encodeURIComponent(id)}`)).data; } catch (e) { toastError(e); return; }
  const it = o.items[0] || {};
  const target = Object.entries(o.target || {}).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("");
  const m = modal({ title: `Pesanan ${o.order_number}`, wide: true, body: `<div class="stack">
    <div class="row">${logo(o.product)}<div class="stack-sm" style="gap:.2rem"><strong>${esc(o.product.name)}</strong><span>${badge(o.status)}</span></div></div>
    <dl class="kv"><dt>Paket</dt><dd>${esc(it.package_name || "")}</dd><dt>Jumlah</dt><dd>${num(it.quantity)}</dd><dt>Harga</dt><dd>${rupiah(it.unit_price)}${it.pricing_mode === "PER_1000" ? " / 1.000" : ""}</dd><dt>Total</dt><dd>${rupiah(o.total_amount)}</dd>${target}${o.note ? `<dt>Catatan</dt><dd>${esc(o.note)}</dd>` : ""}<dt>Dibuat</dt><dd>${dt(o.created_at)}</dd>${o.completed_at ? `<dt>Selesai</dt><dd>${dt(o.completed_at)}</dd>` : ""}
      ${o.provider ? `<dt>Status provider</dt><dd>${esc(o.provider.status || "-")}${o.provider.remains != null ? ` · sisa ${num(o.provider.remains)}` : ""}</dd>` : ""}</dl>
    ${o.delivery_note ? `<div class="stack-sm"><span class="label">Detail akun / pengiriman</span><div class="secret-box" style="white-space:pre-wrap;word-break:break-word">${linkify(o.delivery_note)}</div><button class="btn btn-sm" data-copy-delivery style="justify-self:start">${icon("copy")} Salin</button></div>` : ""}
    ${o.failure_reason ? `<div class="notice">${icon("alert")}<span>${esc(o.failure_reason)}</span></div>` : ""}
    ${o.qris ? `<div class="notice">${icon("info")}<span>Menunggu pembayaran QRIS. Buka QR di bawah, lalu bayar sesuai nominal.</span></div>` : ""}
    ${o.payment_method === "QRIS" && o.payment_status === "PAID" && !o.delivery_note && o.status === "PROCESSING" ? `<div class="notice">${icon("clock")}<span>Pembayaran sudah diterima. Akun sedang disiapkan admin.</span></div>` : ""}
    <div class="stack-sm"><span class="label">Riwayat status</span><div class="timeline">${(o.timeline || []).map((t) => `<div class="tl"><strong>${esc(t.to)}</strong> ${t.message ? "— " + esc(t.message) : ""}<small>${dt(t.at)} · ${esc(t.actor)}</small></div>`).join("") || '<span class="hint">-</span>'}</div></div></div>`,
    foot: `${o.qris ? '<button class="btn btn-primary" data-qris>Lihat QR pembayaran</button>' : ""}${o.status === "PENDING" ? '<button class="btn btn-danger" data-cancel>Batalkan pesanan</button>' : ""}<button class="btn" data-close>Tutup</button>` });
  m.root.querySelector("[data-copy-delivery]")?.addEventListener("click", () => copyText(o.delivery_note));
  m.root.querySelector("[data-qris]")?.addEventListener("click", () => qrisPaymentModal(o, o.qris));
  m.root.querySelector("[data-cancel]")?.addEventListener("click", async (e) => {
    const msg = o.payment_status === "PAID"
      ? "Pembayaran yang sudah masuk tidak otomatis kembali. Hubungi admin untuk pengembalian dana."
      : "Pesanan akan dibatalkan dan stok dikembalikan.";
    if (!(await confirmDialog("Batalkan pesanan?", msg, "Batalkan", true))) return;
    setLoading(e.target, true);
    try { await post(`/api/me/orders/${o.id}/cancel`); m.close(); toast("Pesanan dibatalkan", "", "success"); reload?.(); }
    catch (err) { setLoading(e.target, false); toastError(err); }
  });
}

/* =================================================================== STATISTIK */
export async function initStatistics() {
  let range = "7d"; let charts = [];
  main().innerHTML = pageHead("Statistik", "Aktivitas transaksi Anda, dihitung langsung dari database.",
    `<div class="segmented" role="group" aria-label="Rentang waktu">${["24h", "7d", "30d"].map((r) => `<button data-range="${r}" aria-pressed="${r === range}">${{ "24h": "24 jam", "7d": "7 hari", "30d": "30 hari" }[r]}</button>`).join("")}</div>`) +
    `<div class="grid-kpi reveal" id="skpi"></div>
     <div class="grid grid-2"><section class="card stack reveal"><h3 class="h3">Jumlah transaksi</h3><div class="chart-box"><canvas id="c-orders" aria-label="Grafik jumlah transaksi" role="img"></canvas></div></section>
     <section class="card stack reveal"><h3 class="h3">Pengeluaran (SUCCESS)</h3><div class="chart-box"><canvas id="c-spend" aria-label="Grafik pengeluaran" role="img"></canvas></div></section></div>
     <section class="card stack reveal"><h3 class="h3">Per kategori</h3><div id="by-cat"></div></section>
     <p class="hint">Diperbarui otomatis setiap ${POLL_STATS_MS / 1000} detik.</p>`;
  let Chart;
  try { Chart = await loadChartJs(); } catch (e) { toastError(e); }
  $$("[data-range]").forEach((b) => b.addEventListener("click", () => { range = b.dataset.range; $$("[data-range]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); load(true); }));
  const load = async (rebuild = false) => {
    const { data } = await get(`/api/me/stats?range=${range}`);
    const S = data.series, sum = (a) => a.reduce((x, y) => x + y, 0);
    $("#skpi").innerHTML = kpi("Transaksi", num(sum(S.total)), "receipt") + kpi("Berhasil", num(sum(S.success)), "checkCircle") + kpi("Pending", num(sum(S.pending)), "clock") + kpi("Pengeluaran", rupiah(sum(S.revenue)), "wallet");
    $("#by-cat").innerHTML = data.by_category.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Kategori</th><th class="num">Pesanan</th><th class="num">Pengeluaran</th></tr></thead><tbody>${data.by_category.map((c) => `<tr><td>${esc(c.name)}</td><td class="num">${num(c.orders)}</td><td class="num">${rupiah(c.spent)}</td></tr>`).join("")}</tbody></table></div>` : emptyState("Belum ada data", "Statistik muncul setelah Anda bertransaksi.", "chart");
    if (!Chart) return;
    if (rebuild || !charts.length) {
      charts.forEach((c) => c.destroy());
      const T = chartTheme();
      charts = [
        new Chart($("#c-orders"), { type: "bar", data: { labels: S.labels, datasets: [
          { label: "Berhasil", data: S.success, backgroundColor: T.text, borderRadius: 4, stack: "s" },
          { label: "Pending", data: S.pending, backgroundColor: T.muted, borderRadius: 4, stack: "s" },
          { label: "Gagal", data: S.failed, backgroundColor: T.border, borderRadius: 4, stack: "s" }] }, options: T.options({ stacked: true }) }),
        new Chart($("#c-spend"), { type: "line", data: { labels: S.labels, datasets: [{ label: "Pengeluaran", data: S.revenue, borderColor: T.text, backgroundColor: T.fill, fill: true, tension: .35, pointRadius: 0 }] }, options: T.options({ money: true }) }),
      ];
    } else {
      charts[0].data.labels = S.labels; [S.success, S.pending, S.failed].forEach((d, i) => (charts[0].data.datasets[i].data = d)); charts[0].update("none");
      charts[1].data.labels = S.labels; charts[1].data.datasets[0].data = S.revenue; charts[1].update("none");
    }
  };
  try { await load(true); } catch (e) { toastError(e); }
  addEventListener("ayaka:theme", () => load(true).catch(() => {}));
  setInterval(() => { if (!document.hidden) load().catch(() => {}); }, POLL_STATS_MS);
  observeReveal();
}

/* =================================================================== TOP UP SALDO */
/* =================================================================== REDEEM CODE */
const VOUCHER_STATE = { AVAILABLE: ["Bisa dipakai", "success"], USED: ["Sudah dipakai", "disabled"], EXPIRED: ["Kedaluwarsa", "failed"],
  EXHAUSTED: ["Kuota habis", "failed"], DISABLED: ["Nonaktif", "disabled"] };
export async function initRedeem() {
  main().innerHTML = pageHead("Redeem Code", "Tukarkan kode diskon AYAKA untuk memotong harga pembelian produk.") + `
    <section class="card stack reveal redeem-card">
      <div class="row" style="gap:.8rem;align-items:center"><span class="redeem-ic">${icon("gift")}</span>
        <div><h3 class="h3" style="margin:0">Punya kode diskon?</h3><p class="hint" style="margin:.2rem 0 0">Contoh format: <span class="mono">AYAKA-7KQ2M9XP</span></p></div></div>
      <form id="redeem-form" class="redeem-form" novalidate>
        <div class="field" style="flex:1;min-width:0;margin:0"><label class="sr-only" for="redeem-code">Kode diskon</label>
          <input class="input mono" id="redeem-code" name="discount_code" placeholder="AYAKA-XXXXXXXX" maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" required style="text-transform:uppercase;letter-spacing:.06em"><div class="field-error"></div></div>
        <button class="btn btn-primary" type="submit">${icon("check")} Tukarkan</button>
      </form>
      <div id="redeem-result"></div>
    </section>
    <section class="card stack reveal"><div class="row-between"><h3 class="h3">Voucher saya</h3><span class="hint">Harga otomatis turun saat membeli produk</span></div><div id="voucher-list"></div></section>`;
  const form = $("#redeem-form"), input = $("#redeem-code"), list = $("#voucher-list");
  const useHref = (v) => (v.category_slug ? `products.html?category=${encodeURIComponent(v.category_slug)}` : "products.html");
  const card = (v) => { const [lbl, tone] = VOUCHER_STATE[v.state] || [v.state, "plain"]; const ok = v.state === "AVAILABLE";
    return `<div class="voucher ${ok ? "" : "off"}"><div class="voucher-main"><span class="voucher-code mono">${esc(v.code)}</span>
      <span class="voucher-label">${esc(v.label)}</span>
      <span class="hint">${v.category_slug ? `Khusus ${esc(v.category_slug.replace(/-/g, " "))} · ` : "Semua produk · "}${v.expires_at ? `Berlaku s.d. ${dt(v.expires_at)}` : "Tanpa batas waktu"}</span></div>
      <div class="voucher-side"><span class="badge ${tone}">${lbl}</span>${ok ? `<div class="row" style="gap:.4rem"><button class="btn btn-sm" data-copy-code="${esc(v.code)}" aria-label="Salin kode">${icon("copy")}</button><a class="btn btn-sm btn-primary" data-use-code="${esc(v.code)}" href="${useHref(v)}">Pakai</a></div>` : ""}</div></div>`; };
  const load = async () => {
    try { const { data } = await get("/api/discounts/mine");
      list.innerHTML = data.length ? `<div class="voucher-grid">${data.map(card).join("")}</div>` : emptyState("Belum ada voucher", "Kode yang Anda tukarkan akan tersimpan di sini.", "gift");
    } catch (e) { list.innerHTML = emptyState("Gagal memuat voucher", e.message, "alert"); }
  };
  list.addEventListener("click", (e) => {
    const c = e.target.closest("[data-copy-code]"); if (c) { copyText(c.dataset.copyCode); return; }
    const u = e.target.closest("[data-use-code]"); if (u) sessionStorage.setItem("ayaka_voucher", u.dataset.useCode);
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = input.value.replace(/\s+/g, "").toUpperCase(); input.value = code;
    if (code.length < 4) { showFieldErrors(form, { details: [{ field: "discount_code", message: "Masukkan kode diskon" }] }); return; }
    const btn = form.querySelector("button"); setLoading(btn, true, "Memeriksa…");
    try {
      const { data: v } = await post("/api/discounts/redeem", { code });
      sessionStorage.setItem("ayaka_voucher", v.code);
      $("#redeem-result").innerHTML = `<div class="notice success">${icon("check")}<span><b class="mono">${esc(v.code)}</b> ${v.already_claimed ? "sudah ada di akun Anda" : "berhasil ditukarkan"} — ${esc(v.label)}. Harga produk otomatis turun saat Anda membeli. <a href="${useHref(v)}" data-use-code="${esc(v.code)}">Belanja sekarang</a></span></div>`;
      toast("Kode diterima", v.label, "success"); input.value = ""; load(); appNs.refreshVoucherBadge?.();
    } catch (err) { $("#redeem-result").innerHTML = ""; showFieldErrors(form, err); toastError(err); }
    finally { setLoading(btn, false); }
  });
  $("#redeem-result").addEventListener("click", (e) => { const u = e.target.closest("[data-use-code]"); if (u) sessionStorage.setItem("ayaka_voucher", u.dataset.useCode); });
  const pre = new URLSearchParams(location.search).get("code"); if (pre) input.value = pre.toUpperCase().slice(0, 40);
  observeReveal(); load();
}

export async function initTopup() {
  main().innerHTML = pageHead("Top Up Saldo", "Isi saldo akun lewat QRIS — saldo bertambah otomatis setelah pembayaran diterima.") + `<div id="topup-body" class="stack"></div>`;
  const body = $("#topup-body");
  const histTable = (rows) => rows.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Referensi</th><th>Status</th><th class="num">Nominal</th><th>Waktu</th><th></th></tr></thead><tbody>${rows.map((h) => `<tr><td class="mono">${esc(h.reference)}${h.is_test ? ' <small class="faint">(sandbox)</small>' : ""}</td><td>${badge(h.status)}</td><td class="num">${rupiah(h.amount)}</td><td>${dt(h.created_at)}</td><td>${h.status === "PENDING" ? `<button class="btn btn-sm" data-pay="${esc(h.reference)}">Bayar</button>` : ""}</td></tr>`).join("")}</tbody></table></div>` : emptyState("Belum ada top up", "Riwayat top up saldo Anda akan tampil di sini.", "wallet");
  let info;
  const loadHist = async () => {
    try { info = (await get("/api/topup")).data; $("[data-topup-hist]").innerHTML = histTable(info.history); } catch {}
  };
  const payModal = (t) => {
    const img = t.qr_url || t.qris_image || "";
    const total = t.total_amount || t.amount;
    const m = modal({
      title: "Bayar dengan QRIS",
      body: `<div class="stack" style="justify-items:center;text-align:center;gap:.7rem">
        <p class="muted" style="margin:0">Top up <span class="mono">${esc(t.reference)}</span>${t.is_test ? " · sandbox" : ""}</p>
        <div><div class="hint">Total yang harus dibayar</div><div style="font-size:1.6rem;font-weight:700">${rupiah(total)}</div>
          ${total !== t.amount ? `<div class="hint">Saldo masuk ${rupiah(t.amount)} · selisih ${rupiah(total - t.amount)} kode unik</div>` : ""}</div>
        <div style="background:#fff;padding:12px;border-radius:14px;line-height:0;box-shadow:0 1px 4px rgba(0,0,0,.12)">
          <img src="${esc(img)}" alt="QRIS top up ${esc(t.reference)}" width="240" height="240" style="width:min(240px,70vw);height:auto;display:block"></div>
        <p class="hint" style="margin:0">Scan dengan aplikasi bank atau e-wallet. Bayar <b>tepat ${rupiah(total)}</b>.</p>
        <div class="notice">${icon("clock")}<span data-tu-status>Menunggu pembayaran…${t.expires_at ? ` Berlaku sampai ${dt(t.expires_at)}.` : ""}</span></div>
      </div>`,
      foot: `<button class="btn" data-close>Tutup</button>${t.payment_url ? `<a class="btn btn-primary" href="${esc(t.payment_url)}" target="_blank" rel="noopener">Buka halaman bayar</a>` : ""}`,
    });
    const stEl = () => m.el.querySelector("[data-tu-status]");
    const timer = setInterval(async () => {
      if (!document.body.contains(m.el)) { clearInterval(timer); return; }
      if (document.hidden) return;
      try {
        const { data } = await get(`/api/topup/${encodeURIComponent(t.reference)}`);
        if (data.status === "PAID") {
          clearInterval(timer); m.close();
          try { const me = await get("/api/auth/me"); refreshBalance(me.data.user.balance); } catch {}
          toast("Top up berhasil", `Saldo bertambah ${rupiah(data.amount)}.`, "success");
          loadHist();
        } else if (data.status !== "PENDING") {
          clearInterval(timer);
          if (stEl()) stEl().textContent = data.status === "EXPIRED" ? "QR sudah kedaluwarsa. Buat top up baru." : "Pembayaran gagal atau dibatalkan.";
          loadHist();
        }
      } catch { /* coba lagi */ }
    }, 7000);
  };
  try {
    info = (await get("/api/topup")).data;
    if (info.status === "COMING_SOON") {
      body.innerHTML = `<section class="card reveal" style="text-align:center;padding:3rem 1.5rem"><div class="big-icon">${icon("wallet")}</div>${badge("COMING_SOON")}<h3 class="h2" style="margin-top:1rem">Top Up Saldo belum aktif</h3>
        <p class="muted" style="max-width:520px;margin:.6rem auto 0">Payment gateway sedang disiapkan admin. Untuk sementara, penambahan saldo dapat dilakukan melalui admin.</p></section>
        <section class="card stack reveal"><h3 class="h3">Riwayat top up</h3><div data-topup-hist>${histTable(info.history)}</div></section>`;
    } else {
      body.innerHTML = `<section class="card stack reveal"><div class="row-between wrap"><h3 class="h3">Pilih nominal</h3><span class="hint">QRIS · semua bank & e-wallet${info.sandbox ? " · <b>mode sandbox</b>" : ""}</span></div>
        <div class="row wrap" data-presets>${info.presets.map((v) => `<button type="button" class="btn btn-sm" data-preset="${v}">${rupiah(v)}</button>`).join("")}</div>
        <form id="topup-form" class="form-grid" novalidate>
          <div class="field"><label for="amount">Nominal top up</label><input class="input" id="amount" name="amount" type="number" inputmode="numeric" min="${info.min}" max="${info.max}" step="1" required placeholder="Contoh: 50000">
            <div class="hint">Minimal ${rupiah(info.min)}, maksimal ${rupiah(info.max)}. Total bayar bisa sedikit lebih besar karena kode unik.</div><div class="field-error"></div></div>
          <button class="btn btn-primary btn-lg" type="submit">${icon("wallet")} Buat QRIS pembayaran</button></form></section>
        <section class="card stack reveal"><div class="row-between"><h3 class="h3">Riwayat top up</h3><a class="btn btn-ghost btn-sm" href="transactions.html?tab=mutasi">Mutasi saldo ${icon("arrowRight")}</a></div><div data-topup-hist>${histTable(info.history)}</div></section>`;
      const f = $("#topup-form");
      $$("[data-preset]").forEach((b) => b.addEventListener("click", () => { f.amount.value = b.dataset.preset; f.amount.focus(); }));
      f.addEventListener("submit", async (e) => {
        e.preventDefault(); showFieldErrors(f, null);
        if (!f.reportValidity()) return;
        const btn = f.querySelector("button[type=submit]"); setLoading(btn, true, "Membuat QRIS…");
        try {
          const { data } = await post("/api/topup", { amount: Number(f.amount.value) });
          payModal(data); f.reset(); loadHist();
        } catch (err) { showFieldErrors(f, err); toastError(err); } finally { setLoading(btn, false); }
      });
    }
    body.addEventListener("click", (e) => {
      const b = e.target.closest("[data-pay]"); if (!b) return;
      const t = info.history.find((h) => h.reference === b.dataset.pay); if (t) payModal(t);
    });
  } catch (e) { body.innerHTML = emptyState("Gagal memuat", e.message, "alert"); }
  observeReveal();
}

/* =================================================================== PROFIL */
export async function initProfile() {
  const render = () => {
    const u = currentSession().user;
    main().innerHTML = pageHead("Profil", "Informasi akun Anda.") + `<div class="grid grid-2 profile-grid">
      <section class="card stack reveal" style="align-content:start"><div class="row" style="gap:1rem">${avatar(u, "xl")}<div class="stack-sm profile-id" style="gap:.15rem"><strong style="font-size:1.1rem">${esc(u.full_name || u.username)}</strong><span class="muted">@${esc(u.username)}</span><span class="hint">Bergabung ${dt(u.created_at, false)}</span></div></div>
        <div><input type="file" id="avatar-file" accept="image/png,image/jpeg,image/webp" class="sr-only"><label for="avatar-file" class="btn btn-sm" role="button" tabindex="0">${icon("upload")} Ganti foto profil</label><p class="hint" style="margin-top:.5rem">PNG, JPG, atau WEBP. Maksimal 2 MB. Disimpan di penyimpanan persisten.</p></div>
        <dl class="kv"><dt>Email</dt><dd>${esc(u.email)}</dd><dt>Verifikasi email</dt><dd>${u.email_verified ? "Terverifikasi" : "Belum diverifikasi"}</dd><dt>Saldo</dt><dd data-balance>${rupiah(u.balance)}</dd><dt>Peran</dt><dd>${esc(u.roles.join(", "))}</dd></dl></section>
      <section class="card stack reveal"><h3 class="h3">Edit profil</h3><form id="profile-form" class="form-grid" novalidate>
        <div class="field"><label for="full_name">Nama lengkap</label><input class="input" id="full_name" name="full_name" maxlength="120" value="${esc(u.full_name || "")}" required minlength="2"><div class="field-error"></div></div>
        <div class="field"><label for="phone">Nomor telepon</label><input class="input" id="phone" name="phone" inputmode="tel" maxlength="32" value="${esc(u.phone || "")}" placeholder="+62…"><div class="field-error"></div></div>
        <div class="field"><label for="bio">Bio</label><textarea class="textarea" id="bio" name="bio" maxlength="280">${esc(u.bio || "")}</textarea><div class="field-error"></div></div>
        <div class="form-actions"><button class="btn btn-primary" type="submit">Simpan perubahan</button><a class="btn btn-ghost" href="settings.html">${icon("settings")} Pengaturan akun</a></div></form></section></div>`;
    $("label[for=avatar-file]").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("#avatar-file").click(); } });
    $("#avatar-file").addEventListener("change", async (e) => {
      const f = e.target.files[0]; if (!f) return;
      if (f.size > 2 * 1024 * 1024) { toast("File terlalu besar", "Maksimal 2 MB", "error"); return; }
      if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { toast("Format tidak didukung", "Gunakan PNG, JPG, atau WEBP", "error"); return; }
      try { const { data } = await upload("/api/me/avatar", f); updateSessionUser({ avatar_url: data.avatar_url }); toast("Foto profil diperbarui", "", "success"); render(); $$(".sb-user .avatar").forEach((a) => (a.outerHTML = avatar(currentSession().user))); }
      catch (err) { toastError(err); }
    });
    $("#profile-form").addEventListener("submit", async (e) => {
      e.preventDefault(); const f = e.target; if (!f.reportValidity()) return; const btn = f.querySelector("[type=submit]"); setLoading(btn, true);
      try { const { data } = await patch("/api/me/profile", { full_name: f.full_name.value.trim(), phone: f.phone.value.trim() || null, bio: f.bio.value.trim() || null }); updateSessionUser(data.user); toast("Profil disimpan", "", "success"); render(); }
      catch (err) { setLoading(btn, false); showFieldErrors(f, err); toastError(err); }
    });
    observeReveal();
  };
  render();
}

/* =================================================================== PENGATURAN */
const SCOPES = { "services:read": "Lihat layanan", "orders:read": "Lihat pesanan", "orders:write": "Buat pesanan", "balance:read": "Lihat saldo" };
export async function initSettings() {
  const s = currentSession();
  main().innerHTML = pageHead("Pengaturan", "Tampilan, keamanan, sesi login, dan API key.") + `
    <section class="card stack reveal"><h3 class="h3">Tampilan</h3>
      <div class="row-between wrap"><div><strong>Tema</strong><p class="hint">Disimpan ke akun Anda dan tetap berlaku setelah refresh di perangkat mana pun.</p></div>
        <div class="segmented" role="group" aria-label="Tema">${[["system", "monitor", "Sistem"], ["dark", "moon", "Gelap"], ["light", "sun", "Terang"]].map(([v, i, l]) => `<button type="button" data-theme-set="${v}" aria-pressed="${(s.settings.theme || "system") === v}">${icon(i)} ${l}</button>`).join("")}</div></div>
      <div class="divider"></div>
      <div class="row-between"><div><strong>Sidebar ringkas</strong><p class="hint">Tampilkan sidebar dalam mode ikon di desktop.</p></div><label class="switch"><input type="checkbox" id="sb-collapsed" ${s.settings.sidebar_collapsed ? "checked" : ""}><span></span></label></div>
      <div class="row-between"><div><strong>Notifikasi pesanan</strong><p class="hint">Tampilkan notifikasi saat status pesanan berubah.</p></div><label class="switch"><input type="checkbox" id="notify" ${s.settings.notify_order_email ? "checked" : ""}><span></span></label></div></section>
    <section class="card stack reveal"><h3 class="h3">Ganti password</h3><form id="pw-form" class="form-grid" novalidate style="max-width:460px">
      <div class="field"><label for="current_password">Password saat ini</label><input class="input" type="password" id="current_password" name="current_password" required autocomplete="current-password"><div class="field-error"></div></div>
      <div class="field"><label for="new_password">Password baru</label><input class="input" type="password" id="new_password" name="new_password" required minlength="8" autocomplete="new-password"><div class="field-error"></div></div>
      <div class="field"><label for="confirm">Ulangi password baru</label><input class="input" type="password" id="confirm" name="confirm" required minlength="8" autocomplete="new-password"><div class="field-error"></div></div>
      <button class="btn btn-primary" type="submit" style="justify-self:start">Perbarui password</button></form></section>
    <section class="card stack reveal"><div class="row-between"><h3 class="h3">Sesi login aktif</h3><button class="btn btn-sm btn-danger" data-logout-all>Keluar</button></div><div id="sessions"></div></section>
    <section class="card stack reveal" style="min-width:0;max-width:100%;overflow:hidden"><div class="row-between wrap"><div style="min-width:0;flex:1 1 220px"><h3 class="h3">API Key</h3><p class="hint">Integrasikan AYAKA STORE ke aplikasi Anda. <a href="docs.html">Baca dokumentasi API & PHP SDK</a>.</p></div><button class="btn btn-primary btn-sm" data-new-key>${icon("plus")} Buat API key</button></div><div id="keys"></div></section>`;

  const saveSetting = async (body) => { try { const { data } = await patch("/api/me/settings", body); Object.assign(currentSession().settings, data); toast("Pengaturan disimpan", "", "success"); } catch (e) { toastError(e); } };
  $("#sb-collapsed").addEventListener("change", (e) => { $(".shell")?.classList.toggle("collapsed", e.target.checked); localStorage.setItem("ayaka_sb", e.target.checked ? "1" : "0"); saveSetting({ sidebar_collapsed: e.target.checked }); });
  $("#notify").addEventListener("change", (e) => saveSetting({ notify_order_email: e.target.checked }));
  $("[data-logout-all]").addEventListener("click", async () => { if (await confirmDialog("Logout", "Keluar dari sesi ini?", "Logout")) logout(); });

  $("#pw-form").addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.target; showFieldErrors(f, null); if (!f.reportValidity()) return;
    if (f.new_password.value !== f.confirm.value) { showFieldErrors(f, { details: [{ field: "confirm", message: "Konfirmasi password tidak sama" }] }); return; }
    const btn = f.querySelector("[type=submit]"); setLoading(btn, true);
    try { await changePassword(f.current_password.value, f.new_password.value); f.reset(); toast("Password diperbarui", "Sesi lain telah dikeluarkan.", "success"); loadSessions(); }
    catch (err) { showFieldErrors(f, err); toastError(err); } finally { setLoading(btn, false); }
  });

  const loadSessions = async () => {
    try {
      const { data } = await get("/api/auth/sessions");
      $("#sessions").innerHTML = data.length ? `<ul class="sess-list">${data.map((x) => { const d = deviceInfo(x.user_agent); return `<li class="sess-item${x.current ? " current" : ""}">
          <span class="sess-ic">${icon(d.mobile ? "phone" : "monitor")}</span>
          <div class="sess-body"><div class="sess-name"><strong>${esc(d.label)}</strong>${x.current ? '<span class="badge success">Sesi ini</span>' : ""}</div>
            <div class="sess-meta"><span class="mono">${esc(x.ip_address || "-")}</span><span>Aktif ${ago(x.last_seen_at)}</span></div>
            <details class="sess-ua"><summary>Detail perangkat</summary><p class="mono">${esc((x.user_agent || "Tidak diketahui").slice(0, 300))}</p></details></div>
          ${x.current ? "" : `<button class="btn btn-sm" data-revoke-session="${esc(x.id)}">Cabut</button>`}</li>`; }).join("")}</ul>` : emptyState("Tidak ada sesi", "", "lock");
      $$("[data-revoke-session]").forEach((b) => b.addEventListener("click", async () => { try { await del(`/api/auth/sessions/${b.dataset.revokeSession}`); toast("Sesi dicabut", "", "success"); loadSessions(); } catch (e) { toastError(e); } }));
    } catch (e) { $("#sessions").innerHTML = emptyState("Gagal memuat sesi", e.message, "alert"); }
  };

  const showSecret = (k) => modal({ title: "API key baru", body: `<div class="stack"><div class="notice">${icon("alert")}<span>${esc(k.warning)}</span></div><div class="secret-box" id="secret">${esc(k.api_key)}</div><dl class="kv"><dt>Nama</dt><dd>${esc(k.name)}</dd><dt>Scope</dt><dd>${k.scopes.map(esc).join(", ")}</dd><dt>Rate limit</dt><dd>${k.rate_limit_per_minute}/menit</dd></dl></div>`,
    foot: `<button class="btn" data-copy-secret>${icon("copy")} Salin</button><button class="btn btn-primary" data-close>Saya sudah menyimpannya</button>`,
    onOpen: (m) => m.root.querySelector("[data-copy-secret]").addEventListener("click", () => copyText(k.api_key)) });

  const loadKeys = async () => {
    try {
      const { data } = await get("/api/me/api-keys");
      $("#keys").innerHTML = data.length ? `<ul class="key-list">${data.map((k) => `<li class="key-item">
          <div class="key-top"><strong class="key-name">${esc(k.name)}</strong>${badge(k.status === "ACTIVE" ? "SUCCESS" : "CANCELLED").replace(/SUCCESS|CANCELLED/, k.status)}</div>
          <code class="key-prefix mono">${esc(k.prefix)}…</code>
          <div class="key-scopes">${k.scopes.map((x) => `<span class="badge plain">${esc(x)}</span>`).join("")}</div>
          <dl class="key-meta"><div><dt>Dibuat</dt><dd>${dt(k.created_at, false)}</dd></div><div><dt>Terakhir dipakai</dt><dd>${k.last_used_at ? ago(k.last_used_at) : "Belum pernah"}</dd></div><div><dt>Limit</dt><dd>${k.rate_limit_per_minute}/mnt</dd></div></dl>
          ${k.status === "ACTIVE" ? `<div class="key-actions"><button class="btn btn-sm" data-regen="${esc(k.id)}">${icon("refresh")} Regenerasi</button><button class="btn btn-sm btn-danger" data-revoke="${esc(k.id)}">Cabut</button></div>` : ""}</li>`).join("")}</ul>` : emptyState("Belum ada API key", "Buat API key untuk mengakses REST API AYAKA STORE.", "key");
      $$("[data-revoke]").forEach((b) => b.addEventListener("click", async () => { if (!(await confirmDialog("Cabut API key?", "Aplikasi yang memakai key ini akan langsung kehilangan akses.", "Cabut", true))) return; try { await post(`/api/me/api-keys/${b.dataset.revoke}/revoke`); toast("API key dicabut", "", "success"); loadKeys(); } catch (e) { toastError(e); } }));
      $$("[data-regen]").forEach((b) => b.addEventListener("click", async () => { if (!(await confirmDialog("Regenerasi API key?", "Key lama akan dicabut dan diganti key baru dengan scope yang sama.", "Regenerasi", true))) return; try { const { data: k } = await post(`/api/me/api-keys/${b.dataset.regen}/regenerate`); showSecret(k); loadKeys(); } catch (e) { toastError(e); } }));
    } catch (e) { $("#keys").innerHTML = emptyState("Gagal memuat API key", e.message, "alert"); }
  };
  $("[data-new-key]").addEventListener("click", () => {
    const m = modal({ title: "Buat API key", body: `<form id="key-form" class="form-grid" novalidate>
      <div class="field"><label for="k-name">Nama key</label><input class="input" id="k-name" name="name" required minlength="2" maxlength="80" placeholder="mis. Website reseller" autofocus><div class="field-error"></div></div>
      <fieldset class="field" style="border:0;padding:0;margin:0"><legend class="label">Scope / izin</legend><div class="stack-sm">${Object.entries(SCOPES).map(([k, l]) => `<label class="check"><input type="checkbox" name="scopes" value="${k}" checked> <span><span class="mono">${k}</span> — ${l}</span></label>`).join("")}</div></fieldset>
      <div class="field"><label for="k-rl">Rate limit (request/menit)</label><input class="input" id="k-rl" name="rate_limit_per_minute" type="number" min="1" max="600" value="60" required><div class="field-error"></div></div></form>`,
      foot: `<button class="btn" data-close>Batal</button><button class="btn btn-primary" data-create>Buat key</button>` });
    m.root.querySelector("[data-create]").addEventListener("click", async (e) => {
      const f = m.root.querySelector("#key-form"); if (!f.reportValidity()) return;
      const scopes = $$("input[name=scopes]:checked", f).map((i) => i.value); if (!scopes.length) { toast("Pilih minimal satu scope", "", "error"); return; }
      setLoading(e.target, true);
      try { const { data } = await post("/api/me/api-keys", { name: f.name.value.trim(), scopes, rate_limit_per_minute: Number(f.rate_limit_per_minute.value) }); m.close(); showSecret(data); loadKeys(); }
      catch (err) { setLoading(e.target, false); showFieldErrors(f, err); toastError(err); }
    });
  });
  loadSessions(); loadKeys(); observeReveal();
}

/* =================================================================== DOKUMENTASI API */
export async function initDocs() {
  const base = "https://ayakastore-panel.vercel.app";   // Base URL resmi Public API
  $$("[data-base-url]").forEach((el) => (el.textContent = base));
  // Tombol salin diletakkan di pembungkus (bukan di dalam <pre>) agar tetap diam saat kode digeser horizontal
  $$("pre").forEach((pre) => {
    const wrap = document.createElement("div"); wrap.className = "code-wrap";
    // gaya inline: tetap benar walau style.css lama masih tersimpan di cache browser
    wrap.style.cssText = "position:relative;min-width:0;max-width:100%;overflow:hidden;border-radius:var(--r-sm)";
    pre.style.maxWidth = "100%"; pre.style.overflowX = "auto"; pre.style.paddingRight = "3.2rem";
    pre.parentNode.insertBefore(wrap, pre); wrap.appendChild(pre);
    const b = document.createElement("button"); b.className = "btn btn-sm btn-ghost code-copy"; b.type = "button";
    b.style.cssText = "position:absolute;top:.4rem;right:.4rem;z-index:2;background:var(--bg);border:1px solid var(--border)";
    b.innerHTML = icon("copy"); b.setAttribute("aria-label", "Salin kode"); b.title = "Salin kode";
    b.addEventListener("click", () => copyText(pre.innerText.trim())); wrap.appendChild(b);
  });
  // Navigasi daftar isi aktif
  const links = $$("[data-toc] a");
  const io = new IntersectionObserver((ents) => ents.forEach((en) => { if (en.isIntersecting) links.forEach((l) => l.classList.toggle("active", l.getAttribute("href") === "#" + en.target.id)); }), { rootMargin: "-30% 0px -60% 0px" });
  $$(".docs section[id]").forEach((s) => io.observe(s));
}

/* =================================================================== MAINTENANCE */
export async function initMaintenance() {
  const check = async () => {
    try {
      const { data } = await get("/api/status");
      const m = data.maintenance;
      $("#mt-msg").textContent = m.message || "Kami sedang melakukan pemeliharaan sistem. Silakan kembali beberapa saat lagi.";
      $("#mt-eta").textContent = m.until ? `Perkiraan selesai: ${dt(m.until)}` : "";
      if (!m.enabled) { $("#mt-state").textContent = "Sistem kembali online. Mengalihkan…"; setTimeout(() => location.replace("index.html"), 800); }
    } catch { $("#mt-state").textContent = "Server belum dapat dijangkau. Mencoba lagi…"; }
  };
  check(); setInterval(check, 8000);
  $("[data-retry]")?.addEventListener("click", check);
}
