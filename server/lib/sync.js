/**
 * Travail à deux en réseau (logiciel installé).
 *
 * - Ordinateur-serveur : garde la base. L'équipe s'y connecte depuis le réseau de l'université avec son adresse
 *   e-mail. Un poste relié reçoit un code de liaison (jeton) qui lui permet d'envoyer ses changements et de
 *   recevoir une copie des données.
 * - Poste relié : quand le serveur répond, la fenêtre travaille directement sur le serveur. Sinon, elle travaille
 *   sur la copie de ce poste ; chaque modification réussie est notée (« en attente ») puis rejouée sur le serveur
 *   à son retour, dans l'ordre, avec le compte du poste. Une fiche modifiée entre-temps sur le serveur n'est pas
 *   écrasée : le changement est mis de côté (« conflit ») et l'équipe choisit, sur le serveur, de l'appliquer ou non.
 *   Ensuite, la copie du poste est remplacée par les données du serveur.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, nowIso } from '../db/connection.js';
import { hashToken } from './tokens.js';
import { createSession, destroySession, SESSION_COOKIE } from './sessions.js';
import { linkSession } from './users.js';
import { getSetting, netRole, posteName, setSetting } from './settings.js';
import { exportTables, replaceAllData, safetyCopy } from '../routes/admin/data.js';

/* ---------- configuration réseau de ce poste (fichier à côté de la base, lu par le logiciel au démarrage) ---------- */

const netFile = () => (process.env.DB_PATH ? path.join(path.dirname(process.env.DB_PATH), 'reseau.json') : null);
export function readNetConfig() {
  try {
    const f = netFile();
    return f && fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { role: 'seul' };
  } catch {
    return { role: 'seul' };
  }
}
export function writeNetConfig(cfg) {
  const f = netFile();
  if (!f) throw new Error('Disponible dans le logiciel installé.');
  fs.writeFileSync(f, JSON.stringify(cfg, null, 2));
}
export const normServerUrl = (u) => {
  let s = String(u || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  const url = new URL(s);
  if (!url.port && url.protocol === 'http:') url.port = '4310';
  return url.origin;
};

/* ---------- serveur : codes de liaison des postes ---------- */

export function createPoste(userId, name) {
  const token = `vp_${crypto.randomBytes(24).toString('base64url')}`;
  db.prepare('INSERT INTO _sync_postes (user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?)').run(userId, String(name || 'Poste').slice(0, 60), hashToken(token), nowIso());
  return token;
}
export function posteOfToken(token) {
  if (!token || !String(token).startsWith('vp_')) return null;
  const p = db.prepare('SELECT p.*, u.email, u.name AS user_name, u.password_hash FROM _sync_postes p JOIN users u ON u.id = p.user_id WHERE p.token_hash = ?').get(hashToken(token));
  if (!p || !p.password_hash) return null; // compte supprimé ou désactivé : liaison refusée
  db.prepare('UPDATE _sync_postes SET last_seen_at = ? WHERE id = ?').run(nowIso(), p.id);
  return p;
}
export const listPostes = () => db.prepare('SELECT p.id, p.name, p.created_at AS createdAt, p.last_seen_at AS lastSeenAt, u.email, u.name AS userName FROM _sync_postes p LEFT JOIN users u ON u.id = p.user_id ORDER BY p.id').all();
export const removePoste = (id) => db.prepare('DELETE FROM _sync_postes WHERE id = ?').run(id);
export const listConflicts = (state = 'open') => db.prepare('SELECT * FROM _sync_conflicts WHERE state = ? ORDER BY id').all(state)
  .map((c) => ({ id: c.id, poste: c.poste, at: c.at, method: c.method, path: c.path, status: c.status, message: c.message, label: describeOp(c) }));

/** Libellé lisible d'un changement (« Fiche de DUPONT Marie », « Séance d'emploi du temps »…). */
function describeOp(op) {
  const m = op.path.match(/^\/api\/admin\/fiches\/(\d+)\//);
  if (m) {
    const t = db.prepare('SELECT last_name, first_name FROM teachers WHERE id = ?').get(Number(m[1]));
    return `Fiche de ${t ? `${t.last_name} ${t.first_name}` : `l’enseignant n°${m[1]}`}`;
  }
  const area = op.path.split('/')[3] || '';
  const names = { teachers: 'Enseignants', planning: 'Emploi du temps', repartition: 'Répartition', groups: 'Groupes', rooms: 'Salles', campaign: 'Calendrier', messages: 'Messages', excel: 'Import Excel', settings: 'Réglages' };
  return names[area] || op.path;
}

/* ---------- serveur : rejouer les changements d'un poste ---------- */

const ID_KEYS = { teacherId: '/api/admin/teachers', sessionId: '/api/admin/planning/sessions' };
/** Identifiant créé par une requête POST, dans sa réponse (id, ou objet.id). */
function createdId(result) {
  if (!result || typeof result !== 'object') return null;
  if (Number.isInteger(result.id)) return result.id;
  for (const v of Object.values(result)) if (v && typeof v === 'object' && !Array.isArray(v) && Number.isInteger(v.id)) return v.id;
  return null;
}

/**
 * Rejoue les changements d'un poste, dans l'ordre, avec une session de son compte. Les identifiants créés hors ligne
 * (enseignant, séance…) sont remplacés par ceux du serveur dans les changements suivants.
 */
export async function replayOps(ops, poste, { port = process.env.PORT, replay = '1' } = {}) {
  const base = `http://127.0.0.1:${port}`;
  const s = createSession({ role: 'admin' });
  if (poste.user_id) linkSession(s.id, poste.user_id);
  const maps = {}; // collection → { idLocal: idServeur }
  const processed = [];
  let applied = 0;
  let conflicts = 0;
  try {
    for (const op of ops) {
      let p = op.path;
      for (const [prefix, m] of Object.entries(maps)) {
        p = p.replace(new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(\\d+)(?=/|$)`), (all, id) => (m[id] ? `${prefix}/${m[id]}` : all));
      }
      let body = op.body || null;
      if (body) {
        try {
          const b = JSON.parse(body);
          for (const [k, prefix] of Object.entries(ID_KEYS)) if (Number.isInteger(b?.[k]) && maps[prefix]?.[b[k]]) b[k] = maps[prefix][b[k]];
          body = JSON.stringify(b);
        } catch { /* corps non JSON : tel quel */ }
      }
      let r;
      try {
        r = await fetch(base + p, { method: op.method, headers: { 'Content-Type': 'application/json', Cookie: `${SESSION_COOKIE}=${s.id}`, 'X-Voeux-Replay': replay }, body: op.method === 'GET' ? undefined : body });
      } catch {
        break; // serveur indisponible : la suite reste en attente sur le poste
      }
      let data = null;
      try { data = await r.json(); } catch { /* réponse vide */ }
      if (r.ok) {
        applied += 1;
        if (op.method === 'POST') {
          const local = createdId(op.result ? JSON.parse(op.result) : null);
          const remote = createdId(data);
          if (local && remote && local !== remote) (maps[op.path] ||= {})[local] = remote;
        }
      } else {
        conflicts += 1;
        const message = r.status === 409 && data?.error === 'conflict' && Array.isArray(data.conflicts)
          ? `Créneau déjà pris sur le serveur : ${data.conflicts.map((x) => x.message || x.label || x).join(' ; ').slice(0, 300)}`
          : r.status === 409 && data?.error === 'conflict'
            ? 'Modifiée aussi sur le serveur pendant que le poste était hors ligne.'
            : data?.message || data?.error || `Refusé (${r.status})`;
        db.prepare('INSERT INTO _sync_conflicts (poste, user_id, at, method, path, body, status, message) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(poste.name, poste.user_id, op.at || nowIso(), op.method, p, body, r.status, String(message).slice(0, 500));
      }
      processed.push(op.id);
    }
  } finally {
    destroySession(s.id);
  }
  return { processed, applied, conflicts };
}

/** Conflit : appliquer quand même (sans vérifier la version de la fiche) ou ignorer. */
export async function resolveConflict(id, action) {
  const c = db.prepare('SELECT * FROM _sync_conflicts WHERE id = ?').get(id);
  if (!c || c.state !== 'open') throw new Error('Conflit introuvable ou déjà traité.');
  if (action === 'ignore') {
    db.prepare("UPDATE _sync_conflicts SET state = 'ignored' WHERE id = ?").run(id);
    return { ok: true };
  }
  let body = c.body;
  try {
    const b = JSON.parse(body);
    delete b.baseUpdatedAt; // « appliquer quand même » : on ne compare plus avec la version du serveur
    body = JSON.stringify(b);
  } catch { /* tel quel */ }
  const before = db.prepare('SELECT COUNT(*) AS n FROM _sync_conflicts').get().n;
  const r = await replayOps([{ id: 0, method: c.method, path: c.path, body, at: c.at }], { name: c.poste, user_id: c.user_id });
  const after = db.prepare('SELECT COUNT(*) AS n FROM _sync_conflicts').get().n;
  if (after > before) {
    // refusé de nouveau : on garde le premier conflit ouvert, on retire le doublon
    const dup = db.prepare('SELECT * FROM _sync_conflicts ORDER BY id DESC LIMIT 1').get();
    db.prepare('DELETE FROM _sync_conflicts WHERE id = ?').run(dup.id);
    throw new Error(dup.message || 'Toujours refusé par le serveur.');
  }
  db.prepare("UPDATE _sync_conflicts SET state = 'applied' WHERE id = ?").run(id);
  return { ok: r.applied === 1 };
}

/* ---------- poste relié : changements en attente, envoi, copie des données ---------- */

/** Ne partent pas au serveur : réglages propres au poste, sauvegardes, transferts de fichiers. */
const NOT_SENT = [/^\/api\/admin\/transfer\//, /^\/api\/admin\/backups?/, /^\/api\/admin\/settings\/mail/, /^\/api\/admin\/network/, /^\/api\/admin\/users/, /^\/api\/admin\/restore/];
export function recordOutbox(req, res, next) {
  if (!['poste', 'dossier'].includes(netRole()) || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  // dossier partagé : les modifications d'un collègue rejouées ici ne repartent pas
  if (req.headers['x-voeux-replay'] === 'dossier') return next();
  const p = req.originalUrl.split('?')[0];
  const full = req.originalUrl;
  if (!p.startsWith('/api/admin/') || NOT_SENT.some((re) => re.test(p))) return next();
  const json = res.json.bind(res);
  res.json = (data) => {
    if (res.statusCode < 300) {
      try {
        // numéro toujours croissant, même après avoir vidé la file (le dossier partagé s'en sert pour savoir ce qui est parti)
        const id = Math.max(db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM _sync_outbox').get().m, Number(getSetting('outbox:hw')) || 0) + 1;
        setSetting('outbox:hw', String(id));
        db.prepare('INSERT INTO _sync_outbox (id, at, method, path, body, result) VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, nowIso(), req.method, full, req.body && Object.keys(req.body).length ? JSON.stringify(req.body) : null, data ? JSON.stringify(data).slice(0, 20000) : null);
      } catch { /* jamais bloquant */ }
    }
    return json(data);
  };
  next();
}

export const pendingCount = () => db.prepare('SELECT COUNT(*) AS n FROM _sync_outbox').get().n;
let online = null;
export const setOnline = (v) => { online = v; };
export function posteStatus() {
  const cfg = readNetConfig();
  let last = null;
  try { last = JSON.parse(getSetting('sync:last') || 'null'); } catch { /* rien */ }
  return { role: netRole(), server: cfg.serverUrl || '', online, pending: pendingCount(), last };
}

const authHeaders = (token) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

/** Le serveur répond-il ? (2 s au plus) */
export async function pingServer(url, token, timeout = 2500) {
  try {
    const r = await fetch(`${url}/api/sync/ping`, { headers: authHeaders(token), signal: AbortSignal.timeout(timeout) });
    if (r.status === 401) return { ok: false, error: 'Code de liaison refusé par le serveur.' };
    return r.ok ? { ok: true, ...(await r.json()) } : { ok: false, error: `Serveur : réponse ${r.status}` };
  } catch {
    return { ok: false, error: 'Serveur injoignable.' };
  }
}

let running = null;
/** Envoie les changements en attente puis remplace la copie de ce poste par les données du serveur. */
export function syncWithServer({ url, token } = (({ serverUrl, token: t }) => ({ url: serverUrl, token: t }))(readNetConfig())) {
  if (running) return running;
  running = (async () => {
    if (!url || !token) throw new Error('Poste non relié : indiquez l’adresse du serveur et le code de liaison.');
    const ops = db.prepare('SELECT * FROM _sync_outbox ORDER BY id').all();
    let sent = 0;
    let conflicts = 0;
    if (ops.length) {
      const r = await fetch(`${url}/api/sync/replay`, { method: 'POST', headers: authHeaders(token), body: JSON.stringify({ poste: posteName(), ops }), signal: AbortSignal.timeout(120_000) });
      if (!r.ok) throw new Error(`Envoi refusé par le serveur (${r.status}).`);
      const res = await r.json();
      const del = db.prepare('DELETE FROM _sync_outbox WHERE id = ?');
      db.transaction(() => { for (const id of res.processed) del.run(id); })();
      sent = res.applied;
      conflicts = res.conflicts;
      if (pendingCount() > 0) throw new Error('Envoi interrompu : le reste partira à la prochaine connexion.');
    }
    const r = await fetch(`${url}/api/sync/export`, { headers: authHeaders(token), signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`Copie des données refusée par le serveur (${r.status}).`);
    const dump = await r.json();
    if (dump?.format !== 'voeux-enseignants') throw new Error('Réponse du serveur illisible.');
    if (pendingCount() > 0) throw new Error('Changements en attente : copie reportée.');
    if (ops.length) {
      try { safetyCopy(); } catch { /* la copie de sécurité n'empêche pas la mise à jour */ }
    }
    replaceAllData(dump);
    const last = { at: nowIso(), sent, conflicts };
    setSetting('sync:last', JSON.stringify(last));
    return last;
  })().finally(() => { running = null; });
  return running;
}

export const exportForPoste = () => ({ format: 'voeux-enseignants', version: 1, exportedAt: nowIso(), tables: exportTables() });
