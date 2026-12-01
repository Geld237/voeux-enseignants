/**
 * Outils du mode démo.
 *   GET  /api/demo/status   GET /api/demo/messages (invitations préparées)   POST /api/demo/reset
 */
import { Router } from 'express';
import { db } from '../db/connection.js';
import { demoMode, isDesktop } from '../lib/settings.js';
import { getCurrentCampaign } from '../lib/responses.js';
import { prepareMessages } from '../lib/messages.js';
import { reset, seed } from '../db/seed.js';

const router = Router();
router.get('/status', (_req, res) => res.json({ demo: demoMode(), desktop: isDesktop() }));
router.use((_req, res, next) => (demoMode() ? next() : res.status(404).json({ error: 'not_found' })));

router.get('/messages', (_req, res) => {
  const campaign = getCurrentCampaign();
  if (!campaign) return res.status(404).json({ error: 'no_campaign' });
  const ids = db.prepare('SELECT id FROM teachers').all().map((t) => t.id);
  res.json({ messages: prepareMessages(campaign, 'invitation', ids) });
});

router.post('/reset', (_req, res) => {
  reset();
  seed();
  res.json({ ok: true });
});

export default router;
