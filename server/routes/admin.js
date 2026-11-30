/**
 * Espace « Équipe programme » (session admin obligatoire).
 *
 *   GET  /campaign                 campagne + configuration
 *   PUT  /campaign                 libellé, dates d'ouverture, calendrier, créneaux
 *   GET  /teachers                 enseignants + état de leur fiche + heures affectées
 *   POST /teachers                 ajout manuel       DELETE /teachers/:id
 *   POST /teachers/import          coller une liste (Nom ; Prénom ; e-mail)
 *   POST /invite                   { ids } ou { mode: 'all' | 'pending' }
 *   GET  /courses                  tableau de répartition : ressources, besoins, vœux, affectations
 *   POST /courses  PUT/DELETE /courses/:id   POST /courses/import
 *   PUT  /assignments              affecter (ou retirer) un enseignant à un CM / groupe
 *   GET/POST /groups  PUT/DELETE /groups/:id
 *   GET/POST /rooms   PUT/DELETE /rooms/:id
 *   GET  /export.csv  /export.json
 *   POST /teachers/:id/link        nouveau lien personnel à copier (sans passer par l'e-mail)
 *   GET/PUT /settings  POST /settings/test-email  PUT /password  GET /outbox
 */
import { Router } from 'express';
import { z } from 'zod';
import { db, nowIso } from '../db/connection.js';
import { requireAdmin } from '../middleware/requireAdmin.js';
import { buildFicheRouter } from './teacher.js';
import * as R from '../lib/responses.js';
import { inviteTeachers } from '../lib/invitations.js';
import { equivalentTD, formatWeeks, ROOM_NEEDS } from '../../shared/schemas.js';
import { WEEK_KINDS } from '../../shared/calendar.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { projectRoot, dbPath, isCloud } from '../db/connection.js';
import { issueToken, tokenTtlDays } from '../lib/tokens.js';
import { sendTestEmail } from '../lib/mailer.js';
import { buildFicheWorkbook, parseFicheWorkbook, norm as normText } from '../lib/excelFiche.js';
import * as P from '../lib/planner.js';
import * as B from '../lib/backup.js';
import * as U from '../lib/users.js';
import { dataVersion } from '../lib/changes.js';
import {
  appUrl, getSetting, setSetting, lanAddresses, isDesktop, mailConfigured, passwordSource, checkPassword, hashPassword, demoMode,
} from '../lib/settings.js';

const router = Router();
router.use(requireAdmin);

/* ---------- utilitaires ---------- */

const campaignOf = () => R.getCurrentCampaign();
function parse(schema, body, res) {
  const p = schema.safeParse(body);
  if (!p.success) {
    res.status(422).json({ error: 'validation', issues: p.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })) });
    return null;
  }
  return p.data;
}
const conflict = (res, message) => res.status(409).json({ error: 'conflict', message });
const isUnique = (e) => /UNIQUE/.test(String(e?.message));
const optNum = z.number({ error: 'Nombre attendu' }).min(0, 'Le volume ne peut pas être négatif').max(2000, 'Volume trop grand (2000 h maximum)').nullable().optional();
const str = (max) => z.string().trim().max(max);

/** Découpe un texte collé depuis Excel (tabulations), un CSV (; ou ,) ou une liste. */
function splitRows(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (l.includes('\t') ? l.split('\t') : l.includes(';') ? l.split(';') : l.split(',')).map((c) => c.trim().replace(/^"|"$/g, '')));
}
const num = (v) => {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(',', '.').replace(/h$/i, ''));
  return Number.isFinite(n) ? n : null;
};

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
  publicHolidays: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), label: str(80).default('') })).max(40),
  slots: z
    .array(z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/, 'Créneau incomplet : indiquez l’heure de début et de fin'))
    .min(1, 'Au moins un créneau horaire')
    .max(12)
    .refine((xs) => xs.every((x) => x.slice(0, 5) < x.slice(6)), 'Un créneau finit avant de commencer')
    .refine((xs) => new Set(xs).size === xs.length, 'Deux créneaux sont identiques')
    .refine((xs) => [...xs].sort().every((x, i, a) => i === 0 || a[i - 1].slice(6) <= x.slice(0, 5)), 'Deux créneaux se chevauchent'),
  saeFromWeek: z.number().int().min(1).max(53).nullable(),
  parity: z.enum(['odd', 'even']).optional(),
  levels: z.array(z.object({
    key: str(20).min(1), label: str(40).min(1), odd: str(10).min(1), even: str(10).min(1),
    startOdd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    startEven: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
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
  if (new Set(data.publicHolidays.map((h) => h.date)).size !== data.publicHolidays.length) return conflict(res, 'Un même jour férié est déclaré deux fois.');
  data.slots = [...data.slots].sort();
  const row = db.prepare('SELECT config FROM campaigns WHERE id = ?').get(c.id);
  const config = {
    ...JSON.parse(row.config), weeks: data.weeks, publicHolidays: data.publicHolidays, slots: data.slots, saeFromWeek: data.saeFromWeek,
    ...(data.parity ? { parity: data.parity } : {}), ...(data.levels ? { levels: data.levels } : {}),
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

/* ---------- enseignants ---------- */

function teacherRows(c) {
  const rows = db
    .prepare(
      `SELECT t.id, t.last_name AS lastName, t.first_name AS firstName, t.email, t.contact_email AS contactEmail, t.phone,
              COALESCE(r.state, 'not_started') AS state, r.submitted_at AS submittedAt, r.updated_at AS updatedAt, r.data,
              (SELECT MAX(sent_at) FROM email_log e WHERE e.teacher_id = t.id AND e.kind = 'invitation' AND e.status IN ('sent', 'queued')) AS invitedAt
         FROM teachers t LEFT JOIN responses r ON r.teacher_id = t.id AND r.campaign_id = ?
        ORDER BY t.last_name, t.first_name`
    )
    .all(c.id);
  const assigned = new Map();
  for (const a of db.prepare('SELECT teacher_id, type, hours FROM assignments WHERE campaign_id = ?').all(c.id)) {
    const k = c.config.coefficients[a.type.toLowerCase()] ?? 1;
    assigned.set(a.teacher_id, (assigned.get(a.teacher_id) || 0) + a.hours * k);
  }
  return rows.map(({ data, ...t }) => {
    const d = data ? JSON.parse(data) : null;
    const st = c.config.statuses.find((x) => x.value === d?.teacherStatus);
    return {
      ...t,
      serviceHours: st?.serviceHours ?? null,
      maxHours: st?.maxHours ?? null,
      teacherStatus: d?.teacherStatus ?? null,
      requestedEqTD: d ? equivalentTD(d.wishes || [], c.config.coefficients) : 0,
      assignedEqTD: Math.round((assigned.get(t.id) || 0) * 100) / 100,
    };
  });
}

router.get('/teachers', (_req, res) => {
  const c = campaignOf();
  res.json({ teachers: teacherRows(c), statuses: c.config.statuses });
});

const teacherSchema = z.object({
  lastName: str(80).min(1, 'Nom obligatoire'),
  firstName: str(80).min(1, 'Prénom obligatoire'),
  email: str(254).email('E-mail invalide'),
});

router.post('/teachers', (req, res) => {
  const t = parse(teacherSchema, req.body, res);
  if (!t) return;
  try {
    db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(t.lastName, t.firstName, t.email.toLowerCase());
  } catch (e) {
    if (isUnique(e)) return conflict(res, 'Cet e-mail existe déjà.');
    throw e;
  }
  res.json({ teachers: teacherRows(campaignOf()) });
});

router.post('/teachers/import', (req, res) => {
  const rows = splitRows(req.body?.text);
  let added = 0;
  let updated = 0;
  const errors = [];
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  db.transaction(() => {
    rows.forEach((cols, i) => {
      const email = cols.find((c) => emailRe.test(c));
      if (!email) {
        if (i === 0) return; // ligne d'en-tête
        errors.push(`Ligne ${i + 1} : pas d'adresse e-mail.`);
        return;
      }
      const names = cols.filter((c) => c !== email && c);
      const [lastName = '', firstName = ''] = names;
      if (!lastName) {
        errors.push(`Ligne ${i + 1} : nom manquant.`);
        return;
      }
      const existing = db.prepare('SELECT id FROM teachers WHERE email = ?').get(email.toLowerCase());
      if (existing) {
        db.prepare('UPDATE teachers SET last_name = ?, first_name = ?, updated_at = ? WHERE id = ?').run(lastName, firstName, nowIso(), existing.id);
        updated += 1;
      } else {
        db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(lastName, firstName, email.toLowerCase());
        added += 1;
      }
    });
  })();
  res.json({ added, updated, errors, teachers: teacherRows(campaignOf()) });
});

router.delete('/teachers/:id', (req, res) => {
  db.prepare('DELETE FROM teachers WHERE id = ?').run(Number(req.params.id));
  res.json({ teachers: teacherRows(campaignOf()) });
});

router.post('/invite', async (req, res) => {
  const c = campaignOf();
  let ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : [];
  if (req.body?.mode === 'all') ids = db.prepare('SELECT id FROM teachers').all().map((t) => t.id);
  if (req.body?.mode === 'pending') ids = teacherRows(c).filter((t) => t.state !== 'submitted').map((t) => t.id);
  const r = await inviteTeachers(c, ids);
  res.json({ ...r, teachers: teacherRows(c) });
});

/** Liens de plusieurs enseignants d'un coup (« Nom Prénom : lien »), à coller dans un e-mail ou un tableau. */
router.post('/teachers/links', (req, res) => {
  const c = campaignOf();
  const rows = teacherRows(c).filter((t) => (req.body?.mode === 'all' ? true : t.state !== 'submitted'));
  const lines = [];
  const log = db.prepare("INSERT INTO email_log (teacher_id, kind, recipient, subject, status) VALUES (?, 'invitation', '(lien copié)', 'Lien copié par l''équipe programme', 'sent')");
  db.transaction(() => {
    for (const t of rows) {
      const { url } = issueToken({ teacherId: t.id, campaignId: c.id, revokePrevious: false });
      log.run(t.id);
      lines.push({ name: `${t.lastName} ${t.firstName}`, email: t.contactEmail || t.email, url });
    }
  })();
  res.json({ links: lines, teachers: teacherRows(c) });
});

router.post('/teachers/:id/link', (req, res) => {
  const c = campaignOf();
  const t = db.prepare('SELECT id FROM teachers WHERE id = ?').get(Number(req.params.id));
  if (!t) return res.status(404).json({ error: 'not_found' });
  // Lien supplémentaire : ceux déjà transmis à l'enseignant restent valables.
  const { url, expiresAt } = issueToken({ teacherId: t.id, campaignId: c.id, revokePrevious: false });
  db.prepare("INSERT INTO email_log (teacher_id, kind, recipient, subject, status) VALUES (?, 'invitation', '(lien copié)', 'Lien copié par l''équipe programme', 'sent')").run(t.id);
  res.json({ url, expiresAt, teachers: teacherRows(c) });
});

/* ---------- fiche d'un enseignant ouverte par l'équipe programme ---------- */

const ficheRouter = buildFicheRouter({ asAdmin: true });
router.use('/fiches/:teacherId', (req, res, next) => {
  const t = db.prepare('SELECT id FROM teachers WHERE id = ?').get(Number(req.params.teacherId));
  if (!t) return res.status(404).json({ error: 'not_found' });
  req.teacherId = t.id;
  req.campaignId = campaignOf().id;
  next();
}, ficheRouter);

/* ---------- fiche de vœux Excel ---------- */

router.get('/excel/fiche.xlsx', async (req, res) => {
  const c = campaignOf();
  const courses = R.getCourses(c.id, { activeOnly: true });
  let teacher = null;
  let draft = null;
  if (req.query.teacherId) {
    const t = db.prepare('SELECT * FROM teachers WHERE id = ?').get(Number(req.query.teacherId));
    if (!t) return res.status(404).json({ error: 'not_found' });
    teacher = { id: t.id, lastName: t.last_name, firstName: t.first_name, email: t.email, contactEmail: t.contact_email, phone: t.phone };
    draft = R.getResponse(t.id, c.id).draft;
  }
  const buf = await buildFicheWorkbook({ campaign: c, courses, teacher, draft });
  const name = teacher ? `Fiche de voeux - ${teacher.lastName} ${teacher.firstName}` : 'Fiche de voeux';
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name.normalize('NFD').replace(/[^\w .-]/g, '')}.xlsx"`);
  res.send(Buffer.from(buf));
});

/** Import : { file: base64, filename, teacherId?, confirm? }. Sans confirm → aperçu seulement. */
router.post('/excel/import', async (req, res) => {
  const c = campaignOf();
  const b64 = String(req.body?.file || '');
  if (!b64 || b64.length > 14_000_000) return res.status(422).json({ error: 'invalid', message: 'Fichier absent ou trop volumineux (10 Mo maximum).' });
  let parsed;
  try {
    parsed = await parseFicheWorkbook(Buffer.from(b64, 'base64'), { campaign: c, courses: R.getCourses(c.id, { activeOnly: true }) });
  } catch (e) {
    return res.status(422).json({ error: 'invalid', message: e.message });
  }
  const { teacher: tx, teacherIdHint, draft, issues, validation } = parsed;
  // Qui est l'enseignant ? choix explicite > e-mail > fiche pré-remplie (si le nom concorde) > nom
  const all = db.prepare('SELECT * FROM teachers').all();
  const sameName = (x) => tx.lastName && normText(x.last_name) === normText(tx.lastName) && (!tx.firstName || normText(x.first_name) === normText(tx.firstName));
  let t = null;
  if (req.body?.teacherId) t = all.find((x) => x.id === Number(req.body.teacherId)) || null;
  if (!t && tx.email) t = all.find((x) => x.email?.toLowerCase() === tx.email || x.contact_email?.toLowerCase() === tx.email) || null;
  if (!t && teacherIdHint) {
    const h = all.find((x) => x.id === teacherIdHint);
    if (h && (!tx.lastName || sameName(h))) t = h;
    else if (h) issues.push(`Fiche préparée pour ${h.last_name} ${h.first_name}, mais remplie au nom de ${tx.lastName} ${tx.firstName} : choisissez l’enseignant.`);
  }
  if (!t && tx.lastName) {
    const same = all.filter(sameName);
    if (same.length === 1) [t] = same;
    else if (same.length > 1) issues.push(`Plusieurs enseignants s’appellent ${tx.lastName} : choisissez le bon.`);
  }
  const current = t ? R.getResponse(t.id, c.id) : null;
  const summary = {
    filename: String(req.body?.filename || ''),
    teacher: t ? { id: t.id, name: `${t.last_name} ${t.first_name}`, state: current.state } : null,
    found: tx,
    wishes: draft.wishes.length,
    interventions: draft.wishes.reduce((n, w) => n + w.interventions.length, 0),
    slots: Object.keys(draft.availability).length,
    issues,
    errors: validation.errors.map((e) => e.message),
    warnings: validation.warnings.map((e) => e.message),
    saved: false,
  };
  if (!req.body?.confirm || !t) return res.json(summary);
  // E-mail de contact : seulement s'il est valide et n'appartient pas à un autre enseignant.
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(tx.email) && !all.some((x) => x.id !== t.id && (x.email?.toLowerCase() === tx.email || x.contact_email?.toLowerCase() === tx.email));
  db.prepare('UPDATE teachers SET contact_email = COALESCE(?, contact_email), phone = COALESCE(NULLIF(?, \'\'), phone), updated_at = ? WHERE id = ?').run(emailOk ? tx.email : null, tx.phone.slice(0, 30), nowIso(), t.id);
  // Champs absents du modèle Excel : repris de la fiche existante.
  const before = current?.draft?.wishes || [];
  for (const w of draft.wishes) {
    const old = before.find((x) => x.courseId === w.courseId);
    if (!old) continue;
    w.preferredRooms = old.preferredRooms || [];
    w.afterCourseId = old.afterCourseId ?? null;
    w.extraHoursReason = old.extraHoursReason || '';
    if (!w.roomNote) w.roomNote = old.roomNote || '';
  }
  R.saveDraft(t.id, c.id, draft, c.config);
  db.prepare('UPDATE responses SET submitted_at = NULL WHERE teacher_id = ? AND campaign_id = ?').run(t.id, c.id);
  res.json({ ...summary, saved: true, teachers: teacherRows(c) });
});


/* ---------- emploi du temps (proposition par niveau) ---------- */

router.get('/planning', (req, res) => {
  const c = campaignOf();
  const ctx = P.loadContext(c.id);
  const level = ctx.levels.find((l) => l.level === req.query.level) || ctx.levels[0];
  const weeks = P.levelWeeks(ctx.cfg, level);
  const levelIds = new Set(ctx.assignments.filter((a) => ctx.courses.get(a.courseId)?.semester === level.key).map((a) => a.id));
  const byId = new Map(ctx.assignments.map((a) => [a.id, a]));
  const all = db.prepare('SELECT * FROM placements WHERE campaign_id = ? ORDER BY week, day, slot').all(c.id).filter((p) => levelIds.has(p.assignment_id));
  const perWeek = Object.fromEntries(weeks.map((w) => [w.week, 0]));
  for (const p of all) perWeek[p.week] = (perWeek[p.week] || 0) + 1;
  const week = Number(req.query.week) || weeks.find((w) => perWeek[w.week])?.week || weeks[0]?.week || null;
  const sessions = all.filter((p) => p.week === week).map((p) => ({
    id: p.id, week: p.week, day: p.day, slot: p.slot, room: p.room, locked: Boolean(p.locked), ...P.describe(ctx, byId.get(p.assignment_id)),
    conflicts: P.conflictsFor(ctx, p.id, byId.get(p.assignment_id), p.week, p.day, p.slot, p.room),
  }));
  // Séances rangées sur une semaine qui n'est plus une semaine de cours du niveau (calendrier modifié)
  const weekSet = new Set(weeks.map((w) => w.week));
  const outside = all.filter((p) => !weekSet.has(p.week)).length;
  res.json({
    levels: ctx.levels, level: level.level, semester: level.key, start: level.start,
    weeks: weeks.map((w) => ({ week: w.week, monday: w.monday, count: perWeek[w.week] || 0 })),
    week, days: ctx.cfg.days, slots: ctx.cfg.slots, rooms: ctx.rooms.map((r) => r.name),
    sessions, total: all.length, hoursPlaced: Math.round(all.reduce((h, p) => h + P.slotHours(p.slot), 0) * 100) / 100, outside, missing: P.coverage(ctx, level.level),
    assignments: ctx.assignments.filter((a) => levelIds.has(a.id)).length,
  });
});

router.post('/planning/generate', (req, res) => {
  const c = campaignOf();
  try {
    const level = String(req.body?.level || '');
    if (level !== 'all') return res.json(P.generate(c.id, level));
    // Tous les niveaux d'un coup : chacun tient compte de ce qui est déjà placé pour les autres
    // (enseignants communs, salles). Les niveaux sont vidés d'abord pour repartir à égalité.
    const out = { placed: 0, placedHours: 0, unplaced: [], warnings: [], byLevel: {} };
    const ctx = P.loadContext(c.id);
    db.prepare('DELETE FROM placements WHERE campaign_id = ? AND locked = 0').run(c.id);
    for (const l of ctx.levels) {
      const r = P.generate(c.id, l.level);
      out.placed += r.placed;
      out.unplaced.push(...r.unplaced);
      out.warnings.push(...r.warnings);
      out.placedHours += r.placedHours;
      out.byLevel[l.level] = { placed: r.placed, unplaced: r.unplaced.length };
    }
    res.json(out);
  } catch (e) {
    res.status(422).json({ error: 'invalid', message: e.message });
  }
});

/** Vérifie semaine, jour, créneau et salle d'une séance saisie à la main. Renvoie un message d'erreur ou null. */
function checkSlot(ctx, a, { week, day, slot, room }) {
  const course = ctx.courses.get(a.courseId);
  const level = ctx.levels.find((l) => l.key === course?.semester);
  if (!level) return 'Cette ressource n’appartient pas à un semestre actif.';
  if (!Number.isInteger(week) || !P.levelWeeks(ctx.cfg, level).some((w) => w.week === week)) return `La semaine doit être une semaine de cours de ${level.level}.`;
  if (!ctx.cfg.days.some((d) => d.key === day) || !ctx.cfg.slots.includes(slot)) return 'Créneau invalide.';
  if (room && !ctx.rooms.some((r) => r.name === room)) return `La salle ${room} n’existe pas (onglet Salles).`;
  return null;
}

/** Ajoute une séance à la main pour une affectation incomplète. */
router.post('/planning/sessions', (req, res) => {
  const c = campaignOf();
  const { assignmentId, week, day, slot, room = null, force = false } = req.body || {};
  const ctx = P.loadContext(c.id);
  const a = ctx.assignments.find((x) => x.id === Number(assignmentId));
  if (!a) return res.status(404).json({ error: 'not_found', message: 'Enseignement introuvable.' });
  const bad = checkSlot(ctx, a, { week: Number(week), day, slot, room });
  if (bad) return res.status(422).json({ error: 'invalid', message: bad });
  const conflicts = P.conflictsFor(ctx, 0, a, Number(week), day, slot, room);
  if (conflicts.length && !force) return res.status(409).json({ error: 'conflict', conflicts });
  db.prepare('INSERT INTO placements (campaign_id, assignment_id, week, day, slot, room, locked) VALUES (?, ?, ?, ?, ?, ?, 1)').run(c.id, a.id, Number(week), day, slot, room || null);
  res.json({ ok: true, conflicts });
});

/** Déplace / verrouille une séance. Une séance déplacée à la main est verrouillée. */
router.put('/planning/sessions/:id', (req, res) => {
  const c = campaignOf();
  const p = db.prepare('SELECT * FROM placements WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  if (!p) return res.status(404).json({ error: 'not_found' });
  const b = req.body || {};
  const next = { week: Number(b.week ?? p.week), day: b.day ?? p.day, slot: b.slot ?? p.slot, room: b.room === undefined ? p.room : b.room || null };
  const ctx = P.loadContext(c.id);
  const a = ctx.assignments.find((x) => x.id === p.assignment_id);
  // Vue périmée : la séance a été déplacée par un collègue depuis l'affichage.
  if (b.from && (b.from.week !== p.week || b.from.day !== p.day || b.from.slot !== p.slot)) {
    return res.status(409).json({ error: 'stale', message: 'Cette séance vient d’être déplacée par un collègue : la page a été actualisée.' });
  }
  const moved = next.week !== p.week || next.day !== p.day || next.slot !== p.slot || next.room !== p.room;
  if (moved) {
    const bad = checkSlot(ctx, a, next);
    if (bad) return res.status(422).json({ error: 'invalid', message: bad });
    const conflicts = P.conflictsFor(ctx, p.id, a, next.week, next.day, next.slot, next.room);
    if (conflicts.length && !b.force) return res.status(409).json({ error: 'conflict', conflicts });
  }
  const locked = b.locked === undefined ? (moved ? 1 : p.locked) : b.locked ? 1 : 0;
  db.prepare('UPDATE placements SET week = ?, day = ?, slot = ?, room = ?, locked = ? WHERE id = ?').run(next.week, next.day, next.slot, next.room, locked, p.id);
  res.json({ ok: true });
});

router.delete('/planning/sessions/:id', (req, res) => {
  db.prepare('DELETE FROM placements WHERE id = ? AND campaign_id = ?').run(Number(req.params.id), campaignOf().id);
  res.json({ ok: true });
});

/** Vide la proposition d'un niveau (keepLocked : garder les séances verrouillées). */
router.post('/planning/clear', (req, res) => {
  const c = campaignOf();
  const ctx = P.loadContext(c.id);
  const level = ctx.levels.find((l) => l.level === req.body?.level);
  if (!level) return res.status(422).json({ error: 'invalid', message: 'Niveau inconnu.' });
  const ids = ctx.assignments.filter((a) => ctx.courses.get(a.courseId)?.semester === level.key).map((a) => a.id);
  const del = db.prepare(`DELETE FROM placements WHERE campaign_id = ? AND assignment_id = ?${req.body?.keepLocked ? ' AND locked = 0' : ''}`);
  db.transaction(() => ids.forEach((id) => del.run(c.id, id)))();
  res.json({ ok: true });
});

function hpConfig() {
  try {
    const v = JSON.parse(getSetting('hpExport') || 'null');
    if (v?.columns?.length) return { ...P.HP_DEFAULT, ...v, columns: v.columns.filter((k) => P.HP_COLUMNS[k]) };
  } catch { /* valeur illisible : défaut */ }
  return P.HP_DEFAULT;
}
router.get('/planning/export-config', (_req, res) => {
  res.json({ config: hpConfig(), columns: Object.entries(P.HP_COLUMNS).map(([key, c]) => ({ key, label: c.label })) });
});
router.put('/planning/export-config', (req, res) => {
  const cfg = parse(z.object({
    columns: z.array(z.enum(Object.keys(P.HP_COLUMNS))).min(1, 'Choisissez au moins une colonne').max(30),
    separator: z.enum([';', ',', '\t']),
    perSession: z.boolean(),
  }), req.body, res);
  if (!cfg) return;
  cfg.columns = [...new Set(cfg.columns)];
  setSetting('hpExport', JSON.stringify(cfg));
  res.json({ config: cfg });
});
router.get('/planning/hyperplanning.csv', (req, res) => {
  const c = campaignOf();
  let cfg = hpConfig();
  // Format affiché à l'écran (non encore enregistré) : ?columns=a,b&sep=;&perSession=1
  if (req.query.columns) {
    const cols = [...new Set(String(req.query.columns).split(',').filter((k) => P.HP_COLUMNS[k]))];
    const sep = { semicolon: ';', comma: ',', tab: '\t' }[req.query.sep] || cfg.separator;
    if (cols.length) cfg = { columns: cols, separator: sep, perSession: req.query.perSession === '1' };
  }
  const level = String(req.query.level || 'all');
  if (level !== 'all' && !P.loadContext(c.id).levels.some((l) => l.level === level)) return res.status(422).json({ error: 'invalid', message: 'Niveau inconnu.' });
  const rows = P.exportRows(c.id, level, { perSession: cfg.perSession });
  const cols = cfg.columns.map((k) => P.HP_COLUMNS[k]);
  const sep = cfg.separator;
  const cell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return s.includes(sep) || /["\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.map((x) => x.header), ...rows.map((r) => cols.map((x) => x.get(r)))];
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="hyperplanning-${level}.csv"`);
  res.send('﻿' + lines.map((l) => l.map(cell).join(sep)).join('\r\n'));
});

/* ---------- tableau de répartition ---------- */

function repartition(c) {
  const courses = R.getCourses(c.id);
  const groups = R.getGroups(c.id);
  const teachers = new Map(db.prepare('SELECT id, last_name, first_name FROM teachers').all().map((t) => [t.id, `${t.last_name} ${t.first_name}`]));
  const wishRows = db
    .prepare(
      `SELECT w.course_id, w.type, w.groups, w.any_groups, w.hours_per_group, w.priority, r.teacher_id, r.state
         FROM wishes w JOIN responses r ON r.id = w.response_id WHERE r.campaign_id = ?`
    )
    .all(c.id);
  const assignRows = db.prepare('SELECT * FROM assignments WHERE campaign_id = ?').all(c.id);

  return courses.map((course) => {
    const scope = groups.filter((g) => g.semester === course.semester && (!course.parcours || g.parcours === course.parcours));
    const td = scope.filter((g) => g.type === 'TD');
    const tp = scope.filter((g) => g.type === 'TP');
    const need = {
      CM: course.pnCm ?? null,
      TD: course.pnTd != null ? course.pnTd * td.length : null,
      TP: course.pnTp != null ? course.pnTp * tp.length : null,
    };
    const wishes = wishRows
      .filter((w) => w.course_id === course.id)
      .map((w) => {
        const g = JSON.parse(w.groups);
        const n = w.type === 'CM' ? 1 : g.length || w.any_groups || 0;
        return {
          teacherId: w.teacher_id, teacher: teachers.get(w.teacher_id), state: w.state, type: w.type, priority: w.priority,
          groups: g, anyGroups: w.any_groups, hoursPerGroup: w.hours_per_group, hours: w.hours_per_group * n,
        };
      });
    const requested = { CM: 0, TD: 0, TP: 0 };
    for (const w of wishes) requested[w.type] += w.hours;
    const assignments = assignRows
      .filter((a) => a.course_id === course.id)
      .map((a) => ({ type: a.type, groupName: a.group_name, teacherId: a.teacher_id, teacher: teachers.get(a.teacher_id), hours: a.hours, updatedAt: a.updated_at }));
    const assigned = { CM: 0, TD: 0, TP: 0 };
    for (const a of assignments) assigned[a.type] += a.hours;
    const known = new Set(scope.map((g) => g.name));
    const orphanAssignments = assignments.filter((a) => a.type !== 'CM' && !known.has(a.groupName));
    return { ...course, groupsTD: td.map((g) => g.name), groupsTP: tp.map((g) => g.name), need, requested, assigned, wishes, assignments, orphanAssignments };
  });
}

router.get('/courses', (_req, res) => {
  const c = campaignOf();
  res.json({
    courses: repartition(c),
    teachers: db.prepare('SELECT id, last_name AS lastName, first_name AS firstName FROM teachers ORDER BY last_name').all(),
    semesters: c.config.allSemesters,
    parcours: c.config.parcours,
  });
});

const courseSchema = z.object({
  code: str(40).min(1, 'Code obligatoire'),
  apogee: str(40).nullable().optional(),
  title: str(200).min(1, 'Intitulé obligatoire'),
  semester: str(10).min(1),
  parcours: str(20).nullable().optional(),
  kind: z.enum(['R', 'SAE']),
  pnCm: optNum,
  pnTd: optNum,
  pnTp: optNum,
  toConfirm: z.boolean().optional(),
});
const courseArgs = (c, d) => [d.code, d.apogee || null, d.title, d.semester, d.parcours || null, d.kind, d.pnCm ?? null, d.pnTd ?? null, d.pnTp ?? null, d.toConfirm ? 1 : 0];

router.post('/courses', (req, res) => {
  const c = campaignOf();
  const d = parse(courseSchema, req.body, res);
  if (!d) return;
  try {
    db.prepare(
      `INSERT INTO courses (code, apogee_code, title, semester, parcours, kind, pn_cm, pn_td, pn_tp, to_confirm, campaign_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(...courseArgs(c, d), c.id);
  } catch (e) {
    if (isUnique(e)) return conflict(res, `Le code ${d.code} existe déjà.`);
    throw e;
  }
  res.json({ courses: repartition(c) });
});

router.put('/courses/:id', (req, res) => {
  const c = campaignOf();
  const d = parse(courseSchema, req.body, res);
  if (!d) return;
  try {
    db.prepare(
      `UPDATE courses SET code = ?, apogee_code = ?, title = ?, semester = ?, parcours = ?, kind = ?, pn_cm = ?, pn_td = ?, pn_tp = ?, to_confirm = ?
        WHERE id = ? AND campaign_id = ?`
    ).run(...courseArgs(c, d), Number(req.params.id), c.id);
  } catch (e) {
    if (isUnique(e)) return conflict(res, `Le code ${d.code} existe déjà.`);
    throw e;
  }
  res.json({ courses: repartition(c) });
});

router.delete('/courses/:id', (req, res) => {
  const c = campaignOf();
  const id = Number(req.params.id);
  db.transaction(() => {
    db.prepare('DELETE FROM courses WHERE id = ? AND campaign_id = ?').run(id, c.id);
    R.purgeCourseFromResponses(c.id, id); // les fiches ne gardent pas de vœu « fantôme »
  })();
  res.json({ courses: repartition(c) });
});

/**
 * Import d'un tableau collé : Code ; Code Apogée ; Intitulé ; Semestre ; Parcours ; CM ; TD ; TP
 * (une ligne d'en-tête est ignorée). Les codes existants sont mis à jour.
 */
router.post('/courses/import', (req, res) => {
  const c = campaignOf();
  const sems = new Set(c.config.allSemesters.map((s) => s.key));
  const parcours = new Set(Object.keys(c.config.parcours));
  let added = 0;
  let updated = 0;
  const errors = [];
  db.transaction(() => {
    splitRows(req.body?.text).forEach((cols, i) => {
      const [code, apogee, title, semester, parc, cm, td, tp] = cols;
      if (!code || /^code/i.test(code)) return;
      const sem = String(semester || '').toUpperCase().replace(/\s/g, '');
      if (!title) return errors.push(`Ligne ${i + 1} : intitulé manquant.`);
      if (!sems.has(sem)) return errors.push(`Ligne ${i + 1} : semestre « ${semester} » inconnu (${[...sems].join(', ')}).`);
      const p = String(parc || '').toUpperCase().trim();
      if (p && !parcours.has(p) && !/^(TC|TRONC)/.test(p)) return errors.push(`Ligne ${i + 1} : parcours « ${parc} » inconnu.`);
      const d = {
        code, apogee: apogee || null, title, semester: sem, parcours: p && parcours.has(p) ? p : null,
        kind: /^SA/i.test(code) ? 'SAE' : 'R', pnCm: num(cm), pnTd: num(td), pnTp: num(tp), toConfirm: false,
      };
      const existing = db.prepare('SELECT id FROM courses WHERE campaign_id = ? AND code = ?').get(c.id, code);
      if (existing) {
        db.prepare(
          `UPDATE courses SET code = ?, apogee_code = ?, title = ?, semester = ?, parcours = ?, kind = ?, pn_cm = ?, pn_td = ?, pn_tp = ?, to_confirm = ? WHERE id = ?`
        ).run(...courseArgs(c, d), existing.id);
        updated += 1;
      } else {
        db.prepare(
          `INSERT INTO courses (code, apogee_code, title, semester, parcours, kind, pn_cm, pn_td, pn_tp, to_confirm, campaign_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(...courseArgs(c, d), c.id);
        added += 1;
      }
    });
  })();
  res.json({ added, updated, errors, courses: repartition(c) });
});

const assignmentSchema = z.object({
  courseId: z.number().int().positive(),
  type: z.enum(['CM', 'TD', 'TP']),
  groupName: str(40).default(''),
  teacherId: z.number().int().positive().nullable(),
  hours: z.number().min(0).max(500).default(0),
});

router.put('/assignments', (req, res) => {
  const c = campaignOf();
  const a = parse(assignmentSchema, req.body, res);
  if (!a) return;
  const groupName = a.type === 'CM' ? '' : a.groupName;
  // Vue périmée (un collègue a modifié cette affectation entre-temps) : refus plutôt qu'écrasement.
  if (req.body && 'baseUpdatedAt' in req.body) {
    const cur = db.prepare('SELECT updated_at FROM assignments WHERE course_id = ? AND type = ? AND group_name = ? AND campaign_id = ?').get(a.courseId, a.type, groupName, c.id);
    if ((cur?.updated_at ?? null) !== (req.body.baseUpdatedAt ?? null)) {
      return res.status(409).json({ error: 'conflict', message: 'Cette affectation vient d’être modifiée par un collègue : la page a été actualisée, vérifiez puis recommencez.', course: repartition(c).find((x) => x.id === a.courseId) });
    }
  }
  if (!db.prepare('SELECT 1 FROM courses WHERE id = ? AND campaign_id = ?').get(a.courseId, c.id)) return res.status(404).json({ error: 'not_found', message: 'Ressource introuvable.' });
  if (a.teacherId !== null && !db.prepare('SELECT 1 FROM teachers WHERE id = ?').get(a.teacherId)) return res.status(404).json({ error: 'not_found', message: 'Enseignant introuvable.' });
  const prev = db.prepare('SELECT id, teacher_id FROM assignments WHERE course_id = ? AND type = ? AND group_name = ? AND campaign_id = ?').get(a.courseId, a.type, groupName, c.id);
  // Nouvel enseignant : ses séances non verrouillées sont retirées de l'emploi du temps (à régénérer) ;
  // les verrouillées restent et apparaissent en conflit si besoin.
  if (prev && a.teacherId !== null && prev.teacher_id !== a.teacherId) db.prepare('DELETE FROM placements WHERE assignment_id = ? AND locked = 0').run(prev.id);
  if (a.teacherId === null) {
    db.prepare('DELETE FROM assignments WHERE course_id = ? AND type = ? AND group_name = ? AND campaign_id = ?').run(a.courseId, a.type, groupName, c.id);
  } else {
    db.prepare(
      `INSERT INTO assignments (campaign_id, course_id, type, group_name, teacher_id, hours, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (course_id, type, group_name) DO UPDATE SET teacher_id = excluded.teacher_id, hours = excluded.hours, updated_at = excluded.updated_at`
    ).run(c.id, a.courseId, a.type, groupName, a.teacherId, a.hours, nowIso());
  }
  res.json({ course: repartition(c).find((x) => x.id === a.courseId) });
});

/* ---------- propositions d'affectation depuis les fiches reçues ---------- */

/**
 * Pour chaque CM et chaque groupe encore sans enseignant, propose qui l'a demandé dans une fiche reçue
 * (état « envoyée »). Les vœux sur des groupes précis passent d'abord ; les vœux « indifférent n »
 * complètent ensuite les groupes restants. Plusieurs candidats pour le même groupe → « à arbitrer ».
 * Les fiches encore en brouillon (y compris les imports Excel non validés) ne sont pas utilisées.
 */
function proposals(c) {
  const rows = repartition(c);
  const active = new Set(c.config.semesters.map((s) => s.key));
  const drafts = db.prepare("SELECT COUNT(*) AS n FROM responses WHERE campaign_id = ? AND state = 'draft'").get(c.id).n;
  const items = [];
  for (const course of rows) {
    if (!active.has(course.semester)) continue;
    const received = course.wishes.filter((w) => w.state === 'submitted');
    if (!received.length) continue;
    const taken = new Set(course.assignments.map((a) => `${a.type}|${a.groupName}`));
    for (const type of ['CM', 'TD', 'TP']) {
      const wishes = received.filter((w) => w.type === type);
      if (!wishes.length) continue;
      const slots = type === 'CM' ? [''] : type === 'TD' ? course.groupsTD : course.groupsTP;
      const pn = type === 'CM' ? course.pnCm : type === 'TD' ? course.pnTd : course.pnTp;
      const free = slots.filter((g) => !taken.has(`${type}|${g}`));
      const plan = new Map(free.map((g) => [g, []]));
      // 1. groupes demandés nommément (le CM compte comme « demandé »)
      for (const w of wishes) {
        const named = type === 'CM' ? [''] : w.groups;
        for (const g of named) if (plan.has(g)) plan.get(g).push({ w, how: 'demandé' });
      }
      // 2. « indifférent n » : complète les groupes encore vides, n par enseignant
      for (const w of wishes.filter((x) => type !== 'CM' && !x.groups.length && x.anyGroups)) {
        let left = w.anyGroups;
        for (const g of free) {
          if (!left) break;
          if (plan.get(g).length) continue;
          plan.get(g).push({ w, how: 'indifférent' });
          left -= 1;
        }
      }
      for (const [g, cands] of plan) {
        if (!cands.length) continue;
        const uniq = [...new Map(cands.map((x) => [x.w.teacherId, x])).values()];
        const best = uniq[0];
        items.push({
          courseId: course.id, code: course.code, title: course.title, semester: course.semester, type, group: g,
          teacherId: best.w.teacherId, teacher: best.w.teacher, how: best.how,
          hours: best.w.hoursPerGroup || pn || 0, pn,
          alternatives: uniq.map((x) => ({ teacherId: x.w.teacherId, teacher: x.w.teacher, hours: x.w.hoursPerGroup || pn || 0 })),
          conflict: uniq.length > 1,
        });
      }
    }
  }
  return { items, drafts };
}

router.get('/repartition/proposals', (_req, res) => res.json(proposals(campaignOf())));

/** Valide les propositions cochées. Une affectation déjà saisie n'est jamais remplacée. */
router.post('/repartition/apply', (req, res) => {
  const c = campaignOf();
  const items = z.array(z.object({
    courseId: z.number().int().positive(), type: z.enum(['CM', 'TD', 'TP']), group: str(40),
    teacherId: z.number().int().positive(), hours: z.number().min(0).max(1000),
  })).max(2000).safeParse(req.body?.items);
  if (!items.success) return res.status(422).json({ error: 'invalid', message: 'Propositions invalides.' });
  let created = 0;
  let skipped = 0;
  db.transaction(() => {
    for (const it of items.data) {
      const groupName = it.type === 'CM' ? '' : it.group;
      if (!db.prepare('SELECT 1 FROM courses WHERE id = ? AND campaign_id = ?').get(it.courseId, c.id)) { skipped += 1; continue; }
      if (!db.prepare('SELECT 1 FROM teachers WHERE id = ?').get(it.teacherId)) { skipped += 1; continue; }
      const r = db.prepare(
        `INSERT INTO assignments (campaign_id, course_id, type, group_name, teacher_id, hours, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (course_id, type, group_name) DO NOTHING`
      ).run(c.id, it.courseId, it.type, groupName, it.teacherId, it.hours, nowIso());
      if (r.changes) created += 1;
      else skipped += 1;
    }
  })();
  res.json({ created, skipped, courses: repartition(c), ...proposals(c) });
});

/* ---------- groupes ---------- */

const groupSchema = z.object({
  semester: str(10).min(1),
  name: str(40).min(1, 'Nom obligatoire'),
  type: z.enum(['TD', 'TP']),
  parcours: str(20).nullable().optional(),
  parentId: z.number().int().positive().nullable().optional(),
  size: z.number().int().min(0).max(1000).nullable().optional(),
  sort: z.number().int().min(0).max(10000).optional(),
});

router.get('/groups', (_req, res) => {
  const c = campaignOf();
  res.json({ groups: R.getGroups(c.id), semesters: c.config.allSemesters, parcours: c.config.parcours });
});

router.post('/groups', (req, res) => {
  const c = campaignOf();
  const g = parse(groupSchema, req.body, res);
  if (!g) return;
  const sort = g.sort ?? (db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM groups WHERE campaign_id = ?').get(c.id).n);
  try {
    db.prepare('INSERT INTO groups (campaign_id, semester, name, type, parcours, parent_id, size, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      c.id, g.semester, g.name, g.type, g.parcours || null, g.type === 'TP' ? g.parentId ?? null : null, g.size ?? null, sort
    );
  } catch (e) {
    if (isUnique(e)) return conflict(res, `Le groupe ${g.name} existe déjà en ${g.semester}.`);
    throw e;
  }
  res.json({ groups: R.getGroups(c.id) });
});

router.put('/groups/:id', (req, res) => {
  const c = campaignOf();
  const g = parse(groupSchema, req.body, res);
  if (!g) return;
  const old = db.prepare('SELECT * FROM groups WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  if (!old) return res.status(404).json({ error: 'not_found' });
  try {
    db.transaction(() => {
      db.prepare('UPDATE groups SET semester = ?, name = ?, type = ?, parcours = ?, parent_id = ?, size = ?, sort = ? WHERE id = ?').run(
        g.semester, g.name, g.type, g.parcours || null, g.type === 'TP' ? g.parentId ?? null : null, g.size ?? null, g.sort ?? old.sort, old.id
      );
      // Un renommage suit dans les affectations et les fiches, uniquement pour les ressources du même semestre.
      if (old.name !== g.name) renameGroupEverywhere(c.id, old.semester, old.name, g.name);
      // Le parcours d'un TD s'applique à ses TP.
      if (g.type === 'TD' && (old.parcours || null) !== (g.parcours || null)) {
        db.prepare('UPDATE groups SET parcours = ? WHERE parent_id = ?').run(g.parcours || null, old.id);
      }
    })();
  } catch (e) {
    if (isUnique(e)) return conflict(res, `Le groupe ${g.name} existe déjà en ${g.semester}.`);
    throw e;
  }
  res.json({ groups: R.getGroups(c.id) });
});

router.delete('/groups/:id', (req, res) => {
  const c = campaignOf();
  const g = db.prepare('SELECT * FROM groups WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  if (!g) return res.status(404).json({ error: 'not_found' });
  let removed = 0;
  db.transaction(() => {
    removed = db.prepare(
      `DELETE FROM assignments WHERE campaign_id = ? AND group_name = ?
         AND course_id IN (SELECT id FROM courses WHERE campaign_id = ? AND semester = ?)`
    ).run(c.id, g.name, c.id, g.semester).changes;
    db.prepare('DELETE FROM groups WHERE id = ?').run(g.id);
  })();
  res.json({ groups: R.getGroups(c.id), removedAssignments: removed });
});

/** Groupes (et TP) touchés par la suppression d'un groupe : pour la confirmation. */
router.get('/groups/:id/impact', (req, res) => {
  const c = campaignOf();
  const g = db.prepare('SELECT * FROM groups WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  if (!g) return res.status(404).json({ error: 'not_found' });
  const assignments = db.prepare(
    `SELECT COUNT(*) n FROM assignments WHERE campaign_id = ? AND group_name = ?
       AND course_id IN (SELECT id FROM courses WHERE campaign_id = ? AND semester = ?)`
  ).get(c.id, g.name, c.id, g.semester).n;
  const tps = db.prepare('SELECT COUNT(*) n FROM groups WHERE parent_id = ?').get(g.id).n;
  res.json({ assignments, tps });
});

/** Création d'une série de TD (et de leurs TP) en une seule opération ; les noms existants sont ignorés. */
router.post('/groups/generate', (req, res) => {
  const c = campaignOf();
  const p = parse(z.object({
    semester: str(10).min(1), prefix: str(20).min(1), count: z.number().int().min(1).max(30),
    tpPerTd: z.number().int().min(0).max(5), size: z.number().int().min(0).max(1000).nullable().optional(), parcours: str(20).nullable().optional(),
  }), req.body, res);
  if (!p) return;
  const created = [];
  const skipped = [];
  const exists = (name) => db.prepare('SELECT id FROM groups WHERE campaign_id = ? AND semester = ? AND name = ?').get(c.id, p.semester, name);
  let sort = db.prepare('SELECT COALESCE(MAX(sort), 0) AS n FROM groups WHERE campaign_id = ?').get(c.id).n;
  const ins = db.prepare('INSERT INTO groups (campaign_id, semester, name, type, parcours, parent_id, size, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  db.transaction(() => {
    for (let i = 1; i <= p.count; i += 1) {
      const name = `${p.prefix}${i}`;
      let td = exists(name);
      if (td) skipped.push(name);
      else {
        td = { id: ins.run(c.id, p.semester, name, 'TD', p.parcours || null, null, p.size || null, (sort += 1)).lastInsertRowid };
        created.push(name);
      }
      for (let k = 0; k < p.tpPerTd; k += 1) {
        const base = p.prefix.replace(/^TD/i, 'TP');
        const tpName = base === p.prefix ? `${name}-${'ABCDE'[k]}` : `${base}${i}${'ABCDE'[k]}`;
        if (exists(tpName)) skipped.push(tpName);
        else {
          ins.run(c.id, p.semester, tpName, 'TP', p.parcours || null, td.id, p.size ? Math.ceil(p.size / p.tpPerTd) : null, (sort += 1));
          created.push(tpName);
        }
      }
    }
  })();
  res.json({ created, skipped, groups: R.getGroups(c.id) });
});

function renameGroupEverywhere(campaignId, semester, oldName, newName) {
  db.prepare(
    `UPDATE assignments SET group_name = ? WHERE campaign_id = ? AND group_name = ?
       AND course_id IN (SELECT id FROM courses WHERE campaign_id = ? AND semester = ?)`
  ).run(newName, campaignId, oldName, campaignId, semester);
  const courseIds = new Set(db.prepare('SELECT id FROM courses WHERE campaign_id = ? AND semester = ?').all(campaignId, semester).map((x) => x.id));
  for (const r of db.prepare('SELECT id, data FROM responses WHERE campaign_id = ?').all(campaignId)) {
    const d = JSON.parse(r.data || '{}');
    let changed = false;
    for (const w of d.wishes || []) {
      if (!courseIds.has(w.courseId)) continue;
      for (const iv of w.interventions || []) {
        if (iv.groups?.includes(oldName)) {
          iv.groups = iv.groups.map((x) => (x === oldName ? newName : x));
          changed = true;
        }
      }
    }
    if (changed) db.prepare('UPDATE responses SET data = ? WHERE id = ?').run(JSON.stringify(d), r.id);
    // la vue « à plat » suit
    if (changed) {
      for (const w of db.prepare('SELECT id, groups FROM wishes WHERE response_id = ? AND course_id IN (' + [...courseIds].join(',') + ')').all(r.id)) {
        const gs = JSON.parse(w.groups).map((x) => (x === oldName ? newName : x));
        db.prepare('UPDATE wishes SET groups = ? WHERE id = ?').run(JSON.stringify(gs), w.id);
      }
    }
  }
}

/* ---------- salles ---------- */

const ROOM_FEATURES = ['projector', 'computer', 'hybrid'];
const roomSchema = z.object({
  name: str(60).min(1, 'Nom obligatoire'),
  kind: z.enum(['amphi', 'td', 'info', 'hybride', 'autre']),
  capacity: z.number().int().min(0).max(2000).nullable().optional(),
  features: z.array(z.enum(ROOM_FEATURES)).max(3).default([]),
  busy: z.record(z.string().max(40), z.boolean()).default({}),
  note: str(300).nullable().optional(),
});

router.get('/rooms', (_req, res) => {
  const c = campaignOf();
  res.json({ rooms: R.getRooms(c.id), features: Object.fromEntries(ROOM_FEATURES.map((f) => [f, ROOM_NEEDS[f]])) });
});

const roomArgs = (r) => [r.name, r.kind, r.capacity ?? null, JSON.stringify(r.features), JSON.stringify(Object.fromEntries(Object.entries(r.busy).filter(([, v]) => v))), r.note || null];

router.post('/rooms', (req, res) => {
  const c = campaignOf();
  const r = parse(roomSchema, req.body, res);
  if (!r) return;
  try {
    db.prepare('INSERT INTO rooms (name, kind, capacity, features, busy, note, campaign_id) VALUES (?, ?, ?, ?, ?, ?, ?)').run(...roomArgs(r), c.id);
  } catch (e) {
    if (isUnique(e)) return conflict(res, `La salle ${r.name} existe déjà.`);
    throw e;
  }
  res.json({ rooms: R.getRooms(c.id) });
});

router.put('/rooms/:id', (req, res) => {
  const c = campaignOf();
  const r = parse(roomSchema, req.body, res);
  if (!r) return;
  const old = db.prepare('SELECT name FROM rooms WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  try {
    db.transaction(() => {
      db.prepare('UPDATE rooms SET name = ?, kind = ?, capacity = ?, features = ?, busy = ?, note = ? WHERE id = ? AND campaign_id = ?').run(
        ...roomArgs(r), Number(req.params.id), c.id
      );
      // Les séances déjà placées suivent le nouveau nom de la salle.
      if (old && old.name !== r.name) db.prepare('UPDATE placements SET room = ? WHERE campaign_id = ? AND room = ?').run(r.name, c.id, old.name);
    })();
  } catch (e) {
    if (isUnique(e)) return conflict(res, `La salle ${r.name} existe déjà.`);
    throw e;
  }
  res.json({ rooms: R.getRooms(c.id) });
});

router.delete('/rooms/:id', (req, res) => {
  const c = campaignOf();
  const old = db.prepare('SELECT name FROM rooms WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  db.transaction(() => {
    db.prepare('DELETE FROM rooms WHERE id = ? AND campaign_id = ?').run(Number(req.params.id), c.id);
    if (old) db.prepare('UPDATE placements SET room = NULL WHERE campaign_id = ? AND room = ?').run(c.id, old.name);
  })();
  res.json({ rooms: R.getRooms(c.id) });
});

/* ---------- export ---------- */

/** Cellule CSV : neutralise les formules (= + - @ en tête, injection dans Excel) puis échappe. */
const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Nombre au format français (virgule décimale) pour Excel. */
const frNum = (n) => (n === null || n === undefined || n === '' ? '' : String(Math.round(Number(n) * 100) / 100).replace('.', ','));
const sendCsv = (res, filename, lines) => {
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send('\uFEFF' + lines.map((l) => l.map(csvCell).join(';')).join('\r\n'));
};

/**
 * Export du tableau de répartition (préparation Hyperplanning et des services) :
 * une ligne par CM / groupe de TD / groupe de TP de chaque ressource, avec l'enseignant affecté
 * (ou « À affecter »), les heures affectées et le volume du programme.
 */
router.get('/export-repartition.csv', (_req, res) => {
  const c = campaignOf();
  const lines = [['Semestre', 'Parcours', 'Code', 'Code Apogée', 'Intitulé', 'Type', 'Groupe', 'Effectif', 'Enseignant', 'E-mail', 'Heures affectées', 'Volume programme / groupe', 'État']];
  const teachers = new Map(db.prepare('SELECT id, last_name, first_name, COALESCE(contact_email, email) AS email FROM teachers').all().map((t) => [t.id, t]));
  const sizes = new Map(R.getGroups(c.id).map((g) => [`${g.semester}/${g.name}`, g.size]));
  for (const course of repartition(c)) {
    const slots = [
      ...(course.pnCm != null || course.assignments.some((a) => a.type === 'CM') ? [['CM', '']] : []),
      ...(course.pnTd != null || course.assignments.some((a) => a.type === 'TD') ? course.groupsTD.map((g) => ['TD', g]) : []),
      ...(course.pnTp != null || course.assignments.some((a) => a.type === 'TP') ? course.groupsTP.map((g) => ['TP', g]) : []),
      ...course.orphanAssignments.map((a) => [a.type, a.groupName]),
    ];
    for (const [type, group] of slots) {
      const a = course.assignments.find((x) => x.type === type && x.groupName === group);
      const t = a ? teachers.get(a.teacherId) : null;
      const pn = { CM: course.pnCm, TD: course.pnTd, TP: course.pnTp }[type];
      lines.push([
        course.semester, course.parcours || 'Tronc commun', course.code, course.apogee, course.title, type, group || 'Promotion',
        group ? sizes.get(`${course.semester}/${group}`) ?? '' : '', t ? `${t.last_name} ${t.first_name}` : 'À affecter', t?.email || '',
        a ? frNum(a.hours) : '', frNum(pn), !a ? 'non affecté' : course.orphanAssignments.includes(a) ? 'groupe supprimé' : 'affecté',
      ]);
    }
  }
  sendCsv(res, 'repartition.csv', lines);
});

router.get('/export.csv', (_req, res) => {
  const c = campaignOf();
  const courses = new Map(R.getCourses(c.id).map((x) => [x.id, x]));
  const header = ['Nom', 'Prénom', 'E-mail', 'Téléphone', 'État fiche', 'Code', 'Code Apogée', 'Intitulé', 'Semestre', 'Parcours', 'Type',
    'Groupes souhaités', 'Heures / groupe', 'Durée séance (h)', 'Séances / groupe', 'Semaines', 'Salles souhaitées', 'Affecté (groupe)', 'Heures affectées'];
  const lines = [header];
  const rows = db
    .prepare(
      `SELECT t.id AS tid, t.last_name, t.first_name, COALESCE(t.contact_email, t.email) AS email, t.phone, r.state, r.data
         FROM responses r JOIN teachers t ON t.id = r.teacher_id WHERE r.campaign_id = ? ORDER BY t.last_name`
    )
    .all(c.id);
  const assignments = db.prepare('SELECT * FROM assignments WHERE campaign_id = ?').all(c.id);
  for (const r of rows) {
    const d = JSON.parse(r.data);
    for (const w of d.wishes || []) {
      const course = courses.get(w.courseId);
      if (!course) continue;
      for (const iv of w.interventions) {
        const mine = assignments.filter((a) => a.teacher_id === r.tid && a.course_id === w.courseId && a.type === iv.type);
        lines.push([
          r.last_name, r.first_name, r.email, r.phone, r.state === 'submitted' ? 'envoyée' : 'brouillon',
          course.code, course.apogee, course.title, course.semester, course.parcours || 'Tronc commun', iv.type,
          iv.type === 'CM' ? 'promotion' : iv.groups.length ? iv.groups.join(' ') : `${iv.anyGroups} au choix`,
          frNum(iv.hoursPerGroup), frNum(iv.sessionLength), Math.ceil(iv.hoursPerGroup / iv.sessionLength - 1e-9),
          iv.anyWeeks ? 'indifférent' : formatWeeks(iv.weeks, c.config), (w.preferredRooms || []).join(' '),
          mine.map((a) => a.group_name || 'promotion').join(' '), frNum(mine.reduce((s, a) => s + a.hours, 0) || ''),
        ]);
      }
    }
  }
  sendCsv(res, 'voeux-export.csv', lines);
});

router.get('/export.json', (_req, res) => {
  const c = campaignOf();
  const responses = db
    .prepare(
      `SELECT t.last_name AS lastName, t.first_name AS firstName, t.email, t.contact_email AS contactEmail, t.phone,
              r.state, r.submitted_at AS submittedAt, r.data
         FROM responses r JOIN teachers t ON t.id = r.teacher_id WHERE r.campaign_id = ?`
    )
    .all(c.id)
    .map(({ data, ...r }) => ({ ...r, fiche: JSON.parse(data) }));
  res.set('Content-Disposition', 'attachment; filename="voeux-export.json"');
  res.json({
    campaign: { label: c.label, opensAt: c.opensAt, closesAt: c.closesAt, config: c.config },
    courses: repartition(c).map(({ wishes, ...x }) => x),
    groups: R.getGroups(c.id),
    rooms: R.getRooms(c.id),
    responses,
  });
});

/* ---------- réglages ---------- */

const version = () => (isCloud ? process.env.APP_VERSION || '' : JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')).version);
const port = () => Number(process.env.PORT || (isDesktop() ? 4310 : 3001));

function settingsView() {
  return {
    version: version(),
    desktop: isDesktop(),
    cloud: isCloud,
    accounts: passwordSource() === 'accounts',
    appUrl: appUrl(),
    appUrlSaved: getSetting('appUrl') || '',
    lanUrls: lanAddresses().map((ip) => `http://${ip}:${port()}`),
    smtpHost: getSetting('smtpHost') || '',
    smtpPort: getSetting('smtpPort') || '587',
    smtpUser: getSetting('smtpUser') || '',
    hasSmtpPass: Boolean(getSetting('smtpPass')),
    mailFrom: getSetting('mailFrom') || '',
    mailConfigured: mailConfigured(),
    demo: demoMode(),
    passwordSource: passwordSource(),
    outboxCount: db.prepare('SELECT COUNT(*) n FROM dev_outbox').get().n,
    tokenTtlDays: tokenTtlDays(),
    backupDir: B.backupDir(),
    backupLast: B.lastBackup(),
    backups: isDesktop() ? B.listBackups().slice(0, 10) : [],
  };
}

router.get('/settings', (_req, res) => res.json(settingsView()));

const settingsSchema = z.object({
  appUrl: z.string().trim().max(200).refine((v) => !v || /^https?:\/\/[^\s/]+(:\d+)?\/?$/.test(v), 'Adresse attendue : http://192.168.1.20:4310').optional(),
  smtpHost: str(200).optional(),
  smtpPort: z.string().trim().regex(/^\d{0,5}$/, 'Port invalide').optional(),
  smtpUser: str(200).optional(),
  smtpPass: z.string().max(200).optional(), // absent = inchangé, '' = effacé
  mailFrom: str(200).optional(),
  tokenTtlDays: z.string().regex(/^\d{1,3}$/, 'Nombre de jours invalide').refine((v) => Number(v) >= 1 && Number(v) <= 365, 'Entre 1 et 365 jours').optional(),
});

router.put('/settings', (req, res) => {
  const d = parse(settingsSchema, req.body, res);
  if (!d) return;
  if (d.smtpHost && passwordSource() === 'demo') {
    // Sinon le mode démo s'arrête et le mot de passe « demo » cesse de fonctionner : plus personne ne pourrait se connecter.
    return conflict(res, 'Choisissez d\u2019abord un vrai mot de passe (section « Mot de passe » ci-dessous), puis configurez l\u2019e-mail.');
  }
  for (const [k, v] of Object.entries(d)) if (v !== undefined) setSetting(k, k === 'appUrl' ? v.replace(/\/$/, '') : v);
  res.json(settingsView());
});

/* ---------- transfert complet des données (logiciel installé ↔ espace en ligne) ---------- */

// Ni les sessions, ni les comptes, ni les réglages propres à un poste ne sont transférés.
const NOT_TRANSFERRED = new Set(['sessions', 'user_sessions', 'users', 'rate_limits']);
const LOCAL_SETTINGS = new Set(['passwordHash', 'onlineUrl', 'onlineSyncKey', 'onlineLast', 'backupDir', 'backupLast', 'appUrl', 'smtpPass', 'smtpUser', 'smtpHost', 'smtpPort']);
const transferTables = () =>
  db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY rowid").all()
    .map((t) => t.name)
    .filter((n) => !NOT_TRANSFERRED.has(n) && !n.startsWith('_'));

router.get('/transfer/export.json', (_req, res) => {
  const tables = {};
  for (const t of transferTables()) {
    let rows = db.prepare(`SELECT * FROM "${t}"`).all().map((r) => ({ ...r }));
    if (t === 'settings') rows = rows.filter((r) => !LOCAL_SETTINGS.has(r.key));
    tables[t] = rows;
  }
  res.set('Content-Disposition', `attachment; filename="voeux-donnees-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json({ format: 'voeux-enseignants', version: 1, exportedAt: nowIso(), tables });
});

/** Remplace toutes les données (sauf comptes et réglages du poste) par celles d'un export. */
router.post('/transfer/import', (req, res) => {
  const dump = req.body;
  if (dump?.format !== 'voeux-enseignants' || typeof dump.tables !== 'object') return res.status(422).json({ error: 'invalid', message: 'Ce fichier n’est pas un export du logiciel.' });
  const known = transferTables();
  const counts = {};
  try {
    db.transaction(() => {
      for (const t of [...known].reverse()) {
        if (t === 'settings') db.prepare(`DELETE FROM settings WHERE key NOT IN (${[...LOCAL_SETTINGS].map(() => '?').join(',')})`).run(...LOCAL_SETTINGS);
        else db.prepare(`DELETE FROM "${t}"`).run();
      }
      for (const t of known) {
        const rows = Array.isArray(dump.tables[t]) ? dump.tables[t] : [];
        counts[t] = 0;
        for (const r of rows) {
          if (t === 'settings' && LOCAL_SETTINGS.has(r.key)) continue;
          const cols = Object.keys(r).filter((k) => /^[a-z_][a-z0-9_]*$/i.test(k));
          if (!cols.length) continue;
          db.prepare(`INSERT INTO "${t}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => r[c]));
          counts[t] += 1;
        }
      }
    })();
  } catch (e) {
    return res.status(422).json({ error: 'invalid', message: `Import impossible : ${e.message}` });
  }
  res.json({ ok: true, counts });
});

/* ---------- retour en arrière (espace en ligne : historique Cloudflare de 30 jours) ---------- */

router.post('/restore-point', async (req, res) => {
  if (!isCloud || !globalThis.__voeuxCloud?.restoreTo) return res.status(404).json({ error: 'not_found', message: 'Disponible dans l’espace en ligne.' });
  const at = new Date(String(req.body?.at || ''));
  const now = Date.now();
  if (Number.isNaN(at.getTime()) || at.getTime() > now - 60_000 || at.getTime() < now - 30 * 86_400_000) {
    return res.status(422).json({ error: 'invalid', message: 'Choisissez une date et une heure dans les 30 derniers jours.' });
  }
  try {
    await globalThis.__voeuxCloud.restoreTo(at);
  } catch (e) {
    return res.status(500).json({ error: 'restore', message: `Retour en arrière impossible : ${e.message}` });
  }
  res.json({ ok: true });
  globalThis.__voeuxCloud.restart();
});

/* ---------- comptes de l'équipe ---------- */

router.get('/users', (req, res) => res.json({ users: U.listUsers(), me: U.userOfSession(req.cookies?.sid) }));

/** Invite un collègue (ou crée le premier compte, en version installée, à partir de la session actuelle). */
router.post('/users', (req, res) => {
  try {
    if (!U.hasAccounts()) {
      // Premier compte : l'auteur de la demande choisit son mot de passe tout de suite.
      const user = U.createAccount(req.body || {});
      U.linkSession(req.cookies?.sid, user.id);
      return res.json({ users: U.listUsers(), me: user, created: true });
    }
    const { token, expires } = U.invite(req.body || {});
    res.json({ users: U.listUsers(), link: `${appUrl()}/admin/invitation/${token}`, expires });
  } catch (e) {
    res.status(422).json({ error: 'validation', message: e.message });
  }
});
router.delete('/users/:id', (req, res) => {
  const me = U.userOfSession(req.cookies?.sid);
  const id = Number(req.params.id);
  if (me?.id === id) return res.status(422).json({ error: 'validation', message: 'Vous ne pouvez pas supprimer votre propre compte.' });
  if (U.listUsers().filter((u) => u.active && u.id !== id).length === 0) return res.status(422).json({ error: 'validation', message: 'Il doit rester au moins un compte actif.' });
  U.removeUser(id);
  res.json({ users: U.listUsers() });
});
router.put('/users/me/password', (req, res) => {
  const me = U.userOfSession(req.cookies?.sid);
  if (!me) return res.status(409).json({ error: 'validation', message: 'Session sans compte : reconnectez-vous avec votre adresse e-mail.' });
  try {
    U.changePassword(me.id, req.body?.current, req.body?.next);
    // la session actuelle a été fermée avec les autres : on la rouvre
    res.json({ ok: true, relogin: true });
  } catch (e) {
    res.status(422).json({ error: 'validation', message: e.message });
  }
});

/* ---------- travail à plusieurs ---------- */

router.get('/changes', (_req, res) => res.json({ version: dataVersion() }));

/* ---------- sauvegarde (logiciel de bureau seulement : on écrit sur le disque de ce poste) ---------- */

router.put('/settings/backup', (req, res) => {
  if (!isDesktop()) return res.status(403).json({ error: 'forbidden', message: 'Disponible dans le logiciel de bureau.' });
  const dir = String(req.body?.dir || '').trim();
  if (dir) {
    const bad = B.checkDir(dir);
    if (bad) return res.status(422).json({ error: 'invalid', message: bad });
  }
  setSetting('backupDir', dir);
  const r = dir ? B.backupNow('premier enregistrement') : { ok: true };
  if (!r.ok) return res.status(422).json({ error: 'invalid', message: r.error });
  res.json(settingsView());
});
router.post('/settings/backup/now', (_req, res) => {
  if (!isDesktop()) return res.status(403).json({ error: 'forbidden', message: 'Disponible dans le logiciel de bureau.' });
  const r = B.backupNow('manuelle');
  if (!r.ok) return res.status(422).json({ error: 'invalid', message: r.error });
  res.json(settingsView());
});
/** Restauration : programmée pour le prochain démarrage (le logiciel redémarre aussitôt). */
router.post('/settings/backup/restore', (req, res) => {
  if (!isDesktop()) return res.status(403).json({ error: 'forbidden', message: 'Disponible dans le logiciel de bureau.' });
  const name = String(req.body?.name || '');
  if (!B.listBackups().some((b) => b.name === name)) return res.status(404).json({ error: 'not_found', message: 'Sauvegarde introuvable.' });
  fs.writeFileSync(`${dbPath}.restaurer`, path.join(B.backupDir(), name));
  res.json({ ok: true });
});

router.post('/settings/test-email', async (req, res) => {
  const to = String(req.body?.to || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return res.status(422).json({ error: 'validation', message: 'Adresse e-mail invalide.' });
  try {
    await sendTestEmail(to);
    res.json({ ok: true });
  } catch (e) {
    res.status(502).json({ error: 'smtp', message: `Échec de l'envoi : ${e.message}` });
  }
});

router.put('/password', (req, res) => {
  const next = String(req.body?.next || '');
  if (passwordSource() && !checkPassword(req.body?.current)) return res.status(401).json({ error: 'bad_password', message: 'Mot de passe actuel incorrect.' });
  if (next.length < 8) return res.status(422).json({ error: 'validation', message: 'Le nouveau mot de passe doit contenir au moins 8 caractères.' });
  setSetting('passwordHash', hashPassword(next));
  const mine = req.cookies?.sid ? crypto.createHash('sha256').update(String(req.cookies.sid)).digest('hex') : '';
  db.prepare("DELETE FROM sessions WHERE role = 'admin' AND id_hash <> ?").run(mine);
  res.json(settingsView());
});

router.get('/outbox', (_req, res) => {
  res.json({
    emails: db.prepare('SELECT id, kind, recipient, subject, body_text AS text, created_at AS createdAt FROM dev_outbox ORDER BY id DESC LIMIT 300').all(),
  });
});

export default router;
