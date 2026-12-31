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
import { appUrl, getSetting, setSetting, lanAddresses, isDesktop, localOnly, netRole, passwordSource, checkPassword, hashPassword, demoMode } from '../../lib/settings.js';
import { listConflicts, posteStatus, readNetConfig } from '../../lib/sync.js';
import { folderStatus } from '../../lib/folderSync.js';
import { conflict, parse, str } from './common.js';
import { OWNER_RECOVERY, mailView, sendMail } from '../../lib/mail.js';
import * as U from '../../lib/users.js';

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
    mail: isCloud ? null : mailView(),
    ownerRecovery: isCloud ? null : OWNER_RECOVERY,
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
router.get('/changes', (_req, res) => {
  const role = netRole();
  res.json({
    ...lastChange(),
    ...(isDesktop() ? { unsent: handoffStatus().unsent } : {}),
    ...(role === 'poste' && { net: { role, ...posteStatus() } }),
    ...(role === 'serveur' && { net: { role, conflicts: listConflicts().length } }),
    ...(role === 'dossier' && { net: { role, ...folderStatus(readNetConfig().folder), conflicts: listConflicts().length } }),
  });
});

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

/* ---------- e-mail de récupération du mot de passe (serveur d'envoi de l'université) ---------- */

const email = z.string().trim().max(254).refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Adresse e-mail invalide');
const mailSchema = z.object({
  smtpHost: z.string().trim().max(200).refine((v) => !v || /^[a-z0-9.-]+$/i.test(v), 'Adresse du serveur invalide (ex. smtp.univ.fr)'),
  smtpPort: z.string().trim().refine((v) => !v || (/^\d{1,5}$/.test(v) && Number(v) > 0 && Number(v) < 65536), 'Port invalide (souvent 587 ou 465)'),
  smtpSecurity: z.enum(['starttls', 'ssl', 'none']),
  smtpUser: z.string().trim().max(254),
  smtpPass: z.string().max(500).optional(),
  mailFrom: z.string().trim().max(254),
  recoveryEmail: email.optional(),
});

router.put('/settings/mail', (req, res) => {
  if (isCloud) return res.status(404).json({ error: 'not_found' });
  const d = parse(mailSchema, req.body, res);
  if (!d) return;
  if (d.smtpHost && !d.mailFrom && !d.smtpUser) return res.status(422).json({ error: 'validation', message: 'Indiquez l’adresse d’expédition.' });
  for (const k of ['smtpHost', 'smtpPort', 'smtpSecurity', 'smtpUser', 'mailFrom']) setSetting(k, d[k]);
  if (d.smtpPass !== undefined && d.smtpPass !== '') setSetting('smtpPass', d.smtpPass);
  if (!d.smtpHost) setSetting('smtpPass', ''); // envoi désactivé : le mot de passe du serveur est effacé
  if (d.recoveryEmail !== undefined) setSetting('recoveryEmail', d.recoveryEmail.toLowerCase());
  res.json(settingsView());
});

router.post('/settings/mail/test', async (req, res) => {
  if (isCloud) return res.status(404).json({ error: 'not_found' });
  const me = U.userOfSession(req.cookies?.sid);
  const to = String(req.body?.to || me?.email || getSetting('recoveryEmail') || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return res.status(422).json({ error: 'validation', message: 'Indiquez l’adresse à laquelle envoyer le message de test.' });
  try {
    await sendMail({ to, subject: 'Vœux enseignants — message de test', text: 'Ce message confirme que le logiciel « Vœux enseignants » peut envoyer le code « Mot de passe oublié ».' });
  } catch (e) {
    return res.status(502).json({ error: 'mail_failed', message: e.message });
  }
  res.json({ ok: true, to });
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
