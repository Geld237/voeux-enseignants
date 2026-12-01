/**
 * Liens uniques (« magic links »).
 * Le code du lien (12 caractères aléatoires, par ex. « k7qm-2tra-p9xe », ~59 bits) n'est montré qu'une fois ;
 * la base ne garde que son empreinte SHA-256. Les essais au hasard sont bloqués par le limiteur (60 échecs / 15 min
 * par adresse IP) : il faudrait des milliards d'années pour en deviner un. Liens courts : /v/<code>.
 * Les anciens liens longs (/acces/<43 caractères>) restent valables.
 */
import crypto from 'node:crypto';
import { db, nowIso, addDays } from '../db/connection.js';
import { appUrl, getSetting } from './settings.js';

// Sans caractères ambigus (0/o, 1/l/i) : lisible et recopiable à la main.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export function shortCode() {
  const out = [];
  while (out.length < 12) {
    const b = crypto.randomBytes(1)[0];
    if (b < 248) out.push(ALPHABET[b % 31]); // 248 = 8 × 31 : tirage sans biais
  }
  return `${out.slice(0, 4).join('')}-${out.slice(4, 8).join('')}-${out.slice(8).join('')}`;
}

export const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');


export function revokeTokens({ teacherId, campaignId }) {
  db.prepare(
    'UPDATE access_tokens SET revoked_at = ? WHERE teacher_id = ? AND campaign_id = ? AND revoked_at IS NULL'
  ).run(nowIso(), teacherId, campaignId);
  // Les sessions ouvertes avec un ancien lien sont fermées.
  db.prepare("DELETE FROM sessions WHERE role = 'teacher' AND teacher_id = ? AND campaign_id = ?").run(teacherId, campaignId);
}

/**
 * Crée un lien personnel. revokePrevious (par défaut) désactive les liens précédents et ferme les sessions
 * ouvertes avec eux ; les invitations et relances le désactivent, pour ne pas casser un lien déjà transmis.
 */
/** Durée de validité des liens (jours) : réglage de l'application, sinon TOKEN_TTL_DAYS, sinon 30. */
export const tokenTtlDays = () => Number(getSetting('tokenTtlDays') || process.env.TOKEN_TTL_DAYS || 30);

export function issueToken({ teacherId, campaignId, ttlDays = tokenTtlDays(), revokePrevious = true }) {
  const token = shortCode();
  const expiresAt = addDays(new Date(), ttlDays).toISOString();
  db.transaction(() => {
    if (revokePrevious) revokeTokens({ teacherId, campaignId });
    db.prepare('INSERT INTO access_tokens (teacher_id, campaign_id, token_hash, expires_at) VALUES (?, ?, ?, ?)').run(
      teacherId, campaignId, hashToken(token), expiresAt
    );
  })();
  return { token, expiresAt, url: `${appUrl()}/v/${token}` };
}

/** @returns {{ok: true, teacherId, campaignId} | {ok: false, reason: 'invalid'|'revoked'|'expired'}} */
export function verifyToken(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{12,100}$/.test(token)) return { ok: false, reason: 'invalid' };
  const find = (t) => db.prepare('SELECT * FROM access_tokens WHERE token_hash = ?').get(hashToken(t));
  // Code court recopié à la main en majuscules : accepté.
  const row = find(token) || (/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i.test(token) ? find(token.toLowerCase()) : null);
  if (!row) return { ok: false, reason: 'invalid' };
  if (row.revoked_at) return { ok: false, reason: 'revoked' };
  if (row.expires_at <= nowIso()) return { ok: false, reason: 'expired' };
  db.prepare('UPDATE access_tokens SET last_used_at = ? WHERE id = ?').run(nowIso(), row.id);
  return { ok: true, teacherId: row.teacher_id, campaignId: row.campaign_id };
}
