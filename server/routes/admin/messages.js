/**
 * Messages préparés (onglet Messages) : l'application rédige, l'équipe copie et envoie depuis sa messagerie.
 *   GET  /api/admin/messages            situations, enseignants concernés, signature
 *   POST /api/admin/messages/prepare    { kind, ids, grouped } → messages complets (destinataires, objet, texte, lien)
 *   PUT  /api/admin/messages/signature  { signature }
 */
import { Router } from 'express';
import { z } from 'zod';
import { setSetting } from '../../lib/settings.js';
import { audience, prepareMessages, signature, MESSAGE_KINDS } from '../../lib/messages.js';
import { campaignOf, parse } from './common.js';

const router = Router();

router.get('/messages', (_req, res) => {
  const c = campaignOf();
  res.json({ ...audience(c), signature: signature(), campaign: { label: c.label, closesAt: c.closesAt } });
});

const prepareSchema = z.object({
  kind: z.enum(Object.keys(MESSAGE_KINDS)),
  ids: z.array(z.number().int()).max(1000),
  grouped: z.boolean().optional(),
});

router.post('/messages/prepare', (req, res) => {
  const b = parse(prepareSchema, req.body, res);
  if (!b) return;
  res.json({ messages: prepareMessages(campaignOf(), b.kind, b.ids, Boolean(b.grouped)) });
});

router.put('/messages/signature', (req, res) => {
  const b = parse(z.object({ signature: z.string().trim().max(500) }), req.body, res);
  if (!b) return;
  setSetting('signature', b.signature || null);
  res.json({ signature: signature() });
});

export default router;
