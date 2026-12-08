/**
 * Numéro de version des données, pour le travail à plusieurs : chaque écriture l'augmente, chaque réponse
 * l'indique (en-tête X-Data-Version) et les écrans ouverts chez un collègue se rechargent quand il change.
 *
 * Gardé dans la base (et non en mémoire) : il survit aux redémarrages de l'espace en ligne et aux mises à jour.
 * Un compteur en mémoire repartait de 1 après un redémarrage, et les écrans déjà ouverts (qui avaient vu un
 * numéro plus grand) ne voyaient plus les modifications du collègue.
 */
import { db, nowIso } from '../db/connection.js';

export function dataVersion() {
  const r = db.prepare("SELECT value FROM settings WHERE key = 'data:version'").get();
  return Number(r?.value) || 1;
}

/** Dernière modification : numéro, qui (nom du compte), quand. */
export function lastChange() {
  const r = db.prepare("SELECT value FROM settings WHERE key = 'data:last-change'").get();
  try { return { version: dataVersion(), ...(r ? JSON.parse(r.value) : {}) }; } catch { return { version: dataVersion() }; }
}

export function bump(by = '', path = '') {
  db.prepare("INSERT INTO settings (key, value) VALUES ('data:version', '2') ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('data:last-change', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify({ by, at: nowIso(), path }));
  return dataVersion();
}

/**
 * Passer la main (logiciel installé, une base par ordinateur) : dernier fichier envoyé ou reçu, et nombre de
 * modifications faites ici depuis. Si ce nombre n'est pas nul, importer un fichier les effacerait.
 */
export function handoffStatus() {
  const r = db.prepare("SELECT value FROM settings WHERE key = 'handoff:last'").get();
  let last = null;
  try { last = r ? JSON.parse(r.value) : null; } catch { last = null; }
  const version = dataVersion();
  const hasData = Boolean(db.prepare('SELECT 1 FROM teachers LIMIT 1').get() || db.prepare('SELECT 1 FROM assignments LIMIT 1').get());
  const unsent = last ? Math.max(0, version - last.version) : hasData ? version : 0;
  return { last, unsent, version, lastChange: lastChange() };
}

export function markHandoff(info) {
  db.prepare("INSERT INTO settings (key, value) VALUES ('handoff:last', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify({ ...info, version: dataVersion(), at: nowIso() }));
}
