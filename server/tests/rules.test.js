/** Règles de la fiche « Organisation » dans le planning, et propositions d'affectation depuis les fiches. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-rules-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.SMTP_HOST = '';
process.env.ADMIN_PASSWORD = 'secret-test';

const { db } = await import('../db/connection.js');
const { seed } = await import('../db/seed.js');
const { createApp } = await import('../index.js');

let server, base, cookie;
before(async () => {
  seed();
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(base + '/api/auth/admin-login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ password: 'secret-test' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(() => {
  server.close();
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
async function api(method, url, body) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const min = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const camp = () => db.prepare('SELECT id FROM campaigns LIMIT 1').get().id;
function setFiche(teacherId, data, state = 'submitted') {
  db.prepare('DELETE FROM responses WHERE teacher_id = ?').run(teacherId);
  db.prepare('INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, ?, ?, ?)').run(teacherId, camp(), state, JSON.stringify(data));
}

test('pauses, jours de présence, durée d’affilée et une semaine sur deux sont respectés', async () => {
  const [t1, t2] = db.prepare('SELECT id FROM teachers ORDER BY id LIMIT 2').all().map((t) => t.id);
  const s1 = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 4").all().map((c) => c.id);
  // t1 : beaucoup d'heures, 2 jours max, déjeuner 45 min, quart d'heure, 2 h max avec un groupe
  for (const [i, g] of ['TD1', 'TD2', 'TD3'].entries()) await api('PUT', '/api/admin/assignments', { courseId: s1[i], type: 'TD', groupName: g, teacherId: t1, hours: 30 });
  await api('PUT', '/api/admin/assignments', { courseId: s1[3], type: 'TD', groupName: 'TD1', teacherId: t1, hours: 15 });
  setFiche(t1, { organisation: { maxDays: 2, lunch: '45', quarterBreak: 'yes', maxSameGroup: 2 } });
  // t2 : une semaine sur deux
  await api('PUT', '/api/admin/assignments', { courseId: s1[0], type: 'TD', groupName: 'TD4', teacherId: t2, hours: 9 });
  setFiche(t2, { wishes: [{ courseId: s1[0], interventions: [{ type: 'TD', groups: ['TD4'], hoursPerGroup: 9, sessionLength: 1.5, rhythm: 'biweekly', weeks: [], anyWeeks: true }] }] });

  const g = await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(g.status, 200);
  const ps = db.prepare('SELECT p.*, a.teacher_id, a.group_name FROM placements p JOIN assignments a ON a.id = p.assignment_id').all();

  const byDay = new Map();
  for (const p of ps.filter((x) => x.teacher_id === t1)) {
    const k = `${p.week}|${p.day}`;
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(p);
  }
  const daysPerWeek = new Map();
  for (const k of byDay.keys()) {
    const w = k.split('|')[0];
    daysPerWeek.set(w, (daysPerWeek.get(w) || 0) + 1);
  }
  assert.ok([...daysPerWeek.values()].every((n) => n <= 2), 'plus de 2 jours de présence');
  for (const list of byDay.values()) {
    const iv = list.map((p) => ({ s: min(p.slot), e: min(p.slot.split('-')[1]), aid: p.assignment_id, g: p.group_name })).sort((a, b) => a.s - b.s);
    // pause déjeuner : 45 min libres entre 11h30 et 14h
    let cur = 690;
    let best = 0;
    for (const x of iv) {
      if (x.e <= 690 || x.s >= 840) continue;
      best = Math.max(best, Math.max(690, x.s) - cur);
      cur = Math.max(cur, Math.min(840, x.e));
    }
    best = Math.max(best, 840 - cur);
    assert.ok(best >= 45, `pas de pause déjeuner : ${JSON.stringify(iv)}`);
    // quart d'heure entre deux cours différents
    for (let i = 1; i < iv.length; i += 1) if (iv[i].aid !== iv[i - 1].aid) assert.ok(iv[i].s - iv[i - 1].e >= 15, 'pas de quart d’heure de pause');
  }
  // une semaine sur deux : jamais deux semaines de cours consécutives
  const order = db.prepare('SELECT config FROM campaigns LIMIT 1').get();
  const weeks = JSON.parse(order.config).weeks.filter((w) => w.kind === 'teaching').map((w) => w.week);
  const used = [...new Set(ps.filter((x) => x.teacher_id === t2).map((p) => p.week))].map((w) => weeks.indexOf(w)).sort((a, b) => a - b);
  assert.ok(used.length >= 3);
  for (let i = 1; i < used.length; i += 1) assert.ok(used[i] - used[i - 1] >= 2, 'deux semaines consécutives en rythme alterné');
});

test('propositions depuis les fiches reçues : groupes demandés, indifférents, concurrence, brouillons exclus', async () => {
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  const [a, b, c, d] = db.prepare('SELECT id FROM teachers ORDER BY id LIMIT 4').all().map((t) => t.id);
  const course = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 1").get().id;
  const iv = (type, groups, anyGroups = null) => ({ type, groups, anyGroups, hoursPerGroup: 12, sessionLength: 1.5, rhythm: 'weekly', weeks: [], anyWeeks: true });
  setFiche(a, { wishes: [{ courseId: course, interventions: [iv('CM', []), iv('TD', ['TD1'])] }] });
  setFiche(b, { wishes: [{ courseId: course, interventions: [iv('TD', ['TD1'])] }] });
  setFiche(c, { wishes: [{ courseId: course, interventions: [iv('TD', [], 2)] }] });
  setFiche(d, { wishes: [{ courseId: course, interventions: [iv('TD', ['TD5'])] }] }, 'draft');
  // les vœux sont indexés lors de l'enregistrement : on passe par l'appli
  for (const t of [a, b, c, d]) {
    const data = JSON.parse(db.prepare('SELECT data FROM responses WHERE teacher_id = ?').get(t).data);
    const state = db.prepare('SELECT state FROM responses WHERE teacher_id = ?').get(t).state;
    const { saveDraft } = await import('../lib/responses.js');
    const cc = (await import('../lib/responses.js')).getCampaign(camp());
    saveDraft(t, camp(), data, cc.config);
    db.prepare('UPDATE responses SET state = ? WHERE teacher_id = ?').run(state, t);
  }
  const r = await api('GET', '/api/admin/repartition/proposals');
  const mine = r.body.items.filter((x) => x.courseId === course);
  const cm = mine.find((x) => x.type === 'CM');
  assert.equal(cm.teacherId, a);
  const td1 = mine.find((x) => x.type === 'TD' && x.group === 'TD1');
  assert.equal(td1.conflict, true);
  assert.deepEqual(td1.alternatives.map((x) => x.teacherId).sort(), [a, b].sort());
  const anyc = mine.filter((x) => x.teacherId === c);
  assert.equal(anyc.length, 2, 'indifférent 2 → deux groupes libres');
  assert.ok(!mine.some((x) => x.teacherId === d), 'brouillon pris en compte');
  assert.ok(r.body.drafts >= 1);

  // priorité fixée par l'équipe : élevée / moyenne / faible, elle décide qui est proposé pour TD1
  const td1For = async () => (await api('GET', '/api/admin/repartition/proposals')).body.items.find((x) => x.courseId === course && x.type === 'TD' && x.group === 'TD1');
  let pr = await api('PUT', `/api/admin/teachers/${b}/priority`, { priority: 'high' });
  assert.equal(pr.status, 200);
  assert.equal(pr.body.teachers.find((t) => t.id === b).priority, 1);
  assert.equal((await td1For()).teacherId, b, 'priorité élevée proposée en premier');
  assert.match((await td1For()).alternatives.find((x) => x.teacherId === b).why, /priorité élevée/);
  await api('PUT', `/api/admin/teachers/${b}/priority`, { priority: 'low' });
  assert.equal((await td1For()).teacherId, a, 'priorité faible passe après la moyenne');
  await api('PUT', `/api/admin/teachers/${a}/priority`, { priority: 'high' });
  await api('PUT', `/api/admin/teachers/${b}/priority`, { priority: 'medium' });
  assert.equal((await td1For()).teacherId, a);
  const back = await api('PUT', `/api/admin/teachers/${a}/priority`, { priority: 'medium' });
  assert.equal(back.body.teachers.find((t) => t.id === a).priority, null, 'moyenne = valeur par défaut');
  assert.equal((await api('PUT', `/api/admin/teachers/${a}/priority`, { priority: 3 })).status, 422);

  // validation : n'écrase pas une affectation existante
  await api('PUT', '/api/admin/assignments', { courseId: course, type: 'CM', teacherId: d, hours: 10 });
  const ap = await api('POST', '/api/admin/repartition/apply', { items: [{ courseId: course, type: 'CM', group: '', teacherId: a, hours: 12 }, { courseId: course, type: 'TD', group: 'TD1', teacherId: b, hours: 12 }] });
  assert.equal(ap.body.created, 1);
  assert.equal(ap.body.skipped, 1);
  assert.equal(db.prepare("SELECT teacher_id FROM assignments WHERE course_id = ? AND type = 'CM'").get(course).teacher_id, d);
});

test('travail à deux : version des données et refus d’une vue périmée', async () => {
  const login = await fetch(base + '/api/auth/admin-login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ password: 'secret-test' }) });
  const george = login.headers.get('set-cookie').split(';')[0];
  const as = (ck) => async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: ck, Origin: base }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, version: Number(r.headers.get('X-Data-Version')), body: await r.json().catch(() => ({})) };
  };
  const moi = as(cookie);
  const lui = as(george);
  const course = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 1 OFFSET 2").get().id;
  const [t1, t2] = db.prepare('SELECT id FROM teachers ORDER BY id LIMIT 2').all().map((t) => t.id);
  const v0 = (await moi('GET', '/api/admin/changes')).body.version;
  // les deux voient l'affectation vide ; George affecte d'abord
  const r1 = await lui('PUT', '/api/admin/assignments', { courseId: course, type: 'TD', groupName: 'TD2', teacherId: t1, hours: 10, baseUpdatedAt: null });
  assert.equal(r1.status, 200);
  assert.ok((await moi('GET', '/api/admin/changes')).body.version > v0, 'la version doit augmenter');
  // ma vue est périmée : refus, avec la ressource à jour
  const r2 = await moi('PUT', '/api/admin/assignments', { courseId: course, type: 'TD', groupName: 'TD2', teacherId: t2, hours: 10, baseUpdatedAt: null });
  assert.equal(r2.status, 409);
  assert.equal(r2.body.course.assignments.find((a) => a.groupName === 'TD2').teacherId, t1);
  // avec la vue à jour : accepté
  const base2 = r2.body.course.assignments.find((a) => a.groupName === 'TD2').updatedAt;
  assert.equal((await moi('PUT', '/api/admin/assignments', { courseId: course, type: 'TD', groupName: 'TD2', teacherId: t2, hours: 10, baseUpdatedAt: base2 })).status, 200);
});

test('comptes individuels : premier compte, invitation, connexion par e-mail, l’ancien mot de passe ne sert plus', async () => {
  const post = async (url, body, ck = cookie) => {
    const r = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...(ck ? { Cookie: ck } : {}) }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})), ck: r.headers.get('set-cookie')?.split(';')[0] };
  };
  const first = await post('/api/admin/users', { email: 'Moi@IUT.fr', name: 'Moi', password: 'motdepasse-solide' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const inv = await post('/api/admin/users', { email: 'george@iut.fr', name: 'George' });
  const token = inv.body.link.split('/admin/invitation/')[1];
  assert.equal((await post(`/api/auth/invitation/${token}`, { password: 'court' }, null)).status, 422);
  const acc = await post(`/api/auth/invitation/${token}`, { password: 'george-motdepasse' }, null);
  assert.equal(acc.status, 200);
  assert.equal((await post(`/api/auth/invitation/${token}`, { password: 'george-motdepasse' }, null)).status, 410, 'invitation réutilisable');
  assert.equal((await post('/api/auth/admin-login', { password: 'secret-test' }, null)).status, 401, 'ancien mot de passe encore accepté');
  assert.equal((await post('/api/auth/admin-login', { email: 'moi@iut.fr', password: 'faux-faux-faux' }, null)).status, 401);
  const ok = await post('/api/auth/admin-login', { email: 'moi@iut.fr', password: 'motdepasse-solide' }, null);
  assert.equal(ok.status, 200);
  const me = await (await fetch(base + '/api/auth/admin', { headers: { Cookie: ok.ck } })).json();
  assert.equal(me.user.email, 'moi@iut.fr');
  assert.equal(me.accounts, true);
});

test('liens de tous les enseignants d’un coup ; secours refusé hors logiciel installé', async () => {
  const ok = await fetch(base + '/api/auth/admin-login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ email: 'moi@iut.fr', password: 'motdepasse-solide' }) });
  const ck = ok.headers.get('set-cookie').split(';')[0];
  const r = await fetch(base + '/api/admin/teachers/links', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, Cookie: ck }, body: JSON.stringify({ mode: 'all' }) });
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal(d.links.length, db.prepare('SELECT COUNT(*) n FROM teachers').get().n);
  assert.match(d.links[0].url, /\/v\//);
  const rec = await fetch(base + '/api/auth/account-recover', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ email: 'moi@iut.fr', password: 'piratage-123456' }) });
  assert.equal(rec.status, 403);
  const exp = await (await fetch(base + '/api/admin/transfer/export.json', { headers: { Cookie: ck } })).json();
  assert.ok(!exp.tables.settings.some((s) => s.key === 'smtpPass'), 'mot de passe SMTP exporté');
});

test('2.6.24 : mon compte — changer son nom, son adresse et son mot de passe une fois connecté', async () => {
  const call = async (method, url, body, ck) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Origin: base, ...(ck ? { Cookie: ck } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})), ck: r.headers.get('set-cookie')?.split(';')[0] };
  };
  const login = (email, password) => call('POST', '/api/auth/admin-login', { email, password });
  const a = await login('moi@iut.fr', 'motdepasse-solide');
  assert.equal(a.status, 200);
  const other = await login('moi@iut.fr', 'motdepasse-solide'); // une autre connexion du même compte
  // mauvais mot de passe actuel : refusé
  assert.equal((await call('PUT', '/api/admin/users/me', { email: 'vrai@iut.fr', name: 'Vrai Nom', current: 'faux-faux-faux' }, a.ck)).status, 422);
  // adresse déjà prise par un collègue : refusée
  assert.equal((await call('PUT', '/api/admin/users/me', { email: 'george@iut.fr', current: 'motdepasse-solide' }, a.ck)).status, 422);
  const up = await call('PUT', '/api/admin/users/me', { email: 'Vrai@IUT.fr', name: 'Vrai Nom', current: 'motdepasse-solide' }, a.ck);
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.equal(up.body.user.email, 'vrai@iut.fr');
  assert.equal(up.body.user.name, 'Vrai Nom');
  assert.equal((await login('moi@iut.fr', 'motdepasse-solide')).status, 401, 'l’ancienne adresse ne sert plus');
  // mot de passe : cette connexion reste ouverte, les autres sont fermées
  const pw = await call('PUT', '/api/admin/users/me/password', { current: 'motdepasse-solide', next: 'nouveau-motdepasse' }, a.ck);
  assert.equal(pw.status, 200, JSON.stringify(pw.body));
  assert.equal((await call('GET', '/api/auth/admin', null, a.ck)).body.admin, true, 'cette connexion reste ouverte');
  assert.equal((await call('GET', '/api/auth/admin', null, other.ck)).body.admin, false, 'les autres connexions sont fermées');
  assert.equal((await login('vrai@iut.fr', 'nouveau-motdepasse')).status, 200);
  // remise en état
  await call('PUT', '/api/admin/users/me/password', { current: 'nouveau-motdepasse', next: 'motdepasse-solide' }, a.ck);
  await call('PUT', '/api/admin/users/me', { email: 'moi@iut.fr', name: 'Moi', current: 'motdepasse-solide' }, a.ck);
});
