/** CM sur une partie des groupes, sous-groupes de TP (moitiés) et groupes de langue. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-lang-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.SMTP_HOST = '';
process.env.ADMIN_PASSWORD = 'secret-test';

const { db } = await import('../db/connection.js');
const { seed } = await import('../db/seed.js');
const { createApp } = await import('../index.js');
const P = await import('../lib/planner.js');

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
const teacher = (n) => db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(`ESSAI${n}`, 'Prof', `essai${n}@example.org`).lastInsertRowid;
const course = (code) => db.prepare('SELECT * FROM courses WHERE code = ?').get(code);

test('CM pour une partie des groupes : public enregistré, volume dû par public, conflits limités à ces groupes', async () => {
  const c = course('R1.02'); // CM 38 h, 5 TD
  const t1 = teacher(1);
  const t2 = teacher(2);
  // CM 1 : TD1 à TD3 (ordre et doublons normalisés)
  let r = await api('PUT', '/api/admin/assignments', { courseId: c.id, type: 'CM', groupName: 'TD3, TD1,TD2,TD2', teacherId: t1, hours: 38 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // CM 2 : TD4 et TD5 avec un autre enseignant
  r = await api('PUT', '/api/admin/assignments', { courseId: c.id, type: 'CM', groupName: 'TD4,TD5', teacherId: t2, hours: 38 });
  const cms = r.body.course.assignments.filter((a) => a.type === 'CM').map((a) => a.groupName).sort();
  assert.deepEqual(cms, ['TD1,TD2,TD3', 'TD4,TD5']);
  assert.equal(r.body.course.need.CM, 76, 'volume CM dû pour chacun des deux publics');
  // tous les TD cochés = toute la promotion
  const t3 = teacher(3);
  const all = await api('PUT', '/api/admin/assignments', { courseId: c.id, type: 'CM', groupName: 'TD1,TD2,TD3,TD4,TD5', teacherId: t3, hours: 38 });
  assert.ok(all.body.course.assignments.some((a) => a.type === 'CM' && a.groupName === '' && a.teacherId === t3));
  await api('PUT', '/api/admin/assignments', { courseId: c.id, type: 'CM', groupName: '', teacherId: null });
  // changer les groupes d'un CM affecté
  const ch = await api('PUT', '/api/admin/assignments/cm-groups', { courseId: c.id, from: 'TD4,TD5', to: 'TD5,TD4' });
  assert.equal(ch.status, 200);
  assert.equal((await api('PUT', '/api/admin/assignments/cm-groups', { courseId: c.id, from: 'TD4,TD5', to: 'TD1,TD2,TD3' })).status, 409);

  // public du CM pour le planificateur : TP des TD1-TD3 seulement
  const ctx = P.loadContext(db.prepare('SELECT id FROM campaigns').get().id);
  const a1 = ctx.assignments.find((a) => a.courseId === c.id && a.type === 'CM' && a.groupName === 'TD1,TD2,TD3');
  const atoms = P.audienceAtoms(a1, ctx.courses.get(c.id), ctx.groups);
  assert.ok(atoms.includes('S1:TP1A') && atoms.includes('S1:TP3B'));
  assert.ok(!atoms.some((x) => x.startsWith('S1:TP4') || x.startsWith('S1:TP5') || x === 'S1:*'));
  assert.equal(P.describe(ctx, a1).group, 'TD1+TD2+TD3');
  // les deux CM peuvent avoir lieu en même temps (publics disjoints) : la génération les place sans conflit
  const g = await api('POST', '/api/admin/planning/generate', { level: 'BUT1' });
  assert.equal(g.status, 200, JSON.stringify(g.body));
  const view = await api('GET', '/api/admin/planning?level=BUT1');
  assert.ok(view.body.sessions.some((s) => s.group === 'TD1+TD2+TD3'));
});

test('sous-groupes de TP et groupes de langue : rattachés aux ressources de langue, en parallèle s’ils ne partagent personne', async () => {
  const groups = (await api('GET', '/api/admin/groups')).body.groups;
  const tp = (n) => groups.find((g) => g.semester === 'S1' && g.name === n);
  // couper TP1A et TP1B en deux
  let r = await api('POST', `/api/admin/groups/${tp('TP1A').id}/split`, {});
  assert.deepEqual(r.body.created, ['TP1A-1', 'TP1A-2']);
  r = await api('POST', `/api/admin/groups/${tp('TP1B').id}/split`, {});
  const sub = r.body.groups.find((g) => g.name === 'TP1A-1');
  assert.equal(sub.kind, 'sub');
  assert.equal(sub.parentName, 'TP1A');
  assert.equal(sub.size, Math.ceil((tp('TP1A').size || 0) / 2));
  // deux groupes de langue pour la LV2 Espagnol
  const lv2 = course('R1.AL.31');
  const deb = await api('POST', '/api/admin/groups', { semester: 'S1', type: 'TP', kind: 'lang', name: 'Espagnol débutant', members: ['TP1A-1', 'TP1B-1'], courses: [lv2.code] });
  assert.equal(deb.status, 200, JSON.stringify(deb.body));
  await api('POST', '/api/admin/groups', { semester: 'S1', type: 'TP', kind: 'lang', name: 'Espagnol confirmé', members: ['TP1A-2', 'TP1B-2'], courses: [lv2.code] });

  // répartition : pour la LV2, les groupes de langue remplacent les TP ; les sous-groupes ne sont pas des TP ordinaires
  const rep = (await api('GET', '/api/admin/courses')).body.courses;
  assert.deepEqual(rep.find((x) => x.code === lv2.code).groupsTP, ['Espagnol débutant', 'Espagnol confirmé']);
  assert.equal(rep.find((x) => x.code === lv2.code).need.TP, lv2.pn_tp * 2);
  assert.ok(!rep.find((x) => x.code === 'R1.10').groupsTP.includes('TP1A-1'), 'sous-groupe absent des TP ordinaires');

  // affectations et emploi du temps
  const ta = teacher(10);
  const tb = teacher(11);
  await api('PUT', '/api/admin/assignments', { courseId: lv2.id, type: 'TP', groupName: 'Espagnol débutant', teacherId: ta, hours: lv2.pn_tp });
  await api('PUT', '/api/admin/assignments', { courseId: lv2.id, type: 'TP', groupName: 'Espagnol confirmé', teacherId: tb, hours: lv2.pn_tp });
  const ctx = P.loadContext(db.prepare('SELECT id FROM campaigns').get().id);
  const A = ctx.assignments.find((a) => a.groupName === 'Espagnol débutant');
  const B = ctx.assignments.find((a) => a.groupName === 'Espagnol confirmé');
  const atomsA = P.audienceAtoms(A, ctx.courses.get(lv2.id), ctx.groups);
  const atomsB = P.audienceAtoms(B, ctx.courses.get(lv2.id), ctx.groups);
  assert.deepEqual(atomsA.sort(), ['S1:TP1A-1', 'S1:TP1B-1']);
  assert.ok(!atomsA.some((x) => atomsB.includes(x)), 'débutants et confirmés : personne en commun');
  // un TP coupé en deux a pour public ses deux moitiés : il est en conflit avec chacun des deux groupes de langue
  const tpAtoms = P.audienceAtoms({ type: 'TP', groupName: 'TP1A' }, ctx.courses.get(lv2.id), ctx.groups);
  assert.deepEqual(tpAtoms.sort(), ['S1:TP1A-1', 'S1:TP1A-2']);

  // renommer un sous-groupe : suit dans les groupes de langue
  const fresh = (await api('GET', '/api/admin/groups')).body.groups;
  const s1 = fresh.find((g) => g.name === 'TP1A-1');
  await api('PUT', `/api/admin/groups/${s1.id}`, { semester: 'S1', name: 'TP1A-α', type: 'TP', parcours: null, parentId: s1.parentId, size: s1.size, kind: 'sub' });
  const after = (await api('GET', '/api/admin/groups')).body.groups;
  assert.ok(after.find((g) => g.name === 'Espagnol débutant').members.includes('TP1A-α'));
  // supprimer le TP : ses moitiés disparaissent, et des groupes de langue
  await api('DELETE', `/api/admin/groups/${tp('TP1A').id}`);
  const end = (await api('GET', '/api/admin/groups')).body.groups;
  assert.ok(!end.some((g) => g.semester === 'S1' && g.name.startsWith('TP1A')), JSON.stringify(end.filter((g) => g.name.startsWith('TP1A'))));
  assert.deepEqual(end.find((g) => g.name === 'Espagnol débutant').members, ['TP1B-1']);
});
