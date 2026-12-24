/** Campagne et calendrier (onglet Calendrier). */
import { safeJson } from '../../lib/safe.js';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/connection.js';
import * as R from '../../lib/responses.js';
import { WEEK_KINDS } from '../../../shared/calendar.js';
import { TIMETABLE_DEFAULTS } from '../../../shared/schemas.js';
import { campaignOf, conflict, parse, str } from './common.js';
import { remapResponsesTo } from '../../db/seed.js';

const router = Router();

/* ---------- campagne et calendrier ---------- */

const addDaysIso = (iso, n) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

router.get('/campaign', (_req, res) => {
  const c = campaignOf();
  if (!c) return res.status(404).json({ error: 'no_campaign' });
  res.json({ campaign: c, weekKinds: WEEK_KINDS });
});

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional();
const weekSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  week: z.number().int().min(1).max(53),
  monday: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  kind: z.enum(Object.keys(WEEK_KINDS)),
  label: str(60).default(''),
});
const campaignSchema = z.object({
  label: str(120).min(1),
  opensAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Date d\u2019ouverture invalide'),
  closesAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Date de clôture invalide'),
  weeks: z.array(weekSchema).min(1, 'Déclarez au moins une semaine').max(53, 'Le calendrier ne peut pas dépasser 53 semaines'),
  // un jour (date) ou une période (date → to, incluse) sans cours
  publicHolidays: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('').transform(() => undefined)), label: str(80).default(''), levels: z.array(z.string().max(12)).max(6).optional() })).max(60),
  slots: z
    .array(z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/, 'Créneau incomplet : indiquez l’heure de début et de fin'))
    .min(1, 'Au moins un créneau horaire')
    .max(12)
    .refine((xs) => xs.every((x) => x.slice(0, 5) < x.slice(6)), 'Un créneau finit avant de commencer')
    .refine((xs) => new Set(xs).size === xs.length, 'Deux créneaux sont identiques')
    .refine((xs) => [...xs].sort().every((x, i, a) => i === 0 || a[i - 1].slice(6) <= x.slice(0, 5)), 'Deux créneaux se chevauchent'),
  saeFromWeek: z.number().int().min(1).max(53).nullable(),
  // Règles de l'emploi du temps (pause déjeuner minimale, heures de cours max par jour) — voir TIMETABLE_DEFAULTS
  timetable: z.object({
    lunchMin: z.number().int().min(0).max(150),
    lunchFrom: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    lunchTo: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    maxDailyHours: z.number().min(0).max(12),
    teacherLunch: z.boolean().default(true),
    useRooms: z.boolean().default(true), // false : les salles sont trouvées ailleurs, pas d'attribution ni de contrôle
    roomMode: z.enum(['all', 'essential', 'none']).optional(), // voir ROOM_MODES
    spread: z.enum(['even', 'early']).optional(), // départs échelonnés, ou tous au plus tôt
  }).optional(),
  parity: z.enum(['odd', 'even']).optional(),
  levels: z.array(z.object({
    key: str(20).min(1), label: str(40).min(1), odd: str(10).min(1), even: str(10).min(1),
    ...Object.fromEntries(['start', 'end', 'evalEnd', 'stageStart', 'stageEnd'].flatMap((f) => ['Odd', 'Even'].map((p) => [`${f}${p}`, isoDate]))),
  })).min(1).max(6).optional(),
});

router.put('/campaign', (req, res) => {
  const c = campaignOf();
  const data = parse(campaignSchema, req.body, res);
  if (!data) return;
  // Une même semaine ne peut apparaître qu'une fois (les numéros servent d'identifiants).
  const nums = data.weeks.map((w) => w.week);
  if (new Set(nums).size !== nums.length) return conflict(res, 'Une même semaine apparaît deux fois : le calendrier doit couvrir moins d’un an.');
  if (data.closesAt <= data.opensAt) return conflict(res, 'La date de clôture doit être après la date d’ouverture.');
  if (data.timetable) {
    const tt = { ...TIMETABLE_DEFAULTS, ...data.timetable };
    const m = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    if (m(tt.lunchTo) - m(tt.lunchFrom) < (tt.lunchMin || 0)) return conflict(res, 'La fenêtre du déjeuner est plus courte que la pause minimale demandée.');
  }
  if (data.publicHolidays.some((h) => h.to && h.to < h.date)) return conflict(res, 'Période sans cours : la date de fin est avant la date de début.');
  data.publicHolidays = data.publicHolidays.map(({ to, ...h }) => (to && to > h.date ? { ...h, to } : h)); // « au » = « du » : un seul jour
  if (new Set(data.publicHolidays.map((h) => `${h.date}|${(h.levels || []).join(',')}`)).size !== data.publicHolidays.length) return conflict(res, 'Un même jour (ou début de période) est déclaré deux fois pour les mêmes niveaux.');
  for (const l of data.levels || []) {
    for (const p of ['Odd', 'Even']) {
      const [st, en, ev, ss, se] = ['start', 'end', 'evalEnd', 'stageStart', 'stageEnd'].map((f) => l[`${f}${p}`]);
      const sem = p === 'Odd' ? l.odd : l.even;
      if (st && en && en < st) return conflict(res, `${sem} : la fin des cours est avant le début.`);
      if (en && ev && ev < en) return conflict(res, `${sem} : la fin des évaluations est avant la fin des cours.`);
      if (ss && se && se < ss) return conflict(res, `${sem} : le stage finit avant de commencer.`);
    }
  }
  data.slots = [...data.slots].sort();
  const row = db.prepare('SELECT config FROM campaigns WHERE id = ?').get(c.id);
  // Créneaux modifiés : les grilles déjà remplies sont ramenées sur les nouveaux créneaux (rien à ressaisir).
  const oldSlots = safeJson(row.config, {}, 'réglages de la campagne').slots || [];
  if (oldSlots.join() !== data.slots.join()) remapResponsesTo(c.id, data.slots);
  const config = {
    ...safeJson(row.config, {}, 'réglages de la campagne'), weeks: data.weeks, publicHolidays: data.publicHolidays, slots: data.slots, saeFromWeek: data.saeFromWeek,
    ...(data.parity ? { parity: data.parity } : {}), ...(data.timetable ? { timetable: data.timetable } : {}), ...(data.levels ? { levels: data.levels } : {}),
  };
  delete config.semesters; // déduits des niveaux et de la parité
  db.prepare('UPDATE campaigns SET label = ?, opens_at = ?, closes_at = ?, config = ? WHERE id = ?').run(
    data.label, new Date(data.opensAt).toISOString(), new Date(data.closesAt).toISOString(), JSON.stringify(config), c.id
  );
  // Points à vérifier : rentrées hors du calendrier, semestres sans ressources, nom de campagne.
  const saved = R.getCampaign(c.id);
  const warnings = [];
  const first = data.weeks[0]?.monday;
  const lastMonday = data.weeks.at(-1)?.monday;
  for (const s of saved.config.semesters) {
    if (s.start && lastMonday && (s.start > addDaysIso(lastMonday, 6) || s.start < first)) {
      warnings.push(`La rentrée de ${s.key} (${s.start.split('-').reverse().join('/')}) est en dehors des semaines du calendrier : régénérez les semaines.`);
    }
    if (!db.prepare('SELECT 1 FROM courses WHERE campaign_id = ? AND semester = ?').get(c.id, s.key)) {
      warnings.push(`Aucune ressource en ${s.key} : ajoutez-les dans l’onglet Répartition avant d’inviter les enseignants.`);
    }
  }
  const p = saved.config.parity === 'even' ? 'pair' : 'impair';
  if (/impair|pair/i.test(data.label) && !new RegExp(`\\b${p}s?\\b`, 'i').test(data.label)) warnings.push(`Le nom de la campagne (« ${data.label} ») ne correspond plus aux semestres ${p}s.`);
  res.json({ campaign: saved, warnings });
});

export default router;
