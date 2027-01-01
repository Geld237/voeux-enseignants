/** Emploi du temps : proposition par niveau, séances, export Hyperplanning. */
import { safeJson } from '../../lib/safe.js';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/connection.js';
import { summaryData, summaryHtml, summaryXlsx } from '../../lib/teacherSummary.js';
import * as P from '../../lib/planner.js';
import { getSetting, setSetting } from '../../lib/settings.js';
import { campaignOf, parse } from './common.js';
import { slotKey, timetableRules } from '../../../shared/schemas.js';
import { timetableData, timetableHtml, timetableXlsx } from '../../lib/timetable.js';
import { hpMapView, saveHpMap } from '../../lib/hpMap.js';

const router = Router();

/* ---------- emploi du temps (proposition par niveau) ---------- */

router.get('/planning', (req, res) => {
  const c = campaignOf();
  const ctx = P.loadContext(c.id);
  const level = ctx.levels.find((l) => l.level === req.query.level) || ctx.levels[0];
  // Vue « salle » : toutes les séances d'une salle, tous niveaux confondus, + son planning d'occupation.
  const roomName = typeof req.query.room === 'string' && req.query.room ? req.query.room : null;
  const room = roomName ? ctx.rooms.find((r) => r.name === roomName) : null;
  if (roomName && !room) return res.status(404).json({ error: 'not_found', message: `Salle « ${roomName} » introuvable.` });
  const weeks = room ? ctx.cfg.weeks.filter((w) => w.kind === 'teaching' || w.kind === 'exam') : P.levelViewWeeks(ctx.cfg, level);
  const levelIds = new Set(ctx.assignments.filter((a) => ctx.courses.get(a.courseId)?.semester === level.key).map((a) => a.id));
  const byId = new Map(ctx.assignments.map((a) => [a.id, a]));
  const all = db.prepare('SELECT * FROM placements WHERE campaign_id = ? ORDER BY week, day, slot').all(c.id)
    .filter((p) => (room ? p.room === room.name && byId.has(p.assignment_id) : levelIds.has(p.assignment_id)));
  const perWeek = Object.fromEntries(weeks.map((w) => [w.week, 0]));
  for (const p of all) perWeek[p.week] = (perWeek[p.week] || 0) + 1;
  const week = Number(req.query.week) || weeks.find((w) => perWeek[w.week])?.week || weeks[0]?.week || null;
  const ofWeek = all.filter((p) => p.week === week);
  const raw = P.conflictsMany(ctx, ofWeek);
  // séance validée (accord de l'enseignant) : ce qui ne concerne que lui ne compte plus comme conflit
  const conflicts = new Map(ofWeek.map((p) => [p.id, P.afterValidation(raw.get(p.id), p.validated)]));
  const sessions = ofWeek.map((p) => ({
    id: p.id, week: p.week, day: p.day, slot: p.slot, room: p.room, locked: Boolean(p.locked), kind: p.kind || null, sync: byId.get(p.assignment_id)?.syncGroup || null, ...P.describeSession(ctx, byId.get(p.assignment_id), p),
    // conflits (rouge) et règles à revoir (orange, ex. pause déjeuner, horaires ou jours de la fiche)
    conflicts: (conflicts.get(p.id) || []).filter((m) => !(conflicts.get(p.id).soft || []).includes(m)),
    rules: conflicts.get(p.id)?.soft || [],
    validated: Boolean(p.validated), accepted: conflicts.get(p.id)?.accepted || [],
    // ce que l'accord de l'enseignant peut lever (bouton « Valider »)
    teacherSide: raw.get(p.id)?.teacher || [],
    online: byId.get(p.assignment_id) ? P.isOnline(ctx, byId.get(p.assignment_id)) : false,
  }));
  // Séances rangées sur une semaine qui n'est plus une semaine de cours du niveau (calendrier modifié)
  const weekSet = new Set(weeks.map((w) => w.week));
  const outside = all.filter((p) => !weekSet.has(p.week)).length;
  const courseHours = (list) => Math.round(list.filter((p) => p.kind !== 'eval').reduce((h, p) => h + P.slotHours(p.slot), 0) * 100) / 100;
  const roomView = room && {
    name: room.name, capacity: room.capacity || null,
    // créneaux réservés à l'année dans le planning des salles (récurrents chaque semaine)
    busy: ctx.cfg.days.flatMap((d) => ctx.cfg.slots.filter((s) => room.busy?.[slotKey(d.key, s)]).map((s) => ({ day: d.key, slot: s }))),
    hoursWeek: Math.round(ofWeek.reduce((h, p) => h + P.slotHours(p.slot), 0) * 100) / 100,
    openHours: (ctx.cfg.days.length * (P.dayWindow(ctx.cfg).last - P.dayWindow(ctx.cfg).first)) / 60,
  };
  res.json({
    levels: ctx.levels, level: level.level, semester: level.key, start: level.start, room: roomView || null,
    weeks: weeks.map((w) => ({ week: w.week, monday: w.monday, count: perWeek[w.week] || 0, exam: w.kind === 'exam' })),
    week, days: ctx.cfg.days, slots: ctx.cfg.slots, rooms: ctx.rooms.map((r) => r.name),
    grid: { ...P.dayWindow(ctx.cfg), step: P.STEP },
    tally: P.tally(ctx, level.level),
    sessions, total: all.length, hoursPlaced: courseHours(all), outside, missing: P.coverage(ctx, level.level),
    evals: all.filter((p) => p.kind === 'eval').length,
    assignments: ctx.assignments.filter((a) => levelIds.has(a.id)).length,
    // créneaux bloqués actifs cette semaine (l'écran n'affiche que ceux de la vue : niveau, groupe, enseignant, salle)
    blocks: ctx.blocks.filter((b) => !b.weeks.length || b.weeks.includes(week))
      .map(({ atoms, ...b }) => {
        // bloqué ensemble : les autres cibles du lot (promotions, groupes, enseignants) pour l'affichage et « Modifier »
        const mates = b.batch ? ctx.blocks.filter((x) => x.batch === b.batch && x.id !== b.id) : [];
        const other = mates.filter((x) => (b.scope === 'teacher') !== (x.scope === 'teacher'));
        return { ...b, scopeLabel: P.blockScopeLabel(ctx, b),
          batchIds: mates.map((x) => x.id), batchTargets: [b, ...mates].map((x) => ({ id: x.id, scope: x.scope, ref: x.ref })),
          with: other.map((x) => (x.scope === 'level' ? ctx.levels.find((l) => l.key === x.ref)?.level || x.ref : x.scope === 'group' ? x.ref.split('|')[1] : P.blockScopeLabel(ctx, x))).join(', ') };
      }),
    groups: ctx.groups.filter((g) => g.semester === level.key).map((g) => ({ name: g.name, type: g.type, kind: g.kind, parent: g.parentName || null, parcours: g.parcours || null, ...(g.kind === 'lang' ? { members: g.members || [] } : {}) })),
    // Vue filtrée sur un groupe : les mêmes étudiants suivent aussi les CM et le TD parent (et les TP d'un TD).
    // Pour chaque séance, les groupes du filtre dont elle concerne des étudiants.
    ...(() => { const au = audienceOf(ctx, level, sessions); return { audience: au.bySession, assignmentGroups: au.byAssignment }; })(),
    // jours sans cours de la semaine (fériés, périodes sans cours) : hachurés en rouge sur la grille
    offDays: P.offDays(ctx, level, week),
    // « Modifier » une séance : tous les enseignants (pour la confier à un collègue, même hors Répartition)
    allTeachers: [...ctx.teachers.values()].map((t) => ({ id: t.id, name: `${t.last_name} ${t.first_name}` })).sort((x, y) => x.name.localeCompare(y.name, 'fr')),
    rules: timetableRules(ctx.cfg),
    lockStats: lockStats(c.id, ctx.assignments.filter((a) => ctx.courses.get(a.courseId)?.semester === level.key).map((a) => a.id)),
  });
});

/**
 * Groupes du niveau (onglets TD → TP → sous-groupes, groupes de langue) qui partagent des étudiants avec chaque
 * affectation : un CM de promotion concerne tous les groupes, un TD ses TP, un TP son TD et ses sous-groupes, etc.
 * Renvoie { bySession: {sessionId: [noms]}, byAssignment: {assignmentId: [noms]} }.
 */
function audienceOf(ctx, level, sessions) {
  const sem = ctx.groups.filter((g) => g.semester === level.key);
  const fake = { semester: level.key };
  const groupAtoms = sem.map((g) => [g.name, new Set(P.audienceAtoms({ type: 'CM', groupName: g.name }, fake, ctx.groups))]);
  // libellés d'affectation (ex. « TD1, TD2 » pour un CM partiel) : aussi proposés au filtre
  const byAssignment = {};
  for (const a of ctx.assignments) {
    const course = ctx.courses.get(a.courseId);
    if (course?.semester !== level.key) continue;
    const mine = new Set(P.audienceAtoms(a, course, ctx.groups));
    byAssignment[a.id] = groupAtoms.filter(([, set]) => [...set].some((x) => mine.has(x))).map(([n]) => n);
  }
  const bySession = {};
  for (const s of sessions) {
    bySession[s.id] = byAssignment[s.assignmentId] || [];
    // groupes ajoutés à la séance : elle apparaît aussi dans leurs onglets
    if (s.extra?.length) {
      const a = ctx.assignments.find((x) => x.id === s.assignmentId);
      const mine = new Set(a ? P.extraAtoms(ctx, a, s.extra) : []);
      bySession[s.id] = [...new Set([...bySession[s.id], ...groupAtoms.filter(([, set]) => [...set].some((x) => mine.has(x))).map(([n]) => n)])];
    }
  }
  return { bySession, byAssignment };
}

/* Conflits (rouge) de toutes les semaines d'un niveau : liste cliquable, pour aller droit à la séance */
router.get('/planning/conflicts', (req, res) => {
  const c = campaignOf();
  const ctx = P.loadContext(c.id);
  const level = ctx.levels.find((l) => l.level === req.query.level) || ctx.levels[0];
  const byId = new Map(ctx.assignments.map((a) => [a.id, a]));
  const ps = db.prepare('SELECT * FROM placements WHERE campaign_id = ? ORDER BY week, day, slot').all(c.id)
    .filter((p) => ctx.courses.get(byId.get(p.assignment_id)?.courseId)?.semester === level.key);
  const all = P.conflictsMany(ctx, ps);
  const order = Object.fromEntries(ctx.cfg.days.map((d, i) => [d.key, i]));
  const list = [];
  for (const p of ps) {
    const msgs = P.afterValidation(all.get(p.id) || [], p.validated);
    const hard = msgs.filter((m) => !(msgs.soft || []).includes(m));
    if (!hard.length) continue;
    const d = P.describeSession(ctx, byId.get(p.assignment_id), p);
    list.push({ id: p.id, week: p.week, day: p.day, slot: p.slot, code: d.code, type: d.type, group: d.group, teacher: d.teacher, messages: hard });
  }
  list.sort((x, y) => x.week - y.week || order[x.day] - order[y.day] || x.slot.localeCompare(y.slot));
  res.json({ level: level.level, conflicts: list });
});

/* Moments où un enseignant ne peut pas avoir cours cette semaine (vue d'un enseignant : hachures rouges) */
router.get('/planning/teacher-off', (req, res) => {
  const c = campaignOf();
  const ctx = P.loadContext(c.id);
  const t = Number(req.query.teacher);
  const week = Number(req.query.week);
  if (!ctx.teachers.has(t)) return res.json({ spans: [] });
  res.json({ spans: P.teacherOff(ctx, t, week) });
});

/* ---------- créneaux bloqués ---------- */

const blockSchema = z.object({
  scope: z.enum(['level', 'group', 'teacher', 'room']),
  ref: z.string().trim().min(1).max(80),
  weeks: z.array(z.number().int().min(1).max(53)).max(60),
  day: z.string().max(4),
  slot: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/, 'Horaire invalide.'),
  label: z.string().trim().max(60).default(''),
});
function blockProblem(ctx, b) {
  if (!ctx.cfg.days.some((d) => d.key === b.day)) return 'Jour inconnu.';
  const s = P.toMinutes(b.slot.slice(0, 5));
  const e = P.toMinutes(b.slot.slice(6, 11));
  if (s % P.STEP || e % P.STEP || e <= s) return 'Le créneau doit commencer et finir au quart d’heure.';
  if (b.scope === 'level' && !ctx.levels.some((l) => l.key === b.ref)) return 'Niveau inconnu.';
  if (b.scope === 'group' && !/^S\d\|.+/.test(b.ref)) return 'Groupe inconnu.';
  if (b.scope === 'teacher' && !ctx.teachers.has(Number(b.ref))) return 'Enseignant inconnu.';
  if (b.scope === 'room' && !ctx.rooms.some((r) => r.name === b.ref)) return 'Salle inconnue.';
  return null;
}
router.post('/planning/blocks', (req, res) => {
  const c = campaignOf();
  const b = parse(blockSchema, req.body, res);
  if (!b) return;
  const ctx = P.loadContext(c.id);
  const bad = blockProblem(ctx, b);
  if (bad) return res.status(422).json({ error: 'invalid', message: bad });
  const r = db.prepare('INSERT INTO blocks (campaign_id, scope, ref, weeks, day, start_time, end_time, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(c.id, b.scope, b.ref, JSON.stringify([...new Set(b.weeks)].sort((x, y) => x - y)), b.day, b.slot.slice(0, 5), b.slot.slice(6, 11), b.label);
  // séances déjà placées sur ce créneau : signalées (elles apparaîtront en conflit)
  const id = Number(r.lastInsertRowid);
  res.status(201).json({ id, overlapping: P.blockOverlaps(P.loadContext(c.id), id) });
});
/* Bloquer ensemble plusieurs cibles (promotions, groupes, enseignants), ou modifier un lot : les blocages « ids »
   sont remplacés par un blocage par cible, même motif, même horaire, mêmes semaines, même lot. */
router.post('/planning/blocks/batch', (req, res) => {
  const c = campaignOf();
  const body = parse(z.object({
    ids: z.array(z.number().int().positive()).max(200).default([]),
    targets: z.array(z.object({ scope: z.enum(['level', 'group', 'teacher', 'room']), ref: z.string().trim().min(1).max(80) })).min(1).max(100),
    weeks: z.array(z.number().int().min(1).max(53)).max(60), day: z.string().max(4),
    slot: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/, 'Horaire invalide.'), label: z.string().trim().max(60).default(''),
  }), req.body, res);
  if (!body) return;
  const ctx = P.loadContext(c.id);
  for (const t of body.targets) {
    const bad = blockProblem(ctx, { ...body, ...t });
    if (bad) return res.status(422).json({ error: 'invalid', message: bad });
  }
  const batch = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const ids = [];
  const weeks = JSON.stringify([...new Set(body.weeks)].sort((x, y) => x - y));
  db.transaction(() => {
    const del = db.prepare('DELETE FROM blocks WHERE id = ? AND campaign_id = ?');
    for (const id of body.ids) del.run(id, c.id);
    const ins = db.prepare('INSERT INTO blocks (campaign_id, scope, ref, weeks, day, start_time, end_time, label, batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const t of body.targets) ids.push(Number(ins.run(c.id, t.scope, t.ref, weeks, body.day, body.slot.slice(0, 5), body.slot.slice(6, 11), body.label, body.targets.length > 1 ? batch : null).lastInsertRowid));
  })();
  const ctx2 = P.loadContext(c.id);
  res.status(201).json({ ids, overlapping: ids.reduce((n, id) => n + (P.blockOverlaps(ctx2, id) || 0), 0) });
});

router.put('/planning/blocks/:id', (req, res) => {
  const c = campaignOf();
  const cur = db.prepare('SELECT * FROM blocks WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  if (!cur) return res.status(404).json({ error: 'not_found' });
  const merged = { scope: cur.scope, ref: cur.ref, weeks: safeJson(cur.weeks, [], 'créneau bloqué'), day: cur.day, slot: `${cur.start_time}-${cur.end_time}`, label: cur.label, ...req.body };
  const b = parse(blockSchema, merged, res);
  if (!b) return;
  const bad = blockProblem(P.loadContext(c.id), b);
  if (bad) return res.status(422).json({ error: 'invalid', message: bad });
  db.prepare('UPDATE blocks SET scope = ?, ref = ?, weeks = ?, day = ?, start_time = ?, end_time = ?, label = ? WHERE id = ?')
    .run(b.scope, b.ref, JSON.stringify([...new Set(b.weeks)].sort((x, y) => x - y)), b.day, b.slot.slice(0, 5), b.slot.slice(6, 11), b.label, cur.id);
  res.json({ ok: true });
});
router.delete('/planning/blocks/:id', (req, res) => {
  const r = db.prepare('DELETE FROM blocks WHERE id = ? AND campaign_id = ?').run(Number(req.params.id), campaignOf().id);
  if (!r.changes) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true });
});

/** Tous les niveaux d'un coup : chacun tient compte de ce qui est déjà placé pour les autres
 *  (enseignants communs, salles). Les niveaux sont vidés d'abord pour repartir à égalité. */
function generateAll(campaignId, scenario) {
  const out = { placed: 0, placedHours: 0, unplaced: [], warnings: [], byLevel: {}, evals: 0, notRespected: [] };
  const ctx = P.loadContext(campaignId);
  db.prepare('DELETE FROM placements WHERE campaign_id = ? AND locked = 0').run(campaignId);
  const broken = new Map();
  // par ordre de départ en stage : BUT3, puis BUT2, puis BUT1 (chaque niveau tient compte des précédents)
  for (const l of P.levelGenerationOrder(ctx.levels)) {
    const r = P.generate(campaignId, l.level, scenario);
    out.placed += r.placed;
    out.unplaced.push(...r.unplaced);
    out.warnings.push(...r.warnings);
    out.placedHours += r.placedHours;
    out.evals += r.evals || 0;
    out.byLevel[l.level] = { placed: r.placed, unplaced: r.unplaced.length };
    for (const n of r.notRespected || []) {
      const cur = broken.get(n.code) || { ...n, count: 0, items: [] };
      cur.count += n.count;
      cur.items = [...new Set([...cur.items, ...n.items])].sort();
      broken.set(n.code, cur);
    }
  }
  out.placedHours = Math.round(out.placedHours * 100) / 100;
  out.notRespected = [...broken.values()].sort((x, y) => y.count - x.count);
  return out;
}

router.post('/planning/generate', (req, res) => {
  const c = campaignOf();
  try {
    const level = String(req.body?.level || '');
    const scenario = typeof req.body?.scenario === 'string' ? req.body.scenario : null;
    res.json(level === 'all' ? generateAll(c.id, scenario) : P.generate(c.id, level, scenario));
  } catch (e) {
    res.status(422).json({ error: 'invalid', message: e.message });
  }
});

/** Salles à la génération (ROOM_MODES) : réglé depuis l'emploi du temps, s'applique au prochain calcul. */
router.put('/planning/room-mode', (req, res) => {
  const c = campaignOf();
  const mode = String(req.body?.roomMode || '');
  if (!['all', 'essential', 'none'].includes(mode)) return res.status(422).json({ error: 'invalid', message: 'Mode de salles inconnu.' });
  const cfg = { ...c.config, timetable: { ...(c.config.timetable || {}), roomMode: mode, useRooms: mode !== 'none' } };
  db.prepare('UPDATE campaigns SET config = ? WHERE id = ?').run(JSON.stringify(cfg), c.id);
  res.json({ rules: timetableRules(cfg) });
});

/** Verrouille (ou déverrouille) toutes les séances d'un niveau : on construit l'emploi du temps niveau par niveau. */
router.post('/planning/lock-level', (req, res) => {
  const c = campaignOf();
  const ctx = P.loadContext(c.id);
  const level = ctx.levels.find((l) => l.level === req.body?.level || l.key === req.body?.level);
  if (!level) return res.status(422).json({ error: 'invalid', message: 'Niveau inconnu.' });
  const ids = ctx.assignments.filter((a) => ctx.courses.get(a.courseId)?.semester === level.key).map((a) => a.id);
  const on = req.body?.locked !== false ? 1 : 0;
  const upd = db.prepare('UPDATE placements SET locked = ? WHERE campaign_id = ? AND assignment_id = ?');
  db.transaction(() => ids.forEach((id) => upd.run(on, c.id, id)))();
  res.json(lockStats(c.id, ids));
});
function lockStats(campaignId, ids) {
  if (!ids.length) return { locked: 0, total: 0 };
  const r = db.prepare(`SELECT COUNT(*) total, COALESCE(SUM(locked), 0) locked FROM placements WHERE campaign_id = ? AND assignment_id IN (${ids.map(() => '?').join(',')})`).get(campaignId, ...ids);
  return { locked: r.locked, total: r.total };
}

/** Ordre de placement d'un niveau (qui choisit ses créneaux en premier, et pourquoi). */
router.get('/planning/order', (req, res) => {
  const c = campaignOf();
  try {
    res.json(P.placementOrder(c.id, String(req.query.level || '')));
  } catch (e) {
    res.status(422).json({ error: 'invalid', message: e.message });
  }
});

/** Trois scénarios calculés sans rien enregistrer (voir P.SCENARIOS) ; « Appliquer » rappelle /generate avec scenario. */
router.post('/planning/scenarios', (req, res) => {
  const c = campaignOf();
  try {
    const level = String(req.body?.level || '');
    res.json({ scenarios: P.scenarios(c.id, level, level === 'all' ? (sc) => generateAll(c.id, sc) : null) });
  } catch (e) {
    res.status(422).json({ error: 'invalid', message: e.message });
  }
});

/** Vérifie semaine, jour, créneau et salle d'une séance saisie à la main. Renvoie un message d'erreur ou null. */
function checkSlot(ctx, a, { week, day, slot, room }, kind = null) {
  const course = ctx.courses.get(a.courseId);
  const level = ctx.levels.find((l) => l.key === course?.semester);
  if (!level) return 'Cette ressource n’appartient pas à un semestre actif.';
  const allowed = kind === 'eval' ? P.levelViewWeeks(ctx.cfg, level) : P.levelWeeks(ctx.cfg, level);
  if (!Number.isInteger(week) || !allowed.some((w) => w.week === week)) return kind === 'eval' ? `La semaine doit être une semaine de cours ou d’évaluations de ${level.level}.` : `La semaine doit être une semaine de cours de ${level.level}.`;
  if (!ctx.cfg.days.some((d) => d.key === day)) return 'Jour invalide.';
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(String(slot || ''));
  if (!m) return 'Horaire invalide.';
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  const { open, last } = P.dayWindow(ctx.cfg);
  if (start % P.STEP || end % P.STEP && end !== last) return 'Les séances commencent et finissent au quart d’heure (ex. 10h15).';
  if (end - start < P.STEP || end - start > 8 * 60) return 'Durée invalide (de 15 min à 8 h).';
  if (start < open || end > Math.max(last, 19 * 60)) return 'En dehors de la journée.';
  if (room && !ctx.rooms.some((r) => r.name === room)) return `La salle ${room} n’existe pas (onglet Salles).`;
  return null;
}

/** Ajoute une séance à la main pour une affectation incomplète. */
router.post('/planning/sessions', (req, res) => {
  const c = campaignOf();
  const { assignmentId, week, day, room = null, force = false } = req.body || {};
  const kind = req.body?.kind === 'eval' ? 'eval' : null;
  const slot = req.body?.slot || (Number.isInteger(req.body?.start) && Number.isInteger(req.body?.minutes) ? P.spanOf(req.body.start, req.body.minutes) : '');
  const ctx = P.loadContext(c.id);
  const a = ctx.assignments.find((x) => x.id === Number(assignmentId));
  if (!a) return res.status(404).json({ error: 'not_found', message: 'Enseignement introuvable.' });
  const bad = checkSlot(ctx, a, { week: Number(week), day, slot, room }, kind);
  if (bad) return res.status(422).json({ error: 'invalid', message: bad });
  const conflicts = P.conflictsFor(ctx, 0, a, Number(week), day, slot, room, kind);
  if (conflicts.length && !force) return res.status(409).json({ error: 'conflict', conflicts });
  const id = Number(db.prepare('INSERT INTO placements (campaign_id, assignment_id, week, day, slot, room, locked, kind) VALUES (?, ?, ?, ?, ?, ?, 1, ?)').run(c.id, a.id, Number(week), day, slot, room || null, kind).lastInsertRowid);
  res.json({ ok: true, id, conflicts });
});

/** Déplace / verrouille une séance. Une séance déplacée à la main est verrouillée. */
router.put('/planning/sessions/:id', (req, res) => {
  const c = campaignOf();
  const p = db.prepare('SELECT * FROM placements WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  if (!p) return res.status(404).json({ error: 'not_found' });
  const b = req.body || {};
  const slot = b.slot || (Number.isInteger(b.start) && Number.isInteger(b.minutes) ? P.spanOf(b.start, b.minutes) : p.slot);
  const next = { week: Number(b.week ?? p.week), day: b.day ?? p.day, slot, room: b.room === undefined ? p.room : b.room || null };
  const ctx = P.loadContext(c.id);
  // « Modifier » : la séance peut passer à un autre enseignement (autre enseignant, groupe ou matière)
  let aid = b.assignmentId ? Number(b.assignmentId) : p.assignment_id;
  let a = ctx.assignments.find((x) => x.id === aid);
  if (!a) return res.status(404).json({ error: 'not_found', message: 'Enseignement introuvable.' });
  // « Modifier le groupe » (et l'enseignant) : l'affectation de ce groupe pour cette matière et ce type ; s'il n'y en a pas
  // encore pour cet enseignant, elle est créée dans la Répartition (durée de la séance), « TD1#2 » si le groupe a déjà
  // un autre enseignant.
  let create = null;
  if (b.groupName !== undefined && a.type !== 'CM') {
    const course = ctx.courses.get(a.courseId);
    const group = String(b.groupName || '').trim();
    const teacherId = Number(b.teacherId || a.teacherId);
    const known = (ctx.groups || []).filter((g) => g.semester === course.semester).map((g) => g.name);
    if (!known.includes(group)) return res.status(422).json({ error: 'invalid', message: `Groupe inconnu : ${group}.` });
    if (!ctx.teachers.has(teacherId)) return res.status(422).json({ error: 'invalid', message: 'Enseignant inconnu.' });
    const same = ctx.assignments.filter((x) => x.courseId === a.courseId && x.type === a.type && String(x.groupName || '').split('#')[0] === group);
    const mine = same.find((x) => x.teacherId === teacherId);
    if (mine) { aid = mine.id; a = mine; }
    else {
      let name = group;
      for (let k = 2; same.some((x) => x.groupName === name); k += 1) name = `${group}#${k}`;
      create = { courseId: a.courseId, type: a.type, groupName: name, teacherId, hours: P.slotHours(slot) };
      a = { ...a, id: -1, groupName: name, teacherId, hours: create.hours, syncGroup: null };
      aid = -1;
    }
  }
  const reassigned = aid !== p.assignment_id;
  // Co-intervenants (séance conjointe : plusieurs enseignants, même groupe, même moment), ajoutés à la main
  let co = null;
  if (Array.isArray(b.co)) {
    co = [...new Set(b.co.map(Number).filter((x) => Number.isInteger(x) && x !== a.teacherId))];
    if (co.some((x) => !ctx.teachers.has(x))) return res.status(422).json({ error: 'invalid', message: 'Co-intervenant inconnu.' });
  }
  const coChanged = co !== null && JSON.stringify(co) !== JSON.stringify(P.coOf(p));
  // Groupes ou sous-groupes ajoutés à la séance (même enseignant, même moment, plusieurs groupes)
  let extra = null;
  if (Array.isArray(b.extra)) {
    const course = ctx.courses.get(a.courseId);
    const known = new Set((ctx.groups || []).filter((g) => g.semester === course?.semester).map((g) => g.name));
    const main = String(a.groupName || '').split('#')[0];
    extra = [...new Set(b.extra.map((x) => String(x).trim()).filter((x) => x && x !== main))];
    const bad = extra.find((x) => !known.has(x));
    if (bad) return res.status(422).json({ error: 'invalid', message: `Groupe inconnu : ${bad}.` });
  }
  const extraChanged = extra !== null && JSON.stringify(extra) !== JSON.stringify(P.extraOf(p));
  // Validée (accord de l'enseignant obtenu) : gardée tant que la séance reste au même moment avec le même enseignant
  const sameTime = next.week === p.week && next.day === p.day && next.slot === p.slot && !reassigned;
  const willValidate = b.validated !== undefined ? Boolean(b.validated) : Boolean(p.validated) && sameTime;
  // Vue périmée : la séance a été déplacée par un collègue depuis l'affichage.
  if (b.from && (b.from.week !== p.week || b.from.day !== p.day || b.from.slot !== p.slot)) {
    return res.status(409).json({ error: 'stale', message: 'Cette séance vient d’être déplacée par un collègue : la page a été actualisée.' });
  }
  const kind = b.kind === undefined ? p.kind || null : b.kind === 'eval' ? 'eval' : null;
  const moved = reassigned || coChanged || extraChanged || next.week !== p.week || next.day !== p.day || next.slot !== p.slot || next.room !== p.room || kind !== (p.kind || null);
  // Groupes en parallèle : les séances partenaires (même moment) suivent le déplacement, chacune dans sa salle.
  const timeMoved = next.week !== p.week || next.day !== p.day || next.slot !== p.slot;
  const partners = timeMoved && a?.syncGroup && b.together !== false
    ? db.prepare(`SELECT p.* FROM placements p JOIN assignments x ON x.id = p.assignment_id
                   WHERE p.campaign_id = ? AND x.sync_group = ? AND p.id <> ? AND p.week = ? AND p.day = ? AND p.slot = ?`).all(c.id, a.syncGroup, p.id, p.week, p.day, p.slot)
    : [];
  if (moved) {
    const bad = checkSlot(ctx, a, next, kind);
    if (bad) return res.status(422).json({ error: 'invalid', message: bad });
    const conflicts0 = P.conflictsFor(ctx, p.id, a, next.week, next.day, next.slot, next.room, kind, co, extra);
    // déjà validée (ou validée maintenant) et toujours au même moment : l'accord de l'enseignant vaut toujours
    const conflicts = [...P.afterValidation(conflicts0, willValidate)];
    for (const q of partners) {
      const qa = ctx.assignments.find((x) => x.id === q.assignment_id);
      const d = P.describe(ctx, qa);
      for (const msg of P.conflictsFor(ctx, q.id, qa, next.week, next.day, next.slot, q.room, q.kind || null)) conflicts.push(`Groupe en parallèle ${d.type} ${d.group} : ${msg}`);
    }
    if (conflicts.length && !b.force) return res.status(409).json({ error: 'conflict', conflicts });
  }
  // validée : verrouillée aussi (l'accord vaut pour ce créneau, le calcul ne doit pas la déplacer)
  const locked = b.locked === undefined ? (moved || (b.validated && !p.validated) ? 1 : p.locked) : b.locked ? 1 : 0;
  db.transaction(() => {
    if (create) {
      aid = Number(db.prepare('INSERT INTO assignments (campaign_id, course_id, type, group_name, teacher_id, hours, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(c.id, create.courseId, create.type, create.groupName, create.teacherId, create.hours, new Date().toISOString()).lastInsertRowid);
    }
    db.prepare('UPDATE placements SET assignment_id = ?, week = ?, day = ?, slot = ?, room = ?, locked = ?, kind = ?, co = ? WHERE id = ?').run(aid, next.week, next.day, next.slot, next.room, locked, kind, co !== null ? (co.length ? JSON.stringify(co) : null) : reassigned ? null : p.co ?? null, p.id);
    db.prepare('UPDATE placements SET extra = ?, validated = ? WHERE id = ?').run(extra !== null ? (extra.length ? JSON.stringify(extra) : null) : p.extra ?? null, willValidate ? 1 : null, p.id);
    for (const q of partners) db.prepare('UPDATE placements SET week = ?, day = ?, slot = ?, locked = 1 WHERE id = ?').run(next.week, next.day, next.slot, q.id);
  })();
  res.json({ ok: true, movedWith: partners.length, ...(create ? { created: { group: create.groupName, hours: create.hours } } : {}) });
});

/** Suggestions de créneaux pour un enseignement incomplet (semaine affichée). */
/** Autres créneaux possibles pour une séance placée (sa semaine) : enseignant, étudiants, souhaits de la fiche. */
router.get('/planning/sessions/:id/options', (req, res) => {
  const ctx = P.loadContext(campaignOf().id);
  const r = P.slotOptions(ctx, Number(req.params.id), { ignoreWishes: req.query.wishes === '0' });
  if (!r) return res.status(404).json({ error: 'not_found' });
  res.json(r);
});

router.get('/planning/suggest', (req, res) => {
  const c = campaignOf();
  const ctx = P.loadContext(c.id);
  res.json({ suggestions: P.suggest(ctx, Number(req.query.assignmentId), Number(req.query.week), 8, { ignoreWishes: req.query.wishes === '0' }) });
});

/**
 * Reproduit une séance sur les autres semaines (même jour, même horaire, même salle) :
 * scope « following » (semaines suivantes) ou « all ». Seules les semaines où c'est possible
 * sans enfreindre de règle et où l'enseignement n'a pas encore toutes ses heures sont remplies.
 */
router.post('/planning/sessions/:id/repeat', (req, res) => {
  const c = campaignOf();
  const p = db.prepare('SELECT * FROM placements WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  if (!p) return res.status(404).json({ error: 'not_found' });
  if (p.kind === 'eval') return res.status(422).json({ error: 'invalid', message: 'Une séance d’évaluation ne se reproduit pas sur les autres semaines.' });
  const ctx = P.loadContext(c.id);
  const a = ctx.assignments.find((x) => x.id === p.assignment_id);
  const level = ctx.levels.find((l) => l.key === ctx.courses.get(a.courseId)?.semester);
  const weeks = P.levelWeeks(ctx.cfg, level).map((w) => w.week);
  const from = weeks.indexOf(p.week);
  const targets = req.body?.scope === 'all' ? weeks.filter((w) => w !== p.week) : weeks.slice(from + 1);
  const ins = db.prepare('INSERT INTO placements (campaign_id, assignment_id, week, day, slot, room, locked) VALUES (?, ?, ?, ?, ?, ?, 1)');
  let created = 0;
  const skipped = [];
  for (const w of targets) {
    const placedH = db.prepare("SELECT slot FROM placements WHERE assignment_id = ? AND (kind IS NULL OR kind <> 'eval')").all(a.id).reduce((h, x) => h + P.slotHours(x.slot), 0);
    if (placedH + P.slotHours(p.slot) > a.hours + 0.25) break; // toutes les heures sont placées
    const conflicts = P.conflictsFor(ctx, 0, a, w, p.day, p.slot, p.room);
    if (conflicts.length) skipped.push(`S${w} : ${conflicts[0]}`);
    else {
      ins.run(c.id, a.id, w, p.day, p.slot, p.room);
      created += 1;
    }
  }
  res.json({ created, skipped });
});

/**
 * Emploi du temps d'un enseignant au format agenda (.ics) : à importer dans Outlook, Google Agenda ou Calendrier.
 * Heures en heure de Paris (fuseau Europe/Paris), une entrée par séance.
 */
router.get('/planning/teacher/:id.ics', (req, res) => {
  const c = campaignOf();
  const ctx = P.loadContext(c.id);
  const tid = Number(req.params.id);
  const t = ctx.teachers.get(tid);
  if (!t) return res.status(404).json({ error: 'not_found' });
  const mine = new Map(ctx.assignments.filter((a) => a.teacherId === tid).map((a) => [a.id, a]));
  const weeks = new Map(ctx.cfg.weeks.map((w) => [w.week, w]));
  const dayIdx = new Map(ctx.cfg.days.map((d, i) => [d.key, i]));
  const esc = (v) => String(v ?? '').replace(/[\\;,]/g, (m) => `\\${m}`).replace(/\n/g, '\\n');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Voeux enseignants//FR', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${esc(`Cours ${t.first_name} ${t.last_name}`)}`, 'X-WR-TIMEZONE:Europe/Paris'];
  for (const p of db.prepare('SELECT * FROM placements WHERE campaign_id = ? ORDER BY week, day, slot').all(c.id)) {
    const a = mine.get(p.assignment_id);
    const w = weeks.get(p.week);
    if (!a || !w) continue;
    const d = P.describe(ctx, a);
    const date = P.dateOf(w.monday, dayIdx.get(p.day) || 0).replace(/-/g, '');
    const [s0, s1] = p.slot.split('-').map((x) => x.replace(':', '') + '00');
    lines.push('BEGIN:VEVENT', `UID:seance-${p.id}@voeux-enseignants`, `DTSTAMP:${stamp}`,
      `DTSTART;TZID=Europe/Paris:${date}T${s0}`, `DTEND;TZID=Europe/Paris:${date}T${s1}`,
      `SUMMARY:${esc(`${p.kind === 'eval' ? 'Évaluation · ' : ''}${d.code} ${d.type} ${d.group}`)}`, `DESCRIPTION:${esc(d.title)}`, ...(p.room ? [`LOCATION:${esc(p.room)}`] : []), 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  res.set('Content-Type', 'text/calendar; charset=utf-8');
  const file = `cours-${t.last_name}-${t.first_name}`.normalize('NFD').replace(/[^\w-]/g, '');
  res.set('Content-Disposition', `attachment; filename="${file}.ics"`);
  res.send(lines.join('\r\n'));
});

router.delete('/planning/sessions/:id', (req, res) => {
  db.prepare('DELETE FROM placements WHERE id = ? AND campaign_id = ?').run(Number(req.params.id), campaignOf().id);
  res.json({ ok: true });
});

/** Vide la proposition d'un niveau (keepLocked : garder les séances verrouillées). */
router.post('/planning/clear', (req, res) => {
  const c = campaignOf();
  const ctx = P.loadContext(c.id);
  // level « all » : tous les niveaux (seulement avec keepLocked : on garde toujours les séances verrouillées)
  const all = req.body?.level === 'all' && req.body?.keepLocked;
  const level = ctx.levels.find((l) => l.level === req.body?.level);
  if (!level && !all) return res.status(422).json({ error: 'invalid', message: 'Niveau inconnu.' });
  const keys = all ? new Set(ctx.levels.map((l) => l.key)) : new Set([level.key]);
  const ids = ctx.assignments.filter((a) => keys.has(ctx.courses.get(a.courseId)?.semester)).map((a) => a.id);
  const del = db.prepare(`DELETE FROM placements WHERE campaign_id = ? AND assignment_id = ?${req.body?.keepLocked ? ' AND locked = 0' : ''}`);
  let removed = 0;
  db.transaction(() => ids.forEach((id) => { removed += del.run(c.id, id).changes; }))();
  res.json({ ok: true, removed });
});

function hpConfig() {
  try {
    const v = safeJson(getSetting('hpExport'), null, 'réglage export Hyperplanning');
    if (v?.columns?.length) return P.hpMigrate(v);
  } catch { /* valeur illisible : défaut */ }
  return P.HP_DEFAULT;
}
router.get('/planning/export-config', (_req, res) => {
  const ctx = P.loadContext(campaignOf().id);
  // enseignants qui ont des séances placées : pour un essai d'import avec un seul enseignant
  const counts = new Map();
  const byId = new Map(ctx.assignments.map((a) => [a.id, a]));
  for (const p of db.prepare('SELECT assignment_id, co FROM placements WHERE campaign_id = ?').all(ctx.campaign.id)) {
    const a = byId.get(p.assignment_id);
    if (!a) continue;
    for (const id of [a.teacherId, ...P.coOf(p)]) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const teachers = [...counts].map(([id, n]) => { const t = ctx.teachers.get(id); return t && { id, name: `${t.last_name} ${t.first_name}`, sessions: n }; })
    .filter(Boolean).sort((x, y) => x.name.localeCompare(y.name, 'fr'));
  res.json({ config: hpConfig(), format: P.HP_FORMAT, week1Default: P.hpWeek1Default(ctx.cfg), teachers, columns: Object.entries(P.HP_COLUMNS).map(([key, c]) => ({ key, label: c.label, hp: c.hp })) });
});
/** Contrôle avant import (niveau, enseignant d'essai, semaine 1). */
router.get('/planning/hp-check', (req, res) => {
  const c = campaignOf();
  const level = String(req.query.level || 'all');
  const week1 = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.week1 || '')) ? String(req.query.week1) : hpConfig().week1;
  res.json(P.hpCheck(c.id, level, { teacherId: Number(req.query.teacher) || null, week1 }));
});
/** Correspondance avec la base Hyperplanning : promotions, groupes, codes des enseignants. */
router.get('/planning/hp-map', (_req, res) => res.json(hpMapView(P.loadContext(campaignOf().id))));
router.put('/planning/hp-map', (req, res) => {
  const rec = z.record(z.string().max(80), z.string().max(160));
  const code = z.record(z.string().max(80), z.string().max(30));
  const d = parse(z.object({ promos: rec.default({}), groups: rec.default({}), teachers: z.record(z.string().max(12), z.string().max(40)).default({}),
    promoCodes: code.default({}), groupCodes: code.default({}) }), req.body, res);
  if (!d) return;
  const ctx = P.loadContext(campaignOf().id);
  saveHpMap(d, ctx);
  res.json(hpMapView(ctx));
});
router.put('/planning/export-config', (req, res) => {
  const cfg = parse(z.object({
    columns: z.array(z.enum(Object.keys(P.HP_COLUMNS))).min(1, 'Choisissez au moins une colonne').max(30),
    separator: z.enum([';', ',', '\t']),
    perSession: z.boolean(),
    week1: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null), // lundi de la semaine 1 Hyperplanning
    v: z.number().optional(),
  }), req.body, res);
  if (!cfg) return;
  cfg.columns = [...new Set(cfg.columns)];
  setSetting('hpExport', JSON.stringify({ ...cfg, v: 2 }));
  res.json({ config: { ...cfg, v: 2 } });
});
router.get('/planning/hyperplanning.csv', (req, res) => {
  const c = campaignOf();
  let cfg = hpConfig();
  // Format affiché à l'écran (non encore enregistré) : ?columns=a,b&sep=;&perSession=1
  if (req.query.columns) {
    const cols = [...new Set(String(req.query.columns).split(',').filter((k) => P.HP_COLUMNS[k]))];
    if (cols.length) cfg = { ...cfg, columns: cols, perSession: req.query.perSession === '1' };
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.week1 || ''))) cfg = { ...cfg, week1: String(req.query.week1) };
  const askedSep = { semicolon: ';', comma: ',', tab: '\t' }[req.query.sep];
  if (askedSep) cfg = { ...cfg, separator: askedSep };
  const level = String(req.query.level || 'all');
  if (level !== 'all' && !P.loadContext(c.id).levels.some((l) => l.level === level)) return res.status(422).json({ error: 'invalid', message: 'Niveau inconnu.' });
  const teacherId = Number(req.query.teacher) || null;
  const rows = P.exportRows(c.id, level, { perSession: cfg.perSession, week1: cfg.week1, teacherId });
  const cols = cfg.columns.map((k) => P.HP_COLUMNS[k]);
  const sep = cfg.separator;
  const cell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return s.includes(sep) || /["\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.map((x) => x.header), ...rows.map((r) => cols.map((x) => x.get(r)))];
  const body = lines.map((l) => l.map(cell).join(sep)).join('\r\n');
  // ?ext=txt : fichier texte (Hyperplanning › Importer un fichier texte) ; ?inline=1 : pour copier-coller
  const txt = req.query.ext === 'txt';
  res.set('Content-Type', `${txt || req.query.inline ? 'text/plain' : 'text/csv'}; charset=utf-8`);
  const tn = teacherId && P.loadContext(c.id).teachers.get(Math.abs(teacherId));
  const fname = `hyperplanning-${level}${tn ? `-${teacherId > 0 ? 'essai' : 'sauf'}-${tn.last_name}` : ''}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '-');
  if (!req.query.inline) res.set('Content-Disposition', `attachment; filename="${fname}.${txt ? 'txt' : 'csv'}"`);
  res.send(req.query.inline ? body : '﻿' + body);
});

/* ---------- emploi du temps de toutes les semaines : impression et Excel ---------- */

/** « 37,38,40 » → [37, 38, 40] (sélection de semaines) */
const weeksParam = (v) => (typeof v === 'string' && v ? [...new Set(v.split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 53))] : null);
function timetableScope(req, res) {
  const q = req.query;
  const opts = {
    level: typeof q.level === 'string' && q.level ? q.level : null,
    group: typeof q.group === 'string' && q.group ? q.group : typeof q.groups === 'string' && q.groups ? q.groups : null,
    teacherId: q.teacher ? Number(q.teacher) : null,
    room: typeof q.room === 'string' && q.room ? q.room : null,
    weeks: weeksParam(q.weeks),
    levels: typeof q.levels === 'string' && q.levels ? q.levels.split(',').filter(Boolean) : null,
  };
  const data = timetableData(campaignOf().id, opts);
  if (!data) {
    res.status(404).json({ error: 'not_found', message: 'Niveau, groupe, enseignant ou salle introuvable.' });
    return null;
  }
  const file = `edt-${data.title}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/-$/, '');
  return { data, file };
}
router.get('/planning/print', (req, res) => {
  const r = timetableScope(req, res);
  if (!r) return;
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.send(timetableHtml(r.data));
});
/** Séances d'un enseignant cette semaine, tous niveaux (et séances communes) : voir les conflits entre niveaux. */
router.get('/planning/teacher-week', (req, res) => {
  const c = campaignOf();
  const ctx = P.loadContext(c.id);
  const id = Number(req.query.teacher);
  const week = Number(req.query.week);
  if (!ctx.teachers.get(id) || !week) return res.status(422).json({ error: 'invalid', message: 'Enseignant ou semaine inconnu.' });
  const byId = new Map(ctx.assignments.map((a) => [a.id, a]));
  const levelOf = new Map(ctx.levels.map((l) => [l.key, l.level]));
  const sessions = db.prepare('SELECT * FROM placements WHERE campaign_id = ? AND week = ?').all(c.id, week)
    .filter((p) => byId.has(p.assignment_id) && (byId.get(p.assignment_id).teacherId === id || P.coOf(p).includes(id)))
    .map((p) => { const d = P.describeSession(ctx, byId.get(p.assignment_id), p); return { id: p.id, day: p.day, slot: p.slot, room: p.room, kind: p.kind || null, level: levelOf.get(d.semester) || d.semester, ...d }; });
  res.json({ teacher: id, week, sessions });
});
/** Résumé par enseignant : liste détaillée des séances (une page par enseignant), ou classeur Excel. */
router.get('/planning/summary', (req, res) => {
  const data = summaryData(campaignOf().id, req.query.teacher ? Number(req.query.teacher) : null, { weeks: weeksParam(req.query.weeks) });
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.send(summaryHtml(data));
});
router.get('/planning/summary.xlsx', async (req, res, next) => {
  try {
    const wk = weeksParam(req.query.weeks);
    const data = summaryData(campaignOf().id, req.query.teacher ? Number(req.query.teacher) : null, { weeks: wk });
    const name = data.teachers.length === 1 ? data.teachers[0].name : 'tous-les-enseignants';
    const file = `resume-${name}${wk?.length ? `-S${wk[0]}-S${wk.at(-1)}` : ''}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '-').replace(/-+/g, '-');
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename="${file}.xlsx"`);
    res.send(Buffer.from(await summaryXlsx(data)));
  } catch (e) { next(e); }
});
router.get('/planning/print.js', (_req, res) => {
  res.set('Content-Type', 'text/javascript; charset=utf-8');
  res.send("document.getElementById('print').addEventListener('click', () => window.print());\n");
});
router.get('/planning/edt.xlsx', async (req, res, next) => {
  try {
    const r = timetableScope(req, res);
    if (!r) return;
    const buf = await timetableXlsx(r.data);
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename="${r.file}.xlsx"`);
    res.send(Buffer.from(buf));
  } catch (e) { next(e); }
});

export default router;
