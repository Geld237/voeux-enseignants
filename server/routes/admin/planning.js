/** Emploi du temps : proposition par niveau, séances, export Hyperplanning. */
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/connection.js';
import * as P from '../../lib/planner.js';
import { getSetting, setSetting } from '../../lib/settings.js';
import { campaignOf, parse } from './common.js';

const router = Router();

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

export default router;
