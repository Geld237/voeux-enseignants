/** Ordinateur-serveur : échanges avec les postes reliés (code de liaison dans l'en-tête Authorization). */
import { Router } from 'express';
import { netRole } from '../lib/settings.js';
import { dataVersion } from '../lib/changes.js';
import { exportForPoste, posteOfToken, replayOps } from '../lib/sync.js';

const router = Router();

router.use((req, res, next) => {
  if (netRole() !== 'serveur') return res.status(404).json({ error: 'not_found' });
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const poste = posteOfToken(token);
  if (!poste) return res.status(401).json({ error: 'bad_token', message: 'Code de liaison inconnu ou retiré.' });
  req.poste = poste;
  next();
});

router.get('/ping', (req, res) => res.json({ ok: true, version: process.env.APP_VERSION || null, dataVersion: dataVersion(), poste: req.poste.name, account: req.poste.email }));
router.get('/export', (_req, res) => res.json(exportForPoste()));
router.post('/replay', async (req, res) => {
  const ops = Array.isArray(req.body?.ops) ? req.body.ops : [];
  const poste = { ...req.poste, name: String(req.body?.poste || req.poste.name).slice(0, 60) };
  res.json(await replayOps(ops.filter((o) => o && typeof o.path === 'string' && o.path.startsWith('/api/admin/')), poste));
});

export default router;
