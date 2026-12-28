/**
 * Comptes de l'équipe programme : chacun se connecte avec son adresse e-mail et son mot de passe,
 * tous ont les mêmes droits. Un membre en invite un autre : le logiciel crée un lien d'invitation
 * (valable 7 jours) que l'invité ouvre pour choisir son mot de passe. Aucun e-mail n'est nécessaire.
 */
import crypto from 'node:crypto';
import { db, nowIso, addDays } from '../db/connection.js';
import { hashPassword } from './settings.js';
import { hashToken } from './tokens.js';

const normEmail = (e) => String(e || '').trim().toLowerCase();
export const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normEmail(e));
export const hasAccounts = () => Boolean(db.prepare('SELECT 1 FROM users WHERE password_hash IS NOT NULL LIMIT 1').get());
const view = (u) => u && ({ id: u.id, email: u.email, name: u.name, active: Boolean(u.password_hash), lastLoginAt: u.last_login_at, createdAt: u.created_at, inviteExpires: u.password_hash ? null : u.invite_expires || null });

export const listUsers = () => db.prepare('SELECT * FROM users ORDER BY name, email').all().map(view);

/** Mot de passe solide : 10 caractères minimum. */
export function passwordProblem(pw) {
  const p = String(pw ?? '');
  if (p.length < 10) return 'Le mot de passe doit contenir au moins 10 caractères.';
  if (p.length > 200) return 'Mot de passe trop long.';
  return null;
}

function verify(password, stored) {
  if (!stored) return false;
  const [, salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(String(password), salt, 32);
  return crypto.timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}
// Empreinte factice : même temps de calcul pour une adresse inconnue (on ne révèle pas qui a un compte).
const DUMMY = hashPassword('compte-inexistant-0000');

export function authenticate(email, password) {
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(normEmail(email));
  const ok = verify(password, u?.password_hash || DUMMY) && Boolean(u?.password_hash);
  if (!ok) return null;
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso(), u.id);
  return view(u);
}

/** Premier compte (création directe, mot de passe choisi tout de suite). */
export function createAccount({ email, name, password }) {
  const e = normEmail(email);
  if (!validEmail(e)) throw new Error('Adresse e-mail invalide.');
  const bad = passwordProblem(password);
  if (bad) throw new Error(bad);
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(e)) throw new Error('Un compte existe déjà avec cette adresse.');
  const r = db.prepare('INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)').run(e, String(name || '').trim().slice(0, 80), hashPassword(password), nowIso());
  return view(db.prepare('SELECT * FROM users WHERE id = ?').get(Number(r.lastInsertRowid)));
}

/** Invitation : renvoie le jeton à mettre dans le lien (une seule fois). */
export function invite({ email, name }) {
  const e = normEmail(email);
  if (!validEmail(e)) throw new Error('Adresse e-mail invalide.');
  const existing = db.prepare('SELECT * FROM users WHERE email = ?').get(e);
  if (existing?.password_hash) throw new Error('Cette personne a déjà un compte actif.');
  const token = crypto.randomBytes(24).toString('base64url');
  const expires = addDays(new Date(), 7).toISOString();
  if (existing) db.prepare('UPDATE users SET name = ?, invite_hash = ?, invite_expires = ? WHERE id = ?').run(String(name || existing.name).slice(0, 80), hashToken(token), expires, existing.id);
  else db.prepare('INSERT INTO users (email, name, invite_hash, invite_expires, created_at) VALUES (?, ?, ?, ?, ?)').run(e, String(name || '').trim().slice(0, 80), hashToken(token), expires, nowIso());
  return { token, expires };
}

export function invitation(token) {
  if (!token || typeof token !== 'string') return null;
  const u = db.prepare('SELECT * FROM users WHERE invite_hash = ?').get(hashToken(token));
  if (!u || !u.invite_expires || u.invite_expires <= nowIso()) return null;
  return u;
}

export function acceptInvitation(token, password) {
  const u = invitation(token);
  if (!u) throw Object.assign(new Error('Invitation invalide ou expirée : demandez-en une nouvelle à votre collègue.'), { status: 410 });
  const bad = passwordProblem(password);
  if (bad) throw new Error(bad);
  db.prepare('UPDATE users SET password_hash = ?, invite_hash = NULL, invite_expires = NULL, last_login_at = ? WHERE id = ?').run(hashPassword(password), nowIso(), u.id);
  return view(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id));
}

export function changePassword(userId, current, next, keepSessionId = null) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!u || !verify(current, u.password_hash)) throw new Error('Mot de passe actuel incorrect.');
  const bad = passwordProblem(next);
  if (bad) throw new Error(bad);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), u.id);
  // Les autres sessions de ce compte sont fermées (celle d'où l'on change le mot de passe reste ouverte).
  const keep = keepSessionId ? hashToken(keepSessionId) : '';
  db.prepare('DELETE FROM sessions WHERE id_hash <> ? AND id_hash IN (SELECT session_hash FROM user_sessions WHERE user_id = ?)').run(keep, u.id);
}

/**
 * Mon compte : nom et adresse e-mail de connexion (ex. compte créé avec la mauvaise adresse). Le mot de passe actuel
 * est demandé, comme pour le changer. L'adresse doit rester unique.
 */
export function updateProfile(userId, { email, name, current }) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!u || !verify(current, u.password_hash)) throw new Error('Mot de passe actuel incorrect.');
  const e = email === undefined ? u.email : normEmail(email);
  if (!validEmail(e)) throw new Error('Adresse e-mail invalide.');
  if (e !== u.email && db.prepare('SELECT 1 FROM users WHERE email = ? AND id <> ?').get(e, u.id)) throw new Error('Un autre compte utilise déjà cette adresse.');
  const n = name === undefined ? u.name : String(name || '').trim().slice(0, 80);
  db.prepare('UPDATE users SET email = ?, name = ? WHERE id = ?').run(e, n, u.id);
  return view(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id));
}

/** Secours (mot de passe oublié) : redéfinit le mot de passe d'un compte, ou crée le compte s'il n'existe pas. */
export function recoverAccount({ email, name, password }) {
  const e = normEmail(email);
  if (!validEmail(e)) throw new Error('Adresse e-mail invalide.');
  const bad = passwordProblem(password);
  if (bad) throw new Error(bad);
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(e);
  if (!u) return createAccount({ email: e, name, password });
  db.prepare('UPDATE users SET password_hash = ?, invite_hash = NULL, invite_expires = NULL WHERE id = ?').run(hashPassword(password), u.id);
  db.prepare('DELETE FROM sessions WHERE id_hash IN (SELECT session_hash FROM user_sessions WHERE user_id = ?)').run(u.id);
  return view(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id));
}

/** Un membre de l'équipe redéfinit le mot de passe d'un collègue (mot de passe oublié) ; ses sessions sont fermées. */
export function resetPasswordOf(userId, password) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!u) throw new Error('Compte introuvable.');
  const bad = passwordProblem(password);
  if (bad) throw new Error(bad);
  db.prepare('UPDATE users SET password_hash = ?, invite_hash = NULL, invite_expires = NULL WHERE id = ?').run(hashPassword(password), u.id);
  db.prepare('DELETE FROM sessions WHERE id_hash IN (SELECT session_hash FROM user_sessions WHERE user_id = ?)').run(u.id);
  return view(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id));
}

export function removeUser(id) {
  db.prepare('DELETE FROM sessions WHERE id_hash IN (SELECT session_hash FROM user_sessions WHERE user_id = ?)').run(id);
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
}

export const linkSession = (sessionId, userId) =>
  db.prepare('INSERT OR REPLACE INTO user_sessions (session_hash, user_id) VALUES (?, ?)').run(hashToken(sessionId), userId);
export function userOfSession(sessionId) {
  if (!sessionId) return null;
  const r = db.prepare('SELECT u.* FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE s.session_hash = ?').get(hashToken(sessionId));
  return view(r);
}
