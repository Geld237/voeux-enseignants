/**
 * Sauvegarde automatique dans un dossier choisi (par ex. un dossier Google Drive synchronisé
 * par « Google Drive pour ordinateur ») : à l'ouverture du logiciel, toutes les 2 heures s'il reste ouvert,
 * à la fermeture, et à la demande. Les 30 dernières copies sont gardées.
 *
 * Copie cohérente de la base SQLite (VACUUM INTO) : elle s'ouvre telle quelle pour une restauration.
 */
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db/connection.js';
import { getSetting, isDesktop, setSetting } from './settings.js';

const KEEP = 30;
const PREFIX = 'voeux-sauvegarde-';

/**
 * Dossier des sauvegardes : celui choisi dans Réglages ; sinon, logiciel installé, le dossier « sauvegardes »
 * à côté de la base (sur cet ordinateur).
 */
export const defaultBackupDir = () => (isDesktop() && process.env.DB_PATH ? path.join(path.dirname(process.env.DB_PATH), 'sauvegardes') : '');
export const backupDir = () => getSetting('backupDir') || defaultBackupDir();

/** Vérifie qu'un dossier existe et qu'on peut y écrire. Renvoie un message d'erreur ou null. */
export function checkDir(dir) {
  if (!dir || !path.isAbsolute(dir)) return 'Indiquez le chemin complet du dossier (par ex. G:\\Mon Drive\\VO-Auto).';
  try {
    if (dir === defaultBackupDir()) fs.mkdirSync(dir, { recursive: true });
    if (!fs.statSync(dir).isDirectory()) return 'Ce chemin n’est pas un dossier.';
    const probe = path.join(dir, `.test-ecriture-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
    return null;
  } catch {
    return 'Dossier introuvable ou en lecture seule. Vérifiez que Google Drive pour ordinateur est lancé et que le dossier est synchronisé.';
  }
}

/** Fait une sauvegarde maintenant. Renvoie { ok, file?, error? } et la mémorise pour l'onglet Réglages. */
export function backupNow(reason = 'manuelle') {
  const dir = backupDir();
  if (!dir) return { ok: false, error: 'Aucun dossier de sauvegarde choisi.' };
  const bad = checkDir(dir);
  if (bad) {
    setSetting('backupLast', JSON.stringify({ at: new Date().toISOString(), ok: false, error: bad, reason }));
    return { ok: false, error: bad };
  }
  const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', 'h');
  const file = path.join(dir, `${PREFIX}${stamp}.db`);
  const tmp = `${file}.partiel`;
  try {
    fs.rmSync(tmp, { force: true });
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    // Renommage en fin d'écriture : Google Drive ne synchronise jamais une copie à moitié écrite.
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    setSetting('backupLast', JSON.stringify({ at: new Date().toISOString(), ok: false, error: e.message, reason }));
    return { ok: false, error: `Sauvegarde impossible : ${e.message}` };
  }
  const old = fs.readdirSync(dir).filter((f) => f.startsWith(PREFIX) && f.endsWith('.db')).sort();
  for (const f of old.slice(0, Math.max(0, old.length - KEEP))) fs.rmSync(path.join(dir, f), { force: true });
  setSetting('backupLast', JSON.stringify({ at: new Date().toISOString(), ok: true, file: path.basename(file), reason }));
  return { ok: true, file: path.basename(file) };
}

export function lastBackup() {
  try {
    return JSON.parse(getSetting('backupLast') || 'null');
  } catch {
    return null;
  }
}

/** Liste des sauvegardes présentes dans le dossier (les plus récentes d'abord). */
export function listBackups() {
  const dir = backupDir();
  if (!dir || checkDir(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.startsWith(PREFIX) && f.endsWith('.db'))
    .sort()
    .reverse()
    .map((f) => ({ name: f, size: fs.statSync(path.join(dir, f)).size }));
}

let timer = null;
/** Sauvegarde à l'ouverture puis toutes les 2 heures. */
export function startAutoBackup() {
  if (backupDir()) backupNow('ouverture');
  clearInterval(timer);
  timer = setInterval(() => backupDir() && backupNow('automatique'), 2 * 60 * 60 * 1000);
  timer.unref?.();
}
