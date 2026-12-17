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
    return { classes: res, free };
  }

  function yearTotals() {
    const yc = yearCalendar();
    // Quota automatique : capacité du locuteur ÷ nombre de classes, arrondi à l'heure inférieure
    let capacity = 0;
    for (const f of FILLABLE) capacity += f.row.min * yc.counts[f.c];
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
    return { yc, quotaMin, perClass, byPeriodTotals, capacity };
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
    } catch (e) {
      pendingWrites--;
      setSync("error", "Échec de l'enregistrement");
      toast("⚠️ La modification n'a pas pu être enregistrée. Vérifiez votre connexion puis réessayez.");
    }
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
    closePicker();
    history.replaceState(null, "", "#planning/" + p);
    renderPlanning();
  }

  function renderGrid() {
    const table = $("#grid");
    const cal = periodCalendar(currentPeriod);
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
          DAYS.map((d, i) => el("th", {}, d.label, el("span", { class: "days-count" }, `(${nbJours(cal.counts[i])})`)))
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
          const val = cellValue(currentPeriod, key);
          const v = val && val.v;
          const ids = classesOf(v);
          const multi = ids.length > 1;
          const color = ids.length ? COLOR[ids[0]] : v ? "#eee" : null;
          let style = color ? { background: color, color: textColorFor(color) } : null;
          if (multi) {
            const step = 100 / ids.length;
            const stops = ids.map((id, i) => `${COLOR[id]} ${i * step}% ${(i + 1) * step}%`).join(", ");
            style = { background: `linear-gradient(90deg, ${stops})`, color: "var(--encre)" };
          }
          let title = `${d.label} ${row.start} – ${row.end}`;
          if (v) {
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
              class: "slot" + (v ? " filled" : "") + (multi ? " multi" : "") + (v === UNAVAILABLE.id ? " unavailable" : "") + (selection.has(key) ? " selected" : ""),
              "data-key": key,
              "data-r": r,
              "data-c": c,
              title,
              tabindex: 0,
              style,
            },
            multi ? ids.join(" + ") : v || ""
          );
          tr.append(td);
        });
      }
      tbody.append(tr);
    });
    table.append(tbody);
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
    return FILLABLE.filter((f) => f.r >= r0 && f.r <= r1 && f.c >= c0 && f.c <= c1).map((f) => f.key);
  }
  function posOf(td) {
    return { r: +td.dataset.r, c: +td.dataset.c, key: td.dataset.key };
  }
  function paintSelection() {
    document.querySelectorAll("#grid td.slot").forEach((td) => td.classList.toggle("selected", selection.has(td.dataset.key)));
  }

  const grid = $("#grid");
  grid.addEventListener("pointerdown", (e) => {
    const td = e.target.closest("td.slot");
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
    const td = e.target.closest("td.slot");
    if (!td) return;
    selection = new Set(cellsInRect(anchor, posOf(td)));
    paintSelection();
  });
  document.addEventListener("pointerup", (e) => {
    if (dragging) {
      dragging = false;
      if (selection.size) openPicker(lastSelectedCell(e));
    }
  });
  // Écrans tactiles : un appui = un créneau
  grid.addEventListener("click", (e) => {
    const td = e.target.closest("td.slot");
    if (!td || lastPointerType === "mouse") return;
    const p = posOf(td);
    anchor = p;
    selection = new Set([p.key]);
    paintSelection();
    openPicker(td);
  });
  grid.addEventListener("keydown", (e) => {
    const td = e.target.closest("td.slot");
    if (!td || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    const p = posOf(td);
    anchor = p;
    selection = new Set([p.key]);
    paintSelection();
    openPicker(td);
  });

  function lastSelectedCell(e) {
    const td = e && e.target && e.target.closest && e.target.closest("td.slot");
    if (td && selection.has(td.dataset.key)) return td;
    const keys = [...selection];
    return grid.querySelector(`td[data-key="${keys[keys.length - 1]}"]`);
  }

  // Sélecteur de classe
  const picker = $("#picker");
  function openPicker(td) {
    if (!td) return;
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
    const current = keys.length === 1 ? (cellValue(currentPeriod, keys[0]) || {}).v : null;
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
    for (const key of selection) {
      if (!FILLABLE_KEYS.has(key)) continue;
      updates[`planning/${currentPeriod}/${key}`] = value ? { v: value, by: myName() || "Anonyme", at: Date.now() } : null;
    }
    closePicker();
    write(updates);
  }
  $("#picker-clear").addEventListener("click", () => assign(null));
  $("#picker-cancel").addEventListener("click", () => closePicker());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !picker.hidden) closePicker();
  });
  document.addEventListener("pointerdown", (e) => {
    if (!picker.hidden && !picker.contains(e.target) && !e.target.closest("td.slot")) closePicker();
  });
  window.addEventListener("resize", () => closePicker());

  // Barre d'outils
  $("#btn-copy").addEventListener("click", async () => {
    const idx = PERIOD_IDS.indexOf(currentPeriod);
    if (idx < 1) return;
    const prev = PERIOD_IDS[idx - 1];
    const pid = currentPeriod;
    const before = clone((state.planning || {})[pid]) || null;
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
    write({ ["planning/" + pid]: Object.keys(copy).length ? copy : null });
    toast(`Période ${idx} copiée dans la période ${idx + 1}.`, {
      action: "Annuler",
      duration: UNDO_MS,
      onAction: () => {
        write({ ["planning/" + pid]: before });
        toast(`Période ${idx + 1} rétablie comme avant.`);
      },
    });
  });
  $("#btn-clear").addEventListener("click", async () => {
    const pid = currentPeriod;
    const num = pid.slice(1);
    const before = clone((state.planning || {})[pid]) || null;
    const n = filledCount(before);
    if (!n) return toast(`La période ${num} est déjà vide.`);
    const ok = await confirmDanger({
      title: `Vider la période ${num} ?`,
      text: `Les ${n} créneaux remplis seront effacés pour toute l'équipe. Vous pourrez annuler pendant 30 secondes.`,
      word: "VIDER",
      ok: "Vider la période",
    });
    if (!ok) return;
    write({ ["planning/" + pid]: null });
    toast(`Période ${num} vidée (${n} créneaux effacés).`, {
      action: "Annuler",
      duration: UNDO_MS,
      onAction: () => {
        write({ ["planning/" + pid]: before });
        toast(`Période ${num} rétablie.`);
      },
    });
  });
  $("#btn-print").addEventListener("click", () => {
    if (currentView !== "planning") showView("planning");
    window.print();
  });
  $("#btn-export").addEventListener("click", exportExcel);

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
      [fmtDur(yt.capacity), "Capacité de Teva sur l'année", "Total de tous les créneaux du locuteur sur l'année, jours sans classe déduits"],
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
          el("td", { class: "col-prog" }, el("div", { class: "prog" }, el("span", { class: "num" }, fmtDur(pc.total)), el("div", { class: "bar" }, el("div", { class: "fill " + pc.status, style: { width: pct + "%" } })))),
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
      `Calculé automatiquement : ${fmtDur(yt.capacity)} de capacité du locuteur ÷ ${CLASSES.length} classes = ${fmtDur(yt.capacity / CLASSES.length)}, ` +
      "arrondi à l'heure inférieure. Il se met à jour tout seul dès que les périodes ou les jours sans classe changent.";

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
  // Export Excel (SheetJS, chargé uniquement au moment de l'export)
  // ---------------------------------------------------------------------------
  function loadSheetJS() {
    if (window.XLSX) return Promise.resolve();
    return new Promise((ok, ko) => {
      const s = document.createElement("script");
      s.src = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
      s.onload = ok;
      s.onerror = () => ko(new Error("load"));
      document.head.append(s);
    });
  }
  async function exportExcel() {
    try {
      await loadSheetJS();
    } catch (e) {
      toast("Impossible de charger l'outil d'export (connexion internet ?).");
      return;
    }
    const X = window.XLSX;
    const wb = X.utils.book_new();
    const yt = yearTotals();
    const s = settings();

    const dec = [["Décompte annuel des heures d'anglais par classe"], [], ["Quota annuel par classe", fmtDur(yt.quotaMin)], ["Capacité du locuteur sur l'année", fmtDur(yt.capacity)], [], ["Classe", "Programmé", "Reste", "État", "Moy. / semaine", ...PERIOD_IDS]];
    for (const c of CLASSES) {
      const pc = yt.perClass[c.id];
      dec.push([c.id, fmtDur(pc.total), fmtDur(pc.remaining), STATUS_LABEL[pc.status], fmtDur(pc.avgWeek), ...PERIOD_IDS.map((p) => fmtDur(pc.byPeriod[p]))]);
    }
    const wsD = X.utils.aoa_to_sheet(dec);
    wsD["!cols"] = [{ wch: 34 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 14 }, ...PERIOD_IDS.map(() => ({ wch: 10 }))];
    X.utils.book_append_sheet(wb, wsD, "Décompte");

    for (const p of PERIOD_IDS) {
      const cal = yt.yc.per[p];
      const per = s.periods[p];
      const rows = [[`Période ${p.slice(1)} — du ${fmtDate(per.start)} au ${fmtDate(per.end)} (${cal.weeks} semaines)`], [], ["Horaire", "Min", ...DAYS.map((d, i) => `${d.label} (${nbJours(cal.counts[i])})`)]];
      for (const row of GRID) {
        if (row.pause) {
          rows.push([row.start + " – " + row.end, "", row.pause]);
          continue;
        }
        rows.push([
          row.start + " – " + row.end,
          row.min,
          ...DAYS.map((d) => ((row.closed || []).includes(d.key) ? "" : (cellValue(p, slotKey(d.key, row)) || {}).v || "")),
        ]);
      }
      const t = yt.byPeriodTotals[p];
      rows.push([], ["Récapitulatif de la période"], ["Classe", "Par semaine", "Sur la période", "Reste à l'année"]);
      for (const c of CLASSES) rows.push([c.id, fmtDur(t.classes[c.id].week), fmtDur(t.classes[c.id].period), fmtDur(yt.perClass[c.id].remaining)]);
      rows.push(["Créneaux encore libres", fmtDur(t.free)]);
      const ws = X.utils.aoa_to_sheet(rows);
      ws["!cols"] = [{ wch: 22 }, { wch: 12 }, ...DAYS.map(() => ({ wch: 16 }))];
      X.utils.book_append_sheet(wb, ws, p);
    }

    const calRows = [["Calendrier et paramètres"], [], ["Quota annuel par classe (automatique)", fmtDur(yearTotals().quotaMin)], [], ["Période", "Début", "Fin", ...DAYS.map((d) => d.plural), "Jours de classe", "Semaines"]];
    for (const p of PERIOD_IDS) {
      const c = yt.yc.per[p];
      calRows.push([p, fmtDate(s.periods[p].start), fmtDate(s.periods[p].end), ...c.counts, c.days, c.weeks]);
    }
    calRows.push([], ["Date", "Motif", "Exclure ?"]);
    Object.values(s.holidays)
      .filter(Boolean)
      .sort((a, b) => (a.date || "").localeCompare(b.date || ""))
      .forEach((h) => calRows.push([fmtDate(h.date), h.label || "", h.exclude ? "Oui" : "Non"]));
    const wsC = X.utils.aoa_to_sheet(calRows);
    wsC["!cols"] = [{ wch: 34 }, { wch: 40 }, { wch: 12 }];
    X.utils.book_append_sheet(wb, wsC, "Calendrier");

    X.writeFile(wb, "Planning_locuteur_anglais_" + new Date().toISOString().slice(0, 10) + ".xlsx");
  }

  // ---------------------------------------------------------------------------
  // Rendu global et démarrage
  // ---------------------------------------------------------------------------
  function renderAll() {
    if (!loaded) return;
    if (currentView === "planning") renderPlanning();
    else if (currentView === "decompte") renderDecompte();
    else if (currentView === "calendrier") renderSettings();
  }

  function init() {
    const [view, period] = location.hash.replace("#", "").split("/");
    if (["planning", "decompte", "calendrier"].includes(view)) currentView = view;
    if (PERIOD_IDS.includes(period)) currentPeriod = period;
    showView(currentView);
    updateWho();
    if (REMOTE) startRemote();
    else startLocal();
    if (!myName()) setTimeout(askName, 400);
  }

  init();
})();
