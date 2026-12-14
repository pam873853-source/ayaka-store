// Halaman Rating: ulasan dari pembeli asli (pesanan SUCCESS), diperbarui real-time lewat polling feed `since`.
import { del, get, post } from "./api.js";
import { currentSession, isAdmin } from "./auth.js";
import { $, ago, avatar, confirmDialog, dt, emptyState, esc, icon, modal, setLoading, showFieldErrors, toast, toastError, updateRatingBadge } from "./app.js";

const LIVE_MS = 5000;
const LABEL = { 1: "Buruk", 2: "Kurang", 3: "Cukup", 4: "Bagus", 5: "Sangat bagus" };
const stars = (n, cls = "") => `<span class="stars ${cls}" role="img" aria-label="${n} dari 5 bintang">${[1, 2, 3, 4, 5].map((i) => `<span class="${i <= Math.round(n) ? "on" : ""}">★</span>`).join("")}</span>`;

export async function initRating() {
  const s = currentSession();
  $("#main").innerHTML = `<div id="rt-page" style="display:contents"><div class="page-head reveal"><div><h2>Rating</h2><p>Ulasan asli dari pembeli AYAKA STORE — setiap rating terikat ke pesanan yang sudah sukses.</p></div>
      <div class="row wrap"><span class="live-pill" data-live><span class="dot"></span>Live</span></div></div>
    <section class="card rating-summary reveal" id="rt-summary"><div class="skeleton" style="height:120px;border-radius:12px"></div></section>
    <section class="card stack reveal" id="rt-mine">${s ? `<div class="skeleton" style="height:64px;border-radius:12px"></div>`
      : `<div class="row-between wrap"><div><h3 class="h3" style="margin:0">Sudah belanja di sini?</h3><p class="hint" style="margin:.2rem 0 0">Login untuk memberi rating pesanan Anda.</p></div><a class="btn btn-primary" href="login.html?next=rating.html">${icon("user")} Login</a></div>`}</section>
    <section class="card stack reveal"><div class="row-between"><h3 class="h3">Ulasan terbaru</h3><span class="hint" data-rt-updated></span></div>
      <div id="rt-list" class="rt-list"></div><div class="row" style="justify-content:center"><button class="btn" data-more style="display:none">Muat lebih banyak</button></div></section></div>`;

  const byId = new Map();          // id -> item (semua yang sudah dimuat)
  let cursor = null, oldest = null, hasMore = false, eligible = [];

  const renderSummary = (sm) => {
    updateRatingBadge(sm);
    const max = Math.max(1, ...Object.values(sm.distribution));
    $("#rt-summary").innerHTML = `<div class="rs-score"><div class="rs-avg">${sm.count ? sm.average.toFixed(1).replace(".", ",") : "–"}</div>${stars(sm.average, "lg")}
        <div class="hint">${sm.count.toLocaleString("id-ID")} rating dari pembeli terverifikasi</div></div>
      <div class="rs-bars">${[5, 4, 3, 2, 1].map((k) => { const n = sm.distribution[k] || 0; return `<div class="rs-bar"><span>${k}★</span><span class="bar"><span style="width:${(n / max) * 100}%"></span></span><span class="mono">${n.toLocaleString("id-ID")}</span></div>`; }).join("")}</div>`;
  };
  const card = (r) => `<article class="rt-item ${r._new ? "is-new" : ""}" data-id="${esc(r.id)}">
      <div class="rt-head">${avatar(r.user, "sm")}<div class="rt-who"><strong>${esc(r.user.full_name || r.user.username)}</strong>
        <span class="rt-sub"><span class="hint">@${esc(r.user.username)}</span><span class="rt-verified">${icon("check")} Pembeli terverifikasi</span></span></div>
        <span class="hint rt-time" title="${esc(dt(r.created_at))}" data-ago="${esc(r.created_at)}">${ago(r.created_at)}</span></div>
      <div class="row" style="gap:.5rem;align-items:center">${stars(r.stars)}${r.product ? `<span class="badge plain">${esc(r.product.name)}</span>` : ""}${r.edited ? `<span class="hint">(diubah)</span>` : ""}</div>
      ${r.comment ? `<p class="rt-comment">${esc(r.comment)}</p>` : ""}
      ${r.mine || isAdmin() ? `<div class="row" style="gap:.4rem"><button class="btn btn-ghost btn-sm" data-del="${esc(r.id)}">${icon("trash")} Hapus</button></div>` : ""}
    </article>`;
  const renderList = () => {
    const items = [...byId.values()].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    $("#rt-list").innerHTML = items.length ? items.map(card).join("") : emptyState("Belum ada rating", "Jadilah pembeli pertama yang memberi rating.", "star");
    $("[data-more]").style.display = hasMore ? "" : "none";
    items.forEach((r) => delete r._new);
  };
  const stamp = () => { const el = $("[data-rt-updated]"); if (el) el.textContent = "Diperbarui " + new Date().toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" }); };

  const renderMine = () => {
    const box = $("#rt-mine"); if (!s || !box) return;
    if (!eligible.length) { box.innerHTML = `<div><h3 class="h3" style="margin:0">Beri rating</h3><p class="hint" style="margin:.2rem 0 0">Rating hanya bisa diberikan setelah Anda punya pesanan yang sukses. Ini memastikan semua ulasan berasal dari pembeli asli.</p></div><a class="btn" href="products.html" style="justify-self:start">${icon("cart")} Belanja sekarang</a>`; return; }
    const todo = eligible.filter((e) => !e.rating);
    box.innerHTML = `<div class="row-between wrap"><div><h3 class="h3" style="margin:0">Pesanan Anda</h3><p class="hint" style="margin:.2rem 0 0">${todo.length ? `${todo.length} pesanan menunggu rating Anda.` : "Semua pesanan sudah Anda rating. Terima kasih."}</p></div></div>
      <div class="rt-orders">${eligible.slice(0, 8).map((e) => `<div class="rt-order"><div><strong>${esc(e.product_name)}</strong><div class="hint mono">${esc(e.order_number)} · ${esc(dt(e.completed_at, false))}</div></div>
        ${e.rating ? `<div class="row" style="gap:.5rem;align-items:center">${stars(e.rating.stars)}<button class="btn btn-sm" data-rate="${esc(e.order_id)}">Ubah</button></div>` : `<button class="btn btn-primary btn-sm" data-rate="${esc(e.order_id)}">${icon("star")} Beri rating</button>`}</div>`).join("")}</div>`;
  };
  const loadEligible = async () => { if (!s) return; try { eligible = (await get("/api/ratings/eligible")).data; } catch { eligible = []; } renderMine(); };

  const openForm = (orderId) => {
    const e = eligible.find((x) => x.order_id === orderId); if (!e) return;
    let val = e.rating?.stars || 0;
    const m = modal({ title: e.rating ? "Ubah rating" : "Beri rating", body: `<form id="rt-form" class="stack" novalidate>
        <p class="hint" style="margin:0">${esc(e.product_name)} · <span class="mono">${esc(e.order_number)}</span></p>
        <div class="field"><span class="label">Bintang</span><div class="star-input" role="radiogroup" aria-label="Pilih bintang">${[1, 2, 3, 4, 5].map((i) => `<button type="button" role="radio" aria-checked="${i === val}" aria-label="${i} bintang" data-star="${i}">★</button>`).join("")}<span class="hint" data-star-lbl>${val ? LABEL[val] : "Pilih 1–5"}</span></div><input type="hidden" name="stars"><div class="field-error"></div></div>
        <div class="field"><label for="rt-comment">Ulasan (opsional)</label><textarea class="input" id="rt-comment" name="comment" rows="4" maxlength="500" placeholder="Ceritakan pengalaman Anda…">${esc(e.rating?.comment || "")}</textarea><div class="hint"><span data-count>0</span>/500</div><div class="field-error"></div></div>
      </form>`, foot: `<button class="btn" data-close>Batal</button><button class="btn btn-primary" data-submit>${icon("check")} Kirim rating</button>` });
    const f = m.root.querySelector("#rt-form"), ta = f.querySelector("textarea"), cnt = f.querySelector("[data-count]");
    const paint = () => { f.querySelectorAll("[data-star]").forEach((b) => { const on = Number(b.dataset.star) <= val; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(Number(b.dataset.star) === val)); }); f.querySelector("[data-star-lbl]").textContent = val ? LABEL[val] : "Pilih 1–5"; };
    f.querySelectorAll("[data-star]").forEach((b) => b.addEventListener("click", () => { val = Number(b.dataset.star); paint(); }));
    ta.addEventListener("input", () => (cnt.textContent = ta.value.length)); cnt.textContent = ta.value.length; paint();
    const submit = async () => {
      const fe = f.querySelector(".star-input").closest(".field").querySelector(".field-error");
      if (!val) { fe.textContent = "Pilih jumlah bintang"; return; } fe.textContent = "";
      const btn = m.root.querySelector("[data-submit]"); setLoading(btn, true, "Mengirim…");
      try {
        const { data } = await post("/api/ratings", { order_id: orderId, stars: val, comment: ta.value.trim() || null });
        data._new = true; byId.set(data.id, data); renderList();
        e.rating = { id: data.id, stars: data.stars, comment: data.comment }; renderMine();
        m.close();
        toast("Terima kasih", "Rating Anda sudah tampil untuk semua pengunjung.", "success");
        poll();
      } catch (err) { setLoading(btn, false); showFieldErrors(f, err); toastError(err); }
    };
    m.root.querySelector("[data-submit]").addEventListener("click", submit);
    f.addEventListener("submit", (ev) => { ev.preventDefault(); submit(); });
  };

  $("#rt-page").addEventListener("click", async (ev) => {
    const r = ev.target.closest("[data-rate]"); if (r) { openForm(r.dataset.rate); return; }
    const d = ev.target.closest("[data-del]");
    if (d) {
      if (!(await confirmDialog("Hapus rating?", "Rating ini akan dihapus dari daftar untuk semua pengunjung.", "Hapus", true))) return;
      try { await del(`/api/ratings/${encodeURIComponent(d.dataset.del)}`); byId.delete(d.dataset.del); renderList(); loadEligible(); poll(); toast("Rating dihapus", "", "success"); } catch (err) { toastError(err); }
      return;
    }
    const more = ev.target.closest("[data-more]");
    if (more) {
      setLoading(more, true, "Memuat…");
      try { const { data } = await get(`/api/ratings?before=${encodeURIComponent(oldest)}`); data.items.forEach((x) => byId.set(x.id, x)); hasMore = data.has_more; if (data.items.length) oldest = data.items.at(-1).created_at; renderList(); }
      catch (err) { toastError(err); } finally { setLoading(more, false); }
    }
  });

  // Muat awal
  try {
    const { data } = await get("/api/ratings");
    cursor = data.cursor; hasMore = data.has_more; oldest = data.items.at(-1)?.created_at || null;
    data.items.forEach((x) => byId.set(x.id, x)); renderSummary(data.summary); renderList(); stamp();
  } catch (e) { $("#rt-summary").innerHTML = emptyState("Gagal memuat rating", e.message, "alert"); }
  loadEligible();

  // Real-time: ambil hanya perubahan sejak cursor terakhir
  let busy = false;
  async function poll() {
    if (busy || !cursor || !$("#rt-list")) return; busy = true;
    try {
      const { data } = await get(`/api/ratings?since=${encodeURIComponent(cursor)}`);
      cursor = data.cursor;
      let changed = false;
      data.items.forEach((x) => { const prev = byId.get(x.id); if (!prev || prev.updated_at !== x.updated_at) { if (!prev) x._new = true; byId.set(x.id, x); changed = true; } });
      data.removed.forEach((id) => { if (byId.delete(id)) changed = true; });
      renderSummary(data.summary); if (changed) renderList(); stamp();
      $("[data-live]")?.classList.remove("off");
    } catch { $("[data-live]")?.classList.add("off"); }
    finally { busy = false; }
  }
  setInterval(() => { if (!document.hidden) poll(); }, LIVE_MS);
  setInterval(() => { document.querySelectorAll("[data-ago]").forEach((el) => (el.textContent = ago(el.dataset.ago))); }, 30000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
}
