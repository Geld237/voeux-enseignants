import { getSession, SESSION_COOKIE } from '../lib/sessions.js';
import { isDesktop } from '../lib/settings.js';
import { isLocal } from '../lib/local.js';

/** Vérifie la session de l'équipe programme (logiciel installé : uniquement depuis ce poste). */
export function requireAdmin(req, res, next) {
  if (isDesktop() && !isLocal(req)) return res.status(403).json({ error: 'local_only_admin' });
  const session = getSession(req.cookies?.[SESSION_COOKIE]);
  if (!session || session.role !== 'admin') return res.status(401).json({ error: 'not_authenticated' });
  next();
}
