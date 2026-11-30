-- Base du formulaire en ligne (Cloudflare D1). Copie partielle de la base du logiciel :
-- le logiciel y publie la campagne, le catalogue et les liens ; il en rapatrie les fiches remplies en ligne.
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS teachers (
  id             INTEGER PRIMARY KEY,
  first_name     TEXT NOT NULL,
  last_name      TEXT NOT NULL,
  email          TEXT NOT NULL,
  contact_email  TEXT,
  phone          TEXT,
  profile_dirty  INTEGER NOT NULL DEFAULT 0      -- modifié en ligne, pas encore rapatrié
);
CREATE TABLE IF NOT EXISTS tokens (
  hash        TEXT PRIMARY KEY,
  teacher_id  INTEGER NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  hash        TEXT PRIMARY KEY,
  teacher_id  INTEGER NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS responses (
  teacher_id    INTEGER PRIMARY KEY,
  state         TEXT NOT NULL,
  data          TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  submitted_at  TEXT,
  dirty         INTEGER NOT NULL DEFAULT 0       -- modifiée en ligne, pas encore rapatriée
);
CREATE TABLE IF NOT EXISTS attempts (
  ip     TEXT NOT NULL,
  at     TEXT NOT NULL
);
