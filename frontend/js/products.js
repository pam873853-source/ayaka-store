// Katalog: landing page, daftar produk per kategori, dan halaman detail + form pemesanan.
import { get, post } from "./api.js";
import { POLL_PRODUCT_MS } from "./config.js";
import { currentSession, loadSession } from "./auth.js";
import { $, $$, SOCIAL_LOGOS, fillMarquee, badge, confirmDialog, emptyState, esc, icon, logo, modal, observeReveal, refreshBalance, rupiah,
         setLoading, showFieldErrors, skeletonCards, toast, toastError, dt, linkify, copyText, qrisPaymentModal } from "./app.js";

const CAT_ICON = { "app-premium": "app", "game-topup": "game", "smm-panel": "smm", nokos: "phone" };

export function productCard(p) {
  const soon = p.status !== "AVAILABLE";
  const price = p.price_from !== null && p.price_from !== undefined ? `<span class="p-price">${p.category.slug === "smm-panel" ? "" : "Mulai "}${rupiah(p.price_from)}</span>` : `<span class="faint">${soon ? "Segera hadir" : p.slug === "nokos-rexyz" ? "Harga real-time" : "Harga belum diatur"}</span>`;
  const stock = p.track_stock ? (p.status === "AVAILABLE" ? `Stok: ${p.stock_total ?? 0}` : "") : (p.status === "AVAILABLE" ? "Proses cepat" : "");
  return `<a class="card card-hover p-card ${soon ? "is-soon" : ""}" href="${p.slug === "smm-indosmm" ? "smm.html" : p.slug === "nokos-rexyz" ? "nokos.html" : "product.html?slug=" + encodeURIComponent(p.slug)}" aria-label="${esc(p.name)} — ${esc(p.status)}">
    <div class="p-top">${logo(p)}${badge(p.status)}</div>
    <div class="stack-sm"><h3>${esc(p.name)}</h3><p class="p-desc">${esc(p.short_desc || "")}</p></div>
    <div class="p-meta"><div class="stack-sm" style="gap:.1rem">${price}<span>${esc(stock)}</span></div><span class="row" style="gap:.3rem">${soon ? "Detail" : "Beli"} ${icon("arrowRight", "").replace("<svg", '<svg width="16" height="16"')}</span></div>
  </a>`;
}

/* =================================================================== LANDING */
export async function initLanding() {
  const s = currentSession();
  $$("[data-auth-guest]").forEach((el) => el.classList.toggle("hidden", !!s));
  $$("[data-auth-user]").forEach((el) => el.classList.toggle("hidden", !s));
  $$("[data-year]").forEach((el) => (el.textContent = new Date().getFullYear()));
  const nav = $(".nav");
  addEventListener("scroll", () => nav?.classList.toggle("scrolled", scrollY > 8), { passive: true });
  $("[data-burger]")?.addEventListener("click", (e) => {
    const m = $("#mobile-menu"); const open = m.classList.toggle("hidden") === false;
    e.currentTarget.setAttribute("aria-expanded", String(open)); e.currentTarget.innerHTML = icon(open ? "x" : "menu");
  });
  $$("#mobile-menu a").forEach((a) => a.addEventListener("click", () => $("#mobile-menu").classList.add("hidden")));

  const targets = { "app-premium": $("#grid-app"), "game-topup": $("#grid-game"), "smm-panel": $("#grid-smm") };
  Object.values(targets).forEach((t) => t && (t.innerHTML = skeletonCards(4)));
  fillMarquee($("#marquee-b"), SOCIAL_LOGOS); fillMarquee($("#marquee-a"), []);   // logo sosmed selalu tampil, tidak bergantung pada API
  const CAT_KEY = "ayaka_catalog_v1";
  const paint = (data) => {
    const all = data.flatMap((c) => c.products);
    // Baris atas (berjalan ke kiri): app premium + game; baris bawah (ke kanan): sosial media
    fillMarquee($("#marquee-a"), all.filter((p) => ["app-premium", "game-topup"].includes(p.category.slug)));
    for (const c of data) {
      const el = targets[c.slug]; if (!el) continue;
      el.innerHTML = c.products.length ? c.products.map(productCard).join("") : emptyState("Belum ada produk");
      el.classList.add("reveal-stagger");
      const cnt = $(`[data-count="${c.slug}"]`); if (cnt) cnt.textContent = `${c.products.filter((p) => p.status === "AVAILABLE").length} tersedia · ${c.products.length} layanan`;
    }
    observeReveal();
  };
  // Tampilkan katalog terakhir dari cache seketika, lalu perbarui dari server.
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(CAT_KEY) || "null"); } catch {}
  if (Array.isArray(cached) && cached.length) { try { paint(cached); } catch { cached = null; } }
  try {
    const { data } = await get("/api/catalog");
    const json = JSON.stringify(data);
    if (json !== JSON.stringify(cached)) paint(data);
    try { localStorage.setItem(CAT_KEY, json); } catch {}
    get("/api/smm/status").then(({ data: st }) => {
      $$('[data-count="smm-panel"]').forEach((el) => (el.textContent = st.configured && st.total_services
        ? `${st.total_services.toLocaleString("id-ID")} layanan IndoSMM` : "Belum aktif"));
    }).catch(() => {});
  } catch (e) {
    if (Array.isArray(cached) && cached.length) return observeReveal();   // tetap pakai cache bila server gagal
    fillMarquee($("#marquee-a"), []);
    Object.values(targets).forEach((t) => t && (t.innerHTML = emptyState("Katalog gagal dimuat", e.message, "alert")));
  }
  observeReveal();
}

/* =================================================================== DAFTAR PRODUK */
export async function initProducts() {
  const params = new URLSearchParams(location.search);
  let cat = params.get("category") || "all";
  const grid = $("#product-grid"), tabs = $("#cat-tabs"), search = $("#product-search");
  let catalog = [];
  const titles = { all: ["Semua Produk", "Layanan digital AYAKA STORE dengan status real-time."],
    "app-premium": ["App Premium", "Akun & langganan aplikasi premium. Status dan stok diperbarui langsung dari database."],
    "game-topup": ["Game Top Up", "Top up game favorit. Layanan akan aktif setelah dibuka admin."],
    "smm-panel": ["SMM Panel", "Layanan media sosial terhubung ke provider melalui REST API."],
    nokos: ["Nokos", "Nomor virtual untuk menerima OTP dari berbagai aplikasi dan negara."] };

  // Pencarian: tidak peka huruf besar/aksen/spasi, semua kata harus cocok, dan ikut mencari nama/slug kategori.
  const norm = (v) => String(v || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const ALIAS = { nokos: "nokos nomor virtual nomer kosong otp sms verifikasi whatsapp telegram" };
  const hay = (p, c) => norm([p.name, p.slug, p.short_desc, c.name, c.slug, p.category?.name, ALIAS[c.slug]].join(" "));
  const matches = (p, c, words) => { if (!words.length) return true; const h = hay(p, c), hs = h.replace(/ /g, "");
    return words.every((w) => h.includes(w) || hs.includes(w)); };
  const pick = (cats, words, status) => cats.flatMap((c) => (c.products || []).filter((p) => matches(p, c, words) && (!status || p.status === status)));
  const render = () => {
    const [t, sub] = titles[cat] || titles.all;
    $("#page-title").textContent = t; $("#page-sub").textContent = sub;
    $$(".tab", tabs).forEach((b) => b.setAttribute("aria-selected", String(b.dataset.cat === cat)));
    const words = norm(search.value).split(" ").filter(Boolean);
    const status = $("#status-filter").value;
    let filtered = pick(catalog.filter((c) => cat === "all" || c.slug === cat), words, status);
    let note = "";
    if (!filtered.length && words.length && cat !== "all") {
      // Tidak ada di kategori ini: tampilkan hasil dari semua kategori agar produk tidak "hilang"
      const other = pick(catalog, words, status);
      if (other.length) { filtered = other; note = `<p class="hint" style="grid-column:1/-1">Tidak ada di kategori ini — menampilkan ${other.length} hasil dari semua kategori.</p>`; }
    }
    grid.innerHTML = filtered.length ? note + filtered.map(productCard).join("") : emptyState("Produk tidak ditemukan", "Coba kata kunci atau filter lain.", "search");
  };
  tabs.innerHTML = [["all", "Semua"], ["app-premium", "App Premium"], ["game-topup", "Game Top Up"], ["smm-panel", "SMM Panel"], ["nokos", "Nokos"]]
    .map(([k, l]) => `<button class="tab" role="tab" data-cat="${k}" aria-selected="${k === cat}">${l}</button>`).join("");
  tabs.addEventListener("click", (e) => {
    const b = e.target.closest(".tab"); if (!b) return; cat = b.dataset.cat;
    history.replaceState(null, "", cat === "all" ? "products.html" : `products.html?category=${cat}`);
    $$(".sb-link").forEach((l) => l.classList.toggle("active", l.getAttribute("href") === `products.html?category=${cat}`));
    render();
  });
  search.addEventListener("input", render);
  $("#status-filter").addEventListener("change", render);
  grid.innerHTML = skeletonCards(8);
  const load = async () => { try { catalog = (await get("/api/catalog")).data; render(); } catch (e) { grid.innerHTML = emptyState("Gagal memuat katalog", e.message, "alert"); } };
  await load();
  setInterval(() => { if (!document.hidden) load(); }, POLL_PRODUCT_MS * 3);
}

/* =================================================================== DETAIL + ORDER */
const EXTRA = {
  "alight-motion": {
    title: "Kenapa Alight Motion Pro?",
    points: ["Ekspor video tanpa watermark", "Akses seluruh efek & preset premium", "Keyframe, masking, dan blending lanjutan",
      "Ekspor kualitas tinggi hingga 4K (tergantung perangkat)", "Pengiriman akun diproses admin dan tercatat di riwayat pesanan"],
    steps: ["Pilih paket & isi email tujuan", "Konfirmasi pesanan — saldo hanya dipotong setelah validasi stok & saldo berhasil",
      "Akun langsung dikirim otomatis bila stok akun tersedia (selain itu PENDING & diproses admin)", "Detail akses tersimpan di halaman Riwayat Transaksi"],
  },
};

export async function initProductDetail() {
  const slug = new URLSearchParams(location.search).get("slug");
  const root = $("#product-root");
  if (!slug) { root.innerHTML = emptyState("Produk tidak ditemukan", "", "alert"); return; }
  root.innerHTML = `<div class="skeleton" style="height:120px;border-radius:14px"></div><div class="pd-layout"><div class="skeleton" style="height:360px;border-radius:14px"></div><div class="skeleton" style="height:360px;border-radius:14px"></div></div>`;
  let product = null, selected = null;
  // Kode diskon: dipertahankan saat panel dirender ulang (ganti paket/jumlah). Harga final tetap dihitung server.
  let discCode = sessionStorage.getItem("ayaka_voucher") || "", discInfo = null, discSeq = 0;
  // Kedaluwarsa kode diskon: saat waktunya habis, diskon dilepas dan harga kembali normal otomatis.
  let discDeadline = 0, discTimer = 0, onDiscExpire = null;
  const clearDiscExpiry = () => { clearTimeout(discTimer); discTimer = 0; discDeadline = 0; };
  const checkDiscExpiry = () => {
    if (!discInfo || !discDeadline) return;
    const left = discDeadline - Date.now();
    if (left > 0) { clearTimeout(discTimer); discTimer = setTimeout(checkDiscExpiry, Math.min(left, 60_000)); return; }
    const code = discInfo.code; clearDiscExpiry(); discInfo = null; discCode = ""; sessionStorage.removeItem("ayaka_voucher");
    toast("Kode diskon kedaluwarsa", `Masa berlaku ${code} sudah habis. Harga kembali normal.`, "info");
    onDiscExpire?.(code);
  };
  const armDiscExpiry = (data) => {
    clearDiscExpiry();
    if (data?.expires_in == null) return;
    discDeadline = Date.now() + Number(data.expires_in) * 1000;
    checkDiscExpiry();
  };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkDiscExpiry(); });

  const fetchProduct = async () => (await get(`/api/catalog/products/${encodeURIComponent(slug)}`)).data;
  try { product = await fetchProduct(); }
  catch (e) { root.innerHTML = emptyState("Produk tidak ditemukan", e.message, "alert"); return; }
  document.title = `${product.name} — AYAKA STORE`;
  $$(".sb-link").forEach((l) => l.classList.toggle("active", l.getAttribute("href") === `products.html?category=${product.category.slug}`));

  const extra = EXTRA[product.slug];
  const isSmm = product.category.slug === "smm-panel";
  root.innerHTML = `
    <a href="products.html?category=${esc(product.category.slug)}" class="btn btn-ghost btn-sm" style="justify-self:start">${icon("chevronLeft")} ${esc(product.category.name)}</a>
    <section class="card pd-hero reveal">${logo(product, "lg")}
      <div class="stack-sm"><div class="row wrap">${badge(product.status)}<span class="badge plain">${esc(product.category.name)}</span></div>
        <h2 class="h2">${esc(product.name)}</h2><p class="muted">${esc(product.short_desc || "")}</p></div></section>
    <div class="pd-layout">
      <div class="stack">
        <section class="card stack reveal"><h3 class="h3">Deskripsi produk</h3><p class="muted" style="white-space:pre-line">${esc(product.description || product.short_desc || "")}</p>
          ${extra ? `<div class="divider"></div><h3 class="h3">${esc(extra.title)}</h3><ul class="feature-list">${extra.points.map((p) => `<li>${icon("check")}${esc(p)}</li>`).join("")}</ul>` : ""}</section>
        ${extra ? `<section class="card stack reveal"><h3 class="h3">Alur pemesanan</h3><ol class="feature-list">${extra.steps.map((p, i) => `<li><span class="badge plain mono">${i + 1}</span>${esc(p)}</li>`).join("")}</ol></section>` : ""}
        <section class="card stack reveal" id="my-history"><div class="row-between"><h3 class="h3">Riwayat pembelian Anda</h3><a class="btn btn-ghost btn-sm" href="transactions.html">Semua ${icon("arrowRight")}</a></div><div id="history-body"></div></section>
      </div>
      <aside class="card stack order-panel reveal" id="order-panel" aria-live="polite"></aside>
    </div>`;

  const panel = $("#order-panel");
  const renderPanel = () => {
    const s = currentSession();
    if (product.status === "COMING_SOON") {
      panel.innerHTML = `<div class="empty">${icon("clock")}<strong>Coming Soon</strong><span class="hint">Produk ini belum dibuka. Harga dan paket akan tampil setelah admin mengaktifkannya.</span></div>`; return;
    }
    if (product.status !== "AVAILABLE") {
      panel.innerHTML = `<div class="empty">${icon("alert")}<strong>${product.status === "OUT_OF_STOCK" ? "Stok habis" : "Tidak tersedia"}</strong><span class="hint">Pembelian sementara ditutup.</span></div>`; return;
    }
    const pkgs = product.packages;
    if (!pkgs.length) { panel.innerHTML = `<div class="empty">${icon("package")}<strong>Paket belum dikonfigurasi</strong><span class="hint">Admin belum menambahkan paket & harga untuk produk ini.</span></div>`; return; }
    if (!selected || !pkgs.find((p) => p.id === selected)) selected = (pkgs.find((p) => !product.track_stock || p.stock > 0) || pkgs[0]).id;
    const pk = pkgs.find((p) => p.id === selected);
    const fields = (product.input_fields || []).map((f) => `<div class="field"><label for="f-${esc(f.key)}">${esc(f.label)}${f.required ? " *" : ""}</label>
      <input class="input" id="f-${esc(f.key)}" name="${esc(f.key)}" data-target type="${f.type === "email" ? "email" : f.type === "url" ? "url" : "text"}" ${f.type === "number" ? 'inputmode="numeric"' : ""} ${f.required ? "required" : ""} maxlength="300" autocomplete="off"><div class="field-error"></div></div>`).join("");
    // Paket harga tetap (mis. App Premium): tombol - / + ; maksimal dibatasi stok bila stok dilacak.
    const stepMax = product.track_stock ? Math.max(pk.min_qty, Math.min(pk.max_qty, pk.stock || 0)) : pk.max_qty;
    const qtyField = pk.pricing_mode === "PER_1000"
      ? `<div class="field"><label for="qty">Jumlah (min ${pk.min_qty.toLocaleString("id-ID")}, maks ${pk.max_qty.toLocaleString("id-ID")})</label>
         <input class="input" id="qty" name="quantity" type="number" inputmode="numeric" min="${pk.min_qty}" max="${pk.max_qty}" value="${pk.min_qty}" required><div class="field-error"></div></div>`
      : pk.max_qty > 1
      ? `<div class="field"><label for="qty">Jumlah</label>
         <div class="qty-stepper" role="group" aria-label="Atur jumlah">
           <button type="button" class="btn qty-btn" data-qty-step="-1" aria-label="Kurangi jumlah">−</button>
           <input class="input qty-input" id="qty" name="quantity" type="number" inputmode="numeric" min="${pk.min_qty}" max="${stepMax}" value="${pk.min_qty}" required aria-live="polite">
           <button type="button" class="btn qty-btn" data-qty-step="1" aria-label="Tambah jumlah">+</button>
         </div>
         <div class="hint" id="qty-hint">${rupiah(pk.price)} × <span data-qty-n>${pk.min_qty}</span> · maks ${stepMax}${product.track_stock ? " (sesuai stok)" : ""}</div><div class="field-error"></div></div>` : "";
    panel.innerHTML = `<div class="row-between"><h3 class="h3">Form pemesanan</h3>${product.track_stock ? `<span class="badge plain" data-live-stock>Stok total: ${product.stock_total ?? 0}</span>` : ""}</div>
      <form id="order-form" class="stack" novalidate>
        <fieldset class="pkg-list" style="border:0;padding:0;margin:0"><legend class="label" style="margin-bottom:.5rem">Pilih paket</legend>
          ${pkgs.map((p) => { const out = product.track_stock && p.stock <= 0; return `<label class="pkg ${out ? "disabled" : ""}"><input type="radio" name="package" value="${esc(p.id)}" ${p.id === selected ? "checked" : ""} ${out ? "disabled" : ""}>
            <span><span class="pkg-name">${esc(p.name)}</span><br><span class="pkg-sub">${esc([p.duration_label, product.track_stock ? (out ? "Stok habis" : `Stok ${p.stock}`) : null, p.pricing_mode === "PER_1000" ? "per 1.000" : null].filter(Boolean).join(" · "))}</span></span>
            <span class="pkg-price">${rupiah(p.price)}</span></label>`; }).join("")}
        </fieldset>
        ${pk.description ? `<p class="hint">${esc(pk.description)}</p>` : ""}
        ${qtyField}${fields}
        <div class="field"><label for="note">Catatan (opsional)</label><input class="input" id="note" name="note" maxlength="500" autocomplete="off"></div>
        <div class="field"><label for="disc-code">Kode diskon (opsional)</label>
          <div class="discount-row"><input class="input mono" id="disc-code" name="discount_code" placeholder="AYAKA-XXXXXXXX" maxlength="40" autocomplete="off" spellcheck="false" value="${esc(discCode)}">
            <button type="button" class="btn" data-disc-apply>${discInfo ? "Hapus" : "Pakai"}</button></div>
          <div class="field-error"></div><div id="disc-box" aria-live="polite"></div>
          <a class="hint voucher-link" href="redeem.html">${icon("gift")} Lihat voucher saya</a></div>
        ${qtyField && pk.pricing_mode !== "PER_1000" ? "" : `<div class="total-row"><span class="muted">Total</span><span class="amount" id="total">—</span></div>`}
        <button class="btn btn-primary btn-lg btn-block" type="submit" ${product.track_stock && pk.stock <= 0 ? "disabled" : ""}>${icon("cart")} ${s ? "Beli Sekarang" : "Login untuk membeli"}</button>
        <p class="hint">Bayar dengan QRIS. QR bernominal otomatis muncul setelah menekan Beli Sekarang. Akun dikirim setelah pembayaran diverifikasi admin.</p>
      </form>`;
    const form = $("#order-form");
    const calc = () => {
      const p = pkgs.find((x) => x.id === selected); const q = Number($("#qty", form)?.value || 1);
      const t = p.pricing_mode === "PER_1000" ? Math.ceil((p.price * q) / 1000) : p.price * q;
      // Harga utama langsung menampilkan harga setelah diskon (tanpa baris harga baru terpisah)
      const fin = discInfo && discInfo.subtotal === t ? discInfo.total : t;
      const txt = Number.isFinite(fin) ? rupiah(fin) : "—";
      const tot = $("#total"); if (tot) tot.textContent = txt;
      // Tanpa baris Total: harga di kartu paket terpilih langsung mengikuti jumlah
      else { const pr = $(`input[name="package"][value="${CSS.escape(p.id)}"]`, form)?.closest(".pkg")?.querySelector(".pkg-price"); if (pr) pr.textContent = txt; }
      renderDisc(t);
      return { p, q, t };
    };
    const renderDisc = (t) => {
      const box = $("#disc-box", form); if (!box) return;
      if (!discInfo) { box.innerHTML = ""; return; }
      if (discInfo.subtotal !== t && pvFor !== t && Number.isFinite(t)) { pvFor = t; box.innerHTML = `<div class="hint" style="margin-top:.4rem">Menghitung ulang diskon…</div>`; schedulePreview(); return; }
      box.innerHTML = `<div class="discount-applied" style="margin-top:.5rem"><span>${icon("check")} <span class="mono">${esc(discInfo.code)}</span><span class="hint" style="flex-basis:100%">${esc(discInfo.label)}</span></span><b>−${rupiah(discInfo.discount)}</b></div>`;
    };
    let pvTimer = 0, pvFor = null;
    const schedulePreview = () => { clearTimeout(pvTimer); pvTimer = setTimeout(() => applyDisc(true), 350); };
    const applyDisc = async (silent = false) => {
      const inp = $("#disc-code", form); if (!inp) return;
      const code = inp.value.replace(/\s+/g, "").toUpperCase(); inp.value = code;
      const fe = inp.closest(".field").querySelector(".field-error"); fe.textContent = ""; inp.classList.remove("invalid");
      if (!code) { discInfo = null; discCode = ""; calc(); return; }
      if (!currentSession()) { fe.textContent = "Login dulu untuk memakai kode diskon"; return; }
      const p = pkgs.find((x) => x.id === selected); const q = Number($("#qty", form)?.value || 1);
      const my = ++discSeq; const btn = form.querySelector("[data-disc-apply]");
      if (!silent) setLoading(btn, true, "…");
      try {
        const { data } = await post("/api/discounts/preview", { code, package_id: p.id, quantity: q });
        if (my !== discSeq) return;
        discInfo = data; discCode = data.code; sessionStorage.setItem("ayaka_voucher", data.code); armDiscExpiry(data);
        if (!silent) toast("Kode diskon dipakai", `Hemat ${rupiah(data.discount)}`, "success");
      } catch (err) {
        if (my !== discSeq) return;
        discInfo = null; clearDiscExpiry(); fe.textContent = err.message; inp.classList.add("invalid");
      } finally { if (!silent) setLoading(btn, false); if (my === discSeq && btn) btn.textContent = discInfo ? "Hapus" : "Pakai"; calc(); }
    };
    form.querySelector("[data-disc-apply]").addEventListener("click", () => {
      if (discInfo) { discInfo = null; discCode = ""; clearDiscExpiry(); sessionStorage.removeItem("ayaka_voucher"); $("#disc-code", form).value = ""; form.querySelector("[data-disc-apply]").textContent = "Pakai"; calc(); return; }
      applyDisc();
    });
    $("#disc-code", form).addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); applyDisc(); } });
    $("#disc-code", form).addEventListener("input", () => { if (discInfo) { discInfo = null; clearDiscExpiry(); form.querySelector("[data-disc-apply]").textContent = "Pakai"; calc(); } });
    onDiscExpire = () => {
      const inp = $("#disc-code", form); if (!inp) return;
      inp.value = ""; inp.classList.remove("invalid");
      const fe = inp.closest(".field").querySelector(".field-error"); if (fe) fe.textContent = "Kode diskon sudah kedaluwarsa";
      const b = form.querySelector("[data-disc-apply]"); if (b) b.textContent = "Pakai";
      calc();
    };
    calc();
    if (discCode && !discInfo && currentSession()) applyDisc(true);
    form.addEventListener("change", (e) => { if (e.target.name === "package") { selected = e.target.value; renderPanel(); } });
    const qtyEl = $("#qty", form);
    const syncStepper = () => {
      if (!qtyEl || !form.querySelector("[data-qty-step]")) return;
      const min = Number(qtyEl.min) || 1, max = Number(qtyEl.max) || min;
      const v = Math.min(max, Math.max(min, Math.round(Number(qtyEl.value) || min)));
      if (String(v) !== qtyEl.value) qtyEl.value = v;
      form.querySelector('[data-qty-step="-1"]').disabled = v <= min;
      form.querySelector('[data-qty-step="1"]').disabled = v >= max;
      form.querySelectorAll("[data-qty-n]").forEach((n) => (n.textContent = v));
      calc();
    };
    form.querySelectorAll("[data-qty-step]").forEach((b) => b.addEventListener("click", () => {
      qtyEl.value = (Number(qtyEl.value) || 0) + Number(b.dataset.qtyStep); syncStepper();
    }));
    qtyEl?.addEventListener("input", calc);
    qtyEl?.addEventListener("change", syncStepper);
    syncStepper();
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!currentSession()) { location.href = "login.html?next=" + encodeURIComponent("product.html?slug=" + slug); return; }
      const { p, q } = calc();
      if (!form.reportValidity()) return;
      if (q < p.min_qty || q > p.max_qty) { toast("Jumlah tidak valid", `Masukkan ${p.min_qty}–${p.max_qty}`, "error"); return; }
      const target = {}; $$("[data-target]", form).forEach((i) => (target[i.name] = i.value.trim()));
      const btn = form.querySelector('button[type="submit"]');
      setLoading(btn, true, "Membuat QR…");
      try {
        const idem = "web-" + (crypto.randomUUID?.() || Date.now());
        const dcode = ($("#disc-code", form)?.value || "").replace(/\s+/g, "").toUpperCase() || null;
        const { data: order } = await post("/api/me/orders", { package_id: p.id, quantity: q, target, note: $("#note", form).value || null, idempotency_key: idem, discount_code: dcode });
        if (dcode) { discInfo = null; discCode = ""; clearDiscExpiry(); sessionStorage.removeItem("ayaka_voucher"); }
        if (order.qris) {
          qrisPaymentModal(order, order.qris);
        } else {
          const done = modal({ title: order.delivery_note ? "Pembelian berhasil" : "Pesanan dibuat", body: `<div class="stack"><div class="row">${badge(order.status)}<span class="mono">${esc(order.order_number)}</span></div>
            ${order.delivery_note ? `<p class="muted">Akun premium Anda sudah dikirim. Simpan detail di bawah ini (juga tersimpan di Riwayat Transaksi).</p>
            <div class="secret-box" style="white-space:pre-wrap;word-break:break-word">${linkify(order.delivery_note)}</div><button class="btn btn-sm" data-copy-delivery style="justify-self:start">${icon("copy")} Salin detail akun</button>`
            : `<p class="muted">Pesanan Anda tercatat dengan status <strong>${esc(order.status)}</strong>. Pantau perubahan status di Riwayat Transaksi.</p>`}
            <dl class="kv">${order.discount_amount ? `<dt>Harga</dt><dd>${rupiah(order.subtotal)}</dd><dt>Diskon</dt><dd>−${rupiah(order.discount_amount)}</dd>` : ""}<dt>Total</dt><dd>${rupiah(order.total_amount)}</dd><dt>Waktu</dt><dd>${dt(order.created_at)}</dd></dl></div>`,
            foot: `<button class="btn" data-close>Tutup</button><a class="btn btn-primary" href="transactions.html?order=${esc(order.id)}">Lihat status</a>` });
          done.root.querySelector("[data-copy-delivery]")?.addEventListener("click", () => copyText(order.delivery_note));
        }
        product = await fetchProduct(); renderPanel(); loadHistory();
      } catch (err) { setLoading(btn, false); showFieldErrors(form, err); toastError(err); if (String(err.code || "").startsWith("DISCOUNT_") && discInfo) { clearDiscExpiry(); discInfo = null; discCode = ""; sessionStorage.removeItem("ayaka_voucher"); const b = form.querySelector("[data-disc-apply]"); if (b) b.textContent = "Pakai"; calc(); } if (err.code === "OUT_OF_STOCK") { product = await fetchProduct(); renderPanel(); } }
    });
  };

  const loadHistory = async () => {
    const box = $("#history-body");
    if (!currentSession()) { box.innerHTML = `<p class="muted">Login untuk melihat riwayat pembelian produk ini.</p>`; return; }
    try {
      const { data } = await get(`/api/me/orders?product=${encodeURIComponent(slug)}&per_page=5`);
      box.innerHTML = data.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>No. Pesanan</th><th>Paket</th><th>Status</th><th class="num">Total</th></tr></thead><tbody>${data.map((o) => `<tr><td><a class="mono" href="transactions.html?order=${esc(o.id)}">${esc(o.order_number)}</a></td><td>${esc(o.items[0]?.package_name || "")}</td><td>${badge(o.status)}</td><td class="num">${rupiah(o.total_amount)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">Belum ada pembelian untuk produk ini.</p>`;
    } catch { box.innerHTML = `<p class="muted">Riwayat tidak dapat dimuat.</p>`; }
  };
  renderPanel(); loadHistory(); observeReveal();

  // Polling status & stok real-time (tanpa menghapus isian form pengguna)
  setInterval(async () => {
    if (document.hidden) return;
    try {
      const fresh = await fetchProduct();
      const sig = (x) => JSON.stringify([x.status, x.packages.map((p) => [p.id, p.stock, p.price, p.is_active])]);
      if (sig(fresh) !== sig(product)) {
        const stockOnly = fresh.status === product.status && fresh.packages.length === product.packages.length;
        product = fresh;
        if (stockOnly && $("#order-form")) {
          const ls = $("[data-live-stock]"); if (ls) ls.textContent = `Stok total: ${fresh.stock_total ?? 0}`;
          // Batas tombol + mengikuti stok terbaru paket yang dipilih
          const sp = fresh.packages.find((p) => p.id === selected), q = $("#qty");
          if (sp && q && fresh.track_stock && $("[data-qty-step]")) {
            const mx = Math.max(sp.min_qty, Math.min(sp.max_qty, sp.stock || 0)); q.max = mx;
            const h = $("#qty-hint"); if (h) h.innerHTML = `${rupiah(sp.price)} × <span data-qty-n>${q.value}</span> · maks ${mx} (sesuai stok)`;
            q.dispatchEvent(new Event("change", { bubbles: true }));
          }
          fresh.packages.forEach((p) => { const r = $(`input[name="package"][value="${CSS.escape(p.id)}"]`); const sub = r?.closest(".pkg")?.querySelector(".pkg-sub"); if (sub && fresh.track_stock) sub.textContent = [p.duration_label, p.stock <= 0 ? "Stok habis" : `Stok ${p.stock}`].filter(Boolean).join(" · "); if (r) { r.disabled = fresh.track_stock && p.stock <= 0; r.closest(".pkg").classList.toggle("disabled", r.disabled); } });
        } else { renderPanel(); toast("Produk diperbarui", "Status atau paket berubah."); }
        $(".pd-hero .badge")?.replaceWith(document.createRange().createContextualFragment(badge(fresh.status)));
      }
    } catch { /* abaikan */ }
  }, POLL_PRODUCT_MS);
}
