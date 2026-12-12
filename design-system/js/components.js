/* Immage design system: live behavior for the component examples.
   Plain script (no modules, no fetch) so it runs from file://. Event delegation throughout,
   so any page that loads this file gets working controls by markup alone. */
(function () {
  "use strict";
  var doc = document, root = doc.documentElement;
  function $(s, el) { return (el || doc).querySelector(s); }
  function $$(s, el) { return Array.prototype.slice.call((el || doc).querySelectorAll(s)); }
  function on(type, sel, fn, opts) { doc.addEventListener(type, function (e) { var t = e.target.closest && e.target.closest(sel); if (t) fn(e, t); }, opts); }
  var store = { get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} } };

  /* ---------------- theme ---------------- */
  function applyTheme(id) {
    var list = window.IMMAGE_THEMES || [], th = list.filter(function (t) { return t.id === id; })[0] || list[0];
    if (!th) return;
    Object.keys(th.colors).forEach(function (k) { root.style.setProperty("--" + k, th.colors[k]); });
    root.style.colorScheme = th.scheme; root.dataset.theme = th.id; root.style.setProperty("color-scheme", th.scheme);
    $$("select[data-theme-select]").forEach(function (sel) { sel.value = th.id; });
    store.set("ds.theme", th.id);
    doc.dispatchEvent(new CustomEvent("ds:theme"));
  }
  window.dsApplyTheme = applyTheme;
  function initTheme() {
    $$("select[data-theme-select]").forEach(function (sel) {
      (window.IMMAGE_THEMES || []).forEach(function (t) { var o = doc.createElement("option"); o.value = t.id; o.textContent = t.name; sel.appendChild(o); });
      sel.value = store.get("ds.theme") || "dark";
      sel.addEventListener("change", function () { applyTheme(sel.value); });
    });
    applyTheme(store.get("ds.theme") || "dark");
    try { localStorage.removeItem("ds.proposed"); } catch (e) {}
  }

  /* ---------------- sliders ---------------- */
  function fmt(input) {
    var v = +input.value, f = input.dataset.format || "int";
    if (f === "ev") return (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(2);
    if (f === "signed") return (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(Math.round(v));
    if (f === "kelvin") return String(Math.round(v));
    if (f === "pct") return Math.round(v) + "%";
    return String(Math.round(v));
  }
  function syncSlider(row) {
    var input = $('input[type="range"]', row), out = $(".value", row);
    if (!input || !out) return;
    out.textContent = fmt(input);
    var neutral = input.dataset.neutral !== undefined ? +input.dataset.neutral : null;
    row.classList.toggle("at-neutral", neutral !== null && +input.value === neutral);
    input.setAttribute("aria-valuetext", out.textContent);
  }
  function resetSlider(row) {
    var input = $('input[type="range"]', row);
    if (!input || input.disabled || input.dataset.neutral === undefined) return;
    input.value = input.dataset.neutral; syncSlider(row); input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  window.dsResetSlider = resetSlider;
  on("input", '.slider input[type="range"]', function (e, el) { syncSlider(el.closest(".slider")); });
  on("dblclick", ".slider label, .slider input[type=range]", function (e, el) { resetSlider(el.closest(".slider")); });
  // the app's wheel behavior: a notch moves the slider by a step (Controls.tsx WHEEL_NOTCH)
  doc.addEventListener("wheel", function (e) {
    var input = e.target.closest && e.target.closest('.slider input[type="range"]');
    if (!input || input.disabled) return;
    e.preventDefault();
    var step = (+input.step || 1) * (e.deltaY < 0 ? 1 : -1) * (input.dataset.wheel ? +input.dataset.wheel : 1);
    input.value = Math.min(+input.max, Math.max(+input.min, +input.value + step));
    syncSlider(input.closest(".slider"));
  }, { passive: false });
  // double-click the readout to type a value: Enter commits, Escape cancels (Controls.tsx:162-181)
  function editValue(out) {
    var row = out.closest(".slider"), input = $('input[type="range"]', row);
    if (!input || input.disabled) return;
    var ed = doc.createElement("input");
    ed.className = "value-edit"; ed.value = input.value; ed.setAttribute("aria-label", (row.querySelector("label") || {}).textContent + " value");
    out.hidden = true; out.after(ed); ed.focus(); ed.select();
    var done = function (commit) {
      if (!ed.isConnected) return;
      if (commit && ed.value.trim() !== "" && !isNaN(+ed.value)) input.value = Math.min(+input.max, Math.max(+input.min, +ed.value));
      ed.remove(); out.hidden = false; syncSlider(row); out.focus();
    };
    ed.addEventListener("keydown", function (k) { if (k.key === "Enter") { k.preventDefault(); done(true); } if (k.key === "Escape") { k.preventDefault(); k.stopPropagation(); done(false); } });
    ed.addEventListener("blur", function () { done(true); });
  }
  on("dblclick", ".slider .value", function (e, el) { editValue(el); });
  // The readout supports Enter as well as double-click.
  on("keydown", ".slider .value", function (e, el) { if (e.key === "Enter") { e.preventDefault(); editValue(el); } });

  /* ---------------- single-choice groups: segmented, pills, tiles, swatch pickers ---------------- */
  on("click", "[data-single] > button, [data-single] > .tile", function (e, b) {
    if (b.disabled) return;
    var g = b.parentElement;
    $$(":scope > button, :scope > .tile", g).forEach(function (x) { var is = x === b; x.classList.toggle("active", is && g.classList.contains("segmented")); x.setAttribute(x.getAttribute("role") === "radio" ? "aria-checked" : "aria-pressed", is ? "true" : "false"); });
    g.dispatchEvent(new CustomEvent("ds:pick", { bubbles: true, detail: { value: b.dataset.value || b.textContent.trim() } }));
  });
  on("click", "[data-toggle]", function (e, b) { if (b.disabled) return; var p = b.getAttribute("aria-pressed") === "true"; b.setAttribute("aria-pressed", p ? "false" : "true"); b.classList.toggle("on", !p); });

  /* ---------------- radio groups with roving focus (fe-radios, Edit In choices) ---------------- */
  function radios(g) { return $$('[role="radio"]', g).filter(function (r) { return !r.disabled && r.getAttribute("aria-disabled") !== "true"; }); }
  function check(g, r) {
    $$('[role="radio"]', g).forEach(function (x) { var is = x === r; x.setAttribute("aria-checked", is ? "true" : "false"); x.tabIndex = is ? 0 : -1; x.classList.toggle("on", is); });
    g.dispatchEvent(new CustomEvent("ds:radio", { bubbles: true, detail: { value: r.dataset.value } }));
  }
  window.dsCheckRadio = check;
  on("click", '[role="radiogroup"]:not([data-native]) [role="radio"]', function (e, r) { if (r.disabled || r.getAttribute("aria-disabled") === "true") return; check(r.closest('[role="radiogroup"]'), r); r.focus(); });
  on("keydown", '[role="radiogroup"]:not([data-native]) [role="radio"]', function (e, r) {
    var g = r.closest('[role="radiogroup"]'), list = radios(g), i = list.indexOf(r), n = null;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") n = list[(i + 1) % list.length];
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") n = list[(i - 1 + list.length) % list.length];
    else if (e.key === " ") { e.preventDefault(); check(g, r); return; }
    if (n) { e.preventDefault(); check(g, n); n.focus(); }
  });

  /* ---------------- tabs ---------------- */
  function selectTab(t) {
    var list = t.closest('[role="tablist"]');
    $$('[role="tab"]', list).forEach(function (x) {
      var is = x === t; x.setAttribute("aria-selected", is ? "true" : "false"); x.tabIndex = is ? 0 : -1; x.classList.toggle("on", is); x.classList.toggle("active", is && list.classList.contains("segmented"));
      var p = x.getAttribute("aria-controls") && doc.getElementById(x.getAttribute("aria-controls")); if (p) p.hidden = !is;
    });
  }
  on("click", '[role="tab"]', function (e, t) { selectTab(t); });
  on("keydown", '[role="tab"]', function (e, t) {
    var list = $$('[role="tab"]', t.closest('[role="tablist"]')), i = list.indexOf(t), vert = t.closest('[aria-orientation="vertical"]'), n = null;
    if (e.key === (vert ? "ArrowDown" : "ArrowRight")) n = list[(i + 1) % list.length];
    if (e.key === (vert ? "ArrowUp" : "ArrowLeft")) n = list[(i - 1 + list.length) % list.length];
    if (e.key === "Home") n = list[0]; if (e.key === "End") n = list[list.length - 1];
    if (n) { e.preventDefault(); selectTab(n); n.focus(); }
  });

  /* ---------------- collapse (panels, folds, module cards) ---------------- */
  on("click", "[data-collapse]", function (e, b) {
    var target = doc.getElementById(b.dataset.collapse); if (!target) return;
    var open = !target.classList.contains("open");
    if (e.altKey && b.dataset.group) { // ⌥-click opens one alone (app.panels.collapseAll hint)
      $$('[data-group="' + b.dataset.group + '"]').forEach(function (o) { var t = doc.getElementById(o.dataset.collapse); if (t && o !== b) { t.classList.remove("open"); o.setAttribute("aria-expanded", "false"); var c = $(".chevron", o); if (c) c.classList.remove("open"); } });
      open = true;
    }
    target.classList.toggle("open", open); b.setAttribute("aria-expanded", open ? "true" : "false");
    var ch = $(".chevron", b) || $(".chevron", b.parentElement); if (ch) ch.classList.toggle("open", open);
  });
  on("change", ".module-card .switch", function (e, input) {
    input.closest(".module-card").classList.toggle("off", !input.checked);
  });
  on("click", "[data-reset-scope]", function (e, b) { $$(".slider", b.closest(b.dataset.resetScope)).forEach(resetSlider); });

  /* ---------------- menus: buttons that open .context-menu, plus right-click menus ---------------- */
  var openMenu = null, menuOwner = null;
  function items(m) { return $$(":scope > button:not(:disabled), :scope > .has-sub > button:not(:disabled), :scope > [role=group]:not([hidden]) > button:not(:disabled)", m); }
  function closeMenu(restore) {
    if (!openMenu) return;
    var landscape = $("[data-mask-landscape][aria-expanded=true]", openMenu);
    if (landscape) landscape.click();
    if (menuOwner) menuOwner.classList.remove("on");
    openMenu.hidden = true; $$(".has-sub.open", openMenu).forEach(function (s) { s.classList.remove("open"); });
    if (menuOwner) { menuOwner.setAttribute("aria-expanded", "false"); var caret = $(".plugin-caret", menuOwner); if (caret) caret.textContent = "▾"; if (restore) menuOwner.focus(); }
    openMenu = null; menuOwner = null;
  }
  window.dsCloseMenu = closeMenu;
  function showMenu(m, owner, x, y) {
    closeMenu(false);
    m.hidden = false; openMenu = m; menuOwner = owner;
    if (owner) { owner.setAttribute("aria-expanded", "true"); var caret = $(".plugin-caret", owner); if (caret) caret.textContent = "▴"; if (owner.matches(".create-mask")) owner.classList.add("on"); }
    if (m.matches('.module-menu[role="menu"]')) {
      var anchor = owner.getBoundingClientRect();
      m.style.left = Math.max(8, Math.min(anchor.left, innerWidth - m.offsetWidth - 8)) + "px";
      m.style.top = Math.max(8, Math.min(anchor.bottom + 4, innerHeight - m.offsetHeight - 8)) + "px";
    }
    if (x !== undefined) { var box = m.offsetParent.getBoundingClientRect(); m.style.left = (x - box.left) + "px"; m.style.top = (y - box.top) + "px"; }
    var first = items(m)[0]; if (first) first.focus();
  }
  on("click", "[data-menu]", function (e, b) {
    var m = doc.getElementById(b.dataset.menu); if (!m) return;
    if (openMenu === m) { closeMenu(true); return; }
    e.stopPropagation(); showMenu(m, b);
  });
  on("contextmenu", "[data-context]", function (e, el) {
    var m = doc.getElementById(el.dataset.context); if (!m) return;
    e.preventDefault(); showMenu(m, el, e.clientX, e.clientY);
  });
  on("keydown", "[data-context]", function (e, el) {
    if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") { var m = doc.getElementById(el.dataset.context), r = el.getBoundingClientRect(); e.preventDefault(); showMenu(m, el, r.left + 20, r.top + 30); }
  });
  doc.addEventListener("click", function (e) {
    if (openMenu && !openMenu.contains(e.target) && !menuOwner.contains(e.target)) closeMenu(false);
  });
  doc.addEventListener("keydown", function (e) {
    if (!openMenu) return;
    var active = doc.activeElement, menu = active && active.closest(".context-menu") || openMenu, list = items(menu), i = list.indexOf(active);
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); var sub = active && active.closest(".submenu"); if (sub) { var h = sub.parentElement; h.classList.remove("open"); $("button", h).focus(); } else closeMenu(true); return; }
    if (e.key === "Home" || e.key === "End") {
      var edge = e.key === "Home" ? list[0] : list[list.length - 1];
      if (edge) { e.preventDefault(); edge.focus(); }
    }
    if (e.key === "ArrowRight" && active && active.matches("[data-mask-landscape]")) {
      e.preventDefault();
      if (active.getAttribute("aria-expanded") === "false") active.click();
      var child = $("button:not(:disabled)", doc.getElementById(active.getAttribute("aria-controls")));
      if (child) child.focus();
    }
    var maskGroup = active && active.closest(".mask-menu [role=group]");
    if (e.key === "ArrowLeft" && maskGroup) {
      e.preventDefault();
      var landscape = $("[data-mask-landscape]", menu);
      landscape.click(); landscape.focus();
    }
    if (e.key === "ArrowDown" && list.length) { e.preventDefault(); (list[(i + 1) % list.length] || list[0]).focus(); }
    if (e.key === "ArrowUp" && list.length) { e.preventDefault(); (list[(i - 1 + list.length) % list.length] || list[0]).focus(); }
    if (e.key === "ArrowRight" && active && active.parentElement.classList.contains("has-sub")) { e.preventDefault(); active.parentElement.classList.add("open"); var f = items($(".submenu", active.parentElement))[0]; if (f) f.focus(); }
    if (e.key === "ArrowLeft" && active && active.closest(".submenu")) { e.preventDefault(); var hs = active.closest(".submenu").parentElement; hs.classList.remove("open"); $("button", hs).focus(); }
    if (e.key === "Tab") closeMenu(false);
  }, true);
  on("click", ".context-menu .has-sub > button", function (e, b) { e.stopPropagation(); b.parentElement.classList.toggle("open"); var f = items($(".submenu", b.parentElement))[0]; if (f && b.parentElement.classList.contains("open")) f.focus(); });
  on("click", ".context-menu button:not(.has-sub > button, [data-mask-landscape])", function (e, b) {
    var menu = b.closest(".context-menu.select-menu");
    if (menu) { $$("button", menu).forEach(function (x) { x.setAttribute("aria-selected", x === b ? "true" : "false"); }); if (menuOwner) $(".select-value", menuOwner) ? ($(".select-value", menuOwner).textContent = b.textContent) : (menuOwner.textContent = b.textContent); }
    var said = b.dataset.say; var owner = menuOwner; closeMenu(true);
    if (said) doc.dispatchEvent(new CustomEvent("ds:menu", { detail: { action: said, owner: owner } }));
  });

  /* ---------------- dialogs: open, focus trap, Escape, restore focus ---------------- */
  var dialogStack = [];
  function focusables(el) { return $$('button:not(:disabled), [href], input:not(:disabled):not([type="radio"]), select:not(:disabled), textarea:not(:disabled), [tabindex="0"], input[type="radio"]:checked', el).filter(function (x) { return x.offsetParent !== null || x === doc.activeElement; }); }
  function openDialog(back, from) {
    back.hidden = false; dialogStack.push({ back: back, from: from || doc.activeElement });
    var first = $("[data-autofocus]", back) || $('[role="radio"][aria-checked="true"]', back) || $(".btn.primary", back) || focusables(back)[0];
    if (first) first.focus();
  }
  function closeDialog(back, result) {
    back = back || (dialogStack[dialogStack.length - 1] || {}).back; if (!back) return;
    back.hidden = true;
    var entry = dialogStack.filter(function (d) { return d.back === back; })[0]; dialogStack = dialogStack.filter(function (d) { return d.back !== back; });
    back.dispatchEvent(new CustomEvent("ds:close", { bubbles: true, detail: { result: result || "cancel" } }));
    if (entry && entry.from && entry.from.isConnected) entry.from.focus();
  }
  window.dsOpenDialog = openDialog; window.dsCloseDialog = closeDialog;
  on("click", "[data-dialog]", function (e, b) { var d = doc.getElementById(b.dataset.dialog); if (d) openDialog(d, b); });
  on("click", "[data-close]", function (e, b) { closeDialog(b.closest(".modal-backdrop"), b.dataset.close); });
  on("pointerdown", ".modal-backdrop", function (e, back) { if (e.target === back && !back.dataset.noOutside) closeDialog(back, "cancel"); });
  doc.addEventListener("keydown", function (e) {
    var top = dialogStack[dialogStack.length - 1]; if (!top || openMenu) return;
    if (e.key === "Escape") { e.preventDefault(); closeDialog(top.back, "cancel"); return; }
    if (e.key === "Tab") {
      var f = focusables(top.back), first = f[0], last = f[f.length - 1];
      if (!f.length) { e.preventDefault(); return; }
      if (!top.back.contains(doc.activeElement)) { e.preventDefault(); first.focus(); return; }
      if (e.shiftKey && (doc.activeElement === first || doc.activeElement.closest('[role="radiogroup"]') && first.closest('[role="radiogroup"]') === doc.activeElement.closest('[role="radiogroup"]'))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  /* ---------------- tooltips (help "?") ---------------- */
  function tipFor(b) { return doc.getElementById(b.getAttribute("aria-describedby-tip")); }
  function showTip(b) { var t = tipFor(b); if (!t) return; t.hidden = false; b.setAttribute("aria-describedby", t.id); }
  function hideTip(b) { var t = tipFor(b); if (!t) return; t.hidden = true; b.removeAttribute("aria-describedby"); }
  on("mouseover", ".pref-help", function (e, b) { showTip(b); });
  on("mouseout", ".pref-help", function (e, b) { hideTip(b); });
  doc.addEventListener("focusin", function (e) { if (e.target.classList && e.target.classList.contains("pref-help")) showTip(e.target); });
  doc.addEventListener("focusout", function (e) { if (e.target.classList && e.target.classList.contains("pref-help")) hideTip(e.target); });
  on("keydown", ".pref-help", function (e, b) { if (e.key === "Escape") { e.stopPropagation(); hideTip(b); } });

  /* ---------------- drawer (floating filmstrip) ---------------- */
  on("click", "[data-drawer]", function (e, b) {
    var d = doc.getElementById(b.dataset.drawer), open = !d.classList.contains("revealed");
    d.classList.toggle("revealed", open); b.setAttribute("aria-expanded", open ? "true" : "false");
  });

  on("click", "[data-navigator] button", function (e, b) {
    var group = b.closest("[data-navigator]"), view = doc.getElementById(group.dataset.navigator);
    var scales = [0.5, 1, 1.25, 1.6, 2];
    $(".photo-fake", view).style.transform = "scale(" + scales[$$("button", group).indexOf(b)] + ")";
  });
  on("input", "[data-range-percent]", function (e, input) {
    input.nextElementSibling.value = input.value + "%";
  });
  on("click", "[data-header-edit]", function (e, button) {
    var right = button.closest(".right"), advanced = button.getAttribute("aria-pressed") === "false";
    button.setAttribute("aria-pressed", String(advanced)); button.classList.toggle("on", advanced);
    var label = advanced ? "Advanced mode is on: click for Simple’s sliders" : "switch to Advanced mode: darktable’s modules";
    button.title = label; button.setAttribute("aria-label", label);
    if (right) {
      $("[data-shell-edit]", right).hidden = advanced;
      $("[data-shell-advanced]", right).hidden = !advanced;
    }
  });
  on("click", "[data-header-fold]", function (e, button) {
    var right = button.closest(".right");
    if (!right) return;
    var folds = $$("[data-shell-edit] [data-collapse]", right);
    var close = folds.some(function (fold) { return fold.getAttribute("aria-expanded") === "true"; });
    folds.filter(function (fold) { return (fold.getAttribute("aria-expanded") === "true") === close; })
      .forEach(function (fold) { fold.click(); });
    button.title = close ? "expand all panels" : "collapse all panels (⌥-click a panel to open it alone)";
    button.setAttribute("aria-label", button.title);
    var paths = $$("path", button);
    paths[0].setAttribute("d", close ? "m7 9 5-5 5 5" : "m7 4 5 5 5-5");
    paths[1].setAttribute("d", close ? "m7 15 5 5 5-5" : "m7 20 5-5 5 5");
  });
  on("click", "[data-shell-panel] button", function (e, b) {
    var right = b.closest(".right"), library = b.textContent === "Library", tools = $(".shell-head-tools", right);
    var advanced = $('[data-header-edit]', right).getAttribute("aria-pressed") === "true";
    $("h1", right).textContent = b.textContent;
    tools.hidden = library;
    $("[data-shell-edit]", right).hidden = library || advanced;
    $("[data-shell-advanced]", right).hidden = library || !advanced;
    $("[data-shell-library]", right).hidden = !library;
  });
  on("click", "[data-thumbs] [data-single-item]", function (e, b) {
    $$("[data-single-item]", b.closest("[data-thumbs]")).forEach(function (item) {
      item.classList.toggle("active", item === b);
      item.setAttribute("aria-pressed", String(item === b));
    });
    var shell = b.closest(".shell");
    if (shell) $(".viewer-file strong", shell).textContent = $(".thumb-name", b).textContent;
  });
  on("change", "[data-new-photo-exposure]", function (e, input) {
    doc.getElementById(input.getAttribute("aria-controls")).disabled = !input.checked;
  });

  on("click", "[data-demo-message]", function (e, b) {
    var output = b.parentElement.querySelector("output");
    if (output) output.value = b.dataset.demoMessage;
  });

  function updatePrefThemes() {
    $$("[data-pref-theme]").forEach(function (radio) {
      radio.checked = radio.dataset.prefTheme === root.dataset.theme;
    });
    var chosen = (window.IMMAGE_THEMES || []).find(function (theme) { return theme.id === root.dataset.theme; });
    $$("[data-pref-theme-name]").forEach(function (name) { name.textContent = chosen ? chosen.name : ""; });
  }
  document.addEventListener("DOMContentLoaded", function () {
    $$("[data-pref-swatches]").forEach(function (group) {
      (window.IMMAGE_THEMES || []).forEach(function (theme) {
        var radio = doc.createElement("input");
        radio.className = "swatch"; radio.type = "radio"; radio.name = "pref-theme";
        radio.dataset.prefTheme = theme.id;
        radio.setAttribute("aria-label", theme.name);
        radio.style.background = theme.colors.panel;
        group.appendChild(radio);
      });
    });
    updatePrefThemes();
  });
  doc.addEventListener("ds:theme", updatePrefThemes);
  on("change", "[data-pref-theme]", function (e, radio) { if (radio.checked) applyTheme(radio.dataset.prefTheme); });
  $$("[data-performance-preview]").forEach(function (preview) {
    var advanced = $(".pref-reveal-body", preview);
    var reset = $("[data-reset-segments]", preview);
    var defaults = $$("[data-single]", advanced).map(function (group) {
      return $("button.active", group);
    });
    var switches = $$("input[type=checkbox]", advanced);
    var customized = $("[data-preview-customized]", preview);
    function updateReset() {
      reset.disabled = defaults.every(function (button) { return button.classList.contains("active"); }) &&
        switches.every(function (input) { return input.checked === input.defaultChecked; });
      customized.hidden = reset.disabled;
    }
    reset.previousElementSibling.addEventListener("ds:pick", function (event) {
      reset.title = reset.dataset.resetSegments.replace("{profile}", event.detail.value);
    });
    advanced.addEventListener("ds:pick", updateReset);
    advanced.addEventListener("change", updateReset);
    reset.addEventListener("click", function () {
      defaults.forEach(function (button) { button.click(); });
      switches.forEach(function (input) { input.checked = input.defaultChecked; });
      updateReset();
    });
  });
  on("click", "[data-tour-action]", function (e, b) {
    var tour = b.closest("[data-tour]"), layer = $("[data-tour-layer]", tour), steps = $$("[data-tour-step]", tour);
    var next = $('[data-tour-action="next"]', tour), back = $('[data-tour-action="back"]', tour);
    var restart = $('[data-tour-action="restart"]', tour), index = steps.findIndex(function (step) { return !step.hidden; });
    var action = b.dataset.tourAction;
    if (action === "skip" || (action === "next" && index === steps.length - 1)) {
      layer.hidden = true; restart.hidden = false; restart.focus(); return;
    }
    index = action === "restart" ? 0 : index + (action === "next" ? 1 : -1);
    steps.forEach(function (step, i) { step.hidden = i !== index; });
    $$(".tour-dots span", tour).forEach(function (dot, i) { dot.classList.toggle("on", i === index); });
    layer.hidden = false; restart.hidden = true; layer.dataset.spotlight = steps[index].dataset.tourStep;
    next.textContent = index === steps.length - 1 ? "Done" : "Next";
    back.disabled = index === 0;
    if (action === "restart" || back.disabled) next.focus();
  });

  function treeItems(tree) {
    return $$('[role="treeitem"]', tree).filter(function (item) { return !item.closest("[hidden]"); });
  }
  function focusTreeItem(item) {
    var tree = item.closest('[role="tree"]');
    $$('[role="treeitem"][tabindex="0"]', tree).forEach(function (row) { row.tabIndex = -1; });
    item.tabIndex = 0; item.focus();
  }
  function selectFolder(item) {
    var tree = item.closest('[role="tree"]');
    $$('[role="treeitem"]', tree).forEach(function (row) {
      row.setAttribute("aria-selected", String(row === item));
      row.firstElementChild.classList.toggle("active", row === item);
    });
  }
  function toggleFolder(item, open) {
    var group = item.querySelector(':scope > [role="group"]');
    if (!group) return;
    item.setAttribute("aria-expanded", String(open)); group.hidden = !open;
    $(".twisty", item).classList.toggle("open", open);
  }
  function removeFolder(item) {
    var tree = item.closest('[role="tree"]'), rows = treeItems(tree), index = rows.indexOf(item);
    var next = rows.slice(index + 1).find(function (row) { return !item.contains(row); }) || rows[index - 1];
    item.remove();
    if (next) {
      if (!$('[aria-selected="true"]', tree)) selectFolder(next);
      focusTreeItem(next);
    } else $("[data-folder-add]", tree.closest("[data-folder-tree]")).focus();
  }
  on("click", "[data-folder-tree] .folder-row", function (e, row) {
    var item = row.parentElement;
    if (e.target.closest(".folder-new")) {
      $(".folder-status", item.closest("[data-folder-tree]")).textContent = "Add subfolder preview.";
    } else if (e.target.closest(".remove")) removeFolder(item);
    else if (e.target.closest(".twisty")) {
      focusTreeItem(item);
      toggleFolder(item, item.getAttribute("aria-expanded") === "false");
    } else { selectFolder(item); focusTreeItem(item); }
  });
  var treeSearch = new WeakMap();
  on("keydown", "[data-folder-tree] [role=treeitem]", function (e, item) {
    if (e.target !== item || e.altKey || e.ctrlKey || e.metaKey) return;
    var tree = item.closest('[role="tree"]'), rows = treeItems(tree), index = rows.indexOf(item);
    var next, open = item.getAttribute("aria-expanded");
    switch (e.key) {
      case "ArrowUp": next = rows[index - 1]; break;
      case "ArrowDown": next = rows[index + 1]; break;
      case "Home": next = rows[0]; break;
      case "End": next = rows[rows.length - 1]; break;
      case "ArrowRight":
        if (open === "false") toggleFolder(item, true);
        if (open === "true") next = rows[index + 1];
        break;
      case "ArrowLeft":
        if (open === "true") toggleFolder(item, false);
        else next = item.parentElement.closest('[role="treeitem"]');
        break;
      case " ": case "Enter": selectFolder(item); break;
      case "Delete": removeFolder(item); break;
      default:
        if (e.key.length !== 1) return;
        var last = treeSearch.get(tree), now = Date.now(), char = e.key.toLowerCase();
        var prefix = (last && now - last.time < 650 ? last.prefix : "") + char;
        treeSearch.set(tree, { time: now, prefix: prefix });
        next = rows.slice(index + 1).concat(rows.slice(0, index + 1)).find(function (row) {
          return row.getAttribute("aria-label").toLowerCase().startsWith(prefix);
        });
    }
    e.preventDefault();
    if (next) focusTreeItem(next);
  });
  function syncPluginCards(pane) {
    pane.querySelector("[data-plugins-empty]").hidden = !!pane.querySelector("[data-plugin-card]:not([hidden])");
    $$("[data-plugin-add]", pane).forEach(function (button) {
      button.disabled = !pane.querySelector('[data-plugin-card="' + button.dataset.pluginAdd + '"]').hidden;
    });
  }
  on("click", "[data-plugin-add]", function (e, button) {
    var pane = button.closest("[data-plugins]");
    pane.querySelector('[data-plugin-card="' + button.dataset.pluginAdd + '"]').hidden = false;
    syncPluginCards(pane);
  });
  on("click", "[data-plugin-remove]", function (e, button) {
    var pane = button.closest("[data-plugins]");
    button.closest("[data-plugin-card]").hidden = true;
    syncPluginCards(pane); $(".plugin-add > button", pane).focus();
  });
  on("change", "[data-plugin-toggle]", function (e, input) {
    var pane = input.closest("[data-plugins]");
    pane.querySelector('[data-plugin-card="' + input.dataset.pluginToggle + '"]').hidden = !input.checked;
    syncPluginCards(pane);
  });
  on("focusout", "[data-plugin-name]", function (e, input) {
    if (!input.value.trim()) input.value = input.defaultValue;
  });
  on("click", "[data-pref-choose], [data-pref-rescan]", function (e, button) {
    var pane = button.closest("[data-pref-service], [data-plugins]");
    $(".prefs-status", pane).textContent = button.hasAttribute("data-pref-choose")
      ? "The app opens your system’s picker." : "Library rescan requested in this demo.";
  });
  on("click", "[data-pref-footer]", function (e, button) {
    $(".prefs-foot output", button.closest(".prefs")).textContent = button.dataset.prefFooter + " opens in the app.";
  });
  on("change", "[data-pref-reveal]", function (e, input) {
    doc.getElementById(input.dataset.prefReveal).hidden = !input.checked;
  });
  function syncConnection(pane) {
    var url = $("[data-pref-url]", pane), button = $("[data-pref-test]", pane);
    $("[data-http-hint]", pane).hidden = !/^http:/i.test(url.value.trim());
    button.disabled = !url.value.trim() || button.hasAttribute("aria-busy");
  }
  on("input", "[data-pref-url]", function (e, input) { syncConnection(input.closest("[data-pref-service]")); });
  on("click", "[data-pref-test]", function (e, button) {
    var pane = button.closest("[data-pref-service]"), hint = $("[data-test-hint]", pane);
    var url = $("[data-pref-url]", pane), key = $("[data-pref-secret]", pane), saved = !$(".pill", key.parentElement).hidden;
    var valid = url.validity.valid && /^https:/i.test(url.value.trim()) && (key.value.trim() || saved);
    var label = button.textContent;
    button.setAttribute("aria-busy", "true"); button.disabled = true; button.textContent = button.dataset.pending;
    hint.className = ""; hint.textContent = button.dataset.pending;
    setTimeout(function () {
      hint.className = valid ? "good" : "warn";
      hint.textContent = valid ? button.dataset.good : button.dataset.warn;
      if (valid && !saved) {
        key.value = ""; key.hidden = true;
        $$(".pill, [data-key-action]", key.parentElement).forEach(function (el) { el.hidden = false; });
      }
      button.textContent = label; button.removeAttribute("aria-busy"); syncConnection(pane);
    }, 300);
  });
  on("click", "[data-key-action]", function (e, button) {
    var row = button.closest("[data-pref-key]"), input = $("input", row);
    $$(".pill, [data-key-action]", row).forEach(function (el) { el.hidden = true; });
    input.hidden = false; input.value = ""; input.focus();
  });
  on("click", "[data-paste-code]", function (e, button) {
    var block = button.closest("[data-paste-panel]"), fields = $("[data-code-fields]", block);
    var field = $("input", fields), trigger = $('[data-paste-code="open"]', block), alert = $('[role="alert"]', block);
    var action = button.dataset.pasteCode;
    if (action === "open") { fields.hidden = false; trigger.hidden = true; field.focus(); return; }
    if (action === "apply") {
      var text = field.value.trim(), prefix = "immage-accelerator:?", params = new URLSearchParams(text.slice(prefix.length));
      var url = params.get("url"), key = params.get("key"), pane = block.closest("[data-pref-service]");
      try {
        var parsed = new URL(url);
        if (!text.startsWith(prefix) || !key || !/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error();
      } catch (error) { alert.hidden = false; return; }
      $("[data-pref-url]", pane).value = url;
      var secret = $("[data-pref-secret]", pane);
      if (secret.hidden) $('[data-key-action="replace"]', pane).click();
      secret.value = key; $("[data-pref-root]", pane).value = params.get("root") || "/photos";
      syncConnection(pane); $("[data-pref-test]", pane).click();
    }
    fields.hidden = true; trigger.hidden = false; field.value = ""; alert.hidden = true; trigger.focus();
  });
  on("keydown", "[data-pasted-value]", function (e, input) {
    if (e.key === "Enter") { e.preventDefault(); $('[data-paste-code="apply"]', input.parentElement).click(); }
  });
  on("click", "[data-folder-add], [data-folder-refresh]", function (e, button) {
    $(".folder-status", button.closest("[data-folder-tree]")).textContent = button.hasAttribute("data-folder-add")
      ? "The app opens your system’s folder picker." : "Folders refreshed.";
  });
  on("input", "[data-find] input, [data-find] select", function (e, input) {
    var find = input.closest("[data-find]"), query = $("input", find).value.trim().toLowerCase();
    var filters = $$("select", find).map(function (field) { return field.selectedIndex; });
    var rows = $$("[data-find-results] li", find);
    var samples = [[1,1,1,1,1,1,1,1,1], [0,2,1,2,0,1,1,1,1], [2,1,1,1,1,0,1,1,1]];
    rows.forEach(function (row, index) {
      row.hidden = !row.textContent.includes(query) || filters.some(function (filter, i) {
        return filter && filter !== samples[index][i] && !(i === 0 && filter === 3 && index === 0);
      });
    });
    var shown = rows.filter(function (row) { return !row.hidden; }).length;
    $("output", find).value = shown ? shown + " of " + rows.length : "No photos match.";
  });
  on("click", "[data-find-reset]", function (e, b) {
    var find = b.closest("[data-find]"), input = $("input", find);
    input.value = ""; $$("select", find).forEach(function (field) { field.selectedIndex = 0; });
    input.dispatchEvent(new Event("input", { bubbles: true })); input.focus();
  });
  function selectHistoryStep(panel, current) {
    $$("[data-history-step]", panel).forEach(function (step) {
      var selected = step === current;
      step.classList.toggle("current", selected);
      step.classList.toggle("undone", Number(step.dataset.historyStep) > Number(current.dataset.historyStep));
      if (selected) step.setAttribute("aria-current", "step");
      else step.removeAttribute("aria-current");
    });
  }
  on("click", "[data-history-step]", function (e, step) {
    selectHistoryStep(step.closest("[data-history]"), step);
  });
  on("click", "[data-history-action]", function (e, action) {
    var panel = action.closest("[data-history]");
    var steps = $$("[data-history-step]", panel);
    if (action.dataset.historyAction === "reset") {
      var original = steps[steps.length - 1];
      steps.forEach(function (step) { step.parentElement.hidden = step !== original; });
      original.disabled = false;
      selectHistoryStep(panel, original);
      $("[data-history-action=compress]", panel).disabled = true;
      return;
    }
    var current = $("[aria-current=step]", panel);
    if (e.ctrlKey || e.metaKey) {
      steps.filter(function (step) { return step.classList.contains("undone"); })
        .forEach(function (step) { step.parentElement.hidden = true; });
      action.disabled = Number(current.dataset.historyStep) <= 4;
      return;
    }
    steps.forEach(function (step) {
      if (step.classList.contains("undone")) step.parentElement.hidden = true;
      else step.disabled = step !== current;
    });
    action.disabled = true;
  });
  on("click", "[data-mask-landscape]", function (e, b) {
    var group = doc.getElementById(b.getAttribute("aria-controls"));
    group.hidden = !group.hidden;
    b.setAttribute("aria-expanded", String(!group.hidden));
  });
  on("click", "[data-mask-type]", function (e, b) {
    var panel = b.closest(".mask-panel"), row = doc.createElement("div"), toggle = doc.createElement("button");
    row.className = "mask-row"; row.textContent = b.dataset.maskType;
    toggle.className = "btn small"; toggle.type = "button"; toggle.dataset.removeMask = "";
    toggle.setAttribute("aria-label", "Remove " + b.dataset.maskType + " mask"); toggle.textContent = "×";
    row.appendChild(toggle); $("[data-mask-list]", panel).appendChild(row); closeMenu(true);
  });
  on("click", "[data-remove-mask]", function (e, b) {
    $(".create-mask", b.closest(".mask-panel")).focus(); b.parentElement.remove();
  });
  on("click", "[data-zone-convert]", function (e, b) {
    var controls = $("[data-zone-controls]", b.closest("[data-zone]"));
    controls.hidden = false; b.hidden = true; $("input", controls).focus();
  });
  function updateCrop(crop) {
    var preview = $(".edit-preview", crop), img = $(".photo-fake", preview);
    var angle = Number(crop.dataset.angle || 0) + Number($("input[type=range]", crop).value);
    var ratio = [1.5, 1, 0.8, 16 / 9][$("select", crop).selectedIndex];
    preview.style.aspectRatio = $("[aria-pressed=true]", crop).textContent === "Portrait" ? 1 / ratio : ratio;
    img.style.transform = "rotate(" + angle + "deg) scale(" + (crop.dataset.flipX || 1) + "," + (crop.dataset.flipY || 1) + ")";
  }
  on("input", "[data-crop] input, [data-crop] select", function (e, input) { updateCrop(input.closest("[data-crop]")); });

  on("change", ".om-exposure-select", function (e, input) {
    input.closest(".om-exposure-row").querySelector(".om-exposure-value").textContent =
      input.selectedOptions[0].textContent;
  });
  on("click", "[data-crop] .segmented button, [data-crop-transform]", function (e, b) {
    var crop = b.closest("[data-crop]"), transform = b.dataset.cropTransform;
    if (transform === "reset") {
      delete crop.dataset.angle; delete crop.dataset.flipX; delete crop.dataset.flipY;
      $("select", crop).selectedIndex = 0; resetSlider($(".slider", crop)); $(".segmented button", crop).click();
    } else if (transform === "x" || transform === "y") {
      var key = transform === "x" ? "flipX" : "flipY";
      crop.dataset[key] = -Number(crop.dataset[key] || 1);
    } else if (transform) crop.dataset.angle = Number(crop.dataset.angle || 0) + Number(transform);
    updateCrop(crop);
  });
  on("click", "[data-heal-preview] button", function (e, b) {
    var spot = doc.createElement("span");
    var bounds = b.getBoundingClientRect();
    spot.className = "heal-spot"; spot.style.left = (e.detail ? (e.clientX-bounds.left)/bounds.width*100 : 50) + "%";
    spot.style.top = (e.detail ? (e.clientY-bounds.top)/bounds.height*100 : 50) + "%";
    b.appendChild(spot);
  });
  on("click", "[data-clear-spots]", function (e, b) {
    $$(".heal-spot", b.closest(".panel-example")).forEach(function (spot) { spot.remove(); });
  });
  on("click", "[data-heal-visibility] button", function (e, b) {
    $("[data-heal-preview]", b.closest(".panel-example")).dataset.spots = b.textContent;
  });
  function showModule(card) {
    var group = card.closest(".panel.adjust");
    var groupFold = $(".panel-title", group), cardFold = $(".module-card-fold", card);
    if (groupFold.getAttribute("aria-expanded") === "false") groupFold.click();
    card.hidden = false;
    if (cardFold.getAttribute("aria-expanded") === "false") cardFold.click();
    var choice = $('[data-add-module="' + card.id + '"]', group);
    if (choice) {
      choice.disabled = true; choice.setAttribute("aria-checked", "true");
      choice.title = choice.dataset.shownHint; $(".check", choice).textContent = "✓";
    }
    card.classList.remove("fresh");
    requestAnimationFrame(function () {
      card.classList.add("fresh");
      cardFold.focus({ preventScroll: true });
      card.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  }
  on("animationend", ".module-card.fresh", function (e, card) {
    if (e.animationName === "module-card-fresh") card.classList.remove("fresh");
  });
  on("click", "[data-add-module]", function (e, button) {
    showModule(doc.getElementById(button.dataset.addModule));
  });

  function setModuleHit(input, option) {
    var box = input.closest(".advanced-search");
    $$('[role="option"]', box).forEach(function (b) {
      b.setAttribute("aria-selected", String(b === option));
    });
    if (option) input.setAttribute("aria-activedescendant", option.id);
    else input.removeAttribute("aria-activedescendant");
  }
  function closeModuleSearch(input, clear) {
    $(".advanced-search-results", input.closest(".advanced-search")).hidden = true;
    input.setAttribute("aria-expanded", "false");
    setModuleHit(input, null);
    if (clear) input.value = "";
    $(".advanced-search-clear", input.parentElement).hidden = !input.value;
  }
  function moduleHits(input) {
    var query = input.value.trim().toLowerCase();
    if (query.length < 2) return [];
    var titles = [], settings = [];
    var stack = input.closest("[data-advanced]");
    $$("[data-add-module]", stack).forEach(function (choice) {
      var card = doc.getElementById(choice.dataset.addModule);
      var hit = { card: card, group: choice.dataset.groupTitle, unavailable: choice.dataset.unavailable };
      if (card.dataset.moduleName.toLowerCase().includes(query)) titles.push(hit);
      else {
        var label = card.dataset.moduleSettings.split("|").find(function (name) {
          return name.toLowerCase().includes(query);
        });
        if (label) { hit.setting = label; settings.push(hit); }
      }
    });
    return titles.concat(settings).slice(0, 12);
  }
  function renderModuleSearch(input) {
    var list = $(".advanced-search-results", input.closest(".advanced-search")), hits = moduleHits(input);
    $(".advanced-search-clear", input.parentElement).hidden = !input.value;
    list.replaceChildren();
    if (!hits.length) { closeModuleSearch(input, false); return; }
    hits.forEach(function (hit, index) {
      var button = doc.createElement("button"), title = doc.createElement("span"), group = doc.createElement("span");
      button.type = "button"; button.tabIndex = -1; button.id = list.id + "-" + index;
      button.setAttribute("role", "option"); button.dataset.searchHit = hit.card.id;
      button.disabled = Boolean(hit.unavailable); button.title = hit.unavailable || "";
      title.className = "name"; title.textContent = hit.card.dataset.moduleName;
      if (hit.setting) {
        var setting = doc.createElement("span");
        setting.className = "setting"; setting.textContent = " · " + hit.setting;
        title.appendChild(setting);
      }
      group.className = "group"; group.textContent = hit.group;
      button.append(title, group); list.appendChild(button);
    });
    list.hidden = false; input.setAttribute("aria-expanded", "true");
    setModuleHit(input, $('button:not(:disabled)', list));
  }
  function pickModule(input, option) {
    if (!option || option.disabled) return;
    closeModuleSearch(input, true);
    showModule(doc.getElementById(option.dataset.searchHit));
  }
  var searchInput = '.advanced-search [role="combobox"]';
  on("click", ".advanced-search-clear", function (e, clear) {
    var input = $(searchInput, clear.parentElement);
    closeModuleSearch(input, true);
    input.focus();
  });
  on("input", searchInput, function (e, input) { renderModuleSearch(input); });
  on("focusin", searchInput, function (e, input) { renderModuleSearch(input); });
  on("keydown", searchInput, function (e, input) {
    var box = input.closest(".advanced-search");
    if (e.key === "Escape") { closeModuleSearch(input, true); e.preventDefault(); e.stopPropagation(); return; }
    if (e.key === "Tab") { closeModuleSearch(input, false); return; }
    if (e.key === "Enter") {
      if (input.getAttribute("aria-expanded") === "true") {
        e.preventDefault(); pickModule(input, $('[aria-selected="true"]', box));
      }
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    if (input.getAttribute("aria-expanded") !== "true") { renderModuleSearch(input); return; }
    var options = $$('[role="option"]:not(:disabled)', box);
    if (!options.length) return;
    var current = options.indexOf($('[aria-selected="true"]', box));
    var next = options[(current + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length];
    setModuleHit(input, next);
    next.scrollIntoView({ block: "nearest" });
  });
  on("pointerover", "[data-search-hit]:not(:disabled)", function (e, option) {
    setModuleHit($(searchInput, option.closest("[data-advanced]")), option);
  });
  on("click", "[data-search-hit]", function (e, option) {
    pickModule($(searchInput, option.closest("[data-advanced]")), option);
  });
  doc.addEventListener("pointerdown", function (e) {
    if (e.target.closest(".advanced-search")) return;
    $$(searchInput + '[aria-expanded="true"]').forEach(function (input) { closeModuleSearch(input, false); });
  });

  on("click", ".module-card-head", function (e, head) {
    if (!e.target.closest("button, input, .context-menu")) $(".module-card-fold", head).click();
  });
  on("click", "[data-family-option]", function (e, choice) {
    $$('[role="menuitemradio"]', choice.parentElement).forEach(function (item) {
      var selected = item === choice;
      item.setAttribute("aria-checked", String(selected)); $(".check", item).textContent = selected ? "✓" : "";
    });
    var head = choice.closest(".module-card-head"), title = $(".module-card-title", head);
    title.textContent = $(".name", choice).textContent;
    $("input.switch", head).setAttribute("aria-label", title.textContent + " on or off");
  });
  on("click", "[data-instance-action='rename']", function (e, option) {
    var card = option.closest(".module-card"), title = $(".module-card-title", card), field = doc.createElement("input");
    field.className = "field module-card-rename"; field.value = title.textContent;
    field.setAttribute("aria-label", "Name for " + title.textContent);
    title.replaceWith(field); field.focus(); field.select();
    field.addEventListener("blur", function () {
      if (field.value.trim()) title.textContent = field.value.trim();
      field.replaceWith(title);
    }, { once: true });
    field.addEventListener("keydown", function (event) {
      if (event.key === "Escape") { field.value = title.textContent; event.stopPropagation(); }
      if (event.key === "Escape" || event.key === "Enter") $(".module-card-fold", card).focus();
    });
  });

  doc.addEventListener("ds:close", function (e) {
    if (!e.target.classList.contains("sample-backdrop")) return;
    $("output", e.target.parentElement).value = e.detail.result === "preview" ? "Action confirmed in this demo." : "";
  });
  on("click", "[data-check-dialog]", function (e, b) {
    $$('input[type="checkbox"]', b.closest(".modal")).forEach(function (input) { input.checked = b.dataset.checkDialog === "all"; });
  });
  on("input", "[data-shortcut-search]", function (e, input) {
    var query = input.value.trim().toLowerCase();
    $$(".shortcut-row", input.closest(".modal")).forEach(function (row) { row.hidden = !row.textContent.toLowerCase().includes(query); });
  });
  on("click", "[data-time-mode] button", function (e, b) {
    var body = b.closest(".modal-body"), offset = b === b.parentElement.lastElementChild;
    $("[data-time-date]", body).hidden = offset; $("[data-time-offset]", body).hidden = !offset;
  });
  on("click", "[data-export-destination] button", function (e, b) {
    var body = b.closest(".accordion-body"), album = b === b.parentElement.lastElementChild;
    $("[data-export-folder]", body).hidden = album; $("[data-export-album]", body).hidden = !album;
  });
  on("click", "[data-export-preset]", function (e, b) {
    var dialog = b.closest(".modal"), size = $("#ex-format input[type=number]", dialog);
    size.value = [0, 2048, 2400, 2400][Number(b.dataset.exportPreset)];
    var trigger = $('[data-collapse="ex-format"]', dialog); if (trigger.getAttribute("aria-expanded") === "false") trigger.click();
    $$("[data-export-preset]", dialog).forEach(function (item) { item.setAttribute("aria-pressed", String(item === b)); });
  });
  on("click", "[data-order]", function (e, b) {
    var row = b.closest("li"), other = b.dataset.order === "up" ? row.previousElementSibling : row.nextElementSibling;
    if (!other || !$("button", other)) return;
    if (b.dataset.order === "up") other.before(row); else other.after(row);
    b.focus();
  });

  /* ---------------- keyword chips ---------------- */
  on("click", ".kw-chip button", function (e, b) { var chips = b.closest(".kw-chips"); b.parentElement.remove(); var f = $(".field", chips.parentElement); if (f) f.focus(); });
  on("keydown", "[data-kw-add]", function (e, f) {
    if (e.key !== "Enter" || !f.value.trim()) return;
    e.preventDefault(); var chips = doc.getElementById(f.dataset.kwAdd), s = doc.createElement("span"); s.className = "kw-chip";
    s.innerHTML = '<span></span><button type="button" aria-label="Remove keyword">×</button>'; s.firstChild.textContent = f.value.trim();
    $("button", s).setAttribute("aria-label", "Remove " + f.value.trim()); chips.appendChild(s); f.value = "";
  });

  /* ---------------- histogram (synthetic data; HistogramView.tsx draws the engine's) ---------------- */
  function drawHist(c) {
    var w = c.clientWidth, h = c.clientHeight, dpr = window.devicePixelRatio || 1; if (!w) return;
    c.width = w * dpr; c.height = h * dpr; var g = c.getContext("2d"); g.scale(dpr, dpr);
    var cs = getComputedStyle(c); g.clearRect(0, 0, w, h);
    g.strokeStyle = cs.getPropertyValue("--graph-grid") || "#262626"; g.lineWidth = 1;
    for (var k = 1; k < 4; k++) { g.beginPath(); g.moveTo(Math.round(w * k / 4) + .5, 0); g.lineTo(Math.round(w * k / 4) + .5, h); g.stroke(); }
    var peaks = [
      { color: "#745ee9", center: 0.02, spread: 0.035, height: 0.90 },
      { color: "#e36259", center: 0.43, spread: 0.045, height: 0.92 },
      { color: "#77bd81", center: 0.51, spread: 0.055, height: 0.83 },
      { color: "#7399e8", center: 0.63, spread: 0.045, height: 0.80 },
      { color: "#ded5f9", center: 0.57, spread: 0.30, height: 0.74 }
    ];
    peaks.forEach(function (peak) {
      g.beginPath(); g.moveTo(0, h);
      for (var x = 0; x <= w; x++) {
        var t = x / w;
        var envelope = Math.exp(-Math.pow((t - peak.center) / peak.spread, 2));
        var tail = Math.min(1, (1 - t) * 8);
        var texture = 0.87 + 0.07 * Math.sin(t * 97) + 0.05 * Math.sin(t * 279);
        g.lineTo(x, h * (1 - envelope * peak.height * tail * texture));
      }
      g.lineTo(w, h); g.closePath(); g.fillStyle = peak.color; g.fill();
    });
  }
  function drawAllHist() { $$("canvas[data-histogram]").forEach(drawHist); }

  /* ---------------- point curve: drag points, click to add, drag off or double-click to remove ---------------- */
  function monotone(pts) { // Fritsch–Carlson, as tonecurve.ts's monotone()
    var n = pts.length, d = [], m = [], i;
    for (i = 0; i < n - 1; i++) d[i] = (pts[i + 1][1] - pts[i][1]) / ((pts[i + 1][0] - pts[i][0]) || 1e-6);
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (i = 0; i < n - 1; i++) { if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; } var a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b; if (s > 9) { var t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; } }
    return function (x) {
      if (x <= pts[0][0]) return pts[0][1]; if (x >= pts[n - 1][0]) return pts[n - 1][1];
      for (var k = 0; k < n - 1 && x > pts[k + 1][0]; k++);
      var h = pts[k + 1][0] - pts[k][0], t = (x - pts[k][0]) / h, t2 = t * t, t3 = t2 * t;
      return (2 * t3 - 3 * t2 + 1) * pts[k][1] + (t3 - 2 * t2 + t) * h * m[k] + (-2 * t3 + 3 * t2) * pts[k + 1][1] + (t3 - t2) * h * m[k + 1];
    };
  }
  function initCurve(svg) {
    var NS = "http://www.w3.org/2000/svg", S = 256, pts = JSON.parse(svg.dataset.points || "[[0,0],[1,1]]");
    svg.setAttribute("viewBox", "0 0 " + S + " " + S);
    svg.innerHTML = "";
    for (var k = 1; k < 4; k++) { ["M" + S * k / 4 + " 0V" + S, "M0 " + S * k / 4 + "H" + S].forEach(function (d) { var p = doc.createElementNS(NS, "path"); p.setAttribute("d", d); p.setAttribute("class", "grid"); svg.appendChild(p); }); }
    var id = doc.createElementNS(NS, "path"); id.setAttribute("d", "M0 " + S + "L" + S + " 0"); id.setAttribute("class", "identity"); svg.appendChild(id);
    var line = doc.createElementNS(NS, "path"); line.setAttribute("class", "line"); svg.appendChild(line);
    var g = doc.createElementNS(NS, "g"); svg.appendChild(g);
    var out = svg.dataset.readout && doc.getElementById(svg.dataset.readout);
    function render() {
      pts.sort(function (a, b) { return a[0] - b[0]; });
      var f = monotone(pts), d = "";
      for (var x = 0; x <= S; x += 2) { var y = Math.max(0, Math.min(1, f(x / S))); d += (x ? "L" : "M") + x + " " + (S - y * S).toFixed(1); }
      line.setAttribute("d", d);
      g.innerHTML = "";
      pts.forEach(function (p, i) {
        var c = doc.createElementNS(NS, "circle"); c.setAttribute("class", "pt"); c.setAttribute("r", "5"); c.setAttribute("cx", p[0] * S); c.setAttribute("cy", S - p[1] * S);
        c.setAttribute("tabindex", "0"); c.setAttribute("role", "slider"); c.setAttribute("aria-label", "Curve point " + (i + 1) + " of " + pts.length);
        c.setAttribute("aria-valuetext", "input " + Math.round(p[0] * 255) + ", output " + Math.round(p[1] * 255)); c.setAttribute("aria-valuenow", Math.round(p[1] * 255)); c.setAttribute("aria-valuemin", "0"); c.setAttribute("aria-valuemax", "255");
        c.dataset.i = i; g.appendChild(c);
      });
      if (out) out.textContent = pts.map(function (p) { return Math.round(p[0] * 255) + "→" + Math.round(p[1] * 255); }).join("  ");
    }
    function toPt(e) { var r = svg.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height))]; }
    var drag = -1;
    svg.addEventListener("pointerdown", function (e) {
      if (svg.classList.contains("disabled")) return;
      var t = e.target.closest(".pt"), p = toPt(e);
      if (t) drag = +t.dataset.i;
      else { pts.push(p); render(); drag = pts.indexOf(p); }
      svg.setPointerCapture(e.pointerId); e.preventDefault();
    });
    svg.addEventListener("pointermove", function (e) {
      if (drag < 0) return; var p = toPt(e), r = svg.getBoundingClientRect(), endpoint = drag === 0 || drag === pts.length - 1;
      var offGraph = e.clientY < r.top - 24 || e.clientY > r.bottom + 24;
      if (offGraph && !endpoint && pts.length > 2) { pts.splice(drag, 1); drag = -1; render(); return; }
      var lo = drag > 0 ? pts[drag - 1][0] + 0.01 : 0, hi = drag < pts.length - 1 ? pts[drag + 1][0] - 0.01 : 1;
      pts[drag] = [endpoint ? pts[drag][0] : Math.max(lo, Math.min(hi, p[0])), p[1]]; render();
      var c = g.querySelector('[data-i="' + drag + '"]'); if (c) c.focus({ preventScroll: true });
    });
    svg.addEventListener("pointerup", function () { drag = -1; });
    svg.addEventListener("dblclick", function (e) { var t = e.target.closest(".pt"); if (!t) { pts = JSON.parse(svg.dataset.points); render(); return; } var i = +t.dataset.i; if (i > 0 && i < pts.length - 1) { pts.splice(i, 1); render(); } });
    svg.addEventListener("keydown", function (e) {
      var t = e.target.closest(".pt"); if (!t) return; var i = +t.dataset.i, step = e.shiftKey ? 0.05 : 0.01, p = pts[i].slice();
      if (e.key === "ArrowUp") p[1] = Math.min(1, p[1] + step); else if (e.key === "ArrowDown") p[1] = Math.max(0, p[1] - step);
      else if (e.key === "ArrowLeft" && i > 0 && i < pts.length - 1) p[0] = Math.max(pts[i - 1][0] + 0.01, p[0] - step);
      else if (e.key === "ArrowRight" && i > 0 && i < pts.length - 1) p[0] = Math.min(pts[i + 1][0] - 0.01, p[0] + step);
      else if ((e.key === "Delete" || e.key === "Backspace") && i > 0 && i < pts.length - 1) { e.preventDefault(); pts.splice(i, 1); render(); var n = g.querySelector('[data-i="' + (i - 1) + '"]'); if (n) n.focus(); return; }
      else return;
      e.preventDefault(); pts[i] = p; render(); var c = g.querySelector('[data-i="' + i + '"]'); if (c) c.focus();
    });
    render();
  }
  on("ds:pick", "[data-curve-channel]", function () {});
  doc.addEventListener("ds:pick", function (e) {
    var g = e.target.closest("[data-curve-channel]"); if (!g) return; var svg = doc.getElementById(g.dataset.curveChannel);
    svg.classList.remove("ch0", "ch1", "ch2"); var v = e.detail.value; if (v !== "rgb") svg.classList.add(v);
  });

  /* ---------------- status demo ---------------- */
  doc.addEventListener("ds:menu", function (e) {
    var s = doc.getElementById("ds-ctx-status"); if (s) s.textContent = e.detail.action;
  });

  doc.addEventListener("DOMContentLoaded", function () {
    initTheme();
    $$(".slider").forEach(syncSlider);
    $$("svg[data-curve]").forEach(initCurve);
    drawAllHist();
    $$('[role="radiogroup"]:not([data-native])').forEach(function (g) { var c = $('[role="radio"][aria-checked="true"]', g) || radios(g)[0]; $$('[role="radio"]', g).forEach(function (r) { r.tabIndex = r === c ? 0 : -1; }); });
    $$('[role="tablist"]').forEach(function (l) { var s = $('[role="tab"][aria-selected="true"]', l); if (s) selectTab(s); });
  });
  doc.addEventListener("ds:theme", drawAllHist);
  window.addEventListener("resize", drawAllHist);
})();
