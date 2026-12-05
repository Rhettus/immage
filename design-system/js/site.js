/* documentation-site behavior: table of contents highlight, copy buttons, live token values and contrast */
(function () {
  "use strict";
  var doc = document;
  function $$(s, el) { return Array.prototype.slice.call((el || doc).querySelectorAll(s)); }
  function hex(c) {
    c = (c || "").trim();
    if (c[0] === "#") { if (c.length === 4) c = "#" + c[1] + c[1] + c[2] + c[2] + c[3] + c[3]; return c.slice(0, 7).toLowerCase(); }
    var m = c.match(/rgba?\(([^)]+)\)/); if (!m) return c;
    var p = m[1].split(/[ ,/]+/).map(Number); return "#" + p.slice(0, 3).map(function (v) { return ("0" + Math.round(v).toString(16)).slice(-2); }).join("");
  }
  function lum(h) { h = hex(h).slice(1); var r = [0, 2, 4].map(function (i) { var c = parseInt(h.substr(i, 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }); return 0.2126 * r[0] + 0.7152 * r[1] + 0.0722 * r[2]; }
  function ratio(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  window.dsRatio = ratio;
  function resolve(v) { // resolve a var() or literal to a hex using a probe element
    var p = doc.getElementById("ds-probe"); p.style.color = v; return hex(getComputedStyle(p).color);
  }
  function refreshTokens() {
    $$("[data-token]").forEach(function (el) {
      var v = resolve("var(--" + el.dataset.token + ")"); var s = el.querySelector("span"); if (s) s.textContent = v;
    });
    $$("tr[data-contrast]").forEach(function (tr) {
      var parts = tr.dataset.contrast.split("|"), fg = resolve(parts[0]), bg = resolve(parts[1]), need = +parts[2], r = ratio(fg, bg);
      var cell = tr.querySelector(".ratio"), res = tr.querySelector(".res"), sw = tr.querySelector(".sample");
      cell.textContent = r.toFixed(2) + ":1"; res.textContent = r >= need ? "Pass" : "Fail"; res.className = "res " + (r >= need ? "pass" : "fail");
      if (sw) { sw.style.color = parts[0]; sw.style.background = parts[1]; }
    });
  }
  doc.addEventListener("ds:theme", function () { requestAnimationFrame(refreshTokens); });

  function initToc() {
    var links = $$(".ds-side a[href^='#']"), map = {};
    links.forEach(function (a) { map[a.getAttribute("href").slice(1)] = a; });
    var targets = Object.keys(map).map(function (id) { return doc.getElementById(id); }).filter(Boolean);
    if (!("IntersectionObserver" in window)) return;
    var io = new IntersectionObserver(function (ents) {
      ents.forEach(function (e) { if (e.isIntersecting) { links.forEach(function (a) { a.removeAttribute("aria-current"); }); var a = map[e.target.id]; if (a) { a.setAttribute("aria-current", "true"); } } });
    }, { rootMargin: "-60px 0px -70% 0px" });
    targets.forEach(function (t) { io.observe(t); });
  }
  doc.addEventListener("click", function (e) {
    var b = e.target.closest(".copy[data-copy]"); if (!b) return;
    var pre = doc.getElementById(b.dataset.copy), txt = pre ? pre.textContent : "";
    var done = function () { var o = b.textContent; b.textContent = "Copied"; setTimeout(function () { b.textContent = o; }, 1200); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(txt).then(done, function () { fallback(); });
    else fallback();
    function fallback() { var t = doc.createElement("textarea"); t.value = txt; doc.body.appendChild(t); t.select(); try { doc.execCommand("copy"); done(); } catch (x) {} t.remove(); }
  });
  doc.addEventListener("click", function (e) {
    var b = e.target.closest("[data-motion]"); if (!b) return;
    var tr = doc.getElementById(b.dataset.motion); tr.classList.toggle("go");
  });
  doc.addEventListener("DOMContentLoaded", function () { initToc(); refreshTokens(); });
})();
