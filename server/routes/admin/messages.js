/**
 * Messages préparés (onglet Messages) : l'application rédige, l'équipe copie et envoie depuis sa messagerie.
 *   GET  /api/admin/messages            situations, enseignants concernés, signature
 *   POST /api/admin/messages/prepare    { kind, ids, grouped } → messages complets (destinataires, objet, texte, lien)
 *   PUT  /api/admin/messages/signature  { signature }
 *   PUT  /api/admin/messages/templates/:key  { subject, body }   modèle corrigé et enregistré par l'équipe
 *   DELETE /api/admin/messages/templates/:key                    retour au texte d'origine
 */
import { Router } from 'express';
import { z } from 'zod';
import { setSetting } from '../../lib/settings.js';
import { audience, prepareMessages, signature, templatesView, DEFAULT_TEMPLATES, MESSAGE_KINDS } from '../../lib/messages.js';
import { campaignOf, parse } from './common.js';

const router = Router();

router.get('/messages', (_req, res) => {
  const c = campaignOf();
  res.json({ ...audience(c), signature: signature(), templates: templatesView(), campaign: { label: c.label, closesAt: c.closesAt } });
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

const templateSchema = z.object({ subject: z.string().trim().min(1, 'Objet obligatoire').max(300), body: z.string().trim().min(1, 'Texte obligatoire').max(10000) });
const knownKey = (req, res) => {
  if (Object.prototype.hasOwnProperty.call(DEFAULT_TEMPLATES, req.params.key)) return true;
  res.status(404).json({ error: 'not_found', message: 'Modèle inconnu.' });
  return false;
};
router.put('/messages/templates/:key', (req, res) => {
  if (!knownKey(req, res)) return;
  const b = parse(templateSchema, req.body, res);
  if (!b) return;
  setSetting(`modele:${req.params.key}`, JSON.stringify(b));
  res.json({ templates: templatesView() });
});
router.delete('/messages/templates/:key', (req, res) => {
  if (!knownKey(req, res)) return;
  setSetting(`modele:${req.params.key}`, null);
  res.json({ templates: templatesView() });
});

export default router;
