/** Transfert complet des données et retour en arrière (espace en ligne). */
import { Router } from 'express';
import { db, nowIso, isCloud } from '../../db/connection.js';

const router = Router();

/* ---------- transfert complet des données (logiciel installé ↔ espace en ligne) ---------- */

// Ni les sessions, ni les comptes, ni les réglages propres à un poste ne sont transférés.
const NOT_TRANSFERRED = new Set(['sessions', 'user_sessions', 'users', 'rate_limits']);
const LOCAL_SETTINGS = new Set(['passwordHash', 'onlineUrl', 'onlineSyncKey', 'onlineLast', 'backupDir', 'backupLast', 'appUrl', 'smtpPass', 'smtpUser', 'smtpHost', 'smtpPort', 'brevoKey', 'data:version', 'data:last-change']);
const transferTables = () =>
  db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY rowid").all()
    .map((t) => t.name)
    .filter((n) => !NOT_TRANSFERRED.has(n) && !n.startsWith('_'));

router.get('/transfer/export.json', (_req, res) => {
  const tables = {};
  for (const t of transferTables()) {
    let rows = db.prepare(`SELECT * FROM "${t}"`).all().map((r) => ({ ...r }));
    if (t === 'settings') rows = rows.filter((r) => !LOCAL_SETTINGS.has(r.key));
    tables[t] = rows;
  }
  res.set('Content-Disposition', `attachment; filename="voeux-donnees-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json({ format: 'voeux-enseignants', version: 1, exportedAt: nowIso(), tables });
});

/** Remplace toutes les données (sauf comptes et réglages du poste) par celles d'un export. */
router.post('/transfer/import', (req, res) => {
  const dump = req.body;
  if (dump?.format !== 'voeux-enseignants' || typeof dump.tables !== 'object') return res.status(422).json({ error: 'invalid', message: 'Ce fichier n’est pas un export du logiciel.' });
  const known = transferTables();
  const counts = {};
  try {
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
  } catch (e) {
    return res.status(422).json({ error: 'invalid', message: `Import impossible : ${e.message}` });
  }
  res.json({ ok: true, counts });
});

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
