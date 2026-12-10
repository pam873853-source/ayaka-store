// Halaman SMM Panel: semua layanan IndoSMM (real-time dari backend), saldo & total belanja live, pemesanan.
import { get, post } from "./api.js";
import { currentSession, isAdmin } from "./auth.js";
import { $, $$, ago, badge, dt, emptyState, esc, icon, modal, num, refreshBalance, rupiah, setLoading, showFieldErrors, toast, toastError } from "./app.js";

const PER_PAGE = 50;
const SUMMARY_MS = 10000;
let state = { q: "", category: "", sort: "default", page: 1 };
let reqSeq = 0;

const priceOf = (svc, qty) => svc.type.toLowerCase() === "package" ? Math.ceil(svc.rate_per_1000) : Math.ceil((svc.rate_per_1000 * qty) / 1000);

export async function initSmm() {
  const s = currentSession();
  const root = $("#main");
  root.innerHTML = `
    <div class="page-head reveal"><div><h2>SMM Panel</h2><p>Semua layanan media sosial dari IndoSMM, disinkronkan otomatis secara berkala.</p></div>
      <div class="row wrap"><span class="hint" data-sync-info></span></div></div>
    ${s && isAdmin() ? `<section class="card stack reveal smm-provider" aria-label="Akun IndoSMM">
      <div class="row-between wrap"><h3 class="h3">${icon("server")} Akun IndoSMM</h3><span class="faint live-dot" data-pv-at>Menghubungkan ke IndoSMM…</span></div>
      <div class="smm-stats">
        <div class="card-sub stat"><span class="hint">Saldo IndoSMM</span><strong class="stat-value" data-pv-balance>—</strong><span class="faint">Langsung dari API IndoSMM</span></div>
        <div class="card-sub stat"><span class="hint">Total belanja di IndoSMM</span><strong class="stat-value" data-pv-spent>—</strong><span class="faint" data-pv-orders>Biaya yang ditagih IndoSMM</span></div>
        <div class="card-sub stat"><span class="hint">Pesanan aktif di IndoSMM</span><strong class="stat-value" data-pv-active>—</strong><span class="faint">Pending / In progress</span></div>
      </div></section>` : ""}
    ${s ? `<div class="grid-stats smm-stats reveal">
      <div class="card stat"><span class="hint">Saldo akun</span><strong class="stat-value" data-live-balance>—</strong><span class="faint live-dot" data-live-at>Memuat…</span></div>
      <div class="card stat"><span class="hint">Total belanja</span><strong class="stat-value" data-live-spent>—</strong><span class="faint">Pesanan berstatus sukses</span></div>
      <div class="card stat"><span class="hint">Pesanan SMM aktif</span><strong class="stat-value" data-live-active>—</strong><span class="faint">Diproses provider</span></div>
    </div>` : `<div class="card row-between wrap reveal"><span class="muted">Masuk untuk melihat saldo, total belanja, dan memesan layanan.</span><a class="btn btn-primary btn-sm" href="login.html?next=smm.html">Masuk</a></div>`}
    <div id="smm-off" class="hidden"></div>
    <section class="card stack reveal" id="smm-catalog">
      <div class="smm-filters">
        <label class="field grow"><span class="sr-only">Cari layanan</span><input class="input" type="search" placeholder="Cari nama layanan atau ID…" data-q autocomplete="off"></label>
        <label class="field"><span class="sr-only">Kategori</span><select class="input" data-cat><option value="">Semua kategori</option></select></label>
        <label class="field"><span class="sr-only">Urutkan</span><select class="input" data-sort>
          <option value="default">Urutan provider</option><option value="price_asc">Harga termurah</option><option value="price_desc">Harga termahal</option><option value="id">ID layanan</option></select></label>
      </div>
      <div class="row-between wrap"><span class="hint" data-total></span><span class="hint" data-pageinfo></span></div>
      <div class="smm-list" data-list aria-live="polite"></div>
      <div class="row-between" data-pager></div>
    </section>
    ${s ? `<section class="card stack reveal"><div class="row-between"><h3 class="h3">Riwayat pesanan SMM</h3>
      <button class="btn btn-sm" data-refresh-orders>${icon("refresh")} Perbarui status</button></div><div data-orders></div></section>` : ""}`;

  let st;
  try { st = (await get("/api/smm/status")).data; } catch (e) { st = { configured: false }; }
  if (!st.configured || !st.enabled) {
    $("#smm-catalog").classList.add("hidden");
    const off = $("#smm-off"); off.classList.remove("hidden");
    off.innerHTML = `<div class="card">${emptyState(!st.configured ? "SMM Panel belum aktif" : "SMM Panel sedang dinonaktifkan",
      !st.configured ? "Integrasi IndoSMM belum dikonfigurasi oleh admin, sehingga belum ada layanan yang ditampilkan." : "Admin menonaktifkan pemesanan SMM sementara.", "smm")}</div>`;
  } else {
    syncInfo(st);
    loadCategories();
    bindFilters();
    loadServices();
  }
  if (s) { startSummary(); loadOrders(); bindOrders(); }
  if (s && isAdmin()) startProviderSummary();
}

function syncInfo(st) {
  const el = $("[data-sync-info]");
  if (el) el.textContent = st.last_sync_at ? `Sinkron terakhir ${ago(st.last_sync_at)} · ${num(st.total_services)} layanan` : "Menyinkronkan layanan…";
}

async function loadCategories() {
  try {
    const { data } = await get("/api/smm/categories");
    $("[data-cat]").insertAdjacentHTML("beforeend", data.map((c) => `<option value="${esc(c.name)}">${esc(c.name)} (${num(c.count)})</option>`).join(""));
  } catch { /* filter tetap jalan tanpa daftar kategori */ }
}

function bindFilters() {
  let t;
  $("[data-q]").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value.trim(); state.page = 1; loadServices(); }, 300); });
  $("[data-cat]").addEventListener("change", (e) => { state.category = e.target.value; state.page = 1; loadServices(); });
  $("[data-sort]").addEventListener("change", (e) => { state.sort = e.target.value; state.page = 1; loadServices(); });
  $("[data-pager]").addEventListener("click", (e) => {
    const b = e.target.closest("[data-pg]"); if (!b) return;
    state.page += Number(b.dataset.pg); loadServices(); $("#smm-catalog").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("[data-list]").addEventListener("click", (e) => {
    const b = e.target.closest("[data-order]"); if (!b) return;
    openOrder(JSON.parse(b.closest("[data-svc]").dataset.svc));
  });
}

async function loadServices() {
  const my = ++reqSeq;
  const list = $("[data-list]");
  list.classList.add("is-loading-list");
  if (!list.children.length) list.innerHTML = Array.from({ length: 6 }, () => '<div class="skeleton" style="height:76px;border-radius:12px"></div>').join("");
  const p = new URLSearchParams({ page: state.page, per_page: PER_PAGE, sort: state.sort });
  if (state.q) p.set("q", state.q);
  if (state.category) p.set("category", state.category);
  try {
    const { data, meta } = await get("/api/smm/services?" + p);
    if (my !== reqSeq) return;
    $("[data-total]").textContent = `${num(meta.total)} layanan ditemukan`;
    $("[data-pageinfo]").textContent = meta.pages ? `Halaman ${num(meta.page)} dari ${num(meta.pages)}` : "";
    list.innerHTML = data.length ? data.map(svcRow).join("") : emptyState("Layanan tidak ditemukan", "Coba kata kunci atau kategori lain.", "search");
    $("[data-pager]").innerHTML = meta.pages > 1 ? `<button class="btn btn-sm" data-pg="-1" ${meta.page <= 1 ? "disabled" : ""}>${icon("chevronLeft")} Sebelumnya</button>
      <button class="btn btn-sm" data-pg="1" ${meta.page >= meta.pages ? "disabled" : ""}>Berikutnya ${icon("chevronRight")}</button>` : "";
    if (meta.last_sync_at) $("[data-sync-info]").textContent = `Sinkron terakhir ${ago(meta.last_sync_at)}`;
  } catch (e) { if (my === reqSeq) list.innerHTML = emptyState("Gagal memuat layanan", e.message, "alert"); }
  finally { if (my === reqSeq) list.classList.remove("is-loading-list"); }
}

function svcRow(s) {
  const pkg = s.type.toLowerCase() === "package";
  const json = esc(JSON.stringify(s));
  return `<article class="smm-row" data-svc="${json}">
    <div class="smm-main"><div class="row wrap" style="gap:.4rem"><span class="badge plain mono">#${esc(s.id)}</span><span class="badge plain">${esc(s.type)}</span>
      ${s.refill ? '<span class="badge plain">Refill</span>' : ""}</div>
      <h4>${esc(s.name)}</h4><span class="faint smm-cat">${esc(s.category)}</span></div>
    <div class="smm-side"><div class="stack-sm" style="gap:.05rem;text-align:right"><strong>${rupiah(s.rate_per_1000)}</strong><span class="faint">${pkg ? "per paket" : "per 1.000"} · min ${num(s.min)} / maks ${num(s.max)}</span></div>
      ${s.orderable ? `<button class="btn btn-primary btn-sm" data-order>Pesan</button>` : `<span class="hint" title="Tipe layanan ini belum didukung form website">Belum didukung</span>`}</div>
  </article>`;
}

function openOrder(svc) {
  if (!currentSession()) { location.href = "login.html?next=smm.html"; return; }
  const typ = svc.type.toLowerCase();
  const pkg = typ === "package", cc = typ === "custom comments";
  const m = modal({ title: "Pesan layanan SMM", body: `
    <form class="stack" data-f novalidate>
      <div class="card-sub stack-sm"><strong>${esc(svc.name)}</strong><span class="faint">#${esc(svc.id)} · ${esc(svc.category)}</span>
        ${svc.description ? `<p class="muted" style="white-space:pre-line;font-size:.85rem;margin:.3rem 0 0">${esc(svc.description)}</p>` : ""}</div>
      <label class="field"><span class="label">Link / target</span><input class="input" name="link" required maxlength="500" placeholder="https://instagram.com/username" autocomplete="off"><span class="field-error"></span></label>
      ${cc ? `<label class="field"><span class="label">Komentar (satu per baris)</span><textarea class="input" name="comments" rows="5" placeholder="Mantap!\nKeren banget"></textarea><span class="hint" data-cc-count></span><span class="field-error"></span></label>`
        : pkg ? "" : `<label class="field"><span class="label">Jumlah</span><input class="input" name="quantity" type="number" inputmode="numeric" min="${svc.min}" max="${svc.max}" step="1" value="${svc.min}" required><span class="hint">Min ${num(svc.min)} · maks ${num(svc.max)}</span><span class="field-error"></span></label>`}
      <div class="row-between card-sub"><span class="muted">Total harga</span><strong data-total-price>—</strong></div>
      <div class="row-between"><span class="hint">Saldo Anda</span><span class="hint" data-balance>—</span></div>
      <p class="hint">Saldo dipotong saat pesanan dikirim ke IndoSMM dan dikembalikan otomatis bila provider menolak atau membatalkan pesanan.</p>
    </form>`,
    foot: `<button class="btn" data-close>Batal</button><button class="btn btn-primary" data-submit>Pesan sekarang</button>` });
  const f = m.root.querySelector("[data-f]");
  const qtyOf = () => pkg ? 1 : cc ? (f.comments.value.split("\n").map((x) => x.trim()).filter(Boolean).length) : Number(f.quantity.value || 0);
  const upd = () => {
    const q = qtyOf();
    if (cc) m.root.querySelector("[data-cc-count]").textContent = `${num(q)} komentar (min ${num(svc.min)} · maks ${num(svc.max)})`;
    m.root.querySelector("[data-total-price]").textContent = q > 0 ? rupiah(priceOf(svc, q)) : "—";
  };
  f.addEventListener("input", upd); upd();
  get("/api/me/balance").then(({ data }) => refreshBalance(data.balance)).catch(() => {});
  const key = (crypto.randomUUID?.() || String(Date.now()) + Math.random()).replace(/[^A-Za-z0-9-]/g, "").slice(0, 64);
  const btn = m.root.querySelector("[data-submit]");
  const submit = async (e) => {
    e?.preventDefault();
    showFieldErrors(f, null);
    setLoading(btn, true, "Mengirim…");
    try {
      const body = { service_id: String(svc.id), link: f.link.value.trim(), quantity: qtyOf() || 1, idempotency_key: key };
      if (cc) body.comments = f.comments.value;
      const { data } = await post("/api/smm/order", body);
      m.close();
      if (data.status === "FAILED") toast("Pesanan ditolak provider", (data.failure_reason || "") + " Saldo sudah dikembalikan.", "error");
      else toast("Pesanan dikirim", `${data.order_number} sedang diproses IndoSMM.`, "success");
      tickSummary(); loadOrders();
    } catch (err) { showFieldErrors(f, err); toastError(err); }
    finally { setLoading(btn, false); }
  };
  btn.addEventListener("click", submit); f.addEventListener("submit", submit);
}

/* --------------------------------------------------------- saldo & belanja real-time */
let lastSum = null;
async function tickSummary() {
  if (document.hidden) return;
  try {
    const { data } = await get("/api/smm/summary");
    const set = (sel, v) => { const el = $(sel); if (!el) return; if (el.textContent !== v) { el.textContent = v; el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); } };
    set("[data-live-balance]", rupiah(data.balance)); set("[data-live-spent]", rupiah(data.total_spent)); set("[data-live-active]", num(data.active_orders));
    const at = $("[data-live-at]"); if (at) at.textContent = "Langsung · diperbarui " + new Date().toLocaleTimeString("id-ID");
    refreshBalance(data.balance);
    if (lastSum && lastSum.active_orders !== data.active_orders) loadOrders();
    lastSum = data;
  } catch { /* coba lagi pada tick berikutnya */ }
}
function startSummary() {
  tickSummary();
  setInterval(tickSummary, SUMMARY_MS);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) tickSummary(); });
  // pesanan aktif diperbarui dari provider tiap 30 detik
  setInterval(async () => { if (!document.hidden && lastSum?.active_orders) { try { await post("/api/smm/orders/refresh"); tickSummary(); loadOrders(); } catch {} } }, 30000);
}

async function loadOrders() {
  const box = $("[data-orders]"); if (!box) return;
  try {
    const { data } = await get("/api/smm/orders?limit=20");
    box.innerHTML = data.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Pesanan</th><th>Layanan</th><th>Target</th><th>Total</th><th>Status</th></tr></thead><tbody>
      ${data.map((o) => `<tr><td><span class="mono">${esc(o.order_number)}</span><br><small class="faint">${dt(o.created_at)}</small></td>
        <td>${esc(o.target?.service || o.items?.[0]?.package_name || "-")}<br><small class="faint">#${esc(o.target?.service_id || "")} · ${num(o.items?.[0]?.quantity || 0)}</small></td>
        <td class="truncate" style="max-width:220px">${esc(o.target?.link || "-")}</td><td>${rupiah(o.total_amount)}</td>
        <td>${badge(o.status)}${o.provider?.remains ? `<br><small class="faint">Sisa ${num(o.provider.remains)}</small>` : ""}${o.failure_reason ? `<br><small class="faint">${esc(o.failure_reason)}</small>` : ""}</td></tr>`).join("")}
      </tbody></table></div>` : emptyState("Belum ada pesanan SMM", "Pesanan yang Anda buat akan tampil di sini.", "receipt");
  } catch (e) { box.innerHTML = emptyState("Gagal memuat riwayat", e.message, "alert"); }
}
function bindOrders() {
  $("[data-refresh-orders]")?.addEventListener("click", async (e) => {
    const b = e.currentTarget; setLoading(b, true, "Memeriksa…");
    try { const { data } = await post("/api/smm/orders/refresh"); toast("Status diperbarui", `${num(data.checked)} pesanan dicek ke IndoSMM.`); tickSummary(); loadOrders(); }
    catch (err) { toastError(err); } finally { setLoading(b, false); }
  });
}

/* ------------------------------------------------------------------ akun IndoSMM real-time (admin) */
function money(v, cur) {
  if (v === null || v === undefined) return "—";
  if (!cur || cur === "IDR") return rupiah(v);
  return `${Number(v).toLocaleString("id-ID", { maximumFractionDigits: 4 })} ${esc(cur)}`;
}
async function tickProvider() {
  if (document.hidden) return;
  const set = (sel, v) => { const el = $(sel); if (!el || el.textContent === v) return; el.textContent = v; el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); };
  try {
    const { data } = await get("/api/smm/provider-summary");
    const at = $("[data-pv-at]");
    if (!data.configured) { if (at) at.textContent = "INDOSMM_API_KEY belum diisi"; return; }
    const cur = data.balance?.currency || data.currency;
    set("[data-pv-balance]", data.balance ? money(data.balance.amount, cur) : "Gagal");
    set("[data-pv-spent]", money(data.total_spent, cur)); set("[data-pv-active]", num(data.active_orders));
    const o = $("[data-pv-orders]"); if (o) o.textContent = `${num(data.total_orders)} pesanan dikirim ke IndoSMM`;
    if (at) at.textContent = data.balance_error ? data.balance_error : "Real-time · " + new Date().toLocaleTimeString("id-ID");
  } catch (e) { const at = $("[data-pv-at]"); if (at) at.textContent = e.message || "Gagal memuat"; }
}
function startProviderSummary() {
  tickProvider();
  setInterval(tickProvider, 10000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) tickProvider(); });
}
