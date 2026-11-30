/**
 * Formulaire de vœux en ligne (Cloudflare Workers + D1).
 *
 * Mêmes adresses que le serveur du logiciel, pour que l'interface enseignant soit identique :
 *   POST /api/auth/exchange   lien personnel → session (cookie httpOnly)
 *   POST /api/auth/logout
 *   GET  /api/teacher/me      PUT /api/teacher/profile   PUT /api/teacher/draft   POST /api/teacher/submit
 *   GET  /api/demo/status     (toujours { demo: false })
 *
 * Synchronisation avec le logiciel de l'équipe programme (clé partagée, en-tête Authorization: Bearer) :
 *   POST /api/sync/claim      premier branchement : le logiciel enregistre sa clé (une seule fois)
 *   POST /api/sync/publish    campagne, catalogue, enseignants, liens, fiches corrigées
 *   GET  /api/sync/pull       fiches et coordonnées modifiées en ligne
 *   POST /api/sync/ack        accusé de réception (efface le marqueur « modifié en ligne »)
 *
 * Les pages (interface React) sont servies par Cloudflare depuis client/dist.
 */
import { profileSchema, draftSchema, validateSubmission, normalizeDraft } from '../../shared/schemas.js';

const SESSION_COOKIE = 'sid';
const SESSION_HOURS = 12;
const enc = new TextEncoder();

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(String(text)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function randomToken(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
/** Comparaison à temps constant de deux empreintes hexadécimales de même longueur. */
function sameHash(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const nowIso = () => new Date().toISOString();

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, ...headers } });

function cookieOf(request, name) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}
const sessionCookie = (value, expires) =>
  `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Expires=${new Date(expires).toUTCString()}`;

async function readJson(request, max = 2_000_000) {
  const text = await request.text();
  if (text.length > max) throw Object.assign(new Error('too_large'), { status: 413 });
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('bad_json'), { status: 400 });
  }
}
const zodIssues = (error) => error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));

/* ---------------- données ---------------- */

async function getMeta(db, key) {
  const r = await db.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first();
  return r ? r.value : null;
}
const setMeta = (db, key, value) => db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind(key, value);

/** Campagne, catalogue et salles publiés par le logiciel. */
async function snapshot(db) {
  const raw = await getMeta(db, 'snapshot');
  if (!raw) return null;
  const s = JSON.parse(raw);
  const now = nowIso();
  s.campaign.isOpen = s.campaign.opensAt <= now && now < s.campaign.closesAt;
  return s;
}

const teacherView = (t) => ({ id: t.id, firstName: t.first_name, lastName: t.last_name, email: t.email, contactEmail: t.contact_email, phone: t.phone });
const isProfileComplete = (t) => Boolean(t?.contactEmail && t?.phone);

function sanitizeDraft(draft, courses) {
  const ids = new Set(courses.map((c) => c.id));
  const wishes = (draft.wishes || [])
    .filter((w) => ids.has(w.courseId))
    .map((w) => (w.afterCourseId && !ids.has(w.afterCourseId) ? { ...w, afterCourseId: null } : w));
  return { ...draft, wishes };
}

async function getResponse(db, teacherId, courses) {
  const r = await db.prepare('SELECT * FROM responses WHERE teacher_id = ?').bind(teacherId).first();
  if (!r) return { state: 'not_started', submittedAt: null, updatedAt: null, draft: null };
  return { state: r.state, submittedAt: r.submitted_at, updatedAt: r.updated_at, draft: sanitizeDraft(normalizeDraft(JSON.parse(r.data || '{}')), courses) };
}

/* ---------------- enseignant ---------------- */

/** Limite les essais de liens invalides : 60 échecs par adresse IP et par 15 minutes. */
async function tooManyFailures(db, ip) {
  const since = new Date(Date.now() - 15 * 60_000).toISOString();
  const r = await db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE ip = ? AND at > ?').bind(ip, since).first();
  return r.n >= 60;
}

async function exchange(request, env) {
  const db = env.DB;
  const ip = request.headers.get('CF-Connecting-IP') || '?';
  if (await tooManyFailures(db, ip)) return json({ error: 'rate_limited' }, 429);
  const { token } = await readJson(request, 10_000);
  const fail = async (reason, status) => {
    await db.prepare('INSERT INTO attempts (ip, at) VALUES (?, ?)').bind(ip, nowIso()).run();
    return json({ error: reason }, status);
  };
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(token)) return fail('invalid', 404);
  const row = await db.prepare('SELECT * FROM tokens WHERE hash = ?').bind(await sha256(token)).first();
  if (!row) return fail('invalid', 404);
  if (row.expires_at <= nowIso()) return fail('expired', 410);
  const old = cookieOf(request, SESSION_COOKIE);
  const sid = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_HOURS * 3_600_000).toISOString();
  await db.batch([
    ...(old ? [db.prepare('DELETE FROM sessions WHERE hash = ?').bind(await sha256(old))] : []),
    db.prepare('INSERT INTO sessions (hash, teacher_id, expires_at) VALUES (?, ?, ?)').bind(await sha256(sid), row.teacher_id, expiresAt),
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(nowIso()),
    db.prepare('DELETE FROM attempts WHERE at <= ?').bind(new Date(Date.now() - 3_600_000).toISOString()),
  ]);
  return json({ ok: true, redirect: '/enseignant' }, 200, { 'Set-Cookie': sessionCookie(sid, expiresAt) });
}

async function logout(request, env) {
  const sid = cookieOf(request, SESSION_COOKIE);
  if (sid) await env.DB.prepare('DELETE FROM sessions WHERE hash = ?').bind(await sha256(sid)).run();
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
}

async function currentTeacher(request, env) {
  const sid = cookieOf(request, SESSION_COOKIE);
  if (!sid) return null;
  const s = await env.DB.prepare('SELECT * FROM sessions WHERE hash = ?').bind(await sha256(sid)).first();
  if (!s || s.expires_at <= nowIso()) return null;
  const t = await env.DB.prepare('SELECT * FROM teachers WHERE id = ?').bind(s.teacher_id).first();
  return t ? teacherView(t) : null;
}

async function teacherApi(request, env, path) {
  const db = env.DB;
  const teacher = await currentTeacher(request, env);
  if (!teacher) return json({ error: 'unauthorized' }, 401);
  const snap = await snapshot(db);
  if (!snap) return json({ error: 'not_found' }, 404);
  const { campaign, courses, rooms } = snap;

  if (path === '/me' && request.method === 'GET') {
    return json({
      teacher, profileComplete: isProfileComplete(teacher), adminMode: false, online: true,
      campaign, courses, rooms, response: await getResponse(db, teacher.id, courses),
    });
  }

  if (path === '/profile' && request.method === 'PUT') {
    const parsed = profileSchema.safeParse(await readJson(request, 20_000));
    if (!parsed.success) return json({ error: 'validation', issues: zodIssues(parsed.error) }, 422);
    await db.prepare('UPDATE teachers SET contact_email = ?, phone = ?, profile_dirty = 1 WHERE id = ?')
      .bind(parsed.data.contactEmail, parsed.data.phone, teacher.id).run();
    const t = { ...teacher, ...parsed.data };
    return json({ teacher: t, profileComplete: isProfileComplete(t) });
  }

  if (path === '/draft' && request.method === 'PUT') {
    if (!campaign.isOpen) return json({ error: 'campaign_closed' }, 403);
    if (!isProfileComplete(teacher)) return json({ error: 'profile_incomplete' }, 409);
    const { baseUpdatedAt, ...body } = await readJson(request, 500_000);
    const parsed = draftSchema.safeParse(body);
    if (!parsed.success) return json({ error: 'validation', issues: zodIssues(parsed.error) }, 422);
    const current = await getResponse(db, teacher.id, courses);
    if (baseUpdatedAt !== undefined && current.updatedAt && baseUpdatedAt !== current.updatedAt) {
      return json({ error: 'conflict', message: 'Votre fiche a été modifiée dans un autre onglet ou sur un autre appareil.' }, 409);
    }
    const days = new Set(campaign.config.days.map((d) => d.key));
    const slots = new Set(campaign.config.slots);
    const data = sanitizeDraft(normalizeDraft(parsed.data), courses);
    data.availability = Object.fromEntries(Object.entries(data.availability || {}).filter(([k]) => {
      const [d, s] = k.split('|');
      return days.has(d) && slots.has(s);
    }));
    const updatedAt = nowIso();
    await db.prepare(
      `INSERT INTO responses (teacher_id, state, data, updated_at, submitted_at, dirty) VALUES (?, 'draft', ?, ?, ?, 1)
       ON CONFLICT (teacher_id) DO UPDATE SET state = 'draft', data = excluded.data, updated_at = excluded.updated_at, dirty = 1`
    ).bind(teacher.id, JSON.stringify(data), updatedAt, current.submittedAt).run();
    return json({ ok: true, state: 'draft', updatedAt });
  }

  if (path === '/submit' && request.method === 'POST') {
    if (!campaign.isOpen) return json({ error: 'campaign_closed' }, 403);
    const response = await getResponse(db, teacher.id, courses);
    if (!response.draft) return json({ error: 'validation', errors: [{ step: 'wishes', message: 'Formulaire vide.' }] }, 422);
    const { errors, warnings } = validateSubmission(response.draft, {
      config: campaign.config, courses, profile: { contactEmail: teacher.contactEmail ?? '', phone: teacher.phone ?? '' },
    });
    if (errors.length) return json({ error: 'validation', errors, warnings }, 422);
    const submittedAt = nowIso();
    await db.prepare("UPDATE responses SET state = 'submitted', submitted_at = ?, updated_at = ?, dirty = 1 WHERE teacher_id = ?")
      .bind(submittedAt, submittedAt, teacher.id).run();
    // Pas d'e-mail depuis le formulaire en ligne : la confirmation s'affiche à l'écran.
    return json({ ok: true, state: 'submitted', submittedAt, warnings, mailed: false });
  }
  return json({ error: 'not_found' }, 404);
}

/* ---------------- synchronisation avec le logiciel ---------------- */

async function syncAuthorized(request, env) {
  const key = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (key.length < 32) return false;
  const stored = await getMeta(env.DB, 'syncKeyHash');
  return Boolean(stored) && sameHash(await sha256(key), stored);
}

async function syncApi(request, env, path) {
  const db = env.DB;

  if (path === '/claim' && request.method === 'POST') {
    // Premier branchement seulement. Pour rebrancher un autre ordinateur : relancer la mise en ligne
    // avec l'option « réinitialiser la clé » (GitHub › Actions).
    const key = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (key.length < 32) return json({ error: 'invalid' }, 422);
    const hash = await sha256(key);
    const stored = await getMeta(db, 'syncKeyHash');
    if (stored) return sameHash(hash, stored) ? json({ ok: true, already: true }) : json({ error: 'already_claimed' }, 409);
    await setMeta(db, 'syncKeyHash', hash).run();
    return json({ ok: true });
  }

  if (!(await syncAuthorized(request, env))) return json({ error: 'unauthorized' }, 401);

  if (path === '/publish' && request.method === 'POST') {
    const p = await readJson(request, 20_000_000);
    if (!p?.campaign || !Array.isArray(p.courses) || !Array.isArray(p.teachers) || !Array.isArray(p.tokens)) return json({ error: 'invalid' }, 422);
    const stmts = [setMeta(db, 'snapshot', JSON.stringify({ campaign: p.campaign, courses: p.courses, rooms: p.rooms || [] })), setMeta(db, 'publishedAt', nowIso())];
    const ids = p.teachers.map((t) => Number(t.id)).filter(Number.isInteger);
    const keep = ids.length ? ids.join(',') : '0';
    // Enseignants supprimés dans le logiciel : retirés en ligne (avec liens, sessions, fiches).
    for (const table of ['teachers', 'tokens', 'sessions', 'responses']) {
      const col = table === 'teachers' ? 'id' : 'teacher_id';
      stmts.push(db.prepare(`DELETE FROM ${table} WHERE ${col} NOT IN (${keep})`));
    }
    for (const t of p.teachers) {
      stmts.push(db.prepare(
        `INSERT INTO teachers (id, first_name, last_name, email, contact_email, phone) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET first_name = excluded.first_name, last_name = excluded.last_name, email = excluded.email,
           contact_email = CASE WHEN teachers.profile_dirty = 1 THEN teachers.contact_email ELSE excluded.contact_email END,
           phone = CASE WHEN teachers.profile_dirty = 1 THEN teachers.phone ELSE excluded.phone END`
      ).bind(Number(t.id), String(t.firstName || ''), String(t.lastName || ''), String(t.email || ''), t.contactEmail ?? null, t.phone ?? null));
    }
    stmts.push(db.prepare('DELETE FROM tokens'));
    for (const k of p.tokens) {
      if (/^[0-9a-f]{64}$/.test(k.hash)) stmts.push(db.prepare('INSERT OR REPLACE INTO tokens (hash, teacher_id, expires_at) VALUES (?, ?, ?)').bind(k.hash, Number(k.teacherId), String(k.expiresAt)));
    }
    // Fiches du logiciel (corrections de l'équipe, imports Excel) : écrites seulement si rien n'attend d'être rapatrié.
    for (const r of p.responses || []) {
      stmts.push(db.prepare(
        `INSERT INTO responses (teacher_id, state, data, updated_at, submitted_at, dirty) VALUES (?, ?, ?, ?, ?, 0)
         ON CONFLICT (teacher_id) DO UPDATE SET state = excluded.state, data = excluded.data, updated_at = excluded.updated_at,
           submitted_at = excluded.submitted_at WHERE responses.dirty = 0`
      ).bind(Number(r.teacherId), r.state === 'submitted' ? 'submitted' : 'draft', JSON.stringify(r.data || {}), String(r.updatedAt || nowIso()), r.submittedAt ?? null));
    }
    // D1 limite le nombre de requêtes par lot : on découpe.
    for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));
    return json({ ok: true, teachers: ids.length, tokens: p.tokens.length });
  }

  if (path === '/pull' && request.method === 'GET') {
    const responses = (await db.prepare('SELECT * FROM responses WHERE dirty = 1').all()).results.map((r) => ({
      teacherId: r.teacher_id, state: r.state, data: JSON.parse(r.data), updatedAt: r.updated_at, submittedAt: r.submitted_at,
    }));
    const profiles = (await db.prepare('SELECT id, contact_email, phone FROM teachers WHERE profile_dirty = 1').all()).results.map((t) => ({
      teacherId: t.id, contactEmail: t.contact_email, phone: t.phone,
    }));
    return json({ responses, profiles, publishedAt: await getMeta(db, 'publishedAt') });
  }

  if (path === '/ack' && request.method === 'POST') {
    const { responses = [], profiles = [] } = await readJson(request, 1_000_000);
    const stmts = [
      ...responses.map((r) => db.prepare('UPDATE responses SET dirty = 0 WHERE teacher_id = ? AND updated_at = ?').bind(Number(r.teacherId), String(r.updatedAt))),
      ...profiles.map((p) => db.prepare('UPDATE teachers SET profile_dirty = 0 WHERE id = ? AND contact_email IS ? AND phone IS ?').bind(Number(p.teacherId), p.contactEmail ?? null, p.phone ?? null)),
    ];
    for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));
    return json({ ok: true });
  }
  return json({ error: 'not_found' }, 404);
}

/* ---------------- routeur ---------------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    try {
      if (p.startsWith('/api/')) {
        // Requêtes de pages : même origine uniquement (le logiciel, lui, n'envoie pas d'en-tête Origin).
        const origin = request.headers.get('Origin');
        if (request.method !== 'GET' && origin && origin !== url.origin) return json({ error: 'forbidden' }, 403);
        if (p === '/api/auth/exchange' && request.method === 'POST') return await exchange(request, env);
        if (p === '/api/auth/logout' && request.method === 'POST') return await logout(request, env);
        if (p === '/api/demo/status') return json({ demo: false, online: true });
        if (p.startsWith('/api/teacher/')) return await teacherApi(request, env, p.slice('/api/teacher'.length));
        if (p.startsWith('/api/sync/')) return await syncApi(request, env, p.slice('/api/sync'.length));
        if (p === '/api/health') return json({ ok: true, published: Boolean(await getMeta(env.DB, 'publishedAt')) });
        return json({ error: 'not_found' }, 404);
      }
      // L'espace équipe programme n'existe que dans le logiciel.
      if (p === '/admin' || p.startsWith('/admin/') || p.startsWith('/demo')) return Response.redirect(`${url.origin}/`, 302);
      const page = await env.ASSETS.fetch(request);
      const res = new Response(page.body, page);
      res.headers.set('X-Content-Type-Options', 'nosniff');
      res.headers.set('X-Frame-Options', 'DENY');
      res.headers.set('Referrer-Policy', 'no-referrer');
      res.headers.set('Strict-Transport-Security', 'max-age=31536000');
      res.headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      return res;
    } catch (e) {
      if (e.status) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'server_error' }, 500);
    }
  },
};
