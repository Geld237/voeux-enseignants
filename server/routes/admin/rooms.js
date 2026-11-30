/** Salles et planning des salles (onglet Salles). */
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/connection.js';
import * as R from '../../lib/responses.js';
import { ROOM_NEEDS } from '../../../shared/schemas.js';
import { campaignOf, conflict, isUnique, parse, str } from './common.js';

const router = Router();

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

export default router;
