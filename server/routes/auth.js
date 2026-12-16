/**
 * Connexions.
 *   POST /api/auth/exchange      lien unique enseignant → session (cookie httpOnly)
 *   POST /api/auth/admin-login   mot de passe équipe programme → session admin
 *   POST /api/auth/admin-setup   premier lancement : création du mot de passe (poste local)
 *   GET  /api/auth/admin         session admin ouverte ?
 *   POST /api/auth/logout
 */
import crypto from 'node:crypto';
import { Router } from 'express';
import { verifyToken } from '../lib/tokens.js';
import { createSession, destroySession, getSession, cookieOptions, SESSION_COOKIE } from '../lib/sessions.js';
import { rateLimit } from '../lib/rateLimit.js';
import { checkPassword, getSetting, hashPassword, isDesktop, lanAdmin, localOnly, netRole, passwordSource, setSetting } from '../lib/settings.js';
import { db, isCloud } from '../db/connection.js';
import * as U from '../lib/users.js';
import { isLocal } from '../lib/local.js';
import { OWNER_RECOVERY, mailConfigured, resetEmail, sendMail } from '../lib/mail.js';

const router = Router();

// Large : tout un établissement peut sortir par la même IP (NAT) ; seuls les échecs sont comptés.
router.post('/exchange', rateLimit({ windowMs: 15 * 60_000, max: 60, skipSuccessful: true }), (req, res) => {
  const result = verifyToken(req.body?.token);
  if (!result.ok) return res.status(result.reason === 'invalid' ? 404 : 410).json({ error: result.reason });
  destroySession(req.cookies?.[SESSION_COOKIE]);
  const session = createSession({ role: 'teacher', teacherId: result.teacherId, campaignId: result.campaignId });
  res.cookie(SESSION_COOKIE, session.id, cookieOptions(session.expiresAt));
  res.json({ ok: true, redirect: '/enseignant' });
});

const canSetupHere = (req) => isDesktop() && isLocal(req);
const openAdminSession = (req, res, user = null) => {
  destroySession(req.cookies?.[SESSION_COOKIE]);
  const session = createSession({ role: 'admin' });
  if (user) U.linkSession(session.id, user.id);
  res.cookie(SESSION_COOKIE, session.id, cookieOptions(session.expiresAt));
};

router.post('/admin-login', rateLimit({ windowMs: 15 * 60_000, max: 10, skipSuccessful: true }), (req, res) => {
  // Logiciel installé : l'espace équipe ne s'ouvre que sur ce poste (le réseau local n'est pas chiffré).
  // Pour travailler à plusieurs : l'espace en ligne.
  if (isDesktop() && !isLocal(req) && !lanAdmin()) return res.status(403).json({ error: 'local_only_admin', message: netRole() === 'serveur' ? 'Connexion depuis le réseau : créez d’abord les comptes de l’équipe (adresse e-mail) sur l’ordinateur-serveur.' : 'L’espace équipe du logiciel installé ne s’ouvre que sur son ordinateur.' });
  if (U.hasAccounts()) {
    const user = U.authenticate(req.body?.email, req.body?.password);
    if (!user) return res.status(401).json({ error: 'bad_credentials' });
    openAdminSession(req, res, user);
    return res.json({ ok: true, user });
  }
  if (!passwordSource()) return res.status(409).json({ error: 'needs_setup' });
  if (!checkPassword(req.body?.password)) return res.status(401).json({ error: 'bad_password' });
  openAdminSession(req, res);
  res.json({ ok: true });
});

/**
 * Premier lancement : création du mot de passe. Uniquement tant qu'aucun mot de passe n'existe,
 * et seulement depuis le poste qui fait tourner l'application (pas depuis le réseau).
 */
router.post('/admin-setup', rateLimit({ windowMs: 15 * 60_000, max: 10 }), (req, res) => {
  if (passwordSource()) return res.status(409).json({ error: 'already_configured' });
  if (!canSetupHere(req)) return res.status(403).json({ error: isDesktop() ? 'local_only' : 'use_env' });
  const password = String(req.body?.password ?? '');
  if (password.length < 8) return res.status(422).json({ error: 'validation', message: 'Le mot de passe doit contenir au moins 8 caractères.' });
  setSetting('passwordHash', hashPassword(password));
  openAdminSession(req, res);
  res.json({ ok: true });
});

router.get('/admin', (req, res) => {
  const s = getSession(req.cookies?.[SESSION_COOKIE]);
  const source = passwordSource();
  res.json({
    admin: s?.role === 'admin', demoPassword: source === 'demo', needsSetup: !source, canSetup: !source && canSetupHere(req),
    desktop: isDesktop(), localOnly: localOnly(), cloud: isCloud, accounts: source === 'accounts',
    // ouvert sur l'ordinateur du logiciel lui-même (et non depuis le réseau, ordinateur-serveur)
    onThisComputer: isDesktop() && isLocal(req),
    mailReset: !isCloud && Boolean(source) && source !== 'demo' && source !== 'env' && mailConfigured(),
    user: s?.role === 'admin' ? U.userOfSession(req.cookies?.[SESSION_COOKIE]) : null,
  });
});

/**
 * Espace en ligne : création du premier compte, avec le code d'installation affiché dans GitHub
 * (Actions › « Formulaire en ligne »). Possible une seule fois, tant qu'aucun compte n'existe.
 */
router.post('/account-setup', rateLimit({ windowMs: 15 * 60_000, max: 10 }), (req, res) => {
  if (U.hasAccounts()) return res.status(409).json({ error: 'already_configured' });
  const expected = String(process.env.SETUP_CODE || '');
  const given = String(req.body?.code || '').trim();
  if (!isCloud || !sameCode(given, expected)) {
    return res.status(403).json({ error: 'bad_code', message: 'Code d’installation incorrect.' });
  }
  try {
    const user = U.createAccount(req.body || {});
    openAdminSession(req, res, user);
    res.json({ ok: true, user });
  } catch (e) {
    res.status(422).json({ error: 'validation', message: e.message });
  }
});

/**
 * Mot de passe oublié.
 * - Espace en ligne : avec le code de secours (le même que le code d'installation, lisible seulement
 *   dans le tableau de bord Cloudflare du propriétaire).
 * - Logiciel installé : depuis l'ordinateur lui-même, sans code.
 */
const sameCode = (given, expected) => {
  const g = String(given || '').trim();
  return expected.length >= 16 && g.length === expected.length && crypto.timingSafeEqual(Buffer.from(g), Buffer.from(expected));
};
router.post('/account-recover', rateLimit({ windowMs: 15 * 60_000, max: 10 }), (req, res) => {
  const allowed = isCloud ? sameCode(req.body?.code, String(process.env.SETUP_CODE || '')) : isDesktop() && isLocal(req);
  if (!allowed) return res.status(403).json({ error: 'bad_code', message: isCloud ? 'Code de secours incorrect : recopiez la valeur actuelle de SETUP_CODE (Cloudflare › Workers › voeux-enseignants › Settings › Variables).' : 'À faire depuis l’ordinateur où le logiciel est installé.' });
  try {
    const user = U.recoverAccount(req.body || {});
    openAdminSession(req, res, user);
    res.json({ ok: true, user });
  } catch (e) {
    res.status(422).json({ error: 'validation', message: e.message });
  }
});

/**
 * Mot de passe unique oublié, logiciel installé : nouveau mot de passe choisi depuis l'ordinateur lui-même
 * (comme pour les comptes ; les données sont de toute façon sur ce disque). Ferme les autres sessions.
 */
router.post('/admin-recover', rateLimit({ windowMs: 15 * 60_000, max: 10 }), (req, res) => {
  if (isCloud || !isDesktop() || !isLocal(req)) return res.status(403).json({ error: 'local_only', message: 'À faire depuis l’ordinateur où le logiciel est installé.' });
  if (passwordSource() !== 'hash') return res.status(409).json({ error: 'not_single', message: 'Utilisez « Mot de passe oublié » avec votre adresse e-mail.' });
  const password = String(req.body?.password ?? '');
  if (password.length < 8) return res.status(422).json({ error: 'validation', message: 'Le mot de passe doit contenir au moins 8 caractères.' });
  setSetting('passwordHash', hashPassword(password));
  db.prepare("DELETE FROM sessions WHERE role = 'admin'").run();
  openAdminSession(req, res);
  res.json({ ok: true });
});

/**
 * Mot de passe oublié, par e-mail : un code à 6 chiffres (15 minutes, 5 essais, usage unique) est envoyé à
 * l'adresse du compte — ou, avec le mot de passe unique, à l'adresse de récupération (Réglages). Le mot de passe
 * lui-même n'est jamais envoyé : le logiciel n'en garde qu'une empreinte. Codes gardés en mémoire seulement.
 */
const resetCodes = new Map(); // e-mail → { hash, expires, tries }
const RESET_TTL = 15 * 60_000;
const normMail = (e) => String(e || '').trim().toLowerCase();
const codeHash = (c) => crypto.createHash('sha256').update(String(c)).digest();
function resetTarget(email) {
  const e = normMail(email);
  if (!U.validEmail(e)) return null;
  const src = passwordSource();
  if (src === 'accounts') {
    // Compte principal (le premier créé) : le code part toujours à l'adresse de récupération du responsable,
    // qu'on saisisse l'adresse du compte ou celle de récupération.
    const owner = db.prepare('SELECT * FROM users WHERE password_hash IS NOT NULL ORDER BY id LIMIT 1').get();
    if (owner && (e === normMail(OWNER_RECOVERY) || e === normMail(owner.email))) return { kind: 'account', email: normMail(owner.email), user: owner, sendTo: OWNER_RECOVERY };
    const u = db.prepare('SELECT * FROM users WHERE email = ? AND password_hash IS NOT NULL').get(e);
    return u ? { kind: 'account', email: e, user: u, sendTo: e } : null;
  }
  if (src === 'hash') return [normMail(getSetting('recoveryEmail')), normMail(OWNER_RECOVERY)].includes(e) ? { kind: 'single', email: e, sendTo: OWNER_RECOVERY } : null;
  return null;
}
// Code par e-mail : aussi depuis le réseau sur l'ordinateur-serveur (il faut recevoir le code dans sa boîte).
const resetAllowed = (req) => !isCloud && (!isDesktop() || isLocal(req) || lanAdmin());

router.post('/password-reset/request', rateLimit({ windowMs: 15 * 60_000, max: 5 }), async (req, res) => {
  if (!resetAllowed(req)) return res.status(403).json({ error: 'forbidden', message: 'À faire depuis l’ordinateur où le logiciel est installé.' });
  if (!mailConfigured()) return res.status(409).json({ error: 'mail_not_configured', message: 'L’envoi des e-mails n’est pas configuré sur cet ordinateur.' });
  const t = resetTarget(req.body?.email);
  // Même réponse que l'adresse soit connue ou non (on ne révèle pas qui a un compte).
  if (t) {
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const key = normMail(req.body?.email);
    resetCodes.set(key, { hash: codeHash(code), expires: Date.now() + RESET_TTL, tries: 0 });
    try {
      await sendMail({ to: t.sendTo || t.email, ...resetEmail(code) });
    } catch (e) {
      resetCodes.delete(key);
      return res.status(502).json({ error: 'mail_failed', message: e.message });
    }
  }
  res.json({ ok: true });
});

router.post('/password-reset/confirm', rateLimit({ windowMs: 15 * 60_000, max: 20 }), (req, res) => {
  if (!resetAllowed(req)) return res.status(403).json({ error: 'forbidden', message: 'À faire depuis l’ordinateur où le logiciel est installé.' });
  const email = normMail(req.body?.email);
  const entry = resetCodes.get(email);
  const given = String(req.body?.code || '').replace(/\s/g, '');
  const bad = (message) => res.status(422).json({ error: 'bad_code', message });
  if (!entry || entry.expires < Date.now()) {
    resetCodes.delete(email);
    return bad('Code expiré ou inconnu : demandez un nouveau code.');
  }
  if (!/^\d{6}$/.test(given) || !crypto.timingSafeEqual(codeHash(given), entry.hash)) {
    entry.tries += 1;
    if (entry.tries >= 5) resetCodes.delete(email);
    return bad(entry.tries >= 5 ? 'Trop d’essais : demandez un nouveau code.' : 'Code incorrect.');
  }
  const t = resetTarget(email);
  if (!t) {
    resetCodes.delete(email);
    return bad('Ce compte n’existe plus : demandez un nouveau code.');
  }
  const password = String(req.body?.password ?? '');
  const problem = t.kind === 'account' ? U.passwordProblem(password) : password.length < 8 ? 'Le mot de passe doit contenir au moins 8 caractères.' : null;
  if (problem) return res.status(422).json({ error: 'validation', message: problem });
  resetCodes.delete(email);
  if (t.kind === 'account') {
    const user = U.recoverAccount({ email: t.email, password });
    openAdminSession(req, res, user);
    return res.json({ ok: true, user });
  }
  setSetting('passwordHash', hashPassword(password));
  db.prepare("DELETE FROM sessions WHERE role = 'admin'").run();
  openAdminSession(req, res);
  res.json({ ok: true });
});

/** Invitation d'un collègue : il choisit son mot de passe. */
router.get('/invitation/:token', (req, res) => {
  const u = U.invitation(req.params.token);
  if (!u) return res.status(410).json({ error: 'expired', message: 'Invitation invalide ou expirée : demandez-en une nouvelle à votre collègue.' });
  res.json({ email: u.email, name: u.name });
});
router.post('/invitation/:token', rateLimit({ windowMs: 15 * 60_000, max: 20 }), (req, res) => {
  try {
    const user = U.acceptInvitation(req.params.token, req.body?.password);
    openAdminSession(req, res, user);
    res.json({ ok: true, user });
  } catch (e) {
    res.status(e.status || 422).json({ error: 'validation', message: e.message });
  }
});

router.post('/logout', (req, res) => {
  destroySession(req.cookies?.[SESSION_COOKIE]);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.json({ ok: true });
});

export default router;
