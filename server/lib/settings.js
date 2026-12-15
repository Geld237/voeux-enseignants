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
};

export const isDesktop = () => process.env.APP_MODE === 'desktop';
/**
 * Logiciel installé, données sur cet ordinateur uniquement (RGPD) : le serveur n'écoute que ce poste (127.0.0.1),
 * les enseignants remplissent la fiche Excel (pas de lien), l'équipe se passe la base par fichier.
 * VOEUX_RESEAU=1 rouvre l'accès depuis le réseau local (ancien fonctionnement).
 */
export const localOnly = () => isDesktop() && process.env.VOEUX_RESEAU !== '1' && netRole() !== 'serveur';
/**
 * Travail à deux en réseau (logiciel installé) : « seul » (par défaut, fichier « passer la main »), « serveur » (cet
 * ordinateur garde la base et l'équipe s'y connecte par adresse e-mail depuis le réseau de l'université) ou « poste »
 * (cet ordinateur travaille sur le serveur quand il est joignable, sinon sur sa copie, et lui envoie ses changements).
 */
export const netRole = () => (isDesktop() ? process.env.VOEUX_ROLE || 'seul' : 'seul');
/** Serveur : l'espace équipe s'ouvre aussi depuis le réseau, seulement avec un compte (adresse e-mail). */
export const lanAdmin = () => netRole() === 'serveur' && accountsExist();
/** Nom de ce poste (« Ordinateur de … ») : signe les fichiers « passer la main ». */
export const posteName = () => getSetting('posteName') || os.userInfo().username || 'cet ordinateur';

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
 * Mode démonstration : version web sans mot de passe réel (données fictives, boîte de démo,
 * mot de passe « demo »). Désactivé dès qu'un vrai mot de passe existe (ADMIN_PASSWORD ou mot de passe
 * créé dans l'application), en version bureau, ou explicitement avec DEMO_MODE=false.
 */
export const demoMode = () =>
  process.env.DEMO_MODE !== 'false' && !isCloud && !isDesktop() && !process.env.ADMIN_PASSWORD && !getSetting('passwordHash') && !accountsExist();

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
