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
import { checkPassword, hashPassword, isDesktop, passwordSource, setSetting } from '../lib/settings.js';
import { isCloud } from '../db/connection.js';
import * as U from '../lib/users.js';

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

const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
/** Requête émise depuis le poste lui-même : socket local, IP locale, et aucun proxy intermédiaire. */
const isLocal = (req) =>
  LOOPBACK.includes(req.socket.remoteAddress) && LOOPBACK.includes(req.ip) && !req.headers['x-forwarded-for'] && !req.headers.forwarded;
const canSetupHere = (req) => isDesktop() && isLocal(req);
const openAdminSession = (req, res, user = null) => {
  destroySession(req.cookies?.[SESSION_COOKIE]);
  const session = createSession({ role: 'admin' });
  if (user) U.linkSession(session.id, user.id);
  res.cookie(SESSION_COOKIE, session.id, cookieOptions(session.expiresAt));
};

router.post('/admin-login', rateLimit({ windowMs: 15 * 60_000, max: 10, skipSuccessful: true }), (req, res) => {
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
    desktop: isDesktop(), cloud: isCloud, accounts: source === 'accounts',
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
  if (!isCloud || expected.length < 16 || given.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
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
