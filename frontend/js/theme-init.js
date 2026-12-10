// Dimuat sinkron di <head> untuk mencegah kedipan tema.
(function () {
  try {
    var pref = localStorage.getItem("ayaka_theme") || "system";
    var dark = pref === "dark" || (pref === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.documentElement.dataset.themePref = pref;
  } catch (e) { document.documentElement.dataset.theme = "dark"; }
})();
