/*
 * Multicut — panel logic. Derived from Podclip (MIT, Podclip contributors);
 * see LICENSE-podclip.txt.
 *
 * Flow:
 *   1. the user picks ANY audio track per speaker and ANY video track per camera
 *   2. each picked audio track is rendered from the timeline (exactly as it
 *      plays) to a mono WAV, cached by track content
 *   3. analyzer.js -> dB curves, algo.js -> camera events
 *   4. host.jsx duplicates the sequence and razors/toggles/deletes only the
 *      picked video tracks
 */

(function () {
  var BUILD = "multicut-1.2.5";
  var cs = (typeof CSInterface !== "undefined") ? new CSInterface() : null;
  var inPremiere = !!(cs && typeof window.__adobe_cep__ !== "undefined");
  var hasNode = typeof require === "function";
  var $ = function (id) { return document.getElementById(id); };
  var SAMPLE_MS = window.MulticutAlgo.SAMPLE_MS;

  // ===================================================================
  // tempo presets (fine tuning is applied on top of these)
  // ===================================================================
  var TEMPOS = {
    fast:   { wideFreq: "high",   minShot: 1.0, maxShot: 0,  cutawayLen: 2.0, silenceWide: 0,   reactions: true,  reactionLen: 1.0, reactionMin: 0.2,
              delayCuts: 0.06, leadIn: 0.04, attack: 0.25, release: 0.35 },
    medium: { wideFreq: "medium", minShot: 2.0, maxShot: 15, cutawayLen: 2.5, silenceWide: 0,   reactions: true,  reactionLen: 1.4, reactionMin: 0.4,
              delayCuts: 0.15, leadIn: 0.04, attack: 0.4,  release: 0.5 },
    slow:   { wideFreq: "low",    minShot: 3.5, maxShot: 25, cutawayLen: 3.0, silenceWide: 4,   reactions: false, reactionLen: 1.5, reactionMin: 0.5,
              delayCuts: 0.3,  leadIn: 0.08, attack: 0.6,  release: 0.8 }
  };
  var TEMPO_KEYS = Object.keys(TEMPOS.fast);

  // ===================================================================
  // i18n
  // ===================================================================
  var LANG = "ru";
  try { LANG = localStorage.getItem("multicutLang") || "ru"; } catch (e) {}
  if (!window.MULTICUT_I18N[LANG]) LANG = "ru";
  function t(key, params) {
    var dict = window.MULTICUT_I18N[LANG] || window.MULTICUT_I18N.ru;
    var s = dict[key];
    if (s === undefined) s = window.MULTICUT_I18N.en[key];
    if (s === undefined) s = key;
    if (params) s = s.replace(/\{(\w+)\}/g, function (m, k) { return params[k] !== undefined ? params[k] : m; });
    return s;
  }
  function applyLanguage() {
    document.documentElement.lang = LANG;
    var nodes = document.querySelectorAll("[data-i18n]");
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t(nodes[i].getAttribute("data-i18n"));
    var ti = document.querySelectorAll("[data-i18n-title]");
    for (var q = 0; q < ti.length; q++) { ti[q].title = t(ti[q].getAttribute("data-i18n-title")); ti[q].setAttribute("aria-label", ti[q].title); }
    var ph = document.querySelectorAll("[data-i18n-ph]");
    for (i = 0; i < ph.length; i++) ph[i].placeholder = t(ph[i].getAttribute("data-i18n-ph"));
    var segBtns = $("langSeg").querySelectorAll("button");
    for (i = 0; i < segBtns.length; i++) segBtns[i].className = segBtns[i].getAttribute("data-lang") === LANG ? "on" : "";
    renderRouting();
    refreshSliderOutputs();
    renderPresetSelect();
    if (typeof renderTempo === "function" && $("manualState")) renderTempo();
    if (lastResult) renderResult(lastResult);
    if (!busy) progressLabel.textContent = t("ready");
  }
  $("langSeg").addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b || !b.getAttribute("data-lang")) return;
    LANG = b.getAttribute("data-lang");
    try { localStorage.setItem("multicutLang", LANG); } catch (err) {}
    applyLanguage();
  });

  // ===================================================================
  // log / progress / toast
  // ===================================================================
  var logEl = $("log"), logCard = $("logCard");
  var progressPanel = $("progressPanel"), progressFill = $("progressFill"), progressLabel = $("progressLabel"), progressPct = $("progressPct");
  var busy = false, lastResult = null;
  function log(msg, kind) {
    var span = document.createElement("span");
    if (kind) span.className = kind;
    span.textContent = "[" + new Date().toLocaleTimeString() + "] " + msg + "\n";
    logEl.appendChild(span);
    logEl.scrollTop = logEl.scrollHeight;
  }
  function setProgress(percent, label) {
    var pct = Math.max(0, Math.min(100, Math.round(percent || 0)));
    progressFill.style.width = pct + "%";
    progressPct.textContent = pct + "%";
    progressLabel.textContent = label || t("working");
    progressPanel.className = "progress-card active";
  }
  function finishProgress(label, kind) {
    setProgress(100, label);
    progressPanel.className = "progress-card active " + (kind || "");
    window.setTimeout(function () {
      progressPanel.className = "progress-card";
      progressFill.style.width = "0%";
      progressLabel.textContent = t("ready");
    }, kind === "err" ? 4000 : 1600);
  }
  function showLog(show) { logCard.className = show ? "card log-card" : "card log-card is-hidden"; $("toggleLog").classList.toggle("on", !!show); if (show) logCard.scrollIntoView({ behavior: "smooth", block: "end" }); }
  $("toggleLog").addEventListener("click", function () { showLog(logCard.className.indexOf("is-hidden") !== -1); });
  $("clearLog").addEventListener("click", function () { logEl.innerHTML = ""; });
  var toastEl = document.createElement("div");
  toastEl.className = "toast";
  document.body.appendChild(toastEl);
  var toastTimer = null;
  function toast(msg, kind) {
    toastEl.textContent = msg;
    toastEl.className = "toast show " + (kind || "");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { toastEl.className = "toast"; }, 2400);
  }
  function fmtTime(sec) {
    sec = Math.max(0, sec);
    var h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = Math.floor(sec % 60);
    var mm = (m < 10 ? "0" : "") + m, ss = (s < 10 ? "0" : "") + s;
    return h ? h + ":" + mm + ":" + ss : m + ":" + ss;
  }

  // ===================================================================
  // sliders + tempo
  // ===================================================================
  var SLIDERS = {
    minShot:     { unit: "sec", dec: 1 },
    maxShot:     { unit: "sec", dec: 0, zeroOff: true },
    cutawayLen:  { unit: "sec", dec: 1 },
    silenceWide: { unit: "sec", dec: 1, zeroOff: true },
    reactionLen: { unit: "sec", dec: 1 },
    reactionMin: { unit: "sec", dec: 2 },
    delayCuts:   { unit: "sec", dec: 2 },
    leadIn:      { unit: "sec", dec: 2 },
    attack:      { unit: "sec", dec: 2 },
    release:     { unit: "sec", dec: 2 },
    dominance:   { unit: "db",  dec: 0 },
    dbThreshold: { unit: "db",  dec: 0 }
  };
  function sliderText(id) {
    var cfg = SLIDERS[id], v = parseFloat($(id).value);
    if (cfg.zeroOff && v === 0) return t("off");
    return v.toFixed(cfg.dec) + " " + t(cfg.unit);
  }
  function paintRange(el) {
    var min = parseFloat(el.min), max = parseFloat(el.max), v = parseFloat(el.value);
    el.style.setProperty("--p", ((v - min) * 100 / (max - min)).toFixed(2) + "%");
  }
  document.addEventListener("input", function (e) { if (e.target.type === "range") paintRange(e.target); });
  function refreshSliderOutputs() {
    var rs = document.querySelectorAll("input[type=range]");
    for (var i = 0; i < rs.length; i++) paintRange(rs[i]);
    for (var id in SLIDERS) $(id + "Out").textContent = sliderText(id);
    $("cutawayLen").parentNode.className = parseFloat($("maxShot").value) > 0 ? "slider" : "slider dim";
    $("reactionLen").parentNode.className = $("reactions").checked ? "slider" : "slider dim";
    $("reactionMin").parentNode.className = $("reactions").checked ? "slider" : "slider dim";
  }

  function readTempoValues() {
    var v = {};
    TEMPO_KEYS.forEach(function (k) {
      if (k === "wideFreq") v[k] = $("wideFreq").value;
      else if (k === "reactions") v[k] = $("reactions").checked;
      else v[k] = parseFloat($(k).value);
    });
    return v;
  }
  function writeTempoValues(v) {
    TEMPO_KEYS.forEach(function (k) {
      if (v[k] === undefined) return;
      if (k === "wideFreq") $("wideFreq").value = v[k];
      else if (k === "reactions") $("reactions").checked = !!v[k];
      else $(k).value = String(v[k]);
    });
    refreshSliderOutputs();
  }
  function matchTempo() {
    var cur = readTempoValues();
    for (var name in TEMPOS) {
      var ok = TEMPO_KEYS.every(function (k) {
        var a = cur[k], b = TEMPOS[name][k];
        return typeof b === "number" ? Math.abs(a - b) < 1e-6 : a === b;
      });
      if (ok) return name;
    }
    return "custom";
  }
  var tempo = "fast";
  function renderTempo() {
    tempo = matchTempo();
    var btns = $("tempoGrid").querySelectorAll(".tempo");
    for (var i = 0; i < btns.length; i++) btns[i].className = "tempo" + (btns[i].getAttribute("data-tempo") === tempo ? " on" : "");
    $("customBadge").className = "custom-badge" + (tempo === "custom" ? " show" : "");
    var names = { fast: "tFast", medium: "tMedium", slow: "tSlow" };
    $("manualState").textContent = tempo === "custom" ? t("manualCustom") : t("manualFrom", { x: t(names[tempo]) });
    $("manualState").className = "manual-state" + (tempo === "custom" ? " custom" : "");
  }
  $("tempoGrid").addEventListener("click", function (e) {
    var b = e.target.closest(".tempo");
    if (!b) return;
    writeTempoValues(TEMPOS[b.getAttribute("data-tempo")]);
    renderTempo(); saveLast();
  });
  $("resetTempo").addEventListener("click", function () {
    var base = TEMPOS[lastNamedTempo] || TEMPOS.fast;
    writeTempoValues(base); renderTempo(); saveLast();
  });
  var lastNamedTempo = "fast";
  Object.keys(SLIDERS).forEach(function (id) {
    $(id).addEventListener("input", function () { refreshSliderOutputs(); onTuningChanged(); });
  });
  $("wideFreq").addEventListener("change", onTuningChanged);
  $("reactions").addEventListener("change", function () { refreshSliderOutputs(); onTuningChanged(); });
  function onTuningChanged() {
    if (tempo !== "custom") lastNamedTempo = tempo;
    renderTempo(); saveLast();
  }
  $("dbThreshold").addEventListener("input", function () {
    var v = parseFloat($("dbThreshold").value);
    speakers.forEach(function (s) { s.thr = v; });
    renderThresholds(); saveLast();
  });
  $("resetThresholds").addEventListener("click", function () {
    var v = parseFloat($("dbThreshold").value);
    speakers.forEach(function (s) { s.thr = v; });
    renderThresholds(); saveLast();
  });
  $("deleteDisabled").addEventListener("change", saveLast);

  // ===================================================================
  // routing model: free choice of tracks
  // ===================================================================
  var idSeq = 0;
  function newId(p) { idSeq++; return p + Date.now().toString(36) + idSeq; }
  var speakers = [];  // { id, track, name, thr }
  var cams = [];      // { id, track, shows: { speakerId: true } }
  var tracks = null;  // { seqName, audio:[{index,name,clips,first}], video:[...] }

  function trackLabel(kind, tr) {
    var prefix = (kind === "audio" ? "A" : "V") + (tr.index + 1);
    var parts = [prefix];
    var def = (kind === "audio" ? "Audio " : "Video ") + (tr.index + 1);
    if (tr.name && tr.name !== def) parts.push(tr.name);
    if (!tr.clips) parts.push("(" + t("empty") + ")");
    else if (tr.first) parts.push(tr.first.length > 28 ? tr.first.slice(0, 26) + "…" : tr.first);
    return parts.join(" · ");
  }
  function trackOptions(kind, selected) {
    var list = tracks ? tracks[kind] : null;
    var html = [];
    html.push('<option value="">' + esc(t("pickTrack")) + "</option>");
    var n = list ? list.length : 16;
    for (var i = 0; i < n; i++) {
      var tr = list ? list[i] : { index: i, name: "", clips: 1, first: "" };
      html.push('<option value="' + tr.index + '"' + (selected === tr.index ? " selected" : "") + ">" + esc(trackLabel(kind, tr)) + "</option>");
    }
    if (selected !== null && selected !== undefined && list && selected >= list.length) {
      html.push('<option value="' + selected + '" selected>' + (kind === "audio" ? "A" : "V") + (selected + 1) + " ?</option>");
    }
    return html.join("");
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function speakerName(s, i) { return s.name || ("A" + ((s.track !== null && s.track !== undefined) ? s.track + 1 : "?")) || ("#" + (i + 1)); }

  function renderRouting() { renderSpeakers(); renderCams(); renderThresholds(); }

  function renderSpeakers() {
    var box = $("speakerList");
    box.innerHTML = "";
    speakers.forEach(function (sp, i) {
      var row = document.createElement("div");
      row.className = "route-row";
      row.innerHTML =
        '<select class="track-pick">' + trackOptions("audio", sp.track) + "</select>" +
        '<input type="text" class="name-input" placeholder="' + esc(t("namePh")) + '" value="' + esc(sp.name || "") + '" />' +
        '<button type="button" class="x" title="' + esc(t("remove")) + '">×</button>';
      row.querySelector("select").addEventListener("change", function () {
        sp.track = this.value === "" ? null : parseInt(this.value, 10);
        renderCams(); renderThresholds(); saveLast();
      });
      row.querySelector("input").addEventListener("input", function () {
        sp.name = this.value.replace(/^\s+|\s+$/g, "");
        renderCams(); renderThresholds(); saveLast();
      });
      row.querySelector(".x").addEventListener("click", function () {
        speakers.splice(i, 1);
        cams.forEach(function (c) { delete c.shows[sp.id]; });
        renderRouting(); saveLast();
      });
      box.appendChild(row);
    });
  }

  function renderCams() {
    var box = $("cameraList");
    box.innerHTML = "";
    cams.forEach(function (cam, i) {
      var row = document.createElement("div");
      row.className = "route-row cam";
      var sel = document.createElement("select");
      sel.className = "track-pick";
      sel.innerHTML = trackOptions("video", cam.track);
      sel.addEventListener("change", function () { cam.track = this.value === "" ? null : parseInt(this.value, 10); saveLast(); });
      var dd = document.createElement("div");
      dd.className = "speaker-select";
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "speaker-select-button";
      var menu = document.createElement("div");
      menu.className = "speaker-select-menu";
      speakers.forEach(function (sp, k) {
        var item = document.createElement("label");
        var input = document.createElement("input");
        input.type = "checkbox";
        input.checked = !!cam.shows[sp.id];
        item.className = input.checked ? "checked" : "";
        input.addEventListener("change", function () {
          if (this.checked) cam.shows[sp.id] = true; else delete cam.shows[sp.id];
          item.className = this.checked ? "checked" : "";
          updateCamButton(btn, cam); saveLast();
        });
        var span = document.createElement("span");
        span.textContent = speakerName(sp, k);
        item.appendChild(input); item.appendChild(span);
        menu.appendChild(item);
      });
      dd.appendChild(btn); dd.appendChild(menu);
      updateCamButton(btn, cam);
      var x = document.createElement("button");
      x.type = "button"; x.className = "x"; x.title = t("remove"); x.textContent = "×";
      x.addEventListener("click", function () { cams.splice(i, 1); renderCams(); saveLast(); });
      row.appendChild(sel); row.appendChild(dd); row.appendChild(x);
      box.appendChild(row);
    });
  }
  function updateCamButton(btn, cam) {
    var who = [];
    speakers.forEach(function (sp, k) { if (cam.shows[sp.id]) who.push(speakerName(sp, k)); });
    btn.textContent = who.length ? who.join(", ") : t("selectSpeakers");
    btn.className = "speaker-select-button" + (who.length ? "" : " empty");
  }

  function renderThresholds() {
    var grid = $("thresholdGrid");
    grid.innerHTML = "";
    var base = parseFloat($("dbThreshold").value);
    speakers.forEach(function (sp, k) {
      if (sp.thr === undefined || sp.thr === null) sp.thr = base;
      var row = document.createElement("label");
      row.className = "slider threshold-row";
      var label = document.createElement("span");
      label.textContent = speakerName(sp, k);
      var input = document.createElement("input");
      input.type = "range"; input.min = "-70"; input.max = "-10"; input.step = "1";
      input.value = String(sp.thr);
      var out = document.createElement("output");
      out.textContent = sp.thr.toFixed(0) + " " + t("db");
      input.addEventListener("input", function () {
        sp.thr = parseFloat(input.value);
        out.textContent = sp.thr.toFixed(0) + " " + t("db");
        saveLast();
      });
      row.appendChild(label); row.appendChild(input); row.appendChild(out);
      grid.appendChild(row);
      paintRange(input);
    });
  }

  $("addSpeaker").addEventListener("click", function () {
    var used = {};
    speakers.forEach(function (s) { if (s.track !== null) used[s.track] = true; });
    var next = null;
    if (tracks) for (var i = 0; i < tracks.audio.length; i++) if (!used[i] && tracks.audio[i].clips) { next = i; break; }
    speakers.push({ id: newId("s"), track: next, name: "", thr: parseFloat($("dbThreshold").value) });
    renderRouting(); saveLast();
    var inputs = $("speakerList").querySelectorAll(".name-input");
    if (inputs.length) inputs[inputs.length - 1].focus();
  });
  $("addCamera").addEventListener("click", function () {
    var used = {};
    cams.forEach(function (c) { if (c.track !== null) used[c.track] = true; });
    var next = null;
    if (tracks) for (var i = 0; i < tracks.video.length; i++) if (!used[i] && tracks.video[i].clips) { next = i; break; }
    cams.push({ id: newId("c"), track: next, shows: {} });
    renderCams(); saveLast();
  });

  // camera "who is in shot" dropdown: raise its card while open
  function closeMenus() {
    var open = document.querySelectorAll(".speaker-select.open");
    for (var i = 0; i < open.length; i++) open[i].className = "speaker-select";
    var raised = document.querySelectorAll(".card.raised");
    for (i = 0; i < raised.length; i++) raised[i].className = raised[i].className.replace(/\s*raised/g, "");
  }
  function openMenu(dd) {
    closeMenus();
    var card = dd.closest(".card");
    if (card) card.className += " raised";
    dd.className = "speaker-select open";
    var menu = dd.querySelector(".speaker-select-menu");
    var r = dd.getBoundingClientRect();
    var below = window.innerHeight - r.bottom;
    var need = Math.min(menu.scrollHeight, 280) + 12;
    if (below < need && r.top > below) dd.className = "speaker-select open up";
  }
  $("cameraList").addEventListener("click", function (e) {
    var btn = e.target.closest(".speaker-select-button");
    if (!btn) return;
    var dd = btn.parentNode;
    if (dd.className.indexOf("open") !== -1) closeMenus(); else openMenu(dd);
  });
  document.addEventListener("mousedown", function (e) { if (!e.target.closest(".speaker-select")) closeMenus(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeMenus(); });
  window.addEventListener("resize", closeMenus);

  // ===================================================================
  // host bridge
  // ===================================================================
  function callHost(fn, timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!inPremiere) return reject(new Error(t("notInPremiere")));
      var settled = false;
      var timer = window.setTimeout(function () { if (settled) return; settled = true; reject(new Error(t("timeout"))); }, timeoutMs || 180000);
      cs.evalScript(fn, function (result) {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (typeof result !== "string") return reject(new Error("Host returned non-string."));
        if (result.indexOf("EvalScript error") === 0) return reject(new Error(result));
        resolve(result);
      });
    });
  }
  function hostJSON(fn, timeoutMs) {
    return callHost(fn, timeoutMs).then(function (json) {
      var r;
      try { r = JSON.parse(json); } catch (e) { throw new Error(t("badHost", { x: json })); }
      if (r && r.ok === false) throw new Error(r.error);
      return r;
    });
  }

  function refreshTracks(quiet) {
    if (!inPremiere) return Promise.resolve(null);
    return hostJSON("MulticutHost.getSequenceInfo()", 30000).then(function (info) {
      function pack(list) {
        return list.map(function (tr) {
          return { index: tr.index, name: tr.name, clips: tr.clips.length, first: tr.clips.length ? tr.clips[0].name : "" };
        });
      }
      tracks = { seqName: info.name, audio: pack(info.audioTracks), video: pack(info.videoTracks) };
      renderRouting();
      if (!quiet) {
        log(t("tracksRead", { name: info.name, a: info.audioTracks.length, v: info.videoTracks.length }), "ok");
        toast(t("tracksRead", { name: info.name, a: info.audioTracks.length, v: info.videoTracks.length }));
      }
      return info;
    }).catch(function (e) {
      if (!quiet) { log(e.message, "err"); toast(e.message, "warn"); }
      return null;
    });
  }
  $("refreshTracks").addEventListener("click", function () { refreshTracks(false); });

  // ===================================================================
  // settings / persistence / presets
  // ===================================================================
  function getSettings() {
    var s = readTempoValues();
    s.dominance = parseFloat($("dominance").value);
    s.dbThreshold = parseFloat($("dbThreshold").value);
    s.speakers = speakers.map(function (sp) { return { id: sp.id, track: sp.track, name: sp.name, thr: sp.thr }; });
    s.cams = cams.map(function (c) { return { id: c.id, track: c.track, shows: JSON.parse(JSON.stringify(c.shows)) }; });
    s.deleteDisabled = $("deleteDisabled").checked;
    return s;
  }
  function applySettings(s) {
    if (!s) return;
    // old format (positional A1..An / V1..Vn) -> explicit tracks
    if (!s.speakers && s.speakerCount) {
      var conv = [];
      for (var i = 1; i <= s.speakerCount; i++) conv.push({ id: "s" + i, track: i - 1, name: (s.speakerNames || {})["A" + i] || "", thr: (s.thresholds || {})["A" + i] });
      var convC = [];
      for (var c = 1; c <= (s.cameraCount || 0); c++) {
        var shows = {};
        for (i = 1; i <= s.speakerCount; i++) if (s.tags && s.tags["V" + c + "_A" + i]) shows["s" + i] = true;
        convC.push({ id: "c" + c, track: c - 1, shows: shows });
      }
      s = JSON.parse(JSON.stringify(s));
      s.speakers = conv; s.cams = convC;
    }
    writeTempoValues(s);
    if (s.dominance !== undefined) $("dominance").value = String(s.dominance);
    if (s.dbThreshold !== undefined) $("dbThreshold").value = String(s.dbThreshold);
    speakers = (s.speakers || []).map(function (sp) { return { id: sp.id || newId("s"), track: sp.track, name: sp.name || "", thr: sp.thr }; });
    cams = (s.cams || []).map(function (c) { return { id: c.id || newId("c"), track: c.track, shows: c.shows || {} }; });
    $("deleteDisabled").checked = !!s.deleteDisabled;
    refreshSliderOutputs();
    renderRouting();
    renderTempo();
  }
  var restoring = false;
  function saveLast() {
    if (restoring) return;
    try { localStorage.setItem("multicutLast", JSON.stringify(getSettings())); } catch (e) {}
  }

  var PRESET_FILE = null;
  if (hasNode) {
    try {
      var os = require("os"), path = require("path"), fs = require("fs");
      var dir = path.join(os.homedir(), "Library", "Application Support", "Multicut");
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      PRESET_FILE = path.join(dir, "presets.json");
      // one-time migration from the pre-release folder
      var legacy = path.join(os.homedir(), "Library", "Application Support", "MQ Switcher", "presets.json");
      if (!fs.existsSync(PRESET_FILE) && fs.existsSync(legacy)) fs.copyFileSync(legacy, PRESET_FILE);
    } catch (e) { PRESET_FILE = null; }
  }
  function loadPresets() {
    try {
      if (PRESET_FILE) {
        var fs = require("fs");
        if (!fs.existsSync(PRESET_FILE)) return {};
        return JSON.parse(fs.readFileSync(PRESET_FILE, "utf8")) || {};
      }
      return JSON.parse(localStorage.getItem("multicutPresets") || "{}");
    } catch (e) { return {}; }
  }
  function storePresets(p) {
    var txt = JSON.stringify(p, null, 2);
    if (PRESET_FILE) require("fs").writeFileSync(PRESET_FILE, txt, "utf8");
    else localStorage.setItem("multicutPresets", txt);
  }
  var currentPreset = "";
  try { currentPreset = localStorage.getItem("multicutCurrentPreset") || ""; } catch (e) {}
  function renderPresetSelect() {
    var presets = loadPresets();
    var sel = $("presetSelect");
    sel.innerHTML = "";
    var none = document.createElement("option");
    none.value = ""; none.textContent = t("presetNone");
    sel.appendChild(none);
    Object.keys(presets).sort(function (a, b) { return a.localeCompare(b); }).forEach(function (name) {
      var o = document.createElement("option");
      o.value = name; o.textContent = name;
      sel.appendChild(o);
    });
    if (!presets[currentPreset]) currentPreset = "";
    sel.value = currentPreset;
    $("presetDelete").disabled = !currentPreset;
  }
  function setCurrentPreset(name) {
    currentPreset = name;
    try { localStorage.setItem("multicutCurrentPreset", name); } catch (e) {}
  }
  $("presetSelect").addEventListener("change", function () {
    var name = this.value;
    setCurrentPreset(name);
    $("presetDelete").disabled = !name;
    if (!name) return;
    var p = loadPresets()[name];
    if (!p) return;
    restoring = true; applySettings(p); restoring = false;
    saveLast();
    $("presetName").value = name;
    toast(t("presetLoaded", { name: name })); log(t("presetLoaded", { name: name }), "ok");
  });
  $("presetSave").addEventListener("click", function () {
    var name = $("presetName").value.replace(/^\s+|\s+$/g, "");
    if (!name) { toast(t("presetNeedName"), "warn"); $("presetName").focus(); return; }
    var presets = loadPresets();
    var existed = !!presets[name];
    presets[name] = getSettings();
    storePresets(presets);
    setCurrentPreset(name);
    renderPresetSelect();
    var msg = existed ? t("presetConfirmOverwrite", { name: name }) : t("presetSaved", { name: name });
    toast(msg); log(msg, "ok");
  });
  $("presetDelete").addEventListener("click", function () {
    var name = currentPreset;
    if (!name) return;
    var presets = loadPresets();
    delete presets[name];
    storePresets(presets);
    setCurrentPreset("");
    $("presetName").value = "";
    renderPresetSelect();
    toast(t("presetDeleted", { name: name })); log(t("presetDeleted", { name: name }), "ok");
  });

  // ===================================================================
  // audio: timeline export + cache
  // ===================================================================
  var WAV_PRESET = ""; // host finds the preset inside the running Premiere
  var SILENT_DB = -80;  // peak below this = the render came out silent
  var memCurves = {};
  function cacheDir() {
    var os = require("os"), fs = require("fs"), path = require("path");
    var d = path.join(os.homedir(), "Library", "Caches", "Multicut");
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
    return d;
  }
  function trackSignature(seqID, track) {
    var parts = [seqID, track.index];
    track.clips.forEach(function (c) {
      parts.push([c.mediaPath, c.name, c.startSec.toFixed(4), c.endSec.toFixed(4), c.inPointSec.toFixed(4)].join("|"));
    });
    return require("crypto").createHash("md5").update(parts.join("\n")).digest("hex");
  }
  $("clearCache").addEventListener("click", function () {
    memCurves = {};
    var n = 0;
    if (hasNode) {
      var fs = require("fs"), path = require("path"), d = cacheDir();
      fs.readdirSync(d).forEach(function (f) { try { fs.unlinkSync(path.join(d, f)); n++; } catch (e) {} });
    }
    toast(t("cacheCleared", { n: n })); log(t("cacheCleared", { n: n }), "ok");
  });
  function curveStats(curve, threshold) {
    var max = -120, sum = 0, count = 0, hot = 0;
    for (var i = 0; i < curve.length; i++) {
      var v = isFinite(curve[i]) ? curve[i] : -120;
      if (v > max) max = v;
      sum += v; count++;
      if (v > threshold) hot++;
    }
    return { max: max, avg: count ? sum / count : -120, hotPct: count ? hot * 100 / count : 0 };
  }
  function loadAnalyzer() {
    if (window.MulticutAnalyzer) return Promise.resolve(window.MulticutAnalyzer);
    return new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = "./analyzer.js?v=m12";
      script.onload = function () { window.MulticutAnalyzer ? resolve(window.MulticutAnalyzer) : reject(new Error("Analyzer API missing")); };
      script.onerror = function () { reject(new Error("Analyzer script could not load")); };
      document.body.appendChild(script);
    });
  }

  // settings -> what algo.js expects (positional A1..An / V1..Vn)
  function toAlgo(st) {
    var a = {};
    for (var k in st) a[k] = st[k];
    a.speakerCount = st.speakers.length;
    a.cameraCount = st.cams.length;
    a.thresholds = {}; a.tags = {}; a.speakerNames = {};
    st.speakers.forEach(function (sp, i) {
      a.thresholds["A" + (i + 1)] = (sp.thr === undefined || sp.thr === null) ? st.dbThreshold : sp.thr;
      a.speakerNames["A" + (i + 1)] = speakerName(sp, i);
    });
    st.cams.forEach(function (c, ci) {
      st.speakers.forEach(function (sp, si) { a.tags["V" + (ci + 1) + "_A" + (si + 1)] = !!c.shows[sp.id]; });
    });
    return a;
  }

  function validate(st, info) {
    if (st.speakers.length < 2 || st.cams.length < 2) throw new Error(t("needSpeakers"));
    var seenA = {}, seenV = {};
    st.speakers.forEach(function (sp, i) {
      var who = speakerName(sp, i);
      if (sp.track === null || sp.track === undefined) throw new Error(t("noTrackFor", { who: who }));
      var tr = "A" + (sp.track + 1);
      if (!info.audioTracks[sp.track]) throw new Error(t("trackMissing", { tr: tr, seq: info.name }));
      if (!info.audioTracks[sp.track].clips.length) throw new Error(t("trackEmpty", { tr: tr }));
      if (seenA[sp.track]) throw new Error(t("dupSpeakerTrack", { tr: tr }));
      seenA[sp.track] = true;
    });
    st.cams.forEach(function (c, i) {
      var tr = "V" + ((c.track === null || c.track === undefined) ? "?" : c.track + 1);
      if (c.track === null || c.track === undefined) throw new Error(t("noTrackFor", { who: t("cameras") + " " + (i + 1) }));
      if (!info.videoTracks[c.track]) throw new Error(t("trackMissing", { tr: tr, seq: info.name }));
      if (!info.videoTracks[c.track].clips.length) throw new Error(t("trackEmpty", { tr: tr }));
      if (seenV[c.track]) throw new Error(t("dupCamTrack", { tr: tr }));
      seenV[c.track] = true;
      var any = false;
      st.speakers.forEach(function (sp) { if (c.shows[sp.id]) any = true; });
      if (!any) throw new Error(t("camNobody", { tr: tr }));
    });
  }

  function analyzeTimeline(st, pBase, pSpan) {
    var info;
    return loadAnalyzer().then(function (analyzer) {
      setProgress(pBase, t("ffmpegCheck"));
      return analyzer.checkFfmpeg();
    }).then(function (chk) {
      if (!chk.ok) throw new Error(chk.error);
      setProgress(pBase + 3, t("locking"));
      return hostJSON("MulticutHost.getSequenceInfo()");
    }).then(function (seqInfo) {
      info = seqInfo;
      if (!info.sequenceID) throw new Error(t("noSeqId"));
      log(t("locked", { name: info.name }), "ok");
      validate(st, info);
      var totalDur = 0;
      info.audioTracks.concat(info.videoTracks).forEach(function (tr) {
        tr.clips.forEach(function (c) { if (c.endSec > totalDur) totalDur = c.endSec; });
      });
      log(t("duration", { x: fmtTime(totalDur) }));
      log(t("analyzing"), "info");
      var curves = {};
      var chain = Promise.resolve();
      st.speakers.forEach(function (sp, i) {
        chain = chain.then(function () {
          var key = "A" + (i + 1);
          var label = speakerName(sp, i);
          var track = info.audioTracks[sp.track];
          var trName = "A" + (sp.track + 1);
          var sig = trackSignature(info.sequenceID, track);
          var wav = require("path").join(cacheDir(), sig + ".wav");
          var fs = require("fs");
          setProgress(pBase + 6 + Math.round((i / st.speakers.length) * pSpan), label + "…");
          // Premiere sometimes renders a track as pure silence. Never trust a
          // silent cached result: drop it and render the track once more.
          function loadCurve(fresh) {
            var getWav, cached = false;
            if (!fresh && memCurves[sig]) { cached = true; log(t("fromCache", { spk: label, tr: trName })); getWav = Promise.resolve(null); }
            else if (!fresh && fs.existsSync(wav) && fs.statSync(wav).size > 1000) { cached = true; log(t("fromCache", { spk: label, tr: trName })); getWav = Promise.resolve(wav); }
            else {
              log(t("exportTrack", { spk: label, tr: trName }));
              getWav = hostJSON("MulticutHost.exportTrackAudio(" + track.index + "," + JSON.stringify(wav) + "," + JSON.stringify(WAV_PRESET) + ")", 900000)
                .then(function (er) { log(t("exported", { spk: label, tr: trName, mb: Math.round(er.size / 1048576) })); return er.path; });
            }
            return getWav.then(function (p) {
              if (!p) return memCurves[sig];
              return window.MulticutAnalyzer.analyzeAudioTrack({ clips: [{ mediaPath: p, startSec: 0, endSec: totalDur, inPointSec: 0 }] }, totalDur, null, null)
                .then(function (curve) { memCurves[sig] = curve; return curve; });
            }).then(function (curve) {
              if (curveStats(curve, 0).max > SILENT_DB) return curve;
              if (cached) {
                log(t("silentCache", { spk: label, tr: trName }), "warn");
                delete memCurves[sig];
                try { fs.unlinkSync(wav); } catch (e) {}
                return loadCurve(true);
              }
              log(t("silentTrack", { spk: label, tr: trName }), "warn");
              delete memCurves[sig];
              try { fs.unlinkSync(wav); } catch (e) {}
              return curve;
            });
          }
          return loadCurve(false).then(function (curve) {
            curves[key] = curve;
            var thr = (sp.thr === undefined || sp.thr === null) ? st.dbThreshold : sp.thr;
            var s2 = curveStats(curve, thr);
            log(t("trackStats", { spk: label, max: s2.max.toFixed(1), avg: s2.avg.toFixed(1), hot: s2.hotPct.toFixed(1) }));
          });
        });
      });
      return chain.then(function () { return { info: info, totalDur: totalDur, curves: curves }; });
    });
  }

  function computeFrom(analysis, st) {
    log(t("computing"), "info");
    var edl = window.MulticutAlgo.decideEdits(analysis.curves, toAlgo(st), analysis.totalDur, null);
    window.__multicutLast = { curves: analysis.curves, st: toAlgo(st), totalDur: analysis.totalDur, edl: edl }; // for debugging
    log(t("cutEvents", { n: Math.max(0, edl.eventCount - 1) }), "ok");
    if (st.reactions) log(t("reactionsLog", { n: edl.stats.reactions }), "ok");
    var used = 0;
    for (var c in edl.stats.perCam) if (edl.stats.perCam[c].sec > 0) used++;
    if (used <= 1) throw new Error(t("oneState"));
    // positional cameras -> real video tracks
    edl.tracks.forEach(function (tr) { tr.videoTrackIndex = st.cams[tr.videoTrackIndex].track; });
    return edl;
  }

  // ===================================================================
  // result card
  // ===================================================================
  function renderResult(res) {
    lastResult = res;
    var st = res.stats;
    $("resultCard").className = "card result-card";
    $("resultMeta").textContent = res.written ? t("resWritten", { name: res.written }) : t("resPreviewOnly");
    var tiles = [
      [String(st.shots), t("resShots")],
      [st.avg.toFixed(1) + " " + t("sec"), t("resAvg")],
      [st.min.toFixed(1) + " " + t("sec"), t("resShortest")],
      [st.max.toFixed(1) + " " + t("sec"), t("resLongest")]
    ];
    $("resultStats").innerHTML = "";
    tiles.forEach(function (tl) {
      var d = document.createElement("div"); d.className = "stat";
      var b = document.createElement("b"); b.textContent = tl[0];
      var sm = document.createElement("small"); sm.textContent = tl[1];
      d.appendChild(b); d.appendChild(sm); $("resultStats").appendChild(d);
    });
    var box = $("resultCams"); box.innerHTML = "";
    res.settings.cams.forEach(function (cam, ci) {
      var pc = st.perCam[ci + 1] || { sec: 0, shots: 0 };
      var share = st.total ? pc.sec * 100 / st.total : 0;
      var who = [];
      res.settings.speakers.forEach(function (sp, k) { if (cam.shows[sp.id]) who.push(speakerName(sp, k)); });
      var row = document.createElement("div"); row.className = "cam-row";
      var lab = document.createElement("span"); lab.className = "cam-name";
      lab.textContent = "V" + (cam.track + 1) + (who.length ? " · " + who.join(", ") : "");
      var bar = document.createElement("div"); bar.className = "cam-bar";
      var fill = document.createElement("i"); fill.style.width = share.toFixed(1) + "%"; bar.appendChild(fill);
      var val = document.createElement("span"); val.className = "cam-val"; val.textContent = share.toFixed(0) + "% · " + pc.shots;
      row.appendChild(lab); row.appendChild(bar); row.appendChild(val);
      box.appendChild(row);
    });
  }

  // ===================================================================
  // actions
  // ===================================================================
  function lock(on) {
    busy = on;
    ["previewEdit", "createEdit", "refreshTracks"].forEach(function (id) { $(id).disabled = on; });
  }
  function guard() {
    if (!inPremiere) { log(t("notInPremiere"), "warn"); showLog(true); toast(t("notInPremiere"), "warn"); return false; }
    if (busy) { toast(t("busy"), "warn"); return false; }
    return true;
  }
  function fail(e) {
    log(e.message, "err"); showLog(true); toast(e.message, "warn");
    finishProgress(t("cutFailed"), "err");
  }

  $("previewEdit").addEventListener("click", function () {
    if (!guard()) return;
    lock(true);
    var st = getSettings();
    log(t("starting", { s: st.speakers.length, c: st.cams.length }), "info");
    analyzeTimeline(st, 4, 80).then(function (analysis) {
      setProgress(92, t("computing"));
      var edl = computeFrom(analysis, st);
      renderResult({ stats: edl.stats, settings: st, written: null });
      finishProgress(t("previewDone"), "ok");
    }).catch(fail).then(function () { lock(false); });
  });

  $("createEdit").addEventListener("click", function () {
    if (!guard()) return;
    lock(true);
    var st = getSettings();
    var edl, buildStart = Date.now();
    log(t("starting", { s: st.speakers.length, c: st.cams.length }), "info");
    analyzeTimeline(st, 3, 50).then(function (analysis) {
      setProgress(58, t("computing"));
      edl = computeFrom(analysis, st);
      edl.sourceSequenceID = analysis.info.sequenceID;
      edl.sourceSequenceName = analysis.info.name;
      log(t("duplicating"), "info");
      setProgress(62, t("duplicating"));
      return callHost("MulticutHost.getSequenceIDs()");
    }).then(function (beforeIDsJSON) {
      return callHost("MulticutHost.duplicateActiveSequence(" + JSON.stringify(edl.sourceSequenceID) + ")").catch(function (e) {
        if (e.message.indexOf("EvalScript error") !== 0) throw e;
        log(t("bridgeReset"), "info");
      }).then(function (json) {
        if (json) { var cl = JSON.parse(json); if (!cl.ok) throw new Error(cl.error); }
        log(t("locating"), "info");
        return new Promise(function (r) { window.setTimeout(r, 500); });
      }).then(function () {
        return hostJSON("MulticutHost.resolveDuplicatedSequence(" + JSON.stringify(beforeIDsJSON) + "," + JSON.stringify(edl.sourceSequenceName) + ")");
      });
    }).then(function (dup) {
      log(t("editingDup", { name: dup.duplicateName }), "ok");
      edl.targetSequenceID = dup.sequenceID;
      edl.targetSequenceName = dup.duplicateName;
      setProgress(66, t("opening"));
      return hostJSON("MulticutHost.getActiveSequenceID()");
    }).then(function (active) {
      if (active.sequenceID === edl.targetSequenceID) return;
      return callHost("MulticutHost.activateSequence(" + JSON.stringify(edl.targetSequenceID) + ")").catch(function (e) {
        if (e.message.indexOf("EvalScript error") !== 0) throw e;
      });
    }).then(function () {
      return hostJSON("MulticutHost.getActiveSequenceID()");
    }).then(function (active) {
      if (active.sequenceID !== edl.targetSequenceID) throw new Error(t("notActivated"));
      log(t("dupActive"), "ok");
      log(t("writing"), "info");
      setProgress(70, t("writing"));
      var payload = { targetSequenceID: edl.targetSequenceID, tracks: edl.tracks, deleteDisabled: !!st.deleteDisabled };
      return hostJSON("MulticutHost.applyEditDecisions(" + JSON.stringify(JSON.stringify(payload)) + ")", 1800000);
    }).then(function (res) {
      log(t("done", { r: res.razored, t: res.toggled }), "ok");
      if (res.deleted !== undefined && res.deleted !== null) log(t("deleted", { n: res.deleted }), "ok");
      if (res.ms) log(t("timing", { a: (res.ms.razor / 1000).toFixed(1), b: (res.ms.toggle / 1000).toFixed(1), c: (res.ms.del / 1000).toFixed(1) }));
      log(t("totalTime", { x: ((Date.now() - buildStart) / 1000).toFixed(0) }), "ok");
      renderResult({ stats: edl.stats, settings: st, written: edl.targetSequenceName });
      finishProgress(t("cutDone"), "ok");
    }).catch(fail).then(function () { lock(false); });
  });

  // ===================================================================
  // startup
  // ===================================================================
  (function restore() {
    var last = null;
    try { last = JSON.parse(localStorage.getItem("multicutLast") || "null"); } catch (e) {}
    if (!last) { try { last = JSON.parse(localStorage.getItem("mqLastSettings") || "null"); } catch (e) {} } // older version
    restoring = true;
    if (last) applySettings(last);
    else {
      writeTempoValues(TEMPOS.fast);
      speakers = [{ id: newId("s"), track: 0, name: "", thr: -50 }, { id: newId("s"), track: 1, name: "", thr: -50 }];
      cams = [{ id: newId("c"), track: 0, shows: {} }, { id: newId("c"), track: 1, shows: {} }];
      cams[0].shows[speakers[0].id] = true; cams[1].shows[speakers[1].id] = true;
    }
    restoring = false;
    if (currentPreset) $("presetName").value = currentPreset;
  })();
  applyLanguage();
  renderTempo();
  if (tempo !== "custom") lastNamedTempo = tempo;

  if (inPremiere) {
    log(t("loaded") + " " + BUILD, "info");
    callHost("MulticutHost.ping()").then(function (r) {
      if (r.replace(/['"]/g, "") === "pong") log(t("bridgeOk"), "ok");
      else log(t("bridgeOdd", { x: r }), "warn");
      return refreshTracks(true);
    }).catch(function (e) { log(e.message, "err"); });
  } else {
    log(t("previewMode"), "warn");
  }

  window.Multicut = { getSettings: getSettings, applySettings: applySettings, toAlgo: toAlgo, decideEdits: window.MulticutAlgo.decideEdits, t: t, TEMPOS: TEMPOS,
    _setTracks: function (tr) { tracks = tr; renderRouting(); },
    _demo: { renderResult: function (r) { renderResult(r); }, setProgress: function (p, l) { setProgress(p, l); }, log: function (m, k) { log(m, k); } } };
})();
