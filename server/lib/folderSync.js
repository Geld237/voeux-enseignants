/**
 * Travail à plusieurs par un dossier partagé (Google Drive, OneDrive, Dropbox… synchronisé sur chaque ordinateur).
 * Pour travailler à deux quand on n'est pas sur le même réseau (l'un chez lui, l'autre à l'IUT) : aucun ordinateur
 * n'a besoin de joindre l'autre, c'est le service de stockage qui fait circuler les fichiers.
 *
 * Le dossier contient des états complets des données : `etat-<numéro>-<poste>.json`. Le plus grand numéro est l'état
 * à jour (à égalité, l'ordre des noms de poste départage). Chaque état note, pour chaque poste, la dernière de ses
 * modifications qu'il contient (`applied`).
 *
 * Toutes les 20 s (et sur le bouton « Mettre à jour maintenant ») :
 *  1. les modifications de ce poste déjà contenues dans l'état à jour sont retirées de la file d'attente ;
 *  2. si l'état à jour vient d'un autre poste : il remplace les données de ce poste, puis les modifications de ce poste
 *     pas encore partagées y sont rejouées (une fiche modifiée des deux côtés est mise de côté : « conflit ») ;
 *  3. s'il reste des modifications de ce poste : un nouvel état est écrit dans le dossier (numéro suivant).
 * Deux postes qui écrivent en même temps le même numéro : le perdant voit l'état de l'autre au tour suivant et y
 * rejoue ses modifications. Rien n'est perdu, rien n'est appliqué deux fois.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, nowIso } from '../db/connection.js';
import { bump } from './changes.js';
import { getSetting, posteName, setSetting } from './settings.js';
import { exportTables, replaceAllData, safetyCopy } from '../routes/admin/data.js';
import { replayOps } from './sync.js';

const FILE_RE = /^etat-(\d{6,})-([a-z0-9]{6,16})\.json$/;
const KEEP = 12; // états gardés dans le dossier

/** Identifiant de ce poste (stable, non transféré avec les données). */
export function folderPosteId() {
  let id = getSetting('dossier:id');
  if (!id) {
    id = crypto.randomBytes(5).toString('hex');
    setSetting('dossier:id', id);
  }
  return id;
}

/** États présents dans le dossier, du plus récent au plus ancien. */
export function listStates(folder) {
  let names = [];
  try { names = fs.readdirSync(folder); } catch (e) { throw new Error(`Dossier partagé inaccessible (${folder}) : ${e.code || e.message}`); }
  return names.map((n) => { const m = n.match(FILE_RE); return m ? { name: n, seq: Number(m[1]), poste: m[2] } : null; })
    .filter(Boolean)
    .sort((a, b) => b.seq - a.seq || (a.poste < b.poste ? -1 : a.poste > b.poste ? 1 : 0));
}

function readState(folder, name) {
  const raw = fs.readFileSync(path.join(folder, name), 'utf8');
  const s = JSON.parse(raw);
  if (s?.format !== 'voeux-enseignants' || !s.tables) throw new Error(`État illisible : ${name}`);
  return s;
}

function writeState(folder, seq, applied) {
  const me = folderPosteId();
  const name = `etat-${String(seq).padStart(6, '0')}-${me}.json`;
  const body = JSON.stringify({ format: 'voeux-enseignants', version: 1, seq, poste: me, posteName: posteName(), at: nowIso(), applied, tables: exportTables() });
  const tmp = path.join(folder, `.${name}.tmp`);
  fs.writeFileSync(tmp, body);
  fs.renameSync(tmp, path.join(folder, name)); // fichier complet d'un coup : le service de stockage ne voit pas d'état à moitié écrit
  return name;
}

function prune(folder, states) {
  for (const s of states.slice(KEEP)) {
    try { fs.unlinkSync(path.join(folder, s.name)); } catch { /* déjà retiré (autre poste) */ }
  }
}

const pending = (after) => db.prepare('SELECT * FROM _sync_outbox WHERE id > ? ORDER BY id').all(after);

let running = null;
/**
 * Un tour de synchronisation avec le dossier partagé. Renvoie { received, sent, conflicts, state }.
 * received : un état d'un collègue a été chargé ; sent : un nouvel état a été écrit.
 */
export function folderSync(folder) {
  if (running) return running;
  running = (async () => {
    if (!folder) throw new Error('Choisissez le dossier partagé.');
    if (!fs.existsSync(folder)) throw new Error(`Dossier partagé introuvable : ${folder}. Vérifiez que Google Drive (ou OneDrive) est lancé et synchronisé sur cet ordinateur.`);
    const me = folderPosteId();
    const base = getSetting('dossier:base') || ''; // dernier état chargé ou écrit ici
    const states = listStates(folder);
    const head = states[0] || null;
    let applied = {};
    let received = false;
    let conflicts = 0;
    let sent = false;
    let headState = null;
    if (head) {
      headState = readState(folder, head.name);
      applied = headState.applied || {};
      // mes modifications déjà contenues dans l'état à jour : plus à envoyer
      db.prepare('DELETE FROM _sync_outbox WHERE id <= ?').run(Number(applied[me]) || 0);
    }
    let ops = pending(0);
    // déjà écrites dans mon dernier état, qui est encore l'état à jour : rien à renvoyer
    if (head && head.name === base && head.poste === me) ops = ops.filter((o) => o.id > (Number(getSetting('dossier:sent')) || 0));
    // « mettre mes données dans le dossier » (choisi en reliant ce poste) : on n'importe pas l'état du dossier
    const push = getSetting('dossier:push') === '1';
    if (push) { setSetting('dossier:push', ''); setSetting('dossier:base', head?.name || ''); }
    if (head && head.name !== base && !push) {
      if (!base) { try { safetyCopy(); } catch { /* premier passage : copie de sécurité si possible */ } }
      // état écrit par un collègue (ou plus récent que le mien) : il remplace les données d'ici
      if (ops.length) { try { safetyCopy(); } catch { /* la copie de sécurité n'empêche pas la mise à jour */ } }
      replaceAllData(headState);
      setSetting('dossier:base', head.name);
      received = true;
      if (ops.length) {
        // mes modifications pas encore partagées, rejouées sur l'état du collègue
        const r = await replayOps(ops, { name: posteName(), user_id: null }, { replay: 'dossier' });
        conflicts = r.conflicts;
      }
    }
    if (received) ops = pending(0);
    if (ops.length || !head || push) {
      const maxId = ops.length ? ops[ops.length - 1].id : 0;
      const seq = (head?.seq || 0) + 1;
      const name = writeState(folder, seq, { ...applied, ...(maxId ? { [me]: Math.max(maxId, Number(applied[me]) || 0) } : {}) });
      setSetting('dossier:base', name);
      // les modifications restent dans la file jusqu'à ce que l'état à jour du dossier les contienne (tour suivant) :
      // si un collègue a écrit le même numéro au même moment et l'emporte, elles seront rejouées sur son état
      setSetting('dossier:sent', String(maxId));
      sent = true;
      prune(folder, listStates(folder));
    }
    if (received) bump(head?.name ? `dossier partagé (${headState.posteName || 'un collègue'})` : 'dossier partagé', '/admin/dossier');
    const last = { at: nowIso(), received, sent, conflicts, from: received ? headState.posteName || null : null };
    setSetting('sync:last', JSON.stringify(last));
    return { ...last, state: getSetting('dossier:base') };
  })().finally(() => { running = null; });
  return running;
}

/** Ce que contient le dossier (dernier état) : pour choisir, en reliant un poste, quelles données garder. */
export function folderSummary(folder) {
  const states = listStates(folder);
  if (!states.length) return null;
  const s = readState(folder, states[0].name);
  const n = (t) => (Array.isArray(s.tables?.[t]) ? s.tables[t].length : 0);
  return { posteName: s.posteName || null, at: s.at, teachers: n('teachers'), assignments: n('assignments'), placements: n('placements') };
}

/** État affiché dans Réglages et dans la barre du haut. */
export function folderStatus(folder) {
  let last = null;
  try { last = JSON.parse(getSetting('sync:last') || 'null'); } catch { /* rien */ }
  let states = [];
  let error = null;
  try { states = listStates(folder); } catch (e) { error = e.message; }
  const base = getSetting('dossier:base') || '';
  return {
    folder, last, error,
    pending: db.prepare('SELECT COUNT(*) AS n FROM _sync_outbox WHERE id > ?').get(Number(getSetting('dossier:sent')) || 0).n,
    upToDate: !states.length || states[0].name === base,
    postes: [...new Set(states.map((s) => s.poste))].length,
  };
}
