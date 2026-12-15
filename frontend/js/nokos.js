// Halaman Nokos: nomor virtual untuk OTP (REXYZ via backend). Pilih server → negara → layanan → produk → beli.
import { get, post } from "./api.js";
import { currentSession } from "./auth.js";
import { $, $$, badge, confirmDialog, svcLogo, copyText, dt, emptyState, esc, icon, num, refreshBalance, rupiah, setLoading, toast, toastError } from "./app.js";

const POLL_MS = 4000;
let st = { server: 1, country: null, service: null };
let lists = { countries: [], services: [], products: [] };
let orders = [];
let seq = 0;
let tiers = [];

const norm = (v) => String(v || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const srvName = (id = st.server) => (tiers.find((x) => x.id === id) || {}).name || `Server ${id}`;
const sk = (n, h = 46) => Array.from({ length: n }, () => `<div class="skeleton" style="height:${h}px;border-radius:12px"></div>`).join("");

export async function initNokos() {
  const s = currentSession();
  const root = $("#main");
  root.innerHTML = `
    <div class="page-head reveal"><div><h2>Nokos</h2><p>Nomor virtual untuk menerima OTP dari berbagai aplikasi dan negara.</p></div></div>
    ${s ? "" : `<div class="card row-between wrap reveal"><span class="muted">Masuk untuk membeli nomor dan menerima OTP.</span><a class="btn btn-primary btn-sm" href="login.html?next=nokos.html">Masuk</a></div>`}
    <div id="nk-off" class="hidden"></div>
    ${s ? `<section class="stack hidden" id="nk-active-wrap"><h3 class="h3">Nomor aktif</h3><div class="nk-active" id="nk-active"></div></section>` : ""}
    <section class="card stack reveal" id="nk-buy">
      <h3 class="h3">Beli nomor</h3>
      <div class="nk-servers" role="radiogroup" aria-label="Pilih server" id="nk-servers"></div>
      <div class="nk-steps" id="nk-crumbs"></div>
      <label class="field"><span class="sr-only">Cari</span><input class="input" type="search" id="nk-q" autocomplete="off" placeholder="Cari negara…"></label>
      <div class="nk-list" id="nk-list" aria-live="polite"></div>
    </section>
    ${s ? `<section class="card stack reveal"><div class="row-between"><h3 class="h3">Riwayat nokos</h3>
      <button class="btn btn-sm" id="nk-reload">${icon("refresh")} Muat ulang</button></div><div id="nk-history"></div></section>` : ""}`;

  let status;
  try { status = (await get("/api/nokos/status")).data; } catch { status = { configured: false }; }
  if (!status.configured || !status.enabled) {
    $("#nk-buy").classList.add("hidden");
    const off = $("#nk-off"); off.classList.remove("hidden");
    off.innerHTML = `<div class="card">${emptyState(!status.configured ? "Nokos belum aktif" : "Nokos sedang dinonaktifkan",
      !status.configured ? "Layanan nomor virtual belum dikonfigurasi oleh admin." : "Admin menonaktifkan pembelian nokos sementara.", "phone")}</div>`;
  } else {
    const servers = status.servers || [{ id: 1, name: "Server 1" }];
    tiers = servers;
    const saved = Number(localStorage.getItem("nk-server"));
    st.server = servers.some((x) => x.id === saved) ? saved : servers[0].id;
    $("#nk-servers").innerHTML = servers.map((x) => `<button type="button" class="nk-srv nk-srv-${esc(x.key || x.id)}" role="radio" data-srv="${x.id}" aria-checked="${x.id === st.server}">
      <span class="nk-srv-top"><strong>${esc(x.name)}</strong>${x.tag ? `<span class="badge plain nk-srv-tag">${esc(x.tag)}</span>` : ""}</span>
      ${x.desc ? `<span class="faint nk-srv-desc">${esc(x.desc)}</span>` : ""}</button>`).join("");
    bindBuy();
    loadCountries();
  }
  if (s) { loadOrders(); bindOrders(); setInterval(poll, POLL_MS); setInterval(tick, 1000); }
}

/* ------------------------------------------------------------------ pemilihan */
// Alur: Layanan → Negara → Produk (seperti SMM Panel: semua layanan langsung tampil).
// Layanan dari SEMUA negara digabung di server (/api/nokos/catalog-all, dicache di DB) dan
// disimpan di sessionStorage, sehingga grid tampil instan; negara hanya yang menyediakan layanan tsb.
let pickedSvc = null;   // layanan gabungan yang dipilih {id:key, name, icon, n}
let svcMap = {};        // key layanan -> [[country_id, service_id], ...]

function crumbs() {
  const c = $("#nk-crumbs");
  const step = (n, label, val, back) => `<button class="nk-step ${val ? "done" : ""}" ${back ? `data-back="${back}"` : "disabled"}>
    <span class="nk-num">${val ? icon("check") : n}</span><span class="stack-sm" style="gap:0"><span class="faint">${label}</span><strong>${esc(val || "Pilih")}</strong></span></button>`;
  c.innerHTML = step(1, "Layanan", pickedSvc?.name, pickedSvc ? "service" : "") + step(2, "Negara", st.country?.name, st.country ? "country" : "") + step(3, "Produk", "", "");
  const q = $("#nk-q");
  q.placeholder = !pickedSvc ? "Cari layanan (WhatsApp, Telegram, …)" : !st.country ? "Cari negara…" : "Cari produk / operator…";
}

function svcCountries() {
  if (!pickedSvc) return [];
  const byId = new Map(lists.countries.map((c) => [c.id, c]));
  const isId = (c) => /indonesia/i.test(c.name) || String(c.code || "").toUpperCase() === "ID";
  return (svcMap[pickedSvc.id] || []).map(([cid, sid]) => byId.get(cid) && { ...byId.get(cid), sid }).filter(Boolean)
    .sort((a, b) => (isId(b) - isId(a)) || a.name.localeCompare(b.name));
}

function bindBuy() {
  $("#nk-servers").addEventListener("click", (e) => {
    const b = e.target.closest("[data-srv]"); if (!b) return;
    if (Number(b.dataset.srv) === st.server && !pickedSvc) return;
    st = { server: Number(b.dataset.srv), country: null, service: null }; pickedSvc = null;
    try { localStorage.setItem("nk-server", String(st.server)); } catch { /* abaikan */ }
    $$("[data-srv]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    loadStart();
  });
  $("#nk-crumbs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-back]"); if (!b) return;
    ++seq;
    if (b.dataset.back === "service") { pickedSvc = null; st.service = null; st.country = null; }
    else { st.country = null; st.service = null; }
    $("#nk-q").value = ""; crumbs(); renderList();
  });
  $("#nk-q").addEventListener("input", renderList);
  $("#nk-list").addEventListener("click", (e) => {
    const b = e.target.closest("[data-pick]"); if (!b) return;
    const kind = b.dataset.pick, id = b.dataset.id;
    if (kind === "service") {
      pickedSvc = lists.services.find((x) => x.id === id); st.service = null; st.country = null;
      const only = svcCountries();
      if (only.length === 1) {  // server khusus Indonesia: langsung tampilkan produk
        st.country = only[0]; st.service = { id: only[0].sid, name: pickedSvc.name, icon: pickedSvc.icon };
        loadProducts();
      } else { $("#nk-q").value = ""; crumbs(); renderList(); }
      $("#nk-buy").scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (kind === "country") {
      const c = svcCountries().find((x) => x.id === id); if (!c || !pickedSvc) return;
      st.country = c; st.service = { id: c.sid, name: pickedSvc.name, icon: pickedSvc.icon };
      loadProducts();
    } else buy(lists.products.find((x) => x.id === id), b);
  });
}

function applyAll(d) {
  lists.countries = d.countries || [];
  lists.services = (d.services || []).map((x) => ({ id: x.key, name: x.name, icon: x.icon, n: x.n }));
  svcMap = d.map || {};
}
async function load(url, key, tries = 0) {
  const my = tries ? seq : ++seq;
  if (!tries) { $("#nk-q").value = ""; crumbs(); $("#nk-list").innerHTML = sk(6); }
  try {
    const { data } = await get(url);
    if (my !== seq) return;
    lists[key] = key === "products" ? data.products || [] : data || [];
    renderList();
  } catch (e) {
    if (my !== seq) return;
    if (e.status === 429 && tries < 4) {  // server nokos sibuk: coba lagi otomatis
      const wait = 3 + tries * 2;
      $("#nk-list").className = "nk-list";
      $("#nk-list").innerHTML = emptyState("Server nokos sedang sibuk", `Mencoba lagi otomatis dalam ${wait} detik…`, "refresh");
      setTimeout(() => { if (my === seq) load(url, key, tries + 1); }, wait * 1000);
      return;
    }
    $("#nk-list").innerHTML = emptyState("Gagal memuat data", e.message, "alert") +
      `<div class="row" style="justify-content:center;margin-top:.5rem"><button class="btn btn-sm" id="nk-retry">${icon("refresh")} Coba lagi</button></div>`;
    $("#nk-retry")?.addEventListener("click", () => load(url, key));
  }
}
async function loadStart(tries = 0) {
  const my = tries ? seq : ++seq, srv = st.server, ck = `nk-all-v1-${srv}`;
  if (!tries) { $("#nk-q").value = ""; crumbs(); }
  let shown = false;
  if (!tries) {
    try { const c = JSON.parse(sessionStorage.getItem(ck) || "null"); if (c && Date.now() - c.t < 15 * 60e3) { applyAll(c.d); renderList(); shown = true; } } catch { /* abaikan */ }
    if (!shown) { $("#nk-list").className = "nk-list grid-tiles nk-svc-grid"; $("#nk-list").innerHTML = '<div class="skeleton sk-tile"></div>'.repeat(12); }
  }
  try {
    const { data } = await get(`/api/nokos/catalog-all?server=${srv}`);
    applyAll(data);
    if (data.complete) { try { sessionStorage.setItem(ck, JSON.stringify({ t: Date.now(), d: data })); } catch { /* penuh */ } }
    if (st.server === srv && !st.country) renderList();
    if (!data.complete && tries < 3 && st.server === srv) setTimeout(() => { if (st.server === srv) loadStart(tries + 1); }, 62000);
  } catch (e) {
    if (!shown && st.server === srv && !pickedSvc) {
      if (e.status === 429 && tries < 4) { $("#nk-list").className = "nk-list"; $("#nk-list").innerHTML = emptyState("Server nokos sedang sibuk", "Mencoba lagi otomatis…", "refresh"); setTimeout(() => loadStart(tries + 1), 4000 + tries * 2000); }
      else $("#nk-list").innerHTML = emptyState("Gagal memuat layanan", e.message, "alert");
    }
  }
}
const loadCountries = loadStart;
const loadProducts = () => load(`/api/nokos/products?server=${st.server}&country_id=${encodeURIComponent(st.country.id)}&service_id=${encodeURIComponent(st.service.id)}`, "products");

function renderList() {
  const words = norm($("#nk-q").value).split(" ").filter(Boolean);
  const ok = (t) => { const h = norm(t); return words.every((w) => h.includes(w)); };
  const list = $("#nk-list");
  if (!pickedSvc) {
    const rows = lists.services.filter((s) => ok(`${s.name} ${s.id}`));
    list.className = "nk-list grid-tiles nk-svc-grid";
    list.innerHTML = rows.length ? rows.map((s) => `<button class="card card-hover p-tile nk-svc" data-pick="service" data-id="${esc(s.id)}" aria-label="${esc(s.name)}">${svcLogo(s, "lg")}<h3>${esc(s.name)}</h3>${s.n ? `<span class="faint nk-n">${num(s.n)} negara</span>` : ""}</button>`).join("")
      : emptyState("Layanan tidak ditemukan", "", "search");
  } else if (!st.country) {
    const all = svcCountries(), rows = all.filter((c) => ok(`${c.name} ${c.code || ""} ${c.id}`));
    const head = `<div class="nk-svc-head" style="grid-column:1/-1">${svcLogo(pickedSvc, "lg")}<div class="stack-sm" style="gap:.1rem"><strong>${esc(pickedSvc.name)}</strong><span class="faint">${esc(srvName())} · Pilih negara · ${num(all.length)} tersedia</span></div></div>`;
    list.className = "nk-list nk-grid";
    list.innerHTML = head + (rows.length ? rows.map((c) => `<button class="nk-item" data-pick="country" data-id="${esc(c.id)}">${icon("globe")}<span>${esc(c.name)}</span>${c === all[0] && /indonesia/i.test(c.name) ? '<span class="badge plain" style="margin-left:auto">Populer</span>' : ""}</button>`).join("")
      : emptyState("Negara tidak ditemukan", "", "search"));
  } else {
    const rows = lists.products.filter((p) => ok(`${p.name} ${p.operator || ""} ${p.operator_id || ""}`));
    list.className = "nk-list";
    const head = `<div class="nk-svc-head">${svcLogo(st.service, "lg")}<div class="stack-sm" style="gap:.1rem"><strong>${esc(st.service.name)}</strong><span class="faint">${esc(srvName())} · ${esc(st.country.name)} · ${num(rows.length)} produk</span></div></div>`;
    list.innerHTML = head + (rows.length ? rows.map((p) => {
      const out = p.stock !== null && p.stock !== undefined && p.stock <= 0;
      return `<article class="smm-row"><div class="row" style="gap:.6rem;min-width:0;flex:1">${svcLogo(st.service)}<div class="smm-main"><h4>${esc(p.name)}</h4>
        <span class="faint">${p.operator ? `Operator ${esc(p.operator)} · ` : ""}${p.stock !== null && p.stock !== undefined ? `Stok ${num(p.stock)}` : "Stok tersedia"}</span></div></div>
        <div class="smm-side"><strong>${rupiah(p.price)}</strong>
        <button class="btn btn-primary btn-sm" data-pick="product" data-id="${esc(p.id)}" ${out ? "disabled" : ""}>${out ? "Habis" : "Beli"}</button></div></article>`;
    }).join("") : emptyState("Produk tidak tersedia", "Coba layanan, negara, atau server lain.", "box"));
  }
}

async function buy(p, btn) {
  if (!currentSession()) { location.href = "login.html?next=nokos.html"; return; }
  if (!p) return;
  const t = tiers.find((x) => x.id === st.server) || {};
  const rule = t.cancel_after ? ` Pembatalan diizinkan ${t.cancel_after} menit setelah order.` : "";
  const okk = await confirmDialog("Beli nomor?", `${srvName()} · ${st.service.name} · ${st.country.name} — ${rupiah(p.price)}. Saldo dikembalikan otomatis bila OTP tidak masuk.${rule}`, "Beli sekarang", false,
    `<div class="order-brand">${svcLogo(st.service, "xl")}<div class="stack-sm" style="gap:.1rem"><strong>${esc(st.service.name)}</strong><span class="faint">${esc(st.country.name)} · ${esc(p.name)}</span><strong class="order-brand-price">${rupiah(p.price)}</strong></div></div>`);
  if (!okk) return;
  setLoading(btn, true);
  try {
    const { data } = await post("/api/nokos/order", { server: st.server, country_id: st.country.id, service_id: st.service.id, product_id: p.id,
      operator_id: p.operator_id || null, expected_price: p.price, idempotency_key: crypto.randomUUID() });
    if (data.status === "FAILED") toast("Pembelian gagal", data.failure_reason || "Saldo sudah dikembalikan", "error");
    else toast("Nomor dipesan", data.nokos.phone ? `Nomor ${data.nokos.phone}` : "Menunggu nomor…", "success");
    upsert(data); renderOrders(); refreshMe();
    $("#nk-active-wrap")?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) { toastError(e); if (e.code === "PRICE_CHANGED") loadProducts(); }
  finally { setLoading(btn, false); }
}

/* ------------------------------------------------------------------ pesanan */
function upsert(o) { const i = orders.findIndex((x) => x.id === o.id); if (i >= 0) orders[i] = o; else orders.unshift(o); }
async function refreshMe() { try { const { data } = await get("/api/me/balance"); refreshBalance(data.balance); } catch { /* abaikan */ } }

async function loadOrders() {
  const h = $("#nk-history"); if (h && !orders.length) h.innerHTML = sk(3, 56);
  try { orders = (await get("/api/nokos/orders?limit=30")).data; renderOrders(); }
  catch (e) { if (h) h.innerHTML = emptyState("Gagal memuat riwayat", e.message, "alert"); }
}

let polling = false;
async function poll() {
  if (polling || document.hidden) return;
  const act = orders.filter((o) => o.nokos?.active).slice(0, 5);
  if (!act.length) return;
  polling = true;
  try {
    let changed = false;
    for (const o of act) {
      try {
        const { data } = await get(`/api/nokos/orders/${o.id}`);
        if (!o.nokos.otp && data.nokos.otp) toast("OTP masuk", `${data.nokos.service || ""}: ${data.nokos.otp}`, "success");
        if (o.status !== data.status && data.status === "CANCELLED") { toast("Nomor dibatalkan", data.failure_reason || "Saldo dikembalikan", "info"); changed = true; }
        upsert(data);
      } catch { /* coba lagi di putaran berikut */ }
    }
    renderOrders();
    if (changed) refreshMe();
  } finally { polling = false; }
}

function left(iso) {
  if (!iso) return "";
  const s = Math.max(0, Math.floor((new Date(iso) - Date.now()) / 1000));
  const p2 = (v) => String(v).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}` : `${p2(Math.floor(s / 60))}:${p2(s % 60)}`;
}
function tick() {
  $$("[data-exp]").forEach((el) => (el.textContent = left(el.dataset.exp)));
  $$("[data-cancel-at]").forEach((b) => {
    const wait = new Date(b.dataset.cancelAt) - Date.now() > 0;
    b.disabled = wait;
    const lbl = b.querySelector("[data-cl]"); if (lbl) lbl.textContent = wait ? `Batalkan (${left(b.dataset.cancelAt)})` : "Batalkan";
  });
}

function activeCard(o) {
  const n = o.nokos;
  const waiting = !n.otp;
  return `<article class="card nk-card" data-oid="${esc(o.id)}">
    <div class="row-between wrap"><div class="row" style="gap:.6rem;min-width:0">${svcLogo(n.service)}<div class="stack-sm" style="gap:.1rem"><strong>${esc(n.service || "")} · ${esc(n.country || "")}</strong>
      <span class="faint mono">${esc(o.order_number)}${n.server_name ? ` · ${esc(n.server_name)}` : ""}</span></div></div>
      <div class="row" style="gap:.4rem">${n.expires_at ? `<span class="badge plain mono" title="Sisa waktu">${icon("clock")}<span data-exp="${esc(n.expires_at)}">${left(n.expires_at)}</span></span>` : ""}${badge(o.status)}</div></div>
    <div class="nk-field"><span class="faint">Nomor</span><div class="row-between"><strong class="mono nk-big">${esc(n.phone || "Menunggu nomor…")}</strong>
      ${n.phone ? `<button class="btn btn-sm" data-copy="${esc(n.phone)}">${icon("copy")} Salin</button>` : ""}</div></div>
    <div class="nk-field ${waiting ? "is-wait" : "is-otp"}"><span class="faint">Kode OTP</span><div class="row-between">
      ${waiting ? `<span class="row" style="gap:.5rem"><span class="spinner"></span><span class="muted">Menunggu SMS masuk…</span></span>` : `<strong class="mono nk-big nk-otp">${esc(n.otp)}</strong><button class="btn btn-sm btn-primary" data-copy="${esc(n.otp)}">${icon("copy")} Salin</button>`}</div>
      ${n.otp_message ? `<p class="hint" style="margin:.35rem 0 0;word-break:break-word">${esc(n.otp_message)}</p>` : ""}</div>
    <div class="row wrap" style="gap:.4rem">
      ${waiting ? (() => { const w = n.cancel_at && new Date(n.cancel_at) > Date.now();
        return `<button class="btn btn-sm btn-danger" data-act="cancel" ${n.cancel_at ? `data-cancel-at="${esc(n.cancel_at)}"` : ""} ${w ? "disabled" : ""}>${icon("x")} <span data-cl>${w ? `Batalkan (${left(n.cancel_at)})` : "Batalkan"}</span></button>`; })() : `<button class="btn btn-sm" data-act="finish">${icon("check")} Selesai</button>`}
      <button class="btn btn-sm" data-act="resend">${icon("refresh")} Kirim ulang SMS</button></div>
  </article>`;
}

function renderOrders() {
  const act = orders.filter((o) => o.nokos?.active);
  const wrap = $("#nk-active-wrap");
  if (wrap) { wrap.classList.toggle("hidden", !act.length); $("#nk-active").innerHTML = act.map(activeCard).join(""); }
  const h = $("#nk-history"); if (!h) return;
  const past = orders.filter((o) => !o.nokos?.active);
  h.innerHTML = past.length ? `<div class="nk-list">${past.map((o) => `<article class="smm-row"><div class="row" style="gap:.6rem;min-width:0;flex:1">${svcLogo(o.nokos?.service)}<div class="smm-main">
      <h4>${esc(o.nokos?.service || "")} · ${esc(o.nokos?.country || "")}</h4>
      <span class="faint mono">${esc(o.nokos?.phone || "-")}${o.nokos?.otp ? ` · OTP ${esc(o.nokos.otp)}` : ""}</span>
      <span class="faint">${dt(o.created_at)}${o.failure_reason ? ` · ${esc(o.failure_reason)}` : ""}</span></div></div>
      <div class="smm-side"><strong>${rupiah(o.total_amount)}</strong>${badge(o.status)}</div></article>`).join("")}</div>`
    : emptyState("Belum ada riwayat", act.length ? "Nomor aktif tampil di atas." : "Pesanan nokos Anda akan tampil di sini.", "receipt");
}

function bindOrders() {
  $("#nk-reload")?.addEventListener("click", loadOrders);
  const onClick = async (e) => {
    const c = e.target.closest("[data-copy]"); if (c) { copyText(c.dataset.copy); return; }
    const b = e.target.closest("[data-act]"); if (!b) return;
    const id = b.closest("[data-oid]").dataset.oid, action = b.dataset.act;
    if (action === "cancel" && !(await confirmDialog("Batalkan nomor?", "Saldo dikembalikan karena OTP belum masuk.", "Batalkan", true))) return;
    setLoading(b, true);
    try {
      const { data } = await post(`/api/nokos/orders/${id}/action`, { action });
      upsert(data); renderOrders();
      toast({ cancel: "Nomor dibatalkan", finish: "Pesanan selesai", resend: "SMS diminta ulang" }[action], action === "cancel" ? "Saldo dikembalikan" : "", "success");
      if (action === "cancel") refreshMe();
    } catch (err) { toastError(err); setLoading(b, false); }
  };
  // #main dipakai ulang antar halaman (SPA) → listener dipasang di elemen milik halaman ini saja
  $("#nk-active").addEventListener("click", onClick);
  $("#nk-history").addEventListener("click", onClick);
}
