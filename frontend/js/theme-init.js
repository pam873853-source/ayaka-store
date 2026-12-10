// Dimuat sinkron di <head> untuk mencegah kedipan tema.
(function () {
  try {
    var pref = localStorage.getItem("ayaka_theme") || "system";
    var dark = pref === "dark" || (pref === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.documentElement.dataset.themePref = pref;
  } catch (e) { document.documentElement.dataset.theme = "dark"; }
})();

// Kunci zoom (pinch, double-tap, Ctrl+scroll, Ctrl +/-) dan geser horizontal.
(function () {
  var opt = { passive: false };
  function stop(e) { e.preventDefault(); }
  // Safari iOS mengabaikan user-scalable=no, jadi blok gesture secara manual.
  document.addEventListener("gesturestart", stop, opt);
  document.addEventListener("gesturechange", stop, opt);
  document.addEventListener("gestureend", stop, opt);
  document.addEventListener("touchmove", function (e) {
    if (e.touches.length > 1 || (e.scale && e.scale !== 1)) e.preventDefault();
  }, opt);
  var lastTouch = 0;
  document.addEventListener("touchend", function (e) {
    var now = Date.now();
    if (now - lastTouch < 300 && e.touches.length === 0) {
      var t = e.target;
      if (!(t && t.closest && t.closest("input, textarea, select, [contenteditable]"))) e.preventDefault();
    }
    lastTouch = now;
  }, opt);
  document.addEventListener("wheel", function (e) { if (e.ctrlKey) e.preventDefault(); }, opt);
  document.addEventListener("keydown", function (e) {
    if ((e.ctrlKey || e.metaKey) && ["+", "-", "=", "_", "0"].indexOf(e.key) !== -1) e.preventDefault();
  });
  // Pastikan halaman tidak pernah tergeser horizontal.
  window.addEventListener("scroll", function () {
    if (window.scrollX !== 0) window.scrollTo(0, window.scrollY);
  }, { passive: true });
})();
