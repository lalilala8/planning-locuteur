/* Planning du locuteur d'anglais — application (aucune dépendance) */
(function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // Configuration et état
  // ---------------------------------------------------------------------------
  const CFG = window.PLANNING_CONFIG || {};
  const REMOTE = String(CFG.firebaseUrl || "").trim().replace(/\/+$/, "");
  const SPACE = String(CFG.espace || "planning-locuteur").replace(/[.#$\[\]\/\s]/g, "-");
  const LS_DATA = "planning-locuteur:data:" + SPACE;
  const LS_NAME = "planning-locuteur:nom";
  const DAY_MS = 86400000;
  const ALL_OPTIONS = CLASSES.concat([UNAVAILABLE]);
  const COLOR = Object.fromEntries(ALL_OPTIONS.map((c) => [c.id, c.color]));

  let state = { settings: null, planning: {} };
  let loaded = false;
  let currentView = "planning";
  let currentPeriod = "P1";
  let settingsDirty = false;

  const $ = (sel, root = document) => root.querySelector(sel);
  const el = (tag, attrs = {}, ...children) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "style" && typeof v === "object") Object.assign(n.style, v);
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "html") n.innerHTML = v;
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return n;
  };
  /** append() en ignorant les enfants null / false */
  const app = (n, ...kids) => n.append(...kids.flat().filter((c) => c !== null && c !== undefined && c !== false));
  const clone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));

  // ---------------------------------------------------------------------------
  // Utilitaires de calcul
  // ---------------------------------------------------------------------------
  const nbJours = (n) => n + (n > 1 ? " jours" : " jour");
  const slotKey = (dayKey, row) => dayKey + "-" + row.start.replace(":", "");

  function fillableCells() {
    const out = [];
    GRID.forEach((row, r) => {
      if (!row.min) return;
      DAYS.forEach((d, c) => {
        if (!(row.closed || []).includes(d.key)) out.push({ key: slotKey(d.key, row), row, r, c, day: d });
      });
    });
    return out;
  }
  const FILLABLE = fillableCells();
  const FILLABLE_KEYS = new Set(FILLABLE.map((f) => f.key));

  function parseDate(s) {
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  }
  function fmtDate(s) {
    const t = parseDate(s);
    if (t === null) return "—";
    const d = new Date(t);
    return String(d.getUTCDate()).padStart(2, "0") + "/" + String(d.getUTCMonth() + 1).padStart(2, "0") + "/" + d.getUTCFullYear();
  }
  function isoOf(t) {
    return new Date(t).toISOString().slice(0, 10);
  }

  /** Durée en minutes -> « 20 h 15 » */
  function fmtDur(min) {
    if (min === null || min === undefined || isNaN(min)) return "—";
    let m = Math.round(min);
    const neg = m < 0;
    m = Math.abs(m);
    const h = Math.floor(m / 60);
    const r = m % 60;
    return (neg ? "−" : "") + h + " h" + (r ? " " + String(r).padStart(2, "0") : "");
  }

  function settings() {
    const s = state.settings || {};
    const periods = {};
    for (const p of PERIOD_IDS) periods[p] = Object.assign({}, DEFAULT_SETTINGS.periods[p], (s.periods || {})[p]);
    return {
      periods,
      holidays: s.holidays || {},
    };
  }

  function excludedDates() {
    const set = new Set();
    for (const h of Object.values(settings().holidays)) if (h && h.exclude && parseDate(h.date) !== null) set.add(h.date);
    return set;
  }

  /** Nombre de lundis, mardis… réels dans la période (jours exclus déduits) — NETWORKDAYS.INTL */
  function periodCalendar(pid) {
    const p = settings().periods[pid];
    const start = parseDate(p.start);
    const end = parseDate(p.end);
    const counts = [0, 0, 0, 0, 0];
    if (start === null || end === null || end < start) return { counts, days: 0, weeks: 0, valid: false };
    const excl = excludedDates();
    for (let t = start; t <= end; t += DAY_MS) {
      const dow = new Date(t).getUTCDay();
      if (dow >= 1 && dow <= 5 && !excl.has(isoOf(t))) counts[dow - 1]++;
    }
    const weeks = Math.round(((end - start) / DAY_MS + 3) / 7);
    return { counts, days: counts.reduce((a, b) => a + b, 0), weeks, valid: true };
  }

  function yearCalendar() {
    const counts = [0, 0, 0, 0, 0];
    let weeks = 0;
    const per = {};
    for (const p of PERIOD_IDS) {
      const c = periodCalendar(p);
      per[p] = c;
      c.counts.forEach((n, i) => (counts[i] += n));
      weeks += c.weeks;
    }
    return { counts, days: counts.reduce((a, b) => a + b, 0), weeks, per };
  }

  /** Classes d'un créneau : « CPA, CPB » -> ["CPA", "CPB"] */
  function classesOf(v) {
    if (!v) return [];
    return [...new Set(String(v).split(",").map((x) => x.trim()).filter((x) => COLOR[x]))];
  }
  const joinClasses = (ids) => ids.join(", ");

  function cellValue(pid, key) {
    const c = ((state.planning || {})[pid] || {})[key];
    if (!c) return null;
    return typeof c === "string" ? { v: c } : c;
  }

  // Changements ponctuels : exceptions/P#/w<N>/<clé> = { v, by, at, motif } ou { retire: true, … }
  function excOf(pid, n) {
    return ((state.exceptions || {})[pid] || {})["w" + n] || {};
  }
  function excCell(pid, n, key) {
    const e = n ? excOf(pid, n)[key] : null;
    return e && typeof e === "object" ? e : null;
  }
  /** Valeur réelle d'un créneau pour la semaine n : changement ponctuel, sinon planning habituel */
  function weekValue(pid, n, key) {
    const e = excCell(pid, n, key);
    if (!e) return cellValue(pid, key);
    return { v: e.retire ? "" : e.v || "", by: e.by, at: e.at, exc: e, base: cellValue(pid, key) };
  }
  const FILLABLE_BY_KEY = new Map(FILLABLE.map((f) => [f.key, f]));
  /** Effet des changements ponctuels d'une semaine sur les minutes de chaque classe (jours sans élèves ignorés) */
  function excEffects(pid, n, into) {
    const res = into || {};
    const w = weeksOf(pid)[n - 1];
    if (!w) return res;
    const add = (v, f, sign) => {
      const ids = classesOf(v).filter((id) => id !== UNAVAILABLE.id);
      for (const id of ids) res[id] = (res[id] || 0) + (sign * f.row.min) / ids.length;
    };
    for (const [key, e] of Object.entries(excOf(pid, n))) {
      const f = FILLABLE_BY_KEY.get(key);
      if (!f || !e || typeof e !== "object") continue;
      const iso = isoOf(w.mon + f.c * DAY_MS);
      if (!inPeriod(iso, pid) || dayOff(iso)) continue;
      // Annulée sans échange (créneau laissé vide) : le temps reste décompté à la classe.
      // Remplacée par une autre classe ou par « Indisponible » (Teva absent) : le temps change de main.
      if (e.retire) continue;
      add((cellValue(pid, key) || {}).v, f, -1);
      add(e.v, f, 1);
    }
    return res;
  }

  /** Minutes par classe (par semaine et sur la période) + créneaux libres */
  function periodTotals(pid, cal) {
    cal = cal || periodCalendar(pid);
    const res = {};
    for (const c of CLASSES) res[c.id] = { week: 0, period: 0 };
    let free = 0;
    for (const f of FILLABLE) {
      const val = cellValue(pid, f.key);
      if (!val || !val.v) {
        free += f.row.min;
        continue;
      }
      // Plusieurs classes sur un même créneau : le temps est partagé à parts égales
      const ids = classesOf(val.v).filter((id) => res[id]);
      for (const id of ids) {
        res[id].week += f.row.min / ids.length;
        res[id].period += (f.row.min * cal.counts[f.c]) / ids.length;
      }
    }
    // Changements « cette semaine seulement »
    const delta = {};
    for (const wk of Object.keys((state.exceptions || {})[pid] || {})) excEffects(pid, +wk.slice(1), delta);
    for (const [id, m] of Object.entries(delta)) if (res[id]) res[id].period = Math.max(0, res[id].period + m);
    return { classes: res, free };
  }

  /** Minutes où Teva est « Indisponible » sur l'année : planning habituel et changements ponctuels
   *  (seulement les vrais jours de classe) */
  function absenceMinutes(yc) {
    const isUnav = (v) => v === UNAVAILABLE.id;
    let m = 0;
    for (const p of PERIOD_IDS) {
      const cnt = yc.per[p].counts;
      for (const f of FILLABLE) if (isUnav((cellValue(p, f.key) || {}).v)) m += f.row.min * cnt[f.c];
      const weeks = weeksOf(p);
      for (const [wk, cells] of Object.entries((state.exceptions || {})[p] || {})) {
        const w = weeks[+wk.slice(1) - 1];
        if (!w) continue;
        for (const [key, e] of Object.entries(cells || {})) {
          const f = FILLABLE_BY_KEY.get(key);
          if (!f || !e || typeof e !== "object") continue;
          const iso = isoOf(w.mon + f.c * DAY_MS);
          if (!inPeriod(iso, p) || dayOff(iso)) continue;
          const baseU = isUnav((cellValue(p, key) || {}).v), excU = !e.retire && isUnav(e.v);
          if (baseU && !excU) m -= f.row.min;
          if (!baseU && excU) m += f.row.min;
        }
      }
    }
    return Math.max(0, m);
  }

  function yearTotals() {
    const yc = yearCalendar();
    // Quota automatique : capacité du locuteur ÷ nombre de classes, arrondi à l'heure inférieure
    let capacity = 0;
    for (const f of FILLABLE) capacity += f.row.min * yc.counts[f.c];
    // Absences de Teva (« Indisponible ») : retirées de sa capacité, le quota est recalculé pour tous
    const absence = absenceMinutes(yc);
    capacity -= absence;
    const quotaMin = Math.floor(capacity / CLASSES.length / 60) * 60;
    const perClass = {};
    for (const c of CLASSES) perClass[c.id] = { byPeriod: {}, total: 0 };
    const byPeriodTotals = {};
    for (const p of PERIOD_IDS) {
      const t = periodTotals(p, yc.per[p]);
      byPeriodTotals[p] = t;
      for (const c of CLASSES) {
        perClass[c.id].byPeriod[p] = t.classes[c.id].period;
        perClass[c.id].total += t.classes[c.id].period;
      }
    }
    for (const c of CLASSES) {
      const pc = perClass[c.id];
      pc.remaining = Math.max(0, quotaMin - pc.total);
      const a = Math.round(pc.total);
      const b = Math.round(quotaMin);
      pc.status = a > b ? "over" : a === b ? "full" : "todo";
      pc.avgWeek = yc.days ? pc.total / (yc.days / 5) : 0; // même base que « Conseillé par semaine »
    }
    return { yc, quotaMin, perClass, byPeriodTotals, capacity, absence };
  }

  const STATUS_LABEL = { over: "Dépassement", full: "Complet", todo: "À compléter" };

  // ---------------------------------------------------------------------------
  // Stockage : Firebase Realtime Database (REST + flux en direct) ou navigateur
  // ---------------------------------------------------------------------------
  function applyAt(path, value) {
    const parts = String(path).split("/").filter(Boolean);
    if (!parts.length) {
      state = value && typeof value === "object" ? value : {};
      return;
    }
    let o = state;
    for (let i = 0; i < parts.length - 1; i++) {
      if (typeof o[parts[i]] !== "object" || o[parts[i]] === null) o[parts[i]] = {};
      o = o[parts[i]];
    }
    const last = parts[parts.length - 1];
    if (value === null || value === undefined) delete o[last];
    else o[last] = value;
  }

  function seedData() {
    const p1 = {};
    for (const [k, v] of Object.entries(SEED_P1)) p1[k] = { v, by: "Fichier Excel", at: Date.now() };
    return { settings: clone(DEFAULT_SETTINGS), planning: { P1: p1 } };
  }

  function normalize() {
    if (!state || typeof state !== "object") state = {};
    if (!state.planning || typeof state.planning !== "object") state.planning = {};
  }

  let pendingWrites = 0;
  async function write(updates) {
    for (const [k, v] of Object.entries(updates)) applyAt(k, clone(v));
    normalize();
    renderAll();
    if (!REMOTE) {
      try {
        localStorage.setItem(LS_DATA, JSON.stringify(state));
      } catch (e) {
        toast("Impossible d'enregistrer dans ce navigateur.");
      }
      return;
    }
    pendingWrites++;
    setSync("saving");
    try {
      const r = await fetch(`${REMOTE}/${SPACE}.json`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      if (!r.ok) throw new Error("HTTP " + r.status);
      pendingWrites--;
      if (!pendingWrites) setSync("ok");
      if (Object.keys(updates).some((k) => /^(planning|exceptions)(\/|$)/.test(k))) reveillerVeilleur();
    } catch (e) {
      pendingWrites--;
      setSync("error", "Échec de l'enregistrement");
      toast("⚠️ La modification n'a pas pu être enregistrée. Vérifiez votre connexion puis réessayez.");
    }
  }

  /** Un créneau a peut-être été libéré : on prévient tout de suite le veilleur (Netlify) pour envoyer les notifications */
  let veilleurMinuteur = null;
  function reveillerVeilleur() {
    const url = String(CFG.veilleurUrl || "").trim();
    if (!url) return;
    clearTimeout(veilleurMinuteur);
    veilleurMinuteur = setTimeout(() => fetch(url, { method: "POST", mode: "no-cors", keepalive: true }).catch(() => {}), 1500);
  }

  async function putRoot(data) {
    state = clone(data);
    normalize();
    renderAll();
    if (!REMOTE) {
      localStorage.setItem(LS_DATA, JSON.stringify(state));
      return;
    }
    await fetch(`${REMOTE}/${SPACE}.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  }

  function startLocal() {
    $("#local-banner").hidden = false;
    setSync("local");
    let data = null;
    try {
      data = JSON.parse(localStorage.getItem(LS_DATA) || "null");
    } catch (e) {}
    loaded = true;
    if (!data) putRoot(seedData());
    else {
      state = data;
      normalize();
      renderAll();
    }
    window.addEventListener("storage", (e) => {
      if (e.key === LS_DATA && e.newValue) {
        state = JSON.parse(e.newValue);
        normalize();
        renderAll();
      }
    });
  }

  let premiereDonnee = false;
  function startRemote() {
    setSync("connecting");
    let seeded = false;
    const es = new EventSource(`${REMOTE}/${SPACE}.json`);
    es.addEventListener("put", (e) => {
      const { path, data } = JSON.parse(e.data);
      if (path === "/") {
        loaded = true;
        if (data === null && !seeded) {
          seeded = true;
          putRoot(seedData());
          return;
        }
        state = data || {};
        if (!premiereDonnee) { premiereDonnee = true; jourAligne = null; alignToday(); setTimeout(majCloche, 0); if (lienLibre) defilerVersLien(); }
      } else applyAt(path, data);
      normalize();
      if (!pendingWrites) setSync("ok");
      renderAll();
    });
    es.addEventListener("patch", (e) => {
      const { path, data } = JSON.parse(e.data);
      for (const [k, v] of Object.entries(data || {})) applyAt(path.replace(/\/$/, "") + "/" + k, v);
      normalize();
      renderAll();
    });
    es.addEventListener("cancel", () => setSync("error", "Accès refusé par la base (règles Firebase)"));
    es.addEventListener("auth_revoked", () => setSync("error", "Accès refusé"));
    es.onerror = () => {
      if (es.readyState !== EventSource.OPEN) setSync("offline");
    };
  }

  // ---------------------------------------------------------------------------
  // Interface : barre du haut
  // ---------------------------------------------------------------------------
  function setSync(kind, msg) {
    const s = $("#sync");
    const labels = {
      local: "Mode local",
      connecting: "Connexion…",
      ok: "Synchronisé",
      saving: "Enregistrement…",
      offline: "Hors ligne, reconnexion…",
      error: msg || "Erreur",
    };
    s.textContent = labels[kind] || kind;
    s.className = "sync " + kind;
  }

  let toastTimer;
  function toast(msg, opts = {}) {
    const t = $("#toast");
    t.innerHTML = "";
    t.append(el("span", {}, msg));
    if (opts.action)
      t.append(
        el("button", {
          type: "button",
          class: "toast-action",
          onclick: () => {
            clearTimeout(toastTimer);
            t.hidden = true;
            opts.onAction();
          },
        }, opts.action)
      );
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), opts.duration || 4000);
  }

  // Fenêtre de confirmation renforcée : il faut taper un mot pour valider
  function confirmDanger({ title, text, word, ok }) {
    return new Promise((resolve) => {
      const d = $("#danger-dialog");
      const input = $("#danger-input");
      const btn = $("#danger-ok");
      $("#danger-title").textContent = title;
      $("#danger-text").textContent = text;
      $("#danger-word").textContent = word;
      btn.textContent = ok;
      btn.disabled = true;
      input.value = "";
      const matches = () => input.value.trim().toUpperCase() === word;
      input.oninput = () => (btn.disabled = !matches());
      input.onkeydown = (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        if (matches()) d.close("ok");
      };
      d.onclose = () => resolve(d.returnValue === "ok" && matches());
      d.returnValue = "";
      d.showModal();
      input.focus();
    });
  }
  const UNDO_MS = 30000;
  const filledCount = (cells) => Object.values(cells || {}).filter((v) => v && (typeof v === "string" || v.v)).length;

  const myName = () => localStorage.getItem(LS_NAME) || "";
  function updateWho() {
    $("#who").textContent = "Vous : " + (myName() || "—");
  }
  function askName() {
    const d = $("#name-dialog");
    $("#name-input").value = myName();
    d.showModal();
  }
  $("#name-dialog").addEventListener("close", () => {
    const v = $("#name-input").value.trim();
    if (v) localStorage.setItem(LS_NAME, v);
    updateWho();
  });
  $("#who").addEventListener("click", askName);

  // Onglets
  function showView(view) {
    currentView = view;
    if (typeof closeSeancePanel === "function") closeSeancePanel();
    document.body.classList.toggle("vue-journee", view === "journee");
    document.querySelectorAll(".tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === view);
      b.setAttribute("aria-current", b.dataset.view === view ? "page" : "false");
    });
    document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== "view-" + view));
    history.replaceState(null, "", "#" + view + (view === "planning" ? "/" + currentPeriod : ""));
    renderAll();
  }
  document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));

  // ---------------------------------------------------------------------------
  // Vue Planning
  // ---------------------------------------------------------------------------
  function swatch(id) {
    return el("span", { class: "swatch", style: { background: COLOR[id] || "#fff" } });
  }
  function textColorFor(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.6 ? "#1d2433" : "#ffffff";
  }

  function renderPeriodTabs() {
    const wrap = $("#period-tabs");
    wrap.innerHTML = "";
    const s = settings();
    for (const p of PERIOD_IDS) {
      const per = s.periods[p];
      wrap.append(
        el(
          "button",
          { class: "period-tab" + (p === currentPeriod ? " active" : ""), type: "button", onclick: () => selectPeriod(p) },
          el("strong", {}, "Période " + p.slice(1)),
          el("span", {}, fmtDate(per.start) + " → " + fmtDate(per.end))
        )
      );
    }
    const cal = periodCalendar(currentPeriod);
    $("#period-info").textContent =
      `Période ${currentPeriod.slice(1)} — planning hebdomadaire du locuteur d'anglais · ` +
      `${cal.weeks} semaines de classe · ${cal.days} jours de classe (jours fériés déduits). ` +
      `Choisissez une classe dans chaque créneau blanc.`;
    $("#btn-copy").disabled = currentPeriod === "P1";
  }

  function selectPeriod(p) {
    currentPeriod = p;
    currentWeek = defaultWeek(p);
    closePicker();
    history.replaceState(null, "", "#planning/" + p);
    renderPlanning();
  }

  let printMode = false;
  window.addEventListener("beforeprint", () => { printMode = true; renderGrid(); });
  window.addEventListener("afterprint", () => { printMode = false; renderGrid(); });
  function renderGrid() {
    const table = $("#grid");
    const cal = periodCalendar(currentPeriod);
    const wd = printMode ? weekDays().map((d) => ({ ...d, off: null })) : weekDays();
    table.innerHTML = "";
    table.append(
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { class: "col-time" }, "Horaire"),
          el("th", { class: "col-min" }, "Min"),
          DAYS.map((d, i) =>
            el("th", { class: wd[i].off ? "off" : "", title: wd[i].motif || "" }, d.label, el("span", { class: "days-count" }, `(${nbJours(cal.counts[i])})`),
              wd[i].off ? el("span", { class: "jour-off" }, wd[i].off) : null))
        )
      )
    );
    const tbody = el("tbody");
    GRID.forEach((row, r) => {
      const tr = el("tr", { class: row.pause ? "pause-row" : "" });
      tr.append(el("td", { class: "col-time" }, row.start + " – " + row.end));
      if (row.pause) {
        tr.append(el("td", { class: "col-min" }), el("td", { class: "pause", colspan: 5 }, row.pause));
      } else {
        tr.append(el("td", { class: "col-min" }, row.min));
        DAYS.forEach((d, c) => {
          if ((row.closed || []).includes(d.key)) {
            tr.append(el("td", { class: "closed", "aria-hidden": "true" }));
            return;
          }
          const key = slotKey(d.key, row);
          if (wd[c].off) {
            tr.append(el("td", { class: "slot off", "data-key": key, "data-r": r, "data-c": c, title: `${d.label} : ${wd[c].motif || wd[c].off}` }));
            return;
          }
          const val = weekValue(currentPeriod, currentWeek, key);
          const v = val && val.v;
          const exc = val && val.exc;
          const retire = exc && exc.retire;
          const shown = retire ? (val.base || {}).v || "" : v;
          const ids = classesOf(shown);
          const multi = ids.length > 1;
          const color = retire ? null : ids.length ? COLOR[ids[0]] : v ? "#eee" : null;
          let style = color ? { background: color, color: textColorFor(color) } : null;
          if (multi && !retire) {
            const step = 100 / ids.length;
            const stops = ids.map((id, i) => `${COLOR[id]} ${i * step}% ${(i + 1) * step}%`).join(", ");
            style = { background: `linear-gradient(90deg, ${stops})`, color: "var(--encre)" };
          }
          let title = `${d.label} ${row.start} – ${row.end}`;
          if (exc) {
            const base = ((val.base || {}).v) || "";
            title += retire ? ` : ${base} annulée cette semaine sans échange (temps décompté quand même)` : ` : ${multi ? ids.join(" + ") : v} cette semaine seulement` + (base ? ` (habituellement ${base})` : "");
            if (exc.motif) title += `\nMotif : ${exc.motif}`;
            if (exc.by) title += `\nModifié par ${exc.by}`;
          } else if (v) {
            title += ` : ${multi ? ids.join(" + ") : v}`;
            if (multi) title += `\nTemps partagé : ${String(Math.round((row.min / ids.length) * 10) / 10).replace(".", ",")} min par classe`;
            if (val.by || val.at) {
              title += "\nRempli" + (val.by ? " par " + val.by : "");
              if (val.at) title += " le " + new Date(val.at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
            }
          }
          const td = el(
            "td",
            {
              class: "slot" + (v ? " filled" : "") + (multi ? " multi" : "") + (exc ? " exc" + (retire ? " retire" : "") + (excFirst(key, r, c) ? " exc-first" : "") : "") + (v === UNAVAILABLE.id ? " unavailable" : "") + (selection.has(key) ? " selected" : "") + (wd[c].off ? " off" : "") + (lienCases.has(key) ? " lien-libre" : ""),
              "data-key": key,
              "data-r": r,
              "data-c": c,
              title,
              tabindex: 0,
              style,
            },
            multi ? ids.join(" + ") : shown || ""
          );
          tr.append(td);
        });
      }
      tbody.append(tr);
    });
    table.append(tbody);
  }

  /** Première case d'une suite de cases changées (pour l'étiquette « cette semaine ») */
  function excFirst(key, r, c) {
    const e = excCell(currentPeriod, currentWeek, key);
    const prev = GRID[r - 1];
    if (!prev || !prev.min || (prev.closed || []).includes(DAYS[c].key)) return true;
    const pe = excCell(currentPeriod, currentWeek, slotKey(DAYS[c].key, prev));
    return !pe || !!pe.retire !== !!e.retire || (pe.v || "") !== (e.v || "");
  }

  // Mini-jauge du quota annuel utilisé (récapitulatif de la période)
  function miniJauge(done, quota, status, title) {
    const pct = quota ? Math.round((done / quota) * 100) : 0;
    return el("div", { class: "mini-jauge " + status, title },
      el("div", { class: "mj" }, el("i", { style: { width: Math.min(100, pct) + "%" } })),
      el("b", {}, pct + " %"));
  }

  function renderRecap() {
    const yt = yearTotals();
    const t = yt.byPeriodTotals[currentPeriod];
    const table = $("#recap");
    table.innerHTML = "";
    table.append(el("thead", {}, el("tr", {}, el("th", {}, "Classe"), el("th", {}, "Par semaine"), el("th", {}, "Sur la période"), el("th", {}, "Quota utilisé"))));
    const tb = el("tbody");
    let totW = 0, totP = 0;
    for (const c of CLASSES) {
      const x = t.classes[c.id];
      totW += x.week;
      totP += x.period;
      const pc = yt.perClass[c.id];
      tb.append(
        el(
          "tr",
          {},
          el("td", {}, swatch(c.id), c.id),
          el("td", { class: "num" }, fmtDur(x.week)),
          el("td", { class: "num" }, fmtDur(x.period)),
          el("td", {}, miniJauge(pc.total, yt.quotaMin, pc.status,
            `${c.id} : ${fmtDur(pc.total)} programmées sur ${fmtDur(yt.quotaMin)}` +
            (pc.status === "over" ? ` (dépassé de ${fmtDur(pc.total - yt.quotaMin)})` : ` · reste ${fmtDur(pc.remaining)}`)))
        )
      );
    }
    const totYear = CLASSES.reduce((a, c) => a + yt.perClass[c.id].total, 0);
    const besoin = CLASSES.length * yt.quotaMin;
    tb.append(el("tr", { class: "total" }, el("td", {}, "Total"), el("td", { class: "num" }, fmtDur(totW)), el("td", { class: "num" }, fmtDur(totP)),
      el("td", {}, miniJauge(totYear, besoin, totYear > besoin ? "over" : "todo", `Toutes classes : ${fmtDur(totYear)} programmées sur ${fmtDur(besoin)}`))));
    tb.append(el("tr", { class: "free" }, el("td", {}, "Créneaux encore libres"), el("td", { class: "num" }, fmtDur(t.free) + " / sem."), el("td"), el("td")));
    table.append(tb);
  }

  function renderPlanning() {
    renderPeriodTabs();
    renderWeekSel();
    renderExcBanner();
    renderLienBandeau();
    renderGrid();
    renderRecap();
  }

  // Sélection de créneaux (clic, cliquer-glisser, Maj + clic)
  let selection = new Set();
  let anchor = null;
  let dragging = false;
  let lastPointerType = null;

  function cellsInRect(a, b) {
    const r0 = Math.min(a.r, b.r), r1 = Math.max(a.r, b.r);
    const c0 = Math.min(a.c, b.c), c1 = Math.max(a.c, b.c);
    const off = weekDays().map((d) => !!d.off);
    return FILLABLE.filter((f) => f.r >= r0 && f.r <= r1 && f.c >= c0 && f.c <= c1 && !off[f.c]).map((f) => f.key);
  }
  function posOf(td) {
    return { r: +td.dataset.r, c: +td.dataset.c, key: td.dataset.key };
  }
  function paintSelection() {
    document.querySelectorAll("#grid td.slot").forEach((td) => td.classList.toggle("selected", selection.has(td.dataset.key)));
  }

  const grid = $("#grid");
  const activeSlot = (e) => { const td = e.target.closest("td.slot"); return td && !td.classList.contains("off") ? td : null; };
  grid.addEventListener("pointerdown", (e) => {
    const td = activeSlot(e);
    lastPointerType = e.pointerType;
    if (!td || e.button !== 0) return;
    if (e.pointerType === "mouse") {
      e.preventDefault();
      const p = posOf(td);
      if (e.shiftKey && anchor) selection = new Set(cellsInRect(anchor, p));
      else {
        anchor = p;
        selection = new Set([p.key]);
      }
      dragging = true;
      closePicker(true);
      paintSelection();
    }
  });
  grid.addEventListener("pointerover", (e) => {
    if (!dragging) return;
    const td = activeSlot(e);
    if (!td) return;
    selection = new Set(cellsInRect(anchor, posOf(td)));
    paintSelection();
  });
  document.addEventListener("pointerup", (e) => {
    if (dragging) {
      dragging = false;
      if (selection.size) openCell(lastSelectedCell(e));
    }
  });
  // Écrans tactiles : un appui = un créneau
  grid.addEventListener("click", (e) => {
    const td = activeSlot(e);
    if (!td || lastPointerType === "mouse") return;
    const p = posOf(td);
    anchor = p;
    selection = new Set([p.key]);
    paintSelection();
    openCell(td);
  });
  grid.addEventListener("keydown", (e) => {
    const td = activeSlot(e);
    if (!td || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    const p = posOf(td);
    anchor = p;
    selection = new Set([p.key]);
    paintSelection();
    openCell(td);
  });

  function lastSelectedCell(e) {
    const td = e && e.target && e.target.closest && e.target.closest("td.slot:not(.off)");
    if (td && selection.has(td.dataset.key)) return td;
    const keys = [...selection];
    return grid.querySelector(`td[data-key="${keys[keys.length - 1]}"]`);
  }

  // Sélecteur de classe
  const picker = $("#picker");
  function openPicker(td) {
    if (!td) return;
    // Créneau libre annoncé par une notification : un toucher prend tout le bloc
    if (selection.size === 1 && lienCases.has(td.dataset.key)) { selection = new Set(lienCases); paintSelection(); }
    const yt = yearTotals();
    const keys = [...selection];
    const cells = FILLABLE.filter((f) => selection.has(f.key));
    const minutes = cells.reduce((a, f) => a + f.row.min, 0);
    let head;
    if (cells.length === 1) {
      const f = cells[0];
      head = `${f.day.label} ${f.row.start} – ${f.row.end}`;
    } else {
      const days = [...new Set(cells.map((f) => f.day.label))];
      head = `${cells.length} créneaux · ${fmtDur(minutes)} / semaine · ${days.join(", ")}`;
    }
    $("#picker-head").textContent = head;
    // Pour quand ? Toute la période, ou cette semaine seulement
    const wk = weeksOf(currentPeriod)[currentWeek - 1];
    $("#pk-quand").hidden = !wk;
    if (wk) {
      $("#pk-tout small").textContent = `les ${weeksOf(currentPeriod).length} semaines`;
      $("#pk-sem small").textContent = `sem. ${currentWeek} · ${fmtCourt(wk.mon)} → ${fmtCourt(wk.fri)}`;
    }
    const excKeys = keys.map((k) => excCell(currentPeriod, currentWeek, k)).filter(Boolean);
    setScope(wk && excKeys.length ? "semaine" : "periode");
    const motifs = [...new Set(excKeys.map((e) => e.motif || ""))];
    $("#pk-motif").value = motifs.length === 1 ? motifs[0] : "";
    const current = keys.length === 1 ? (weekValue(currentPeriod, currentWeek, keys[0]) || {}).v : null;
    const currentIds = classesOf(current);
    multiMode = currentIds.length > 1;
    picked = new Set(multiMode ? currentIds : []);
    pickerYear = yt;
    pickerCurrent = current;
    renderPickerGrid();
    picker.hidden = false;
    pickerAnchor = td;
    placePicker();
    const first = $("#picker-grid").querySelector("button");
    if (first && !matchMedia("(pointer: coarse)").matches) first.focus({ preventScroll: true });
  }
  let pickerScope = "periode";
  function setScope(sc) {
    pickerScope = sc;
    $("#pk-tout").classList.toggle("on", sc === "periode");
    $("#pk-sem").classList.toggle("on", sc === "semaine");
    $("#pk-tout").setAttribute("aria-pressed", String(sc === "periode"));
    $("#pk-sem").setAttribute("aria-pressed", String(sc === "semaine"));
    $("#pk-motif-l").hidden = sc !== "semaine";
    placePicker();
  }
  $("#pk-tout").addEventListener("click", () => setScope("periode"));
  $("#pk-sem").addEventListener("click", () => setScope("semaine"));
  let pickerAnchor = null;
  function placePicker() {
    if (picker.hidden || !pickerAnchor) return;
    const rect = pickerAnchor.getBoundingClientRect();
    const pw = picker.offsetWidth, ph = picker.offsetHeight;
    let left = rect.right + 8;
    if (left + pw > window.innerWidth - 8) left = rect.left - pw - 8;
    if (left < 8) left = Math.max(8, (window.innerWidth - pw) / 2);
    let top = rect.top;
    if (top + ph > window.innerHeight - 8) top = window.innerHeight - ph - 8;
    if (top < 8) top = 8;
    picker.style.left = left + "px";
    picker.style.top = top + "px";
  }
  let multiMode = false;
  let picked = new Set();
  let pickerYear = null;
  let pickerCurrent = null;

  function renderPickerGrid() {
    const g = $("#picker-grid");
    g.innerHTML = "";
    $("#picker-multi").checked = multiMode;
    $("#picker-ok").hidden = !multiMode;
    $("#picker-hint").hidden = !multiMode;
    for (const c of ALL_OPTIONS) {
      const pc = pickerYear.perClass[c.id];
      const on = multiMode ? picked.has(c.id) : pickerCurrent === c.id;
      g.append(
        el(
          "button",
          {
            type: "button",
            class: "pick" + (on ? (multiMode ? " picked" : " current") : ""),
            "aria-pressed": multiMode ? String(on) : null,
            style: { background: c.color, color: textColorFor(c.color) },
            onclick: () => {
              if (!multiMode) return assign(c.id);
              if (c.id === UNAVAILABLE.id) picked = new Set(picked.has(c.id) ? [] : [c.id]);
              else {
                picked.delete(UNAVAILABLE.id);
                picked.has(c.id) ? picked.delete(c.id) : picked.add(c.id);
              }
              renderPickerGrid();
            },
          },
          el("strong", {}, c.id),
          pc ? el("small", {}, pc.status === "over" ? "dépassé" : pc.status === "full" ? "complet" : "reste " + fmtDur(pc.remaining)) : el("small", {}, "pas de cours")
        )
      );
    }
    const ok = $("#picker-ok");
    const n = [...picked].filter((id) => id !== UNAVAILABLE.id).length;
    ok.textContent = "Valider";
    ok.title = n > 1 ? `${n} classes : temps partagé à parts égales` : "";
    placePicker();
  }
  $("#picker-multi").addEventListener("change", (e) => {
    multiMode = e.target.checked;
    const ids = classesOf(pickerCurrent);
    picked = new Set(multiMode ? ids : []);
    renderPickerGrid();
  });
  $("#picker-ok").addEventListener("click", () => {
    const ids = ALL_OPTIONS.map((c) => c.id).filter((id) => picked.has(id));
    assign(ids.length ? joinClasses(ids) : null);
  });

  function closePicker(keepSelection) {
    picker.hidden = true;
    if (!keepSelection) {
      selection = new Set();
      paintSelection();
    }
  }
  function assign(value) {
    const updates = {};
    const by = myName() || "Anonyme", at = Date.now();
    const semaine = pickerScope === "semaine" && !!weeksOf(currentPeriod)[currentWeek - 1];
    const motif = $("#pk-motif").value.trim().slice(0, 80);
    for (const key of selection) {
      if (!FILLABLE_KEYS.has(key)) continue;
      const excPath = `exceptions/${currentPeriod}/w${currentWeek}/${key}`;
      if (semaine) {
        const base = (cellValue(currentPeriod, key) || {}).v || "";
        const e = value ? { v: value, by, at } : { retire: true, by, at };
        if (motif) e.motif = motif;
        updates[excPath] = (value || "") === base ? null : e;
      } else {
        updates[`planning/${currentPeriod}/${key}`] = value ? { v: value, by, at } : null;
        if (excCell(currentPeriod, currentWeek, key)) updates[excPath] = null;
      }
    }
    closePicker();
    write(updates);
    if (semaine) toast(`Changement enregistré pour la semaine ${currentWeek} seulement.`);
  }
  $("#picker-clear").addEventListener("click", () => assign(null));
  $("#picker-cancel").addEventListener("click", () => closePicker());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !picker.hidden) closePicker();
  });
  document.addEventListener("pointerdown", (e) => {
    if (!picker.hidden && !picker.contains(e.target) && !e.target.closest("td.slot")) closePicker();
  });
  // (le clavier de l'iPad peut redimensionner la fenêtre pendant la saisie du motif)
  window.addEventListener("resize", () => { if (!picker.contains(document.activeElement)) closePicker(); });

  // Barre d'outils
  $("#btn-copy").addEventListener("click", async () => {
    const idx = PERIOD_IDS.indexOf(currentPeriod);
    if (idx < 1) return;
    const prev = PERIOD_IDS[idx - 1];
    const pid = currentPeriod;
    const before = clone((state.planning || {})[pid]) || null;
    const beforeExc = clone((state.exceptions || {})[pid]) || null;
    const n = filledCount(before);
    if (n) {
      const ok = await confirmDanger({
        title: `Remplacer la période ${idx + 1} ?`,
        text: `Ses ${n} créneaux remplis seront remplacés par le planning de la période ${idx}, pour toute l'équipe. Vous pourrez annuler pendant 30 secondes.`,
        word: "REMPLACER",
        ok: "Remplacer",
      });
      if (!ok) return;
    }
    const src = (state.planning || {})[prev] || {};
    const copy = {};
    for (const [k, v] of Object.entries(src)) {
      const val = typeof v === "string" ? { v } : v;
      if (val && val.v && FILLABLE_KEYS.has(k)) copy[k] = { v: val.v, by: (myName() || "Anonyme") + " (copie " + prev + ")", at: Date.now() };
    }
    write({ ["planning/" + pid]: Object.keys(copy).length ? copy : null, ["exceptions/" + pid]: null });
    toast(`Période ${idx} copiée dans la période ${idx + 1}.`, {
      action: "Annuler",
      duration: UNDO_MS,
      onAction: () => {
        write({ ["planning/" + pid]: before, ["exceptions/" + pid]: beforeExc });
        toast(`Période ${idx + 1} rétablie comme avant.`);
      },
    });
  });
  $("#btn-clear").addEventListener("click", async () => {
    const pid = currentPeriod;
    const num = pid.slice(1);
    const before = clone((state.planning || {})[pid]) || null;
    const beforeExc = clone((state.exceptions || {})[pid]) || null;
    const n = filledCount(before);
    if (!n && !beforeExc) return toast(`La période ${num} est déjà vide.`);
    const ok = await confirmDanger({
      title: `Vider la période ${num} ?`,
      text: `Les ${n} créneaux remplis${beforeExc ? " et les changements ponctuels" : ""} seront effacés pour toute l'équipe. Vous pourrez annuler pendant 30 secondes.`,
      word: "VIDER",
      ok: "Vider la période",
    });
    if (!ok) return;
    write({ ["planning/" + pid]: null, ["exceptions/" + pid]: null });
    toast(`Période ${num} vidée (${n} créneaux effacés).`, {
      action: "Annuler",
      duration: UNDO_MS,
      onAction: () => {
        write({ ["planning/" + pid]: before, ["exceptions/" + pid]: beforeExc });
        toast(`Période ${num} rétablie.`);
      },
    });
  });
  $("#btn-print").addEventListener("click", () => {
    finCahier();
    if (currentView !== "planning") showView("planning");
    window.print();
  });

  // ---------------------------------------------------------------------------
  // Vue Décompte
  // ---------------------------------------------------------------------------
  function renderDecompte() {
    const yt = yearTotals();
    const s = settings();
    const totalProg = CLASSES.reduce((a, c) => a + yt.perClass[c.id].total, 0);
    const besoin = CLASSES.length * yt.quotaMin;
    const pct = besoin ? Math.round((totalProg / besoin) * 100) : 0;
    // Chiffres clés : un bandeau en 4 colonnes [valeur, libellé, info-bulle, jauge éventuelle]
    const kpis = [
      [fmtDur(yt.quotaMin), "Quota par classe", "Quota annuel par classe, calculé automatiquement (onglet Calendrier)"],
      [pct + " %", `Avancement : ${fmtDur(totalProg)} sur ${fmtDur(besoin)}`, `Heures déjà programmées pour les ${CLASSES.length} classes, sur le besoin total (${CLASSES.length} × quota)`,
        el("div", { class: "jauge", role: "progressbar", "aria-label": "Avancement de l'année", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": pct }, el("i", { style: { width: Math.min(100, pct) + "%" } }))],
      [fmtDur(yt.capacity), "Capacité de Teva sur l'année", "Total de tous les créneaux du locuteur sur l'année, jours sans classe" + (yt.absence ? ` et absences de Teva (${fmtDur(yt.absence)})` : "") + " déduits"],
      [fmtDur(yt.yc.days ? yt.quotaMin / (yt.yc.days / 5) : 0), "Conseillé par semaine et par classe", "Temps à prévoir chaque semaine pour atteindre le quota, jours sans classe déduits"],
    ];
    const k = $("#kpis");
    k.innerHTML = "";
    for (const [value, label, title, jauge] of kpis) k.append(el("div", { class: "kpi", title }, el("div", { class: "kpi-value" }, value), jauge || [], el("div", { class: "kpi-label" }, label)));

    const table = $("#decompte");
    table.innerHTML = "";
    table.append(
      el(
        "thead",
        {},
        el("tr", {}, el("th", {}, "Classe"), el("th", { class: "col-prog" }, "Programmé"), el("th", {}, "Reste"), el("th", {}, "État"), el("th", {}, "Moy. / semaine"), PERIOD_IDS.map((p) => el("th", {}, p)))
      )
    );
    const tb = el("tbody");
    const tot = { total: 0, remaining: 0, avg: 0, per: Object.fromEntries(PERIOD_IDS.map((p) => [p, 0])) };
    for (const c of CLASSES) {
      const pc = yt.perClass[c.id];
      tot.total += pc.total;
      tot.remaining += pc.remaining;
      tot.avg += pc.avgWeek;
      PERIOD_IDS.forEach((p) => (tot.per[p] += pc.byPeriod[p]));
      const pct = yt.quotaMin ? Math.min(100, (pc.total / yt.quotaMin) * 100) : 0;
      tb.append(
        el(
          "tr",
          {},
          el("td", {}, swatch(c.id), c.id),
          el("td", { class: "col-prog" }, el("div", { class: "prog" }, el("span", { class: "num" }, fmtDur(pc.total)), el("div", { class: "bar" }, el("div", { class: "fill " + pc.status, style: { width: pct + "%" } })), el("span", { class: "pct " + pc.status }, (yt.quotaMin ? Math.round((pc.total / yt.quotaMin) * 100) : 0) + " %"))),
          el("td", { class: "num" }, fmtDur(pc.remaining)),
          el("td", {}, el("span", { class: "badge " + pc.status }, STATUS_LABEL[pc.status])),
          el("td", { class: "num" }, fmtDur(pc.avgWeek)),
          PERIOD_IDS.map((p) => el("td", { class: "num muted-zero" + (pc.byPeriod[p] ? "" : " zero") }, fmtDur(pc.byPeriod[p])))
        )
      );
    }
    tb.append(
      el(
        "tr",
        { class: "total" },
        el("td", {}, "Total"),
        el("td", { class: "num col-prog" }, fmtDur(tot.total)),
        el("td", { class: "num" }, fmtDur(tot.remaining)),
        el("td"),
        el("td", { class: "num" }, fmtDur(tot.avg)),
        PERIOD_IDS.map((p) => el("td", { class: "num" }, fmtDur(tot.per[p])))
      )
    );
    table.append(tb);
  }

  // ---------------------------------------------------------------------------
  // Vue Calendrier et paramètres
  // ---------------------------------------------------------------------------
  function renderSettings() {
    const view = $("#view-calendrier");
    if (view.contains(document.activeElement) && document.activeElement.matches("input")) {
      settingsDirty = true;
      return;
    }
    settingsDirty = false;
    const s = settings();
    const yc = yearCalendar();
    const yt = yearTotals();
    $("#quota").textContent = fmtDur(yt.quotaMin);
    $("#quota-calc").textContent =
      "Calculé automatiquement : " +
      (yt.absence ? `${fmtDur(yt.capacity + yt.absence)} de créneaux − ${fmtDur(yt.absence)} d'absence de Teva (« Indisponible ») = ` : "") +
      `${fmtDur(yt.capacity)} de capacité du locuteur ÷ ${CLASSES.length} classes = ${fmtDur(yt.capacity / CLASSES.length)}, ` +
      "arrondi à l'heure inférieure. Il se met à jour tout seul dès que les périodes, les jours sans classe ou les absences de Teva changent.";

    const pt = $("#periods");
    pt.innerHTML = "";
    pt.append(
      el(
        "thead",
        {},
        el("tr", {}, el("th", {}, "Période"), el("th", {}, "Début"), el("th", {}, "Fin"), DAYS.map((d) => el("th", { class: "num" }, d.plural)), el("th", { class: "num" }, "Jours de classe"), el("th", { class: "num" }, "Semaines"))
      )
    );
    const tb = el("tbody");
    for (const p of PERIOD_IDS) {
      const c = yc.per[p];
      const dateInput = (field) =>
        el("input", {
          type: "date",
          value: s.periods[p][field],
          onchange: (e) => write({ [`settings/periods/${p}/${field}`]: e.target.value }),
        });
      tb.append(
        el("tr", {}, el("td", {}, el("strong", {}, p)), el("td", {}, dateInput("start")), el("td", {}, dateInput("end")), c.counts.map((n) => el("td", { class: "num" }, n)), el("td", { class: "num" }, c.days), el("td", { class: "num" }, c.weeks))
      );
    }
    tb.append(el("tr", { class: "total" }, el("td", {}, "Total"), el("td"), el("td"), yc.counts.map((n) => el("td", { class: "num" }, n)), el("td", { class: "num" }, yc.days), el("td", { class: "num" }, yc.weeks)));
    pt.append(tb);

    const ht = $("#holidays");
    ht.innerHTML = "";
    ht.append(el("thead", {}, el("tr", {}, el("th", {}, "Date"), el("th", {}, "Jour"), el("th", { class: "wide" }, "Motif"), el("th", {}, "Exclure ?"), el("th"))));
    const hb = el("tbody");
    const entries = Object.entries(s.holidays).filter(([, h]) => h);
    entries.sort((a, b) => (a[1].date || "9999").localeCompare(b[1].date || "9999"));
    for (const [id, h] of entries) {
      const t = parseDate(h.date);
      const dow = t !== null ? new Date(t).toLocaleDateString("fr-FR", { weekday: "long", timeZone: "UTC" }) : "";
      hb.append(
        el(
          "tr",
          { class: h.exclude ? "" : "not-excluded" },
          el("td", {}, el("input", { type: "date", value: h.date || "", onchange: (e) => write({ [`settings/holidays/${id}/date`]: e.target.value }) })),
          el("td", { class: "muted" }, dow),
          el("td", { class: "wide" }, el("input", { type: "text", value: h.label || "", placeholder: "Motif", onchange: (e) => write({ [`settings/holidays/${id}/label`]: e.target.value }) })),
          el("td", { class: "center" }, el("input", { type: "checkbox", checked: !!h.exclude, onchange: (e) => write({ [`settings/holidays/${id}/exclude`]: e.target.checked }) })),
          el(
            "td",
            {},
            el(
              "button",
              {
                type: "button",
                class: "btn ghost small",
                title: "Supprimer cette ligne",
                onclick: () => {
                  if (confirm("Supprimer ce jour de la liste ?")) write({ [`settings/holidays/${id}`]: null });
                },
              },
              "Supprimer"
            )
          )
        )
      );
    }
    ht.append(hb);
  }
  $("#view-calendrier").addEventListener("focusout", () => {
    setTimeout(() => {
      if (settingsDirty) renderSettings();
    }, 0);
  });
  $("#btn-add-holiday").addEventListener("click", () => {
    const id = "h" + Date.now().toString(36);
    write({ [`settings/holidays/${id}`]: { date: "", label: "", exclude: true } });
  });

  // ---------------------------------------------------------------------------
  // Semaines, séances et suivi (onglets « Séances » et « Ma journée »)
  // ---------------------------------------------------------------------------
  const LS_CLASSE = "planning-locuteur:classe";
  const WEEK_MS = 7 * DAY_MS;
  const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
  const JOURS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
  const SEANCE_FIELDS = ["domaine", "theme", "modalites", "vocab", "deroule", "materiel", "liens"];
  // Domaines d'enseignement : programmes de l'école primaire de Nouvelle-Calédonie (DENC, 2021), sans le français.
  // [discipline, [sous-domaines]] : la valeur enregistrée est « Discipline » ou « Discipline · sous-domaine ».
  const EFCK = "Éléments fondamentaux de la culture kanak et ouverture aux cultures de NC";
  const DOMAINES = {
    2: [
      ["Langues vivantes (anglais)", []],
      ["Mathématiques", ["Nombres et calculs", "Grandeurs et mesures", "Espace et géométrie"]],
      ["Questionner le monde", ["Le vivant, la matière et les objets", "L'espace et le temps", "Les organisations du monde"]],
      ["Enseignement moral et civique", []],
      [EFCK, []],
      ["Éducation physique et sportive", []],
      ["Enseignements artistiques", ["Arts plastiques", "Éducation musicale"]],
    ],
    3: [
      ["Langues vivantes (anglais)", []],
      ["Mathématiques", ["Nombres et calculs", "Grandeurs et mesures", "Espace et géométrie"]],
      ["Sciences et technologie", ["Matière, mouvement, énergie, information", "Le vivant, sa diversité et les fonctions qui le caractérisent", "Matériaux et objets techniques", "La planète Terre, les êtres vivants dans leur environnement"]],
      ["Histoire et géographie", ["Histoire", "Géographie"]],
      ["Enseignement moral et civique", []],
      [EFCK, []],
      ["Éducation physique et sportive", []],
      ["Enseignements artistiques", ["Arts plastiques", "Éducation musicale", "Histoire des arts"]],
    ],
  };
  /** CP, CE1, CE2 : cycle 2 ; CM1, CM2 : cycle 3 */
  const cycleOf = (id) => (/^(CP|CE)/.test(String(id)) ? 2 : 3);
  // Modalités d'intervention (plusieurs choix possibles) : code enregistré -> libellé affiché
  const MODALITES = [
    ["tandem", "Enseignement en tandem"],
    ["assiste", "L'un enseigne, l'autre assiste"],
    ["aide", "Aide conjointe aux élèves"],
    ["observe", "L'un anime, l'autre observe"],
    ["ateliers", "Enseignement en ateliers"],
    ["groupes", "Prise en charge de groupes différenciés"],
    ["parallele", "Enseignement parallèle"],
  ];
  // Une clé Firebase ne peut pas contenir « / » (CM1/CM2)
  const classKey = (id) => String(id).replace(/[\/.#$\[\]]/g, "-");
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  function todayIso() {
    const d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  /** « lundi 1er mars » (année en option) */
  function fmtJour(t, withYear) {
    const d = new Date(t);
    const n = d.getUTCDate();
    return JOURS[d.getUTCDay()] + " " + (n === 1 ? "1er" : n) + " " + MOIS[d.getUTCMonth()] + (withYear ? " " + d.getUTCFullYear() : "");
  }
  const fmtCourt = (t) => { const d = new Date(t); return String(d.getUTCDate()).padStart(2, "0") + "/" + String(d.getUTCMonth() + 1).padStart(2, "0"); };

  /** Semaines d'une période : [{ n, mon, fri }] (timestamps UTC) */
  function weeksOf(pid) {
    const p = settings().periods[pid];
    const start = parseDate(p.start), end = parseDate(p.end);
    if (start === null || end === null || end < start) return [];
    const mon0 = start - ((new Date(start).getUTCDay() + 6) % 7) * DAY_MS;
    const out = [];
    for (let t = mon0, n = 1; t <= end; t += WEEK_MS, n++) out.push({ n, mon: t, fri: t + 4 * DAY_MS });
    return out;
  }
  /** Période et semaine d'une date « AAAA-MM-JJ » */
  function weekOfDate(iso) {
    const t = parseDate(iso);
    if (t === null) return null;
    const s = settings();
    for (const pid of PERIOD_IDS) {
      const start = parseDate(s.periods[pid].start), end = parseDate(s.periods[pid].end);
      if (start === null || end === null || t < start || t > end) continue;
      const mon0 = start - ((new Date(start).getUTCDay() + 6) % 7) * DAY_MS;
      return { pid, n: Math.floor((t - mon0) / WEEK_MS) + 1 };
    }
    return null;
  }
  /** Semaine à afficher pour une date : le week-end, la semaine suivante ; pendant les vacances, la
   *  semaine 1 de la période qui suit ; après la dernière période, sa dernière semaine. */
  function targetWeek(iso) {
    let t = parseDate(iso);
    if (t === null) return { pid: PERIOD_IDS[0], n: 1 };
    const dow = new Date(t).getUTCDay();
    if (dow === 6) t += 2 * DAY_MS;
    if (dow === 0) t += DAY_MS;
    const w = weekOfDate(isoOf(t));
    if (w) return w;
    const s = settings();
    for (const pid of PERIOD_IDS) if (parseDate(s.periods[pid].start) > t) return { pid, n: 1 };
    const last = PERIOD_IDS[PERIOD_IDS.length - 1];
    return { pid: last, n: Math.max(1, weeksOf(last).length) };
  }
  function defaultWeek(pid) {
    const w = targetWeek(todayIso());
    return w.pid === pid ? w.n : 1;
  }

  // --- Se caler sur aujourd'hui (à l'ouverture, et au retour sur le site un autre jour) ---
  let jourAligne = null; // jour sur lequel la vue est calée
  let periodeDuLien = null; // période demandée dans le lien (#planning/P3), respectée à l'ouverture
  let semaineDuLien = null; // semaine demandée (#planning/P1/4/jeu-1000, lien d'une notification)
  function alignToday() {
    const today = todayIso();
    if (jourAligne === today) return false;
    const ouverture = jourAligne === null;
    jourAligne = today;
    const t = targetWeek(today);
    if (ouverture && periodeDuLien) {
      currentPeriod = periodeDuLien;
      currentWeek = semaineDuLien && semaineDuLien <= weeksOf(currentPeriod).length ? semaineDuLien : defaultWeek(currentPeriod);
    } else {
      currentPeriod = t.pid;
      currentWeek = t.n;
      if (!ouverture && currentView === "planning") history.replaceState(null, "", "#planning/" + currentPeriod);
    }
    mjDate = null;
    mjSel = null;
    sePeriod = null;
    seOpen = null;
    return true;
  }
  function verifierJour() {
    if (todayIso() === jourAligne || !picker.hidden || !$("#seance-panel").hidden || isTyping(document.body)) return;
    if (alignToday()) renderAll();
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) verifierJour(); });
  window.addEventListener("focus", verifierJour);
  window.addEventListener("pageshow", verifierJour);
  setInterval(verifierJour, 60 * 1000);
  /** Motif d'un jour sans classe (ou null) */
  function dayOff(iso) {
    for (const h of Object.values(settings().holidays)) if (h && h.exclude && h.date === iso) return h.label || "Pas de classe";
    return null;
  }
  function inPeriod(iso, pid) {
    const p = settings().periods[pid], t = parseDate(iso);
    return t !== null && t >= parseDate(p.start) && t <= parseDate(p.end);
  }

  function seanceOf(clsId, pid, n) {
    return (((state.seances || {})[classKey(clsId)] || {})[pid] || {})["w" + n] || null;
  }
  const liensOf = (s) => Object.values((s && s.liens) || {}).filter((l) => l && (l.u || l.t));
  const modCodes = (s) => Object.values((s && s.modalites) || {});
  /** Libellés des modalités cochées, dans l'ordre de la liste */
  const modalitesOf = (s) => { const v = modCodes(s); return MODALITES.filter(([k]) => v.includes(k)).map(([, l]) => l); };
  const seanceFilled = (s) => !!(s && (s.domaine || s.theme || s.vocab || s.deroule || s.materiel || liensOf(s).length || modalitesOf(s).length));
  const progOf = (clsId, pid) => ((state.progs || {})[classKey(clsId)] || {})[pid] || "";

  // --- Plusieurs séances dans la même semaine (ex. lundi anglais, jeudi QLM) -------
  // La séance 1 est à la racine de seances/<classe>/<P>/w<N> ; les suivantes dans …/autres/<id>.
  // Chacune peut porter « creneaux » : les débuts des créneaux de la semaine qu'elle concerne (ex. "jeu-1330").
  const creneauxOf = (s) => Object.values((s && s.creneaux) || {}).filter(Boolean);
  function seancesSemaine(clsId, pid, n) {
    const root = seanceOf(clsId, pid, n) || {};
    const base = `seances/${classKey(clsId)}/${pid}/w${n}`;
    const out = [{ id: "", s: root, path: base }];
    for (const id of Object.keys(root.autres || {}).sort())
      if (root.autres[id] && typeof root.autres[id] === "object") out.push({ id, s: root.autres[id], path: `${base}/autres/${id}` });
    return out;
  }
  /** Séance qui correspond à un créneau (clés des quarts d'heure du bloc) */
  function seancePour(clsId, pid, n, keys) {
    const all = seancesSemaine(clsId, pid, n);
    if (all.length === 1) return all[0].s;
    // Créneau choisi dans une séance, sinon il revient à la séance 1
    const k = keys || [];
    const exp = all.find((x) => creneauxOf(x.s).some((c) => k.includes(c)));
    return (exp || all[0]).s;
  }
  const semaineRemplie = (clsId, pid, n) => seancesSemaine(clsId, pid, n).some((x) => seanceFilled(x.s));
  const titreSeance = (s) => (s && (s.theme || s.domaine)) || "";
  /** Créneaux d'une classe dans une semaine (jours de classe seulement) */
  function blocsClasse(clsId, pid, n) {
    const wk = weeksOf(pid)[n - 1];
    if (!wk) return [];
    const out = [];
    DAYS.forEach((d, c) => {
      const iso = isoOf(wk.mon + c * DAY_MS);
      if (!inPeriod(iso, pid) || dayOff(iso)) return;
      let cur = null;
      for (const row of GRID) {
        if (row.pause || !row.min || (row.closed || []).includes(d.key)) { cur = null; continue; }
        const key = slotKey(d.key, row);
        const v = (weekValue(pid, n, key) || {}).v;
        if (!classesOf(v).includes(clsId)) { cur = null; continue; }
        if (cur && cur.v === v) { cur.end = row.end; cur.keys.push(key); continue; }
        cur = { v, c, jour: d.label, start: row.start, end: row.end, keys: [key] };
        out.push(cur);
      }
    });
    return out;
  }

  function safeUrl(u) {
    u = String(u || "").trim();
    if (!u) return "";
    if (!/^https?:\/\//i.test(u)) u = "https://" + u;
    try {
      const x = new URL(u);
      return x.protocol === "http:" || x.protocol === "https:" ? x.href : "";
    } catch (e) {
      return "";
    }
  }
  function lienEl(label, url, extraClass) {
    const href = safeUrl(url);
    if (!href) return null;
    return el("a", { class: "lien" + (extraClass ? " " + extraClass : ""), href, target: "_blank", rel: "noopener" }, label);
  }
  function lienLabel(l) {
    if (l.t) return l.t;
    try { return new URL(safeUrl(l.u)).hostname.replace(/^www\./, ""); } catch (e) { return "Lien"; }
  }
  function progButtons(ids, pid, cls) {
    const out = [];
    for (const id of ids) {
      const a = lienEl(`📎 Programmation P${pid.slice(1)}` + (ids.length > 1 ? ` · ${id}` : "") + " (PDF)", progOf(id, pid), cls || "btn-lien");
      if (a) out.push(a);
    }
    return out;
  }
  function bandStyle(ids) {
    if (ids.length <= 1) return { background: COLOR[ids[0]] || "#eee" };
    const step = 100 / ids.length;
    return { background: `linear-gradient(90deg, ${ids.map((id, i) => `${COLOR[id]} ${i * step}% ${(i + 1) * step}%`).join(", ")})` };
  }

  /** Contenu d'une fiche de séance (lecture) */
  /** « red, blue, I am… (emotions, age) » -> 3 étiquettes : on ne coupe pas à l'intérieur des parenthèses */
  function splitVocab(txt) {
    const out = [];
    let cur = "", depth = 0;
    for (const ch of String(txt)) {
      if (ch === "(" || ch === "[") depth++;
      else if ((ch === ")" || ch === "]") && depth) depth--;
      if (!depth && (ch === "," || ch === ";" || ch === "\n")) { out.push(cur); cur = ""; continue; }
      cur += ch;
    }
    out.push(cur);
    return out.map((x) => x.trim().replace(/[.]$/, "")).filter(Boolean);
  }
  function seanceView(clsId, pid, n, keys) {
    const s = seancePour(clsId, pid, n, keys);
    const wrap = el("div", { class: "seance" });
    if (!seanceFilled(s)) {
      app(wrap, 
        el("p", { class: "seance-vide" }, `La séance de la semaine ${n} n'est pas encore remplie pour ${clsId}.`),
        el("button", { class: "btn small", type: "button", onclick: () => goSeances(clsId, pid, n) }, "Remplir la séance")
      );
      return wrap;
    }
    const bloc = (titre, ...contenu) => app(wrap, el("div", { class: "bloc" }, el("h4", {}, titre), ...contenu));
    if (s.domaine) bloc("Domaine d'enseignement", el("p", { class: "domaine" }, s.domaine));
    if (s.theme) bloc("Thème / objectif", el("p", { class: "theme" }, s.theme));
    const mods = modalitesOf(s);
    if (mods.length) bloc("Modalités d'intervention", el("div", { class: "voc mods" }, mods.map((x) => el("span", {}, x))));
    if (s.vocab) bloc("Vocabulaire ou structures", el("div", { class: "voc" }, splitVocab(s.vocab).map((x) => el("span", {}, x))));
    if (s.deroule) bloc("Déroulé", el("ol", {}, s.deroule.split(/\n+/).map((x) => x.replace(/^\s*(\d+[.)]|[-•*])\s*/, "").trim()).filter(Boolean).map((x) => el("li", {}, x))));
    if (s.materiel) bloc("Matériel", el("p", {}, s.materiel));
    const liens = liensOf(s).map((l) => lienEl("🔗 " + lienLabel(l), l.u)).filter(Boolean);
    if (liens.length) bloc("Liens", el("div", { class: "liens" }, liens));
    return wrap;
  }

  function goSeances(clsId, pid, n) {
    seClasse = clsId;
    localStorage.setItem(LS_CLASSE, clsId);
    sePeriod = pid;
    seOpen = new Set([n]);
    seScrollTo = n;
    closeSeancePanel();
    showView("seances");
  }

  /** Re-rendu différé quand on tape dans un champ (évite de perdre la saisie) */
  const dirtyViews = new Set();
  function isTyping(view) {
    const a = document.activeElement;
    return view.contains(a) && a.matches("input[type=text], input[type=url], input:not([type]), textarea");
  }
  // Pendant un appui (souris ou doigt), on ne redessine pas : sinon le bouton visé
  // disparaît sous le doigt quand le champ quitté s'enregistre, et le clic est perdu.
  let pressing = false;
  document.addEventListener("pointerdown", () => { pressing = true; }, true);
  const relache = () => setTimeout(() => {
    pressing = false;
    if ([...dirtyViews].some((id) => !isTyping($("#" + id)))) renderAll();
  }, 0);
  document.addEventListener("pointerup", relache, true);
  document.addEventListener("pointercancel", relache, true);
  function guardRender(viewId, fn) {
    const view = $("#" + viewId);
    if (pressing || isTyping(view)) return dirtyViews.add(viewId);
    dirtyViews.delete(viewId);
    fn();
  }
  ["view-seances", "view-journee"].forEach((id) =>
    $("#" + id).addEventListener("focusout", () =>
      setTimeout(() => {
        if (dirtyViews.has(id) && !isTyping($("#" + id))) renderAll();
      }, 0)
    )
  );

  // --- Planning : choix de la semaine et panneau de séance --------------------
  let currentWeek = 1;
  /** « · changements ponctuels : sem. 3, 5 » */
  function excWeeksInfo() {
    const ws = Object.keys((state.exceptions || {})[currentPeriod] || {}).map((k) => +k.slice(1)).filter((n) => excGroups(currentPeriod, n).length).sort((a, b) => a - b);
    if (!ws.length) return null;
    return el("span", { class: "ws-exc" }, " · ✏️ changements ponctuels : ",
      ws.flatMap((n, i) => [i ? ", " : "", el("button", { type: "button", class: "ws-exc-lien", onclick: () => { currentWeek = n; renderPlanning(); } }, "sem. " + n)]));
  }
  function renderWeekSel() {
    const box = $("#week-sel");
    box.innerHTML = "";
    const weeks = weeksOf(currentPeriod);
    if (!weeks.length) return;
    currentWeek = Math.min(Math.max(1, currentWeek), weeks.length);
    const w = weeks[currentWeek - 1];
    const today = targetWeek(todayIso());
    const auj = weekOfDate(todayIso());
    const enCours = auj && today.pid === auj.pid && today.n === auj.n;
    app(box, 
      el("button", { class: "ws-arr", type: "button", "aria-label": "Semaine précédente", disabled: currentWeek <= 1, onclick: () => { currentWeek--; renderPlanning(); } }, "‹"),
      el("div", { class: "ws-lbl" }, el("b", {}, `Semaine ${currentWeek}`), el("span", {}, ` du ${fmtJour(w.mon)} au ${fmtJour(w.fri, true)}`)),
      el("button", { class: "ws-arr", type: "button", "aria-label": "Semaine suivante", disabled: currentWeek >= weeks.length, onclick: () => { currentWeek++; renderPlanning(); } }, "›"),
      today.pid !== currentPeriod || today.n !== currentWeek
        ? el("button", { class: "btn small", type: "button", onclick: () => { currentPeriod = today.pid; currentWeek = today.n; history.replaceState(null, "", "#planning/" + currentPeriod); showView("planning"); } }, enCours ? "Cette semaine" : "Semaine à venir")
        : null,
      el("span", { class: "ws-info" }, `Période ${currentPeriod.slice(1)} · semaines 1 à ${weeks.length}`, excWeeksInfo())
    );
  }
  /** Changements ponctuels d'une semaine, regroupés en blocs (même jour, cases qui se suivent, même changement) */
  function excGroups(pid, n) {
    const ex = excOf(pid, n);
    const w = weeksOf(pid)[n - 1];
    const out = [];
    DAYS.forEach((d, c) => {
      let cur = null;
      for (const row of GRID) {
        const key = row.min && !(row.closed || []).includes(d.key) ? slotKey(d.key, row) : null;
        const e = key && ex[key] && typeof ex[key] === "object" ? ex[key] : null;
        if (!e) { cur = null; continue; }
        const base = (cellValue(pid, key) || {}).v || "";
        const sig = [e.retire ? "" : e.v, base, e.motif || "", e.by || ""].join("|");
        if (cur && cur.sig === sig) { cur.end = row.end; cur.keys.push(key); continue; }
        const iso = w ? isoOf(w.mon + c * DAY_MS) : null;
        cur = { sig, c, day: d.label, iso, start: row.start, end: row.end, keys: [key], v: e.retire ? "" : e.v, retire: !!e.retire, base, motif: e.motif || "", by: e.by || "",
          off: iso && (!inPeriod(iso, pid) || dayOff(iso)) };
        out.push(cur);
      }
    });
    return out;
  }
  const excTexte = (g) =>
    g.retire ? `${g.base || "Créneau"} annulée sans échange (temps décompté quand même)`
    : g.v === UNAVAILABLE.id ? `${g.base ? g.base + " : " : ""}Teva indisponible (retiré de sa capacité)`
    : g.base ? `${g.v} à la place de ${g.base}` : `${g.v} ajoutée`;

  function renderExcBanner() {
    const box = $("#exc-bandeau");
    box.innerHTML = "";
    const groups = excGroups(currentPeriod, currentWeek);
    $("#week-sel").classList.toggle("a-exc", groups.length > 0);
    box.hidden = !groups.length;
    if (!groups.length) return;
    const pid = currentPeriod, n = currentWeek;
    const eff = excEffects(pid, n);
    const effList = CLASSES.filter((c) => Math.round(eff[c.id] || 0)).map((c) => {
      const m = Math.round(eff[c.id]);
      return el("span", { class: m > 0 ? "p" : "m" }, `${c.id} ${m > 0 ? "+" : "−"}${Math.abs(m) < 60 ? Math.abs(m) + " min" : fmtDur(Math.abs(m))}`);
    });
    // Effet sur la capacité de Teva (absences « Indisponible »)
    let cap = 0;
    for (const g of groups) {
      if (g.off) continue;
      const min = g.keys.reduce((a, k) => a + FILLABLE_BY_KEY.get(k).row.min, 0);
      const baseU = g.base === UNAVAILABLE.id, excU = !g.retire && g.v === UNAVAILABLE.id;
      if (excU && !baseU) cap -= min;
      if (baseU && !excU) cap += min;
    }
    if (cap) effList.push(el("span", { class: cap > 0 ? "p" : "m" }, `capacité de Teva ${cap > 0 ? "+" : "−"}${Math.abs(cap) < 60 ? Math.abs(cap) + " min" : fmtDur(Math.abs(cap))}`));
    const effEl = el("div", { class: "eff" }, effList.length ? "Effet sur le décompte : " : "Aucun effet sur le décompte.");
    effList.forEach((x, i) => app(effEl, i ? " · " : null, x));
    const ul = el("ul");
    for (const g of groups) {
      app(ul, el("li", {},
        `${g.day} ${g.start} – ${g.end} : `, el("b", {}, excTexte(g)),
        g.motif || g.by ? el("i", {}, ` (${[g.motif, g.by].filter(Boolean).join(" — ")})`) : null,
        g.off ? el("i", { class: "exc-off" }, " · jour sans élèves, sans effet") : null,
        el("button", { class: "exc-annule", type: "button", title: "Rétablir le planning habituel pour ce créneau", onclick: () => {
          const up = {};
          for (const k of g.keys) up[`exceptions/${pid}/w${n}/${k}`] = null;
          write(up);
          toast("Créneau rétabli comme d'habitude.");
        } }, "Annuler")));
    }
    app(box,
      el("span", { class: "ico", "aria-hidden": "true" }, "✏️"),
      el("div", { class: "tx" }, el("b", {}, `Semaine ${n} : ${groups.length} changement${groups.length > 1 ? "s" : ""} pour cette semaine seulement`), ul, effEl),
      el("button", { class: "btn small", type: "button", onclick: () => {
        const before = clone(excOf(pid, n));
        write({ [`exceptions/${pid}/w${n}`]: null });
        toast(`Semaine ${n} : planning habituel rétabli.`, { action: "Annuler", duration: UNDO_MS, onAction: () => write({ [`exceptions/${pid}/w${n}`]: before }) });
      } }, "Revenir au planning habituel"));
  }

  /** Jours de la semaine choisie : { iso, off } pour chaque jour du lundi au vendredi */
  function weekDays() {
    const w = weeksOf(currentPeriod)[currentWeek - 1];
    return DAYS.map((d, i) => {
      if (!w) return { iso: null, off: null };
      const iso = isoOf(w.mon + i * DAY_MS);
      const off = !inPeriod(iso, currentPeriod) ? "hors période" : dayOff(iso) ? "sans élèves" : null;
      return { iso, off, motif: dayOff(iso) };
    });
  }

  /** Bloc continu d'une même valeur autour d'un créneau (ex. 08:00 – 08:45) */
  function blockAround(r, c, v) {
    const same = (i) => { const row = GRID[i]; return row && row.min && !(row.closed || []).includes(DAYS[c].key) && (weekValue(currentPeriod, currentWeek, slotKey(DAYS[c].key, row)) || {}).v === v; };
    let r0 = r, r1 = r;
    while (same(r0 - 1)) r0--;
    while (same(r1 + 1)) r1++;
    const keys = [];
    for (let i = r0; i <= r1; i++) keys.push(slotKey(DAYS[c].key, GRID[i]));
    return { start: GRID[r0].start, end: GRID[r1].end, keys };
  }

  let spCell = null;
  function openSeancePanel(td) {
    const p = posOf(td);
    const val = weekValue(currentPeriod, currentWeek, p.key) || {};
    const v = val.v;
    const ids = classesOf(v).filter((id) => id !== UNAVAILABLE.id);
    if (!ids.length) return openPicker(td);
    closePicker(true);
    spCell = td;
    const day = weekDays()[p.c];
    const b = blockAround(p.r, p.c, v);
    const box = $("#sp-contenu");
    box.innerHTML = "";
    app(box, 
      el("div", { class: "sp-bandeau", style: bandStyle(ids) },
        el("div", { class: "sp-classe" }, ids.join(" + ")),
        el("div", { class: "sp-quand" }, `${day.iso ? cap(fmtJour(parseDate(day.iso))) : DAYS[p.c].label} · ${b.start} – ${b.end} · Semaine ${currentWeek}`),
        el("button", { class: "sp-x", type: "button", "aria-label": "Fermer", onclick: closeSeancePanel }, "✕"))
    );
    const corps = el("div", { class: "sp-corps" });
    if (day.off) app(corps, el("p", { class: "sp-off" }, `Pas de classe ce jour-là${day.motif ? " : " + day.motif : " (" + day.off + ")"}.`));
    if (val.exc) {
      const base = (val.base || {}).v;
      app(corps, el("p", { class: "sp-exc" }, `✏️ Cette semaine seulement${base ? ", à la place de " + base : ""}` + (val.exc.motif ? ` · ${val.exc.motif}` : "") + (val.exc.by ? ` — ${val.exc.by}` : "")));
    }
    for (const id of ids) {
      if (ids.length > 1) app(corps, el("h3", { class: "sp-sous", style: { borderColor: COLOR[id] } }, id));
      app(corps, seanceView(id, currentPeriod, currentWeek, b.keys));
    }
    if (day.iso) {
      const su = suiviOf(day.iso, v, b.start);
      if (su && (su.fait || su.note)) app(corps, el("p", { class: "sp-suivi" }, (su.fait ? "✓ Séance faite" : "Note") + (su.note ? " : « " + su.note + " »" : "") + (su.by ? " — " + su.by : "")));
    }
    app(box, corps);
    app(box, 
      el("div", { class: "sp-pied" },
        progButtons(ids, currentPeriod),
        el("button", { class: "btn small", type: "button", onclick: () => goSeances(ids[0], currentPeriod, currentWeek) }, "Modifier la séance"),
        el("button", { class: "btn small ghost", type: "button", onclick: () => { const cell = spCell; closeSeancePanel(); selection = new Set(b.keys); paintSelection(); openPicker(cell); } }, "Changer la classe"))
    );
    $("#seance-panel").hidden = false;
    $("#sp-fond").hidden = false;
    $("#seance-panel").scrollTop = 0;
  }
  function closeSeancePanel() {
    if ($("#seance-panel").hidden) return;
    $("#seance-panel").hidden = true;
    $("#sp-fond").hidden = true;
    spCell = null;
    selection = new Set();
    paintSelection();
  }
  $("#sp-fond").addEventListener("click", closeSeancePanel);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSeancePanel(); });

  /** Ouvre la séance si l'on touche une seule classe déjà placée, sinon le choix de classe */
  function openCell(td) {
    if (selection.size === 1 && td) {
      const v = (weekValue(currentPeriod, currentWeek, td.dataset.key) || {}).v;
      if (classesOf(v).some((id) => id !== UNAVAILABLE.id)) return openSeancePanel(td);
    }
    openPicker(td);
  }

  // --- Suivi « Séance faite » + note ------------------------------------------
  const suiviKey = (v, start) => classKey(classesOf(v).join("+")) + "-" + start.replace(":", "");
  const suiviOf = (iso, v, start) => ((state.suivi || {})[iso] || {})[suiviKey(v, start)] || null;
  function writeSuivi(iso, v, start, patch) {
    const base = `suivi/${iso}/${suiviKey(v, start)}`;
    const updates = {};
    for (const [k, val] of Object.entries(patch)) updates[`${base}/${k}`] = val === "" || val === false ? null : val;
    updates[`${base}/by`] = myName() || "Teva";
    updates[`${base}/at`] = Date.now();
    write(updates);
  }

  // --- Ma journée ---------------------------------------------------------------
  let mjDate = null;
  let mjSel = null;
  const isClassDay = (iso) => { const t = parseDate(iso), dow = new Date(t).getUTCDay(); return dow >= 1 && dow <= 5 && !!weekOfDate(iso); };
  function stepClassDay(iso, dir) {
    let t = parseDate(iso);
    for (let i = 0; i < 400; i++) {
      t += dir * DAY_MS;
      if (isClassDay(isoOf(t))) return isoOf(t);
    }
    return iso;
  }
  function defaultJourneeDate() {
    const t = todayIso();
    if (isClassDay(t)) return t;
    const next = stepClassDay(t, 1);
    return next !== t ? next : t;
  }

  /** Classes de la journée, dans l'ordre, avec les pauses */
  function journeeBlocks(iso) {
    const w = weekOfDate(iso);
    if (!w) return [];
    const c = new Date(parseDate(iso)).getUTCDay() - 1;
    if (c < 0 || c > 4) return [];
    const out = [];
    let cur = null;
    for (const row of GRID) {
      if (row.pause) { cur = null; out.push({ pause: row.pause, start: row.start, end: row.end }); continue; }
      if ((row.closed || []).includes(DAYS[c].key)) { cur = null; continue; }
      const val = weekValue(w.pid, w.n, slotKey(DAYS[c].key, row)) || {};
      const v = val.v;
      const ids = classesOf(v).filter((id) => id !== UNAVAILABLE.id);
      if (!ids.length) { cur = null; continue; }
      if (cur && cur.v === v) { cur.end = row.end; cur.min += row.min; cur.exc = cur.exc || !!val.exc; cur.keys.push(slotKey(DAYS[c].key, row)); continue; }
      cur = { v, ids, start: row.start, end: row.end, min: row.min, exc: !!val.exc, keys: [slotKey(DAYS[c].key, row)] };
      out.push(cur);
    }
    // Pauses seulement entre deux classes
    const clean = [];
    out.forEach((b, i) => {
      if (!b.pause) return clean.push(b);
      const before = out.slice(0, i).some((x) => !x.pause), after = out.slice(i + 1).some((x) => !x.pause);
      if (before && after && !(clean.length && clean[clean.length - 1].pause)) clean.push(b);
    });
    return clean;
  }

  function renderJournee() {
    if (!mjDate) mjDate = defaultJourneeDate();
    const t = parseDate(mjDate);
    const w = weekOfDate(mjDate);
    $("#mj-date").textContent = cap(fmtJour(t));
    $("#mj-sem").textContent = w ? `Période ${w.pid.slice(1)} · semaine ${w.n}` : "Hors période de classe";
    $("#mj-today").hidden = mjDate === todayIso() || !isClassDay(todayIso());
    const liste = $("#mj-liste"), fiche = $("#mj-fiche");
    liste.innerHTML = "";
    fiche.innerHTML = "";
    const off = dayOff(mjDate);
    const blocks = off ? [] : journeeBlocks(mjDate);
    const seances = blocks.filter((b) => !b.pause);
    const faites = seances.filter((b) => (suiviOf(mjDate, b.v, b.start) || {}).fait).length;
    $("#mj-resume").textContent = off
      ? `Pas de classe : ${off}.`
      : !w ? "Vacances : pas de classe ce jour-là."
      : seances.length ? `Bonjour Teva ! ${seances.length} séance${seances.length > 1 ? "s" : ""} · ${faites} faite${faites > 1 ? "s" : ""}`
      : "Aucune classe prévue ce jour-là.";
    if (!seances.length) {
      app(liste, el("div", { class: "mj-vide card" }, off ? `🌴 ${off}` : !w ? "🌴 Vacances" : "Aucune classe n'est placée ce jour-là dans le planning."));
      return;
    }
    if (!mjSel || !seances.some((b) => b.start === mjSel)) {
      const first = seances.find((b) => !(suiviOf(mjDate, b.v, b.start) || {}).fait) || seances[0];
      mjSel = first.start;
    }
    const wide = matchMedia("(min-width: 900px)").matches;
    fiche.hidden = !wide;
    for (const b of blocks) {
      if (b.pause) { app(liste, el("div", { class: "mj-pause" }, `${b.pause} · ${b.start} – ${b.end}`)); continue; }
      const su = suiviOf(mjDate, b.v, b.start) || {};
      const themes = b.ids.map((id) => titreSeance(seancePour(id, w.pid, w.n, b.keys))).filter(Boolean);
      const on = b.start === mjSel;
      app(liste, 
        el("button", { class: "mj-item" + (on ? " on" : "") + (su.fait ? " fait" : ""), type: "button", "aria-expanded": String(on), onclick: () => { mjSel = b.start; renderJournee(); } },
          el("span", { class: "mj-cl", style: bandStyle(b.ids) }, b.ids.join(" + ")),
          el("span", { class: "mj-tx" }, el("b", {}, themes.join(" · ") || "Séance à remplir"), el("small", {}, `${b.start} – ${b.end} · ${fmtDur(b.min)}` + (b.exc ? " · ✏️ cette semaine seulement" : ""))),
          su.fait ? el("span", { class: "mj-ok", "aria-label": "Séance faite" }, "✓") : el("span", { class: "mj-chev" }, wide ? "›" : on ? "▴" : "▾"))
      );
      if (on && !wide) app(liste, journeeFiche(b, w, true));
    }
    if (wide) app(fiche, journeeFiche(seances.find((b) => b.start === mjSel), w, false));
  }

  // --- Cahier journal imprimable (une page A4 par jour) ---------------------------
  function cahierSeance(id, w, keys) {
    const s = seancePour(id, w.pid, w.n, keys);
    const box = el("div", { class: "cj-seance" });
    if (!seanceFilled(s)) {
      app(box, el("p", { class: "cj-vide" }, "Séance non renseignée"), el("div", { class: "cj-lignes" }, el("i"), el("i")));
      return box;
    }
    if (s.domaine) app(box, el("p", { class: "cj-domaine" }, s.domaine));
    if (s.theme) app(box, el("p", { class: "cj-theme" }, s.theme));
    const mods = modalitesOf(s);
    if (mods.length) app(box, el("p", {}, el("b", {}, "Modalités : "), mods.join(" · ")));
    if (s.vocab) app(box, el("p", {}, el("b", {}, "Vocabulaire ou structures : "), splitVocab(s.vocab).join(" · ")));
    const etapes = String(s.deroule || "").split(/\n+/).map((x) => x.replace(/^\s*(\d+[.)]|[-•*])\s*/, "").trim()).filter(Boolean);
    if (etapes.length) app(box, el("p", { class: "cj-label" }, el("b", {}, "Déroulé :")), el("ol", {}, etapes.map((x) => el("li", {}, x))));
    if (s.materiel) app(box, el("p", {}, el("b", {}, "Matériel : "), s.materiel));
    const liens = liensOf(s).map(lienLabel).filter(Boolean);
    if (liens.length) app(box, el("p", {}, el("b", {}, "Liens : "), liens.join(" · ")));
    return box;
  }
  function cahierJour(iso, notes) {
    const w = weekOfDate(iso);
    const off = dayOff(iso);
    const blocks = off || !w ? [] : journeeBlocks(iso);
    const seances = blocks.filter((b) => !b.pause);
    const total = seances.reduce((a, b) => a + b.min, 0);
    const sec = el("section", { class: "cj-jour" });
    app(sec, el("header", { class: "cj-tete" },
      el("img", { src: "img/teva-detoure.webp", alt: "" }),
      el("div", { class: "cj-titres" }, el("div", { class: "cj-titre" }, "Cahier journal · Teva"), el("div", { class: "cj-date" }, cap(fmtJour(parseDate(iso), true)))),
      el("div", { class: "cj-meta" }, w ? `Période ${w.pid.slice(1)} · semaine ${w.n}` : "Hors période", el("br"),
        seances.length ? `${seances.length} séance${seances.length > 1 ? "s" : ""} · ${fmtDur(total)}` : "")));
    (notes || []).forEach((n) => app(sec, el("p", { class: "cj-note-sem" }, n)));
    if (!seances.length) {
      app(sec, el("p", { class: "cj-rien" }, off ? `Pas de classe : ${off}.` : !w ? "Vacances : pas de classe ce jour-là." : "Aucune classe n'est prévue ce jour-là."));
      return sec;
    }
    for (const b of blocks) {
      if (b.pause) { app(sec, el("div", { class: "cj-pause" }, `${b.pause} · ${b.start} – ${b.end}`)); continue; }
      const su = suiviOf(iso, b.v, b.start) || {};
      const corps = el("div", { class: "cj-corps" });
      if (b.exc) app(corps, el("p", { class: "cj-exc" }, "✏️ Changement pour cette semaine seulement"));
      for (const id of b.ids) {
        if (b.ids.length > 1) app(corps, el("p", { class: "cj-sous", style: { borderColor: COLOR[id] } }, id));
        app(corps, cahierSeance(id, w, b.keys));
      }
      app(sec, el("div", { class: "cj-bloc" },
        el("div", { class: "cj-h", style: bandStyle(b.ids) }, el("b", {}, `${b.start}`), el("small", {}, b.end), el("span", { class: "cj-cl" }, b.ids.join(" + ")), el("small", {}, fmtDur(b.min))),
        corps,
        el("div", { class: "cj-bilan" },
          el("p", { class: "cj-case" + (su.fait ? " on" : "") }, el("span", {}, su.fait ? "✓" : ""), "Séance faite"),
          el("p", { class: "cj-obs" }, "Observations :"),
          su.note ? el("p", { class: "cj-note" }, su.note) : null,
          el("div", { class: "cj-lignes" }, el("i"), el("i")))));
    }
    return sec;
  }
  function imprimerCahier(isos, notes) {
    const box = $("#cahier");
    box.innerHTML = "";
    isos.forEach((iso, i) => app(box, cahierJour(iso, i === 0 ? notes : null)));
    app(box, el("p", { class: "cj-pied" }, `Imprimé le ${new Date().toLocaleDateString("fr-FR")} depuis le planning du locuteur d'anglais`));
    document.body.classList.add("print-cahier");
    let st = $("#cahier-page");
    if (!st) { st = el("style", { id: "cahier-page" }); document.head.append(st); }
    st.textContent = "@page { size: A4 portrait; margin: 9mm 11mm; }";
    window.print();
    // Sur iPad, l'impression ne bloque pas : on range au prochain appui sur la page
    setTimeout(() => document.addEventListener("pointerdown", finCahier, { once: true, capture: true }), 500);
  }
  function finCahier() {
    document.body.classList.remove("print-cahier");
    const st = $("#cahier-page");
    if (st) st.remove();
    $("#cahier").innerHTML = "";
  }
  window.addEventListener("afterprint", () => { if (document.body.classList.contains("print-cahier")) setTimeout(finCahier, 0); });
  $("#mj-print-day").addEventListener("click", () => imprimerCahier([mjDate || defaultJourneeDate()]));
  $("#mj-print-week").addEventListener("click", () => {
    const iso0 = mjDate || defaultJourneeDate();
    const w = weekOfDate(iso0);
    const wk = w && weeksOf(w.pid)[w.n - 1];
    if (!wk) return toast("Pas de semaine de classe à imprimer pour ce jour-là.");
    const jours = [], notes = [];
    for (let i = 0; i < 5; i++) {
      const iso = isoOf(wk.mon + i * DAY_MS);
      if (!inPeriod(iso, w.pid)) continue;
      const off = dayOff(iso);
      if (off) { notes.push(`${cap(fmtJour(parseDate(iso)))} : pas de classe (${off}).`); continue; }
      if (!journeeBlocks(iso).some((b) => !b.pause)) { notes.push(`${cap(fmtJour(parseDate(iso)))} : aucune classe prévue.`); continue; }
      jours.push(iso);
    }
    if (!jours.length) return toast("Aucune classe cette semaine.");
    imprimerCahier(jours, notes);
  });

  function journeeFiche(b, w, inline) {
    const su = suiviOf(mjDate, b.v, b.start) || {};
    const themes = b.ids.map((id) => titreSeance(seancePour(id, w.pid, w.n, b.keys))).filter(Boolean);
    const box = el("div", { class: "mj-carte" + (inline ? " inline" : "") });
    if (!inline)
      app(box, el("div", { class: "mj-bandeau", style: bandStyle(b.ids) }, el("span", { class: "mj-gros" }, b.ids.join(" + ")), el("span", {}, `${b.start} – ${b.end}` + (themes.length ? " · " : ""), themes.length ? el("b", {}, themes.join(" · ")) : null)));
    const corps = el("div", { class: "mj-corps" });
    for (const id of b.ids) {
      if (b.ids.length > 1) app(corps, el("h3", { class: "sp-sous", style: { borderColor: COLOR[id] } }, id));
      app(corps, seanceView(id, w.pid, w.n, b.keys));
    }
    app(box, corps);
    const note = el("textarea", { class: "mj-note", rows: 1, placeholder: "Note pour l'enseignant·e (facultatif)…", "aria-label": "Note pour l'enseignant" });
    note.value = su.note || "";
    note.addEventListener("change", () => writeSuivi(mjDate, b.v, b.start, { note: note.value.trim() }));
    app(box, 
      el("div", { class: "mj-pied" },
        el("button", { class: "mj-fait" + (su.fait ? " on" : ""), type: "button", "aria-pressed": String(!!su.fait), onclick: () => writeSuivi(mjDate, b.v, b.start, { fait: !su.fait }) },
          el("span", { class: "mj-box" }, su.fait ? "✓" : ""), "Séance faite"),
        note,
        progButtons(b.ids, w.pid, "btn-lien gros"))
    );
    return box;
  }
  $("#mj-prev").addEventListener("click", () => { mjDate = stepClassDay(mjDate, -1); mjSel = null; renderJournee(); });
  $("#mj-next").addEventListener("click", () => { mjDate = stepClassDay(mjDate, 1); mjSel = null; renderJournee(); });
  $("#mj-today").addEventListener("click", () => { mjDate = todayIso(); mjSel = null; renderJournee(); });
  let mjWide = matchMedia("(min-width: 900px)").matches;
  window.addEventListener("resize", () => {
    const w = matchMedia("(min-width: 900px)").matches;
    if (w !== mjWide && currentView === "journee") { mjWide = w; renderJournee(); }
    mjWide = w;
  });

  // --- Onglet Séances -------------------------------------------------------------
  let seClasse = CLASSES.some((c) => c.id === localStorage.getItem(LS_CLASSE)) ? localStorage.getItem(LS_CLASSE) : CLASSES[0].id;
  let sePeriod = null;
  let seOpen = null;
  let seScrollTo = null;

  function renderSeances() {
    if (!sePeriod) sePeriod = targetWeek(todayIso()).pid;
    const weeks = weeksOf(sePeriod);
    if (!seOpen) {
      const w = targetWeek(todayIso());
      const firstEmpty = weeks.find((x) => !semaineRemplie(seClasse, sePeriod, x.n));
      seOpen = new Set([w && w.pid === sePeriod ? w.n : firstEmpty ? firstEmpty.n : 1]);
    }
    const chips = $("#se-classes");
    chips.innerHTML = "";
    for (const c of CLASSES)
      app(chips, el("button", { class: "se-chip" + (c.id === seClasse ? " on" : ""), type: "button", "aria-pressed": String(c.id === seClasse), style: { background: c.color, color: textColorFor(c.color) },
        onclick: () => { seClasse = c.id; localStorage.setItem(LS_CLASSE, c.id); seOpen = null; renderSeances(); } }, c.id));
    const per = $("#se-periodes");
    per.innerHTML = "";
    for (const p of PERIOD_IDS)
      app(per, el("button", { class: "se-per" + (p === sePeriod ? " on" : ""), type: "button", onclick: () => { sePeriod = p; seOpen = null; renderSeances(); } }, "Période " + p.slice(1)));

    // Programmation (lien vers le PDF)
    const prog = $("#se-prog");
    prog.innerHTML = "";
    const url = progOf(seClasse, sePeriod);
    const input = el("input", { type: "url", placeholder: "Collez ici le lien de partage du PDF (Google Drive, ENT…)", "aria-label": "Lien vers la programmation PDF" });
    input.value = url;
    input.addEventListener("change", () => {
      const u = safeUrl(input.value);
      if (input.value.trim() && !u) return toast("Ce lien n'est pas valide.");
      write({ [`progs/${classKey(seClasse)}/${sePeriod}`]: u || null });
      if (u) toast("Lien de la programmation enregistré.");
    });
    app(prog, el("span", { class: "se-prog-lbl" }, "📎 ", el("b", {}, `Programmation de la période ${sePeriod.slice(1)} (PDF)`)), input, url ? lienEl("Ouvrir", url, "btn small") : null);

    const list = $("#se-semaines");
    list.innerHTML = "";
    const today = weekOfDate(todayIso());
    for (const wk of weeks) {
      const toutes = seancesSemaine(seClasse, sePeriod, wk.n);
      const filled = toutes.some((x) => seanceFilled(x.s));
      const open = seOpen.has(wk.n);
      const isNow = today && today.pid === sePeriod && today.n === wk.n;
      const card = el("div", { class: "se-sem" + (open ? " open" : ""), id: "se-w" + wk.n });
      app(card, 
        el("button", { class: "se-sem-h", type: "button", "aria-expanded": String(open), onclick: () => { open ? seOpen.delete(wk.n) : seOpen.add(wk.n); renderSeances(); } },
          el("b", {}, "Semaine " + wk.n),
          el("span", { class: "se-dates" }, `${fmtCourt(wk.mon)} → ${fmtCourt(wk.fri)}`),
          isNow ? el("span", { class: "etat now" }, "Cette semaine") : null,
          el("span", { class: "se-resume" }, toutes.map((x) => titreSeance(x.s)).filter(Boolean).join(" · ")),
          toutes.length > 1 ? el("span", { class: "etat nb" }, `${toutes.length} séances`) : null,
          el("span", { class: "etat " + (filled ? "ok" : "ko") }, filled ? "Remplie" : "À remplir"),
          el("span", { class: "se-chev" }, open ? "▴" : "▾"))
      );
      if (open) app(card, seanceForm(wk));
      app(list, card);
    }
    if (seScrollTo) {
      const target = $("#se-w" + seScrollTo);
      seScrollTo = null;
      if (target) setTimeout(() => target.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    }
  }

  let seFocus = null; // séance tout juste ajoutée : on la montre
  function seanceForm(wk) {
    const base = `seances/${classKey(seClasse)}/${sePeriod}/w${wk.n}`;
    const toutes = seancesSemaine(seClasse, sePeriod, wk.n);
    const multi = toutes.length > 1;
    const blocs = blocsClasse(seClasse, sePeriod, wk.n);
    const qui = () => myName() || "Anonyme";
    const body = el("div", { class: "se-sem-b" });
    toutes.forEach((x, i) => app(body, seanceBloc(x, i)));

    function seanceBloc(x, i) {
      const s = x.s || {};
      const save = (field, value) => write({ [`${x.path}/${field}`]: value === "" || (Array.isArray(value) && !value.length) ? null : value, [`${x.path}/by`]: qui(), [`${x.path}/at`]: Date.now() });
      const champ = (field, label, opts = {}) => {
        const input = opts.multi
          ? el("textarea", { rows: Math.max(opts.rows || 4, String(s[field] || "").split("\n").length + 1), placeholder: opts.ph || "" })
          : el("input", { type: "text", placeholder: opts.ph || "" });
        input.value = s[field] || "";
        input.addEventListener("change", () => save(field, input.value.trim()));
        return el("label", { class: "se-f" + (opts.wide ? " wide" : "") }, el("span", {}, label), input);
      };
      function domaineChoix() {
        const sel = el("select", { "aria-label": "Domaine d'enseignement" });
        app(sel, el("option", { value: "" }, "— Choisir le domaine —"));
        const liste = DOMAINES[cycleOf(seClasse)];
        const connus = new Set();
        for (const [disc, sous] of liste) {
          if (!sous.length) { app(sel, el("option", { value: disc }, disc)); connus.add(disc); continue; }
          const g = el("optgroup", { label: disc });
          app(g, el("option", { value: disc }, `${disc} (plusieurs sous-domaines)`));
          connus.add(disc);
          for (const y of sous) { app(g, el("option", { value: `${disc} · ${y}` }, `${disc} · ${y}`)); connus.add(`${disc} · ${y}`); }
          app(sel, g);
        }
        // Valeur ancienne qui n'est plus dans la liste (autre cycle) : on la garde visible
        if (s.domaine && !connus.has(s.domaine)) app(sel, el("option", { value: s.domaine }, s.domaine));
        sel.value = s.domaine || "";
        sel.addEventListener("change", () => save("domaine", sel.value));
        return el("label", { class: "se-f" }, el("span", {}, `Domaine d'enseignement `, el("small", {}, `(cycle ${cycleOf(seClasse)})`)), sel);
      }
      function modalitesChoix() {
        const coches = new Set(modCodes(s));
        const choix = el("div", { class: "se-mods-choix" });
        for (const [k, l] of MODALITES) {
          const cb = el("input", { type: "checkbox", value: k });
          cb.checked = coches.has(k);
          cb.addEventListener("change", () => save("modalites", [...choix.querySelectorAll("input:checked")].map((y) => y.value)));
          app(choix, el("label", { class: "se-mod" }, cb, el("span", {}, l)));
        }
        return el("div", { class: "se-f wide se-mods", role: "group", "aria-label": "Modalités d'intervention" },
          el("span", {}, "Modalités d'intervention ", el("small", {}, "(plusieurs choix possibles)")), choix);
      }
      /** Choix des créneaux de la semaine qui reviennent à cette séance */
      function creneauxChoix() {
        const box = el("div", { class: "se-f wide se-cren", role: "group", "aria-label": "Créneaux de cette séance" });
        app(box, el("span", {}, "Créneaux de cette séance ", el("small", {}, "(touchez pour choisir)")));
        if (!blocs.length) {
          app(box, el("p", { class: "se-cren-aide" }, `${seClasse} n'a pas de créneau dans le planning cette semaine.`));
          return box;
        }
        const mes = creneauxOf(s);
        const chips = el("div", { class: "se-cren-choix" });
        for (const bl of blocs) {
          const explicite = mes.some((c) => bl.keys.includes(c));
          const on = seancePour(seClasse, sePeriod, wk.n, bl.keys) === x.s;
          const autres = classesOf(bl.v).filter((id) => id !== seClasse);
          app(chips, el("button", {
            class: "se-cren-chip" + (on ? " on" : ""), type: "button", "aria-pressed": String(on),
            onclick: () => {
              const updates = {};
              if (i > 0 && explicite) {
                updates[`${x.path}/creneaux`] = mes.filter((c) => !bl.keys.includes(c));
              } else if (on) {
                return toast("Ce créneau revient déjà à la séance 1. Pour le changer, touchez-le dans une autre séance.");
              } else {
                for (const y of toutes) {
                  const cr = creneauxOf(y.s);
                  if (y !== x && cr.some((c) => bl.keys.includes(c))) updates[`${y.path}/creneaux`] = cr.filter((c) => !bl.keys.includes(c));
                }
                if (i > 0) updates[`${x.path}/creneaux`] = [...mes, bl.keys[0]];
              }
              for (const k of Object.keys(updates)) if (!updates[k].length) updates[k] = null;
              write(updates);
            } },
            el("b", {}, bl.jour.slice(0, 3) + "."), ` ${bl.start} – ${bl.end}`, autres.length ? el("small", {}, ` avec ${autres.join(", ")}`) : null));
        }
        app(box, chips);
        if (i === 0) app(box, el("p", { class: "se-cren-aide" }, "Les créneaux qui ne sont pas choisis dans une autre séance reviennent à la séance 1."));
        else if (!mes.length) app(box, el("p", { class: "se-cren-aide alerte" }, "Touchez le ou les créneaux de cette séance : sinon elle n'apparaîtra pas dans le planning de Teva."));
        return box;
      }

      const bloc = el("div", { class: "se-seance" + (multi ? " multi" : ""), "data-seance": x.id || "1" });
      if (multi) {
        const titre = titreSeance(s);
        app(bloc, el("div", { class: "se-seance-h" },
          el("b", {}, `Séance ${i + 1}`),
          titre ? el("span", {}, titre) : el("span", { class: "vide" }, "à remplir"),
          el("button", { class: "se-suppr-seance", type: "button", onclick: () => supprimer(x, i) }, "Supprimer cette séance")));
      }
      const champs = el("div", { class: "se-champs" });
      app(champs,
        multi ? creneauxChoix() : null,
        domaineChoix(),
        champ("theme", "Thème / objectif", { ph: "Ex. : Colours · nommer 6 couleurs" }),
        modalitesChoix(),
        champ("vocab", "Vocabulaire ou structures", { wide: true, ph: "Séparez par des virgules : red, blue, What colour is it?" }),
        champ("deroule", "Déroulé", { multi: true, wide: true, rows: 5, ph: "Une étape par ligne, par exemple :\nRituel : Hello song + météo (5 min)\nFlashcards couleurs (10 min)" }),
        champ("materiel", "Matériel", { ph: "Ex. : flashcards, enceinte, fiche coloriage" })
      );
      // Liens
      const liens = el("div", { class: "se-liens" });
      const saveLiens = () => {
        const rows = [...liens.querySelectorAll(".se-lien")].map((r) => ({ t: r.querySelector(".t").value.trim(), u: safeUrl(r.querySelector(".u").value) })).filter((l) => l.u);
        save("liens", rows);
      };
      const addRow = (l = {}) => {
        const t = el("input", { type: "text", class: "t", placeholder: "Titre (ex. : chanson)" });
        const u = el("input", { type: "url", class: "u", placeholder: "Lien https://…" });
        t.value = l.t || "";
        u.value = l.u || "";
        t.addEventListener("change", saveLiens);
        u.addEventListener("change", saveLiens);
        const row = el("div", { class: "se-lien" }, t, u, el("button", { class: "se-suppr", type: "button", "aria-label": "Retirer ce lien", onclick: () => { row.remove(); saveLiens(); } }, "✕"));
        liens.insertBefore(row, addBtn);
        return row;
      };
      const addBtn = el("button", { class: "se-ajout", type: "button", onclick: () => addRow().querySelector(".t").focus() }, "+ Ajouter un lien");
      app(liens, addBtn);
      liensOf(s).forEach((l) => addRow(l));
      app(champs, el("div", { class: "se-f" }, el("span", {}, "Liens (vidéo, chanson, document…)"), liens));
      app(champs, el("p", { class: "se-info" }, s.at ? `Enregistré automatiquement${s.by ? " · par " + s.by : ""}, le ${new Date(s.at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}` : "Enregistré automatiquement dès que vous quittez un champ."));
      app(bloc, champs);
      if (seFocus && seFocus === x.id) {
        seFocus = null;
        setTimeout(() => { bloc.scrollIntoView({ behavior: "smooth", block: "start" }); }, 60);
      }
      return bloc;
    }

    function supprimer(x, i) {
      const avant = clone(seanceOf(seClasse, sePeriod, wk.n));
      if (seanceFilled(x.s) && !confirm(`Supprimer la séance ${i + 1}${titreSeance(x.s) ? " « " + titreSeance(x.s) + " »" : ""} de la semaine ${wk.n} (${seClasse}) ?`)) return;
      const updates = {};
      if (i > 0) updates[x.path] = null;
      else {
        // La séance 1 part : la séance 2 prend sa place
        const suiv = toutes[1];
        for (const f of [...SEANCE_FIELDS, "creneaux"]) updates[`${base}/${f}`] = clone(suiv.s[f]) || null;
        updates[`${base}/by`] = qui();
        updates[`${base}/at`] = Date.now();
        updates[suiv.path] = null;
      }
      write(updates);
      toast(`Séance ${i + 1} supprimée.`, { action: "Annuler", duration: UNDO_MS, onAction: () => { write({ [base]: avant }); toast("Séance rétablie."); } });
    }

    app(body, el("button", { class: "btn small se-ajout-seance", type: "button", onclick: () => {
      const id = "s" + Date.now().toString(36);
      seFocus = id;
      write({ [`${base}/autres/${id}/by`]: qui(), [`${base}/autres/${id}/at`]: Date.now() });
    } }, "＋ Ajouter une autre séance cette semaine (autre domaine)"));

    // Actions sur toute la semaine (toutes ses séances)
    const quoi = multi ? "les séances" : "la séance";
    const pied = el("div", { class: "se-sem-pied" });
    if (wk.n > 1)
      app(pied, el("button", { class: "btn small", type: "button", onclick: () => {
        if (!semaineRemplie(seClasse, sePeriod, wk.n - 1)) return toast(`La semaine ${wk.n - 1} est vide.`);
        if (semaineRemplie(seClasse, sePeriod, wk.n) && !confirm(`Remplacer ${quoi} de la semaine ${wk.n} par celles de la semaine ${wk.n - 1} ?`)) return;
        write({ [base]: { ...clone(seanceOf(seClasse, sePeriod, wk.n - 1)), by: qui(), at: Date.now() } });
        toast(`Semaine ${wk.n - 1} reprise.`);
      } }, `← Reprendre la semaine ${wk.n - 1}`));
    // Dupliquer vers la semaine suivante (ou la semaine 1 de la période suivante)
    const nbSem = weeksOf(sePeriod).length;
    const pIdx = PERIOD_IDS.indexOf(sePeriod);
    const cible = wk.n < nbSem ? { pid: sePeriod, n: wk.n + 1 } : pIdx < PERIOD_IDS.length - 1 ? { pid: PERIOD_IDS[pIdx + 1], n: 1 } : null;
    if (cible) {
      const nomCible = cible.pid === sePeriod ? `semaine ${cible.n}` : `semaine 1 de la période ${cible.pid.slice(1)}`;
      app(pied, el("button", { class: "btn small primary", type: "button", onclick: () => {
        // état à jour (le champ en cours vient d'être enregistré)
        if (!semaineRemplie(seClasse, sePeriod, wk.n)) return toast(`La semaine ${wk.n} est vide : rien à dupliquer.`);
        if (semaineRemplie(seClasse, cible.pid, cible.n) && !confirm(`La ${nomCible} est déjà remplie. La remplacer ?`)) return;
        write({ [`seances/${classKey(seClasse)}/${cible.pid}/w${cible.n}`]: { ...clone(seanceOf(seClasse, sePeriod, wk.n)), by: qui(), at: Date.now() } });
        toast(multi ? `Séances dupliquées en ${nomCible}.` : `Séance dupliquée en ${nomCible}.`, { action: "Voir", onAction: () => goSeances(seClasse, cible.pid, cible.n) });
      } }, `Dupliquer ${quoi} en ${nomCible} →`));
    }
    // Effacer la semaine (avec 30 secondes pour annuler)
    app(pied, el("button", { class: "btn small efface", type: "button", onclick: () => {
      const avant = clone(seanceOf(seClasse, sePeriod, wk.n));
      if (!avant) return toast(`La semaine ${wk.n} est déjà vide.`);
      if (!confirm(`Effacer ${quoi} de la semaine ${wk.n} (${seClasse}) ?`)) return;
      write({ [base]: null });
      toast(`Semaine ${wk.n} effacée.`, { action: "Annuler", duration: UNDO_MS, onAction: () => { write({ [base]: avant }); toast("Séance rétablie."); } });
    } }, multi ? "Effacer toute la semaine" : "Effacer la séance"));
    app(body, pied);
    return body;
  }

  // Sur iPad (pas de survol), toucher une jauge ou un chiffre clé affiche son détail
  document.addEventListener("click", (e) => {
    if (!matchMedia("(hover: none)").matches) return;
    const t = e.target.closest("#recap .mini-jauge, #kpis .kpi, #grid th.off");
    if (t && t.title) toast(t.title);
  });

  // ---------------------------------------------------------------------------
  // Notifications « créneau libre » (envoyées par le veilleur GitHub, voir veilleur/)
  // ---------------------------------------------------------------------------
  const LS_NOTIF = "planning-locuteur:notif";
  const APPAREIL_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const ECRAN_ACCUEIL = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const PUSH_POSSIBLE = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  let notifActive = false;
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").then(() => majCloche()).catch(() => {});
    navigator.serviceWorker.addEventListener("message", (e) => { if (e.data && e.data.type === "ouvrir") ouvrirLien(e.data.hash); });
  }
  function cleVapid(b64) {
    const s = atob((b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  }
  async function idAbonnement(endpoint) {
    const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
    return [...new Uint8Array(h)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  async function monAbonnement() {
    if (!PUSH_POSSIBLE) return null;
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? reg.pushManager.getSubscription() : null;
  }
  const typeAppareil = () => (APPAREIL_IOS ? "iPhone / iPad" : /Android/i.test(navigator.userAgent) ? "Android" : "Ordinateur");
  function enregistrerAbonnement(sub, id) {
    const j = sub.toJSON();
    write({ [`abonnements/${id}`]: { endpoint: j.endpoint, keys: j.keys, nom: myName() || "", appareil: typeAppareil(), at: Date.now() } });
    localStorage.setItem(LS_NOTIF, id);
  }
  async function majCloche() {
    const sub = await monAbonnement().catch(() => null);
    notifActive = !!sub && Notification.permission === "granted";
    $("#cloche i").hidden = !notifActive;
    $("#cloche").classList.toggle("on", notifActive);
    // Réparation discrète : abonnement présent sur l'appareil mais absent de la base (ou nom changé)
    if (notifActive && loaded && REMOTE) {
      const id = await idAbonnement(sub.endpoint);
      const a = (state.abonnements || {})[id];
      if (!a || (myName() && a.nom !== myName())) enregistrerAbonnement(sub, id);
    }
  }
  async function activerNotif() {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") {
      toast(perm === "denied" ? "Notifications refusées : vous pouvez les réautoriser dans les réglages du téléphone." : "Notifications non activées.");
      return renderNotif();
    }
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: cleVapid(CFG.vapidPublicKey) }));
      enregistrerAbonnement(sub, await idAbonnement(sub.endpoint));
      toast("🔔 C'est activé : vous serez prévenu·e sur cet appareil.");
    } catch (e) {
      toast("L'activation n'a pas fonctionné sur cet appareil. Réessayez dans un instant.");
    }
    await majCloche();
    renderNotif();
  }
  async function desactiverNotif() {
    const sub = await monAbonnement().catch(() => null);
    if (sub) {
      write({ [`abonnements/${await idAbonnement(sub.endpoint)}`]: null });
      await sub.unsubscribe().catch(() => {});
    }
    localStorage.removeItem(LS_NOTIF);
    toast("Notifications désactivées sur cet appareil.");
    await majCloche();
    renderNotif();
  }
  async function notifEssai() {
    const reg = await navigator.serviceWorker.ready;
    reg.showNotification("Essai réussi 🎉", { body: "C'est ici que vous serez prévenu·e quand un créneau se libère.", icon: "img/icone-192.png", tag: "essai" });
  }
  function renderNotif() {
    const box = $("#notif-corps");
    box.innerHTML = "";
    const aide = (...t) => el("p", { class: "nt-aide" }, ...t);
    if (!REMOTE || !CFG.vapidPublicKey) return app(box, aide("Les notifications ne sont pas disponibles en mode local."));
    if (APPAREIL_IOS && !ECRAN_ACCUEIL)
      return app(box,
        aide("Sur iPhone et iPad, les notifications ne marchent que si le site est ouvert depuis son icône sur l'écran d'accueil :"),
        el("ol", { class: "nt-etapes" },
          el("li", {}, "Dans Safari, touchez le bouton ", el("b", {}, "Partager"), " (le carré avec une flèche)."),
          el("li", {}, "Choisissez ", el("b", {}, "« Sur l'écran d'accueil »"), ", puis ", el("b", {}, "Ajouter"), "."),
          el("li", {}, "Ouvrez le site depuis la nouvelle icône Teva et touchez de nouveau la 🔔.")),
        aide(el("small", {}, "Il faut iOS 16.4 ou plus récent.")));
    if (!PUSH_POSSIBLE) return app(box, aide("Ce navigateur ne permet pas les notifications. Sur Android, utilisez Chrome ; sur iPhone, Safari depuis l'écran d'accueil."));
    if (Notification.permission === "denied")
      return app(box, aide("Les notifications sont bloquées pour ce site. Autorisez-les dans les réglages du téléphone (Réglages → Notifications → Teva, ou réglages du navigateur), puis revenez ici."));
    const inter = el("button", { class: "nt-inter" + (notifActive ? " on" : ""), type: "button", role: "switch", "aria-checked": String(notifActive),
      onclick: () => (notifActive ? desactiverNotif() : activerNotif()) },
      el("span", { class: "nt-txt" }, el("b", {}, "Me prévenir quand un créneau se libère"), el("small", {}, notifActive ? "Activé sur cet appareil" : "Désactivé sur cet appareil")),
      el("span", { class: "nt-sw", "aria-hidden": "true" }));
    app(box, inter,
      aide("Vous recevrez une notification à chaque créneau libéré : séance effacée pour une semaine, ou case vidée dans le planning habituel. Rien quand Teva est indisponible."),
      aide(el("small", {}, "La notification arrive en général 10 à 20 minutes après. Chaque appareil s'active séparément.")));
    if (notifActive) app(box, el("button", { class: "btn small nt-essai", type: "button", onclick: notifEssai }, "Afficher une notification d'essai"));
    const nb = Object.keys(state.abonnements || {}).length;
    if (nb) app(box, aide(el("small", {}, `${nb} appareil${nb > 1 ? "s" : ""} abonné${nb > 1 ? "s" : ""} dans l'équipe.`)));
  }
  $("#cloche").addEventListener("click", async () => {
    await majCloche();
    renderNotif();
    $("#notif-dialog").showModal();
  });

  // Lien d'une notification : #planning/P1/4/jeu-1000 -> période, semaine et créneau entouré en vert
  let lienLibre = null;
  let lienCases = new Set();
  function ouvrirLien(hash) {
    const [view, pid, sem, cle] = String(hash || "").replace("#", "").split("/");
    if (view !== "planning" || !PERIOD_IDS.includes(pid)) return showView(["journee", "seances", "decompte", "calendrier"].includes(view) ? view : "planning");
    if (typeof closePicker === "function" && !picker.hidden) closePicker();
    currentPeriod = pid;
    const n = +sem;
    if (n > 0 && n <= weeksOf(pid).length) currentWeek = n;
    lienLibre = n > 0 && cle ? { pid, n, key: cle } : null;
    showView("planning");
    defilerVersLien();
  }
  function defilerVersLien() {
    setTimeout(() => {
      const td = document.querySelector("#grid td.lien-libre") || (!$("#lien-bandeau").hidden && $("#lien-bandeau"));
      if (td) td.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 150);
  }
  function renderLienBandeau() {
    const box = $("#lien-bandeau");
    box.innerHTML = "";
    lienCases = new Set();
    const L = lienLibre;
    if (!L || L.pid !== currentPeriod || L.n !== currentWeek) return (box.hidden = true);
    const g = excGroups(L.pid, L.n).find((x) => x.keys.includes(L.key));
    const f = FILLABLE_BY_KEY.get(L.key);
    const quand = g ? `${fmtJour(parseDate(g.iso))}, ${g.start} – ${g.end}` : f ? `${DAYS[f.c].label} ${f.row.start}` : "";
    let txt, cls;
    if (g && g.retire) {
      g.keys.forEach((k) => lienCases.add(k));
      cls = "libre";
      txt = [el("b", {}, "🔔 Créneau libre"), ` ${quand}${g.base ? ` (${g.base} annule)` : ""}. Touchez la case verte pour le prendre.`];
    } else if (g) {
      cls = "pris";
      txt = g.by && g.by === myName() ? ["✅ ", el("b", {}, "C'est réservé"), ` : ${excTexte(g)} (${quand}).`] : [el("b", {}, "Déjà repris"), ` : ${excTexte(g)} (${quand}).`];
    } else {
      cls = "pris";
      txt = [el("b", {}, "Ce créneau n'est plus libre"), ` (${quand}) : l'annulation a été retirée.`];
    }
    box.className = "lien-bandeau " + cls;
    app(box, el("span", {}, ...txt), el("button", { class: "lb-x", type: "button", "aria-label": "Fermer", onclick: () => { lienLibre = null; renderPlanning(); } }, "✕"));
    box.hidden = false;
  }

  // ---------------------------------------------------------------------------
  // Rendu global et démarrage
  // ---------------------------------------------------------------------------
  function renderAll() {
    if (!loaded) return;
    if (currentView === "planning") renderPlanning();
    else if (currentView === "decompte") renderDecompte();
    else if (currentView === "calendrier") renderSettings();
    else if (currentView === "journee") guardRender("view-journee", renderJournee);
    else if (currentView === "seances") guardRender("view-seances", renderSeances);
  }

  function init() {
    const [view, period, sem, cle] = location.hash.replace("#", "").split("/");
    if (["planning", "journee", "seances", "decompte", "calendrier"].includes(view)) currentView = view;
    if (PERIOD_IDS.includes(period)) periodeDuLien = period;
    if (periodeDuLien && +sem > 0) {
      semaineDuLien = +sem;
      if (cle) lienLibre = { pid: period, n: +sem, key: cle };
    }
    alignToday();
    showView(currentView);
    updateWho();
    if (REMOTE) startRemote();
    else startLocal();
    if (!myName()) setTimeout(askName, 400);
  }

  init();
})();
