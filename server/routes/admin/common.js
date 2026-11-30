/** Utilitaires partagés par les routes de l’espace équipe. */
import { z } from 'zod';
import * as R from '../../lib/responses.js';

/* ---------- utilitaires ---------- */

export const campaignOf = () => R.getCurrentCampaign();
export function parse(schema, body, res) {
  const p = schema.safeParse(body);
  if (!p.success) {
    res.status(422).json({ error: 'validation', issues: p.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })) });
    return null;
  }
  return p.data;
}
export const conflict = (res, message) => res.status(409).json({ error: 'conflict', message });
export const isUnique = (e) => /UNIQUE/.test(String(e?.message));
export const optNum = z.number({ error: 'Nombre attendu' }).min(0, 'Le volume ne peut pas être négatif').max(2000, 'Volume trop grand (2000 h maximum)').nullable().optional();
export const str = (max) => z.string().trim().max(max);

/** Découpe un texte collé depuis Excel (tabulations), un CSV (; ou ,) ou une liste. */
export function splitRows(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (l.includes('\t') ? l.split('\t') : l.includes(';') ? l.split(';') : l.split(',')).map((c) => c.trim().replace(/^"|"$/g, '')));
}
export const num = (v) => {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(',', '.').replace(/h$/i, ''));
  return Number.isFinite(n) ? n : null;
};
