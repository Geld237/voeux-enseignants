/**
 * Fiche de vœux au format Excel.
 *
 * - buildFicheWorkbook : modèle à envoyer aux enseignants qui préfèrent Excel (listes déroulantes
 *   pour les ressources, types, durées, disponibilités…), éventuellement pré-rempli à leur nom.
 * - parseFicheWorkbook : relit une fiche renvoyée et la transforme en fiche de l'application
 *   (même format que le formulaire en ligne), avec la liste des points à vérifier.
 */
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { db } from '../db/connection.js';
import { EVALUATION_KINDS, hoursRuleText, RHYTHMS, ROOM_NEEDS, sessionPlanText, sessionPlanHours, parseSchedule, scheduleHoursPerGroup, scheduleToText, scheduleWeeks, courseGroups, emptyDraft, normalizeDraft, remapAvailability, slotKey, validateSubmission, wishSchema } from '../../shared/schemas.js';

const FORMAT_VERSION = '1';
const LEVELS = { preferred: 'Préféré', possible: 'Possible', avoid: 'À éviter', unavailable: 'Impossible' };
const YES_NO = ['Oui', 'Non'];
const fmtH = (h) => (Number.isInteger(h) ? `${h}h` : `${Math.floor(h)}h${String(Math.round((h % 1) * 60)).padStart(2, '0')}`);
const courseLabel = (c) => `${c.code} — ${c.title}`;
const WISH_ROWS = 40;

const BLUE = 'FF0066D6';
const GREY = 'FFF2F2F7';
const headerStyle = (cell) => {
  cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BLUE } };
  cell.alignment = { vertical: 'middle', wrapText: true };
};
const inputFill = (cell) => {
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
  cell.border = { top: { style: 'thin', color: { argb: 'FFC7C7CC' } }, bottom: { style: 'thin', color: { argb: 'FFC7C7CC' } }, left: { style: 'thin', color: { argb: 'FFC7C7CC' } }, right: { style: 'thin', color: { argb: 'FFC7C7CC' } } };
};
const list = (ref) => ({ type: 'list', allowBlank: true, showErrorMessage: true, errorTitle: 'Valeur non prévue', error: 'Choisissez une valeur dans la liste.', formulae: [ref] });

/** Absence : « matin », « 10h-12h »… (colonne Moment de la fiche Excel) */
function absenceMoment(e) {
  const p = e.period || 'day';
  if (p === 'day') return '';
  if (p === 'hours') return e.start && e.end ? `${e.start.replace(':', 'h')}-${e.end.replace(':', 'h')}` : '';
  return { morning: 'Matin', lunch: 'Midi', afternoon: 'Après-midi', evening: 'Fin de journée' }[p];
}
function parseMoment(raw) {
  const t = String(raw || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  if (!t || /^(toute? (la )?)?journee|^jour/.test(t)) return { period: 'day', start: null, end: null };
  if (/^matin/.test(t)) return { period: 'morning', start: null, end: null };
  if (/^midi/.test(t)) return { period: 'lunch', start: null, end: null };
  if (/^(apres[- ]?midi|aprem|a-?m)/.test(t)) return { period: 'afternoon', start: null, end: null };
  if (/^(soir|fin de journee)/.test(t)) return { period: 'evening', start: null, end: null };
  const m = t.match(/^(?:de )?(\d{1,2})\s*[h:]\s*(\d{2})?\s*(?:-|a|à)\s*(\d{1,2})\s*[h:]?\s*(\d{2})?$/);
  if (m) {
    const f = (h, mm) => `${String(Number(h)).padStart(2, '0')}:${mm || '00'}`;
    const start = f(m[1], m[2]);
    const end = f(m[3], m[4]);
    if (end > start) return { period: 'hours', start, end };
  }
  return null;
}
const plain = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
const idName = (id) => { const t = db.prepare('SELECT last_name, first_name FROM teachers WHERE id = ?').get(id); return t ? `${t.last_name} ${t.first_name}` : `#${id}`; };
function coTeacherNames(w) {
  const ids = w.coTeacherIds || [];
  const names = ids.length ? db.prepare(`SELECT last_name, first_name FROM teachers WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((t) => `${t.last_name} ${t.first_name}`) : [];
  return [...names, w.coTeachers, w.coAny ? 'Indifférent' : ''].filter(Boolean).join(', ');
}
/** « Martin Claire, M. Dupont, X » → enseignants reconnus (nom + prénom, ou nom seul s'il est unique) et le reste. */
export function matchColleagues(text) {
  const all = db.prepare('SELECT id, last_name, first_name FROM teachers').all().map((t) => ({ id: t.id, last: plain(t.last_name), first: plain(t.first_name) }));
  const ids = [];
  const rest = [];
  for (const part of String(text).split(/[,;/\n]+| et /).map((x) => x.trim()).filter(Boolean)) {
    const p = plain(part.replace(/^(m|mme|mr|mlle|monsieur|madame|dr|pr)\.?\s+/i, ''));
    const full = all.filter((t) => p === `${t.last} ${t.first}` || p === `${t.first} ${t.last}`);
    const last = all.filter((t) => p === t.last);
    const hit = full.length === 1 ? full[0] : !full.length && last.length === 1 ? last[0] : null;
    if (hit) ids.push(hit.id);
    else rest.push(part);
  }
  return { ids, rest };
}

export async function buildFicheWorkbook({ campaign, courses, teacher = null, draft = null }) {
  const cfg = campaign.config;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Vœux enseignants';

  /* --- Listes (cachées) --- */
  const L = wb.addWorksheet('Listes', { state: 'veryHidden' });
  const columns = {
    A: courses.map(courseLabel),
    B: cfg.statuses.map((s) => s.label),
    C: ['CM', 'TD', 'TP'],
    D: cfg.sessionLengths.map(fmtH),
    E: Object.values(RHYTHMS),
    F: Object.values(EVALUATION_KINDS),
    G: Object.values(LEVELS),
    H: YES_NO,
    I: ['Indifférent', '1', '2', '3', '4', '5'],
    J: ['Indifférent', 'Pas nécessaire', '45 min', '1 h'],
  };
  for (const [col, values] of Object.entries(columns)) values.forEach((v, i) => (L.getCell(`${col}${i + 1}`).value = v));
  const ref = (col) => `Listes!$${col}$1:$${col}$${Math.max(1, columns[col].length)}`;

  /* --- Mode d'emploi --- */
  const A = wb.addWorksheet('Mode d’emploi', { properties: { tabColor: { argb: BLUE } } });
  A.getColumn(1).width = 110;
  [
    [`Fiche de vœux — ${campaign.label}`, { bold: true, size: 16 }],
    [`Date limite de réponse : ${new Date(campaign.closesAt).toLocaleDateString('fr-FR')}`, { bold: true }],
    [''],
    ['1. Onglet « Enseignant » : vos coordonnées et votre statut.'],
    ['2. Onglet « Vœux » : une ligne par intervention. Pour une ressource en CM et en TD, faites deux lignes avec le même code.'],
    ['   • Ressource : choisissez dans la liste (code — intitulé).'],
    ['   • Groupes : par exemple « TD1, TD2 », ou « Indifférent 2 » pour deux groupes au choix. Laissez vide pour un CM.'],
    ['   • Semaines : par exemple « 37-43, 45 », ou « Indifférent ».'],
    ['   • Rythme « Personnalisé » par séance (coordination de SAÉ) : « 37-45 | séance 1 : 3h avec NOM Prénom (1re semaine) ; séance 2 : 2h seul ; séance 3 : 2h juste NOM Prénom (sans moi) ; séance 4 : 3h avec NOM Prénom (dernière semaine) ».'],
    ['   • Rythme « Personnalisé » : écrivez les heures exactes dans la colonne Semaines, par semaine ou par date : « S37 : 3h ; S38 : 1h30 ; 10/09 : 2h ». Pour un seul groupe, mettez-le devant : « [TD1] S37 : 3h ; [TD2] S38 : 1h30 ».'],
    ['3. Onglet « Disponibilités » : choisissez un niveau pour chaque case (Préféré, Possible, À éviter, Impossible). Toutes les cases doivent être remplies.'],
    ['4. Onglet « Organisation » : vos préférences (facultatif).'],
    [''],
    ['Renvoyez ensuite ce fichier à l’équipe programme : il sera importé directement dans le logiciel.'],
    ['Ne modifiez pas le nom des onglets ni l’ordre des colonnes.', { italic: true, color: { argb: 'FF6E6E73' } }],
  ].forEach(([text, font], i) => {
    const c = A.getCell(`A${i + 1}`);
    c.value = text;
    if (font) c.font = font;
  });

  /* --- Enseignant --- */
  const E = wb.addWorksheet('Enseignant');
  E.getColumn(1).width = 34;
  E.getColumn(2).width = 60;
  const status = cfg.statuses.find((s) => s.value === draft?.teacherStatus);
  const rowsE = [
    ['Nom', teacher?.lastName || ''],
    ['Prénom', teacher?.firstName || ''],
    ['E-mail', teacher?.contactEmail || teacher?.email || ''],
    ['Téléphone', teacher?.phone || ''],
    ['Statut', status?.label || ''],
    ['Employeur / activité principale (vacataires)', draft?.mainEmployer || ''],
    ['Autres engagements', draft?.otherCommitments || ''],
  ];
  rowsE.forEach(([k, v], i) => {
    E.getCell(`A${i + 1}`).value = k;
    E.getCell(`A${i + 1}`).font = { bold: true };
    const c = E.getCell(`B${i + 1}`);
    c.value = v;
    inputFill(c);
  });
  E.getCell('B5').dataValidation = list(ref('B'));

  /* --- Vœux --- */
  const V = wb.addWorksheet('Vœux', { views: [{ state: 'frozen', ySplit: 1 }] });
  const head = ['Ressource / SAÉ', 'Type', 'Groupes', 'Heures par groupe', 'Durée d’une séance', 'Semaines', 'Rythme',
    'Évaluation', 'Durée évaluation (h)', 'Semaine(s) évaluation', 'Besoins de salle', 'Co-intervenant(s)', 'Remarque'];
  const widths = [52, 8, 18, 12, 12, 18, 26, 34, 12, 14, 26, 22, 36];
  head.forEach((h, i) => {
    const c = V.getCell(1, i + 1);
    c.value = h;
    headerStyle(c);
    V.getColumn(i + 1).width = widths[i];
  });
  V.getRow(1).height = 32;
  const existing = [];
  for (const w of draft?.wishes || []) {
    const course = courses.find((c) => c.id === w.courseId);
    if (!course) continue;
    w.interventions.forEach((iv, k) => existing.push({ course, iv, w, first: k === 0 }));
  }
  for (let r = 2; r <= WISH_ROWS + 1; r += 1) {
    for (let col = 1; col <= head.length; col += 1) inputFill(V.getCell(r, col));
    V.getCell(r, 1).dataValidation = list(ref('A'));
    V.getCell(r, 2).dataValidation = list(ref('C'));
    V.getCell(r, 5).dataValidation = list(ref('D'));
    V.getCell(r, 7).dataValidation = list(ref('E'));
    V.getCell(r, 8).dataValidation = list(ref('F'));
    const e = existing[r - 2];
    if (e) {
      const { course, iv, w, first } = e;
      // Évaluation, salles, co-intervenants et remarque concernent la ressource : écrits une seule fois.
      V.getRow(r).values = [
        courseLabel(course), iv.type, iv.type === 'CM' ? '' : iv.groups.length ? iv.groups.join(', ') : `Indifférent ${iv.anyGroups || 1}`,
        iv.hoursPerGroup, fmtH(iv.sessionLength), iv.rhythm === 'custom' && iv.customMode === 'sessions' ? `${iv.anyWeeks ? 'Indifférent' : weeksToText(iv.weeks)} | ${sessionPlanText(iv.sessionPlan, idName)}` : iv.rhythm === 'custom' ? scheduleToText(iv.schedule) : iv.anyWeeks ? 'Indifférent' : weeksToText(iv.weeks), RHYTHMS[iv.rhythm],
        ...(first ? [EVALUATION_KINDS[w.evaluation.kind], w.evaluation.duration || '', weeksToText(w.evaluation.weeks),
          (w.rooms || []).map((k) => ROOM_NEEDS[k]).join(', '), coTeacherNames(w), w.note || ''] : []),
      ];
    }
  }

  /* --- Disponibilités --- */
  const D = wb.addWorksheet('Disponibilités');
  D.getColumn(1).width = 16;
  cfg.days.forEach((d, i) => {
    const c = D.getCell(1, i + 2);
    c.value = d.label;
    headerStyle(c);
    D.getColumn(i + 2).width = 14;
  });
  headerStyle(D.getCell(1, 1));
  D.getCell(1, 1).value = 'Créneau';
  cfg.slots.forEach((s, j) => {
    D.getCell(j + 2, 1).value = s.replace('-', ' – ').replaceAll(':', 'h');
    D.getCell(j + 2, 1).font = { bold: true };
    cfg.days.forEach((d, i) => {
      const c = D.getCell(j + 2, i + 2);
      inputFill(c);
      c.dataValidation = list(ref('G'));
      const lvl = draft?.availability?.[slotKey(d.key, s)];
      if (lvl) c.value = LEVELS[lvl];
    });
  });
  let row = cfg.slots.length + 3;
  const field = (label, value, validation) => {
    D.getCell(row, 1).value = label;
    D.getCell(row, 1).font = { bold: true };
    D.mergeCells(row, 1, row, 3);
    const c = D.getCell(row, 4);
    c.value = value ?? '';
    inputFill(c);
    if (validation) c.dataValidation = validation;
    row += 1;
  };
  field('Je peux commencer à 8h00', draft?.early8h ? 'Oui' : '', list(ref('H')));
  field('Disponible à partir de la semaine (n°)', draft?.availableFromWeek || '');
  D.getCell(row - 1, 4).numFmt = '@';
  // précisions à l'heure près et autres semaines types (saisies dans l'application) : rappelées en texte
  const extra = [
    ...(draft?.availabilityHours || []).map((r) => `À l’heure près : ${hoursRuleText(r)}`),
    ...(draft?.availabilityPatterns || []).map((p) => `Semaines ${weeksToText(p.weeks)} : grille propre à ces semaines (voir l’application)${(p.hours || []).length ? ` ; ${p.hours.map(hoursRuleText).join(' ; ')}` : ''}`),
  ];
  field('Précisions', [draft?.availabilityNote || '', ...extra].filter(Boolean).join('\n'));
  row += 1;
  ['Absence : du (jj/mm/aaaa)', 'au (jj/mm/aaaa)', 'Motif', 'Moment (journée, matin, midi, après-midi, fin de journée ou 10h-12h)', 'Type : Absence ou Disponible (disponibilité exceptionnelle)'].forEach((h, i) => {
    const c = D.getCell(row, i + 1);
    c.value = h;
    headerStyle(c);
  });
  D.getColumn(3).width = 16;
  row += 1;
  for (let k = 0; k < 6; k += 1, row += 1) {
    const ex = draft?.exceptions?.[k];
    [1, 2, 3, 4, 5].forEach((col) => inputFill(D.getCell(row, col)));
    [1, 2].forEach((col) => (D.getCell(row, col).numFmt = 'dd/mm/yyyy'));
    D.getCell(row, 5).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Absence,Disponible"'] };
    if (ex) D.getRow(row).values = [isoToFr(ex.from), isoToFr(ex.to), ex.note || '', absenceMoment(ex), ex.kind === 'available' ? 'Disponible' : 'Absence'];
  }

  /* --- Organisation --- */
  const O = wb.addWorksheet('Organisation');
  O.getColumn(1).width = 52;
  O.getColumn(2).width = 40;
  const o = draft?.organisation || {};
  const lunchLabel = { none: 'Pas nécessaire', 30: '45 min', 45: '45 min', 60: '1 h' };
  [
    ['Nombre de jours de présence maximum', o.maxDays || '', list(ref('I'))],
    ['Regrouper mes groupes sur une même demi-journée', o.sameHalfDay ? 'Oui' : '', list(ref('H'))],
    ['Arriver au plus tôt à (ex. 9h00)', o.earliestStart?.replace(':', 'h') || ''],
    ['Finir au plus tard à (ex. 16h30)', o.latestEnd?.replace(':', 'h') || ''],
    ['Durée maximale d’affilée avec un même groupe (h)', o.maxSameGroup || ''],
    ['Pause déjeuner', o.lunch ? lunchLabel[o.lunch] : '', list(ref('J'))],
    ['Quart d’heure de pause entre deux cours nécessaire', o.quarterBreak === 'yes' ? 'Oui' : o.quarterBreak === 'no' ? 'Non' : '', list(ref('H'))],
    ['Heures de cours maximum par jour (h)', o.maxHoursPerDay || ''],
    ['Autres précisions', draft?.comment || ''],
  ].forEach(([label, value, validation], i) => {
    O.getCell(i + 1, 1).value = label;
    O.getCell(i + 1, 1).font = { bold: true };
    const c = O.getCell(i + 1, 2);
    c.value = value;
    if (i === 2 || i === 3) c.numFmt = '@';
    inputFill(c);
    if (validation) c.dataValidation = validation;
  });

  /* --- Métadonnées (cachées) --- */
  const M = wb.addWorksheet('_meta', { state: 'veryHidden' });
  M.getCell('A1').value = 'voeux-enseignants';
  M.getCell('A2').value = FORMAT_VERSION;
  M.getCell('A3').value = campaign.id;
  M.getCell('A4').value = teacher?.id ?? '';

  wb.views = [{ activeTab: 1 }];
  return wb.xlsx.writeBuffer();
}

/* ======================= Lecture d'une fiche renvoyée ======================= */

const MAX_TEXT = 1000;
function textOf(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    // Heure saisie comme heure Excel (date 30/12/1899) → « 09:00 »
    if (v.getUTCFullYear() < 1901) return v.toISOString().slice(11, 16);
    return v.toISOString().slice(0, 10);
  }
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map((t) => t.text).join('');
    if (v.text !== undefined) return textOf(v.text);
    if (v.result !== undefined) return textOf(v.result);
    if (v.hyperlink) return String(v.hyperlink);
    return '';
  }
  return String(v);
}
const text = (cell) => textOf(cell?.value).replace(/^mailto:/i, '').trim().slice(0, MAX_TEXT);
const num = (s) => {
  const raw = String(s).toLowerCase().replace(/\s/g, '');
  const min = raw.match(/^(\d+)(?:min|mn|minutes?)$/);
  if (min) return Number(min[1]) / 60;
  const t = raw.replace(/^s(?=\d)/, '').replace(/h$/, '').replace(',', '.');
  if (!t) return null;
  const hm = t.match(/^(\d+)h(\d{1,2})$/);
  if (hm) return Number(hm[1]) + Number(hm[2]) / 60;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
};
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

export { norm };
export function weeksToText(weeks = []) {
  const ws = [...weeks];
  const parts = [];
  for (let i = 0; i < ws.length; i += 1) {
    let j = i;
    while (j + 1 < ws.length && ws[j + 1] === ws[j] + 1) j += 1;
    parts.push(i === j ? String(ws[i]) : `${ws[i]}-${ws[j]}`);
    i = j;
  }
  return parts.join(', ');
}
function parseWeeks(s, config) {
  // « S3 à S7 », « S3-S10 », « S3, S5 et S8 », « semaines 3 au 7 », « indifférent »…
  const t = norm(s).replace(/[\u2010-\u2015]/g, '-').replace(/\b(semaines?|sem\.?)\s*/g, 's').replace(/\s*(?:-|\ba\b|\bau\b)\s*/g, '-')
    .replace(/\b(et|puis|ainsi que|plus)\b/g, ',').replace(/\.$/, '').trim();
  if (!t) return { weeks: [], any: false };
  if (t.startsWith('indiff') || t === 'au choix' || /^tou(te|s)/.test(t)) return { weeks: [], any: true };
  const known = config.weeks.map((w) => w.week);
  const out = new Set();
  const named = new Set(); // semaines écrites (isolées ou bornes d'une plage) : les vacances au milieu d'une plage sont normales
  // « 3-4-5-8-9-10 » : liste de semaines séparées par des tirets (plus de deux nombres) → semaines isolées
  const parts = t.replace(/s/g, '').split(/[,;/ ]+/).filter(Boolean)
    .flatMap((p) => (/^\d{1,2}(-\d{1,2}){2,}$/.test(p) ? p.split('-') : [p]));
  for (const part of parts) {
    const m = part.match(/^(\d{1,2})(?:-|a|à)(\d{1,2})$/);
    if (m) {
      // plage dans l'ordre du calendrier (gère S45-S2 par-dessus le Nouvel An)
      const a = known.indexOf(Number(m[1]));
      const b = known.indexOf(Number(m[2]));
      if (a >= 0 && b >= a) { known.slice(a, b + 1).forEach((w) => out.add(w)); named.add(Number(m[1])).add(Number(m[2])); }
      else return { error: `semaines « ${s} » non comprises` };
    } else if (/^\d{1,2}$/.test(part)) { out.add(Number(part)); named.add(Number(part)); }
    else return { error: `semaines « ${s} » non comprises` };
  }
  const selectable = new Set(config.weeks.filter((w) => w.kind !== 'holiday').map((w) => w.week));
  const dropped = [...named].filter((w) => !selectable.has(w));
  return { weeks: [...out].filter((w) => selectable.has(w)), any: false, dropped };
}
const frToIso = (s) => {
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (/^\d{5}(\.\d+)?$/.test(s) && Number(s) > 30000 && Number(s) < 80000) {
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86_400_000).toISOString().slice(0, 10);
  }
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!m) return '';
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
};
function isoToFr(iso) {
  return iso ? iso.split('-').reverse().join('/') : '';
}
const hhmm = (s) => {
  if (/^0?\.\d+$/.test(s)) {
    const m = Math.round(Number(s) * 24 * 60);
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  }
  const m = norm(s).match(/^(\d{1,2})\s*[h:]\s*(\d{2})?$/);
  return m ? `${m[1].padStart(2, '0')}:${m[2] || '00'}` : null;
};

/**
 * @returns {{ teacher: {lastName, firstName, email, phone}, teacherIdHint, draft, issues: string[], validation }}
 */
export async function parseFicheWorkbook(buffer, { campaign, courses, allCourses = null }) {
  const cfg = campaign.config;
  let wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch {
    // Certains logiciels (Google Sheets, LibreOffice, scripts) écrivent les commentaires de cellule d'une façon
    // que la lecture n'accepte pas : on réessaie sans les commentaires (ils ne servent pas à l'import).
    try {
      wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await withoutComments(buffer));
    } catch {
      throw new Error('Ce fichier n’est pas un classeur Excel (.xlsx) lisible.');
    }
  }
  const sheet = (name) => wb.worksheets.find((w) => norm(w.name) === norm(name));
  // Fiche du département (« FICHE DE VŒUX 2026/27 », NOM / Prénom / Mail, tableau CM-TD-TP, grille coloriée)
  const dept = !sheet('Enseignant') && wb.worksheets.find((w) => findCell(w, (t) => t === 'code ressource' || t.startsWith('fiche de voeux') || t.startsWith('fiche de vœux')));
  themeColors = readThemeColors(wb);
  if (dept) return parseDepartmentSheet(dept, { campaign, courses, allCourses });
  const E = sheet('Enseignant');
  const V = sheet('Vœux') || sheet('Voeux');
  const D = sheet('Disponibilités');
  const O = sheet('Organisation');
  if (!E || !V || !D) throw new Error('Ce fichier ne suit pas le modèle de fiche de vœux (onglets « Enseignant », « Vœux », « Disponibilités » introuvables).');
  const issues = [];
  const draft = emptyDraft();

  /* Enseignant */
  const teacher = {
    lastName: text(E.getCell('B1')), firstName: text(E.getCell('B2')), email: text(E.getCell('B3')).toLowerCase(), phone: text(E.getCell('B4')),
  };
  const stText = text(E.getCell('B5'));
  draft.teacherStatus = matchStatus(stText, cfg.statuses);
  if (stText && !draft.teacherStatus) issues.push(`Statut « ${stText} » non reconnu : statut déjà connu conservé.`);
  draft.mainEmployer = text(E.getCell('B6')).slice(0, 200);
  draft.otherCommitments = text(E.getCell('B7'));
  const meta = sheet('_meta');
  const ours = meta && text(meta.getCell('A1')) === 'voeux-enseignants';
  const teacherIdHint = ours ? Number(text(meta.getCell('A4'))) || null : null;
  if (ours && Number(text(meta.getCell('A3'))) !== campaign.id) issues.push('Cette fiche a été préparée pour une autre campagne : vérifiez les ressources et les semaines.');

  /* Vœux */
  const byLabel = new Map();
  for (const c of courses) {
    byLabel.set(norm(courseLabel(c)), c);
    byLabel.set(norm(c.code), c);
    if (c.apogee) byLabel.set(norm(c.apogee), c);
  }
  const rhythmBy = Object.fromEntries(Object.entries(RHYTHMS).map(([k, v]) => [norm(v), k]));
  const evalBy = Object.fromEntries(Object.entries(EVALUATION_KINDS).map(([k, v]) => [norm(v), k]));
  const roomBy = { ...Object.fromEntries(Object.entries(ROOM_NEEDS).map(([k, v]) => [norm(v), k])),
    'en ligne': 'online', 'cours en ligne': 'online', distanciel: 'online', 'a distance': 'online', visio: 'online' };
  const wishes = new Map();
  const lastRow = Math.min(V.actualRowCount ? V.rowCount : 1, WISH_ROWS + 200);
  if (V.rowCount > WISH_ROWS + 200) issues.push(`Vœux : seules les ${WISH_ROWS + 200} premières lignes sont lues.`);
  for (let r = 2; r <= lastRow; r += 1) {
    const cells = Array.from({ length: 13 }, (_, i) => text(V.getCell(r, i + 1)));
    if (cells.every((c) => !c)) continue;
    const where = `Vœux, ligne ${r}`;
    const label = cells[0];
    const course = byLabel.get(norm(label)) || byLabel.get(norm(label.split(/\s[—–-]\s/)[0] || ''));
    if (!course) {
      issues.push(`${where} : ressource « ${label || '(vide)'} » introuvable dans le catalogue — ligne ignorée.`);
      continue;
    }
    const type = cells[1].toUpperCase();
    if (!['CM', 'TD', 'TP'].includes(type)) {
      issues.push(`${where} : type « ${cells[1]} » invalide (CM, TD ou TP) — ligne ignorée.`);
      continue;
    }
    const w = wishes.get(course.id) || normalizeDraft({ wishes: [{ courseId: course.id }] }).wishes[0];
    if (w.interventions.some((iv) => iv.type === type)) {
      issues.push(`${where} : ${course.code} ${type} apparaît deux fois — seule la première ligne est gardée.`);
      continue;
    }
    // groupes
    let groups = [];
    let anyGroups = null;
    const g = norm(cells[2]);
    if (type !== 'CM' && g) {
      const m = g.match(/^(?:indiff\w*|au choix)\s*(\d+)?$/) || g.match(/^(\d+)\s*(?:groupes?)?\s*(?:au choix|indiff\w*)$/);
      if (m) anyGroups = Math.min(20, Number(m[1] || 1));
      else {
        const known = new Set(courseGroups(cfg.groupList, course, type).map((x) => x.name));
        groups = [...new Set(cells[2].split(/[,;/]+/).map((x) => x.trim().slice(0, 20)).filter(Boolean))];
        if (groups.length > 20) {
          issues.push(`${where} : plus de 20 groupes, seuls les 20 premiers sont gardés.`);
          groups = groups.slice(0, 20);
        }
        const unknown = groups.filter((x) => !known.has(x));
        if (unknown.length) issues.push(`${where} : groupe(s) ${unknown.join(', ')} inconnu(s) en ${course.semester} — à vérifier.`);
      }
    }
    let hours = num(cells[3]);
    if (Number.isNaN(hours)) issues.push(`${where} : heures « ${cells[3]} » illisibles.`);
    else if (hours !== null && (hours < 0 || hours > 500)) {
      issues.push(`${where} : ${cells[3]} heures, valeur impossible — mise à 0, à corriger.`);
      hours = 0;
    }
    let len = num(cells[4]);
    if (cells[4] && !(Number.isFinite(len) && len >= 0.5 && len <= 9)) {
      issues.push(`${where} : durée de séance « ${cells[4]} » non comprise — durée par défaut utilisée.`);
      len = null;
    }
    const bySession = /s[eé]ance\s*\d+\s*[:=]/i.test(String(cells[5]));
    const rhythm = rhythmBy[norm(cells[6])] || (bySession || (/^(s\d|\d{1,2}\/\d)/i.test(String(cells[5]).trim()) && /[:=]/.test(String(cells[5]))) ? 'custom' : 'weekly');
    if (rhythm === 'custom' && bySession) {
      // « 37-45 | séance 1 : 3h avec Martin Claire (1re semaine) ; séance 2 : 2h seul ; … »
      const [left, right] = String(cells[5]).includes('|') ? String(cells[5]).split('|') : ['Indifférent', String(cells[5])];
      const weeks = parseWeeks(left.trim() || 'Indifférent', cfg);
      if (weeks.error) issues.push(`${where} : ${weeks.error}.`);
      const sessionPlan = [];
      for (const part of right.split(/[;\n]+/).map((x) => x.trim()).filter(Boolean)) {
        const m = part.match(/^s[eé]ance\s*\d+\s*[:=]\s*(\d+(?:[.,]\d+)?)\s*(?:h\s*(\d{2})?)?\s*(.*)$/i);
        if (!m) { issues.push(`${where} : séance « ${part} » non comprise (ex. « séance 1 : 3h avec Martin Claire (1re semaine) »).`); continue; }
        let rest = m[3].trim();
        const at = /\((?:la )?(1re|1ère|premi)/i.test(rest) ? 'first' : /\((?:la )?derni/i.test(rest) ? 'last' : 'any';
        rest = rest.replace(/\([^)]*\)/g, '').trim();
        let ids = [];
        const withAny = /un coll[eè]gue [àa] d[ée]finir/i.test(rest);
        rest = rest.replace(/,?\s*un coll[eè]gue [àa] d[ée]finir/i, '').trim();
        const without = /^(juste|sans moi)\b/i.test(rest);
        if (/^(avec|juste|sans moi)\b/i.test(rest)) {
          const r = matchColleagues(rest.replace(/^(avec|juste|sans moi,?)\s*/i, ''));
          ids = r.ids;
          if (r.rest.length) issues.push(`${where} : co-intervenant(s) « ${r.rest.join(', ')} » absent(s) de la liste des enseignants — séance gardée sans eux.`);
        }
        const hrs = Number(m[1].replace(',', '.')) + (m[2] ? Number(m[2]) / 60 : 0);
        if (hrs >= 0.25 && hrs <= 12) sessionPlan.push({ hours: Math.round(hrs * 100) / 100, with: ids, at, without: without && ids.length > 0, withAny });
      }
      w.interventions.push({
        type, groups, anyGroups, hoursPerGroup: sessionPlanHours(sessionPlan),
        sessionLength: Number.isFinite(len) && len >= 0.5 ? len : type === 'CM' ? 2 : 1.5,
        rhythm, weeks: weeks.weeks || [], anyWeeks: Boolean(weeks.any), customMode: 'sessions', sessionPlan,
      });
      for (const s of sessionPlan) w.coTeacherIds = [...new Set([...(w.coTeacherIds || []), ...s.with])].slice(0, 10);
    } else if (rhythm === 'custom') {
      // Rythme personnalisé : « S37 : 3h ; S38 : 1h30 ; 10/09 : 2h » dans la colonne Semaines
      const { schedule, bad } = parseSchedule(cells[5], cfg);
      if (bad.length) issues.push(`${where} : rythme personnalisé, « ${bad.join(' ; ')} » non compris (ex. « S37 : 3h ; 10/09 : 1h30 », ou « [TD1] S37 : 3h » pour un seul groupe).`);
      const total = scheduleHoursPerGroup({ type, groups, schedule });
      if (Number.isFinite(hours) && hours && Math.abs(total - hours) > 0.01) issues.push(`${where} : le détail totalise ${fmtH(total)} pour ${fmtH(hours)} indiquées — total du détail retenu.`);
      w.interventions.push({
        type, groups, anyGroups, hoursPerGroup: total,
        sessionLength: Number.isFinite(len) && len >= 0.5 ? len : type === 'CM' ? 2 : 1.5,
        rhythm, weeks: scheduleWeeks(cfg, schedule), anyWeeks: false, schedule,
      });
    } else {
      const weeks = parseWeeks(cells[5], cfg);
      if (weeks.error) issues.push(`${where} : ${weeks.error}.`);
      w.interventions.push({
        type, groups, anyGroups, hoursPerGroup: Number.isFinite(hours) ? hours : 0,
        sessionLength: Number.isFinite(len) && len >= 0.5 ? len : type === 'CM' ? 2 : 1.5,
        rhythm, weeks: weeks.weeks || [], anyWeeks: Boolean(weeks.any),
      });
    }
    // éléments du module (première ligne renseignée l'emporte)
    if (cells[7] && w.evaluation.kind === 'none') {
      const kind = evalBy[norm(cells[7])];
      if (!kind) issues.push(`${where} : évaluation « ${cells[7]} » non reconnue.`);
      else {
        const ew = parseWeeks(cells[9], cfg);
        const dur = num(cells[8]);
        if (cells[8] && !(dur >= 0.5 && dur <= 8)) issues.push(`${where} : durée d'évaluation « ${cells[8]} » non comprise.`);
        w.evaluation = { kind, duration: dur >= 0.5 && dur <= 8 ? dur : null, weeks: (ew.weeks || []).slice(0, 10), note: '' };
      }
    }
    if (cells[10]) {
      for (const part of cells[10].split(/[,;]+/).map((x) => x.trim()).filter(Boolean)) {
        const k = roomBy[norm(part)];
        if (k && !w.rooms.includes(k)) w.rooms.push(k);
        else if (!k) w.roomNote = [w.roomNote, part].filter(Boolean).join(', ').slice(0, 200);
      }
    }
    if (cells[11]) {
      // co-intervenants : ceux de la liste des enseignants sont reliés à leur fiche, les autres gardés en texte
      const { ids, rest } = matchColleagues(cells[11]);
      w.coTeacherIds = [...new Set([...(w.coTeacherIds || []), ...ids])].slice(0, 10);
      const anyRe = /^(indifferent|a definir|indifférent|à définir)/i;
      if (rest.some((x) => anyRe.test(x.trim()))) w.coAny = true;
      w.coTeachers = rest.filter((x) => !anyRe.test(x.trim())).join(', ').slice(0, 200);
    }
    if (cells[12] && !w.note.includes(cells[12])) w.note = [w.note, cells[12]].filter(Boolean).join(' · ').slice(0, 1000);
    if (w.interventions.length > 3) {
      issues.push(`${where} : ${course.code} a plus de 3 lignes, seules CM, TD et TP sont gardées.`);
      w.interventions = w.interventions.slice(0, 3);
    }
    wishes.set(course.id, w);
  }
  // Dernier filet : une ressource encore invalide est écartée avec un message, au lieu de rejeter tout le fichier.
  draft.wishes = [];
  for (const w of wishes.values()) {
    const p = wishSchema.safeParse(w);
    if (p.success) draft.wishes.push(p.data);
    else issues.push(`${courses.find((c) => c.id === w.courseId)?.code} : valeurs hors limites (${p.error.issues.map((i) => i.path.join('.')).join(', ')}) — ressource ignorée, à saisir à la main.`);
  }
  if (draft.wishes.length > 30) {
    issues.push('Plus de 30 ressources : seules les 30 premières sont gardées.');
    draft.wishes = draft.wishes.slice(0, 30);
  }

  /* Disponibilités */
  const levelBy = Object.fromEntries(Object.entries(LEVELS).map(([k, v]) => [norm(v), k]));
  cfg.slots.forEach((s, j) => {
    cfg.days.forEach((d, i) => {
      const v = norm(text(D.getCell(j + 2, i + 2)));
      if (!v) return;
      const lvl = levelBy[v] || (v.startsWith('pref') ? 'preferred' : v.startsWith('poss') || v === 'oui' || v === 'dispo' ? 'possible' : v.startsWith('evit') || v.startsWith('a evit') ? 'avoid' : v.startsWith('imposs') || v === 'non' || v.startsWith('indispo') ? 'unavailable' : null);
      if (lvl) draft.availability[slotKey(d.key, s)] = lvl;
      else issues.push(`Disponibilités : « ${text(D.getCell(j + 2, i + 2))} » (${d.label} ${s}) non reconnu.`);
    });
  });
  let row = cfg.slots.length + 3;
  draft.early8h = norm(text(D.getCell(row, 4))) === 'oui';
  const from = num(text(D.getCell(row + 1, 4)));
  draft.availableFromWeek = Number.isInteger(from) && cfg.weeks.some((w) => w.week === from) ? from : null;
  if (text(D.getCell(row + 1, 4)) && !draft.availableFromWeek) issues.push(`Disponibilités : semaine de début « ${text(D.getCell(row + 1, 4))} » inconnue du calendrier.`);
  // sans les rappels écrits à l'export (précisions horaires, autres semaines types : gardées dans l'application)
  draft.availabilityNote = text(D.getCell(row + 2, 4)).split('\n').filter((l) => !/^À l’heure près : |^Semaines .* : grille propre à ces semaines/.test(l.trim())).join('\n').trim();
  row += 5;
  for (let k = 0; k < 6; k += 1, row += 1) {
    const f = frToIso(text(D.getCell(row, 1)));
    const t = frToIso(text(D.getCell(row, 2)));
    if (f) {
      const m = parseMoment(text(D.getCell(row, 4)));
      if (!m) issues.push(`Disponibilités : moment d'absence « ${text(D.getCell(row, 4))} » non compris (journée, matin, midi, après-midi, fin de journée ou 10h-12h) — toute la journée retenue.`);
      const kind = /^dispo/i.test(norm(text(D.getCell(row, 5)))) ? 'available' : 'absent'; // colonne ajoutée en 2.6.25
      draft.exceptions.push({ from: f, to: t, note: text(D.getCell(row, 3)).slice(0, 200), ...(m || { period: 'day', start: null, end: null }), kind });
    }
    else if (text(D.getCell(row, 1))) issues.push(`Disponibilités : date d'absence « ${text(D.getCell(row, 1))} » illisible (format jj/mm/aaaa).`);
  }

  /* Organisation */
  if (O) {
    const v = (r) => text(O.getCell(r, 2));
    const yes = (r) => norm(v(r)) === 'oui';
    const md = Number(v(1));
    // pause déjeuner : 45 min au minimum (une ancienne fiche « 30 min » compte pour 45 min)
    const lunchBy = { 'pas necessaire': 'none', '30 min': '45', '45 min': '45', '1 h': '60', '1h': '60' };
    // « Autres précisions » : 8e ligne (9e dans les fiches qui avaient encore « Reprendre l'organisation de l'an dernier »)
    let commentRow = 8;
    let maxHoursRow = 0; // ligne ajoutée en 2.6.15 (absente des fiches plus anciennes)
    for (let r = 1; r <= 12; r += 1) {
      if (norm(text(O.getCell(r, 1))).startsWith('autres precisions')) commentRow = r;
      if (norm(text(O.getCell(r, 1))).startsWith('heures de cours maximum par jour')) maxHoursRow = r;
    }
    const mh = maxHoursRow ? num(v(maxHoursRow)) : 0;
    draft.organisation = {
      maxDays: md >= 1 && md <= 5 ? md : null,
      sameHalfDay: yes(2),
      earliestStart: hhmm(v(3)),
      latestEnd: hhmm(v(4)),
      maxSameGroup: num(v(5)) >= 1 && num(v(5)) <= 8 ? num(v(5)) : null,
      lunch: lunchBy[norm(v(6))] || null,
      quarterBreak: yes(7) ? 'yes' : norm(v(7)) === 'non' ? 'no' : null,
      maxHoursPerDay: mh >= 1 && mh <= 10 ? mh : null,
      keepLastYear: false,
    };
    draft.comment = v(commentRow);
    if (v(3) && !draft.organisation.earliestStart) issues.push(`Organisation : heure d'arrivée « ${v(3)} » non comprise (ex. 9h00).`);
    if (v(4) && !draft.organisation.latestEnd) issues.push(`Organisation : heure de fin « ${v(4)} » non comprise (ex. 16h30).`);
  }

  const normalized = normalizeDraft(draft);
  const validation = validateSubmission(normalized, { config: cfg, courses, profile: null });
  return { teacher, teacherIdHint, draft: normalized, issues, validation };
}


/* ======================= Fiche du département (modèle Excel « FICHE DE VŒUX ») ======================= */

/** Première cellule (ligne ≤ maxRow) dont le texte normalisé vérifie test. */
const fmtNum = (x) => String(Math.round(x * 100) / 100).replace('.', ',');

/** Téléphone : nombre Excel sans le 0 du début (612345678) ou écrit avec points → « 06 12 34 56 78 ». */
export function phoneText(v) {
  const raw = String(v ?? '').trim();
  let d = raw.replace(/\D/g, '');
  if (/^[1-9]\d{8}$/.test(d) && /^[\d\s.\-]+$/.test(raw)) d = `0${d}`; // le 0 perdu par Excel
  if (/^0\d{9}$/.test(d) && !raw.startsWith('+')) return d.replace(/(\d{2})(?=\d)/g, '$1 ').trim();
  if (/^33\d{9}$/.test(d) && raw.startsWith('+')) return `+33 ${d.slice(2, 3)} ${d.slice(3).replace(/(\d{2})(?=\d)/g, '$1 ')}`.trim();
  return raw.slice(0, 30);
}

/** Statut écrit librement (« MCF », « PRAG », « vacataire »…) → valeur des statuts de la campagne, ou null. */
const STATUS_WORDS = [
  // ordre : le premier qui correspond l'emporte (« Doctorant ATER » → ATER, « Doctorante vacataire » → vacataire)
  ['ater', /\bater\b/],
  ['vacataire', /\b(vacataire|cev|charge d.?enseignement|intervenant exterieur)\b/],
  ['ec', /\b(mcf|pu|pr|maitre de conferences?|professeur des universites|enseignant[- ]chercheur)\b/],
  // ESAS : enseignant du second degré affecté dans le supérieur (PRAG, PRCE)
  ['second_degre', /\b(esas|prag|prce|second degre|agrege|certifie|psd|plp)\b/],
  ['doctorant', /\b(doctorant|doctorante|cdu|contrat doctoral)\b/],
  ['contractuel', /\b(contractuel|contractuelle|cdd|cdi|lru|enseignant associe|associee?|mast|past)\b/],
];
export function matchStatus(given, statuses) {
  const t = norm(given);
  if (!t) return null;
  const exact = statuses.find((s) => norm(s.label) === t || norm(s.value) === t);
  if (exact) return exact.value;
  for (const [value, re] of STATUS_WORDS) if (re.test(t) && statuses.some((s) => s.value === value)) return value;
  const partial = statuses.find((s) => norm(s.label).includes(t) && t.length >= 4);
  return partial?.value ?? null;
}

function findCell(ws, test, maxRow = 80, maxCol = 30) {
  for (let r = 1; r <= Math.min(maxRow, ws.rowCount || maxRow); r += 1) {
    for (let c = 1; c <= maxCol; c += 1) {
      const t = norm(text(ws.getCell(r, c)));
      if (t && test(t)) return { r, c, t };
    }
  }
  return null;
}

/** Teinte d'un fond de cellule : 'unavailable' (rouge, saumon), 'avoid' (jaune, orange clair), 'possible' (vert), null. */
/** Couleurs du thème du classeur (index Excel 0-9 : lt1, dk1, lt2, dk2, accent1…6), pour les couleurs « du thème ». */
let themeColors = null;
export function readThemeColors(wb) {
  const xml = wb?._themes && Object.values(wb._themes)[0];
  if (!xml) return null;
  const pick = (tag) => xml.match(new RegExp(`<a:${tag}>[\\s\\S]*?(?:srgbClr val="([0-9A-Fa-f]{6})"|lastClr="([0-9A-Fa-f]{6})")`))?.slice(1).find(Boolean);
  const order = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];
  const out = order.map(pick);
  return out.some(Boolean) ? out : null;
}
// Thème Office par défaut si le classeur n'en donne pas
const OFFICE_THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47'];
function applyTint(hex, tint) {
  if (!tint) return hex;
  return hex.match(/../g).map((h) => {
    const v = parseInt(h, 16);
    const t = tint < 0 ? v * (1 + tint) : v + (255 - v) * tint;
    return Math.round(t).toString(16).padStart(2, '0');
  }).join('').toUpperCase();
}

function fillLevel(cell) {
  const f = cell?.fill;
  const fg = f?.type === 'pattern' && f.pattern === 'solid' ? f.fgColor : null;
  let argb = fg?.argb;
  if (!argb && fg && Number.isInteger(fg.theme)) {
    const base = (themeColors || OFFICE_THEME)[fg.theme] || OFFICE_THEME[fg.theme];
    if (base) argb = `FF${applyTint(base, fg.tint)}`;
  }
  if (!argb || argb.length < 6) return null;
  const hex = argb.slice(-6);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 0.12) return null; // blanc, gris, noir : non renseigné
  let h;
  if (max === r) h = 60 * (((g - b) / (max - min)) % 6);
  else if (max === g) h = 60 * ((b - r) / (max - min) + 2);
  else h = 60 * ((r - g) / (max - min) + 4);
  if (h < 0) h += 360;
  if (h < 33 || h >= 330) return 'unavailable';
  if (h < 70) return 'avoid';
  if (h < 180) return 'possible';
  return null;
}

/** « 8h30 - 10h » → « 08:30-10:00 ». */
function slotOfLabel(t) {
  const m = norm(t).match(/(\d{1,2})\s*h\s*(\d{2})?\s*-\s*(\d{1,2})\s*h\s*(\d{2})?/);
  if (!m) return null;
  const p = (h, mm) => `${h.padStart(2, '0')}:${mm || '00'}`;
  return `${p(m[1], m[2])}-${p(m[3], m[4])}`;
}

const capitalize = (s) => s.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());

/** Copie du classeur sans commentaires de cellule (ni leurs dessins). */
async function withoutComments(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  for (const name of Object.keys(zip.files)) {
    if (/^xl\/(comments[^/]*\.xml|comments\/|drawings\/(vmlDrawing|commentsDrawing)[^/]*\.vml)/.test(name)) zip.remove(name);
    else if (/^xl\/worksheets\/_rels\/.*\.rels$/.test(name)) {
      const xml = await zip.file(name).async('string');
      zip.file(name, xml.replace(/<Relationship\b[^>]*\/(comments|vmlDrawing)"[^>]*\/>/g, ''));
    } else if (/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) {
      const xml = await zip.file(name).async('string');
      zip.file(name, xml.replace(/<legacyDrawing\b[^>]*\/>/g, ''));
    }
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

function findCourseIn(list, ...cells) {
  const key = (v) => norm(v).replace(/\s/g, '');
  for (const v of cells) {
    // « R2.01 — Environnement économique » (liste déroulante de la fiche) : le code avant le tiret
    for (const part of [v, String(v ?? '').split(/\s+[—–-]\s+/)[0]]) {
      const k = key(part);
      if (!k) continue;
      const hit = list.find((c) => key(c.code) === k || (c.apogee && key(c.apogee) === k));
      if (hit) return hit;
    }
  }
  return null;
}

function parseDepartmentSheet(ws, { campaign, courses, allCourses }) {
  const cfg = campaign.config;
  const issues = [];
  const draft = emptyDraft();
  // Valeur écrite à droite d'une étiquette (« NOM : » | DUPONT), ou dans la même case (« NOM : DUPONT »).
  // Une case vide suivie d'une autre étiquette (« Mail : ») : rien de saisi.
  const isLabel = (v) => /:\s*$/.test(v) || /^(nom|prenom|(e-?)?mail|tel(ephone)?)\b/.test(norm(v));
  const valueRightOf = (pos) => {
    if (!pos) return '';
    const own = text(ws.getCell(pos.r, pos.c)).split(':').slice(1).join(':').trim();
    if (own) return own;
    for (let c = pos.c + 1; c <= pos.c + 6; c += 1) {
      const v = text(ws.getCell(pos.r, c));
      if (v) return isLabel(v) ? '' : v;
    }
    return '';
  };
  const label = (re) => findCell(ws, (t) => re.test(t), 12);
  const teacher = {
    lastName: valueRightOf(label(/^nom\s*(:|$)/)).toUpperCase(),
    firstName: capitalize(valueRightOf(label(/^prenom\s*(:|$)/))),
    email: valueRightOf(label(/^(e-?)?mail\s*(:|$)/)).toLowerCase().replace(/^mailto:/, ''),
    phone: phoneText(valueRightOf(label(/^tel(ephone)?\s*(:|$)/))),
  };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(teacher.email)) teacher.email = '';
  // Statut : facultatif (absent du modèle d'origine) ; rien d'écrit → celui déjà connu est gardé.
  const statusText = valueRightOf(label(/^statut\s*:/));
  if (statusText) {
    draft.teacherStatus = matchStatus(statusText, cfg.statuses);
    if (!draft.teacherStatus) issues.push(`Statut « ${statusText} » non reconnu : statut déjà connu conservé.`);
  }

  /* Tableau des vœux */
  const head = findCell(ws, (t) => t === 'code ressource');
  if (!head) throw new Error('Tableau des vœux introuvable (colonne « Code ressource »).');
  const groupsCols = [];
  for (let c = 1; c <= 30; c += 1) {
    const hc = ws.getCell(head.r, c);
    if (hc.isMerged && hc.master.address !== hc.address) continue; // cellules fusionnées : seule la première compte
    const t = norm(text(hc));
    if (['cm', 'td', 'tp'].includes(t)) groupsCols.push({ type: t.toUpperCase(), from: c });
    if (t.startsWith('evaluation')) groupsCols.push({ type: 'EVAL', from: c });
  }
  groupsCols.forEach((g, i) => { g.to = (groupsCols[i + 1]?.from ?? g.from + 7) - 1; });
  const sub = (g, test) => {
    for (let c = g.from; c <= g.to; c += 1) if (test(norm(text(ws.getCell(head.r + 1, c))))) return c;
    return null;
  };
  const cols = Object.fromEntries(groupsCols.filter((g) => g.type !== 'EVAL').map((g) => [g.type, {
    perSession: sub(g, (t) => t.startsWith('heures/')),
    weeksN: sub(g, (t) => t.startsWith('nombre de semaines')),
    volume: sub(g, (t) => t.startsWith('volume horaire')),
    groups: sub(g, (t) => t.startsWith('nombre de groupes')),
    names: sub(g, (t) => t.startsWith('intitule')),
    weeks: sub(g, (t) => t.startsWith('semaines concernees')),
  }]));
  const evalCol = groupsCols.find((g) => g.type === 'EVAL')?.from;

  const byKey = new Map();
  for (const c of courses) {
    byKey.set(norm(c.code).replace(/\s/g, ''), c);
    if (c.apogee) byKey.set(norm(c.apogee), c);
  }
  const findCourse = (...cells) => {
    for (const v of cells) {
      const k = norm(v).replace(/\s/g, '');
      if (byKey.has(k)) return byKey.get(k);
      const m = norm(v).match(/\b(sa[eé]\s?\d[\w.]*|r\d\.[\w.]+)/i);
      if (m && byKey.has(m[1].replace(/\s/g, ''))) return byKey.get(m[1].replace(/\s/g, ''));
    }
    const t = norm(cells[1] || '');
    return t ? courses.find((c) => norm(c.title) === t) || null : null;
  };
  const cell = (r, c) => (c ? text(ws.getCell(r, c)) : '');
  const n = (r, c) => {
    const v = num(cell(r, c));
    return Number.isFinite(v) ? v : null;
  };
  const wishes = new Map();
  let tableEnd = head.r + 60;
  for (let r = head.r + 2; r <= head.r + 60; r += 1) {
    const a = cell(r, head.c);
    const b = cell(r, head.c + 1);
    const first = norm(a || b);
    if (/^(remarques|precisions|rappels|autres precisions)/.test(first)) { tableEnd = r; break; }
    const hasData = ['CM', 'TD', 'TP'].some((k) => cols[k] && (n(r, cols[k].perSession) || n(r, cols[k].volume) || n(r, cols[k].groups)));
    if (!a && !b && !hasData) continue;
    const where = `Ligne ${r}`;
    const course = findCourse(a, b);
    if (!course) {
      const other = allCourses && findCourseIn(allCourses, a, b);
      if (other) issues.push(`${where} : ${other.code} (${other.semester}) n’est pas un module des semestres de la campagne en cours — ligne ignorée. Pour les fiches de semestres pairs, passez la campagne en semestres pairs (Organisation › Calendrier).`);
      else if (a || b) issues.push(`${where} : ressource « ${[a, b].filter(Boolean).join(' — ')} » introuvable dans le catalogue — ligne ignorée.`);
      continue;
    }
    const w = wishes.get(course.id) || normalizeDraft({ wishes: [{ courseId: course.id }] }).wishes[0];
    for (const type of ['CM', 'TD', 'TP']) {
      const k = cols[type];
      if (!k) continue;
      const per = n(r, k.perSession);
      const nw = n(r, k.weeksN);
      const vol = n(r, k.volume);
      const ng = n(r, k.groups);
      // Volume horaire écrit = ce que l'enseignant demande ; sinon heures/séance × nombre de semaines.
      const calc = per && nw ? per * nw : null;
      const hours = vol || calc;
      if (!hours && !(type !== 'CM' && ng)) continue;
      if (vol && calc && Math.abs(vol - calc) > 0.25) issues.push(`Ligne ${r} : ${course.code} ${type}, volume ${fmtNum(vol)} h mais ${fmtNum(per)} h × ${fmtNum(nw)} semaines = ${fmtNum(calc)} h — ${fmtNum(vol)} h retenues, à vérifier.`);
      const pn = { CM: course.pnCm, TD: course.pnTd, TP: course.pnTp }[type];
      if (pn && hours && Math.abs(hours - pn) > 0.25) issues.push(`Ligne ${r} : ${course.code} ${type}, ${fmtNum(hours)} h demandées par groupe pour ${fmtNum(pn)} h au programme — à vérifier.`);
      if (w.interventions.some((iv) => iv.type === type)) continue;
      let groups = [];
      let anyGroups = null;
      if (type !== 'CM') {
        const known = courseGroups(cfg.groupList, course, type).map((x) => x.name);
        const knownN = new Map(known.map((x) => [norm(x).replace(/\s/g, ''), x]));
        const names = cell(r, k.names);
        const listed = names.split(/[,;/+&]|\bet\b/).map((x) => norm(x).replace(/\s/g, '')).map((x) => knownN.get(x) || knownN.get(`${type.toLowerCase()}${x.replace(/^g/, '')}`)).filter(Boolean);
        if (listed.length) groups = [...new Set(listed)].slice(0, 20);
        else anyGroups = Math.max(1, Math.min(20, Math.round(ng || 1)));
      }
      const weeks = parseWeeks(cell(r, k.weeks), cfg);
      if (cell(r, k.weeks) && weeks.error) issues.push(`${where} : ${course.code} ${type}, ${weeks.error} — semaines au choix.`);
      if (weeks.dropped?.length) issues.push(`${where} : ${course.code} ${type}, semaine${weeks.dropped.length > 1 ? 's' : ''} ${weeks.dropped.map((x) => `S${x}`).join(', ')} hors cours (vacances ou hors calendrier) : ignorée${weeks.dropped.length > 1 ? 's' : ''} — à vérifier avec l’enseignant.`);
      if (per && (per < 0.5 || per > 9)) issues.push(`${where} : ${course.code} ${type}, « ${per} h » par séance non retenu (séances de ${type === 'CM' ? '2h' : '1h30'}) — à ajuster.`);
      w.interventions.push({
        type, groups, anyGroups,
        hoursPerGroup: Math.round(Math.min(500, Math.max(0, hours || 0)) * 100) / 100,
        sessionLength: per && per >= 0.5 && per <= 9 ? per : type === 'CM' ? 2 : 1.5,
        rhythm: 'weekly', weeks: weeks.weeks || [], anyWeeks: !(weeks.weeks || []).length,
      });
    }
    const ev = cell(r, evalCol);
    if (ev) {
      const t = norm(ev);
      // « Durée + n° de semaine » : « 1h30 S14 », « 2 h - semaine 12 », « oral 20 min S10 »…
      const dm = t.match(/(\d+(?:[.,]\d+)?)\s*h\s*(\d{1,2})?/);
      const mm = !dm && t.match(/(\d{2,3})\s*min/);
      const dur = dm ? Number(dm[1].replace(',', '.')) + (dm[2] ? Number(dm[2]) / 60 : 0) : mm ? Number(mm[1]) / 60 : null;
      const wm = t.match(/\bs(?:em(?:aines?)?\.?)?\s*\d{1,2}(?:\s*(?:-|a|au|,|et)\s*s?\s*\d{1,2})*/);
      const ew = wm ? parseWeeks(wm[0], cfg) : { weeks: [] };
      if (wm && !(ew.weeks || []).length) issues.push(`${where} : ${course.code}, évaluation « ${ev} » : semaine hors période de cours (vacances ?) — à préciser.`);
      w.evaluation = {
        ...w.evaluation,
        kind: /commun/.test(t) ? 'common' : /oral|soutenance/.test(t) ? 'oral' : 'in_class',
        duration: dur && dur >= 0.25 && dur <= 8 ? Math.round(dur * 100) / 100 : w.evaluation.duration ?? null,
        weeks: (ew.weeks || []).slice(0, 10),
        note: ev.slice(0, 300),
      };
    }
    if (!w.interventions.length) {
      issues.push(`${where} : ${course.code} sans heures de CM, TD ou TP lisibles — ligne ignorée.`);
      continue;
    }
    wishes.set(course.id, w);
  }
  draft.wishes = [];
  for (const w of wishes.values()) {
    const p = wishSchema.safeParse(w);
    if (p.success) draft.wishes.push(p.data);
    else issues.push(`${courses.find((c) => c.id === w.courseId)?.code} : valeurs hors limites — ressource à saisir à la main.`);
  }

  /* Grille des disponibilités (cases coloriées) */
  const daysRow = findCell(ws, (t) => t === 'lundi');
  if (daysRow) {
    const dayCols = [];
    for (let c = 1; c <= 30; c += 1) {
      const t = norm(text(ws.getCell(daysRow.r, c)));
      const d = cfg.days.find((x) => norm(x.label) === t);
      if (d) dayCols.push({ c, key: d.key });
    }
    let colored = 0;
    for (let r = daysRow.r + 1; r <= daysRow.r + 12; r += 1) {
      for (const { c, key } of dayCols) {
        const slot = slotOfLabel(text(ws.getCell(r, c)));
        if (!slot) continue;
        // créneau de la fiche tel qu'écrit (8h30-10h, 10h15-12h…) : ramené plus bas sur les créneaux de la campagne
        const lvl = fillLevel(ws.getCell(r, c));
        if (lvl) {
          draft.availability[slotKey(key, slot)] = lvl;
          colored += 1;
        }
      }
    }
    if (colored) {
      const dayKeys = [...new Set(dayCols.map(({ key }) => key))];
      const blank = dayKeys.filter((key) => !Object.keys(draft.availability).some((k2) => k2.startsWith(`${key}|`)));
      if (blank.length && blank.length < dayKeys.length) {
        const names = blank.map((key) => cfg.days.find((d) => d.key === key)?.label.toLowerCase());
        issues.push(`Grille : ${names.join(', ')} non colorié${blank.length > 1 ? 's' : ''} — disponibilité inconnue ce${blank.length > 1 ? 's jours-là' : ' jour-là'}, à confirmer avec l’enseignant.`);
      }
    }
    draft.availability = remapAvailability(draft.availability, cfg.slots);
    if (!colored) issues.push('Grille des disponibilités non coloriée : disponibilités à saisir.');
  } else issues.push('Grille des disponibilités introuvable.');

  /* Remarques et précisions : texte libre sous les titres « Autres précisions », « Remarques », « Précisions… » */
  const notes = [];
  for (let r = tableEnd; r <= Math.min(ws.rowCount || 120, head.r + 80); r += 1) {
    for (let c = 1; c <= 26; c += 1) {
      if (ws.getColumn(c).hidden) continue; // colonnes masquées : listes de la fiche (ressources…), pas des remarques
      const nc = ws.getCell(r, c);
      if (nc.isMerged && nc.master.address !== nc.address) continue;
      const v = text(nc);
      const t = norm(v);
      if (!v || v.length < 3 || /^(remarques|rappels importants|autres precisions|precisions concernant|precisez vos|total|le nombre d.heures)/.test(t)) continue;
      if (/^(lundi|mardi|mercredi|jeudi|vendredi|samedi)$/.test(t)) continue; // en-têtes de la grille (pas « Jeudis disponibles… »)
      if (/ne doit pas depasser|a renvoyer a/.test(t)) continue; // consignes du modèle
      if (/^\d+-\s/.test(t) || slotOfLabel(v) || /^=/.test(v) || Number.isFinite(Number(v))) continue;
      if (!notes.includes(v)) notes.push(v);
    }
  }
  draft.comment = notes.join('\n').slice(0, 3000);
  if (/vid[eé]o ?proj/i.test(draft.comment)) for (const w of draft.wishes) if (!w.rooms.includes('projector')) w.rooms.push('projector');

  const normalized = normalizeDraft(draft);
  const validation = validateSubmission(normalized, { config: cfg, courses, profile: null });
  return { teacher, teacherIdHint: null, draft: normalized, issues, validation, format: 'departement' };
}
