/** Transfert complet des données et retour en arrière (espace en ligne). */
import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { db, nowIso, isCloud } from '../../db/connection.js';
import { dataVersion, handoffStatus, markHandoff } from '../../lib/changes.js';
import { posteName, setSetting } from '../../lib/settings.js';
import { backupDir, backupNow } from '../../lib/backup.js';

const router = Router();

/* ---------- transfert complet des données (logiciel installé ↔ espace en ligne) ---------- */

// Ni les sessions, ni les comptes, ni les réglages propres à un poste ne sont transférés.
const NOT_TRANSFERRED = new Set(['sessions', 'user_sessions', 'users', 'rate_limits']);
const LOCAL_SETTINGS = new Set(['passwordHash', 'onlineUrl', 'onlineSyncKey', 'onlineLast', 'backupDir', 'backupLast', 'appUrl', 'smtpPass', 'smtpUser', 'smtpHost', 'smtpPort', 'smtpSecurity', 'mailFrom', 'recoveryEmail', 'brevoKey', 'data:version', 'data:last-change', 'handoff:last', 'posteName', 'sync:last', 'dossier:id', 'dossier:base', 'dossier:push', 'dossier:sent', 'outbox:hw']);
const transferTables = () =>
  db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY rowid").all()
    .map((t) => t.name)
    .filter((n) => !NOT_TRANSFERRED.has(n) && !n.startsWith('_'));

const fileStamp = () => {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}h${p2(d.getMinutes())}`;
};
const slug = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'poste';

/**
 * Export complet. ?handoff=1 : « passer la main » — le fichier porte le nom du poste et la date, et ce poste
 * note que tout ce qu'il a fait jusqu'ici est parti dans ce fichier.
 */
export function exportTables() {
  const tables = {};
  for (const t of transferTables()) {
    let rows = db.prepare(`SELECT * FROM "${t}"`).all().map((r) => ({ ...r }));
    if (t === 'settings') rows = rows.filter((r) => !LOCAL_SETTINGS.has(r.key));
    tables[t] = rows;
  }
  return tables;
}

router.get('/transfer/export.json', (req, res) => {
  const tables = exportTables();
  const handoff = req.query.handoff === '1';
  const by = posteName();
  const name = handoff ? `voeux-${slug(by)}-${fileStamp()}.json` : `voeux-donnees-${new Date().toISOString().slice(0, 10)}.json`;
  if (handoff) markHandoff({ kind: 'export', by, file: name });
  res.set('Content-Disposition', `attachment; filename="${name}"`);
  res.json({ format: 'voeux-enseignants', version: 1, exportedAt: nowIso(), handoff: handoff ? { by, at: nowIso() } : undefined, tables });
});

/** État du passage de main : dernier fichier envoyé / reçu, modifications faites ici depuis, nom du poste. */
router.get('/transfer/status', (_req, res) => res.json({ ...handoffStatus(), poste: posteName(), backupDir: backupDir() }));
router.put('/transfer/poste', (req, res) => {
  const name = String(req.body?.name ?? '').trim().slice(0, 40);
  if (!name) return res.status(422).json({ error: 'invalid', message: 'Indiquez un nom (par ex. « Ordinateur de Jhonatan »).' });
  setSetting('posteName', name);
  res.json({ ...handoffStatus(), poste: posteName() });
});

/** Copie de sécurité avant un import : dans le dossier des sauvegardes, sinon à côté de la base. */
function safetyCopy() {
  if (isCloud) return null;
  const r = backupNow('avant import');
  if (r.ok) return { file: r.file, dir: backupDir() };
  const dbPath = process.env.DB_PATH;
  if (!dbPath) return null;
  const dir = path.join(path.dirname(dbPath), 'sauvegardes');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `voeux-avant-import-${fileStamp()}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  return { file: path.basename(file), dir };
}

/** Remplace toutes les données (sauf comptes et réglages du poste) par celles d'un export. */
router.post('/transfer/import', (req, res) => {
  const dump = req.body;
  if (dump?.format !== 'voeux-enseignants' || typeof dump.tables !== 'object') return res.status(422).json({ error: 'invalid', message: 'Ce fichier n’est pas un export du logiciel.' });
  // Modifications faites ici et jamais envoyées : l'import les effacerait. On prévient (sauf confirmation).
  const st = handoffStatus();
  const { unsent } = st;
  if (unsent > 0 && req.query.force !== '1') {
    return res.status(409).json({
      error: 'unsent_changes', unsent, last: st.last, lastChange: st.lastChange,
      message: `${unsent} modification(s) faite(s) sur cet ordinateur ${st.last ? `depuis le ${st.last.kind === 'export' ? 'dernier envoi' : 'dernier fichier reçu'}` : 'n’ont jamais été envoyées'} : l’import les effacerait.`,
    });
  }
  // Fichier plus ancien que le dernier reçu ici : probablement une erreur de fichier.
  const fileAt = dump.handoff?.at || dump.exportedAt;
  if (st.last?.kind === 'import' && st.last.fileAt && fileAt && fileAt < st.last.fileAt && req.query.force !== '1') {
    return res.status(409).json({ error: 'older_file', last: st.last, message: `Ce fichier (${fileAt.slice(0, 16).replace('T', ' ')}) est plus ancien que le dernier reçu (${st.last.fileAt.slice(0, 16).replace('T', ' ')}).` });
  }
  let copy = null;
  try { copy = safetyCopy(); } catch (e) { return res.status(500).json({ error: 'backup_failed', message: `Copie de sécurité impossible, import annulé : ${e.message}` }); }
  let counts;
  try {
    counts = replaceAllData(dump);
  } catch (e) {
    return res.status(422).json({ error: 'invalid', message: `Import impossible : ${e.message}` });
  }
  markHandoff({ kind: 'import', by: dump.handoff?.by || null, fileAt: fileAt || null });
  res.json({ ok: true, counts, safetyCopy: copy?.file || null, safetyDir: copy?.dir || null, from: dump.handoff?.by || null });
});

/** Remplace toutes les données partagées (pas les comptes ni les réglages du poste) par celles d'un export. */
export function replaceAllData(dump) {
  const known = transferTables();
  const counts = {};
  {
    db.transaction(() => {
      for (const t of [...known].reverse()) {
        if (t === 'settings') db.prepare(`DELETE FROM settings WHERE key NOT IN (${[...LOCAL_SETTINGS].map(() => '?').join(',')})`).run(...LOCAL_SETTINGS);
        else db.prepare(`DELETE FROM "${t}"`).run();
      }
      for (const t of known) {
        const rows = Array.isArray(dump.tables[t]) ? dump.tables[t] : [];
        counts[t] = 0;
        for (const r of rows) {
          if (t === 'settings' && LOCAL_SETTINGS.has(r.key)) continue;
          const cols = Object.keys(r).filter((k) => /^[a-z_][a-z0-9_]*$/i.test(k));
          if (!cols.length) continue;
          db.prepare(`INSERT INTO "${t}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => r[c]));
          counts[t] += 1;
        }
      }
    })();
  }
  return counts;
}

export { safetyCopy };

/* ---------- retour en arrière (espace en ligne : historique Cloudflare de 30 jours) ---------- */

router.post('/restore-point', async (req, res) => {
  if (!isCloud || !globalThis.__voeuxCloud?.restoreTo) return res.status(404).json({ error: 'not_found', message: 'Disponible dans l’espace en ligne.' });
  const at = new Date(String(req.body?.at || ''));
  const now = Date.now();
  if (Number.isNaN(at.getTime()) || at.getTime() > now - 60_000 || at.getTime() < now - 30 * 86_400_000) {
    return res.status(422).json({ error: 'invalid', message: 'Choisissez une date et une heure dans les 30 derniers jours.' });
  }
  try {
    await globalThis.__voeuxCloud.restoreTo(at);
  } catch (e) {
    return res.status(500).json({ error: 'restore', message: `Retour en arrière impossible : ${e.message}` });
  }
  res.json({ ok: true });
  globalThis.__voeuxCloud.restart();
});

export default router;
