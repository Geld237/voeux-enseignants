/**
 * Règles partagées entre le navigateur et le serveur (fiche de vœux v2).
 *
 * - Schémas zod : forme des données (types, longueurs).
 * - Fonctions de calcul : séances, heures éq. TD, progression semaine par semaine.
 * - validateSubmission : règles métier issues de l'analyse des fiches du S1 et des règles
 *   de construction d'EDT de l'équipe programme. Les erreurs bloquent l'envoi,
 *   les avertissements sont seulement affichés.
 */
import { z } from 'zod';
import { semesterOf, weekOutside } from './levels.js';

/* ======================= Profil ======================= */

export const profileSchema = z.object({
  contactEmail: z.string().trim().min(1, 'Adresse e-mail obligatoire').email('Adresse e-mail invalide').max(254),
  phone: z
    .string()
    .trim()
    .min(1, 'Numéro de téléphone obligatoire')
    .regex(/^\+?[0-9 .()-]+$/, 'Caractères autorisés : chiffres, espaces, + . - ( )')
    .refine((v) => {
      const digits = v.replace(/\D/g, '').length;
      return digits >= 9 && digits <= 15 && !/^0+$/.test(v.replace(/\D/g, ''));
    }, 'Numéro de téléphone invalide')
    .max(25),
});

/* ======================= Brouillon ======================= */

export const INTERVENTION_TYPES = ['CM', 'TD', 'TP'];
export const RHYTHMS = {
  weekly: 'Une séance par semaine',
  twice: 'Deux séances par semaine',
  biweekly: 'Une semaine sur deux',
  block: 'Concentré sur quelques semaines',
  custom: 'Personnalisé (heures exactes)',
  free: 'Indifférent',
};
export const EVALUATION_KINDS = {
  none: 'Pas d’évaluation à organiser',
  in_class: 'Contrôle continu, pendant les séances',
  common: 'Contrôle commun (promotion)',
  oral: 'Soutenances / oraux',
};
export const ROOM_NEEDS = {
  projector: 'Vidéoprojecteur',
  computer: 'Salle informatique',
  hybrid: 'Salle hybride',
  large: 'Grande salle',
  exam: 'Salle d’examen (dernière séance)',
  // Cours à distance : pas de salle, placé de préférence tôt le matin ou tard le soir (trajet des étudiants)
  online: 'Cours en ligne (pas de salle)',
};
export const AVAILABILITY_LEVELS = ['preferred', 'possible', 'avoid', 'unavailable'];

const hours = z.number().min(0).max(500);
const week = z.number().int().min(1).max(53);
const text = (max) => z.string().max(max);

/**
 * Rythme « personnalisé » : l'enseignant donne ses heures exactes, semaine par semaine (« S37 : 3 h ») ou à une date
 * précise (« le 10/09 : 1 h 30 »). Une semaine est découpée en séances de la durée choisie ; une date donne une séance
 * de ce jour-là.
 */
export const scheduleEntrySchema = z.object({
  week: week.nullable().default(null),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  hours: z.number().min(0.25).max(12),
  group: z.string().max(20).nullable().default(null), // null : tous les groupes de l'intervention
});

export const SESSION_AT = { any: 'Semaine : indifférente', first: '1re semaine', last: 'Dernière semaine' };
export const sessionStepSchema = z.object({
  hours: z.number().min(0.25).max(12),
  with: z.array(z.number().int().positive()).max(8).default([]), // co-intervenants présents (vide : seul)
  at: z.enum(['any', 'first', 'last']).default('any'),
  without: z.boolean().default(false), // « sans moi » : séance assurée par le(s) co-intervenant(s) seul(s)
  withAny: z.boolean().default(false), // avec un collègue encore à définir (co-intervenant « indifférent »)
});
/** Heures assurées soi-même (les séances « sans moi » sont celles des co-intervenants). */
export const sessionPlanHours = (plan = []) => Math.round(plan.filter((s) => !(s.without && s.with?.length)).reduce((h, s) => h + (s.hours || 0), 0) * 100) / 100;
/** Heures de toutes les séances du déroulé, y compris « sans moi ». */
export const sessionPlanTotal = (plan = []) => Math.round(plan.reduce((h, s) => h + (s.hours || 0), 0) * 100) / 100;
/** « Séance 1 : 3h avec Martin (1re semaine) ; séance 2 : 2h seul ; … » — nameOf(id) donne le nom d'un collègue. */
export function sessionPlanText(plan = [], nameOf = (id) => `#${id}`) {
  return plan.map((s, i) => {
    const m = Math.round(s.hours * 60);
    const h = `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`;
    const who = [...(s.with || []).map(nameOf), ...(s.withAny ? ['un collègue à définir'] : [])];
    return `séance ${i + 1} : ${h} ${who.length ? `${s.without ? 'juste' : 'avec'} ${who.join(', ')}` : 'seul'}${s.at === 'first' ? ' (1re semaine)' : s.at === 'last' ? ' (dernière semaine)' : ''}`;
  }).join(' ; ');
}

export const interventionSchema = z.object({
  type: z.enum(INTERVENTION_TYPES),
  groups: z.array(z.string().max(20)).max(20).default([]),
  anyGroups: z.number().int().min(0).max(20).nullable().default(null), // « indifférent » : nombre de groupes
  hoursPerGroup: hours,
  sessionLength: z.number().min(0.5).max(9),
  rhythm: z.enum(Object.keys(RHYTHMS)).default('weekly'),
  weeks: z.array(week).max(30).default([]),
  anyWeeks: z.boolean().default(false),
  schedule: z.array(scheduleEntrySchema).max(80).default([]), // rythme « custom »
  // Rythme personnalisé « par séance » (coordination de SAÉ…) : séance 1, 2, 3… sans numéro de semaine, chacune avec sa
  // durée, seul ou avec des co-intervenants ; la 1re / la dernière peut être fixée à la 1re / la dernière semaine.
  customMode: z.enum(['weeks', 'sessions']).default('weeks'),
  sessionPlan: z.array(sessionStepSchema).max(40).default([]),
});

/* ---------- rythme personnalisé ---------- */

/** Semaine du calendrier qui contient une date (AAAA-MM-JJ), et le jour (0 = lundi). */
export function weekOfDate(config, iso) {
  const t = Date.parse(`${iso}T00:00:00Z`);
  for (const w of config?.weeks || []) {
    const m = Date.parse(`${w.monday}T00:00:00Z`);
    if (t >= m && t < m + 7 * 864e5) return { week: w.week, dayIndex: Math.round((t - m) / 864e5) };
  }
  return null;
}
export const scheduleHours = (schedule = []) => Math.round(schedule.reduce((h, e) => h + (e.hours || 0), 0) * 100) / 100;
/** Détail qui s'applique à un groupe : les lignes « tous les groupes » et celles de ce groupe. */
export const scheduleFor = (schedule = [], group = null) => schedule.filter((e) => !e.group || !group || e.group === group);
/** Un détail différent par groupe ? */
export const schedulePerGroup = (schedule = []) => schedule.some((e) => e.group);
/** Heures par groupe à retenir (moyenne si les groupes n'ont pas le même détail), pour que le total soit juste. */
export function scheduleHoursPerGroup(iv) {
  const s = iv.schedule || [];
  if (!schedulePerGroup(s) || iv.type === 'CM' || !iv.groups?.length) return scheduleHours(s.filter((e) => !e.group || !iv.groups?.length || iv.groups.includes(e.group)));
  return Math.round((iv.groups.reduce((h, g) => h + scheduleHours(scheduleFor(s, g)), 0) / iv.groups.length) * 100) / 100;
}
/** Semaines concernées par un rythme personnalisé, dans l'ordre du calendrier. */
export function scheduleWeeks(config, schedule = []) {
  const set = new Set(schedule.map((e) => (e.date ? weekOfDate(config, e.date)?.week : e.week)).filter(Boolean));
  return (config?.weeks || []).map((w) => w.week).filter((w) => set.has(w));
}
const hoursText = (h) => { const m = Math.round(h * 60); return `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`; };
/** « S37 : 3h ; S38 : 1h30 ; 10/09 : 2h » */
export function scheduleToText(schedule = []) {
  return schedule.map((e) => `${e.group ? `[${e.group}] ` : ''}${e.date ? `${e.date.slice(8, 10)}/${e.date.slice(5, 7)}` : `S${e.week}`} : ${hoursText(e.hours)}`).join(' ; ');
}
/** Lit « S37 : 3 ; S38 : 1,5 ; 10/09 : 1h30 » (séparateurs ; ou retour à la ligne), « [TD1] S37 : 3h » pour un groupe. */
export function parseSchedule(text, config) {
  const out = [];
  const bad = [];
  const years = [...new Set((config?.weeks || []).map((w) => w.monday.slice(0, 4)))];
  for (const raw of String(text || '').split(/[;\n]+/)) {
    let t = raw.trim().replace(/\s+/g, ' ');
    if (!t) continue;
    const gm = t.match(/^\[([^\]]{1,20})\] ?/);
    const group = gm ? gm[1].trim() : null;
    if (gm) t = t.slice(gm[0].length);
    t = t.toLowerCase();
    const m = t.match(/^(?:s(?:em(?:aine)?)?\.? ?(\d{1,2})|(?:le )?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?) ?[:=–-]? ?(\d+(?:[.,]\d+)?) ?(?:h ?(\d{2})?)?(?: ?min)?$/);
    if (!m) { bad.push(raw.trim()); continue; }
    const hours = Math.round((Number(m[5].replace(',', '.')) + (m[6] ? Number(m[6]) / 60 : 0)) * 100) / 100;
    if (!(hours >= 0.25 && hours <= 12)) { bad.push(raw.trim()); continue; }
    if (m[1]) {
      const w = Number(m[1]);
      if (!(config?.weeks || []).some((x) => x.week === w)) { bad.push(raw.trim()); continue; }
      out.push({ week: w, date: null, hours, group });
    } else {
      const dd = m[2].padStart(2, '0');
      const mm = m[3].padStart(2, '0');
      const ys = m[4] ? [m[4].length === 2 ? `20${m[4]}` : m[4]] : years;
      const iso = ys.map((y) => `${y}-${mm}-${dd}`).find((d) => weekOfDate(config, d));
      if (!iso) { bad.push(raw.trim()); continue; }
      out.push({ week: null, date: iso, hours, group });
    }
  }
  return { schedule: out.slice(0, 80), bad };
}

export const evaluationSchema = z.object({
  kind: z.enum(Object.keys(EVALUATION_KINDS)).default('none'),
  duration: z.number().min(0.5).max(8).nullable().default(null),
  weeks: z.array(week).max(10).default([]),
  note: text(300).default(''),
});

export const wishSchema = z.object({
  courseId: z.number().int().positive(),
  interventions: z.array(interventionSchema).max(3).default([]),
  // zod n'applique pas les défauts internes à une valeur par défaut : on la donne complète.
  evaluation: evaluationSchema.default({ kind: 'none', duration: null, weeks: [], note: '' }),
  rooms: z.array(z.enum(Object.keys(ROOM_NEEDS))).max(5).default([]),
  preferredRooms: z.array(z.string().max(60)).max(5).default([]), // salles proposées retenues
  roomNote: text(200).default(''),
  coTeachers: text(200).default(''), // co-intervenants hors liste (texte libre)
  coTeacherIds: z.array(z.number().int().positive()).max(10).default([]), // co-intervenants choisis dans la liste des enseignants
  coAny: z.boolean().default(false), // co-intervenant(s) indifférent(s) : à définir par l'équipe programme
  parallel: text(200).default(''), // « en même temps qu'un autre groupe » (ex. : mon TP1 pendant le TP2 de M. X)
  afterCourseId: z.number().int().positive().nullable().default(null), // à placer après… (n'importe quelle ressource, y compris celle-ci)
  afterType: z.enum(INTERVENTION_TYPES).nullable().default(null), // … ses CM, TD ou TP (null : toutes ses séances)
  afterSessions: z.number().int().min(1).max(40).nullable().default(null), // … après N séances (null : 1)
  // en même temps qu'un autre groupe, choisi dans la liste (en plus de la précision libre « parallel »)
  parallelWith: z.object({ courseId: z.number().int().positive(), type: z.enum(INTERVENTION_TYPES), group: z.string().max(20).nullable().default(null) }).nullable().default(null),
  extraHoursReason: text(500).default(''),
  note: text(1000).default(''),
});

/** Absence ponctuelle : toute la journée, une partie (matin, midi, après-midi, fin de journée) ou de telle heure à telle heure. */
export const ABSENCE_PERIODS = {
  day: { label: 'Toute la journée' },
  morning: { label: 'Le matin (8h00–12h00)', from: '08:00', to: '12:00' },
  lunch: { label: 'Le midi (12h00–14h00)', from: '12:00', to: '14:00' },
  // à partir de 12h00, 12h00 compris : un cours qui commence à 12h00 ou le traverse est exclu
  afternoon: { label: 'L’après-midi (à partir de 12h00)', from: '12:00', to: '21:00' },
  evening: { label: 'En fin de journée (à partir de 17h00)', from: '17:00', to: '21:00' },
  hours: { label: 'Plage horaire (de… à…)' },
};
const hhmmRe = /^\d{2}:\d{2}$/;
export const exceptionSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')),
  note: text(200).default(''),
  period: z.enum(Object.keys(ABSENCE_PERIODS)).default('day'),
  start: z.string().regex(hhmmRe).nullable().default(null), // « hours » : de…
  end: z.string().regex(hhmmRe).nullable().default(null), // … à
  kind: z.enum(['absent', 'available']).default('absent'), // absence, ou disponibilité exceptionnelle
});
const hm = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** Plage horaire d'une absence, en minutes [début, fin] ; null = toute la journée. */
export function absenceRange(e) {
  const p = e?.period || 'day';
  if (p === 'day') return null;
  if (p === 'hours') return e.start && e.end && hm(e.end) > hm(e.start) ? [hm(e.start), hm(e.end)] : null;
  return [hm(ABSENCE_PERIODS[p].from), hm(ABSENCE_PERIODS[p].to)];
}
/** L'absence (de la fiche) qui tombe sur cette date et ce créneau, s'il y en a une. */
export function absenceAt(exceptions, date, start, end, kind = 'absent') {
  return (exceptions || []).find((e) => {
    if ((e.kind || 'absent') !== kind) return false;
    if (!e.from || date < e.from || date > (e.to || e.from)) return false;
    const r = absenceRange(e);
    // absence : le moindre chevauchement compte ; disponibilité : toute la séance doit tenir dans le moment indiqué
    return !r || (kind === 'available' ? start >= r[0] && end <= r[1] : start < r[1] && end > r[0]);
  }) || null;
}
const AV_RANK = { preferred: 3, possible: 2, avoid: 1, unavailable: 0 };
/** La grille et les précisions horaires qui s'appliquent à cette semaine : une autre semaine type, sinon la semaine type. */
export function availabilityPattern(draft, week = null) {
  const p = week != null ? (draft?.availabilityPatterns || []).find((x) => (x.weeks || []).includes(week)) : null;
  return p ? { availability: p.availability || {}, hours: p.hours || [], other: true } : { availability: draft?.availability || {}, hours: draft?.availabilityHours || [], other: false };
}
/**
 * Niveau de disponibilité sur [start, end[ (minutes) tel jour, telle semaine : le plus contraignant, quart d'heure par
 * quart d'heure. Une précision à l'heure près remplace la grille sur sa plage (« à partir de 12h00 » : 12h00 compris) ;
 * ailleurs, le créneau de la grille qui contient ce quart d'heure (non renseigné ou hors grille : possible).
 */
export function availabilityLevelAt(draft, slots, day, start, end, week = null) {
  const { availability, hours } = availabilityPattern(draft, week);
  const rules = (hours || []).filter((r) => r.days?.includes(day)).map((r) => [hm(r.from), hm(r.to), r.level]);
  const grid = slots.map((s) => [hm(s.slice(0, 5)), hm(s.slice(6, 11)), availability[`${day}|${s}`] || 'possible']);
  let worst = null;
  for (let m = Math.floor(start / 15) * 15; m < end; m += 15) {
    let lvl = null;
    for (const [a, b, l] of rules) if (m >= a && m < b) lvl = l; // la dernière précision l'emporte
    if (!lvl) lvl = grid.find(([a, b]) => m >= a && m < b)?.[2] || 'possible';
    if (worst === null || AV_RANK[lvl] < AV_RANK[worst]) worst = lvl;
  }
  return worst || 'possible';
}
const DAY_SHORT = { MON: 'lundi', TUE: 'mardi', WED: 'mercredi', THU: 'jeudi', FRI: 'vendredi', SAT: 'samedi' };
const LEVEL_WORD = { preferred: 'préféré', possible: 'possible', avoid: 'à éviter', unavailable: 'impossible' };
/** « lundi, mardi : impossible de 12h00 à 21h00 » */
export function hoursRuleText(r) {
  const t = (x) => x.replace(':', 'h');
  const span = r.to >= '21:00' ? `à partir de ${t(r.from)}` : r.from <= '07:00' ? `jusqu’à ${t(r.to)}` : `de ${t(r.from)} à ${t(r.to)}`;
  return `${(r.days || []).map((d) => DAY_SHORT[d] || d).join(', ')} : ${LEVEL_WORD[r.level] || r.level} ${span}`;
}

/** « le matin », « de 10h00 à 12h00 », « toute la journée » */
export function absenceLabel(e) {
  const p = e?.period || 'day';
  if (p === 'hours' && e.start && e.end) return `de ${e.start.replace(':', 'h')} à ${e.end.replace(':', 'h')}`;
  return ABSENCE_PERIODS[p]?.label.toLowerCase() || 'toute la journée';
}

export const organisationSchema = z.object({
  maxDays: z.number().int().min(1).max(5).nullable().default(null),
  sameHalfDay: z.boolean().default(false),
  earliestStart: z.string().max(5).nullable().default(null), // "09:00"
  latestEnd: z.string().max(5).nullable().default(null), // "16:30"
  maxSameGroup: z.number().min(1).max(8).nullable().default(null),
  maxHoursPerDay: z.number().min(1).max(10).nullable().default(null), // heures de cours au maximum par jour (enseignant)
  lunch: z.enum(['none', '30', '45', '60']).nullable().default(null),
  quarterBreak: z.enum(['yes', 'no', 'any']).nullable().default(null),
  keepLastYear: z.boolean().default(false),
});

/** Précision à l'heure près : tels jours, de… à… (ex. lundi, impossible à partir de 12h00 → 12:00-21:00). */
export const hoursRuleSchema = z.object({
  days: z.array(z.string().max(3)).min(1).max(7),
  from: z.string().regex(hhmmRe),
  to: z.string().regex(hhmmRe),
  level: z.enum(AVAILABILITY_LEVELS),
});
/** Autre semaine type : grille et précisions propres à certaines semaines (ex. S43 à S51). */
export const availabilityPatternSchema = z.object({
  weeks: z.array(week).max(60).default([]),
  availability: z.record(z.string().max(40), z.enum(AVAILABILITY_LEVELS)).default({}),
  hours: z.array(hoursRuleSchema).max(30).default([]),
});

export const draftSchema = z.object({
  teacherStatus: z.string().max(40).nullable().optional(),
  mainEmployer: text(200).nullable().optional(),
  otherCommitments: text(1000).optional(),
  wishes: z.array(wishSchema).max(30).optional(),
  availability: z.record(z.string().max(40), z.enum(AVAILABILITY_LEVELS)).optional(),
  availabilityHours: z.array(hoursRuleSchema).max(30).optional(),
  availabilityPatterns: z.array(availabilityPatternSchema).max(6).optional(),
  availabilityNote: text(1000).optional(),
  early8h: z.boolean().optional(),
  availableFromWeek: week.nullable().optional(),
  exceptions: z.array(exceptionSchema).max(20).optional(),
  organisation: organisationSchema.optional(),
  comment: text(3000).nullable().optional(),
});

/* ======================= Valeurs par défaut ======================= */

export const slotKey = (day, slot) => `${day}|${slot}`;

/** Créneaux par défaut de la grille de disponibilités : 1h30, sans pause entre deux (8h30 → 19h). */
export const DEFAULT_SLOTS = ['08:30-10:00', '10:00-11:30', '11:30-13:00', '13:00-14:30', '14:30-16:00', '16:00-17:30', '17:30-19:00'];

const slotMinutes = (s) => [s.slice(0, 5), s.slice(6, 11)].map((t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)));
const STRICTNESS = { preferred: 0, possible: 1, avoid: 2, unavailable: 3 };

/**
 * Grille de disponibilités ramenée sur d'autres créneaux (quand l'équipe change les créneaux, ou pour une fiche
 * Excel faite sur une autre grille). Pour chaque nouveau créneau : le niveau qui couvre le plus de minutes parmi
 * les anciens créneaux qui le chevauchent ; à égalité, le plus contraignant. Les cases déjà sur la nouvelle grille
 * sont gardées telles quelles.
 */
export function remapAvailability(availability, newSlots) {
  const out = {};
  const byDay = {};
  for (const [k, lvl] of Object.entries(availability || {})) {
    const [d, s] = k.split('|');
    if (!d || !s) continue;
    if (newSlots.includes(s)) out[k] = lvl;
    else if (/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(s)) (byDay[d] ||= []).push([s, lvl]);
  }
  for (const [d, list] of Object.entries(byDay)) {
    for (const ns of newSlots) {
      const key = slotKey(d, ns);
      if (out[key]) continue;
      const [a, b] = slotMinutes(ns);
      const weight = {};
      for (const [s, lvl] of list) {
        const [c, e] = slotMinutes(s);
        const ov = Math.min(b, e) - Math.max(a, c);
        if (ov > 0) weight[lvl] = (weight[lvl] || 0) + ov;
      }
      const best = Object.entries(weight).sort((x, y) => y[1] - x[1] || (STRICTNESS[y[0]] ?? 0) - (STRICTNESS[x[0]] ?? 0))[0];
      if (best) out[key] = best[0];
    }
  }
  return out;
}

export function emptyDraft() {
  return {
    teacherStatus: null,
    mainEmployer: '',
    otherCommitments: '',
    wishes: [],
    availability: {},
    availabilityHours: [],
    availabilityPatterns: [],
    availabilityNote: '',
    early8h: false,
    availableFromWeek: null,
    exceptions: [],
    organisation: organisationSchema.parse({}),
    comment: '',
  };
}

export function newIntervention(type, course) {
  const pn = { CM: course?.pnCm, TD: course?.pnTd, TP: course?.pnTp }[type];
  return {
    type,
    groups: [],
    anyGroups: null,
    hoursPerGroup: pn || 0,
    sessionLength: type === 'CM' ? 2 : 1.5,
    rhythm: 'weekly',
    weeks: [],
    anyWeeks: false,
  };
}

export function newWish(course) {
  return wishSchema.parse({ courseId: course.id });
}

/** Complète un brouillon enregistré avec les champs ajoutés depuis. */
/**
 * Répare un objet champ par champ : chaque champ valide est gardé, un champ invalide reprend sa valeur par défaut.
 * Renvoie null si un champ obligatoire (sans valeur par défaut) manque ou est illisible.
 */
function repairObject(schema, v) {
  const out = {};
  for (const [k, s] of Object.entries(schema.shape)) {
    const r = s.safeParse(v?.[k]);
    if (r.success) { out[k] = r.data; continue; }
    const d = s.safeParse(undefined);
    if (!d.success) return null;
    out[k] = d.data;
  }
  return out;
}

const clampNum = (x, min, max, dflt) => (Number.isFinite(Number(x)) ? Math.min(max, Math.max(min, Number(x))) : dflt);

/** Un vœu enregistré par une version plus ancienne (ou abîmé) est réparé au lieu de bloquer la fiche. */
export function repairWish(w) {
  const ok = wishSchema.safeParse(w);
  if (ok.success) return ok.data;
  if (!w || typeof w !== 'object') return null;
  const interventions = (Array.isArray(w.interventions) ? w.interventions : [])
    .map((iv) => repairObject(interventionSchema, {
      ...iv,
      type: typeof iv?.type === 'string' ? iv.type.toUpperCase() : iv?.type,
      sessionLength: clampNum(iv?.sessionLength, 0.5, 9, iv?.type === 'CM' ? 2 : 1.5),
      hoursPerGroup: clampNum(iv?.hoursPerGroup, 0, 500, 0),
      groups: Array.isArray(iv?.groups) ? iv.groups.map(String).slice(0, 20) : [],
    }))
    .filter(Boolean)
    .slice(0, 3);
  return repairObject(wishSchema, { ...w, interventions, evaluation: evaluationSchema.safeParse(w.evaluation).success ? w.evaluation : undefined });
}

export function normalizeDraft(d) {
  const base = emptyDraft();
  const src = d && typeof d === 'object' && !Array.isArray(d) ? d : {};
  const out = { ...base };
  // Champ par champ : une valeur d'un ancien format reprend sa valeur par défaut au lieu de tout bloquer.
  for (const [k, s] of Object.entries(draftSchema.shape)) {
    if (k === 'wishes' || k === 'organisation' || src[k] === undefined) continue;
    const r = s.safeParse(src[k]);
    if (r.success && r.data !== undefined) out[k] = r.data;
  }
  out.organisation = repairObject(organisationSchema, { ...(src.organisation && typeof src.organisation === 'object' ? src.organisation : {}) }) || base.organisation;
  out.wishes = (Array.isArray(src.wishes) ? src.wishes : []).map(repairWish).filter(Boolean);
  for (const k of Object.keys(src)) if (!(k in draftSchema.shape) && !(k in out)) out[k] = src[k]; // champs inconnus conservés
  return out;
}

/* ======================= Calculs ======================= */

export const groupCount = (iv) => (iv.type === 'CM' ? 1 : iv.groups?.length || iv.anyGroups || 0);
export const sessionsPerGroup = (iv) => (iv.sessionLength > 0 ? Math.ceil((iv.hoursPerGroup || 0) / iv.sessionLength - 1e-9) : 0);
export const interventionHours = (iv) => (iv.hoursPerGroup || 0) * groupCount(iv);

export function equivalentTD(wishes, coefficients = { cm: 1.5, td: 1, tp: 1 }) {
  let total = 0;
  for (const w of wishes || []) {
    for (const iv of w.interventions || []) {
      total += interventionHours(iv) * (coefficients?.[String(iv?.type || '').toLowerCase()] ?? 1);
    }
  }
  return Math.round(total * 100) / 100;
}

/** Rang d'une semaine dans le calendrier de la campagne (S36 2026 avant S1 2027). */
export const weekOrder = (config) => {
  const idx = new Map(config.weeks.map((w, i) => [w.week, i]));
  return (n) => idx.get(n) ?? 999;
};

export const formatWeeks = (weeks, config) => {
  if (!weeks?.length) return '';
  const order = weekOrder(config);
  const sorted = [...weeks].sort((a, b) => order(a) - order(b));
  // regroupe les suites de semaines consécutives dans le calendrier : S37–S41, S45
  const parts = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (const w of sorted.slice(1).concat(null)) {
    if (w !== null && order(w) === order(prev) + 1) {
      prev = w;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}–${prev}`);
    start = prev = w;
  }
  return `sem. ${parts.join(', ')}`;
};

/**
 * Charge estimée par semaine (heures enseignant), en répartissant chaque intervention
 * uniformément sur ses semaines. Les interventions « semaines indifférentes » sont à part.
 */
export function weeklyLoad(wishes, config) {
  const load = Object.fromEntries(config.weeks.map((w) => [w.week, 0]));
  let unplanned = 0;
  for (const w of wishes || []) {
    for (const iv of w.interventions || []) {
      const h = interventionHours(iv);
      if (iv.anyWeeks || !iv.weeks.length) {
        unplanned += h;
        continue;
      }
      for (const n of iv.weeks) if (n in load) load[n] += h / iv.weeks.length;
    }
  }
  for (const k in load) load[k] = Math.round(load[k] * 10) / 10;
  return { load, unplanned: Math.round(unplanned * 10) / 10 };
}

export function availabilityStats(availability, config) {
  const total = config.days.length * config.slots.length;
  const count = { preferred: 0, possible: 0, avoid: 0, unavailable: 0, unset: 0 };
  for (const d of config.days) {
    for (const s of config.slots) count[availability?.[slotKey(d.key, s)] || 'unset'] += 1;
  }
  return { total, ...count, open: count.preferred + count.possible + count.avoid };
}

/* ======================= Salles ======================= */

/**
 * Groupes d'une ressource pour un type d'intervention. Ressource de langue (des groupes de langue lui sont rattachés
 * dans l'onglet Groupes) : ses heures de TD comme de TP se font par groupe de langue (Espagnol débutant, Espagnol
 * intermédiaire…), comme un CM pour chaque niveau, et non TD par TD. Sinon : les TD / TP du semestre / parcours.
 * Les sous-groupes de TP et les groupes de langue n'apparaissent jamais comme des TD / TP ordinaires.
 * { lang: false } : les TD ordinaires (public d'un CM).
 */
export function courseGroups(groupList, course, type, { lang: useLang = true } = {}) {
  const sem = (groupList || []).filter((g) => g.semester === course.semester);
  if (useLang && (type === 'TP' || type === 'TD')) {
    const lang = sem.filter((g) => g.kind === 'lang' && (g.courses || []).includes(course.code));
    if (lang.length) return lang;
  }
  return sem.filter((g) => g.type === type && !g.kind && (!course.parcours || g.parcours === course.parcours));
}

/** Effectif concerné par une intervention (CM = tous les TD du semestre / parcours). */
export function audienceSize(iv, course, groupList = []) {
  const sizeOf = (type) => courseGroups(groupList, course, type);
  if (iv.type === 'CM') return courseGroups(groupList, course, 'TD', { lang: false }).reduce((s, g) => s + (g.size || 0), 0);
  const chosen = sizeOf(iv.type).filter((g) => iv.groups.includes(g.name));
  const pool = chosen.length ? chosen : sizeOf(iv.type);
  return Math.max(0, ...pool.map((g) => g.size || 0));
}

const NEED_FEATURE = { projector: 'projector', computer: 'computer', hybrid: 'hybrid' };

/**
 * Salles proposées pour un vœu : équipements demandés, capacité suffisante,
 * et créneaux libres là où l'enseignant est disponible (préféré compte double).
 * @returns [{ room, score, freeSlots, preferredSlots, reasons }]
 */
export function suggestRooms(wish, course, rooms, availability, config) {
  const needs = (wish.rooms || []).map((r) => NEED_FEATURE[r]).filter(Boolean);
  const types = wish.interventions.map((iv) => iv.type);
  const capacity = Math.max(0, ...wish.interventions.map((iv) => audienceSize(iv, course, config.groupList)));
  const wantsLarge = (wish.rooms || []).includes('large') || types.includes('CM');
  const out = [];
  for (const room of rooms) {
    if (!needs.every((f) => room.features.includes(f))) continue;
    if (capacity && room.capacity && room.capacity < capacity) continue;
    if (types.includes('CM') && room.kind !== 'amphi' && (room.capacity || 0) < capacity) continue;
    let freeSlots = 0;
    let preferredSlots = 0;
    for (const d of config.days) {
      for (const s of config.slots) {
        const key = slotKey(d.key, s);
        const level = availability?.[key];
        // Créneau non renseigné = encore inconnu : compté comme possible.
        if (room.busy[key] || level === 'unavailable') continue;
        freeSlots += 1;
        if (level === 'preferred') preferredSlots += 1;
      }
    }
    if (!freeSlots) continue;
    const fit = room.capacity && capacity ? room.capacity - capacity : 0;
    const score = freeSlots + preferredSlots * 2 + (wantsLarge ? 0 : -Math.min(fit, 60) / 30);
    out.push({ room, score, freeSlots, preferredSlots, capacityNeeded: capacity });
  }
  return out.sort((a, b) => b.score - a.score);
}

/* ======================= Validation ======================= */

/**
 * @param {object} data   brouillon (voir emptyDraft)
 * @param {object} ctx    { config, courses, profile? }
 * @returns {{ errors: Issue[], warnings: Issue[] }}  Issue = { step, field, message }
 */
export function validateSubmission(data, { config, courses, profile }) {
  const errors = [];
  const warnings = [];
  const err = (step, field, message) => errors.push({ step, field, message });
  const warn = (step, field, message) => warnings.push({ step, field, message });
  const order = weekOrder(config);
  const first = (weeks) => Math.min(...weeks.map(order));
  const teachingWeeks = new Set(config.weeks.filter((w) => w.kind !== 'holiday').map((w) => w.week));

  /* Profil */
  if (profile) {
    const p = profileSchema.safeParse(profile);
    if (!p.success) for (const i of p.error.issues) err('profile', String(i.path[0]), i.message);
  }

  /* Statut */
  const status = config.statuses.find((s) => s.value === data.teacherStatus);
  if (!status) err('status', 'teacherStatus', 'Sélectionnez votre statut.');
  // Employeur / activité principale : facultatif (plus de justificatif exigé, v2.6)

  /* Vœux */
  const wishes = data.wishes || [];
  const byId = new Map(courses.map((c) => [c.id, c]));
  if (!wishes.length) {
    // Catalogue vide (semestres pas encore préparés) : l'enseignant ne doit pas rester bloqué.
    if (courses?.length) err('wishes', 'wishes', 'Ajoutez au moins un enseignement.');
    else warn('wishes', 'wishes', 'Aucune ressource n’est encore proposée : vous pourrez compléter vos vœux plus tard.');
  }
  const seen = new Set();

  for (const w of wishes) {
    const c = byId.get(w.courseId);
    const f = `wish-${w.courseId}`;
    if (!c) {
      err('wishes', f, 'Enseignement inconnu pour cette campagne.');
      continue;
    }
    const name = c.code;
    if (seen.has(w.courseId)) err('wishes', f, `${name} est sélectionné deux fois.`);
    seen.add(w.courseId);

    if (!w.interventions.length) err('wishes', f, `${name} : choisissez CM, TD ou TP.`);
    const byType = {};
    for (const iv of w.interventions) {
      byType[iv.type] = iv;
      const lab = `${name} ${iv.type}`;
      if (!(iv.hoursPerGroup > 0)) err('wishes', f, `${lab} : indiquez le nombre d’heures.`);
      if (iv.type !== 'CM' && !iv.groups.length && !iv.anyGroups) err('wishes', f, `${lab} : choisissez vos groupes ou « indifférent » avec un nombre de groupes.`);
      if (iv.rhythm === 'custom' && iv.customMode === 'sessions') {
        if (!iv.sessionPlan?.length) err('wishes', f, `${lab} : rythme par séance — ajoutez les séances (durée, seul ou avec qui).`);
        const tot = sessionPlanHours(iv.sessionPlan);
        if (iv.sessionPlan?.length && Math.abs(tot - iv.hoursPerGroup) > 0.01) warn('wishes', f, `${lab} : les séances totalisent ${fmtH(tot)} pour ${fmtH(iv.hoursPerGroup)} indiquées.`);
        if (!iv.anyWeeks && !iv.weeks.length) err('wishes', f, `${lab} : choisissez la période (semaines) ou « Semaines indifférentes ».`);
        iv.sessionPlan?.forEach((s, k) => { if (s.without && !s.with?.length) err('wishes', f, `${lab} : séance ${k + 1} « sans moi » — choisissez le ou les collègues qui l’assurent.`); });
      } else if (iv.rhythm === 'custom') {
        if (!iv.schedule?.length) err('wishes', f, `${lab} : rythme personnalisé — indiquez les heures semaine par semaine ou par date.`);
        const total = scheduleHoursPerGroup(iv);
        if (iv.schedule?.length && Math.abs(total - iv.hoursPerGroup) > 0.01) warn('wishes', f, `${lab} : le rythme personnalisé totalise ${fmtH(total)} par groupe pour ${fmtH(iv.hoursPerGroup)} indiquées.`);
        if (schedulePerGroup(iv.schedule) && iv.type !== 'CM') {
          const missing = (iv.groups || []).filter((g) => !scheduleFor(iv.schedule, g).length);
          if (missing.length) err('wishes', f, `${lab} : rythme personnalisé — aucune heure pour ${missing.join(', ')}.`);
        }
        for (const e of iv.schedule || []) {
          const wk = e.date ? weekOfDate(config, e.date)?.week : e.week;
          if (!wk || !teachingWeeks.has(wk)) err('wishes', f, `${lab} : ${e.date ? `le ${e.date.split('-').reverse().join('/')}` : `S${e.week}`} n’est pas dans une semaine de cours.`);
        }
      } else if (!iv.anyWeeks && !iv.weeks.length) err('wishes', f, `${lab} : choisissez les semaines ou activez « Semaines indifférentes ».`);
      const sem = semesterOf(config, c.semester);
      const outside = iv.weeks.map((n) => [n, weekOutside(config.weeks.find((w) => w.week === n)?.monday, sem)]).filter(([, why]) => why);
      if (outside.length) err('wishes', f, `${lab} : ${outside.map(([n]) => `S${n}`).join(', ')} hors du semestre ${c.semester} (${outside[0][1]}) : retirez ${outside.length > 1 ? 'ces semaines' : 'cette semaine'}.`);
      const known = new Set(config.weeks.map((w) => w.week));
      const gone = iv.weeks.filter((n) => !known.has(n));
      if (gone.length) err('wishes', f, `${lab} : ${gone.map((n) => `S${n}`).join(', ')} ne fait plus partie du calendrier : retirez-la de vos semaines.`);
      else if (iv.weeks.some((n) => !teachingWeeks.has(n))) err('wishes', f, `${lab} : une semaine choisie est une semaine de vacances.`);

      const pn = { CM: c.pnCm, TD: c.pnTd, TP: c.pnTp }[iv.type];
      if (pn && iv.hoursPerGroup > pn) {
        warn('wishes', f, `${lab} : ${iv.hoursPerGroup} h demandées pour ${pn} h au programme.`);
      }
      const n = sessionsPerGroup(iv);
      if (!iv.anyWeeks && iv.weeks.length && iv.rhythm !== 'custom') {
        const perWeek = iv.rhythm === 'twice' ? 2 : 1;
        if (n > iv.weeks.length * perWeek) {
          warn('wishes', f, `${lab} : ${n} séances de ${fmtH(iv.sessionLength)} pour ${iv.weeks.length} semaine(s) — il faudra plusieurs séances certaines semaines.`);
        }
        if (n < iv.weeks.length && iv.rhythm === 'weekly') {
          warn('wishes', f, `${lab} : ${n} séances pour ${iv.weeks.length} semaines cochées — certaines semaines resteront vides.`);
        }
      }
      if (iv.rhythm !== 'custom' && iv.hoursPerGroup > 0 && iv.sessionLength > 0 && (iv.hoursPerGroup / iv.sessionLength) % 1 > 1e-9) {
        warn('wishes', f, `${lab} : ${fmtH(iv.hoursPerGroup)} ne se divise pas en séances de ${fmtH(iv.sessionLength)} (dernière séance plus courte).`);
      }
    }
    // Règle EDT : le CM d'un module démarre avant ses TD.
    const cm = byType.CM;
    for (const t of ['TD', 'TP']) {
      const iv = byType[t];
      if (cm?.weeks.length && iv?.weeks.length && first(iv.weeks) < first(cm.weeks)) {
        warn('wishes', f, `${name} : les ${t} commencent avant le CM.`);
      }
    }
    // Règle EDT : SAE en deuxième partie de semestre et après les ressources associées.
    const allWeeks = w.interventions.flatMap((iv) => iv.weeks);
    if (c.kind === 'SAE' && allWeeks.length && config.saeFromWeek && first(allWeeks) < order(config.saeFromWeek)) {
      warn('wishes', f, `${name} : les SAE sont habituellement placées à partir de la S${config.saeFromWeek}.`);
    }
    if (w.afterCourseId && w.afterCourseId !== w.courseId) {
      const prev = wishes.find((x) => x.courseId === w.afterCourseId);
      const prevWeeks = prev?.interventions.flatMap((iv) => iv.weeks) || [];
      if (prevWeeks.length && allWeeks.length && first(allWeeks) <= first(prevWeeks)) {
        warn('wishes', f, `${name} commence avant (ou en même temps que) ${byId.get(w.afterCourseId)?.code}.`);
      }
    }
    // Évaluation
    const ev = w.evaluation;
    if (ev.kind === 'common' || ev.kind === 'oral') {
      if (!ev.duration) err('wishes', f, `${name} : indiquez la durée de l’évaluation.`);
      if (!ev.weeks.length) err('wishes', f, `${name} : indiquez la semaine de l’évaluation.`);
      const sem = semesterOf(config, c.semester);
      const bad = ev.weeks.map((n) => [n, weekOutside(config.weeks.find((x) => x.week === n)?.monday, sem, { forEval: true })]).filter(([, why]) => why);
      if (bad.length) warn('wishes', f, `${name} : évaluation en ${bad.map(([n]) => `S${n}`).join(', ')}, ${bad[0][1]}.`);
    }
  }

  const total = equivalentTD(wishes, config.coefficients);
  if (status?.maxHours && total > status.maxHours) {
    err('wishes', 'total', `Votre total (${fmtH(total)} éq. TD) dépasse le plafond de ${status.maxHours} h pour votre statut.`);
  }

  /* Disponibilités */
  const stats = availabilityStats(data.availability, config);
  if (stats.unset > 0) {
    err('availability', 'grid', `${stats.unset} créneau(x) non renseigné(s) : complétez la grille (« Compléter les cases vides avec » remplit les cases restantes).`);
  }
  // Pas de nombre minimum de créneaux disponibles : certains enseignants n'ont qu'une demi-journée (v2.4.4).
  // Pas de justification demandée quand il y a peu de disponibilités (v2.6) : la précision reste facultative.
  const nums = { absent: 0, available: 0 };
  for (const [i, e] of (data.exceptions || []).entries()) {
    const k = e.kind || 'absent';
    nums[k] += 1;
    const lab = `${k === 'available' ? 'Disponibilité exceptionnelle' : 'Absence'} n°${nums[k]}`;
    if (!e.from) err('availability', `exception-${i}`, `${lab} : indiquez la date${k === 'available' ? '' : ' de début'}.`);
    else if (e.to && e.to < e.from) err('availability', `exception-${i}`, `${lab} : la date de fin précède la date de début.`);
    if (e.period === 'hours' && !absenceRange(e)) err('availability', `exception-${i}`, `${lab} : indiquez l’heure de début et l’heure de fin (fin après le début).`);
  }
  const checkRules = (list, where) => (list || []).forEach((r, i) => {
    if (!r.days?.length) err('availability', `hours-${where}-${i}`, `${where === 'base' ? 'Précision horaire' : 'Autre semaine type : précision horaire'} n°${i + 1} : choisissez au moins un jour.`);
    if (!(r.from < r.to)) err('availability', `hours-${where}-${i}`, `${where === 'base' ? 'Précision horaire' : 'Autre semaine type : précision horaire'} n°${i + 1} : l’heure de fin doit être après l’heure de début.`);
  });
  checkRules(data.availabilityHours, 'base');
  for (const [k, p] of (data.availabilityPatterns || []).entries()) {
    if (!p.weeks?.length) err('availability', `pattern-${k}`, `Autre semaine type n°${k + 1} : choisissez ses semaines.`);
    const ps = availabilityStats(p.availability, config);
    if (ps.unset > 0) err('availability', `pattern-${k}`, `Autre semaine type n°${k + 1} : ${ps.unset} créneau(x) non renseigné(s).`);
    checkRules(p.hours, `p${k}`);
  }
  if (stats.preferred === 0 && stats.unset === 0) {
    warn('availability', 'grid', 'Aucun créneau « préféré » : tous vos créneaux possibles seront traités à égalité.');
  }

  /* Organisation */
  const o = data.organisation || {};
  if (o.earliestStart && o.latestEnd && o.latestEnd <= o.earliestStart) {
    err('organisation', 'latestEnd', 'L’heure de fin doit être après l’heure de début.');
  }

  return { errors, warnings };
}

export function fmtH(h) {
  const n = Number(h) || 0;
  const H = Math.floor(n);
  const m = Math.round((n - H) * 60);
  return m ? `${H}h${String(m).padStart(2, '0')}` : `${H} h`;
}

/**
 * CM assuré à plusieurs : chaque enseignant a sa propre affectation, sur le même public. Le public d'un CM est noté
 * '' (promotion) ou « TD1,TD2 » ; le 2e enseignant du même public : « #2 » ou « TD1,TD2#2 » (3e : « #3 »…).
 */
export const cmAudience = (g) => String(g || '').replace(/#\d+$/, '');
export const cmPart = (g) => Number(String(g || '').match(/#(\d+)$/)?.[1] || 1);
export const withCmPart = (audience, part) => (part > 1 ? `${audience}#${part}` : audience);

/**
 * Règles de l'emploi du temps (Calendrier → « Règles de l'emploi du temps »), avec leurs valeurs par défaut :
 * pause déjeuner minimale (entre 11h30 et 14h) pour les étudiants et les enseignants, heures de cours maximum par jour.
 */
// lunchFrom / lunchTo : fenêtre où doit se trouver la pause déjeuner (réglable, 11h30-14h par défaut)
// spread : 'even' = départs échelonnés (chaque cours en semaines consécutives, débuts décalés) ; 'early' = tous au plus tôt
export const TIMETABLE_DEFAULTS = { lunchMin: 60, lunchFrom: '11:30', lunchTo: '14:00', maxDailyHours: 8, teacherLunch: true, useRooms: true, roomMode: 'all', spread: 'even' };
/**
 * Salles à la génération (roomMode) :
 *  - 'all'       : tous les besoins de salle des fiches (capacité, équipements, salles préférées) ;
 *  - 'essential' : seulement les CM en amphi et les cours en salle informatique ; les autres sans salle ;
 *  - 'none'      : personne n'a de salle (trouvées ailleurs, ou tout en ligne), quels que soient les vœux.
 */
export const ROOM_MODES = {
  all: 'Selon les vœux de salle des fiches',
  essential: 'CM en amphi et cours d’informatique en salle seulement',
  none: 'Sans salle pour tous (salles trouvées ailleurs ou en ligne)',
};
export const timetableRules = (cfg) => {
  const r = { ...TIMETABLE_DEFAULTS, ...(cfg?.timetable || {}) };
  if (!cfg?.timetable?.roomMode && cfg?.timetable?.useRooms === false) r.roomMode = 'none'; // ancien réglage
  r.useRooms = r.roomMode !== 'none';
  return r;
};

/**
 * Jour férié ou période sans cours (« du … au … ») qui touche cette date (AAAA-MM-JJ) pour ce niveau.
 * h.to vide = un seul jour.
 */
export const dayOffFor = (holidays, date, level) => (holidays || []).find((h) => date >= h.date && date <= (h.to || h.date)
  && (!h.levels?.length || !level || h.levels.includes(level)));
