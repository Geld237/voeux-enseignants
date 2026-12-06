/**
 * Journal des erreurs, gardé dans la base (visible dans Réglages › Diagnostic) : permet de comprendre un problème
 * survenu en ligne sans accès aux journaux de Cloudflare. Pas de données personnelles : route, message, date.
 * Limité aux 200 dernières entrées. Les entrées identiques rapprochées sont regroupées (compteur).
 */
import { db, nowIso } from '../db/connection.js';

let ready = false;
function ensureTable() {
  if (ready) return;
  db.exec(`CREATE TABLE IF NOT EXISTS error_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL, last_at TEXT NOT NULL, kind TEXT NOT NULL, place TEXT, message TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 1
  )`);
  ready = true;
}

export function logIssue(kind, message, place = null) {
  try {
    ensureTable();
    const msg = String(message || '').slice(0, 500);
    const same = db.prepare('SELECT id FROM error_log WHERE kind = ? AND message = ? AND COALESCE(place, \'\') = COALESCE(?, \'\') ORDER BY id DESC LIMIT 1').get(kind, msg, place);
    if (same) db.prepare('UPDATE error_log SET count = count + 1, last_at = ? WHERE id = ?').run(nowIso(), same.id);
    else {
      db.prepare('INSERT INTO error_log (at, last_at, kind, place, message) VALUES (?, ?, ?, ?, ?)').run(nowIso(), nowIso(), kind, place, msg);
      db.prepare('DELETE FROM error_log WHERE id NOT IN (SELECT id FROM error_log ORDER BY id DESC LIMIT 200)').run();
    }
  } catch {
    /* le journal ne doit jamais provoquer d'erreur lui-même */
  }
}

export function recentIssues(limit = 50) {
  ensureTable();
  return db.prepare('SELECT id, at, last_at AS lastAt, kind, place, message, count FROM error_log ORDER BY last_at DESC LIMIT ?').all(limit).map((r) => ({ ...r }));
}

export function clearIssues() {
  ensureTable();
  db.prepare('DELETE FROM error_log').run();
}
