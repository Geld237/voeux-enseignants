/**
 * Mémos de l'équipe : petites notes partagées pour se souvenir (« demander à X sa salle », « S45 : jury mardi »…),
 * pour tout le semestre ou pour une semaine (et un niveau). Elles circulent avec les données (travail à plusieurs).
 */
import { Router } from 'express';
import { z } from 'zod';
import { db, nowIso } from '../../db/connection.js';
import * as U from '../../lib/users.js';
import { posteName } from '../../lib/settings.js';
import { campaignOf, parse } from './common.js';

const router = Router();
const memoSchema = z.object({
  text: z.string().trim().min(1, 'Écrivez le mémo.').max(1000),
  level: z.string().max(10).nullable().optional(),
  week: z.number().int().min(1).max(53).nullable().optional(),
  done: z.boolean().optional(),
});
const toMemo = (r) => ({ id: r.id, text: r.text, author: r.author, level: r.level, week: r.week, done: Boolean(r.done), createdAt: r.created_at, updatedAt: r.updated_at });
const list = (cid) => db.prepare('SELECT * FROM memos WHERE campaign_id = ? ORDER BY done, COALESCE(week, 0), id DESC').all(cid).map(toMemo);

router.get('/memos', (_req, res) => res.json({ memos: list(campaignOf().id) }));

router.post('/memos', (req, res) => {
  const c = campaignOf();
  const m = parse(memoSchema, req.body, res);
  if (!m) return;
  const me = U.userOfSession(req.cookies?.sid);
  const author = me?.name || me?.email || posteName() || 'Équipe programme';
  const now = nowIso();
  db.prepare('INSERT INTO memos (campaign_id, text, author, level, week, done, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)')
    .run(c.id, m.text, author, m.level ?? null, m.week ?? null, now, now);
  res.json({ memos: list(c.id) });
});

router.put('/memos/:id', (req, res) => {
  const c = campaignOf();
  const old = db.prepare('SELECT * FROM memos WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  if (!old) return res.status(404).json({ error: 'not_found', message: 'Mémo introuvable (supprimé par un collègue ?).' });
  const m = parse(memoSchema.partial(), req.body, res);
  if (!m) return;
  db.prepare('UPDATE memos SET text = ?, level = ?, week = ?, done = ?, updated_at = ? WHERE id = ?').run(
    m.text ?? old.text, m.level !== undefined ? m.level : old.level, m.week !== undefined ? m.week : old.week,
    m.done !== undefined ? (m.done ? 1 : 0) : old.done, nowIso(), old.id,
  );
  res.json({ memos: list(c.id) });
});

router.delete('/memos/:id', (req, res) => {
  const c = campaignOf();
  db.prepare('DELETE FROM memos WHERE id = ? AND campaign_id = ?').run(Number(req.params.id), c.id);
  res.json({ memos: list(c.id) });
});

export default router;
