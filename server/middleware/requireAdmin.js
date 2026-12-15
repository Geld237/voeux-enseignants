import { cookieOptions, getSession, SESSION_COOKIE, touchSession } from '../lib/sessions.js';
import { isDesktop, lanAdmin } from '../lib/settings.js';
import { isLocal } from '../lib/local.js';

/**
 * Vérifie la session de l'équipe programme. Logiciel installé : uniquement depuis ce poste, sauf ordinateur-serveur
 * (connexion depuis le réseau avec un compte e-mail).
 */
export function requireAdmin(req, res, next) {
  if (isDesktop() && !isLocal(req) && !lanAdmin()) return res.status(403).json({ error: 'local_only_admin' });
  const session = getSession(req.cookies?.[SESSION_COOKIE]);
  if (!session || session.role !== 'admin') return res.status(401).json({ error: 'not_authenticated', message: 'Session expirée : reconnectez-vous, puis relancez l’opération.' });
  const renewed = touchSession(session);
  if (renewed) res.cookie(SESSION_COOKIE, req.cookies[SESSION_COOKIE], cookieOptions(renewed));
  next();
}
