import dotenv from 'dotenv';
import { rateLimit } from './lib/rateLimit.js';
import { logIssue } from './lib/errors.js';
import { runHealthChecks } from './lib/health.js';
import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import path from 'node:path';
import { projectRoot } from './db/connection.js';
import { seedIfEmpty, ensureSetup, applyDataMigrations } from './db/seed.js';
import { demoMode, isDesktop, localOnly, appUrl, passwordSource } from './lib/settings.js';
import { startAutoBackup, backupNow, backupDir } from './lib/backup.js';
import { bump, dataVersion } from './lib/changes.js';
export { backupNow, backupDir };
import { purgeExpiredSessions, getSession, SESSION_COOKIE } from './lib/sessions.js';
import * as U from './lib/users.js';
import authRoutes from './routes/auth.js';
import teacherRoutes from './routes/teacher.js';
import adminRoutes from './routes/admin/index.js';
import syncRoutes from './routes/sync.js';
import { recordOutbox, setOnline, syncWithServer, pingServer, readNetConfig, posteStatus } from './lib/sync.js';
import demoRoutes from './routes/demo.js';

// Le logiciel de bureau ne lit pas de fichier .env (réglages dans l'application) ; la version serveur, si.
if (process.env.APP_MODE !== 'desktop' && !globalThis.__voeuxCloud) dotenv.config({ quiet: true });

/** En-têtes de sécurité (équivalent minimal de helmet). */
function securityHeaders(_req, res, next) {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'no-referrer');
  res.set(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  );
  next();
}

/**
 * Protection CSRF : une requête qui modifie des données et vient d'une autre origine
 * (en-tête Origin d'un autre site) est refusée.
 */
function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (!origin) return next(); // outils en ligne de commande, tests
  try {
    if (new URL(origin).host === req.headers.host) return next();
  } catch {
    /* origine illisible : refus */
  }
  return res.status(403).json({ error: 'forbidden_origin', message: 'Requête refusée (page ouverte depuis une autre adresse) : rechargez la page puis réessayez.' });
}

export function createApp() {
  const app = express();
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use('/api', sameOrigin);
  app.use('/api/admin/excel/import', express.json({ limit: '15mb' }));
  app.use('/api/admin/transfer/import', express.json({ limit: '40mb' }));
  app.use('/api/sync', express.json({ limit: '40mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  // Formulaire en ligne : toute modification réussie (lien créé, fiche corrigée…) y est publiée peu après.
  // Travail à plusieurs : chaque écriture augmente le numéro de version (avec le nom du compte qui l'a faite).
  app.use('/api', (req, res, next) => {
    try {
      if (req.method !== 'GET' && !req.path.startsWith('/auth/') && !req.path.startsWith('/__test') && !req.path.startsWith('/admin/transfer/')) {
        const sid = req.cookies?.[SESSION_COOKIE];
        const s = sid ? getSession(sid) : null;
        const u = s?.role === 'admin' ? U.userOfSession(sid) : null;
        const by = s?.role === 'admin' ? (u?.name || u?.email?.split('@')[0] || 'Équipe programme') : s?.role === 'teacher' ? 'un enseignant' : '';
        bump(by, req.path.split('/').slice(0, 3).join('/'));
      }
      res.setHeader('X-Data-Version', String(dataVersion()));
    } catch { /* jamais bloquant */ }
    next();
  });

  // Aucune réponse de l'API ne doit être mise en cache (données personnelles).
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // Surveillance : état de chaque écran, sans aucune donnée (noms des contrôles et oui / non).
  app.get('/api/health', rateLimit({ windowMs: 60_000, max: 20 }), (_req, res) => {
    const h = runHealthChecks();
    res.status(h.ok ? 200 : 503).json({ ok: h.ok, version: process.env.APP_VERSION || null, at: h.at, checks: h.checks.map(({ name, ok }) => ({ name, ok })) });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/teacher', teacherRoutes);
  app.use('/api/sync', syncRoutes);
  // Poste relié hors ligne : chaque modification réussie est notée pour être envoyée au serveur.
  app.use('/api/admin', recordOutbox);
  app.use('/api/admin', adminRoutes);
  app.use('/api/demo', demoRoutes);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }));

  // En production, Express sert aussi le frontend compilé (npm run build).
  const dist = path.join(projectRoot, 'client', 'dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  app.use((err, req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_json' });
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.type || 'bad_request', ...(err.expose && { message: err.message }) });
    console.error(req.method, req.originalUrl, err);
    logIssue('erreur serveur', String(err?.message || err), `${req.method} ${req.path}`);
    // Espace équipe : la cause technique est affichée (sans détail interne côté enseignants), pour pouvoir la corriger.
    const admin = req.originalUrl.startsWith('/api/admin/');
    res.status(500).json({ error: 'server_error', ...(admin && { detail: `${req.method} ${req.path} — ${String(err?.message || err).slice(0, 300)}` }) });
  });
  return app;
}

/**
 * Démarre le serveur. Utilisé par `npm start` et par le logiciel de bureau (electron/main.cjs).
 * En version bureau, le serveur n'écoute que ce poste (données sur cet ordinateur) ; VOEUX_RESEAU=1 l'ouvre au réseau local.
 */
export function startServer({ port = Number(process.env.PORT || 3001), host = isDesktop() ? (localOnly() ? '127.0.0.1' : '0.0.0.0') : undefined } = {}) {
  if (seedIfEmpty({ withTeachers: demoMode() })) console.log('Base vide : campagne initiale créée.');
  ensureSetup();
  applyDataMigrations();
  purgeExpiredSessions();
  setInterval(purgeExpiredSessions, 3_600_000).unref?.();
  if (isDesktop()) startAutoBackup();
  return new Promise((resolve, reject) => {
    const server = createApp().listen(port, host, () => {
      console.log(`Application prête sur http://localhost:${port}`);
      console.log(`Liens enseignants : ${appUrl()}/acces/…`);
      if (demoMode()) console.log('Mode démo : aucun e-mail réel (boîte de démo sur /demo/boite), mot de passe « demo ».');
      else if (!passwordSource()) console.log('Premier lancement : créez le mot de passe sur /admin depuis ce poste.');
      resolve(server);
    });
    server.on('error', reject);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(projectRoot, 'server', 'index.js')) {
  startServer();
}

/** Pour le logiciel de bureau (poste relié) : liaison avec l'ordinateur-serveur. */
export { setOnline, syncWithServer, pingServer, readNetConfig, posteStatus };
export { folderSync } from './lib/folderSync.js';
