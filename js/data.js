/*
 * Données de base du planning, reprises du fichier Excel
 * « Planning locuteur d'anglais 2027 ».
 * Pour l'année suivante, il suffit de modifier ce fichier
 * (ou les paramètres directement sur le site, onglet « Calendrier »).
 */

// Classes et couleurs : cycle 2 en dégradé froid (vert d'eau → violet), cycle 3 en dégradé chaud (jaune → corail)
const CLASSES = [
  { id: "CPA", cycle: 2, color: "#CDEFE3" },
  { id: "CPB", cycle: 2, color: "#A4E3D2" },
  { id: "CE1A", cycle: 2, color: "#74D0C1" },
  { id: "CE1B", cycle: 2, color: "#8EC5EE" },
  { id: "CE2A", cycle: 2, color: "#9DB0F2" },
  { id: "CE2B", cycle: 2, color: "#B497EA" },
  { id: "CM1A", cycle: 3, color: "#FFF0B3" },
  { id: "CM1B", cycle: 3, color: "#FFDE7A" },
  { id: "CM1C", cycle: 3, color: "#FFC56B" },
  { id: "CM1/CM2", cycle: 3, color: "#FFA65C" },
  { id: "CM2A", cycle: 3, color: "#FF8A65" },
  { id: "CM2B", cycle: 3, color: "#F2675C" },
];
const UNAVAILABLE = { id: "Indisponible", color: "#A4A4A4" };

const DAYS = [
  { key: "lun", label: "Lundi", plural: "Lundis" },
  { key: "mar", label: "Mardi", plural: "Mardis" },
  { key: "mer", label: "Mercredi", plural: "Mercredis" },
  { key: "jeu", label: "Jeudi", plural: "Jeudis" },
  { key: "ven", label: "Vendredi", plural: "Vendredis" },
];

// Grille horaire (onglets P1 à P5). « closed » = jours sans classe sur ce créneau.
// « only » = créneau réservé à un cycle (pendant la récré de l'autre cycle).
const GRID = [
  { start: "08:00", end: "08:15", min: 15 },
  { start: "08:15", end: "08:30", min: 15 },
  { start: "08:30", end: "08:45", min: 15 },
  { start: "08:45", end: "09:00", min: 15 },
  { start: "09:00", end: "09:15", min: 15 },
  { start: "09:15", end: "09:30", min: 15 },
  { start: "09:30", end: "09:45", min: 15, only: 3, recre: 2 }, // récré du cycle 2
  { start: "09:45", end: "10:00", min: 15, only: 2, recre: 3 }, // récré du cycle 3
  { start: "10:00", end: "10:15", min: 15 },
  { start: "10:15", end: "10:30", min: 15 },
  { start: "10:30", end: "10:45", min: 15 },
  { start: "10:45", end: "11:00", min: 15 },
  { start: "11:00", end: "11:15", min: 15, closed: ["mer"] },
  { start: "11:15", end: "11:30", min: 15, closed: ["mer"] },
  { start: "11:30", end: "13:00", pause: "Pause déjeuner" },
  { start: "13:00", end: "13:15", min: 15, closed: ["mer"] },
  { start: "13:15", end: "13:30", min: 15, closed: ["mer"] },
  { start: "13:30", end: "13:45", min: 15, closed: ["mer"] },
  { start: "13:45", end: "14:00", min: 15, closed: ["mer"] },
  { start: "14:00", end: "14:15", min: 15, only: 2, recre: 3, closed: ["mer"] }, // récré du cycle 3
  { start: "14:15", end: "14:20", min: 5, closed: ["mer"] },
  { start: "14:20", end: "14:35", min: 15, only: 3, recre: 2, closed: ["mer"] }, // récré du cycle 2
  { start: "14:35", end: "14:50", min: 15, closed: ["mer"] },
  { start: "14:50", end: "15:05", min: 15, closed: ["mer"] },
  { start: "15:05", end: "15:20", min: 15, closed: ["mer"] },
  { start: "15:20", end: "15:30", min: 10, closed: ["mer"] },
];

const PERIOD_IDS = ["P1", "P2", "P3", "P4", "P5"];

// Paramètres par défaut (onglet « Calendrier »)
const DEFAULT_SETTINGS = {
  quota: 71,
  periods: {
    P1: { start: "2027-02-15", end: "2027-04-02" },
    P2: { start: "2027-04-19", end: "2027-06-04" },
    P3: { start: "2027-06-21", end: "2027-08-06" },
    P4: { start: "2027-08-23", end: "2027-10-08" },
    P5: { start: "2027-10-25", end: "2027-12-10" },
  },
  holidays: {
    h01: { date: "2027-03-29", label: "Lundi de Pâques", exclude: true },
    h05: { date: "2027-05-06", label: "Ascension", exclude: true },
    h06: { date: "2027-05-07", label: "Pont de l'Ascension", exclude: true },
    h07: { date: "2027-05-17", label: "Lundi de Pentecôte", exclude: true },
    h08: { date: "2027-07-14", label: "Fête nationale", exclude: true },
    h14: { date: "2027-09-24", label: "Fête de la citoyenneté", exclude: true },
    h15: { date: "2027-11-01", label: "Toussaint", exclude: true },
    h16: { date: "2027-11-11", label: "Armistice 1918", exclude: true },
    h17: { date: "2027-11-12", label: "Pont de l'Armistice", exclude: true },
    m01: { date: "2027-03-03", label: "Conseil de cycle 1 — mercredi pédagogique sans élèves", exclude: true },
    m02: { date: "2027-04-28", label: "Conseil de cycle 2 — mercredi pédagogique sans élèves", exclude: true },
    m03: { date: "2027-06-30", label: "Conseil de cycle 3 — mercredi pédagogique sans élèves", exclude: true },
    m04: { date: "2027-09-01", label: "Conseil de cycle 4 — mercredi pédagogique sans élèves", exclude: true },
    m05: { date: "2027-11-24", label: "Conseil de cycle 5 — mercredi pédagogique sans élèves", exclude: true },
    m06: { date: "2027-03-24", label: "Animation pédagogique 1 — mercredi pédagogique sans élèves", exclude: true },
    m07: { date: "2027-05-26", label: "Animation pédagogique 2 — mercredi pédagogique sans élèves", exclude: true },
    m08: { date: "2027-07-28", label: "Animation pédagogique 3 — mercredi pédagogique sans élèves", exclude: true },
    m09: { date: "2027-09-15", label: "Animation pédagogique 4 — mercredi pédagogique sans élèves", exclude: true },
    m10: { date: "2027-11-03", label: "Animation pédagogique 5 — mercredi pédagogique sans élèves", exclude: true },
  },
};

// Période 1 telle qu'elle était déjà remplie dans le fichier Excel
const SEED_P1 = {"lun-0800":"CPA","mar-0800":"CPA","mer-0800":"CM1/CM2","jeu-0800":"CPA","ven-0800":"CPA","lun-0815":"CPA","mar-0815":"CPA","mer-0815":"CM1/CM2","jeu-0815":"CPA","ven-0815":"CPA","lun-0830":"CPA","mar-0830":"CPA","mer-0830":"CM1/CM2","jeu-0830":"CPA","ven-0830":"CPA","lun-0845":"CPB","mar-0845":"CPB","jeu-0845":"CPB","ven-0845":"CPB","lun-0900":"CPB","mar-0900":"CPB","jeu-0900":"CPB","ven-0900":"CPB","lun-0915":"CPB","mar-0915":"CPB","jeu-0915":"CPB","ven-0915":"CPB","lun-1000":"CM1A","mar-1000":"CM1/CM2","jeu-1000":"CM1B","ven-1000":"CM1C","lun-1015":"CM1A","mar-1015":"CM1/CM2","jeu-1015":"CM1B","ven-1015":"CM1C","lun-1030":"CM1A","mar-1030":"CM1/CM2","jeu-1030":"CM1B","ven-1030":"CM1C","lun-1045":"CE1B","mar-1045":"CE1B","jeu-1045":"CE1B","ven-1045":"CE1B","lun-1100":"CE1B","mar-1100":"CE1B","jeu-1100":"CE1B","ven-1100":"CE1B","lun-1115":"CE1B","mar-1115":"CE1B","jeu-1115":"CE1B","ven-1115":"CE1B","lun-1300":"CM2A","mar-1300":"CM2B","jeu-1300":"CE1A","ven-1300":"CE1A","lun-1315":"CM2A","mar-1315":"CM2B","jeu-1315":"CE1A","ven-1315":"CE1A","lun-1330":"CM2A","mar-1330":"CM2B","jeu-1330":"CE1A","ven-1330":"CE1A","lun-1345":"CM2A","mar-1345":"CM2B","jeu-1345":"CE1A","ven-1345":"CE1A","lun-1435":"CE2A","mar-1435":"CE2B","jeu-1435":"CE2A","ven-1435":"CE2B","lun-1450":"CE2A","mar-1450":"CE2B","jeu-1450":"CE2A","ven-1450":"CE2B","lun-1505":"CE2A","mar-1505":"CE2B","jeu-1505":"CE2A","ven-1505":"CE2B","lun-1520":"CE2A","mar-1520":"CE2B","jeu-1520":"CE2A","ven-1520":"CE2B"};
