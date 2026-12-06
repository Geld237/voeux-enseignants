/**
 * Espace en ligne complet (Cloudflare, offre gratuite) : l'application de l'équipe programme ET le
 * formulaire des enseignants, sur une seule base de données commune.
 *
 * - Le logiciel (Express, même code que la version installée) tourne dans un « Durable Object » qui
 *   possède sa propre base SQLite, persistante et sauvegardée par Cloudflare.
 * - Les pages (React) sont servies directement depuis client/dist.
 * - Chaque membre de l'équipe se connecte avec son adresse e-mail et son mot de passe.
 */
import { DurableObject } from 'cloudflare:workers';
import { httpServerHandler } from 'cloudflare:node';
import schema from '../../server/db/schema.sql';
import pkg from '../../package.json';

const PAGE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

let instances = 0;

export class VoeuxApp extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ready = ctx.blockConcurrencyWhile(async () => {
      Object.assign(process.env, {
        APP_MODE: 'cloud',
        COOKIE_SECURE: 'true',
        DEMO_MODE: 'false',
        APP_VERSION: pkg.version,
        PUBLIC_URL: env.PUBLIC_URL || '',
        SETUP_CODE: env.SETUP_CODE || '',
      });
      globalThis.__voeuxCloud = {
        sql: ctx.storage.sql,
        transactionSync: (fn) => ctx.storage.transactionSync(fn),
        schema,
        // Retour en arrière : historique de 30 jours tenu par Cloudflare (« point-in-time recovery »).
        restoreTo: async (date) => {
          const bookmark = await ctx.storage.getBookmarkForTime(date);
          await ctx.storage.onNextSessionRestoreBookmark(bookmark);
        },
        // Redémarre l'objet (la restauration s'applique au démarrage suivant), après l'envoi de la réponse.
        restart: () => setTimeout(() => ctx.abort('restauration'), 300),
      };
      const { createApp } = await import('../../server/index.js');
      const { seedIfEmpty, applyDataMigrations } = await import('../../server/db/seed.js');
      const { purgeExpiredSessions } = await import('../../server/lib/sessions.js');
      seedIfEmpty({ withTeachers: false });
      try { applyDataMigrations(); } catch (e) { console.error('Mise à jour des données :', e); }
      purgeExpiredSessions();
      this.purge = purgeExpiredSessions;
      // Un serveur par instance de l'objet, sur un port qui lui est propre : quand Cloudflare recrée l'objet dans le
      // même programme, le nouveau ne réutilise rien de l'ancien.
      instances += 1;
      const port = 8080 + instances;
      createApp().listen(port);
      this.handler = httpServerHandler({ port });
    });
  }

  async fetch(request) {
    // Essais automatisés seulement (variable TEST_HOOKS, jamais définie en ligne) : simule le redémarrage de l'objet
    // par Cloudflare (après une période d'inactivité), qui se produit dans le même programme.
    if (this.env.TEST_HOOKS === '1' && new URL(request.url).pathname === '/api/__test/restart') {
      setTimeout(() => this.ctx.abort('essai de redémarrage'), 50);
      return Response.json({ ok: true });
    }
    try {
      await this.ready;
      if (Math.random() < 0.02) this.purge();
      return await this.handler.fetch(request, this.env, this.ctx);
    } catch (e) {
      // Erreur au démarrage de la base ou hors d'Express : réponse lisible plutôt qu'une page d'erreur muette.
      console.error('Objet VoeuxApp :', e);
      return Response.json({ error: 'server_error', detail: `démarrage — ${String(e?.message || e).slice(0, 300)}` }, { status: 500 });
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Données hébergées dans l'Union européenne (RGPD) : l'objet est créé et reste dans la juridiction « eu ».
    if (url.pathname.startsWith('/api/')) {
      let ns = env.APP;
      let region = 'eu';
      try {
        ns = env.APP.jurisdiction('eu');
      } catch (e) {
        // Simulateur local (wrangler dev) uniquement : les juridictions n'y existent pas.
        region = 'local';
        console.warn(e.message);
      }
      let res;
      try {
        res = await ns.get(ns.idFromName('principal')).fetch(request);
      } catch (e) {
        console.error('Accès à la base :', e);
        return Response.json({ error: 'server_error', detail: `accès à la base — ${String(e?.message || e).slice(0, 300)}` }, { status: 500 });
      }
      const out = new Response(res.body, res);
      out.headers.set('X-Data-Region', region);
      return out;
    }
    const page = await env.ASSETS.fetch(request);
    const res = new Response(page.body, page);
    for (const [k, v] of Object.entries(PAGE_HEADERS)) res.headers.set(k, v);
    return res;
  },
};
