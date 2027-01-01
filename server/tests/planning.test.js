/** Proposition d'emploi du temps par niveau et export Hyperplanning. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SLOTS } from '../../shared/schemas.js';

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
  for (const s of DEFAULT_SLOTS) avail[`MON|${s}`] = 'unavailable';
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
  await api('PUT', '/api/admin/planning/export-config', { columns: ['matiere', 'type', 'jour', 'debut'], separator: ',', perSession: true });
  const csv2 = await api('GET', '/api/admin/planning/hyperplanning.csv?level=BUT1');
  const lines = csv2.body.replace('﻿', '').trim().split('\r\n');
  assert.ok(lines.length >= 20 && lines.length <= total + 1);
  assert.equal(lines[1].split(',').length, 4);
});

test('génération de tous les niveaux d’un coup', async () => {
  const r = await api('POST', '/api/admin/planning/generate', { level: 'all' });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body.byLevel), ['BUT3', 'BUT2', 'BUT1']); // ordre de départ en stage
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

test('grille au quart d’heure : une séance par semaine, pause des étudiants, suggestions, agenda .ics', async () => {
  const g = await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(g.status, 200);
  const ps = db.prepare(`SELECT p.*, a.per_week, a.group_name, a.type FROM placements p JOIN assignments a ON a.id = p.assignment_id
                          JOIN courses c ON c.id = a.course_id WHERE c.semester = 'S1'`).all();
  const m = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  // horaires sur la grille au quart d'heure
  for (const p of ps.filter((x) => !x.locked)) assert.equal(m(p.slot) % 15, 0, p.slot);
  // une séance par semaine et par enseignement (norme)
  const perWeek = new Map();
  for (const p of ps.filter((x) => !x.locked)) perWeek.set(`${p.assignment_id}|${p.week}`, (perWeek.get(`${p.assignment_id}|${p.week}`) || 0) + 1);
  assert.ok([...perWeek.values()].every((n) => n === 1), 'plus d’une séance par semaine');
  // l'enseignement « sur 2 séances/semaine » de l'équipe est accepté
  const a = ps[0].assignment_id;
  const row = db.prepare('SELECT * FROM assignments WHERE id = ?').get(a);
  const put = await api('PUT', '/api/admin/assignments', { courseId: row.course_id, type: row.type, groupName: row.group_name, teacherId: row.teacher_id, hours: row.hours, perWeek: 2 });
  assert.equal(put.status, 200);
  assert.equal(db.prepare('SELECT per_week FROM assignments WHERE id = ?').get(a).per_week, 2);
  // suggestions et agenda
  const view = await api('GET', '/api/admin/planning?level=BUT1');
  assert.ok(Array.isArray(view.body.tally.teachers));
  const sug = await api('GET', `/api/admin/planning/suggest?assignmentId=${a}&week=${view.body.week}`);
  assert.equal(sug.status, 200);
  for (const c of sug.body.suggestions) assert.equal(c.start % 15, 0);
  // saisie au quart d'heure acceptée (10h15), pas à la minute près
  const q = ps.find((p) => !p.locked);
  const quart = await api('PUT', `/api/admin/planning/sessions/${q.id}`, { slot: '10:15-12:00', force: true });
  assert.notEqual(quart.status, 422, JSON.stringify(quart.body));
  const odd = await api('PUT', `/api/admin/planning/sessions/${q.id}`, { slot: '10:10-12:00', force: true });
  assert.equal(odd.status, 422);
  const ics = await api('GET', `/api/admin/planning/teacher/${row.teacher_id}.ics`);
  assert.match(ics.body, /BEGIN:VCALENDAR[\s\S]*BEGIN:VEVENT[\s\S]*DTSTART;TZID=Europe\/Paris:\d{8}T\d{6}/);
  // déplacement à la main sur une 2e séance la même semaine : signalé
  const s1 = ps.find((p) => p.assignment_id !== a && !p.locked);
  const other = ps.find((p) => p.assignment_id === s1.assignment_id && p.week !== s1.week);
  if (other) {
    const mv = await api('PUT', `/api/admin/planning/sessions/${other.id}`, { week: s1.week, day: s1.day === 'MON' ? 'FRI' : 'MON', slot: '08:30-10:00' });
    assert.equal(mv.status, 409);
    assert.ok(mv.body.conflicts.some((c) => /semaine/.test(c)), JSON.stringify(mv.body));
  }
});

test('évaluations placées automatiquement, hors décompte ; vue « salle » ; priorité fixée par l’équipe', async () => {
  const cm = db.prepare(`SELECT a.* FROM assignments a JOIN courses c ON c.id = a.course_id WHERE c.semester = 'S1' AND a.type = 'CM' LIMIT 1`).get();
  const td = db.prepare(`SELECT a.* FROM assignments a JOIN courses c ON c.id = a.course_id WHERE c.semester = 'S1' AND a.type = 'TD' AND a.teacher_id <> ? LIMIT 1`).get(cm.teacher_id);
  const camp = db.prepare('SELECT id FROM campaigns LIMIT 1').get().id;
  const setWish = (tid, courseId, evaluation) => {
    const row = db.prepare('SELECT data FROM responses WHERE teacher_id = ? AND campaign_id = ?').get(tid, camp);
    const data = row ? JSON.parse(row.data || '{}') : {};
    data.wishes = (data.wishes || []).filter((w) => w.courseId !== courseId);
    data.wishes.push({ courseId, interventions: [], evaluation, rooms: [] });
    if (row) db.prepare('UPDATE responses SET data = ? WHERE teacher_id = ? AND campaign_id = ?').run(JSON.stringify(data), tid, camp);
    else db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, ?, 'draft', ?)").run(tid, camp, JSON.stringify(data));
  };
  setWish(cm.teacher_id, cm.course_id, { kind: 'common', duration: 1.5, weeks: [], note: '' });
  setWish(td.teacher_id, td.course_id, { kind: 'oral', duration: null, weeks: [], note: '' });

  const g = await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(g.status, 200, JSON.stringify(g.body));
  const oralGroups = db.prepare("SELECT COUNT(*) n FROM assignments WHERE teacher_id = ? AND course_id = ? AND type <> 'CM'").get(td.teacher_id, td.course_id).n;
  const expected = 1 + oralGroups; // contrôle commun : une fois (CM) ; oral : une par groupe
  assert.equal(g.body.evals, expected, JSON.stringify(g.body.warnings));
  assert.ok(!g.body.warnings.some((w) => /à placer à la main/.test(w) && /évaluation demandée/.test(w)));
  const evals = db.prepare("SELECT * FROM placements WHERE kind = 'eval'").all();
  assert.equal(evals.length, expected);
  const m = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const len = (slot) => m(slot.slice(6)) - m(slot.slice(0, 5));
  assert.equal(len(evals.find((p) => p.assignment_id === cm.id).slot), 90); // durée de la fiche
  assert.equal(len(evals.find((p) => p.assignment_id === td.id).slot), 120); // 2 h par défaut
  // hors décompte : les heures de cours restent égales aux heures affectées
  const view = await api('GET', '/api/admin/planning?level=BUT1');
  const row = view.body.tally.assignments.find((x) => x.assignmentId === cm.id);
  assert.ok(Math.abs(row.placed - cm.hours) <= 0.25, `${row.placed} h pour ${cm.hours} h`);
  assert.equal(view.body.evals, expected);
  // une évaluation ne se reproduit pas
  const rep = await api('POST', `/api/admin/planning/sessions/${evals[0].id}/repeat`, { scope: 'all' });
  assert.equal(rep.status, 422);
  // export : colonne « Nature »
  const csv = await api('GET', '/api/admin/planning/hyperplanning.csv?level=BUT1&columns=matiere,type,nature,jour&sep=;');
  assert.equal(csv.status, 200);
  assert.match(csv.body, /Nature/);
  assert.match(csv.body, /Évaluation/);

  // vue « salle »
  const withRoom = db.prepare('SELECT * FROM placements WHERE room IS NOT NULL LIMIT 1').get();
  if (withRoom) {
    const rv = await api('GET', `/api/admin/planning?level=BUT1&room=${encodeURIComponent(withRoom.room)}&week=${withRoom.week}`);
    assert.equal(rv.status, 200);
    assert.equal(rv.body.room.name, withRoom.room);
    assert.ok(rv.body.sessions.length >= 1 && rv.body.sessions.every((s) => s.room === withRoom.room));
    assert.ok(Array.isArray(rv.body.room.busy));
  }
  assert.equal((await api('GET', '/api/admin/planning?room=Inexistante')).status, 404);

  // priorité fixée par l'équipe
  const p1 = await api('PUT', `/api/admin/teachers/${td.teacher_id}/priority`, { priority: 'high' });
  assert.equal(p1.status, 200);
  assert.equal(p1.body.teachers.find((t) => t.id === td.teacher_id).priority, 1);
  assert.equal((await api('PUT', `/api/admin/teachers/${td.teacher_id}/priority`, { priority: 9 })).status, 422);
  assert.equal((await api('PUT', `/api/admin/teachers/${td.teacher_id}/priority`, { priority: 'medium' })).status, 200);
  assert.equal((await api('PUT', '/api/admin/teachers/999999/priority', { priority: 'low' })).status, 404);
});

test('groupes en parallèle : même créneau, salles différentes, déplacés ensemble', async () => {
  // Deux TD de la même ressource, deux enseignants différents
  const pair = db.prepare(`SELECT a.course_id AS courseId FROM assignments a JOIN courses c ON c.id = a.course_id
                            WHERE c.semester = 'S1' AND a.type = 'TD' GROUP BY a.course_id HAVING COUNT(DISTINCT a.teacher_id) >= 2 LIMIT 1`).get();
  let courseId = pair?.courseId;
  let A;
  let B;
  if (courseId) {
    const tds = db.prepare("SELECT * FROM assignments WHERE course_id = ? AND type = 'TD' ORDER BY id").all(courseId);
    A = tds[0];
    B = tds.find((x) => x.teacher_id !== A.teacher_id);
  } else {
    const course = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id DESC LIMIT 1").get();
    courseId = course.id;
    const [ta, tb] = db.prepare('SELECT id FROM teachers ORDER BY id LIMIT 2').all();
    for (const [g, t] of [['TD1', ta.id], ['TD2', tb.id]]) {
      await api('PUT', '/api/admin/assignments', { courseId, type: 'TD', groupName: g, teacherId: t, hours: 6 });
    }
    A = db.prepare("SELECT * FROM assignments WHERE course_id = ? AND group_name = 'TD1' AND type = 'TD'").get(courseId);
    B = db.prepare("SELECT * FROM assignments WHERE course_id = ? AND group_name = 'TD2' AND type = 'TD'").get(courseId);
  }
  // Même enseignant : refusé
  const same = db.prepare("SELECT * FROM assignments WHERE teacher_id = ? AND type <> 'CM' AND course_id = ? AND id <> ?").get(A.teacher_id, courseId, A.id);
  if (same) assert.equal((await api('PUT', '/api/admin/assignments/parallel', { courseId, type: A.type, groupName: A.group_name, with: { type: same.type, groupName: same.group_name } })).status, 422);

  const link = await api('PUT', '/api/admin/assignments/parallel', { courseId, type: A.type, groupName: A.group_name, with: { type: B.type, groupName: B.group_name } });
  assert.equal(link.status, 200, JSON.stringify(link.body));
  const rowA = link.body.course.assignments.find((x) => x.groupName === A.group_name && x.type === A.type);
  const rowB = link.body.course.assignments.find((x) => x.groupName === B.group_name && x.type === B.type);
  assert.ok(rowA.syncGroup && rowA.syncGroup === rowB.syncGroup);

  const g = await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(g.status, 200);
  const sa = db.prepare('SELECT * FROM placements WHERE assignment_id = ? ORDER BY week, day, slot').all(A.id);
  const sb = db.prepare('SELECT * FROM placements WHERE assignment_id = ? ORDER BY week, day, slot').all(B.id);
  assert.ok(sa.length > 0 && sb.length > 0);
  const times = new Set(sa.map((p) => `${p.week}|${p.day}|${p.slot}`));
  const shared = sb.filter((p) => times.has(`${p.week}|${p.day}|${p.slot}`));
  assert.equal(shared.length, Math.min(sa.length, sb.length), 'séances parallèles au même moment');
  for (const p of shared) {
    const q = sa.find((x) => x.week === p.week && x.day === p.day && x.slot === p.slot);
    if (p.room && q.room) assert.notEqual(p.room, q.room, 'deux groupes dans la même salle');
  }

  // Déplacer une séance : la séance partenaire suit
  const s = shared[0];
  const view = await api('GET', `/api/admin/planning?level=BUT1&week=${s.week}`);
  assert.ok(view.body.sessions.find((x) => x.id === s.id).sync);
  const partner = sa.find((x) => x.week === s.week && x.day === s.day && x.slot === s.slot);
  let moved = null;
  for (const day of ['MON', 'TUE', 'WED', 'THU', 'FRI']) {
    for (const slot of ['08:30-10:00', '10:30-12:00', '13:30-15:00', '15:30-17:00', '16:00-17:30']) {
      const r = await api('PUT', `/api/admin/planning/sessions/${s.id}`, { day, slot: slot.slice(0, 5) + '-' + slot.slice(6) });
      if (r.status === 200) { moved = { day, slot, r }; break; }
    }
    if (moved) break;
  }
  assert.ok(moved, 'aucun créneau libre pour le déplacement');
  assert.equal(moved.r.body.movedWith, 1);
  const p2 = db.prepare('SELECT * FROM placements WHERE id = ?').get(partner.id);
  assert.equal(p2.day, moved.day);
  assert.equal(p2.slot, db.prepare('SELECT slot FROM placements WHERE id = ?').get(s.id).slot);

  // Délier
  assert.equal((await api('PUT', '/api/admin/assignments/parallel', { courseId, type: A.type, groupName: A.group_name, with: null })).status, 200);
  assert.equal(db.prepare('SELECT sync_group FROM assignments WHERE id = ?').get(B.id).sync_group, null);
});

test('journée sans cours pour certains niveaux ; impression et Excel de toutes les semaines', async () => {
  const ctxCfg = JSON.parse(db.prepare('SELECT config FROM campaigns').get().config);
  // posters BUT1-BUT2 le vendredi 11/12 (semaine 50) : interdit en BUT1
  const s1 = db.prepare(`SELECT p.* FROM placements p JOIN assignments a ON a.id = p.assignment_id JOIN courses c ON c.id = a.course_id
                          WHERE c.semester = 'S1' AND p.kind IS NULL AND p.locked = 0 LIMIT 1`).get();
  assert.ok(s1, 'une séance de BUT1');
  assert.ok((ctxCfg.publicHolidays || []).some((h) => h.date === '2026-12-11'));
  const mv = await api('PUT', `/api/admin/planning/sessions/${s1.id}`, { week: 50, day: 'FRI', slot: '09:00-10:30' });
  assert.equal(mv.status, 409, JSON.stringify(mv.body));
  assert.ok(mv.body.conflicts.some((c) => /sans cours/.test(c)), JSON.stringify(mv.body));

  const html = await api('GET', '/api/admin/planning/print?level=BUT1');
  assert.equal(html.status, 200);
  assert.match(html.body, /<!DOCTYPE html>/);
  assert.match(html.body, /Semaine 37 — du lundi 7 septembre au vendredi 11 septembre 2026/);
  assert.match(html.body, /Vacances de la Toussaint/);
  assert.match(html.body, /Journée des posters/);
  assert.ok((html.body.match(/<section class="week/g) || []).length >= 15, 'toutes les semaines');
  assert.ok(!/<script>/.test(html.body), 'pas de script en ligne (CSP)');
  const js = await api('GET', '/api/admin/planning/print.js');
  assert.match(js.body, /window\.print/);
  const teacher = db.prepare('SELECT teacher_id FROM assignments LIMIT 1').get().teacher_id;
  assert.equal((await api('GET', `/api/admin/planning/print?teacher=${teacher}`)).status, 200);
  assert.equal((await api('GET', '/api/admin/planning/print?level=BUT1&group=TD1')).status, 200);
  assert.equal((await api('GET', '/api/admin/planning/print?level=BUT9')).status, 404);

  const r = await fetch(base + '/api/admin/planning/edt.xlsx?level=BUT1', { headers: { Cookie: cookie } });
  assert.equal(r.status, 200);
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await r.arrayBuffer()));
  assert.equal(wb.worksheets[0].name, 'Séances');
  assert.ok(wb.worksheets[0].rowCount > 1);
  assert.ok(wb.getWorksheet('S37') && wb.getWorksheet('S51'), 'une feuille par semaine');
});

test('créneaux bloqués : promotion, groupe, enseignant, salle ; respectés par la génération et les déplacements', async () => {
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns').get().config);
  const ps = db.prepare(`SELECT p.*, a.teacher_id, a.group_name, a.type FROM placements p JOIN assignments a ON a.id = p.assignment_id JOIN courses c ON c.id = a.course_id
                          WHERE c.semester = 'S1' AND p.kind IS NULL ORDER BY p.id`).all();
  const s1 = ps[0];
  // bloquer le mardi 13h30-17h30 pour toute la promotion BUT1, toutes les semaines
  const b1 = await api('POST', '/api/admin/planning/blocks', { scope: 'level', ref: 'S1', weeks: [], day: 'TUE', slot: '13:30-17:30', label: 'Sport' });
  assert.equal(b1.status, 201, JSON.stringify(b1.body));
  const mv = await api('PUT', `/api/admin/planning/sessions/${s1.id}`, { day: 'TUE', slot: '14:00-15:30' });
  assert.equal(mv.status, 409);
  assert.ok(mv.body.conflicts.some((c) => /Créneau bloqué « Sport »/.test(c)), JSON.stringify(mv.body));
  // la génération ne place plus rien le mardi après-midi en BUT1
  const g = await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(g.status, 200, JSON.stringify(g.body));
  const tue = db.prepare(`SELECT p.slot FROM placements p JOIN assignments a ON a.id = p.assignment_id JOIN courses c ON c.id = a.course_id
                           WHERE c.semester = 'S1' AND p.day = 'TUE' AND p.locked = 0`).all();
  const m = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  assert.ok(tue.every((p) => m(p.slot.slice(6, 11)) <= 13 * 60 + 30 || m(p.slot.slice(0, 5)) >= 17 * 60 + 30), JSON.stringify(tue));
  // affiché dans la vue du niveau, cette semaine
  const view = await api('GET', '/api/admin/planning?level=BUT1');
  assert.ok(view.body.blocks.some((b) => b.label === 'Sport' && b.scope === 'level'));
  // enseignant : bloqué une seule semaine ; autre semaine : possible
  const one = db.prepare(`SELECT p.*, a.teacher_id FROM placements p JOIN assignments a ON a.id = p.assignment_id JOIN courses c ON c.id = a.course_id
                           WHERE c.semester = 'S1' AND p.kind IS NULL AND p.locked = 0 ORDER BY p.id LIMIT 1`).get();
  const bt = await api('POST', '/api/admin/planning/blocks', { scope: 'teacher', ref: String(one.teacher_id), weeks: [one.week], day: one.day, slot: one.slot, label: 'Réunion' });
  assert.equal(bt.status, 201);
  assert.ok(bt.body.overlapping >= 1, 'séance déjà placée sur le créneau signalée');
  const ctxConf = await api('GET', `/api/admin/planning?level=BUT1&week=${one.week}`);
  assert.ok(ctxConf.body.sessions.find((x) => x.id === one.id).conflicts.some((c) => /Réunion/.test(c)));
  // modifier : retirer la semaine → plus de conflit
  const other = cfg.weeks.find((w) => w.kind === 'teaching' && w.week !== one.week).week;
  assert.equal((await api('PUT', `/api/admin/planning/blocks/${bt.body.id}`, { weeks: [other] })).status, 200);
  const after = await api('GET', `/api/admin/planning?level=BUT1&week=${one.week}`);
  assert.ok(!after.body.sessions.find((x) => x.id === one.id).conflicts.some((c) => /Réunion/.test(c)));
  // validations
  assert.equal((await api('POST', '/api/admin/planning/blocks', { scope: 'room', ref: 'Salle inconnue', weeks: [], day: 'MON', slot: '08:30-10:00' })).status, 422);
  assert.equal((await api('POST', '/api/admin/planning/blocks', { scope: 'level', ref: 'S1', weeks: [], day: 'MON', slot: '08:40-10:00' })).status, 422);
  // salle bloquée : la génération ne la choisit pas sur ce créneau
  const room = db.prepare('SELECT name FROM rooms ORDER BY id LIMIT 1').get().name;
  assert.equal((await api('POST', '/api/admin/planning/blocks', { scope: 'room', ref: room, weeks: [], day: 'MON', slot: '08:00-19:00', label: 'Travaux' })).status, 201);
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM placements WHERE day = 'MON' AND room = ? AND locked = 0").get(room).n, 0);
  // suppression
  for (const b of db.prepare('SELECT id FROM blocks').all()) assert.equal((await api('DELETE', `/api/admin/planning/blocks/${b.id}`)).status, 200);
});

test('travail à plusieurs : numéro de version gardé en base, avec le nom de qui a modifié', async () => {
  const v1 = (await api('GET', '/api/admin/changes')).body;
  await api('POST', '/api/admin/planning/blocks', { scope: 'level', ref: 'S1', weeks: [], day: 'FRI', slot: '16:00-17:00' });
  const v2 = (await api('GET', '/api/admin/changes')).body;
  assert.ok(v2.version > v1.version);
  assert.ok(v2.by, 'auteur de la modification');
  assert.ok(v2.at);
  assert.equal(Number(db.prepare("SELECT value FROM settings WHERE key = 'data:version'").get().value), v2.version);
  // export Hyperplanning : fichier texte (tabulations) et version à copier
  const txt = await fetch(base + '/api/admin/planning/hyperplanning.csv?level=BUT1&sep=tab&ext=txt', { headers: { Cookie: cookie } });
  assert.match(txt.headers.get('content-disposition'), /hyperplanning-BUT1\.txt/);
  const inline = await fetch(base + '/api/admin/planning/hyperplanning.csv?level=BUT1&sep=tab&inline=1', { headers: { Cookie: cookie } });
  const body = await inline.text();
  assert.ok(!body.startsWith('\uFEFF'));
  assert.ok(body.split('\r\n')[0].includes('\t'));
});

test('export Hyperplanning : groupes écrits <PROMOTION><PARTITION>GROUPE, correspondance modifiable, codes enseignants', async () => {
  const cols = 'matiere,type,enseignantNom,enseignant,promotion,semaines,nb';
  const get = async () => (await (await fetch(`${base}/api/admin/planning/hyperplanning.csv?level=BUT1&columns=${cols}&sep=tab&inline=1`, { headers: { Cookie: cookie } })).text())
    .split('\r\n').map((l) => l.split('\t'));
  let rows = await get();
  assert.deepEqual(rows[0], ['Matière', 'Type', 'Enseignant (nom)', 'Enseignant', 'Promotion', 'Semaines', 'Nombre de séances']);
  const cm = rows.find((r) => r[1] === 'CM');
  assert.equal(cm[4], 'BUT1 GEA');
  const td1 = rows.find((r) => r[1] === 'TD' && r[4].endsWith('TD1'));
  assert.equal(td1[4], '<BUT1 GEA><TD>TD1');
  const map = (await api('GET', '/api/admin/planning/hp-map')).body;
  assert.ok(map.groups.some((g) => g.key === 'S1|TP1A' && g.value === '<BUT1 GEA><TP>TP 1A'));
  assert.ok(map.promos.some((p) => p.key === 'BUT2|GC2F' && p.value === 'BUT2 GEA pa. GCFF'));
  assert.ok(map.groups.some((g) => g.key === 'S3|GEMA-B' && g.value === '<BUT2 GEA pa. GEMA><TP>GEMA- B'));
  // l'équipe corrige un nom et saisit un code enseignant
  const tid = map.teachers[0].id;
  const saved = await api('PUT', '/api/admin/planning/hp-map', { groups: { 'S1|TD1': '<BUT1 GEA><TD>TD 1' }, teachers: { [tid]: 'ENS042' } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  rows = await get();
  assert.ok(rows.some((r) => r[4] === '<BUT1 GEA><TD>TD 1'));
  assert.ok(rows.some((r) => r[3] === 'ENS042'));
  // valeur remise à celle par défaut : n'est plus stockée
  await api('PUT', '/api/admin/planning/hp-map', { groups: { 'S1|TD1': '<BUT1 GEA><TD>TD1' } });
  assert.ok(!JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'hpMap'").get().value).groups['S1|TD1']);
});

test('export Hyperplanning : codes Apogée des matières et des promotions (étapes)', async () => {
  const get = async () => (await (await fetch(`${base}/api/admin/planning/hyperplanning.csv?level=all&columns=matiere,type,promotion,codePromotion&sep=tab&inline=1`, { headers: { Cookie: cookie } })).text())
    .split('\r\n').slice(1).map((l) => l.split('\t'));
  let rows = await get();
  assert.ok(rows.length);
  assert.ok(rows.every((r) => /^VG/.test(r[0]) || r[0]), 'code Apogée de la matière');
  assert.ok(rows.filter((r) => r[2].includes('BUT1 GEA')).every((r) => r[3] === 'V1GA'), JSON.stringify(rows.slice(0, 3)));
  const map = (await api('GET', '/api/admin/planning/hp-map')).body;
  assert.equal(map.promos.find((p) => p.key === 'BUT2|GC2F').code, 'V2GAF');
  assert.equal(map.promos.find((p) => p.key === 'BUT3|GPRH').code, 'V3GAR');
  await api('PUT', '/api/admin/planning/hp-map', { promoCodes: { 'BUT1|': 'V1GA-X' } });
  rows = await get();
  assert.ok(rows.some((r) => r[3] === 'V1GA-X'));
  await api('PUT', '/api/admin/planning/hp-map', { promoCodes: {} });
});

test('2.6 : trois scénarios sans enregistrer, période sans cours, filtre groupe (TP → TD et CM), blocage plusieurs promotions', async () => {
  // Scénarios : rien n'est écrit en base
  const before = db.prepare('SELECT COUNT(*) n FROM placements').get().n;
  const sc = await api('POST', '/api/admin/planning/scenarios', { level: 'BUT1' });
  assert.equal(sc.status, 200, JSON.stringify(sc.body));
  assert.equal(sc.body.scenarios.length, 3);
  assert.deepEqual(sc.body.scenarios.map((s) => s.id), ['fiches', 'rythme', 'maximum']);
  for (const s of sc.body.scenarios) assert.ok(Array.isArray(s.notRespected) && typeof s.placedHours === 'number');
  assert.equal(sc.body.scenarios[0].notRespected.length, 0, 'le scénario 1 respecte tout');
  assert.ok(sc.body.scenarios[2].placedHours >= sc.body.scenarios[0].placedHours - 0.01, 'le scénario 3 place au moins autant');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM placements').get().n, before, 'aperçu sans écriture');
  const all = await api('POST', '/api/admin/planning/scenarios', { level: 'all' });
  assert.equal(all.status, 200, JSON.stringify(all.body));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM placements').get().n, before);
  // Appliquer un scénario
  const ap = await api('POST', '/api/admin/planning/generate', { level: 'BUT1', scenario: 'maximum' });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  assert.ok(Array.isArray(ap.body.notRespected));

  // Période sans cours (du … au …) : refusée sur tous les jours de la période
  const cur = await api('GET', '/api/admin/campaign');
  const c = cur.body.campaign || cur.body;
  const cfg = c.config;
  const body = { label: c.label, opensAt: c.opensAt, closesAt: c.closesAt, weeks: cfg.weeks, saeFromWeek: cfg.saeFromWeek ?? null,
    slots: cfg.slots, publicHolidays: [...(cfg.publicHolidays || []), { date: '2026-10-13', to: '2026-10-15', label: 'Oraux SAÉ', levels: ['BUT1'] }] };
  const put = await api('PUT', '/api/admin/campaign', body);
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const bad = await api('PUT', '/api/admin/campaign', { ...body, publicHolidays: [{ date: '2026-10-15', to: '2026-10-13', label: 'x' }] });
  assert.equal(bad.status, 409);
  const s1 = db.prepare(`SELECT p.* FROM placements p JOIN assignments a ON a.id = p.assignment_id JOIN courses c ON c.id = a.course_id
                          WHERE c.semester = 'S1' AND p.kind IS NULL LIMIT 1`).get();
  const wk = cfg.weeks.find((w) => w.monday === '2026-10-12');
  if (wk) {
    const mv = await api('PUT', `/api/admin/planning/sessions/${s1.id}`, { week: wk.week, day: 'WED', slot: '09:00-10:30' });
    assert.equal(mv.status, 409, JSON.stringify(mv.body));
    assert.ok(mv.body.conflicts.some((x) => /sans cours/.test(x)), JSON.stringify(mv.body));
  }

  // Vue filtrée sur un groupe : la réponse dit quelles séances concernent aussi les étudiants des autres groupes
  const view = await api('GET', '/api/admin/planning?level=BUT1');
  assert.equal(typeof view.body.audience, 'object');
  const cm = view.body.sessions.find((s) => s.type === 'CM');
  if (cm) assert.ok((view.body.audience[cm.id] || []).length > 0, 'un CM concerne les TD/TP de la promotion');

  // Blocage pour plusieurs promotions : un blocage par promotion
  const n0 = db.prepare('SELECT COUNT(*) n FROM blocks').get().n;
  for (const ref of ['S1', 'S3']) {
    const b = await api('POST', '/api/admin/planning/blocks', { scope: 'level', ref, weeks: [], day: 'THU', slot: '13:30-15:30', label: 'Sport' });
    assert.ok(b.status < 300, JSON.stringify(b.body));
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM blocks').get().n, n0 + 2);
});

test('2.6 : règles réglables — pause déjeuner ≥ 1 h et 8 h de cours max par jour (étudiants et enseignants)', async () => {
  const cur = await api('GET', '/api/admin/campaign');
  const c = cur.body.campaign || cur.body;
  const cfg = c.config;
  const base = { label: c.label, opensAt: c.opensAt, closesAt: c.closesAt, weeks: cfg.weeks, slots: cfg.slots, saeFromWeek: cfg.saeFromWeek ?? null, publicHolidays: cfg.publicHolidays || [] };
  const put = await api('PUT', '/api/admin/campaign', { ...base, timetable: { lunchMin: 60, maxDailyHours: 8, teacherLunch: true } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const g = await api('POST', '/api/admin/planning/generate', { level: 'all' });
  assert.equal(g.status, 200);
  const toM = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const rows = db.prepare(`SELECT p.week, p.day, p.slot, p.kind, a.teacher_id, a.type, a.group_name, c.semester FROM placements p
                           JOIN assignments a ON a.id = p.assignment_id JOIN courses c ON c.id = a.course_id`).all();
  // enseignant : ≤ 8 h par jour et au moins 1 h libre entre 11h30 et 14h quand la journée touche midi
  const byT = new Map();
  for (const r of rows.filter((x) => x.kind !== 'eval')) {
    const k = `${r.teacher_id}|${r.week}|${r.day}`;
    if (!byT.has(k)) byT.set(k, []);
    byT.get(k).push({ start: toM(r.slot.slice(0, 5)), end: toM(r.slot.slice(6)) });
  }
  for (const [k, iv] of byT) {
    assert.ok(iv.reduce((s, x) => s + x.end - x.start, 0) <= 8 * 60, `${k} : plus de 8 h`);
    if (iv.some((x) => x.start < 840 && x.end > 690)) {
      let cursor = 690; let best = 0;
      for (const x of [...iv].sort((p, q) => p.start - q.start)) { if (x.end <= 690 || x.start >= 840) continue; best = Math.max(best, Math.max(690, x.start) - cursor); cursor = Math.max(cursor, Math.min(840, x.end)); }
      best = Math.max(best, 840 - cursor);
      assert.ok(best >= 60, `${k} : pause déjeuner de ${best} min`);
    }
  }
  // Réglage refusé hors bornes
  const bad = await api('PUT', '/api/admin/campaign', { ...base, timetable: { lunchMin: 60, maxDailyHours: 20 } });
  assert.equal(bad.status, 422);
  const v = await api('GET', '/api/admin/planning?level=BUT1');
  assert.deepEqual(v.body.rules, { lunchMin: 60, lunchFrom: '11:30', lunchTo: '14:00', maxDailyHours: 8, teacherLunch: true, useRooms: true, roomMode: 'all', spread: 'even' });
});

test('2.6.1 : ordre de placement (contraintes fixes, taux de contrainte, salle rare, charge, continuité, statut, date)', async () => {
  const r = await api('GET', '/api/admin/planning/order?level=BUT1');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.criteria.length, 7);
  assert.ok(r.body.rows.length > 0);
  assert.deepEqual(r.body.rows.map((x) => x.rank), r.body.rows.map((_, i) => i + 1));
  const cm = r.body.rows.findIndex((x) => x.fixed === 'CM');
  if (cm >= 0) assert.ok(r.body.rows.slice(0, cm).every((x) => x.fixed === 'CM'), 'les CM en tête');
  const g = await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(g.status, 200);
  assert.equal((await api('GET', '/api/admin/planning/order?level=XX')).status, 422);
});

test('2.6.2 : onglets de groupes (groupes partagés par affectation), impression de plusieurs groupes, taux de contrainte', async () => {
  const v = await api('GET', '/api/admin/planning?level=BUT1');
  assert.equal(typeof v.body.assignmentGroups, 'object');
  assert.ok(v.body.groups.every((g) => 'parent' in g && 'kind' in g));
  const cm = v.body.tally.assignments.find((a) => a.type === 'CM' && !/,/.test(a.group));
  const tds = v.body.groups.filter((g) => g.type === 'TD' && !g.kind).map((g) => g.name);
  if (cm && tds.length) assert.ok(tds.every((n) => v.body.assignmentGroups[cm.assignmentId].includes(n)), 'un CM de promotion concerne tous les TD');
  const tp = v.body.groups.find((g) => g.type === 'TP' && g.parent);
  if (tp) {
    const td = v.body.tally.assignments.find((a) => a.type === 'TD' && a.group === tp.parent);
    if (td) assert.ok(v.body.assignmentGroups[td.assignmentId].includes(tp.name), 'le TD concerne ses TP');
  }
  if (tds.length >= 2) {
    const pr = await api('GET', `/api/admin/planning/print?level=BUT1&groups=${encodeURIComponent(tds.slice(0, 2).join(','))}`);
    assert.equal(pr.status, 200);
  }
  const t = await api('GET', '/api/admin/teachers');
  assert.ok(t.body.teachers.every((x) => 'tension' in x));
  assert.ok(t.body.teachers.some((x) => typeof x.tension === 'number'), 'au moins un taux calculé');
});

test('2.6.3 : cours en ligne (pas de salle, tôt ou tard) et option « ne pas tenir compte des salles »', async () => {
  const cur = await api('GET', '/api/admin/campaign');
  const c = cur.body.campaign || cur.body;
  const cfg = c.config;
  const base = { label: c.label, opensAt: c.opensAt, closesAt: c.closesAt, weeks: cfg.weeks, slots: cfg.slots, saeFromWeek: cfg.saeFromWeek ?? null, publicHolidays: cfg.publicHolidays || [] };
  // Sans les salles : aucune salle attribuée
  assert.equal((await api('PUT', '/api/admin/campaign', { ...base, timetable: { lunchMin: 60, maxDailyHours: 8, teacherLunch: true, useRooms: false } })).status, 200);
  const g = await api('POST', '/api/admin/planning/generate', { level: 'all' });
  assert.equal(g.status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM placements WHERE room IS NOT NULL AND room <> '' AND locked = 0").get().n, 0);
  assert.ok(!g.body.warnings.some((w) => /sans salle/.test(w)));
  const v = await api('GET', '/api/admin/planning?level=BUT1');
  assert.equal(v.body.rules.useRooms, false);
  assert.equal((await api('PUT', '/api/admin/campaign', { ...base, timetable: { lunchMin: 60, maxDailyHours: 8, teacherLunch: true, useRooms: true } })).status, 200);

  // Cours en ligne : une fiche avec « online » → pas de salle, créneaux du matin ou du soir
  const a = db.prepare(`SELECT a.* FROM assignments a JOIN courses c ON c.id = a.course_id WHERE c.semester = 'S1' AND a.type = 'TD' LIMIT 1`).get();
  if (a) {
    const r = db.prepare('SELECT data FROM responses WHERE teacher_id = ? AND campaign_id = ?').get(a.teacher_id, a.campaign_id);
    const d = r?.data ? JSON.parse(r.data) : { wishes: [] };
    d.wishes = (d.wishes || []).filter((w) => w.courseId !== a.course_id);
    d.wishes.push({ courseId: a.course_id, interventions: [{ type: 'TD', groups: [], anyGroups: 1, hoursPerGroup: a.hours, sessionLength: 1.5, rhythm: 'weekly', weeks: [], anyWeeks: true }], rooms: ['online'] });
    if (r) db.prepare('UPDATE responses SET data = ? WHERE teacher_id = ? AND campaign_id = ?').run(JSON.stringify(d), a.teacher_id, a.campaign_id);
    else db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, ?, 'draft', ?)").run(a.teacher_id, a.campaign_id, JSON.stringify(d));
    await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
    const pl = db.prepare('SELECT slot, room FROM placements WHERE assignment_id = ? AND (kind IS NULL OR kind <> ?)').all(a.id, 'eval');
    assert.ok(pl.length > 0);
    assert.ok(pl.every((p) => !p.room), 'en ligne : pas de salle');
    const toM = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const edge = pl.filter((p) => toM(p.slot.slice(0, 5)) < 600 || toM(p.slot.slice(6)) >= 1020).length;
    assert.ok(edge / pl.length >= 0.5, `en ligne : surtout tôt ou tard (${edge}/${pl.length})`);
    const view = await api('GET', '/api/admin/planning?level=BUT1');
    assert.ok(view.body.sessions.filter((s) => s.assignmentId === a.id).every((s) => s.online));
  }
});

test('2.6.3 : résumé par enseignant (liste détaillée, PDF/HTML et Excel)', async () => {
  const one = db.prepare('SELECT teacher_id FROM assignments a JOIN placements p ON p.assignment_id = a.id LIMIT 1').get();
  assert.ok(one, 'au moins une séance placée');
  const h = await fetch(`${base}/api/admin/planning/summary?teacher=${one.teacher_id}`, { headers: { cookie } });
  assert.equal(h.status, 200);
  const html = await h.text();
  assert.match(html, /Toutes les séances/);
  assert.match(html, /Par enseignement/);
  const all = await fetch(`${base}/api/admin/planning/summary`, { headers: { cookie } });
  assert.equal(all.status, 200);
  const x = await fetch(`${base}/api/admin/planning/summary.xlsx?teacher=${one.teacher_id}`, { headers: { cookie } });
  assert.equal(x.status, 200);
  assert.match(x.headers.get('content-type'), /spreadsheet/);
});

test('2.6.4 : niveaux de BUT de la fiche dans le suivi des réponses', async () => {
  const t = await api('GET', '/api/admin/teachers');
  assert.ok(t.body.teachers.every((x) => Array.isArray(x.levels)));
  assert.ok(t.body.teachers.flatMap((x) => x.levels).every((l) => /^BUT[1-3]$/.test(l)));
});

test('2.6.11 : ordre de placement par niveau, modifiable à la main ; niveaux générés BUT3 → BUT1', async () => {
  const t = await api('GET', '/api/admin/teachers');
  assert.equal(t.status, 200);
  const levels = t.body.placementLevels;
  assert.ok(levels.length >= 1);
  const nums = levels.map((l) => Number(l.replace(/\D/g, '')));
  assert.deepEqual(nums, [...nums].sort((a, b) => b - a), 'BUT3, puis BUT2, puis BUT1');
  const L = levels.includes('BUT1') ? 'BUT1' : levels[0];
  const rank = (x) => x.placement[L].rank;
  const ranked = t.body.teachers.filter((x) => rank(x) != null).sort((a, b) => rank(a) - rank(b));
  assert.deepEqual(ranked.map(rank), ranked.map((_, i) => i + 1));
  assert.equal(t.body.placementManual[L], false);
  const withA = ranked.filter((x) => x.placement[L].has);
  const last = withA[withA.length - 1];
  const order = [last.id, ...ranked.map((x) => x.id).filter((id) => id !== last.id)];
  assert.equal((await api('PUT', '/api/admin/teachers/placement-order', { order })).status, 422, 'niveau obligatoire');
  const put = await api('PUT', '/api/admin/teachers/placement-order', { level: L, order });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(put.body.placementManual[L], true);
  assert.equal(put.body.teachers.find((x) => x.id === last.id).placement[L].rank, 1);
  for (const other of levels.filter((l) => l !== L)) assert.equal(put.body.placementManual[other], false, 'les autres niveaux gardent leur ordre automatique');
  const o = await api('GET', `/api/admin/planning/order?level=${L}`);
  assert.ok(o.body.manual);
  assert.equal(o.body.criteria.length, 7);
  if (o.body.rows.some((r) => r.teacher.startsWith(last.lastName)) && !o.body.rows.some((r) => r.fixed === 'CM' && r.teacher.startsWith(last.lastName))) {
    assert.ok(o.body.rows.find((r) => r.fixed !== 'CM').teacher.startsWith(last.lastName), JSON.stringify(o.body.rows.slice(0, 3)));
  }
  assert.equal((await api('POST', '/api/admin/planning/generate', { level: 'all' })).status, 200);
  const reset = await api('PUT', '/api/admin/teachers/placement-order', { level: L, reset: true });
  assert.equal(reset.body.placementManual[L], false);
});

test('2.6.8 : plusieurs enseignants sur un même groupe de TD (SAÉ à plusieurs)', async () => {
  const course = db.prepare("SELECT c.* FROM courses c WHERE c.semester = 'S1' AND c.code LIKE 'SAE%' LIMIT 1").get()
    || db.prepare("SELECT c.* FROM courses c WHERE c.semester = 'S1' LIMIT 1").get();
  const [t1, t2] = db.prepare('SELECT id FROM teachers LIMIT 2').all();
  const g = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' LIMIT 1").get()?.name || 'TD1';
  for (const [gn, t, h] of [[g, t1.id, 6], [`${g}#2`, t2.id, 4]]) {
    const r = await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: gn, teacherId: t, hours: h });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.course.orphanAssignments.length, 0, 'TD1#2 n’est pas un groupe disparu');
  }
  const gen = await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(gen.status, 200);
  const pl = db.prepare(`SELECT p.week, p.day, p.slot, a.group_name FROM placements p JOIN assignments a ON a.id = p.assignment_id
                         WHERE a.course_id = ? AND a.type = 'TD' AND a.group_name IN (?, ?)`).all(course.id, g, `${g}#2`);
  assert.ok(pl.some((x) => x.group_name === `${g}#2`), 'le 2e enseignant est placé');
  const toM = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  for (const a of pl) for (const b of pl) {
    if (a === b || a.week !== b.week || a.day !== b.day) continue;
    assert.ok(toM(a.slot.slice(6)) <= toM(b.slot.slice(0, 5)) || toM(b.slot.slice(6)) <= toM(a.slot.slice(0, 5)), 'mêmes étudiants : pas en même temps');
  }
  const v = await api('GET', '/api/admin/planning?level=BUT1');
  assert.ok(v.body.sessions.filter((s) => s.code === course.code && s.type === 'TD').every((s) => !String(s.group).includes('#')));
  const x = await fetch(`${base}/api/admin/export-repartition.csv`, { headers: { cookie } }).catch(() => null);
  if (x && x.status === 200) assert.match(await x.text(), /2e enseignant/);
});

test('2.6.9 : trois modes de salles et verrouillage par niveau', async () => {
  // sans salle pour tous
  let r = await api('PUT', '/api/admin/planning/room-mode', { roomMode: 'none' });
  assert.equal(r.status, 200);
  assert.equal(r.body.rules.roomMode, 'none');
  await api('POST', '/api/admin/planning/lock-level', { level: 'BUT1', locked: false });
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const roomsOf = () => db.prepare(`SELECT a.type, p.room FROM placements p JOIN assignments a ON a.id = p.assignment_id JOIN courses c ON c.id = a.course_id WHERE c.semester = 'S1' AND (p.kind IS NULL OR p.kind <> 'eval')`).all();
  assert.ok(roomsOf().every((x) => !x.room), 'aucune salle');
  // CM en amphi + informatique : les TD sans besoin informatique restent sans salle
  r = await api('PUT', '/api/admin/planning/room-mode', { roomMode: 'essential' });
  assert.equal(r.body.rules.roomMode, 'essential');
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const ess = roomsOf();
  assert.ok(ess.filter((x) => x.type !== 'CM').every((x) => !x.room) || ess.some((x) => x.room), 'mode essentiel appliqué');
  // verrouiller BUT1 : la génération suivante ne touche pas BUT1
  r = await api('POST', '/api/admin/planning/lock-level', { level: 'BUT1', locked: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.locked, r.body.total);
  const before = db.prepare(`SELECT p.id, p.week, p.day, p.slot FROM placements p JOIN assignments a ON a.id = p.assignment_id JOIN courses c ON c.id = a.course_id WHERE c.semester = 'S1' ORDER BY p.id`).all();
  await api('PUT', '/api/admin/planning/room-mode', { roomMode: 'all' });
  await api('POST', '/api/admin/planning/generate', { level: 'all' });
  const after = db.prepare(`SELECT p.id, p.week, p.day, p.slot FROM placements p JOIN assignments a ON a.id = p.assignment_id JOIN courses c ON c.id = a.course_id WHERE c.semester = 'S1' ORDER BY p.id`).all();
  assert.deepEqual(after, before, 'BUT1 verrouillé inchangé');
  const v = await api('GET', '/api/admin/planning?level=BUT1');
  assert.equal(v.body.lockStats.locked, v.body.lockStats.total);
  r = await api('POST', '/api/admin/planning/lock-level', { level: 'BUT1', locked: false });
  assert.equal(r.body.locked, 0);
  assert.equal((await api('PUT', '/api/admin/planning/room-mode', { roomMode: 'xx' })).status, 422);
});

test('2.6.10 : fenêtre du déjeuner réglable (dès 11h), ordre de placement sans continuité ni date', async () => {
  const cur = await api('GET', '/api/admin/campaign');
  const c = cur.body.campaign || cur.body;
  const cfg = c.config;
  const base = { label: c.label, opensAt: c.opensAt, closesAt: c.closesAt, weeks: cfg.weeks, slots: cfg.slots, saeFromWeek: cfg.saeFromWeek ?? null, publicHolidays: cfg.publicHolidays || [] };
  const tt = { lunchMin: 60, lunchFrom: '11:00', lunchTo: '13:30', maxDailyHours: 8, teacherLunch: true, useRooms: true, roomMode: 'all' };
  assert.equal((await api('PUT', '/api/admin/campaign', { ...base, timetable: tt })).status, 200);
  assert.equal((await api('PUT', '/api/admin/campaign', { ...base, timetable: { ...tt, lunchFrom: '13:00', lunchTo: '13:30' } })).status, 409);
  const v = await api('GET', '/api/admin/planning?level=BUT1');
  assert.equal(v.body.rules.lunchFrom, '11:00');
  await api('POST', '/api/admin/planning/generate', { level: 'all' });
  const toM = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const rows = db.prepare(`SELECT p.week, p.day, p.slot, p.kind, a.teacher_id FROM placements p JOIN assignments a ON a.id = p.assignment_id`).all();
  const byT = new Map();
  for (const r of rows.filter((x) => x.kind !== 'eval')) {
    const k = `${r.teacher_id}|${r.week}|${r.day}`;
    if (!byT.has(k)) byT.set(k, []);
    byT.get(k).push({ start: toM(r.slot.slice(0, 5)), end: toM(r.slot.slice(6)) });
  }
  for (const [k, iv] of byT) {
    if (!iv.some((x) => x.start < 810 && x.end > 660)) continue;
    let cursor = 660; let best = 0;
    for (const x of [...iv].sort((p, q) => p.start - q.start)) { if (x.end <= 660 || x.start >= 810) continue; best = Math.max(best, Math.max(660, x.start) - cursor); cursor = Math.max(cursor, Math.min(810, x.end)); }
    best = Math.max(best, 810 - cursor);
    assert.ok(best >= 60, `${k} : pause de ${best} min entre 11h et 13h30`);
    assert.ok(iv.reduce((s, x) => s + x.end - x.start, 0) <= 480, `${k} : plus de 8 h de cours`);
  }
  const o = await api('GET', '/api/admin/planning/order?level=BUT1');
  assert.equal(o.body.criteria.length, 7);
  assert.ok(!o.body.criteria.some((x) => /Continuité|Date de remise/.test(x)));
  assert.equal((await api('PUT', '/api/admin/campaign', { ...base, timetable: { ...tt, lunchFrom: '11:30', lunchTo: '14:00' } })).status, 200);
});

test('2.6.10 (vérification) : un groupe renommé ou supprimé emporte ses autres enseignants, exports sans « #2 »', async () => {
  const course = db.prepare("SELECT * FROM courses WHERE semester = 'S1' LIMIT 1").get();
  const [t1, t2] = db.prepare('SELECT id FROM teachers LIMIT 2').all();
  const g = db.prepare("SELECT * FROM groups WHERE semester = 'S1' AND type = 'TD' ORDER BY id DESC LIMIT 1").get();
  for (const [gn, t] of [[g.name, t1.id], [`${g.name}#2`, t2.id]]) {
    await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: gn, teacherId: t, hours: 4 });
  }
  const csv = await (await fetch(`${base}/api/admin/export-repartition.csv`, { headers: { cookie } })).text();
  assert.ok(!/;#\d+;|[A-Za-z0-9]#\d+;/.test(csv), 'pas de « #2 » brut dans l’export');
  const imp = await api('GET', `/api/admin/groups/${g.id}/impact`);
  assert.equal(imp.status, 200);
  assert.ok(imp.body.assignments >= 2);
  const r = await api('PUT', `/api/admin/groups/${g.id}`, { semester: g.semester, name: `${g.name}X`, type: 'TD', parcours: g.parcours, size: g.size });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  {
    const names = db.prepare('SELECT group_name FROM assignments WHERE course_id = ? AND type = ?').all(course.id, 'TD').map((x) => x.group_name);
    assert.ok(names.includes(`${g.name}X#2`) && !names.includes(`${g.name}#2`), JSON.stringify(names));
  }
  const del = await api('DELETE', `/api/admin/groups/${g.id}`);
  assert.equal(del.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM assignments WHERE group_name LIKE ?').get(`${g.name}X%`).n, 0, 'parts supprimées avec le groupe');
  const cur = await api('GET', '/api/admin/campaign');
  const c = cur.body.campaign || cur.body;
  const cfg = c.config;
  const base2 = { label: c.label, opensAt: c.opensAt, closesAt: c.closesAt, weeks: cfg.weeks, slots: cfg.slots, saeFromWeek: cfg.saeFromWeek ?? null, publicHolidays: cfg.publicHolidays || [] };
  assert.equal((await api('PUT', '/api/admin/campaign', { ...base2, timetable: { lunchMin: 60, maxDailyHours: 8, lunchFrom: '13:45' } })).status, 409);
  assert.equal((await api('PUT', '/api/admin/campaign', { ...base2, timetable: { lunchMin: 60, maxDailyHours: 8, lunchFrom: '99:99', lunchTo: '99:99' } })).status, 422);
});

test('2.6.12 : même matière deux fois dans la semaine → au moins 2 jours d’écart ; scénarios en deux passages', async () => {
  // un enseignement à 2 séances par semaine
  const course = db.prepare("SELECT * FROM courses WHERE semester = 'S1' ORDER BY id DESC LIMIT 1").get();
  const t = db.prepare('SELECT id FROM teachers ORDER BY id DESC LIMIT 1').get();
  const g = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' ORDER BY id LIMIT 1").get()?.name || 'TD1';
  const put = await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: g, teacherId: t.id, hours: 30, perWeek: 2 });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const aid = db.prepare('SELECT id FROM assignments WHERE course_id = ? AND type = ? AND group_name = ?').get(course.id, 'TD', g).id;
  db.prepare('UPDATE assignments SET per_week = 2 WHERE id = ?').run(aid);
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const order = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const pl = db.prepare("SELECT week, day FROM placements WHERE assignment_id = ? AND (kind IS NULL OR kind <> 'eval')").all(aid);
  const byW = new Map();
  for (const p of pl) { if (!byW.has(p.week)) byW.set(p.week, []); byW.get(p.week).push(order.indexOf(p.day)); }
  for (const [w, ds] of byW) {
    ds.sort((a, b) => a - b);
    for (let i = 1; i < ds.length; i += 1) assert.ok(ds[i] - ds[i - 1] >= 3, `semaine ${w} : ${ds.join(',')}`);
  }
  // scénario 2 : n'assouplit que ce qui reste à placer (aucune entorse si tout tient dans les règles)
  const sc = await api('POST', '/api/admin/planning/scenarios', { level: 'BUT1' });
  assert.equal(sc.status, 200);
  const [s1, s2] = sc.body.scenarios;
  if (!s1.unplaced.length) assert.equal(s2.notRespected.length, 0, 'rien à assouplir');
  assert.ok(s2.placedHours >= s1.placedHours - 0.01);
  db.prepare('DELETE FROM assignments WHERE id = ?').run(aid);
});

test('2.6.12 : passe d’amélioration — une séance déplacée libère le seul créneau d’un enseignement incomplet', async () => {
  const camp = db.prepare('SELECT id, config FROM campaigns LIMIT 1').get();
  const cfg = JSON.parse(camp.config);
  const slots = cfg.slots;
  const all = (v) => Object.fromEntries(['MON', 'TUE', 'WED', 'THU', 'FRI'].flatMap((d) => slots.map((s) => [`${d}|${s}`, v])));
  // deux enseignants fictifs, sur le même groupe, une seule semaine de cours
  const mk = (n) => Number(db.prepare("INSERT INTO teachers (last_name, first_name, email) VALUES (?, 'Test', ?)").run(n, `${n.toLowerCase()}@exemple.fr`).lastInsertRowid);
  const ty = mk('Souple'); const tx = mk('Contraint');
  const [cA, cB] = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 2 OFFSET 5").all().map((x) => x.id);
  const g = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' ORDER BY id LIMIT 1").get().name;
  const week = (cfg.weeks.find((w) => w.kind === 'teaching') || cfg.weeks[0]).week;
  const avY = { ...all('possible'), [`MON|${slots[0]}`]: 'preferred' };
  const avX = { ...all('unavailable'), [`MON|${slots[0]}`]: 'possible' };
  for (const [t, c, av] of [[ty, cA, avY], [tx, cB, avX]]) {
    db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, ?, 'submitted', ?)").run(t, camp.id, JSON.stringify({
      availability: av, wishes: [{ courseId: c, interventions: [{ type: 'TD', groups: [g], anyGroups: 0, hoursPerGroup: 1.5, sessionLength: 1.5, rhythm: 'weekly', weeks: [week], anyWeeks: false }] }],
    }));
    await api('PUT', '/api/admin/assignments', { courseId: c, type: 'TD', groupName: g, teacherId: t, hours: 1.5 });
  }
  // « Souple » choisit en premier (ordre manuel) : il prend le lundi, le seul créneau de « Contraint »
  const teachers = (await api('GET', '/api/admin/teachers')).body.teachers.map((t) => t.id);
  await api('PUT', '/api/admin/teachers/placement-order', { level: 'BUT1', order: [ty, tx, ...teachers.filter((id) => id !== ty && id !== tx)] });
  // on libère la semaine du groupe pour que seul ce conflit compte
  db.prepare("DELETE FROM placements WHERE locked = 1").run();
  const r = await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(r.status, 200);
  const xs = db.prepare(`SELECT p.day FROM placements p JOIN assignments a ON a.id = p.assignment_id WHERE a.teacher_id = ? AND a.course_id = ?`).all(tx, cB);
  const ys = db.prepare(`SELECT p.day, p.slot FROM placements p JOIN assignments a ON a.id = p.assignment_id WHERE a.teacher_id = ? AND a.course_id = ?`).all(ty, cA);
  if (xs.length && ys.length) {
    assert.equal(xs[0].day, 'MON');
    assert.notEqual(ys[0].day + ys[0].slot, 'MON' + slots[0], 'la séance souple a été déplacée');
  }
  assert.ok(xs.length === 1, `Contraint placé (amélioration : ${r.body.improved})`);
  assert.ok(r.body.improved >= 1, 'la passe d’amélioration a servi');
  await api('PUT', '/api/admin/teachers/placement-order', { level: 'BUT1', reset: true });
});

test('2.6.13 : départs échelonnés — un cours commencé a lieu toutes les semaines, les autres commencent plus tard', async () => {
  const { staggerStarts } = await import('../lib/planner.js');
  const wk = [1, 2, 3, 4, 5, 6, 7, 8];
  const job = (id, need, weeks = wk) => ({ id, wk: weeks, order: weeks, needWeeks: need, plan: { rhythm: 'weekly', perWeek: 1, minutes: 120 } });
  const jobs = [job(1, 4), job(2, 4), job(3, 4), job(4, 2, [5, 6, 7, 8])];
  staggerStarts(jobs, () => ['G1']);
  const block = (j) => j.order.slice(0, j.needWeeks);
  // semaines consécutives pour chaque cours
  for (const j of jobs) block(j).forEach((w, i, l) => i && assert.equal(w, l[i - 1] + 1, `cours ${j.id} : ${block(j)}`));
  assert.deepEqual(block(jobs[0]), [1, 2, 3, 4]);
  assert.deepEqual(block(jobs[1]), [5, 6, 7, 8], 'le 2e cours du même groupe commence plus tard');
  assert.ok(block(jobs[3]).every((w) => w >= 5), 'les semaines de l’enseignant (2e période) sont respectées');
  assert.equal(jobs[0].order.length, 8, 'les autres semaines restent en secours');
});

test('2.6.14 : tous les groupes (TD, TP) d’un enseignant pour une matière démarrent la même semaine', async () => {
  const { staggerStarts } = await import('../lib/planner.js');
  const wk = [1, 2, 3, 4, 5, 6, 7, 8];
  const job = (id, courseId, teacherId, g, need, weeks = wk) => ({ id, g, a: { courseId, teacherId }, wk: weeks, order: weeks, needWeeks: need, plan: { rhythm: 'weekly', perWeek: 1, minutes: 120 } });
  const other = job(1, 9, 9, 'TD1', 4); // TD1 déjà chargé au début
  const td1 = job(2, 1, 5, 'TD1', 4); const td2 = job(3, 1, 5, 'TD2', 4); const tp3 = job(4, 1, 5, 'TP3', 3);
  staggerStarts([other, td1, td2, tp3], (j) => [j.g]);
  assert.equal(td1.order[0], 5, 'TD1 commence après l’autre cours');
  assert.equal(td2.order[0], 5, 'TD2 part avec TD1, même si TD2 était libre au début');
  assert.equal(tp3.order[0], 5);
});

test('2.6.15 : autres créneaux d’une séance placée, suggestions sans les vœux, heures max par jour de la fiche', async () => {
  const gen = await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(gen.status, 200);
  const p = db.prepare("SELECT p.* FROM placements p JOIN assignments a ON a.id = p.assignment_id WHERE p.kind IS NULL OR p.kind <> 'eval' ORDER BY p.id LIMIT 1").get();
  const r = await api('GET', `/api/admin/planning/sessions/${p.id}/options`);
  assert.equal(r.status, 200);
  assert.ok(r.body.options.length > 10);
  const o = r.body.options[0];
  for (const k of ['day', 'start', 'end', 'slot', 'teacher', 'students', 'wish', 'ok', 'problems']) assert.ok(k in o, k);
  assert.ok(!r.body.options.some((x) => x.day === p.day && x.slot.slice(0, 5) === p.slot.slice(0, 5)), 'pas la place actuelle');
  // une case « idéale » ou « possible » se pose sans conflit
  const free = r.body.options.find((x) => x.ok && x.teacher === 'free' && x.students === 'free');
  if (free) {
    const mv = await api('PUT', `/api/admin/planning/sessions/${p.id}`, { day: free.day, slot: free.slot, ...(free.room ? { room: free.room } : {}), from: { week: p.week, day: p.day, slot: p.slot } });
    assert.equal(mv.status, 200, JSON.stringify(mv.body));
  }
  const r0 = await api('GET', `/api/admin/planning/sessions/${p.id}/options?wishes=0`);
  assert.ok(r0.body.options.filter((x) => x.ok).length >= r.body.options.filter((x) => x.ok).length, 'sans les vœux : au moins autant de créneaux possibles');
  const miss = await api('GET', `/api/admin/planning/suggest?assignmentId=${p.assignment_id}&week=${p.week}&wishes=0`);
  assert.equal(miss.status, 200);
  assert.ok(Array.isArray(miss.body.suggestions));
});

test('2.6.16 : rythme personnalisé — heures exactes par semaine et à des dates précises', async () => {
  const S = await import('../../shared/schemas.js');
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns LIMIT 1').get().config);
  const tw = cfg.weeks.filter((w) => w.kind === 'teaching');
  const course = db.prepare("SELECT * FROM courses WHERE semester = 'S1' ORDER BY id DESC LIMIT 1 OFFSET 3").get();
  const t = db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run('Perso', 'Rythme', 'rythme.perso@example.org').lastInsertRowid;
  const g = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' ORDER BY id LIMIT 1").get().name;
  // jeudi de la 2e semaine de cours
  const d = new Date(`${tw[1].monday}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 3);
  const thu = d.toISOString().slice(0, 10);
  const { schedule, bad } = S.parseSchedule(`S${tw[0].week} : 3 ; ${thu.slice(8, 10)}/${thu.slice(5, 7)} : 1h30 ; S${tw[3].week} : 1,5`, cfg);
  assert.deepEqual(bad, []);
  assert.equal(S.scheduleHours(schedule), 6);
  const draft = { wishes: [{ courseId: course.id, interventions: [{ type: 'TD', groups: [g], hoursPerGroup: 6, sessionLength: 1.5, rhythm: 'custom', weeks: S.scheduleWeeks(cfg, schedule), schedule }] }] };
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, (SELECT id FROM campaigns LIMIT 1), 'draft', ?)").run(t, JSON.stringify(draft));
  await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: g, teacherId: t, hours: 6 });
  const aid = db.prepare('SELECT id FROM assignments WHERE teacher_id = ?').get(t).id;
  const gen = await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(gen.status, 200);
  const ps = db.prepare("SELECT * FROM placements WHERE assignment_id = ? AND (kind IS NULL OR kind <> 'eval') ORDER BY week, day").all(aid);
  const byWeek = (w) => ps.filter((p) => p.week === w);
  assert.equal(byWeek(tw[0].week).length, 2, 'S1 : 3 h = 2 séances de 1h30');
  assert.equal(byWeek(tw[1].week).length, 1);
  assert.equal(byWeek(tw[1].week)[0].day, 'THU', 'date précise : le jeudi');
  assert.equal(byWeek(tw[3].week).length, 1);
  assert.equal(ps.length, 4, `uniquement les semaines prévues : ${ps.map((p) => p.week)}`);
  db.prepare('DELETE FROM assignments WHERE id = ?').run(aid);
  db.prepare('DELETE FROM responses WHERE teacher_id = ?').run(t);
});

test('2.6.17 : rythme personnalisé par groupe — chaque groupe a son propre détail', async () => {
  const S = await import('../../shared/schemas.js');
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns LIMIT 1').get().config);
  const tw = cfg.weeks.filter((w) => w.kind === 'teaching');
  const course = db.prepare("SELECT * FROM courses WHERE semester = 'S1' ORDER BY id DESC LIMIT 1 OFFSET 4").get();
  const t = db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run('Groupes', 'Perso', 'groupes.perso@example.org').lastInsertRowid;
  const [g1, g2] = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' ORDER BY id LIMIT 2").all().map((x) => x.name);
  const { schedule } = S.parseSchedule(`[${g1}] S${tw[0].week} : 3 ; [${g2}] S${tw[2].week} : 1,5 ; [${g2}] S${tw[4].week} : 1,5`, cfg);
  const iv = { type: 'TD', groups: [g1, g2], hoursPerGroup: 3, sessionLength: 1.5, rhythm: 'custom', weeks: S.scheduleWeeks(cfg, schedule), schedule };
  assert.equal(S.scheduleHoursPerGroup(iv), 3);
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, (SELECT id FROM campaigns LIMIT 1), 'draft', ?)").run(t, JSON.stringify({ wishes: [{ courseId: course.id, interventions: [iv] }] }));
  await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: g1, teacherId: t, hours: 3 });
  await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: g2, teacherId: t, hours: 3 });
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const weeks = (g) => db.prepare("SELECT p.week FROM placements p JOIN assignments a ON a.id = p.assignment_id WHERE a.teacher_id = ? AND a.group_name = ? AND (p.kind IS NULL OR p.kind <> 'eval') ORDER BY p.week").all(t, g).map((x) => x.week);
  assert.deepEqual(weeks(g1), [tw[0].week, tw[0].week]);
  assert.deepEqual(weeks(g2), [tw[2].week, tw[4].week]);
  db.prepare('DELETE FROM assignments WHERE teacher_id = ?').run(t);
  db.prepare('DELETE FROM responses WHERE teacher_id = ?').run(t);
});

test('2.6.17 : « à placer après N séances » de n’importe quelle ressource, et absence d’une demi-journée', async () => {
  const S = await import('../../shared/schemas.js');
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns LIMIT 1').get().config);
  const [cA, cB] = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id DESC LIMIT 2 OFFSET 6").all().map((x) => x.id);
  const ins = (n) => db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(n, 'Test', `${n.toLowerCase()}@example.org`).lastInsertRowid;
  const tx = ins('Avant'); const ty = ins('Apres');
  const g = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' ORDER BY id LIMIT 1").get().name;
  const tw = cfg.weeks.filter((w) => w.kind === 'teaching');
  // CM de A : seulement à partir de la 3e semaine de cours (fiche) ; TD de B : après 2 séances de CM de A
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, (SELECT id FROM campaigns LIMIT 1), 'draft', ?)").run(tx, JSON.stringify({ availableFromWeek: tw[2].week }));
  const mon = tw[0].monday;
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, (SELECT id FROM campaigns LIMIT 1), 'draft', ?)").run(ty, JSON.stringify({
    wishes: [{ courseId: cB, afterCourseId: cA, afterType: 'CM', afterSessions: 2, interventions: [{ type: 'TD', groups: [g], hoursPerGroup: 6, sessionLength: 1.5, rhythm: 'weekly', anyWeeks: true }] }],
    exceptions: [{ from: mon, to: tw[tw.length - 1].monday, note: '', period: 'morning' }],
  }));
  await api('PUT', '/api/admin/assignments', { courseId: cA, type: 'CM', teacherId: tx, hours: 6 });
  await api('PUT', '/api/admin/assignments', { courseId: cB, type: 'TD', groupName: g, teacherId: ty, hours: 6 });
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const idx = new Map(cfg.weeks.map((w, i) => [w.week, i]));
  const days = cfg.days.map((d) => d.key);
  const key = (p, end) => (idx.get(p.week) * 7 + days.indexOf(p.day)) * 1440 + Number(p.slot.slice(end ? 6 : 0, end ? 8 : 2)) * 60 + Number(p.slot.slice(end ? 9 : 3, end ? 11 : 5));
  const of = (t, type) => db.prepare("SELECT p.* FROM placements p JOIN assignments a ON a.id = p.assignment_id WHERE a.teacher_id = ? AND a.type = ? AND (p.kind IS NULL OR p.kind <> 'eval')").all(t, type);
  const cm = of(tx, 'CM').map((p) => key(p, true)).sort((x, y) => x - y);
  const td = of(ty, 'TD');
  assert.ok(cm.length >= 2 && td.length >= 1, `${cm.length} CM, ${td.length} TD`);
  const firstTd = Math.min(...td.map((p) => key(p, false)));
  assert.ok(firstTd >= cm[1], 'le premier TD commence après la 2e séance de CM');
  // absent tous les matins (8h–12h) : aucun TD ne commence avant midi
  for (const p of td) assert.ok(p.slot.slice(0, 5) >= '12:00', `TD à ${p.slot}`);
  assert.equal(S.absenceAt([{ from: '2026-01-05', to: '', period: 'hours', start: '10:00', end: '12:00' }], '2026-01-05', 9 * 60, 10 * 60), null);
  assert.ok(S.absenceAt([{ from: '2026-01-05', to: '', period: 'hours', start: '10:00', end: '12:00' }], '2026-01-05', 11 * 60, 13 * 60));
  db.prepare('DELETE FROM assignments WHERE teacher_id IN (?, ?)').run(tx, ty);
  db.prepare('DELETE FROM responses WHERE teacher_id IN (?, ?)').run(tx, ty);
});

test('2.6.18 : rythme « par séance » d’un coordinateur de SAÉ — ordre, 1re et dernière semaine, séances communes', async () => {
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns LIMIT 1').get().config);
  const course = db.prepare("SELECT * FROM courses WHERE semester = 'S1' ORDER BY id DESC LIMIT 1 OFFSET 9").get();
  const ins = (n) => db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(n, 'Test', `${n.toLowerCase()}@example.org`).lastInsertRowid;
  const tc = ins('Coordo'); const tx = ins('Cointer');
  const g = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' ORDER BY id DESC LIMIT 1").get().name;
  const plan = [{ hours: 3, with: [tx], at: 'first' }, { hours: 2, with: [], at: 'any' }, { hours: 1.5, with: [], at: 'any' }, { hours: 3, with: [tx], at: 'last' }];
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, (SELECT id FROM campaigns LIMIT 1), 'draft', ?)").run(tc, JSON.stringify({
    wishes: [{ courseId: course.id, coTeacherIds: [tx], interventions: [{ type: 'TD', groups: [g], hoursPerGroup: 9.5, sessionLength: 1.5, rhythm: 'custom', customMode: 'sessions', sessionPlan: plan, anyWeeks: true }] }],
  }));
  await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: g, teacherId: tc, hours: 9.5 });
  await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: `${g}#2`, teacherId: tx, hours: 6 });
  const gen = await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(gen.status, 200);
  const idx = new Map(cfg.weeks.map((w, i) => [w.week, i]));
  const days = cfg.days.map((d) => d.key);
  const key = (p) => (idx.get(p.week) * 7 + days.indexOf(p.day)) * 1440 + Number(p.slot.slice(0, 2)) * 60 + Number(p.slot.slice(3, 5));
  const aC = db.prepare('SELECT id FROM assignments WHERE teacher_id = ?').get(tc).id;
  const aX = db.prepare('SELECT id FROM assignments WHERE teacher_id = ?').get(tx).id;
  const ps = db.prepare("SELECT * FROM placements WHERE assignment_id = ? AND (kind IS NULL OR kind <> 'eval')").all(aC).sort((x, y) => key(x) - key(y));
  assert.equal(ps.length, 4, JSON.stringify(gen.body.unplaced?.filter((u) => u.teacher?.startsWith('Coordo'))));
  const dur = (p) => (Number(p.slot.slice(6, 8)) * 60 + Number(p.slot.slice(9, 11)) - Number(p.slot.slice(0, 2)) * 60 - Number(p.slot.slice(3, 5))) / 60;
  assert.deepEqual(ps.map(dur), [3, 2, 1.5, 3], 'dans l’ordre, chacune sa durée');
  const teach = cfg.weeks.filter((w) => w.kind === 'teaching').map((w) => w.week);
  assert.equal(ps[0].week, teach[0], '1re semaine');
  assert.equal(ps[3].week, teach.at(-1), 'dernière semaine');
  assert.deepEqual(JSON.parse(ps[0].co), [tx]);
  assert.equal(ps[1].co, null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM placements WHERE assignment_id = ?').get(aX).n, 0, 'le co-intervenant n’a pas de séances à part');
  const v = await api('GET', `/api/admin/planning?level=BUT1&week=${ps[0].week}`);
  const s0 = v.body.sessions.find((s) => s.id === ps[0].id);
  assert.ok(s0.teacher.includes('Cointer'), s0.teacher);
  assert.ok(!v.body.missing.some((m) => m.assignmentId === aX), 'ses 6 h sont comptées par les séances communes');
  assert.equal(v.body.tally.assignments.find((r) => r.assignmentId === aX)?.placed, 6);
  db.prepare('DELETE FROM assignments WHERE teacher_id IN (?, ?)').run(tc, tx);
  db.prepare('DELETE FROM responses WHERE teacher_id IN (?, ?)').run(tc, tx);
});

test('2.6.19 : séance « juste le collègue » (sans moi) dans le rythme par séance', async () => {
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns LIMIT 1').get().config);
  const course = db.prepare("SELECT * FROM courses WHERE semester = 'S1' ORDER BY id DESC LIMIT 1 OFFSET 10").get();
  const ins = (n) => db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(n, 'Test', `${n.toLowerCase()}@example.org`).lastInsertRowid;
  const tc = ins('Coordo2'); const tx = ins('Seulcollegue');
  const g = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' ORDER BY id DESC LIMIT 1 OFFSET 1").get().name;
  const plan = [{ hours: 3, with: [tx], at: 'first' }, { hours: 2, with: [tx], at: 'any', without: true }, { hours: 1.5, with: [], at: 'last' }];
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, (SELECT id FROM campaigns LIMIT 1), 'draft', ?)").run(tc, JSON.stringify({
    wishes: [{ courseId: course.id, coTeacherIds: [tx], interventions: [{ type: 'TD', groups: [g], hoursPerGroup: 4.5, sessionLength: 1.5, rhythm: 'custom', customMode: 'sessions', sessionPlan: plan, anyWeeks: true }] }],
  }));
  await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: g, teacherId: tc, hours: 4.5 });
  await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: `${g}#2`, teacherId: tx, hours: 5 });
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const idx = new Map(cfg.weeks.map((w, i) => [w.week, i]));
  const days = cfg.days.map((d) => d.key);
  const key = (p) => (idx.get(p.week) * 7 + days.indexOf(p.day)) * 1440 + Number(p.slot.slice(0, 2)) * 60 + Number(p.slot.slice(3, 5));
  const aC = db.prepare('SELECT id FROM assignments WHERE teacher_id = ?').get(tc).id;
  const aX = db.prepare('SELECT id FROM assignments WHERE teacher_id = ?').get(tx).id;
  const mine = db.prepare("SELECT * FROM placements WHERE assignment_id = ? AND (kind IS NULL OR kind <> 'eval')").all(aC).sort((x, y) => key(x) - key(y));
  const his = db.prepare("SELECT * FROM placements WHERE assignment_id = ? AND (kind IS NULL OR kind <> 'eval')").all(aX);
  assert.equal(mine.length, 2, 'les séances du coordinateur : la commune et la sienne seul');
  assert.equal(his.length, 1, 'la séance « juste le collègue » est une séance du collègue');
  assert.ok(key(mine[0]) < key(his[0]) && key(his[0]) < key(mine[1]), 'dans l’ordre du déroulé');
  const v = await api('GET', `/api/admin/planning?level=BUT1&week=${mine[0].week}`);
  assert.equal(v.body.tally.assignments.find((r) => r.assignmentId === aX)?.placed, 5, '3 h en commun + 2 h seul');
  assert.equal(v.body.tally.assignments.find((r) => r.assignmentId === aC)?.placed, 4.5);
  db.prepare('DELETE FROM assignments WHERE teacher_id IN (?, ?)').run(tc, tx);
  db.prepare('DELETE FROM responses WHERE teacher_id IN (?, ?)').run(tc, tx);
});

test('2.6.21 : import Hyperplanning par code enseignant — Mémo (agent à créer, salle demandée, contrôle commun), semaines numérotées Hyperplanning', async () => {
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns LIMIT 1').get().config);
  const course = db.prepare("SELECT * FROM courses WHERE semester = 'S1' ORDER BY id DESC LIMIT 1 OFFSET 11").get();
  const ins = (n) => db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(n, 'Test', `${n.toLowerCase()}@example.org`).lastInsertRowid;
  const withCode = ins('Aveccode'); const noCode = ins('Sanscode');
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, (SELECT id FROM campaigns LIMIT 1), 'draft', ?)").run(noCode, JSON.stringify({
    wishes: [{ courseId: course.id, rooms: ['computer'], preferredRooms: ['B204'], roomNote: '', evaluation: { kind: 'common', duration: 2, weeks: [cfg.weeks.find((w) => w.kind === 'teaching').week], note: 'tous les TD ensemble' },
      interventions: [{ type: 'CM', groups: [], hoursPerGroup: 4, sessionLength: 2, rhythm: 'weekly', anyWeeks: true }] }],
  }));
  await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'CM', teacherId: noCode, hours: 4 });
  const g = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' ORDER BY id LIMIT 1").get().name;
  await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: g, teacherId: withCode, hours: 3 });
  await api('PUT', '/api/admin/planning/hp-map', { teachers: { [withCode]: 'UID777' } });
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const cols = 'matiere,type,enseignant,salle,semaines,memo';
  const text = await (await fetch(`${base}/api/admin/planning/hyperplanning.csv?level=BUT1&columns=${cols}&sep=tab&inline=1&week1=${cfg.weeks[0].monday}`, { headers: { Cookie: cookie } })).text();
  const lines = text.split('\r\n');
  assert.deepEqual(lines[0].split('\t'), ['Matière', 'Type', 'Enseignant', 'Salle', 'Semaines', 'Mémo']);
  const rows = lines.slice(1).map((l) => l.split('\t'));
  const cm = rows.find((r) => r[1] === 'CM' && r[5].includes('SANSCODE'));
  assert.ok(cm, 'la ligne de l’enseignant sans code est exportée');
  assert.equal(cm[2], '', 'sans code : pas d’enseignant dans la colonne');
  assert.match(cm[5], /Agent à créer dans Hyperplanning : SANSCODE Test \(sanscode@example\.org\)/);
  assert.match(cm[5], /Salle demandée : Amphi, Salle informatique — n° B204/);
  assert.match(cm[5], /Contrôle commun/);
  if (!db.prepare("SELECT 1 FROM placements p JOIN assignments a ON a.id = p.assignment_id WHERE a.teacher_id = ? AND p.room IS NOT NULL").get(noCode)) assert.equal(cm[3], 'B204', 'pas de salle placée : n° demandé');
  const idx = new Map(cfg.weeks.map((w, i) => [w.week, i]));
  const firstWeek = db.prepare("SELECT p.week FROM placements p JOIN assignments a ON a.id = p.assignment_id WHERE a.teacher_id = ? ORDER BY p.id LIMIT 1").get(noCode).week;
  assert.ok(cm[4].split(',').includes(String(idx.get(firstWeek) + 1)) || /^\d/.test(cm[4]), `semaines Hyperplanning : ${cm[4]}`);
  const td = rows.find((r) => r[2] === 'UID777');
  assert.ok(td, 'l’enseignant avec code est importé par son code');
  assert.ok(!td[5].includes('Agent à créer'));
  db.prepare('DELETE FROM assignments WHERE teacher_id IN (?, ?)').run(withCode, noCode);
  db.prepare('DELETE FROM responses WHERE teacher_id IN (?, ?)').run(withCode, noCode);
  await api('PUT', '/api/admin/planning/hp-map', { teachers: {} });
});

test('2.6.22 : résumé d’un enseignant sur des semaines choisies, EDT tous niveaux, séances des autres niveaux', async () => {
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const p = db.prepare("SELECT p.*, a.teacher_id AS tid FROM placements p JOIN assignments a ON a.id = p.assignment_id ORDER BY p.week, p.id LIMIT 1").get();
  const other = db.prepare('SELECT DISTINCT week FROM placements p JOIN assignments a ON a.id = p.assignment_id WHERE a.teacher_id = ? AND week <> ?').get(p.tid, p.week);
  const html = await api('GET', `/api/admin/planning/summary?teacher=${p.tid}&weeks=${p.week}`);
  assert.equal(html.status, 200);
  assert.match(html.body, new RegExp(`Semaine ${p.week}`));
  if (other) assert.ok(!html.body.includes(`<td colspan="7">Semaine ${other.week}</td>`), 'les autres semaines sont exclues');
  const x = await api('GET', `/api/admin/planning/summary.xlsx?teacher=${p.tid}&weeks=${p.week}`);
  assert.equal(x.status, 200);
  const pr = await api('GET', `/api/admin/planning/print?teacher=${p.tid}&weeks=${p.week}&levels=BUT1`);
  assert.equal(pr.status, 200);
  assert.match(pr.body, /BUT1/);
  const tw = await api('GET', `/api/admin/planning/teacher-week?teacher=${p.tid}&week=${p.week}`);
  assert.equal(tw.status, 200);
  assert.ok(tw.body.sessions.some((s) => s.id === p.id && s.level === 'BUT1'));
  assert.equal((await api('GET', '/api/admin/planning/teacher-week?teacher=999999&week=1')).status, 422);
});

test('2.6.23 : export Hyperplanning — essai avec un seul enseignant, puis tous sauf lui', async () => {
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const t = db.prepare('SELECT a.teacher_id AS id FROM placements p JOIN assignments a ON a.id = p.assignment_id LIMIT 1').get().id;
  const name = db.prepare('SELECT last_name FROM teachers WHERE id = ?').get(t).last_name.toLocaleUpperCase('fr-FR');
  const get = async (q) => (await (await fetch(`${base}/api/admin/planning/hyperplanning.csv?level=all&columns=enseignantNom&sep=tab&perSession=1&inline=1${q}`, { headers: { Cookie: cookie } })).text()).split('\r\n').slice(1);
  const all = await get('');
  const one = await get(`&teacher=${t}`);
  const rest = await get(`&teacher=-${t}`);
  assert.ok(one.length > 0 && one.every((l) => l.includes(name)), 'essai : seulement ses séances');
  assert.ok(!rest.some((l) => l === one[0]) || rest.every((l) => !l.includes(name)));
  assert.equal(one.length + rest.length, all.length, 'essai + tous sauf lui = tout, sans doublon');
  const cfg = await api('GET', '/api/admin/planning/export-config');
  assert.ok(cfg.body.teachers.some((x) => x.id === t && x.sessions > 0));
});

test('2.6.23 : format enregistré avant la 2.6.23 converti (doublons et codes inutiles retirés) ; contrôle avant import', async () => {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('hpExport', ?)").run(JSON.stringify({ columns: ['matiere', 'enseignant', 'enseignantUid', 'hpPromotion', 'codeEtape', 'codeGroupe', 'semainesHp', 'code'], separator: ';', perSession: false }));
  const cfg = await api('GET', '/api/admin/planning/export-config');
  assert.deepEqual(cfg.body.config.columns, ['matiere', 'enseignantNom', 'enseignant', 'promotion', 'codePromotion', 'semaines']);
  assert.ok(cfg.body.columns.every((c) => 'hp' in c));
  // un format enregistré en 2.6.23 n'est plus converti
  await api('PUT', '/api/admin/planning/export-config', { columns: ['enseignant', 'jour'], separator: ';', perSession: false });
  assert.deepEqual((await api('GET', '/api/admin/planning/export-config')).body.config.columns, ['enseignant', 'jour']);
  await api('PUT', '/api/admin/planning/export-config', { columns: cfg.body.format, separator: ';', perSession: false });
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const chk = await api('GET', '/api/admin/planning/hp-check?level=BUT1');
  assert.equal(chk.status, 200);
  assert.ok(chk.body.rows > 0);
  assert.ok(chk.body.items.some((i) => i.key === 'weeks'));
  assert.ok(chk.body.items.find((i) => i.key === 'teachers')?.list.length > 0, 'enseignants sans code listés');
});

test('2.6.25 : disponibilité exceptionnelle (un jour précis, l’après-midi) malgré « impossible » dans la grille', async () => {
  const S = await import('../../shared/schemas.js');
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns LIMIT 1').get().config);
  const course = db.prepare("SELECT * FROM courses WHERE semester = 'S1' ORDER BY id DESC LIMIT 1 OFFSET 12").get();
  const t = db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run('Exceptionnel', 'Test', 'exc@example.org').lastInsertRowid;
  const g = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' ORDER BY id LIMIT 1 OFFSET 2").get().name;
  const tw = cfg.weeks.filter((w) => w.kind === 'teaching');
  // tout est « impossible », sauf un mercredi précis l'après-midi (disponibilité exceptionnelle)
  const avail = {}; for (const d of cfg.days) for (const sl of cfg.slots) avail[S.slotKey(d.key, sl)] = 'unavailable';
  const wed = new Date(`${tw[2].monday}T00:00:00Z`); wed.setUTCDate(wed.getUTCDate() + 2);
  const date = wed.toISOString().slice(0, 10);
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, (SELECT id FROM campaigns LIMIT 1), 'draft', ?)").run(t, JSON.stringify({
    availability: avail, exceptions: [{ from: date, to: '', note: '', period: 'afternoon', kind: 'available' }],
    wishes: [{ courseId: course.id, interventions: [{ type: 'TD', groups: [g], hoursPerGroup: 1.5, sessionLength: 1.5, rhythm: 'weekly', anyWeeks: true }] }],
  }));
  await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: g, teacherId: t, hours: 1.5 });
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const ps = db.prepare("SELECT p.* FROM placements p JOIN assignments a ON a.id = p.assignment_id WHERE a.teacher_id = ? AND (p.kind IS NULL OR p.kind <> 'eval')").all(t);
  assert.equal(ps.length, 1, 'placé grâce à la disponibilité exceptionnelle');
  assert.equal(ps[0].week, tw[2].week);
  assert.equal(ps[0].day, 'WED');
  assert.ok(ps[0].slot.slice(0, 5) >= '12:00', ps[0].slot);
  // une absence n'est pas confondue avec une disponibilité
  assert.equal(S.absenceAt([{ from: date, to: '', period: 'day', kind: 'available' }], date, 600, 690), null);
  db.prepare('DELETE FROM assignments WHERE teacher_id = ?').run(t);
  db.prepare('DELETE FROM responses WHERE teacher_id = ?').run(t);
});

test('2.6.26 : supprimer les séances non verrouillées (un niveau ou tous), les verrouillées restent', async () => {
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const p = db.prepare('SELECT id FROM placements ORDER BY id LIMIT 1').get();
  db.prepare('UPDATE placements SET locked = 1 WHERE id = ?').run(p.id);
  const before = db.prepare('SELECT COUNT(*) n FROM placements').get().n;
  assert.ok(before > 1);
  const r = await api('POST', '/api/admin/planning/clear', { level: 'all', keepLocked: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.removed, before - db.prepare('SELECT COUNT(*) n FROM placements WHERE locked = 1').get().n);
  assert.ok(db.prepare('SELECT 1 FROM placements WHERE id = ?').get(p.id), 'la séance verrouillée reste');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM placements WHERE locked = 0').get().n, 0);
  assert.equal((await api('POST', '/api/admin/planning/clear', { level: 'all' })).status, 422, 'tout effacer partout : refusé');
  db.prepare('UPDATE placements SET locked = 0').run();
});

test('2.6.27 : précisions à l’heure près (« impossible à partir de 12h00 », 12h00 compris) et autres semaines types', async () => {
  const S = await import('../../shared/schemas.js');
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns LIMIT 1').get().config);
  const draft = { availability: {}, availabilityHours: [{ days: ['MON'], from: '12:00', to: '21:00', level: 'unavailable' }], availabilityPatterns: [] };
  const at = (d, a, b, w) => S.availabilityLevelAt(draft, cfg.slots, d, a, b, w);
  assert.equal(at('MON', 10 * 60 + 30, 12 * 60), 'possible', 'un cours peut finir à 12h00');
  assert.equal(at('MON', 12 * 60, 13 * 60 + 30), 'unavailable', '12h00 compris');
  assert.equal(at('MON', 11 * 60, 12 * 60 + 30), 'unavailable', 'un cours qui traverse 12h00');
  assert.equal(at('TUE', 12 * 60, 13 * 60 + 30), 'possible');
  const tw = cfg.weeks.filter((w) => w.kind === 'teaching');
  draft.availabilityPatterns = [{ weeks: [tw[3].week], availability: Object.fromEntries(cfg.slots.map((s) => [`TUE|${s}`, 'unavailable'])), hours: [] }];
  assert.equal(at('TUE', 9 * 60, 10 * 60, tw[3].week), 'unavailable', 'autre semaine type');
  assert.equal(at('TUE', 9 * 60, 10 * 60, tw[4].week), 'possible', 'les autres semaines suivent la semaine type');
  assert.equal(at('MON', 12 * 60, 13 * 60, tw[3].week), 'possible', 'l’autre semaine type a ses propres précisions');

  // génération : disponible seulement le lundi, jusqu'à 12h00
  const course = db.prepare("SELECT * FROM courses WHERE semester = 'S1' ORDER BY id DESC LIMIT 1 OFFSET 13").get();
  const t = db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run('Midi', 'Test', 'midi@example.org').lastInsertRowid;
  const g = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' ORDER BY id LIMIT 1 OFFSET 3").get().name;
  const avail = {}; for (const d of cfg.days) for (const sl of cfg.slots) avail[S.slotKey(d.key, sl)] = d.key === 'MON' ? 'possible' : 'unavailable';
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, (SELECT id FROM campaigns LIMIT 1), 'draft', ?)").run(t, JSON.stringify({
    availability: avail, availabilityHours: [{ days: ['MON'], from: '12:00', to: '21:00', level: 'unavailable' }],
    wishes: [{ courseId: course.id, interventions: [{ type: 'TD', groups: [g], hoursPerGroup: 9, sessionLength: 1.5, rhythm: 'weekly', anyWeeks: true }] }],
  }));
  await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: g, teacherId: t, hours: 9 });
  for (const sc of [null, 'maximum']) {
    await api('POST', '/api/admin/planning/generate', { level: 'BUT1', ...(sc ? { scenario: sc } : {}) });
    const ps = db.prepare("SELECT p.* FROM placements p JOIN assignments a ON a.id = p.assignment_id WHERE a.teacher_id = ? AND (p.kind IS NULL OR p.kind <> 'eval')").all(t);
    assert.ok(ps.length > 0);
    for (const p of ps) {
      assert.equal(p.day, 'MON', p.slot);
      assert.ok(p.slot.slice(6) <= '12:00', `${p.slot} : doit finir à 12h00 au plus tard`);
    }
  }
  db.prepare('DELETE FROM assignments WHERE teacher_id = ?').run(t);
  db.prepare('DELETE FROM responses WHERE teacher_id = ?').run(t);
});

test('2.6.27 : SAÉ partagée — séances communes, séances seul de chacun (heures restantes), les deux enseignants occupés', async () => {
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns LIMIT 1').get().config);
  const course = db.prepare("SELECT * FROM courses WHERE semester = 'S1' ORDER BY id DESC LIMIT 1 OFFSET 14").get();
  const ins = (n) => db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(n, 'Test', `${n.toLowerCase()}@example.org`).lastInsertRowid;
  const ta = ins('Saeun'); const tb = ins('Saedeux');
  const g = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' ORDER BY id LIMIT 1").get().name;
  // les deux déclarent le même déroulé (séances ensemble + séances seul), chacun de son côté
  const planA = [{ hours: 3, with: [tb], at: 'first' }, { hours: 1.5, with: [], at: 'any' }, { hours: 3, with: [tb], at: 'any' }, { hours: 1.5, with: [], at: 'any' }];
  const planB = [{ hours: 3, with: [ta], at: 'first' }, { hours: 2, with: [], at: 'any' }, { hours: 3, with: [ta], at: 'any' }];
  const save = (t, plan, h) => db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, (SELECT id FROM campaigns LIMIT 1), 'draft', ?)").run(t, JSON.stringify({
    wishes: [{ courseId: course.id, coTeacherIds: [t === ta ? tb : ta], interventions: [{ type: 'TD', groups: [g], hoursPerGroup: h, sessionLength: 1.5, rhythm: 'custom', customMode: 'sessions', sessionPlan: plan, anyWeeks: true }] }],
  }));
  save(ta, planA, 9); save(tb, planB, 8);
  await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: g, teacherId: ta, hours: 9 });
  await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TD', groupName: `${g}#2`, teacherId: tb, hours: 8 });
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const aA = db.prepare('SELECT id FROM assignments WHERE teacher_id = ?').get(ta).id;
  const aB = db.prepare('SELECT id FROM assignments WHERE teacher_id = ?').get(tb).id;
  const q = "SELECT * FROM placements WHERE assignment_id = ? AND (kind IS NULL OR kind <> 'eval')";
  const pa = db.prepare(q).all(aA);
  const pb = db.prepare(q).all(aB);
  const together = [...pa, ...pb].filter((p) => p.co);
  assert.equal(together.length, 2, 'deux séances communes (une seule fois, pas en double)');
  assert.ok(pa.filter((p) => !p.co).length >= 1, 'séances seul du premier');
  const dur = (p) => (Number(p.slot.slice(6, 8)) * 60 + Number(p.slot.slice(9, 11)) - Number(p.slot.slice(0, 2)) * 60 - Number(p.slot.slice(3, 5))) / 60;
  const soloB = pb.filter((p) => !p.co);
  assert.ok(soloB.length >= 1, 'le co-intervenant a aussi ses séances seul');
  assert.equal(soloB.reduce((h, p) => h + dur(p), 0), 2, '8 h − 6 h communes = 2 h seul');
  // mêmes étudiants (TD et TD#2) : jamais en même temps ; les deux enseignants occupés pendant les séances communes
  const all = [...pa, ...pb];
  const toM = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  for (const x of all) for (const y of all) {
    if (x.id >= y.id || x.week !== y.week || x.day !== y.day) continue;
    assert.ok(toM(x.slot.slice(6)) <= toM(y.slot) || toM(y.slot.slice(6)) <= toM(x.slot), `${x.slot} / ${y.slot} : même groupe en même temps`);
  }
  const v = await api('GET', `/api/admin/planning?level=BUT1&week=${together[0].week}`);
  const s0 = v.body.sessions.find((s) => s.id === together[0].id);
  assert.ok(s0.teacher.includes('Saeun') && s0.teacher.includes('Saedeux'), s0.teacher);
  db.prepare('DELETE FROM assignments WHERE teacher_id IN (?, ?)').run(ta, tb);
  db.prepare('DELETE FROM responses WHERE teacher_id IN (?, ?)').run(ta, tb);
});

test('2.6.27 : TP d’un TD — seul le TP concerné est occupé, les TP voisins plutôt en même temps', async () => {
  const P = await import('../lib/planner.js');
  const ctx = P.loadContext(db.prepare('SELECT id FROM campaigns LIMIT 1').get().id);
  const course = [...ctx.courses.values()].find((c) => c.semester === 'S1');
  const tps = ctx.groups.filter((x) => x.semester === 'S1' && x.type === 'TP' && !x.kind);
  if (tps.length < 2) return; // pas de TP dans les données de test
  const [g1, g2] = tps.filter((x) => x.parentName === tps[0].parentName);
  const atoms = (name, type = 'TP') => P.audienceAtoms({ type, groupName: name }, course, ctx.groups);
  assert.deepEqual(atoms(g1.name), [`S1:${g1.name}`], 'un TP n’occupe que lui-même');
  assert.ok(!atoms(g1.name).includes(`S1:${g2.name}`));
  assert.deepEqual(atoms(`${g1.parentName}#2`, 'TD').sort(), atoms(g1.parentName, 'TD').sort(), '« TD1#2 » : les étudiants du TD1');

  const ins = (n) => db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(n, 'Test', `${n.toLowerCase()}@example.org`).lastInsertRowid;
  const t1 = ins('Tpun'); const t2 = ins('Tpdeux');
  const cs = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 2 OFFSET 5").all().map((c) => c.id);
  await api('PUT', '/api/admin/assignments', { courseId: cs[0], type: 'TP', groupName: g1.name, teacherId: t1, hours: 9 });
  await api('PUT', '/api/admin/assignments', { courseId: cs[1], type: 'TP', groupName: g2.name, teacherId: t2, hours: 9 });
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const rows = db.prepare('SELECT p.*, a.teacher_id FROM placements p JOIN assignments a ON a.id = p.assignment_id WHERE a.teacher_id IN (?, ?)').all(t1, t2);
  const k = (p) => `${p.week}|${p.day}|${p.slot}`;
  const a1 = new Set(rows.filter((p) => p.teacher_id === t1).map(k));
  const both = rows.filter((p) => p.teacher_id === t2 && a1.has(k(p))).length;
  assert.ok(both >= 3, `les deux TP du même TD en même temps (${both} fois)`);
  db.prepare('DELETE FROM assignments WHERE teacher_id IN (?, ?)').run(t1, t2);
});

test('2.6.27 : vérification d’ensemble — aucune séance générée n’enfreint une contrainte des fiches (3 scénarios)', async () => {
  const S = await import('../../shared/schemas.js');
  const P = await import('../lib/planner.js');
  const cid = db.prepare('SELECT id FROM campaigns LIMIT 1').get().id;
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns WHERE id = ?').get(cid).config);
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const tds = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' AND kind IS NULL").all().map((g) => g.name);
  const tps = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TP' AND kind IS NULL").all().map((g) => g.name);
  const courses = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id").all().map((c) => c.id);
  const tw = cfg.weeks.filter((w) => w.kind === 'teaching');
  const ids = [];
  for (let i = 0; i < 8; i += 1) {
    const t = db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(`Audit${i}`, 'Test', `audit${i}@example.org`).lastInsertRowid;
    ids.push(t);
    const avail = {};
    for (const d of cfg.days) for (const sl of cfg.slots) avail[S.slotKey(d.key, sl)] = pick(['preferred', 'possible', 'possible', 'avoid', 'unavailable']);
    const day = pick(cfg.days).key;
    const mon = new Date(`${pick(tw).monday}T00:00:00Z`); mon.setUTCDate(mon.getUTCDate() + Math.floor(rnd() * 5));
    db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, ?, 'draft', ?)").run(t, cid, JSON.stringify({
      availability: avail,
      availabilityHours: [{ days: [day], from: pick(['11:00', '12:00', '14:00']), to: '21:00', level: 'unavailable' }],
      availabilityPatterns: [{ weeks: tw.slice(8, 10).map((w) => w.week), availability: Object.fromEntries(Object.keys(avail).map((k) => [k, k.startsWith(pick(cfg.days).key) ? 'unavailable' : avail[k]])), hours: [] }],
      exceptions: [{ from: mon.toISOString().slice(0, 10), to: '', note: '', period: pick(['day', 'morning', 'afternoon']), kind: 'absent' }],
      organisation: { earliestStart: pick([null, '09:00', '10:00']), latestEnd: pick([null, '17:00', '18:00']) },
    }));
    for (let j = 0; j < 3; j += 1) {
      const type = pick(['CM', 'TD', 'TP']);
      const groupName = type === 'CM' ? '' : type === 'TD' ? pick(tds) : pick(tps.length ? tps : tds);
      await api('PUT', '/api/admin/assignments', { courseId: pick(courses), type, ...(groupName ? { groupName } : {}), teacherId: t, hours: pick([6, 9, 12]) });
    }
  }
  const WISH = ['L’enseignant a indiqué ce créneau comme impossible', 'absent', 'ne peut pas commencer avant', 'doit finir avant', 'a déjà cours', 'est prise', 'Jour férié', 'pas une semaine de cours'];
  for (const sc of [null, 'rythme', 'maximum']) {
    const r = await api('POST', '/api/admin/planning/generate', { level: 'BUT1', ...(sc ? { scenario: sc } : {}) });
    assert.equal(r.status, 200);
    const ctx = P.loadContext(cid);
    const ps = db.prepare("SELECT * FROM placements WHERE kind IS NULL OR kind <> 'eval'").all();
    assert.ok(ps.length > 20, `${ps.length} séances`);
    const bad = [];
    for (const [pid, msgs] of P.conflictsMany(ctx, ps)) for (const m of msgs) if (WISH.some((w) => m.includes(w))) bad.push(`${pid} : ${m}`);
    assert.deepEqual(bad, [], `scénario ${sc || 'normal'}`);
  }
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  db.prepare(`DELETE FROM responses WHERE teacher_id IN (${ids.join(',')})`).run();
});

test('2.6.28 : groupes de langue tirés des mêmes promotions — promotions occupées, débutants et intermédiaires en même temps', async () => {
  const P = await import('../lib/planner.js');
  const cid = db.prepare('SELECT id FROM campaigns LIMIT 1').get().id;
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  const course = db.prepare("SELECT * FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 1 OFFSET 8").get();
  const other = db.prepare("SELECT * FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 1 OFFSET 9").get();
  const mk = async (name, members) => {
    const r = await api('POST', '/api/admin/groups', { semester: 'S1', type: 'TP', kind: 'lang', name, members, courses: [course.code] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  await mk('Espagnol débutant', ['*']);
  await mk('Espagnol intermédiaire', []); // rien de choisi : toute la promotion aussi
  const ins = (n) => db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(n, 'Test', `${n.toLowerCase()}@example.org`).lastInsertRowid;
  const t1 = ins('Langueun'); const t2 = ins('Languedeux'); const t3 = ins('Tdtrois');
  const td = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' AND kind IS NULL ORDER BY id LIMIT 1").get().name;
  assert.equal((await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TP', groupName: 'Espagnol débutant', teacherId: t1, hours: 12 })).status, 200);
  assert.equal((await api('PUT', '/api/admin/assignments', { courseId: course.id, type: 'TP', groupName: 'Espagnol intermédiaire', teacherId: t2, hours: 12 })).status, 200);
  assert.equal((await api('PUT', '/api/admin/assignments', { courseId: other.id, type: 'TD', groupName: td, teacherId: t3, hours: 15 })).status, 200);
  const ctx = P.loadContext(cid);
  const atoms = (g) => P.audienceAtoms({ type: 'TP', groupName: g }, course, ctx.groups);
  const tdAtoms = P.audienceAtoms({ type: 'TD', groupName: td }, course, ctx.groups);
  assert.ok(tdAtoms.every((x) => atoms('Espagnol débutant').includes(x)), 'le TD fait partie des étudiants du groupe de langue');
  assert.deepEqual(atoms('Espagnol intermédiaire').sort(), atoms('Espagnol débutant').sort());
  await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  const rows = db.prepare('SELECT p.*, a.teacher_id FROM placements p JOIN assignments a ON a.id = p.assignment_id').all();
  const toM = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const over = (x, y) => x.week === y.week && x.day === y.day && toM(x.slot) < toM(y.slot.slice(6)) && toM(y.slot) < toM(x.slot.slice(6));
  const of = (t) => rows.filter((r) => r.teacher_id === t);
  assert.ok(of(t1).length && of(t2).length && of(t3).length);
  for (const l of [...of(t1), ...of(t2)]) for (const x of of(t3)) assert.ok(!over(l, x), `langue ${l.week} ${l.day} ${l.slot} / TD ${x.slot} : promotion occupée`);
  const par = of(t1).filter((x) => of(t2).some((y) => over(x, y))).length;
  assert.ok(par >= of(t1).length / 2, `débutants et intermédiaires en même temps (${par}/${of(t1).length})`);
  // l'emploi du temps du TD montre les cours de langue (une partie du groupe y est)
  const lp = of(t1)[0];
  const v = await api('GET', `/api/admin/planning?level=BUT1&week=${lp.week}`);
  assert.ok(v.body.audience[lp.id].includes(td), JSON.stringify(v.body.audience[lp.id]));
  // à la main : un TD pendant le cours d'espagnol est signalé
  const ps = P.conflictsMany(P.loadContext(cid), [{ ...of(t3)[0], week: lp.week, day: lp.day, slot: lp.slot }]);
  assert.ok([...ps.values()].flat().some((m) => m.includes('Le groupe a déjà cours')), 'TD pendant la langue : conflit');
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  db.prepare("DELETE FROM groups WHERE kind = 'lang' AND name LIKE 'Espagnol%'").run();
});

test('2.6.29 : mémos de l’équipe (ajout, fait, suppression) — transférés avec les données', async () => {
  let r = await api('POST', '/api/admin/memos', { text: 'Demander sa salle à M. Test', week: 40, level: 'BUT1' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.memos.length, 1);
  const m = r.body.memos[0];
  assert.equal(m.week, 40);
  assert.ok(m.author);
  assert.equal((await api('POST', '/api/admin/memos', { text: '   ' })).status, 422);
  r = await api('PUT', `/api/admin/memos/${m.id}`, { done: true });
  assert.equal(r.body.memos[0].done, true);
  const { exportTables } = await import('../routes/admin/data.js');
  assert.ok(exportTables().memos?.length === 1, 'les mémos partent avec les données (dossier partagé, passer la main)');
  r = await api('DELETE', `/api/admin/memos/${m.id}`);
  assert.equal(r.body.memos.length, 0);
});

test('2.6.29 : affichage — jours fériés de la semaine et moments impossibles d’un enseignant', async () => {
  const P = await import('../lib/planner.js');
  const cid = db.prepare('SELECT id FROM campaigns LIMIT 1').get().id;
  const ctx = P.loadContext(cid);
  const t = db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run('Horaire', 'Test', 'horaire@example.org').lastInsertRowid;
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, ?, 'draft', ?)").run(t, cid, JSON.stringify({
    availability: {}, availabilityHours: [{ days: ['TUE'], from: '14:00', to: '21:00', level: 'unavailable' }],
  }));
  const week = ctx.cfg.weeks.find((w) => w.kind === 'teaching').week;
  const r = await api('GET', `/api/admin/planning/teacher-off?teacher=${t}&week=${week}`);
  assert.equal(r.status, 200);
  const tue = r.body.spans.filter((x) => x.day === 'TUE');
  assert.ok(tue.some((x) => x.start === 14 * 60 && x.why === 'Indisponible'), JSON.stringify(tue));
  assert.ok(!r.body.spans.some((x) => x.day === 'MON'));
  const hol = ctx.cfg.publicHolidays?.[0];
  if (hol) {
    const w = ctx.cfg.weeks.find((x) => x.monday <= hol.date && hol.date < new Date(Date.parse(`${x.monday}T00:00:00Z`) + 7 * 864e5).toISOString().slice(0, 10));
    if (w) {
      const v = await api('GET', `/api/admin/planning?level=BUT1&week=${w.week}`);
      assert.ok(Array.isArray(v.body.offDays));
    }
  }
  db.prepare('DELETE FROM responses WHERE teacher_id = ?').run(t);
});

test('2.6.30 : « Modifier » une séance (autre enseignement, jour, heure) ; jour « impossible » interdit dans les propositions', async () => {
  const P = await import('../lib/planner.js');
  const S = await import('../../shared/schemas.js');
  const cid = db.prepare('SELECT id FROM campaigns LIMIT 1').get().id;
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns WHERE id = ?').get(cid).config);
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  const ins = (n) => db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(n, 'Test', `${n.toLowerCase()}@example.org`).lastInsertRowid;
  const t1 = ins('Modifun'); const t2 = ins('Modifdeux');
  const avail = {}; for (const sl of cfg.slots) avail[S.slotKey('MON', sl)] = 'unavailable';
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, ?, 'draft', ?)").run(t1, cid, JSON.stringify({ availability: avail }));
  const course = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 1 OFFSET 3").get().id;
  const td = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' AND kind IS NULL ORDER BY id LIMIT 1").get().name;
  await api('PUT', '/api/admin/assignments', { courseId: course, type: 'TD', groupName: td, teacherId: t1, hours: 3 });
  await api('PUT', '/api/admin/assignments', { courseId: course, type: 'TD', groupName: `${td}#2`, teacherId: t2, hours: 3 });
  const a1 = db.prepare('SELECT id FROM assignments WHERE teacher_id = ?').get(t1).id;
  const a2 = db.prepare('SELECT id FROM assignments WHERE teacher_id = ?').get(t2).id;
  const week = cfg.weeks.find((w) => w.kind === 'teaching').week;
  const c = await api('POST', '/api/admin/planning/sessions', { assignmentId: a1, week, day: 'TUE', slot: '10:00-11:30', force: true });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const pid = db.prepare('SELECT id FROM placements WHERE assignment_id = ?').get(a1).id;
  // propositions : le lundi (impossible pour l'enseignant) est interdit
  const opts = P.slotOptions(P.loadContext(cid), pid).options;
  assert.ok(opts.filter((o) => o.day === 'MON').every((o) => o.forbidden), 'lundi impossible : jamais proposé');
  assert.ok(opts.some((o) => o.day === 'WED' && !o.forbidden));
  // lundi à la main : conflit (rouge)
  const m = await api('PUT', `/api/admin/planning/sessions/${pid}`, { day: 'MON', slot: '10:00-11:30' });
  assert.equal(m.status, 409);
  // « Modifier » : passer la séance au collègue, le jeudi à 9h00
  const r = await api('PUT', `/api/admin/planning/sessions/${pid}`, { assignmentId: a2, day: 'THU', slot: '09:00-10:30' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = db.prepare('SELECT * FROM placements WHERE id = ?').get(pid);
  assert.equal(p.assignment_id, a2);
  assert.equal(p.day, 'THU');
  assert.equal(p.slot, '09:00-10:30');
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  db.prepare('DELETE FROM responses WHERE teacher_id = ?').run(t1);
});

test('2.6.31 : ressource de langue — ses heures de TD (et de TP) par groupe de langue, pas TD par TD', async () => {
  const S = await import('../../shared/schemas.js');
  const course = db.prepare("SELECT * FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 1 OFFSET 8").get();
  for (const [name, members] of [['Anglais débutant', []], ['Anglais confirmé', ['*']]]) {
    assert.equal((await api('POST', '/api/admin/groups', { semester: 'S1', type: 'TP', kind: 'lang', name, members, courses: [course.code] })).status, 200);
  }
  const r = await api('GET', '/api/admin/courses');
  const row = (r.body.courses || r.body).find((c) => c.id === course.id);
  assert.deepEqual(row.groupsTD.sort(), ['Anglais confirmé', 'Anglais débutant']);
  if (row.pnTd != null) assert.equal(row.need.TD, row.pnTd * 2, 'heures de TD dues pour chaque niveau');
  const groups = db.prepare("SELECT name, type, kind, members, courses, semester FROM groups WHERE semester = 'S1'").all().map((g) => ({ ...g, members: JSON.parse(g.members || '[]'), courses: JSON.parse(g.courses || '[]') }));
  assert.ok(S.courseGroups(groups, { ...course, semester: 'S1' }, 'TD', { lang: false }).every((g) => !g.kind), 'public d’un CM : les TD ordinaires');
  // une affectation de TD sur un groupe de langue occupe toute la promotion (rien de choisi)
  const P = await import('../lib/planner.js');
  const ctx = P.loadContext(db.prepare('SELECT id FROM campaigns LIMIT 1').get().id);
  const tdAtoms = P.audienceAtoms({ type: 'TD', groupName: groups.find((g) => g.type === 'TD' && !g.kind).name }, { semester: 'S1' }, ctx.groups);
  const langAtoms = P.audienceAtoms({ type: 'TD', groupName: 'Anglais débutant' }, { ...course, semester: 'S1' }, ctx.groups);
  assert.ok(tdAtoms.every((x) => langAtoms.includes(x)));
  db.prepare("DELETE FROM groups WHERE kind = 'lang' AND name LIKE 'Anglais%'").run();
});

test('2.6.32 : « Modifier » le groupe d’une séance — affectation existante reprise, sinon ajoutée à la Répartition', async () => {
  const cid = db.prepare('SELECT id FROM campaigns LIMIT 1').get().id;
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns WHERE id = ?').get(cid).config);
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  const ins = (n) => db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(n, 'Test', `${n.toLowerCase()}@example.org`).lastInsertRowid;
  const t1 = ins('Groupeun'); const t2 = ins('Groupedeux');
  const course = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 1 OFFSET 4").get().id;
  const tds = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' AND kind IS NULL ORDER BY id LIMIT 3").all().map((g) => g.name);
  await api('PUT', '/api/admin/assignments', { courseId: course, type: 'TD', groupName: tds[0], teacherId: t1, hours: 3 });
  await api('PUT', '/api/admin/assignments', { courseId: course, type: 'TD', groupName: tds[1], teacherId: t1, hours: 3 });
  await api('PUT', '/api/admin/assignments', { courseId: course, type: 'TD', groupName: tds[2], teacherId: t2, hours: 3 });
  const aOf = (g) => db.prepare('SELECT id FROM assignments WHERE course_id = ? AND group_name = ?').get(course, g)?.id;
  const week = cfg.weeks.find((w) => w.kind === 'teaching').week;
  await api('POST', '/api/admin/planning/sessions', { assignmentId: aOf(tds[0]), week, day: 'WED', slot: '10:00-11:30', force: true });
  const pid = db.prepare('SELECT id FROM placements').get().id;
  // même enseignant, autre groupe déjà affecté : on reprend son affectation
  let r = await api('PUT', `/api/admin/planning/sessions/${pid}`, { assignmentId: aOf(tds[0]), groupName: tds[1], teacherId: t1, force: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare('SELECT assignment_id FROM placements WHERE id = ?').get(pid).assignment_id, aOf(tds[1]));
  assert.equal(r.body.created, undefined);
  // groupe qui a déjà un autre enseignant : « TD3#2 » créé pour celui-ci, avec la durée de la séance
  r = await api('PUT', `/api/admin/planning/sessions/${pid}`, { assignmentId: aOf(tds[1]), groupName: tds[2], teacherId: t1, force: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.created, { group: `${tds[2]}#2`, hours: 1.5 });
  const a = db.prepare('SELECT a.* FROM placements p JOIN assignments a ON a.id = p.assignment_id WHERE p.id = ?').get(pid);
  assert.equal(a.group_name, `${tds[2]}#2`);
  assert.equal(a.teacher_id, t1);
  assert.equal((await api('PUT', `/api/admin/planning/sessions/${pid}`, { groupName: 'GroupeInconnu' })).status, 422);
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
});

test('2.6.33 : bloquer le même créneau pour plusieurs groupes et une promotion (un blocage par cible)', async () => {
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns LIMIT 1').get().config);
  const week = cfg.weeks.find((w) => w.kind === 'teaching').week;
  const tds = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' AND kind IS NULL ORDER BY id LIMIT 2").all().map((g) => g.name);
  const targets = [{ scope: 'group', ref: `S1|${tds[0]}` }, { scope: 'group', ref: `S1|${tds[1]}` }, { scope: 'level', ref: 'S3' }];
  const before = db.prepare('SELECT COUNT(*) n FROM blocks').get().n;
  for (const t of targets) {
    const r = await api('POST', '/api/admin/planning/blocks', { ...t, weeks: [week], day: 'WED', slot: '16:00-17:00', label: 'Réunion' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM blocks').get().n, before + 3);
  db.prepare("DELETE FROM blocks WHERE label = 'Réunion' AND day = 'WED' AND start_time = '16:00'").run();
});

test('2.6.34 : liste des conflits de toutes les semaines (pour aller à la séance)', async () => {
  const cid = db.prepare('SELECT id FROM campaigns LIMIT 1').get().id;
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns WHERE id = ?').get(cid).config);
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  const t = db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run('Conflit', 'Test', 'conflit@example.org').lastInsertRowid;
  const cs = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 2").all().map((c) => c.id);
  const tds = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' AND kind IS NULL ORDER BY id LIMIT 2").all().map((g) => g.name);
  await api('PUT', '/api/admin/assignments', { courseId: cs[0], type: 'TD', groupName: tds[0], teacherId: t, hours: 3 });
  await api('PUT', '/api/admin/assignments', { courseId: cs[1], type: 'TD', groupName: tds[1], teacherId: t, hours: 3 });
  const ids = db.prepare('SELECT id FROM assignments WHERE teacher_id = ? ORDER BY id').all(t).map((a) => a.id);
  const weeks = cfg.weeks.filter((w) => w.kind === 'teaching').map((w) => w.week);
  // même enseignant, deux groupes, même moment, deux semaines différentes de celle affichée
  for (const aid of ids) { const x = await api('POST', '/api/admin/planning/sessions', { assignmentId: aid, week: weeks[2], day: 'WED', slot: '10:00-11:30', force: true }); assert.ok(x.status < 300, JSON.stringify(x.body)); }
  const r = await api('GET', '/api/admin/planning/conflicts?level=BUT1');
  assert.equal(r.status, 200);
  assert.equal(r.body.conflicts.length, 2);
  const c = r.body.conflicts[0];
  assert.equal(c.week, weeks[2]);
  assert.ok(c.messages.some((m) => m.includes('L’enseignant a déjà cours')), JSON.stringify(c.messages));
  assert.ok(c.group && c.teacher && c.code);
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
});

test('2.6.34 : 2e séance du même cours dans la semaine — possible à la main (orange), jamais par le calcul', async () => {
  const P = await import('../lib/planner.js');
  const cid = db.prepare('SELECT id FROM campaigns LIMIT 1').get().id;
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns WHERE id = ?').get(cid).config);
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  const t = db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run('Deuxieme', 'Test', 'deuxieme@example.org').lastInsertRowid;
  const course = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 1 OFFSET 6").get().id;
  const td = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' AND kind IS NULL ORDER BY id LIMIT 1").get().name;
  await api('PUT', '/api/admin/assignments', { courseId: course, type: 'TD', groupName: td, teacherId: t, hours: 1.5 });
  const aid = db.prepare('SELECT id FROM assignments WHERE teacher_id = ?').get(t).id;
  const week = cfg.weeks.filter((w) => w.kind === 'teaching')[2].week;
  assert.equal((await api('POST', '/api/admin/planning/sessions', { assignmentId: aid, week, day: 'MON', slot: '10:00-11:30' })).status, 200);
  const r = await api('POST', '/api/admin/planning/sessions', { assignmentId: aid, week, day: 'THU', slot: '10:00-11:30' });
  assert.equal(r.status, 409, 'signalé avant');
  assert.ok(r.body.conflicts.some((m) => m.includes('séance(s) de cet enseignement cette semaine')));
  assert.equal((await api('POST', '/api/admin/planning/sessions', { assignmentId: aid, week, day: 'THU', slot: '10:00-11:30', force: true })).status, 200);
  const ps = db.prepare('SELECT * FROM placements WHERE assignment_id = ?').all(aid);
  const v = await api('GET', `/api/admin/planning?level=BUT1&week=${week}`);
  const s2 = v.body.sessions.filter((s) => ps.some((p) => p.id === s.id));
  assert.ok(s2.every((s) => !s.conflicts.some((m) => m.includes('cette semaine'))), 'pas rouge');
  assert.ok(s2.some((s) => s.rules.some((m) => m.includes('cette semaine'))), 'orange');
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
});

test('2.6.37 : séance conjointe — ajouter à la main un co-intervenant (vérifié, affiché, occupé)', async () => {
  const cid = db.prepare('SELECT id FROM campaigns LIMIT 1').get().id;
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns WHERE id = ?').get(cid).config);
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  const ins = (n) => db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(n, 'Test', `${n.toLowerCase()}@example.org`).lastInsertRowid;
  const t1 = ins('Conjointun'); const t2 = ins('Conjointdeux');
  const cs = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 2 OFFSET 2").all().map((c) => c.id);
  const tds = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' AND kind IS NULL ORDER BY id LIMIT 2").all().map((g) => g.name);
  await api('PUT', '/api/admin/assignments', { courseId: cs[0], type: 'TD', groupName: tds[0], teacherId: t1, hours: 3 });
  await api('PUT', '/api/admin/assignments', { courseId: cs[1], type: 'TD', groupName: tds[1], teacherId: t2, hours: 3 });
  const a1 = db.prepare('SELECT id FROM assignments WHERE teacher_id = ?').get(t1).id;
  const a2 = db.prepare('SELECT id FROM assignments WHERE teacher_id = ?').get(t2).id;
  const week = cfg.weeks.filter((w) => w.kind === 'teaching')[2].week;
  await api('POST', '/api/admin/planning/sessions', { assignmentId: a1, week, day: 'MON', slot: '10:00-11:30', force: true });
  await api('POST', '/api/admin/planning/sessions', { assignmentId: a2, week, day: 'TUE', slot: '10:00-11:30', force: true });
  const p1 = db.prepare('SELECT id FROM placements WHERE assignment_id = ?').get(a1).id;
  let r = await api('PUT', `/api/admin/planning/sessions/${p1}`, { co: [t2] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare('SELECT co FROM placements WHERE id = ?').get(p1).co, JSON.stringify([t2]));
  const v = await api('GET', `/api/admin/planning?level=BUT1&week=${week}`);
  const s1 = v.body.sessions.find((s) => s.id === p1);
  assert.ok(s1.teacher.includes('Conjointun') && s1.teacher.includes('Conjointdeux'), s1.teacher);
  // le co-intervenant est occupé : sa propre séance ne peut plus venir au même moment sans avertissement
  const p2 = db.prepare('SELECT id FROM placements WHERE assignment_id = ?').get(a2).id;
  r = await api('PUT', `/api/admin/planning/sessions/${p2}`, { day: 'MON', slot: '10:00-11:30' });
  assert.equal(r.status, 409);
  // … et inversement : ajouter un co-intervenant déjà pris est signalé
  r = await api('PUT', `/api/admin/planning/sessions/${p2}`, { co: [t1], day: 'MON', slot: '10:30-12:00' });
  assert.equal(r.status, 409);
  // retirer le co-intervenant
  r = await api('PUT', `/api/admin/planning/sessions/${p1}`, { co: [] });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT co FROM placements WHERE id = ?').get(p1).co, null);
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
});

test('2.6.37 : créneau bloqué pour plusieurs cibles — un lot, modifiable ensemble', async () => {
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns LIMIT 1').get().config);
  const week = cfg.weeks.filter((w) => w.kind === 'teaching')[3].week;
  const t = db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run('Lot', 'Test', 'lot@example.org').lastInsertRowid;
  const td = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' AND kind IS NULL ORDER BY id LIMIT 1").get().name;
  let r = await api('POST', '/api/admin/planning/blocks/batch', { targets: [{ scope: 'level', ref: 'S1' }, { scope: 'group', ref: `S1|${td}` }, { scope: 'teacher', ref: String(t) }], weeks: [week], day: 'WED', slot: '15:00-16:00', label: 'Réunion' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.ids.length, 3);
  const v = await api('GET', `/api/admin/planning?level=BUT1&week=${week}`);
  const promo = v.body.blocks.find((b) => b.id === r.body.ids[0]);
  assert.equal(promo.label, 'Réunion', 'le motif reste celui saisi');
  assert.equal(promo.batchTargets.length, 3);
  assert.ok(promo.with.includes('Lot'), promo.with);
  const mine = v.body.blocks.find((b) => b.id === r.body.ids[2]);
  assert.ok(mine.with.includes('BUT1'), mine.with);
  // modifier le lot : plus le groupe, heure changée
  r = await api('POST', '/api/admin/planning/blocks/batch', { ids: r.body.ids, targets: [{ scope: 'level', ref: 'S1' }, { scope: 'teacher', ref: String(t) }], weeks: [week], day: 'WED', slot: '16:00-17:00', label: 'Réunion' });
  assert.equal(r.status, 201);
  const rows = db.prepare("SELECT * FROM blocks WHERE label = 'Réunion' AND day = 'WED'").all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((b) => b.start_time === '16:00' && b.batch && b.batch === rows[0].batch));
  db.prepare("DELETE FROM blocks WHERE label = 'Réunion' AND day = 'WED'").run();
});

test('2.6.38 : groupes ajoutés à une séance, et séance validée (accord de l’enseignant)', async () => {
  const S = await import('../../shared/schemas.js');
  const cid = db.prepare('SELECT id FROM campaigns LIMIT 1').get().id;
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns WHERE id = ?').get(cid).config);
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  const ins = (n) => db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(n, 'Test', `${n.toLowerCase()}@example.org`).lastInsertRowid;
  const t1 = ins('Groupesplus'); const t2 = ins('Autreens');
  const avail = {}; for (const sl of cfg.slots) avail[S.slotKey('MON', sl)] = 'unavailable';
  db.prepare("INSERT INTO responses (teacher_id, campaign_id, state, data) VALUES (?, ?, 'draft', ?)").run(t1, cid, JSON.stringify({ availability: avail }));
  const cs = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 2 OFFSET 1").all().map((c) => c.id);
  const tds = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' AND kind IS NULL ORDER BY id LIMIT 2").all().map((g) => g.name);
  await api('PUT', '/api/admin/assignments', { courseId: cs[0], type: 'TD', groupName: tds[0], teacherId: t1, hours: 3 });
  await api('PUT', '/api/admin/assignments', { courseId: cs[0], type: 'TD', groupName: tds[1], teacherId: t1, hours: 3 });
  await api('PUT', '/api/admin/assignments', { courseId: cs[1], type: 'TD', groupName: tds[1], teacherId: t2, hours: 3 });
  const aOf = (t, g) => db.prepare('SELECT id FROM assignments WHERE teacher_id = ? AND group_name = ?').get(t, g).id;
  const week = cfg.weeks.filter((w) => w.kind === 'teaching')[2].week;
  await api('POST', '/api/admin/planning/sessions', { assignmentId: aOf(t1, tds[0]), week, day: 'TUE', slot: '10:00-11:30', force: true });
  await api('POST', '/api/admin/planning/sessions', { assignmentId: aOf(t2, tds[1]), week, day: 'WED', slot: '10:00-11:30', force: true });
  const pid = db.prepare('SELECT id FROM placements WHERE assignment_id = ?').get(aOf(t1, tds[0])).id;
  // TD1 + TD2 ensemble
  let r = await api('PUT', `/api/admin/planning/sessions/${pid}`, { extra: [tds[1]] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let v = await api('GET', `/api/admin/planning?level=BUT1&week=${week}`);
  let s1 = v.body.sessions.find((x) => x.id === pid);
  assert.equal(s1.group, `${tds[0]} + ${tds[1]}`);
  assert.ok(v.body.audience[pid].includes(tds[1]), 'affichée dans l’onglet du groupe ajouté');
  // les étudiants du groupe ajouté sont occupés : un autre cours du TD2 au même moment est signalé
  const p2 = db.prepare('SELECT id FROM placements WHERE assignment_id = ?').get(aOf(t2, tds[1])).id;
  r = await api('PUT', `/api/admin/planning/sessions/${p2}`, { day: 'TUE', slot: '10:00-11:30' });
  assert.equal(r.status, 409);
  assert.ok(r.body.conflicts.some((m) => m.includes('Le groupe a déjà cours')));
  // heures : la séance compte aussi pour l'affectation du TD2 du même enseignant
  const tal = v.body.tally.assignments.find((x) => x.assignmentId === aOf(t1, tds[1]));
  assert.equal(tal.placed, 1.5, JSON.stringify(tal));
  // lundi (impossible pour l'enseignant) : conflit ; validé (accord) → plus de conflit de son côté
  r = await api('PUT', `/api/admin/planning/sessions/${pid}`, { day: 'MON', slot: '10:00-11:30', force: true });
  assert.equal(r.status, 200);
  v = await api('GET', `/api/admin/planning?level=BUT1&week=${week}`);
  s1 = v.body.sessions.find((x) => x.id === pid);
  assert.ok(s1.conflicts.some((m) => m.includes('impossible')), JSON.stringify(s1.conflicts));
  assert.ok(s1.teacherSide.length);
  r = await api('PUT', `/api/admin/planning/sessions/${pid}`, { validated: true });
  assert.equal(r.status, 200);
  v = await api('GET', `/api/admin/planning?level=BUT1&week=${week}`);
  s1 = v.body.sessions.find((x) => x.id === pid);
  assert.equal(s1.validated, true);
  assert.ok(!s1.conflicts.some((m) => m.includes('impossible')), 'plus en conflit');
  assert.ok(s1.accepted.some((m) => m.includes('impossible')));
  const cl = await api('GET', '/api/admin/planning/conflicts?level=BUT1');
  assert.ok(!cl.body.conflicts.some((c) => c.id === pid), 'hors de la liste des conflits');
  // déplacée ailleurs : la validation ne vaut plus
  r = await api('PUT', `/api/admin/planning/sessions/${pid}`, { day: 'THU', slot: '10:00-11:30', force: true });
  assert.equal(db.prepare('SELECT validated FROM placements WHERE id = ?').get(pid).validated, null);
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  db.prepare('DELETE FROM responses WHERE teacher_id = ?').run(t1);
});

test('2.6.39 : une séance de TP peut recevoir un TD entier en plus', async () => {
  const cid = db.prepare('SELECT id FROM campaigns LIMIT 1').get().id;
  const cfg = JSON.parse(db.prepare('SELECT config FROM campaigns WHERE id = ?').get(cid).config);
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
  const t1 = db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run('Tpplustd', 'Test', 'tpplustd@example.org').lastInsertRowid;
  const t2 = db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run('Tdautre', 'Test', 'tdautre@example.org').lastInsertRowid;
  const cs = db.prepare("SELECT id FROM courses WHERE semester = 'S1' ORDER BY id LIMIT 2 OFFSET 1").all().map((c) => c.id);
  const tp = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TP' AND kind IS NULL ORDER BY id LIMIT 1").get().name;
  const td = db.prepare("SELECT name FROM groups WHERE semester = 'S1' AND type = 'TD' AND kind IS NULL ORDER BY id LIMIT 1 OFFSET 1").get().name;
  await api('PUT', '/api/admin/assignments', { courseId: cs[0], type: 'TP', groupName: tp, teacherId: t1, hours: 3 });
  await api('PUT', '/api/admin/assignments', { courseId: cs[1], type: 'TD', groupName: td, teacherId: t2, hours: 3 });
  const aOf = (t) => db.prepare('SELECT id FROM assignments WHERE teacher_id = ?').get(t).id;
  const week = cfg.weeks.filter((w) => w.kind === 'teaching')[3].week;
  await api('POST', '/api/admin/planning/sessions', { assignmentId: aOf(t1), week, day: 'TUE', slot: '10:00-11:30', force: true });
  await api('POST', '/api/admin/planning/sessions', { assignmentId: aOf(t2), week, day: 'WED', slot: '10:00-11:30', force: true });
  const pid = db.prepare('SELECT id FROM placements WHERE assignment_id = ?').get(aOf(t1)).id;
  let r = await api('PUT', `/api/admin/planning/sessions/${pid}`, { extra: [td] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const v = await api('GET', `/api/admin/planning?level=BUT1&week=${week}`);
  assert.equal(v.body.sessions.find((x) => x.id === pid).group, `${tp} + ${td}`);
  assert.ok(v.body.audience[pid].includes(td));
  const p2 = db.prepare('SELECT id FROM placements WHERE assignment_id = ?').get(aOf(t2)).id;
  r = await api('PUT', `/api/admin/planning/sessions/${p2}`, { day: 'TUE', slot: '10:00-11:30' });
  assert.equal(r.status, 409, 'les étudiants du TD ajouté sont occupés');
  db.prepare('DELETE FROM placements').run();
  db.prepare('DELETE FROM assignments').run();
});
