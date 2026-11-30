/**
 * Formulaire en ligne (Cloudflare) : le logiciel y publie la campagne et les liens, et rapatrie
 * les fiches remplies en ligne. Les enseignants peuvent ainsi répondre même quand l'ordinateur est éteint ;
 * leurs fiches arrivent à l'ouverture du logiciel (puis toutes les 5 minutes tant qu'il est ouvert).
 *
 * Ordre d'une synchronisation : rapatrier → enregistrer ici → accuser réception → publier.
 * Ainsi une fiche modifiée en ligne n'est jamais écrasée par une version plus ancienne du logiciel.
 */
import crypto from 'node:crypto';
import { db, nowIso } from '../db/connection.js';
import { getSetting, setSetting } from './settings.js';
import * as R from './responses.js';
import { bump } from './changes.js';

export const onlineUrl = () => (getSetting('onlineUrl') || '').replace(/\/$/, '');
const syncKey = () => getSetting('onlineSyncKey') || '';
export const onlineEnabled = () => Boolean(onlineUrl() && syncKey());

async function call(method, path, body, { key = syncKey(), timeoutMs = 20_000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${onlineUrl()}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, body: data });
    return data;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Le formulaire en ligne ne répond pas (connexion internet ?).');
    if (!e.status) throw new Error(`Formulaire en ligne injoignable : ${e.cause?.code || e.message}`);
    throw e;
  } finally {
    clearTimeout(t);
  }
}

/**
 * Branche le logiciel sur un formulaire en ligne fraîchement mis en ligne.
 * Une clé secrète est créée ici et enregistrée là-bas (une seule fois) : elle protège les échanges.
 */
export async function connect(url) {
  const clean = String(url || '').trim().replace(/\/$/, '');
  if (!/^https:\/\/[^\s/]+$/.test(clean) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(clean)) throw new Error('Adresse attendue : https://voeux-enseignants.….workers.dev');
  const previous = { url: onlineUrl(), key: syncKey() };
  setSetting('onlineUrl', clean);
  const key = previous.url === clean && previous.key ? previous.key : crypto.randomBytes(32).toString('base64url');
  try {
    await call('POST', '/api/sync/claim', null, { key });
  } catch (e) {
    setSetting('onlineUrl', previous.url);
    if (e.status === 409) {
      throw new Error('Ce formulaire en ligne est déjà relié à un autre ordinateur. Pour le relier à celui-ci : GitHub › Actions › « Formulaire en ligne » › Run workflow, en cochant « réinitialiser la clé », puis recommencez.');
    }
    throw e;
  }
  setSetting('onlineSyncKey', key);
  return sync('branchement');
}

export function disconnect() {
  setSetting('onlineUrl', '');
  setSetting('onlineSyncKey', '');
  setSetting('onlineLast', '');
}

/** Données publiées : campagne, catalogue actif, salles (sans notes), enseignants, liens valides, fiches. */
function payload() {
  const c = R.getCurrentCampaign();
  const teachers = db.prepare('SELECT id, first_name, last_name, email, contact_email, phone FROM teachers').all();
  const tokens = db.prepare(
    'SELECT token_hash AS hash, teacher_id AS teacherId, expires_at AS expiresAt FROM access_tokens WHERE campaign_id = ? AND revoked_at IS NULL AND expires_at > ?'
  ).all(c.id, nowIso());
  const responses = db.prepare('SELECT teacher_id AS teacherId, state, data, updated_at AS updatedAt, submitted_at AS submittedAt FROM responses WHERE campaign_id = ?')
    .all(c.id)
    .map((r) => ({ ...r, data: JSON.parse(r.data || '{}') }));
  return {
    campaign: c,
    courses: R.getCourses(c.id, { activeOnly: true }),
    rooms: R.getRooms(c.id).map(({ note, ...r }) => r),
    teachers: teachers.map((t) => ({ id: t.id, firstName: t.first_name, lastName: t.last_name, email: t.email, contactEmail: t.contact_email, phone: t.phone })),
    tokens,
    responses,
  };
}

/** Enregistre ici une fiche remplie en ligne (avec son horodatage d'origine). */
function applyResponse(c, r) {
  const local = db.prepare('SELECT updated_at FROM responses WHERE teacher_id = ? AND campaign_id = ?').get(r.teacherId, c.id);
  if (!db.prepare('SELECT 1 FROM teachers WHERE id = ?').get(r.teacherId)) return false;
  // Une correction faite ici après la dernière modification en ligne l'emporte.
  if (local?.updated_at && local.updated_at > r.updatedAt) return false;
  R.saveDraft(r.teacherId, c.id, r.data, c.config);
  db.prepare('UPDATE responses SET state = ?, submitted_at = ?, updated_at = ? WHERE teacher_id = ? AND campaign_id = ?')
    .run(r.state === 'submitted' ? 'submitted' : 'draft', r.submittedAt ?? null, r.updatedAt, r.teacherId, c.id);
  return true;
}

let running = null;
/** Synchronise maintenant. Renvoie { ok, received, at } ou { ok: false, error }. Une seule à la fois. */
export function sync(reason = 'manuelle') {
  if (!onlineEnabled()) return Promise.resolve({ ok: false, error: 'Formulaire en ligne non configuré.' });
  if (running) return running;
  running = (async () => {
    const at = nowIso();
    try {
      const c = R.getCurrentCampaign();
      const pulled = await call('GET', '/api/sync/pull');
      let received = 0;
      // (saveDraft ouvre sa propre transaction pour chaque fiche)
      for (const r of pulled.responses) if (applyResponse(c, r)) received += 1;
      for (const p of pulled.profiles) {
        if (db.prepare('SELECT 1 FROM teachers WHERE id = ?').get(p.teacherId)) R.updateProfile(p.teacherId, { contactEmail: p.contactEmail, phone: p.phone });
      }
      await call('POST', '/api/sync/ack', { responses: pulled.responses.map(({ teacherId, updatedAt }) => ({ teacherId, updatedAt })), profiles: pulled.profiles });
      await call('POST', '/api/sync/publish', payload(), { timeoutMs: 60_000 });
      if (received || pulled.profiles.length) bump(); // les écrans ouverts se rechargent
      const result = { ok: true, received, at, reason };
      setSetting('onlineLast', JSON.stringify(result));
      return result;
    } catch (e) {
      const result = { ok: false, error: e.message, at, reason };
      setSetting('onlineLast', JSON.stringify(result));
      return result;
    } finally {
      running = null;
    }
  })();
  return running;
}

export function lastSync() {
  try {
    return JSON.parse(getSetting('onlineLast') || 'null');
  } catch {
    return null;
  }
}

/** Synchronisation en arrière-plan après une modification (nouveau lien, fiche corrigée…), regroupée. */
let soonTimer = null;
export function syncSoon() {
  if (!onlineEnabled()) return;
  clearTimeout(soonTimer);
  soonTimer = setTimeout(() => sync('automatique'), 3000);
  soonTimer.unref?.();
}

let timer = null;
export function startAutoSync() {
  if (onlineEnabled()) sync('ouverture');
  clearInterval(timer);
  timer = setInterval(() => onlineEnabled() && sync('automatique'), 5 * 60 * 1000);
  timer.unref?.();
}
