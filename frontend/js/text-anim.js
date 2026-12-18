// Animasi teks AYAKA STORE (GSAP + SplitText, dimuat lokal dari js/vendor agar lolos CSP 'self'):
//  • Text Mask Reveal — teks dipecah per baris, tiap baris naik dari balik "mask" (overflow tersembunyi).
//    Dipakai untuk judul besar (.display), lead hero, dan elemen [data-tx="mask"].
//  • Block Reveal — blok warna menyapu dari kiri, teks muncul di belakangnya, lalu blok keluar ke kanan.
//    Dipakai untuk judul section (.h2), label kecil (.eyebrow), judul halaman, dan [data-tx="block"].
// Animasi hanya diputar sekali per teks per halaman (render ulang/polling tidak memutar ulang),
// dimulai saat elemen masuk layar, dan dimatikan untuk pengguna dengan prefers-reduced-motion.

const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const MASK_SEL = '.display, .hero .lead, [data-tx="mask"]';
const BLOCK_SEL = '.section-head .h2, .section-head .eyebrow, .page-head h2, .auth-card .h2, [data-tx="block"]';
const SKIP_SEL = ".admin-shell, .modal, .modal-backdrop, .chat, [data-tx-off]";
const played = new Set(); // kunci: halaman + teks → tidak diputar ulang saat render ulang

const vendor = (f) => new URL(`./vendor/${f}`, import.meta.url).href;
function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = src; s.async = true; s.onload = res; s.onerror = rej;
    document.head.appendChild(s);
  });
}
let libP = null;
function lib() {
  return (libP ||= (async () => {
    if (!window.gsap) await loadScript(vendor("gsap.min.js"));
    if (!window.SplitText) await loadScript(vendor("SplitText.min.js"));
    window.gsap.registerPlugin(window.SplitText);
    if (document.fonts?.ready) await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1200))]);
    return window.gsap;
  })());
}

const keyOf = (el, kind) => `${location.pathname}${location.hash}|${kind}|${el.textContent.trim().slice(0, 120)}`;
const show = (el) => { el.classList.remove("tx-pending"); el.style.visibility = ""; };

function playMask(gsap, el) {
  const SplitText = window.SplitText;
  SplitText.create(el, {
    type: "lines", mask: "lines", linesClass: "tx-line", autoSplit: true,
    onSplit(self) {
      show(el);
      return gsap.from(self.lines, {
        yPercent: 115, duration: el.classList.contains("display") ? 1.05 : 0.85,
        ease: "expo.out", stagger: 0.1, delay: 0.05,
      });
    },
  });
}

function playBlock(gsap, el) {
  // bungkus isi agar blok selebar teks (bukan selebar container)
  const wrap = document.createElement("span");
  wrap.className = "tx-bw";
  const inner = document.createElement("span");
  inner.className = "tx-in";
  while (el.firstChild) inner.appendChild(el.firstChild);
  const block = document.createElement("span");
  block.className = "tx-block"; block.setAttribute("aria-hidden", "true");
  wrap.append(inner, block); el.appendChild(wrap);
  show(el);
  const small = el.classList.contains("eyebrow");
  gsap.timeline({ defaults: { ease: "expo.inOut" } })
    .set(inner, { opacity: 0 })
    .fromTo(block, { scaleX: 0, transformOrigin: "0% 50%" }, { scaleX: 1, duration: small ? 0.45 : 0.6 })
    .set(inner, { opacity: 1 })
    .set(block, { transformOrigin: "100% 50%" })
    .to(block, { scaleX: 0, duration: small ? 0.45 : 0.6 })
    .add(() => block.remove());
}

const io = "IntersectionObserver" in window && !reduce ? new IntersectionObserver((entries) => {
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    const el = en.target; io.unobserve(el);
    lib().then((gsap) => {
      if (!el.isConnected) return;
      try { el.dataset.tx === "block" || el.dataset.txKind === "block" ? playBlock(gsap, el) : playMask(gsap, el); }
      catch { show(el); }
    }).catch(() => show(el)); // GSAP gagal dimuat → teks tetap tampil
  }
}, { threshold: 0.15, rootMargin: "0px 0px -6% 0px" }) : null;

/** Siapkan animasi teks di dalam root (dipanggil saat halaman dirender / berpindah halaman SPA). */
export function initTextAnim(root = document) {
  if (!io) return;
  const mark = (el, kind) => {
    if (el.dataset.txKind || el.closest(SKIP_SEL) || !el.textContent.trim()) return;
    const k = keyOf(el, kind);
    el.dataset.txKind = kind;
    if (played.has(k)) return; // sudah pernah diputar di halaman ini → tampil langsung
    played.add(k);
    el.classList.add("tx-pending");
    io.observe(el);
  };
  root.querySelectorAll(MASK_SEL).forEach((el) => mark(el, "mask"));
  root.querySelectorAll(BLOCK_SEL).forEach((el) => mark(el, "block"));
}
