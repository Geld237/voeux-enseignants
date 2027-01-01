/**
 * Base de données.
 * - Logiciel de bureau / serveur Node : SQLite intégré à Node.js (node:sqlite, ≥ 22.13), fichier data/app.db.
 * - Espace en ligne (Cloudflare) : SQLite d'un « Durable Object », fourni avant le chargement de ce module
 *   par cloud/src/index.js (globalThis.__voeuxCloud = { sql, transactionSync, schema }).
 * Les deux exposent la même interface : db.prepare(sql).get/all/run, db.exec, db.transaction(fn).
 */
const cloud = globalThis.__voeuxCloud || null;
export const isCloud = Boolean(cloud);

export let db;
export let projectRoot = '/';
export let dbPath = '';
export const SCHEMA_VERSION = 3;
/** Version de la base avant ce démarrage (0 = base neuve). Sert aux migrations ponctuelles. */
export let previousVersion = SCHEMA_VERSION;
let depth = 0; // profondeur de transaction (db.transaction réentrant)

if (cloud) {
  // IMPORTANT : ce module n'est chargé qu'une fois par programme, alors que Cloudflare peut recréer l'objet (et donc
  // sa base) dans le même programme, après une période d'inactivité. On relit donc la base COURANTE à chaque appel,
  // au lieu de garder celle du premier démarrage (sinon : « Cannot perform I/O on behalf of a different Durable Object »).
  const live = () => globalThis.__voeuxCloud;
  const sql = { exec: (...a) => live().sql.exec(...a) };
  const transactionSync = (fn) => live().transactionSync(fn);
  const { schema } = cloud;
  const args = (p) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));
  db = {
    prepare(text) {
      return {
        get: (...p) => sql.exec(text, ...args(p)).toArray()[0],
        all: (...p) => sql.exec(text, ...args(p)).toArray(),
        run: (...p) => {
          const cur = sql.exec(text, ...args(p));
          cur.toArray();
          const changes = cur.rowsWritten;
          const lastInsertRowid = sql.exec('SELECT last_insert_rowid() AS id').one().id;
          return { changes, lastInsertRowid };
        },
      };
    },
    exec: (text) => {
      sql.exec(text);
    },
    // Réentrant : une transaction dans une transaction fait partie de la première.
    transaction: (fn) => (...a) => {
      if (depth > 0) return fn(...a);
      depth += 1;
      try {
        return transactionSync(() => fn(...a));
      } finally {
        depth -= 1;
      }
    },
    close() {},
  };
  const hadTables = sql.exec("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='campaigns'").one().n > 0;
  previousVersion = hadTables ? SCHEMA_VERSION : 0;
  sql.exec(schema);
} else {
  await import('dotenv/config');
  const { DatabaseSync } = await import('node:sqlite'); // rien à compiler
  const fs = (await import('node:fs')).default;
  const path = (await import('node:path')).default;
  const { fileURLToPath } = await import('node:url');
  const here = path.dirname(fileURLToPath(import.meta.url));
  projectRoot = path.resolve(here, '..', '..');
  dbPath = path.resolve(projectRoot, process.env.DB_PATH || './data/app.db');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  /** db.transaction(fn) : tout est validé si fn se termine, tout est annulé si elle lève une erreur. */
  db.transaction = (fn) => (...a) => {
    if (depth > 0) return fn(...a); // réentrant : fait partie de la transaction en cours
    depth += 1;
    db.exec('BEGIN');
    try {
      const result = fn(...a);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    } finally {
      depth -= 1;
    }
  };
  // v1 → v2 : structure incompatible, base recréée à vide ; v2 → v3 : tables ajoutées.
  const currentVersion = db.prepare('PRAGMA user_version').get().user_version;
  previousVersion = currentVersion;
  const hasTables = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='campaigns'").get().n > 0;
  if (hasTables && currentVersion < 2) {
    console.warn(`Base de données au format v${currentVersion} (prototype) : recréée au format v${SCHEMA_VERSION}.`);
    db.exec('PRAGMA foreign_keys = OFF');
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
      db.exec(`DROP TABLE IF EXISTS "${name}"`);
    }
    db.exec('PRAGMA foreign_keys = ON');
  }
  const schema = fs.readFileSync(path.join(here, 'schema.sql'), 'utf8');
  db.exec(schema);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  // Correctif : le journal des e-mails doit accepter « queued » (e-mail non configuré → boîte d'envoi).
  const logSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='email_log'").get()?.sql || '';
  if (logSql && !logSql.includes("'queued'")) {
    db.exec(`BEGIN;
      ALTER TABLE email_log RENAME TO email_log_old;
      ${schema.match(/CREATE TABLE IF NOT EXISTS email_log \([\s\S]*?\n\);/)[0]}
      INSERT INTO email_log SELECT * FROM email_log_old;
      DROP TABLE email_log_old;
      COMMIT;`);
  }
}

/** Colonnes ajoutées après coup (bases existantes) : ALTER TABLE si absentes. */
for (const [table, column, type] of [['assignments', 'per_week', 'INTEGER'], ['teachers', 'priority', 'INTEGER'], ['placements', 'kind', 'TEXT'], ['assignments', 'sync_group', 'INTEGER'],
  // v1.17 : sous-groupes de TP (kind = 'sub') et groupes de langue (kind = 'lang', membres, ressources concernées)
  ['groups', 'kind', 'TEXT'], ['groups', 'members', 'TEXT'], ['groups', 'courses', 'TEXT'],
  // v2.4 : statut connu de l'enseignant (liste importée), repris quand sa fiche n'en indique pas
  ['teachers', 'status', 'TEXT'],
  // v2.6.18 : co-intervenants présents à une séance (rythme « par séance » d'un coordinateur de SAÉ) : [id, …] en JSON
  ['placements', 'co', 'TEXT'],
  // v2.6.37 : créneaux bloqués ensemble (plusieurs promotions, groupes, enseignants) : même identifiant de lot
  ['blocks', 'batch', 'TEXT'],
  // v2.6.38 : groupes ou sous-groupes ajoutés à une séance (JSON) ; séance validée (accord de l'enseignant obtenu)
  ['placements', 'extra', 'TEXT'], ['placements', 'validated', 'INTEGER']]) {
  try {
    db.prepare(`SELECT ${column} FROM ${table} LIMIT 0`).all();
  } catch {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

/** Version 1.7 : plus de boîte d'envoi. (Les réglages SMTP ne sont plus effacés au démarrage : la version 2.3 s'en sert
 * pour « Mot de passe oublié ».) Seule l'ancienne clé Brevo, inutilisée, est retirée. */
/** Travail à deux en réseau (v2.5) : postes reliés au serveur, changements en attente (poste), conflits (serveur).
 * Tables « _ » : propres à chaque ordinateur, jamais transférées. */
db.exec(`CREATE TABLE IF NOT EXISTS _sync_postes (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL, last_seen_at TEXT
);
CREATE TABLE IF NOT EXISTS _sync_outbox (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL, body TEXT, result TEXT
);
CREATE TABLE IF NOT EXISTS _sync_conflicts (
  id INTEGER PRIMARY KEY, poste TEXT, user_id INTEGER, at TEXT NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL,
  body TEXT, status INTEGER, message TEXT, state TEXT NOT NULL DEFAULT 'open'
);`);
db.exec('DROP TABLE IF EXISTS dev_outbox');
db.exec("DELETE FROM settings WHERE key = 'brevoKey'");

export const nowIso = () => new Date().toISOString();

export function addDays(date, days) {
  return new Date(date.getTime() + days * 86_400_000);
}

export function addHours(date, hours) {
  return new Date(date.getTime() + hours * 3_600_000);
}
