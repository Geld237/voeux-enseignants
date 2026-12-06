/**
 * Robustesse : des données d'anciennes versions, incomplètes ou abîmées ne doivent jamais empêcher
 * un écran de s'afficher (erreur 500). Chaque écran de l'espace équipe est ouvert après avoir « abîmé » la base.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-robuste-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.ADMIN_PASSWORD = 'secret-test';

const { db } = await import('../db/connection.js');
const { seed } = await import('../db/seed.js');
const { createApp } = await import('../index.js');
const { issueToken } = await import('../lib/tokens.js');

let server, base, cookie;
before(async () => {
  seed({ withTeachers: true });
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(base + '/api/auth/admin-login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ password: 'secret-test' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(() => { server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const get = async (url, c = cookie) => {
  const r = await fetch(base + url, { headers: { Cookie: c } });
  return { status: r.status, text: await r.text() };
};

const SCREENS = [
  '/api/admin/teachers', '/api/admin/messages', '/api/admin/courses', '/api/admin/repartition/proposals', '/api/admin/campaign',
  '/api/admin/groups', '/api/admin/rooms', '/api/admin/planning', '/api/admin/planning?level=BUT2', '/api/admin/settings',
  '/api/admin/users', '/api/admin/health', '/api/admin/export.csv', '/api/admin/export.json', '/api/admin/export-repartition.csv',
  '/api/admin/planning/hyperplanning.csv?level=BUT1', '/api/admin/transfer/export.json', '/api/admin/excel/fiche.xlsx',
];

async function allScreensOk(label) {
  for (const url of SCREENS) {
    const r = await get(url);
    assert.ok(r.status < 500, `${label} : ${url} → ${r.status} ${r.text.slice(0, 200)}`);
  }
  const h = JSON.parse((await get('/api/health')).text);
  assert.equal(h.ok, true, `${label} : ${JSON.stringify(h.checks)}`);
}

test('données propres : tous les écrans s’affichent', async () => {
  await allScreensOk('données propres');
});

test('données anciennes ou abîmées : tous les écrans s’affichent quand même', async () => {
  const camp = db.prepare('SELECT id, config FROM campaigns LIMIT 1').get();
  const [t1, t2, t3, t4, t5] = db.prepare('SELECT id FROM teachers ORDER BY id LIMIT 5').all().map((t) => t.id);
  const course = db.prepare('SELECT id FROM courses LIMIT 1').get().id;
  const put = (tid, data, state = 'submitted') => db.prepare(
    `INSERT INTO responses (teacher_id, campaign_id, state, data, submitted_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (teacher_id, campaign_id) DO UPDATE SET data = excluded.data, state = excluded.state`,
  ).run(tid, camp.id, state, data, new Date().toISOString());
  put(t1, '{ceci n’est pas du JSON');
  // ancien format : type en minuscules, durée de séance absente, groupes en texte, évaluation inconnue
  put(t2, JSON.stringify({ teacherStatus: 'statut-disparu', wishes: [{ courseId: course, interventions: [{ type: 'td', hoursPerGroup: '15', groups: 'TD1' }], evaluation: { kind: 'exam' } }, { pasDeCours: true }], availability: 'tout le temps', organisation: { maxDays: 12 } }));
  put(t3, '[]');
  put(t4, 'null', 'draft');
  put(t5, JSON.stringify({ wishes: 'aucun', exceptions: [{ from: 'demain' }] }), 'draft');
  // réglages de campagne incomplets (import d'une ancienne version)
  const cfg = JSON.parse(camp.config);
  delete cfg.statuses; delete cfg.coefficients; cfg.sessionLengths = 'x';
  db.prepare('UPDATE campaigns SET config = ? WHERE id = ?').run(JSON.stringify(cfg), camp.id);
  // salle abîmée, réglage d'export abîmé, modèle de message abîmé
  db.prepare("UPDATE rooms SET features = 'oups', busy = '{' WHERE id = (SELECT MIN(id) FROM rooms)").run();
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('hpExport', '{cassé'), ('modele:invitation', 'pas du json')").run();

  await allScreensOk('données abîmées');

  // L'enseignant au vœu d'ancien format peut toujours ouvrir et enregistrer sa fiche (vœu réparé, pas perdu)
  const { token } = issueToken({ teacherId: t2, campaignId: camp.id });
  const ex = await fetch(base + '/api/auth/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ token }) });
  const tcookie = ex.headers.get('set-cookie').split(';')[0];
  const me = await get('/api/teacher/me', tcookie);
  assert.equal(me.status, 200, me.text.slice(0, 200));
  const draft = JSON.parse(me.text).response.draft;
  assert.equal(draft.wishes.length, 1);
  assert.equal(draft.wishes[0].interventions[0].type, 'TD');
  assert.equal(draft.wishes[0].interventions[0].hoursPerGroup, 15);

  // Les données illisibles sont signalées dans le journal (Réglages › Diagnostic)
  const h = JSON.parse((await get('/api/admin/health')).text);
  assert.ok(h.issues.some((i) => i.kind === 'donnée illisible'), JSON.stringify(h.issues));
});

test('aucune campagne : message clair, pas d’erreur 500', async () => {
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('DELETE FROM campaigns').run();
  for (const url of SCREENS) {
    const r = await get(url);
    assert.ok(r.status < 500, `sans campagne : ${url} → ${r.status} ${r.text.slice(0, 200)}`);
  }
  const h = JSON.parse((await get('/api/health')).text);
  assert.equal(h.ok, false);
  assert.ok(h.checks.some((c) => c.name === 'Campagne en cours' && !c.ok));
});
