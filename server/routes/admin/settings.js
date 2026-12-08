/** Réglages, sauvegarde, version des données (travail à plusieurs). */
import { runHealthChecks } from '../../lib/health.js';
import { clearIssues, recentIssues } from '../../lib/errors.js';
import { Router } from 'express';
import { z } from 'zod';
import { db, projectRoot, dbPath, isCloud } from '../../db/connection.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { tokenTtlDays } from '../../lib/tokens.js';
import * as B from '../../lib/backup.js';
import { handoffStatus, lastChange } from '../../lib/changes.js';
import { appUrl, getSetting, setSetting, lanAddresses, isDesktop, localOnly, passwordSource, checkPassword, hashPassword, demoMode } from '../../lib/settings.js';
import { conflict, parse, str } from './common.js';

const router = Router();

/** Diagnostic (Réglages) : état de chaque écran + journal des erreurs récentes. */
router.get('/health', (_req, res) => res.json({ ...runHealthChecks(), issues: recentIssues(50) }));
router.delete('/health/issues', (_req, res) => {
  clearIssues();
  res.json({ ...runHealthChecks(), issues: [] });
});

/* ---------- réglages ---------- */

export const version = () => (isCloud ? process.env.APP_VERSION || '' : JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')).version);
const port = () => Number(process.env.PORT || (isDesktop() ? 4310 : 3001));

function settingsView() {
  return {
    version: version(),
    desktop: isDesktop(),
    localOnly: localOnly(),
    cloud: isCloud,
    accounts: passwordSource() === 'accounts',
    appUrl: appUrl(),
    appUrlSaved: getSetting('appUrl') || '',
    lanUrls: lanAddresses().map((ip) => `http://${ip}:${port()}`),
    demo: demoMode(),
    passwordSource: passwordSource(),
    tokenTtlDays: tokenTtlDays(),
    backupDir: B.backupDir(),
    backupLast: B.lastBackup(),
    backups: isDesktop() ? B.listBackups().slice(0, 10) : [],
  };
}

router.get('/settings', (_req, res) => res.json(settingsView()));

const settingsSchema = z.object({
  appUrl: z.string().trim().max(200).refine((v) => !v || /^https?:\/\/[^\s/]+(:\d+)?\/?$/.test(v), 'Adresse attendue : http://192.168.1.20:4310').optional(),
  tokenTtlDays: z.string().regex(/^\d{1,3}$/, 'Nombre de jours invalide').refine((v) => Number(v) >= 1 && Number(v) <= 365, 'Entre 1 et 365 jours').optional(),
});

router.put('/settings', (req, res) => {
  const d = parse(settingsSchema, req.body, res);
  if (!d) return;
  for (const [k, v] of Object.entries(d)) if (v !== undefined) setSetting(k, k === 'appUrl' ? v.replace(/\/$/, '') : v);
  res.json(settingsView());
});

/* ---------- travail à plusieurs ---------- */

// Logiciel installé : nombre de modifications pas encore envoyées (« passer la main »), affiché dans la barre.
router.get('/changes', (_req, res) => res.json({ ...lastChange(), ...(isDesktop() ? { unsent: handoffStatus().unsent } : {}) }));

/* ---------- sauvegarde (logiciel de bureau seulement : on écrit sur le disque de ce poste) ---------- */

router.put('/settings/backup', (req, res) => {
  if (!isDesktop()) return res.status(403).json({ error: 'forbidden', message: 'Disponible dans le logiciel de bureau.' });
  const dir = String(req.body?.dir || '').trim();
  if (dir) {
    const bad = B.checkDir(dir);
    if (bad) return res.status(422).json({ error: 'invalid', message: bad });
  }
  setSetting('backupDir', dir);
  const r = dir ? B.backupNow('premier enregistrement') : { ok: true };
  if (!r.ok) return res.status(422).json({ error: 'invalid', message: r.error });
  res.json(settingsView());
});
router.post('/settings/backup/now', (_req, res) => {
  if (!isDesktop()) return res.status(403).json({ error: 'forbidden', message: 'Disponible dans le logiciel de bureau.' });
  const r = B.backupNow('manuelle');
  if (!r.ok) return res.status(422).json({ error: 'invalid', message: r.error });
  res.json(settingsView());
});
/** Restauration : programmée pour le prochain démarrage (le logiciel redémarre aussitôt). */
router.post('/settings/backup/restore', (req, res) => {
  if (!isDesktop()) return res.status(403).json({ error: 'forbidden', message: 'Disponible dans le logiciel de bureau.' });
  const name = String(req.body?.name || '');
  if (!B.listBackups().some((b) => b.name === name)) return res.status(404).json({ error: 'not_found', message: 'Sauvegarde introuvable.' });
  fs.writeFileSync(`${dbPath}.restaurer`, path.join(B.backupDir(), name));
  res.json({ ok: true });
});

router.put('/password', (req, res) => {
  const next = String(req.body?.next || '');
  if (passwordSource() && !checkPassword(req.body?.current)) return res.status(401).json({ error: 'bad_password', message: 'Mot de passe actuel incorrect.' });
  if (next.length < 8) return res.status(422).json({ error: 'validation', message: 'Le nouveau mot de passe doit contenir au moins 8 caractères.' });
  setSetting('passwordHash', hashPassword(next));
  const mine = req.cookies?.sid ? crypto.createHash('sha256').update(String(req.cookies.sid)).digest('hex') : '';
  db.prepare("DELETE FROM sessions WHERE role = 'admin' AND id_hash <> ?").run(mine);
  res.json(settingsView());
});

export default router;
