/** Proposition d'emploi du temps par niveau et export Hyperplanning. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-plan-'));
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
  const type = r.headers.get('content-type') || '';
  return { status: r.status, body: type.includes('json') ? await r.json() : await r.text() };
}

test('génère BUT1 sans conflit enseignant / groupe / salle, puis exporte', async () => {
  const [t1, t2] = db.prepare('SELECT id FROM teachers ORDER BY id LIMIT 2').all().map((t) => t.id);
  const courses = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 3").all().map((c) => c.id);
  // t1 : CM de la 1re ressource + TD1 de la 2e ; t2 : TD1 et TD2 de la 3e
  await api('PUT', '/api/admin/assignments', { courseId: courses[0], type: 'CM', teacherId: t1, hours: 10 });
  await api('PUT', '/api/admin/assignments', { courseId: courses[1], type: 'TD', groupName: 'TD1', teacherId: t1, hours: 15 });
  await api('PUT', '/api/admin/assignments', { courseId: courses[2], type: 'TD', groupName: 'TD1', teacherId: t2, hours: 15 });
  await api('PUT', '/api/admin/assignments', { courseId: courses[2], type: 'TD', groupName: 'TD2', teacherId: t2, hours: 15 });
  // t2 indisponible le lundi
  const avail = {};
  for (const s of ['08:30-10:00', '10:15-12:00', '12:00-13:30', '13:30-15:00', '15:00-17:00', '17:15-18:45']) avail[`MON|${s}`] = 'unavailable';
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, (SELECT id FROM campaigns LIMIT 1), 'draft', ?)").run(t2, JSON.stringify({ availability: avail }));

  const g = await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.equal(g.body.unplaced.length, 0, JSON.stringify(g.body.unplaced));
  // Heures placées = heures affectées (durée réelle des créneaux, tolérance 15 min, dépassement limité)
  const hoursOf = (slot) => { const [a, b] = slot.split('-').map((t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; }); return (b - a) / 60; };
  for (const as of db.prepare('SELECT * FROM assignments').all()) {
    const h = db.prepare('SELECT slot FROM placements WHERE assignment_id = ?').all(as.id).reduce((s, p) => s + hoursOf(p.slot), 0);
    assert.ok(h >= as.hours - 0.25 && h <= as.hours + 2, `${as.type} ${as.group_name} : ${h} h placées pour ${as.hours} h`);
  }

  const rows = db.prepare('SELECT p.*, a.teacher_id, a.group_name, a.type FROM placements p JOIN assignments a ON a.id = p.assignment_id').all();
  const seen = new Set();
  for (const p of rows) {
    const k = `${p.teacher_id}|${p.week}|${p.day}|${p.slot}`;
    assert.ok(!seen.has(k), 'enseignant en double');
    seen.add(k);
    if (p.teacher_id === t2) assert.notEqual(p.day, 'MON');
    if (p.room) {
      const rk = `R${p.room}|${p.week}|${p.day}|${p.slot}`;
      assert.ok(!seen.has(rk), 'salle en double');
      seen.add(rk);
    }
  }
  // Le CM ne chevauche aucun TD de la promo
  const cm = rows.filter((p) => p.type === 'CM').map((p) => `${p.week}|${p.day}|${p.slot}`);
  const td = new Set(rows.filter((p) => p.type === 'TD').map((p) => `${p.week}|${p.day}|${p.slot}`));
  assert.ok(cm.every((k) => !td.has(k)));

  const view = await api('GET', '/api/admin/planning?level=BUT1');
  assert.ok(view.body.sessions.length > 0);
  assert.equal(view.body.missing.length, 0);

  // Déplacement sur un créneau en conflit : refusé sans force
  const s = view.body.sessions[0];
  const other = rows.find((p) => p.teacher_id === s.teacherId && p.id !== s.id && p.week === s.week);
  if (other) {
    const mv = await api('PUT', `/api/admin/planning/sessions/${s.id}`, { day: other.day, slot: other.slot });
    assert.equal(mv.status, 409);
  }
  // Verrouillage conservé à la régénération
  await api('PUT', `/api/admin/planning/sessions/${s.id}`, { locked: true });
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.ok(db.prepare('SELECT locked FROM placements WHERE id = ?').get(s.id).locked);
  const total = db.prepare('SELECT COUNT(*) AS n FROM placements').get().n;
  assert.equal(g.body.placed, total);

  // Export : une ligne par cours régulier, colonnes configurables
  const csv = await api('GET', '/api/admin/planning/hyperplanning.csv?level=BUT1');
  assert.match(csv.body, /Semaines/);
  await api('PUT', '/api/admin/planning/export-config', { columns: ['code', 'type', 'jour', 'debut'], separator: ',', perSession: true });
  const csv2 = await api('GET', '/api/admin/planning/hyperplanning.csv?level=BUT1');
  const lines = csv2.body.replace('﻿', '').trim().split('\r\n');
  assert.ok(lines.length >= 20 && lines.length <= total + 1);
  assert.equal(lines[1].split(',').length, 4);
});

test('génération de tous les niveaux d’un coup', async () => {
  const r = await api('POST', '/api/admin/planning/generate', { level: 'all' });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body.byLevel), ['BUT1', 'BUT2', 'BUT3']);
  assert.ok(r.body.placed >= 0);
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM placements').get().n >= 20);
});

test('régressions : groupe inconnu vs CM, début en milieu de semaine, semaine de départ, salles renommées, saisie manuelle', async () => {
  const camp = db.prepare('SELECT id, config FROM campaigns LIMIT 1').get();
  const [t3, t4] = db.prepare('SELECT id FROM teachers ORDER BY id LIMIT 2 OFFSET 2').all().map((t) => t.id);
  const s3 = db.prepare("SELECT id FROM courses WHERE semester = 'S3' ORDER BY id LIMIT 2").all().map((c) => c.id);
  await api('PUT', '/api/admin/assignments', { courseId: s3[0], type: 'CM', teacherId: t3, hours: 6 });
  await api('PUT', '/api/admin/assignments', { courseId: s3[1], type: 'TD', groupName: 'TDX', teacherId: t4, hours: 6 });
  // BUT2 commence un mercredi ; t4 n'est disponible qu'à partir de la semaine 44 (vacances)
  const cfg = JSON.parse(camp.config);
  cfg.levels = cfg.levels.map((l) => (l.key === 'BUT2' ? { ...l, startOdd: '2026-09-09' } : l));
  db.prepare('UPDATE campaigns SET config = ? WHERE id = ?').run(JSON.stringify(cfg), camp.id);
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, ?, 'draft', ?)").run(t4, camp.id, JSON.stringify({ availableFromWeek: 44 }));
  const g = await api('POST', '/api/admin/planning/generate', { level: 'BUT2' });
  assert.equal(g.status, 200);
  const ps = db.prepare(`SELECT p.*, a.type, a.teacher_id FROM placements p JOIN assignments a ON a.id = p.assignment_id
                          JOIN courses c ON c.id = a.course_id WHERE c.semester = 'S3'`).all();
  const cm = new Set(ps.filter((p) => p.type === 'CM').map((p) => `${p.week}|${p.day}|${p.slot}`));
  assert.ok(ps.filter((p) => p.type === 'TD').every((p) => !cm.has(`${p.week}|${p.day}|${p.slot}`)), 'TDX en même temps que le CM');
  assert.ok(!ps.some((p) => p.week === 37 && (p.day === 'MON' || p.day === 'TUE')), 'séance avant le début du semestre');
  assert.ok(ps.filter((p) => p.teacher_id === t4).every((p) => p.week >= 45 || p.week < 30), 'semaine de départ ignorée');

  // Renommer une salle : les séances suivent
  const room = ps.find((p) => p.room)?.room;
  const r = db.prepare('SELECT * FROM rooms WHERE name = ?').get(room);
  await api('PUT', `/api/admin/rooms/${r.id}`, { name: `${room}-bis`, kind: r.kind, capacity: r.capacity, features: JSON.parse(r.features), busy: JSON.parse(r.busy), note: r.note || '' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM placements WHERE room = ?').get(room).n, 0);

  // Saisie manuelle : semaine hors cours, salle inconnue, valeur absurde
  const p = ps[0];
  assert.equal((await api('PUT', `/api/admin/planning/sessions/${p.id}`, { week: 99 })).status, 422);
  assert.equal((await api('PUT', `/api/admin/planning/sessions/${p.id}`, { week: 'abc' })).status, 422);
  assert.equal((await api('PUT', `/api/admin/planning/sessions/${p.id}`, { room: 'Salle fantôme' })).status, 422);
  assert.equal((await api('GET', '/api/admin/planning/hyperplanning.csv?level=BUT1%22x')).status, 422);
});
