/**
 * Réglages de l'application.
 * Ordre de priorité : valeur enregistrée dans l'onglet « Réglages » (table settings)
 * → variable d'environnement (.env) → valeur par défaut.
 */
import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { db, projectRoot, isCloud } from '../db/connection.js';

const ENV = {
  appUrl: 'APP_URL',
  smtpHost: 'SMTP_HOST',
  smtpPort: 'SMTP_PORT',
  smtpUser: 'SMTP_USER',
  smtpPass: 'SMTP_PASS',
  mailFrom: 'MAIL_FROM',
  brevoKey: 'BREVO_API_KEY',
};

export const isDesktop = () => process.env.APP_MODE === 'desktop';

export function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (row && row.value !== null && row.value !== '') return row.value;
  return ENV[key] ? process.env[ENV[key]] || null : null;
}

export function setSetting(key, value) {
  if (value === null || value === undefined || value === '') db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  else db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

/**
 * E-mail configuré = une clé Brevo (service d'envoi français, gratuit jusqu'à 300 e-mails par jour,
 * seul moyen d'envoyer depuis l'espace en ligne) ou un serveur SMTP (logiciel de bureau).
 * Sinon les messages restent dans la boîte d'envoi.
 */
export const mailProvider = () => (getSetting('brevoKey') ? 'brevo' : !isCloud && getSetting('smtpHost') ? 'smtp' : null);
export const mailConfigured = () => Boolean(mailProvider());

/**
 * Mode démonstration : version web sans e-mail ni mot de passe réel (données fictives, boîte de démo,
 * mot de passe « demo »). Désactivé dès qu'un vrai mot de passe existe (ADMIN_PASSWORD ou mot de passe
 * créé dans l'application), en version bureau, ou explicitement avec DEMO_MODE=false.
 */
export const demoMode = () =>
  process.env.DEMO_MODE !== 'false' && !isCloud && !isDesktop() && !mailConfigured() && !process.env.ADMIN_PASSWORD && !getSetting('passwordHash') && !accountsExist();

/** Des comptes individuels (e-mail + mot de passe) existent : ils remplacent le mot de passe unique. */
export const accountsExist = () => Boolean(db.prepare('SELECT 1 FROM users WHERE password_hash IS NOT NULL LIMIT 1').get());

/** Adresse à laquelle les enseignants ouvrent leur lien. */
export function appUrl() {
  const saved = getSetting('appUrl');
  if (saved) return saved.replace(/\/$/, '');
  if (isCloud) return (process.env.PUBLIC_URL || '').replace(/\/$/, '');
  if (isDesktop()) {
    const ip = lanAddresses()[0];
    return `http://${ip || 'localhost'}:${process.env.PORT || 4310}`;
  }
  // Version web : si l'interface est construite (client/dist), le serveur la sert lui-même sur son port ;
  // sinon on est en développement et l'interface tourne sur Vite (5173).
  if (fs.existsSync(path.join(projectRoot, 'client', 'dist', 'index.html'))) {
    return `http://${lanAddresses()[0] || 'localhost'}:${process.env.PORT || 3001}`;
  }
  return 'http://localhost:5173';
}

/** Adresses IPv4 du poste sur le réseau local (pour que les enseignants puissent se connecter). */
export function lanAddresses() {
  if (isCloud) return [];
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

/* ---------- mot de passe de l'espace équipe programme ---------- */

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

function verifyHash(password, stored) {
  const [, salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(String(password), salt, 32);
  return crypto.timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}

/** 'hash' | 'env' | 'demo' | null (aucun mot de passe : à créer au premier lancement). */
export function passwordSource() {
  if (accountsExist()) return 'accounts';
  if (getSetting('passwordHash')) return 'hash';
  if (process.env.ADMIN_PASSWORD) return 'env';
  if (demoMode()) return 'demo';
  return null;
}

export function checkPassword(password) {
  const src = passwordSource();
  const given = String(password ?? '');
  const eq = (a, b) => {
    const x = crypto.createHash('sha256').update(a).digest();
    const y = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(x, y);
  };
  if (src === 'hash') return verifyHash(given, getSetting('passwordHash'));
  if (src === 'env') return eq(given, process.env.ADMIN_PASSWORD);
  if (src === 'demo') return eq(given, 'demo');
  return false;
}
