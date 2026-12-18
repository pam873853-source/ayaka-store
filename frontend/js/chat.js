// Chat AI — Ayaka AI, asisten virtual AYAKA STORE. Riwayat disimpan lokal per pengguna.
import { post } from "./api.js";
import { currentSession } from "./auth.js";
import { $, ayakaAvatar, avatar, confirmDialog, esc, icon, toastError } from "./app.js";

const GREETING = `Halo! 👋 Selamat datang di AYAKA STORE 💚

Perkenalkan, saya **Ayaka AI**, asisten virtual resmi AYAKA STORE.

Ada yang bisa Ayaka bantu hari ini? 😊 Ayaka siap membantu kamu mengenai berbagai layanan dan produk kami, seperti:

- 📱 **App Premium** – Informasi dan bantuan pembelian aplikasi premium.
- 🚀 **Panel SMM** – Informasi layanan sosial media, followers, likes, views, dan lainnya.
- 🎮 **Top Up Game** – Bantuan pembelian diamond, UC, dan kebutuhan game lainnya.
- 💳 **Pembayaran & Transaksi** – Informasi pembayaran, status pesanan, dan kendala transaksi.
- 🛠️ **Bantuan Produk** – Membantu menjawab pertanyaan seputar produk AYAKA STORE.

Jika kamu mengalami kendala saat melakukan pembelian, pembayaran, atau menggunakan layanan kami, jangan khawatir! Ayaka akan berusaha membantu memberikan solusi terbaik. Jika masalah belum dapat diselesaikan, kamu bisa menghubungi admin AYAKA STORE untuk mendapatkan bantuan lebih lanjut.

✨ **AYAKA STORE – Your Digital Needs, Our Priority!**

Silakan ceritakan apa yang ingin kamu tanyakan. Ayaka siap membantu! 💚`;

const SUGGEST = ["Cara beli App Premium", "Cek status pesanan saya", "Cara top up game", "Layanan SMM apa saja?"];
const MAX_KEEP = 60;

/** Markdown ringan yang aman: escape dulu, lalu **tebal**, *miring*, `kode`, daftar, dan baris baru. */
function md(text) {
  const inline = (s) => s.replace(/&#96;([^&]+?)&#96;/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    // link WhatsApp admin jadi bisa diklik (hanya wa.me agar aman)
    .replace(/https:\/\/wa\.me\/(\d{8,15})(?:\?[^\s<)]*)?/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`)
    .replace(/(^|[^\d/])(\+62[\s-]?8\d{2}[\s-]?\d{3,4}[\s-]?\d{3,5})(?![\d])/g,
      (_, pre, n) => `${pre}<a href="https://wa.me/${n.replace(/\D/g, "")}" target="_blank" rel="noopener noreferrer">${n}</a>`);
  const lines = esc(text).split(/\r?\n/);
  let html = "", list = null;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of lines) {
    const ul = raw.match(/^\s*[-*•]\s+(.*)$/), ol = raw.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      const t = ul ? "ul" : "ol";
      if (list !== t) { close(); html += `<${t}>`; list = t; }
      html += `<li>${inline((ul || ol)[1])}</li>`;
    } else if (!raw.trim()) { close(); html += '<div class="md-gap"></div>'; }
    else { close(); const h = raw.match(/^#{1,4}\s+(.*)$/); html += h ? `<p><strong>${inline(h[1])}</strong></p>` : `<p>${inline(raw)}</p>`; }
  }
  close();
  return html;
}

export async function initChat() {
  const s = currentSession();
  const KEY = `ayaka_chat_${s.user.id}`;
  let state;
  try { state = JSON.parse(localStorage.getItem(KEY)) || null; } catch { state = null; }
  const fresh = () => ({ conv: Math.random().toString(36).slice(2, 12), messages: [] });
  if (!state || !Array.isArray(state.messages)) state = fresh();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ ...state, messages: state.messages.slice(-MAX_KEEP) })); } catch {} };
  let busy = false;

  $("#main").innerHTML = `<section class="chat card" aria-label="Chat dengan Ayaka AI">
    <header class="chat-head">
      <div class="row" style="gap:.75rem;min-width:0">${ayakaAvatar("lg")}<div style="min-width:0"><strong class="chat-name">Ayaka AI</strong><div class="chat-status"><span class="dot"></span>Asisten virtual AYAKA STORE</div></div></div>
      <button class="btn btn-ghost btn-sm" data-new-chat title="Mulai percakapan baru">${icon("refresh")}<span class="hide-xs">Percakapan baru</span></button>
    </header>
    <div class="chat-log" id="chat-log" role="log" aria-live="polite"></div>
    <div class="chat-suggest" id="chat-suggest"></div>
    <form class="chat-form" id="chat-form" autocomplete="off">
      <textarea class="chat-input" id="chat-input" name="message" rows="1" maxlength="1500" placeholder="Tulis pesan untuk Ayaka…" aria-label="Pesan"></textarea>
      <button class="btn btn-primary btn-icon chat-send" type="submit" aria-label="Kirim">${icon("arrowRight")}</button>
    </form>
  </section>`;

  const log = $("#chat-log"), form = $("#chat-form"), input = $("#chat-input"), sendBtn = form.querySelector(".chat-send");
  const bubble = (m) => m.role === "ai"
    ? `<div class="msg ai${m.error ? " err" : ""}">${ayakaAvatar()}<div class="msg-bubble md">${md(m.text)}</div></div>`
    : `<div class="msg me"><div class="msg-bubble">${esc(m.text).replace(/\n/g, "<br>")}</div>${avatar(s.user, "sm")}</div>`;
  const toBottom = () => requestAnimationFrame(() => (log.scrollTop = log.scrollHeight));
  const render = () => {
    log.innerHTML = bubble({ role: "ai", text: GREETING }) + state.messages.map(bubble).join("");
    $("#chat-suggest").innerHTML = state.messages.length ? "" : SUGGEST.map((q) => `<button type="button" class="chip" data-q="${esc(q)}">${esc(q)}</button>`).join("");
    toBottom();
  };
  const grow = () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 140) + "px"; };

  async function send(text) {
    text = text.trim();
    if (!text || busy) return;
    busy = true; sendBtn.disabled = true;
    state.messages.push({ role: "me", text }); save(); render();
    log.insertAdjacentHTML("beforeend", `<div class="msg ai" id="typing">${ayakaAvatar()}<div class="msg-bubble typing" aria-label="Ayaka sedang mengetik"><span></span><span></span><span></span></div></div>`);
    toBottom();
    try {
      const { data } = await post("/api/ai/chat", { message: text, conversation: state.conv });
      state.messages.push({ role: "ai", text: data.reply });
    } catch (e) {
      state.messages.push({ role: "ai", text: e?.message || "Maaf, Ayaka sedang tidak dapat menjawab. Coba lagi ya.", error: true });
      if (e?.status === 429) toastError(e);
    } finally {
      busy = false; sendBtn.disabled = false; save(); render(); input.focus({ preventScroll: true });
    }
  }

  form.addEventListener("submit", (e) => { e.preventDefault(); const v = input.value; input.value = ""; grow(); send(v); });
  input.addEventListener("input", grow);
  input.addEventListener("keydown", (e) => {
    // Enter = kirim (desktop); Shift+Enter = baris baru. Di layar sentuh Enter tetap baris baru.
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(hover: hover)").matches) { e.preventDefault(); form.requestSubmit(); }
  });
  $("#chat-suggest").addEventListener("click", (e) => { const b = e.target.closest("[data-q]"); if (b) send(b.dataset.q); });
  $("[data-new-chat]").addEventListener("click", async () => {
    if (state.messages.length && !(await confirmDialog("Percakapan baru", "Riwayat obrolan saat ini akan dihapus dari perangkat ini.", "Mulai baru"))) return;
    state = fresh(); save(); render();
  });
  render();
}
