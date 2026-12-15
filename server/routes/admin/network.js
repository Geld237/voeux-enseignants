/** Réglages › Travail à deux en réseau : rôle de cet ordinateur, postes reliés, conflits, état de la liaison. */
import { Router } from 'express';
import { isDesktop, lanAddresses, netRole, accountsExist } from '../../lib/settings.js';
import { isLocal } from '../../lib/local.js';
import * as U from '../../lib/users.js';
import {
  createPoste, listConflicts, listPostes, normServerUrl, pingServer, posteStatus, readNetConfig, removePoste, resolveConflict, syncWithServer, writeNetConfig,
} from '../../lib/sync.js';

const router = Router();
const localOnlyRoute = (req, res, next) => (isDesktop() && isLocal(req) ? next() : res.status(403).json({ error: 'local_only', message: 'À faire sur l’ordinateur concerné.' }));

router.get('/network', (_req, res) => {
  if (!isDesktop()) return res.json({ available: false });
  const role = netRole();
  const port = Number(process.env.PORT || 4310);
  res.json({
    available: true,
    role,
    configured: readNetConfig().role || 'seul',
    accounts: accountsExist(),
    ...(role === 'serveur' && {
      addresses: lanAddresses().map((a) => `http://${a}:${port}`),
      postes: listPostes(),
      conflicts: listConflicts(),
      users: U.listUsers().filter((u) => u.active),
    }),
    ...(role === 'poste' && { poste: posteStatus() }),
  });
});

/** Change le rôle de cet ordinateur (pris en compte au redémarrage du logiciel). */
router.put('/network/role', localOnlyRoute, async (req, res) => {
  const role = String(req.body?.role || '');
  if (!['seul', 'serveur', 'poste'].includes(role)) return res.status(422).json({ error: 'invalid', message: 'Rôle inconnu.' });
  if (role === 'serveur' && !accountsExist()) {
    return res.status(422).json({ error: 'no_accounts', message: 'Créez d’abord les comptes de l’équipe (adresse e-mail) dans Réglages › Comptes : on se connecte au serveur avec eux.' });
  }
  const cfg = { role };
  if (role === 'poste') {
    let url;
    try { url = normServerUrl(req.body?.serverUrl); } catch { url = ''; }
    const token = String(req.body?.token || '').trim();
    if (!url || !token) return res.status(422).json({ error: 'invalid', message: 'Indiquez l’adresse du serveur et le code de liaison.' });
    const ping = await pingServer(url, token, 5000);
    if (!ping.ok) return res.status(422).json({ error: 'unreachable', message: `${ping.error} Vérifiez l’adresse (${url}), le code, et que l’ordinateur-serveur est allumé sur le même réseau.` });
    Object.assign(cfg, { serverUrl: url, token });
  }
  writeNetConfig(cfg);
  res.json({ ok: true, role, restart: true });
});

/* Serveur : postes reliés et conflits */
router.post('/network/postes', localOnlyRoute, (req, res) => {
  if (netRole() !== 'serveur') return res.status(409).json({ error: 'not_server', message: 'Cet ordinateur n’est pas le serveur.' });
  const user = U.listUsers().find((u) => u.id === Number(req.body?.userId) && u.active);
  if (!user) return res.status(422).json({ error: 'invalid', message: 'Choisissez le compte de la personne qui utilisera ce poste.' });
  const token = createPoste(user.id, String(req.body?.name || `Ordinateur de ${user.name || user.email}`));
  res.json({ token, postes: listPostes() });
});
router.delete('/network/postes/:id', localOnlyRoute, (req, res) => {
  removePoste(Number(req.params.id));
  res.json({ postes: listPostes() });
});
router.post('/network/conflicts/:id/:action', async (req, res) => {
  const action = req.params.action === 'apply' ? 'apply' : req.params.action === 'ignore' ? 'ignore' : null;
  if (!action) return res.status(404).json({ error: 'not_found' });
  try {
    await resolveConflict(Number(req.params.id), action);
  } catch (e) {
    return res.status(422).json({ error: 'refused', message: e.message, conflicts: listConflicts() });
  }
  res.json({ conflicts: listConflicts() });
});

/* Poste : synchroniser maintenant */
router.post('/network/sync', localOnlyRoute, async (_req, res) => {
  if (netRole() !== 'poste') return res.status(409).json({ error: 'not_poste', message: 'Ce poste n’est pas relié à un serveur.' });
  try {
    const r = await syncWithServer();
    res.json({ ok: true, ...r, poste: posteStatus() });
  } catch (e) {
    res.status(502).json({ error: 'sync_failed', message: e.message, poste: posteStatus() });
  }
});

export default router;
