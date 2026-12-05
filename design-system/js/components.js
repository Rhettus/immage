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

  /* ---------------- theme and "preview fixes" ---------------- */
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
    $$("input[data-proposed-toggle]").forEach(function (cb) {
      cb.checked = store.get("ds.proposed") === "1"; root.classList.toggle("proposed", cb.checked);
      cb.addEventListener("change", function () { root.classList.toggle("proposed", cb.checked); store.set("ds.proposed", cb.checked ? "1" : "0"); doc.dispatchEvent(new CustomEvent("ds:theme")); });
    });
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
  // keyboard equivalents the app lacks today (cleanup #7): Enter on the readout edits, Backspace on the track resets
  on("keydown", ".slider .value", function (e, el) { if (e.key === "Enter") { e.preventDefault(); editValue(el); } });
  on("keydown", '.slider input[type="range"]', function (e, el) { if ((e.key === "Backspace" || e.key === "Delete") && root.classList.contains("proposed")) { e.preventDefault(); resetSlider(el.closest(".slider")); } });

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
  on("click", ".module-power", function (e, b) {
    var card = b.closest(".module-card"), off = !card.classList.contains("off");
    card.classList.toggle("off", off); b.setAttribute("aria-pressed", off ? "false" : "true");
    $$('input[type="range"]', card).forEach(function (i) { i.disabled = off; }); $$(".slider", card).forEach(function (s) { s.classList.toggle("disabled", off); });
  });
  on("click", "[data-reset-scope]", function (e, b) { $$(".slider", b.closest(b.dataset.resetScope)).forEach(resetSlider); });

  /* ---------------- menus: buttons that open .context-menu, plus right-click menus ---------------- */
  var openMenu = null, menuOwner = null;
  function items(m) { return $$(":scope > button:not(:disabled), :scope > .has-sub > button:not(:disabled)", m); }
  function closeMenu(restore) {
    if (!openMenu) return;
    openMenu.hidden = true; $$(".has-sub.open", openMenu).forEach(function (s) { s.classList.remove("open"); });
    if (menuOwner) { menuOwner.setAttribute("aria-expanded", "false"); if (restore) menuOwner.focus(); }
    openMenu = null; menuOwner = null;
  }
  window.dsCloseMenu = closeMenu;
  function showMenu(m, owner, x, y) {
    closeMenu(false);
    m.hidden = false; openMenu = m; menuOwner = owner;
    if (owner) owner.setAttribute("aria-expanded", "true");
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
    if (e.key === "ArrowDown") { e.preventDefault(); (list[(i + 1) % list.length] || list[0]).focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); (list[(i - 1 + list.length) % list.length] || list[0]).focus(); }
    if (e.key === "ArrowRight" && active && active.parentElement.classList.contains("has-sub")) { e.preventDefault(); active.parentElement.classList.add("open"); var f = items($(".submenu", active.parentElement))[0]; if (f) f.focus(); }
    if (e.key === "ArrowLeft" && active && active.closest(".submenu")) { e.preventDefault(); var hs = active.closest(".submenu").parentElement; hs.classList.remove("open"); $("button", hs).focus(); }
    if (e.key === "Tab") closeMenu(false);
  }, true);
  on("click", ".context-menu .has-sub > button", function (e, b) { e.stopPropagation(); b.parentElement.classList.toggle("open"); var f = items($(".submenu", b.parentElement))[0]; if (f && b.parentElement.classList.contains("open")) f.focus(); });
  on("click", ".context-menu button:not(.has-sub > button)", function (e, b) {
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
  on("click", "[data-shell-panel] button", function (e, b) {
    var right = b.closest(".right"), library = b.textContent === "Library";
    $("h1", right).textContent = b.textContent;
    $("[data-shell-edit]", right).hidden = library;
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
  on("click", "[data-demo-message]", function (e, b) {
    var output = b.parentElement.querySelector("output");
    if (output) output.value = b.dataset.demoMessage;
  });

  function updatePrefThemes() {
    $$("[data-pref-swatches] button").forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.dataset.prefTheme === root.dataset.theme));
    });
    var chosen = (window.IMMAGE_THEMES || []).find(function (theme) { return theme.id === root.dataset.theme; });
    $$("[data-pref-theme-name]").forEach(function (name) { name.textContent = chosen ? chosen.name : ""; });
  }
  document.addEventListener("DOMContentLoaded", function () {
    $$("[data-pref-swatches]").forEach(function (group) {
      (window.IMMAGE_THEMES || []).filter(function (theme) {
        return group.dataset.prefSwatches.split(" ").includes(theme.id);
      }).forEach(function (theme) {
        var button = doc.createElement("button");
        button.className = "swatch"; button.type = "button"; button.dataset.prefTheme = theme.id;
        button.setAttribute("aria-label", theme.name);
        button.style.background = theme.colors.window;
        group.appendChild(button);
      });
    });
    updatePrefThemes();
  });
  doc.addEventListener("ds:theme", updatePrefThemes);
  on("click", "[data-pref-theme]", function (e, b) { applyTheme(b.dataset.prefTheme); });
  on("click", "[data-reset-segments]", function (e, b) {
    $$("button", b.previousElementSibling)[1].click();
  });
  on("submit", "[data-demo-form]", function (e, form) {
    e.preventDefault();
    $("output", form).value = $("input", form).value.trim() ? "Connection details entered." : "Enter the server address.";
  });
  on("click", "[data-paste-connection]", function (e, b) {
    var form = b.closest("form");
    $("input", form).focus();
    $("output", form).value = "Paste the server address into the address field.";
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

  on("click", "[data-folder-add]", function (e, b) {
    var form = b.nextElementSibling;
    form.hidden = !form.hidden;
    b.setAttribute("aria-expanded", String(!form.hidden));
    if (!form.hidden) $("input", form).focus();
  });
  on("submit", "[data-folder-form]", function (e, form) {
    e.preventDefault();
    var input = $("input", form), name = input.value.trim(), tree = form.parentElement;
    if (!name) return;
    var choice = doc.createElement("input"), label = doc.createElement("label");
    choice.type = "radio"; choice.name = tree.dataset.folderTree;
    label.className = "folder"; label.append(choice, name);
    tree.insertBefore(label, form.previousElementSibling);
    choice.checked = true;
    form.reset(); form.hidden = true; $("[data-folder-add]", tree).setAttribute("aria-expanded", "false");
    choice.focus();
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
  on("click", "[data-history-reset]", function (e, b) {
    $(".history-list button", b.closest(".panel-example")).click();
  });
  on("click", "[data-mask-type]", function (e, b) {
    var panel = b.closest(".panel-example"), row = doc.createElement("div"), toggle = doc.createElement("button");
    row.className = "mask-row"; row.textContent = b.dataset.maskType;
    toggle.className = "btn small"; toggle.type = "button"; toggle.dataset.removeMask = "";
    toggle.setAttribute("aria-label", "Remove " + b.dataset.maskType + " mask"); toggle.textContent = "×";
    row.appendChild(toggle); $("[data-mask-list]", panel).appendChild(row); closeMenu(true);
  });
  on("click", "[data-remove-mask]", function (e, b) {
    $("[data-menu]", b.closest(".panel-example")).focus(); b.parentElement.remove();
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
  on("input", "[data-advanced] input", function (e, input) {
    var query = input.value.trim().toLowerCase();
    $$(".demo-accordion", input.closest("[data-advanced]")).forEach(function (section) {
      section.hidden = !section.textContent.toLowerCase().includes(query);
    });
  });
  on("click", "[data-add-module]", function (e, b) {
    var group = b.closest(".demo-accordion"), list = $(".advanced-module-list", group);
    if (!list.textContent) list.textContent = b.dataset.addModule + " (sample entry)";
    b.closest("details").open = false;
    $("output", b.closest("[data-advanced]")).value = "Added " + b.dataset.addModule + ".";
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
