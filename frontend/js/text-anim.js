// Animasi teks AYAKA STORE (GSAP + SplitText, dimuat lokal dari js/vendor agar lolos CSP 'self').
//  • Text Mask Reveal — teks naik dari balik "mask" (per baris untuk judul).
//  • Block Reveal — blok warna menyapu dari kiri, teks muncul di belakangnya, lalu blok keluar ke kanan.
// PERMANEN: animasi diputar ulang SETIAP kali elemen masuk layar saat scroll (naik maupun turun),
// dan direset saat keluar layar. Menu navigasi (navbar, menu mobile, sidebar, bottom nav):
// mask reveal tiap kali menu tampil + block reveal tiap kali di-hover / disentuh / difokus.
// Render ulang karena polling tidak memutar ulang judul yang sedang terlihat.
// Dimatikan untuk prefers-reduced-motion; teks tetap tampil bila GSAP gagal dimuat.

const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const MASK_SEL = '.display, .hero .lead, [data-tx="mask"]';
const BLOCK_SEL = '.section-head .h2, .section-head .eyebrow, .page-head h2, .auth-card .h2, [data-tx="block"]';
const NAV_SEL = ".nav-links a, .mobile-menu a, .sb-link .sb-label, .bn-item > span:not([class])";
const SKIP_SEL = ".admin-shell, .modal, .modal-backdrop, .chat, [data-tx-off]"; // khusus judul
const played = new Set(); // halaman + teks yang sudah pernah diputar (untuk render ulang)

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
const show = (el) => { el.classList.remove("tx-pending"); };

/* ---------------- struktur DOM */
function buildBlock(el, withMask) {
  // el > span.tx-bw > [span.tx-mk > span.tx-in(teks)] + span.tx-block
  const wrap = document.createElement("span"); wrap.className = "tx-bw";
  const inner = document.createElement("span"); inner.className = "tx-in";
  while (el.firstChild) inner.appendChild(el.firstChild);
  const block = document.createElement("span"); block.className = "tx-block"; block.setAttribute("aria-hidden", "true");
  if (withMask) { const mk = document.createElement("span"); mk.className = "tx-mk"; mk.appendChild(inner); wrap.append(mk, block); }
  else wrap.append(inner, block);
  el.appendChild(wrap);
  return { inner, block };
}

function setup(gsap, el) {
  const st = el._tx;
  if (st.ready) return;
  st.ready = true;
  if (st.kind === "mask") {
    window.SplitText.create(el, {
      type: "lines", mask: "lines", linesClass: "tx-line", autoSplit: true,
      onSplit(self) { st.lines = self.lines; gsap.set(self.lines, { yPercent: st.visible ? 0 : 115 }); },
    });
  } else {
    Object.assign(st, buildBlock(el, st.kind === "nav"));
    if (st.kind === "nav") gsap.set(st.inner, { yPercent: 110 });
    else gsap.set(st.inner, { opacity: 0 });
  }
}

/* ---------------- animasi */
function enter(gsap, el, instant) {
  const st = el._tx; st.visible = true;
  st.tl?.kill();
  if (st.kind === "mask") {
    if (!st.lines) return;
    st.tl = instant ? gsap.set(st.lines, { yPercent: 0 })
      : gsap.fromTo(st.lines, { yPercent: 115 }, { yPercent: 0, duration: el.classList.contains("display") ? 1.05 : 0.85, ease: "expo.out", stagger: 0.1 });
  } else if (st.kind === "nav") {
    st.tl = instant ? gsap.set(st.inner, { yPercent: 0 })
      : gsap.fromTo(st.inner, { yPercent: 110 }, { yPercent: 0, duration: 0.7, ease: "expo.out", delay: (st.idx % 10) * 0.05 });
  } else {
    gsap.set(st.block, { scaleX: 0 });
    st.tl = instant ? gsap.set(st.inner, { opacity: 1 }) : blockSweep(gsap, st, el.classList.contains("eyebrow") ? 0.45 : 0.6);
  }
}

function leave(gsap, el) {
  const st = el._tx; st.visible = false;
  st.tl?.kill(); st.tl = null;
  if (st.kind === "mask") { if (st.lines) gsap.set(st.lines, { yPercent: 115 }); }
  else if (st.kind === "nav") gsap.set(st.inner, { yPercent: 110 });
  else { gsap.set(st.inner, { opacity: 0 }); gsap.set(st.block, { scaleX: 0 }); }
}

function blockSweep(gsap, st, d) {
  return gsap.timeline({ defaults: { ease: "expo.inOut" } })
    .set(st.inner, { opacity: 0 })
    .fromTo(st.block, { scaleX: 0, transformOrigin: "0% 50%" }, { scaleX: 1, duration: d })
    .set(st.inner, { opacity: 1 })
    .set(st.block, { transformOrigin: "100% 50%" })
    .to(st.block, { scaleX: 0, duration: d });
}

/** Block reveal saat menu navigasi di-hover / disentuh / difokus (selalu bisa diputar ulang). */
function hoverNav(gsap, el) {
  const st = el._tx;
  if (!st?.ready || !st.visible || st.hover?.isActive()) return;
  st.tl?.progress(1);
  gsap.set(st.inner, { yPercent: 0 });
  st.hover = blockSweep(gsap, st, 0.32);
}

const io = "IntersectionObserver" in window && !reduce ? new IntersectionObserver((entries) => {
  for (const en of entries) {
    const el = en.target;
    lib().then((gsap) => {
      if (!el.isConnected) return;
      try {
        const st = el._tx;
        if (en.isIntersecting) {
          setup(gsap, el); show(el);
          const instant = st.skipFirst; st.skipFirst = false;
          enter(gsap, el, instant);
        } else if (st.ready) leave(gsap, el);
      } catch { show(el); }
    }).catch(() => show(el)); // GSAP gagal dimuat → teks tetap tampil
  }
}, { threshold: 0.1, rootMargin: "0px 0px -4% 0px" }) : null;

/** Siapkan animasi teks di dalam root (dipanggil saat halaman dirender / berpindah halaman SPA). */
export function initTextAnim(root = document) {
  if (!io) return;
  const mark = (el, kind, idx = 0) => {
    if (el._tx || !el.textContent.trim()) return;
    if (kind !== "nav" && el.closest(SKIP_SEL)) return;
    const k = keyOf(el, kind);
    el._tx = { kind, idx, skipFirst: kind !== "nav" && played.has(k) && el.getBoundingClientRect().top < innerHeight };
    el.dataset.txKind = kind;
    played.add(k);
    if (!el._tx.skipFirst) el.classList.add("tx-pending");
    io.observe(el);
    // Sidebar: tanpa block reveal (sapuan blok) saat menu disentuh/di-hover.
    if (kind === "nav" && !el.closest(".sidebar")) {
      const host = el.closest("a, button") || el;
      const go = () => lib().then((g) => hoverNav(g, el)).catch(() => {});
      host.addEventListener("pointerenter", go);
      host.addEventListener("focus", go);
    }
  };
  root.querySelectorAll(MASK_SEL).forEach((el) => mark(el, "mask"));
  root.querySelectorAll(BLOCK_SEL).forEach((el) => mark(el, "block"));
  const navs = new Map();
  root.querySelectorAll(NAV_SEL).forEach((el) => {
    const grp = el.closest("nav, .mobile-menu, .bottom-nav") || document.body;
    const i = navs.get(grp) || 0; navs.set(grp, i + 1);
    mark(el, "nav", i);
  });
}

/* =====================================================================================
   Block Reveal ringan untuk daftar produk (App Premium, Top Up Game, SMM Panel, Nokos).
   Murni CSS (hanya transform pada ::after → dikerjakan GPU, tanpa patah-patah) dan satu
   IntersectionObserver bersama, sehingga tetap mulus walau ada ratusan layanan.
   Permanen: diputar ulang setiap kali item masuk layar; daftar yang dirender ulang
   (filter/polling) tidak membuat item yang sedang terlihat berkedip. */
const BX_SEL = [
  ".p-tile > h3",              // kartu produk App Premium / Top Up Game / SMM / Nokos, platform SMM, layanan Nokos
  ".grid-tiles > .tiles-head > span:first-child",
  ".smm-row .smm-main h4",     // daftar layanan SMM & produk Nokos
  ".nk-item > span:not(.badge)", // daftar negara Nokos
  ".nk-svc-head strong",
].map((s) => `${s}:not(.bx)`).join(",");
const bxPlayed = new Set();
const bxKey = (el) => `${location.pathname}|${el.textContent.trim().slice(0, 80)}`;
let bxBatch = 0, bxBatchReset = 0;
const bxIo = "IntersectionObserver" in window && !reduce ? new IntersectionObserver((entries) => {
  for (const en of entries) {
    const el = en.target;
    if (en.isIntersecting) {
      if (el.classList.contains("bx-in")) continue;
      if (el._bxSkip) { el._bxSkip = false; el.classList.add("bx-in", "bx-skip"); continue; }
      // jeda bertahap untuk item yang masuk layar bersamaan (maks. 8 tingkat agar tidak lama)
      el.style.setProperty("--bxd", `${Math.min(bxBatch++, 8) * 45}ms`);
      el.classList.remove("bx-skip"); el.classList.add("bx-in");
    } else if (el.classList.contains("bx-in")) {
      el.classList.remove("bx-in", "bx-skip");
    }
  }
  cancelAnimationFrame(bxBatchReset); bxBatchReset = requestAnimationFrame(() => (bxBatch = 0));
}, { threshold: 0.05, rootMargin: "0px 0px -3% 0px" }) : null;

function bxScan(root = document) {
  if (!bxIo) return;
  root.querySelectorAll(BX_SEL).forEach((el) => {
    if (el.closest(".admin-shell, .modal") || !el.textContent.trim()) { el.classList.add("bx", "bx-off"); return; }
    const k = bxKey(el);
    el._bxSkip = bxPlayed.has(k) && el.getBoundingClientRect().top < innerHeight; // render ulang saat terlihat
    bxPlayed.add(k);
    el.classList.add("bx");
    bxIo.observe(el);
  });
}
// Daftar produk dirender dinamis (API) → pantau perubahan DOM, dipindai sekali per frame.
if (bxIo) {
  let queued = false;
  const run = () => { queued = false; bxScan(); };
  new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(run); } })
    .observe(document.documentElement, { childList: true, subtree: true });
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", run, { once: true }); else run();
}
