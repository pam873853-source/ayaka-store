// Halaman Nokos: nomor virtual untuk OTP (REXYZ via backend). Pilih server → negara → layanan → produk → beli.
import { get, post } from "./api.js";
import { currentSession } from "./auth.js";
import { $, $$, badge, confirmDialog, copyText, dt, emptyState, esc, icon, num, refreshBalance, rupiah, setLoading, toast, toastError } from "./app.js";

const POLL_MS = 4000;
let st = { server: 1, country: null, service: null };
let lists = { countries: [], services: [], products: [] };
let orders = [];
let seq = 0;

const norm = (v) => String(v || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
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
      <div class="row-between wrap"><h3 class="h3">Beli nomor</h3><div class="tabs nk-servers" role="tablist" id="nk-servers"></div></div>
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
    st.server = servers[0].id;
    $("#nk-servers").innerHTML = servers.length > 1 ? servers.map((x) => `<button class="tab" role="tab" data-srv="${x.id}" aria-selected="${x.id === st.server}">${esc(x.name)}</button>`).join("") : "";
    bindBuy();
    loadCountries();
  }
  if (s) { loadOrders(); bindOrders(); setInterval(poll, POLL_MS); setInterval(tick, 1000); }
}

/* ------------------------------------------------------------------ pemilihan */
function crumbs() {
  const c = $("#nk-crumbs");
  const step = (n, label, val, back) => `<button class="nk-step ${val ? "done" : ""}" ${back ? `data-back="${back}"` : "disabled"}>
    <span class="nk-num">${val ? icon("check") : n}</span><span class="stack-sm" style="gap:0"><span class="faint">${label}</span><strong>${esc(val || "Pilih")}</strong></span></button>`;
  c.innerHTML = step(1, "Negara", st.country?.name, st.country ? "country" : "") + step(2, "Layanan", st.service?.name, st.service ? "service" : "") + step(3, "Produk", "", "");
  const q = $("#nk-q");
  q.placeholder = !st.country ? "Cari negara…" : !st.service ? "Cari layanan (WhatsApp, Telegram, …)" : "Cari produk / operator…";
}

function bindBuy() {
  $("#nk-servers").addEventListener("click", (e) => {
    const b = e.target.closest("[data-srv]"); if (!b) return;
    st = { server: Number(b.dataset.srv), country: null, service: null };
    $$("[data-srv]").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    loadCountries();
  });
  $("#nk-crumbs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-back]"); if (!b) return;
    if (b.dataset.back === "country") { st.country = null; st.service = null; loadCountries(); }
    else { st.service = null; loadServices(); }
  });
  $("#nk-q").addEventListener("input", renderList);
  $("#nk-list").addEventListener("click", (e) => {
    const b = e.target.closest("[data-pick]"); if (!b) return;
    const kind = b.dataset.pick, id = b.dataset.id;
    if (kind === "country") { st.country = lists.countries.find((x) => x.id === id); loadServices(); }
    else if (kind === "service") { st.service = lists.services.find((x) => x.id === id); loadProducts(); }
    else buy(lists.products.find((x) => x.id === id), b);
  });
}

async function load(url, key) {
  const my = ++seq;
  $("#nk-q").value = ""; crumbs();
  $("#nk-list").innerHTML = sk(6);
  try {
    const { data } = await get(url);
    if (my !== seq) return;
    lists[key] = key === "products" ? data.products || [] : data || [];
    renderList();
  } catch (e) { if (my === seq) $("#nk-list").innerHTML = emptyState("Gagal memuat data", e.message, "alert"); }
}
const loadCountries = () => load(`/api/nokos/countries?server=${st.server}`, "countries");
const loadServices = () => load(`/api/nokos/services?server=${st.server}&country_id=${encodeURIComponent(st.country.id)}`, "services");
const loadProducts = () => load(`/api/nokos/products?server=${st.server}&country_id=${encodeURIComponent(st.country.id)}&service_id=${encodeURIComponent(st.service.id)}`, "products");

/* Logo asli layanan OTP (file lokal /assets/services). Urutan penting: yang lebih spesifik dulu. */
const SVC_LOGOS = [
  [/whats\s*app|\bwa\b/, "whatsapp"], [/telegram|\btg\b/, "telegram"], [/messenger/, "messenger"], [/threads/, "threads"],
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
  [/huawei/, "huawei"], [/xiaomi|\bmi\b account/, "xiaomi"], [/samsung/, "samsung"], [/\boppo\b/, "oppo"], [/\bvivo\b/, "vivo"],
];
/* Layanan tanpa file logo: tile monogram berwarna brand. */
const SVC_MONO = [
  [/tokopedia/, "T", "#42B549"], [/lazada/, "L", "#0F146D"], [/\bovo\b/, "OVO", "#4C3494"], [/\bdana\b/, "D", "#118EEA"],
  [/gopay/, "GP", "#00AED6"], [/amazon/, "a", "#232F3E"], [/yahoo/, "Y!", "#6001D2"], [/openai|chat\s*gpt/, "AI", "#10A37F"],
  [/truecaller/, "TC", "#0087FF"], [/traveloka/, "T", "#1BA0E2"], [/bigo/, "B", "#00C2FF"], [/michat/, "M", "#F8562C"],
  [/bybit/, "B", "#F7A600"], [/yandex/, "Я", "#FC3F1D"], [/\bqq\b|tencent/, "QQ", "#12B7F5"], [/bumble/, "b", "#FFC629"],
];
const svcNorm = (v) => String(v || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[_-]+/g, " ").trim();
function svcLogo(svc) {
  const n = svcNorm(svc?.name || svc);
  const hit = SVC_LOGOS.find(([re]) => re.test(n));
  if (hit) return `<span class="nk-logo"><img src="/assets/services/${hit[1]}.svg" alt="" loading="lazy" decoding="async" width="28" height="28"></span>`;
  const mono = SVC_MONO.find(([re]) => re.test(n));
  if (mono) return `<span class="nk-logo nk-mono" style="background:${mono[2]}">${esc(mono[1])}</span>`;
  const url = svc && typeof svc === "object" ? svc.icon : null;
  if (url && /^https:\/\//.test(String(url))) return `<span class="nk-logo"><img src="${esc(url)}" alt="" loading="lazy" decoding="async" width="28" height="28"></span>`;
  const ini = n.replace(/[^a-z0-9 ]/g, "").split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  return `<span class="nk-logo nk-mono">${esc(ini)}</span>`;
}

function renderList() {
  const words = norm($("#nk-q").value).split(" ").filter(Boolean);
  const ok = (t) => { const h = norm(t); return words.every((w) => h.includes(w)); };
  const list = $("#nk-list");
  if (!st.country) {
    const rows = lists.countries.filter((c) => ok(`${c.name} ${c.code || ""} ${c.id}`));
    list.className = "nk-list nk-grid";
    list.innerHTML = rows.length ? rows.map((c) => `<button class="nk-item" data-pick="country" data-id="${esc(c.id)}">${icon("globe")}<span>${esc(c.name)}</span></button>`).join("")
      : emptyState("Negara tidak ditemukan", "", "search");
  } else if (!st.service) {
    const rows = lists.services.filter((s) => ok(`${s.name} ${s.id}`));
    list.className = "nk-list nk-grid";
    list.innerHTML = rows.length ? rows.map((s) => `<button class="nk-item" data-pick="service" data-id="${esc(s.id)}">${svcLogo(s)}<span>${esc(s.name)}</span></button>`).join("")
      : emptyState("Layanan tidak ditemukan", "", "search");
  } else {
    const rows = lists.products.filter((p) => ok(`${p.name} ${p.operator || ""} ${p.operator_id || ""}`));
    list.className = "nk-list";
    list.innerHTML = rows.length ? rows.map((p) => {
      const out = p.stock !== null && p.stock !== undefined && p.stock <= 0;
      return `<article class="smm-row"><div class="smm-main"><h4>${esc(p.name)}</h4>
        <span class="faint">${p.operator ? `Operator ${esc(p.operator)} · ` : ""}${p.stock !== null && p.stock !== undefined ? `Stok ${num(p.stock)}` : "Stok tersedia"}</span></div>
        <div class="smm-side"><strong>${rupiah(p.price)}</strong>
        <button class="btn btn-primary btn-sm" data-pick="product" data-id="${esc(p.id)}" ${out ? "disabled" : ""}>${out ? "Habis" : "Beli"}</button></div></article>`;
    }).join("") : emptyState("Produk tidak tersedia", "Coba layanan, negara, atau server lain.", "box");
  }
}

async function buy(p, btn) {
  if (!currentSession()) { location.href = "login.html?next=nokos.html"; return; }
  if (!p) return;
  const okk = await confirmDialog("Beli nomor?", `${st.service.name} · ${st.country.name} — ${rupiah(p.price)}. Saldo dikembalikan otomatis bila OTP tidak masuk.`, "Beli sekarang");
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
function tick() { $$("[data-exp]").forEach((el) => (el.textContent = left(el.dataset.exp))); }

function activeCard(o) {
  const n = o.nokos;
  const waiting = !n.otp;
  return `<article class="card nk-card" data-oid="${esc(o.id)}">
    <div class="row-between wrap"><div class="row" style="gap:.6rem;min-width:0">${svcLogo(n.service)}<div class="stack-sm" style="gap:.1rem"><strong>${esc(n.service || "")} · ${esc(n.country || "")}</strong>
      <span class="faint mono">${esc(o.order_number)}</span></div></div>
      <div class="row" style="gap:.4rem">${n.expires_at ? `<span class="badge plain mono" title="Sisa waktu">${icon("clock")}<span data-exp="${esc(n.expires_at)}">${left(n.expires_at)}</span></span>` : ""}${badge(o.status)}</div></div>
    <div class="nk-field"><span class="faint">Nomor</span><div class="row-between"><strong class="mono nk-big">${esc(n.phone || "Menunggu nomor…")}</strong>
      ${n.phone ? `<button class="btn btn-sm" data-copy="${esc(n.phone)}">${icon("copy")} Salin</button>` : ""}</div></div>
    <div class="nk-field ${waiting ? "is-wait" : "is-otp"}"><span class="faint">Kode OTP</span><div class="row-between">
      ${waiting ? `<span class="row" style="gap:.5rem"><span class="spinner"></span><span class="muted">Menunggu SMS masuk…</span></span>` : `<strong class="mono nk-big nk-otp">${esc(n.otp)}</strong><button class="btn btn-sm btn-primary" data-copy="${esc(n.otp)}">${icon("copy")} Salin</button>`}</div>
      ${n.otp_message ? `<p class="hint" style="margin:.35rem 0 0;word-break:break-word">${esc(n.otp_message)}</p>` : ""}</div>
    <div class="row wrap" style="gap:.4rem">
      ${waiting ? `<button class="btn btn-sm btn-danger" data-act="cancel">${icon("x")} Batalkan</button>` : `<button class="btn btn-sm" data-act="finish">${icon("check")} Selesai</button>`}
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
