/** Messages préparés (onglet Messages) : l'application n'envoie rien, elle rédige des e-mails complets à copier. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-messages-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.ADMIN_PASSWORD = 'secret-test';

const { db } = await import('../db/connection.js');
const { seed } = await import('../db/seed.js');
const { createApp } = await import('../index.js');
const { weekRanges } = await import('../lib/messages.js');

let server, base, cookie;
before(async () => {
  seed();
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(base + '/api/auth/admin-login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ password: 'secret-test' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(() => { server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function api(method, url, body) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
}
const prepare = (kind, ids, grouped = false) => api('POST', '/api/admin/messages/prepare', { kind, ids, grouped });

test('semaines regroupées', () => {
  assert.equal(weekRanges([38, 36, 37, 41, 43, 44, 45]), '36 à 38, 41, 43 à 45');
  assert.equal(weekRanges([2]), '2');
});

test('invitation, relance personnalisée ou groupée, accusé de réception, service, emploi du temps', async () => {
  const [t1, t2, t3] = db.prepare('SELECT id, email FROM teachers ORDER BY id LIMIT 3').all();
  const camp = db.prepare('SELECT id FROM campaigns LIMIT 1').get().id;

  // Situations et destinataires proposés
  let m = await api('GET', '/api/admin/messages');
  assert.equal(m.status, 200);
  assert.ok(m.body.kinds.invitation.suggested.includes(t1.id)); // jamais invité
  assert.equal(m.body.kinds.recu.eligible.length, 0);
  assert.match(m.body.signature, /équipe/i);

  // Signature personnalisée
  assert.equal((await api('PUT', '/api/admin/messages/signature', { signature: 'Équipe programme GEA\nIUT test' })).status, 200);

  // Invitation : destinataire, objet, lien personnel, signature ; « invité le » renseigné
  let r = await prepare('invitation', [t1.id]);
  assert.equal(r.status, 200);
  const inv = r.body.messages[0];
  assert.deepEqual(inv.to, [t1.email]);
  assert.match(inv.subject, /vœux/i);
  assert.match(inv.link, /\/v\/[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  assert.ok(inv.body.includes(inv.link) && inv.body.includes('Équipe programme GEA'));
  m = await api('GET', '/api/admin/messages');
  assert.ok(m.body.teachers.find((t) => t.id === t1.id).invitedAt);
  assert.ok(!m.body.kinds.invitation.suggested.includes(t1.id));

  // Relance : tient compte du brouillon
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data, updated_at) VALUES (?, ?, 'draft', '{}', ?)").run(t2.id, camp, new Date().toISOString());
  r = await prepare('relance', [t1.id, t2.id]);
  const r1 = r.body.messages.find((x) => x.teacherIds[0] === t1.id);
  const r2 = r.body.messages.find((x) => x.teacherIds[0] === t2.id);
  assert.match(r1.body, /pas encore reçu/);
  assert.match(r2.body, /commencée mais pas encore envoyée/);
  assert.ok(r2.link);
  // Relance groupée : un seul message, adresses en Cci, sans lien
  r = await prepare('relance', [t1.id, t2.id], true);
  assert.equal(r.body.messages.length, 1);
  assert.equal(r.body.messages[0].to.length, 0);
  assert.equal(r.body.messages[0].bcc.length, 2);
  assert.doesNotMatch(r.body.messages[0].body, /\/v\//);

  // Accusé de réception : récapitulatif de la fiche
  const course = db.prepare("SELECT id, code FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 1").get();
  const draft = { teacherStatus: 'MCF', wishes: [{ courseId: course.id, interventions: [{ type: 'CM', groups: [], hoursPerGroup: 10, sessionLength: 2, rhythm: 'weekly', weeks: [], anyWeeks: true }] }], availability: {}, exceptions: [] };
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data, submitted_at) VALUES (?, ?, 'submitted', ?, ?)").run(t3.id, camp, JSON.stringify(draft), new Date().toISOString());
  r = await prepare('recu', [t3.id]);
  assert.match(r.body.messages[0].subject, /reçue/);
  assert.ok(r.body.messages[0].body.includes(course.code));

  // Service : enseignements et total
  await fetch(base + '/api/admin/assignments', { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base }, body: JSON.stringify({ courseId: course.id, type: 'CM', teacherId: t3.id, hours: 10 }) });
  r = await prepare('service', [t3.id]);
  assert.ok(r.body.messages[0].body.includes(course.code));
  assert.match(r.body.messages[0].body, /Total : 10 h de face-à-face/);
  assert.equal(r.body.messages[0].link ?? null, null);

  // Emploi du temps : créneaux regroupés par semaines
  assert.equal((await api('POST', '/api/admin/planning/generate', { level: 'BUT1' })).status, 200);
  r = await prepare('edt', [t3.id]);
  const edt = r.body.messages[0].body;
  assert.match(edt, /semaines? \d+/);
  assert.match(edt, /du \d+(er)? \p{L}+ au \d+(er)? \p{L}+\)/u);
  assert.match(edt, /\d+h\d{2}–\d+h\d{2}/);
  assert.match(edt, /Total : \d+ séances?, 10 h/);

  // Modèle corrigé et enregistré par l'équipe, puis rétabli
  m = await api('GET', '/api/admin/messages');
  assert.match(m.body.templates.invitation.body, /\{lien\}/);
  assert.equal(m.body.templates.invitation.custom, false);
  assert.ok(m.body.templates.relance.vars.some((v) => v.name === 'situation'));
  let t = await api('PUT', '/api/admin/messages/templates/invitation', { subject: 'Fiche {campagne}', body: 'Salut {prénom} !\n{lien}\n{inconnue}\n{signature}' });
  assert.equal(t.status, 200);
  assert.equal(t.body.templates.invitation.custom, true);
  r = await prepare('invitation', [t1.id]);
  assert.match(r.body.messages[0].subject, /^Fiche /);
  assert.match(r.body.messages[0].body, /^Salut \p{L}+ !\nhttp.*\/v\/.*\n\{inconnue\}\nÉquipe programme GEA/u);
  assert.equal((await api('PUT', '/api/admin/messages/templates/invitation', { subject: '', body: 'x' })).status, 422);
  assert.equal((await api('PUT', '/api/admin/messages/templates/pirate', { subject: 'a', body: 'b' })).status, 404);
  t = await api('DELETE', '/api/admin/messages/templates/invitation');
  assert.equal(t.body.templates.invitation.custom, false);
  // Messages par défaut courts
  r = await prepare('invitation', [t1.id]);
  assert.ok(r.body.messages[0].body.split('\n').length <= 12, r.body.messages[0].body);

  // Situation inconnue refusée ; aucune route d'envoi
  assert.equal((await prepare('spam', [t1.id])).status, 422);
  assert.equal((await api('POST', '/api/admin/invite', { mode: 'all' })).status, 404);
});
