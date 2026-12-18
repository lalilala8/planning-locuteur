/*
 * Veilleur : prévient les abonné·es quand un créneau se libère.
 * Appelé de deux façons :
 *   - tout de suite par le site, via la fonction Netlify (netlify/functions/veilleur.mjs) ;
 *   - toutes les 10 minutes par GitHub Actions, en filet de sécurité (veilleur/veilleur.mjs).
 * Un verrou dans la base empêche deux passages en même temps (donc tout doublon).
 *
 * Créneau libéré =
 *   - une séance effacée pour une semaine (« Effacer », cette semaine seulement) ;
 *   - une case vidée dans le planning habituel d'une période pas encore terminée.
 * « Indisponible » (Teva absent) ne déclenche rien.
 *
 * Ce qui a déjà été envoyé est noté dans la base, sous « notif », pour ne jamais prévenir deux fois.
 *
 * Variables : VAPID_PRIVATE_KEY (secret GitHub et Netlify, obligatoire sauf en essai)
 * Pour les essais : DB_URL, ESPACE, DRY_RUN=1 (affiche au lieu d'envoyer), NOW=2027-03-04T08:00:00Z
 */
import fs from "node:fs";
import vm from "node:vm";
import webpush from "web-push";

const ADRESSE_SITE = "https://lalilala8.github.io/planning-locuteur/";
const DAY = 86400000;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fichiers du site : sur place (GitHub), sinon téléchargés depuis le site (Netlify) */
async function fichierSite(nom) {
  try {
    return fs.readFileSync(new URL(`../js/${nom}`, import.meta.url), "utf8");
  } catch (e) {
    const r = await fetch(`${ADRESSE_SITE}js/${nom}?t=${Date.now()}`);
    if (!r.ok) throw new Error(`Lecture de ${nom} sur le site : ${r.status}`);
    return r.text();
  }
}

let CFG, D, DB, DRY, NOW, AUJ;

const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const parseDate = (s) => { const [y, m, d] = String(s).split("-").map(Number); return Date.UTC(y, m - 1, d); };
const isoOf = (t) => new Date(t).toISOString().slice(0, 10);
const h = (hhmm) => hhmm.replace(":", " h ");
const jourTexte = (t, label) => { const d = new Date(t), n = d.getUTCDate(); return `${label.toLowerCase()} ${n === 1 ? "1er" : n} ${MOIS[d.getUTCMonth()]}`; };

async function lire(chemin) {
  const r = await fetch(`${DB}/${chemin}.json`);
  if (!r.ok) throw new Error(`Lecture ${chemin} : ${r.status}`);
  return r.json();
}
async function ecrire(updates) {
  if (!Object.keys(updates).length) return;
  const r = await fetch(`${DB}.json`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(updates) });
  if (!r.ok) throw new Error(`Écriture : ${r.status} ${await r.text()}`);
}

const valeur = (c) => (!c ? "" : typeof c === "string" ? c : c.v || "");
const classesTexte = (v) => {
  const ids = String(v).split(",").map((x) => x.trim()).filter(Boolean);
  return ids.length > 1 ? ids.slice(0, -1).join(", ") + " et " + ids[ids.length - 1] : ids[0] || "";
};
function quiLibere(base, semaine) {
  if (!base) return "créneau disponible";
  if (base === D.UNAVAILABLE.id) return "Teva est finalement disponible";
  const plusieurs = base.includes(",");
  return semaine
    ? `${classesTexte(base)} ${plusieurs ? "annulent leur" : "annule sa"} séance`
    : `${classesTexte(base)} ${plusieurs ? "libèrent leur" : "libère son"} créneau habituel`;
}

/** Cases d'un jour, dans l'ordre, regroupées en blocs qui se suivent (récréations comprises : elles coupent les blocs) */
function blocs(dayKey, estLibre) {
  const out = [];
  let cur = null;
  for (const row of D.GRID) {
    const key = row.min && !(row.closed || []).includes(dayKey) ? dayKey + "-" + row.start.replace(":", "") : null;
    if (!key || !estLibre(key)) { cur = null; continue; }
    if (cur) { cur.end = row.end; cur.keys.push(key); continue; }
    cur = { start: row.start, end: row.end, keys: [key] };
    out.push(cur);
  }
  return out;
}

function semaines(per) {
  const start = parseDate(per.start), end = parseDate(per.end);
  const mon0 = start - ((new Date(start).getUTCDay() + 6) % 7) * DAY;
  const out = [];
  for (let t = mon0, n = 1; t <= end; t += 7 * DAY, n++) out.push({ n, mon: t });
  return out;
}

/** Un seul passage à la fois : verrou posé dans la base (écriture conditionnelle) */
async function prendreVerrou() {
  for (let essai = 0; essai < 4; essai++) {
    const r = await fetch(`${DB}/notif/verrou.json`, { headers: { "X-Firebase-ETag": "true" } });
    const etag = r.headers.get("etag");
    const pris = await r.json();
    if (!pris || Date.now() - pris > 60000) {
      const w = await fetch(`${DB}/notif/verrou.json`, { method: "PUT", headers: { "if-match": etag, "Content-Type": "application/json" }, body: JSON.stringify(Date.now()) });
      if (w.ok) return true;
    }
    await pause(2000);
  }
  return false;
}
const rendreVerrou = () => fetch(`${DB}/notif/verrou.json`, { method: "DELETE" }).catch(() => {});

export async function veiller(opts = {}) {
  const window = {};
  vm.runInNewContext(await fichierSite("config.js"), { window });
  CFG = window.PLANNING_CONFIG;
  D = vm.runInNewContext((await fichierSite("data.js")) + "\n;({ CLASSES, UNAVAILABLE, DAYS, GRID, PERIOD_IDS, DEFAULT_SETTINGS })");
  DB = (process.env.DB_URL || CFG.firebaseUrl).replace(/\/$/, "") + "/" + (process.env.ESPACE || CFG.espace);
  DRY = !!process.env.DRY_RUN;
  NOW = process.env.NOW ? new Date(process.env.NOW).getTime() : Date.now();
  // L'école n'est pas forcément sur l'heure UTC : on garde une marge d'une demi-journée
  AUJ = isoOf(NOW - 12 * 3600000);
  if (!(await prendreVerrou())) return { ok: true, message: "Un autre passage est en cours : il s'en occupe." };
  try {
    return await passage(opts);
  } finally {
    await rendreVerrou();
  }
}

async function passage({ source = "" } = {}) {
  const [settingsDb, planning, exceptions, abonnements, notif] = await Promise.all(
    ["settings", "planning", "exceptions", "abonnements", "notif"].map((c) => lire(c))
  );
  const settings = { periods: { ...D.DEFAULT_SETTINGS.periods, ...((settingsDb || {}).periods || {}) }, holidays: (settingsDb || {}).holidays || D.DEFAULT_SETTINGS.holidays };
  const sansClasse = new Set(Object.values(settings.holidays).filter((x) => x && x.exclude).map((x) => x.date));
  const updates = {};
  const messages = []; // { title, body, url, tag, par }
  const premiereFois = !notif;

  // 1) Planning habituel : cases qui avaient une classe et qui sont maintenant vides
  const photo = {};
  for (const pid of D.PERIOD_IDS) {
    photo[pid] = {};
    for (const [k, c] of Object.entries((planning || {})[pid] || {})) if (valeur(c)) photo[pid][k] = valeur(c);
  }
  if (!premiereFois) {
    const avant = (notif && notif.base) || {};
    for (const pid of D.PERIOD_IDS) {
      const per = settings.periods[pid];
      if (!per || per.end < AUJ) continue; // période terminée
      const libres = [];
      D.DAYS.forEach((d) => {
        for (const b of blocs(d.key, (k) => !!(avant[pid] || {})[k] && !photo[pid][k])) libres.push({ d, b, base: avant[pid][b.keys[0]] });
      });
      if (libres.length > 4) {
        messages.push({ title: `Planning habituel de la période ${pid.slice(1)} modifié`, body: `${libres.length} créneaux se sont libérés. Touchez pour voir le planning.`, url: `./#planning/${pid}`, tag: `base-${pid}` });
      } else {
        for (const { d, b, base } of libres)
          messages.push({
            title: `Créneau libre chaque ${d.label.toLowerCase()} · période ${pid.slice(1)}`,
            body: `${h(b.start)} – ${h(b.end)} · ${quiLibere(base, false)}. Touchez pour le réserver.`,
            url: `./#planning/${pid}`,
            tag: `base-${pid}-${b.keys[0]}`,
          });
      }
    }
  }
  updates["notif/base"] = photo;

  // 2) Séances effacées pour une semaine (« retire »)
  const envoyes = (notif && notif.envoyes) || {};
  const blocsSemaine = [];
  for (const pid of D.PERIOD_IDS) {
    const per = settings.periods[pid];
    if (!per) continue;
    const parSemaine = (exceptions || {})[pid] || {};
    for (const w of semaines(per)) {
      const ex = parSemaine["w" + w.n] || {};
      const dejaVus = ((envoyes[pid] || {})["w" + w.n]) || {};
      // Une case déjà annoncée qui n'est plus libre (reprise par une classe) pourra être annoncée de nouveau
      for (const k of Object.keys(dejaVus)) if (!(ex[k] && ex[k].retire)) updates[`notif/envoyes/${pid}/w${w.n}/${k}`] = null;
      D.DAYS.forEach((d, c) => {
        const t = w.mon + c * DAY, iso = isoOf(t);
        const ok = iso >= per.start && iso <= per.end && !sansClasse.has(iso);
        for (const b of blocs(d.key, (k) => !!(ex[k] && ex[k].retire))) {
          const nouveaux = b.keys.filter((k) => !dejaVus[k]);
          if (!nouveaux.length) continue;
          for (const k of nouveaux) updates[`notif/envoyes/${pid}/w${w.n}/${k}`] = NOW;
          if (premiereFois || !ok || iso < AUJ) continue; // passé, jour sans classe ou première mise en route : on note sans prévenir
          const base = valeur(((planning || {})[pid] || {})[b.keys[0]]);
          blocsSemaine.push({
            title: `Créneau libre · ${jourTexte(t, d.label)}`,
            body: `${h(b.start)} – ${h(b.end)} · ${quiLibere(base, true)} (semaine ${w.n}). Touchez pour le réserver.`,
            url: `./#planning/${pid}/${w.n}/${b.keys[0]}`,
            tag: `${pid}-w${w.n}-${b.keys[0]}`,
            par: (ex[b.keys[0]] || {}).by || "",
          });
        }
      });
    }
  }
  if (blocsSemaine.length > 3) {
    messages.push({ title: `${blocsSemaine.length} créneaux libres`, body: blocsSemaine.slice(0, 3).map((m) => m.title.replace("Créneau libre · ", "") + " " + m.body.split(" · ")[0]).join(" ; ") + "… Touchez pour voir le planning.", url: blocsSemaine[0].url, tag: "plusieurs" });
  } else messages.push(...blocsSemaine);

  // 3) Envoi à chaque téléphone abonné
  const abos = Object.entries(abonnements || {}).filter(([, a]) => a && a.endpoint && a.keys);
  const bilan = `${source ? "[" + source + "] " : ""}${premiereFois ? "Première mise en route (rien n'est envoyé). " : ""}${messages.length} notification(s), ${abos.length} abonné·e(s).`;
  console.log(bilan);
  if (messages.length && abos.length) {
    if (!DRY) {
      if (!process.env.VAPID_PRIVATE_KEY) throw new Error("Le secret VAPID_PRIVATE_KEY manque dans les réglages GitHub.");
      webpush.setVapidDetails(ADRESSE_SITE, CFG.vapidPublicKey, process.env.VAPID_PRIVATE_KEY);
    }
    for (const m of messages) {
      for (const [id, a] of abos) {
        if (m.par && a.nom && m.par.trim().toLowerCase() === a.nom.trim().toLowerCase()) continue; // pas à la personne qui a libéré le créneau
        const charge = JSON.stringify({ title: m.title, body: m.body, url: m.url, tag: m.tag });
        if (DRY) { console.log(`→ ${a.nom || id} : ${m.title} | ${m.body} | ${m.url}`); continue; }
        try {
          await webpush.sendNotification({ endpoint: a.endpoint, keys: a.keys }, charge, { TTL: 86400, urgency: "high" });
        } catch (e) {
          if (e.statusCode === 404 || e.statusCode === 410) updates[`abonnements/${id}`] = null; // téléphone désabonné
          else console.log(`Échec pour ${a.nom || id} : ${e.statusCode || ""} ${e.body || e.message}`);
        }
      }
    }
  } else if (DRY) for (const m of messages) console.log(`(personne d'abonné) ${m.title} | ${m.body}`);
  updates["notif/vu"] = NOW;
  await ecrire(updates);
  return { ok: true, message: bilan, notifications: messages.length };
}
