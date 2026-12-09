/** Fiche de vœux Excel : téléchargement, remplissage, import. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-excel-'));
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
const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base }, body: JSON.stringify(body) }).then((r) => r.json());

test('fiche Excel vierge remplie puis importée', async () => {
  const t = db.prepare('SELECT * FROM teachers LIMIT 1').get();
  const res = await fetch(`${base}/api/admin/excel/fiche.xlsx?format=app`, { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
  const courseLabel = wb.getWorksheet('Listes').getCell('A1').value;
  assert.ok(courseLabel.includes('—'));

  const E = wb.getWorksheet('Enseignant');
  E.getCell('B1').value = t.last_name;
  E.getCell('B2').value = t.first_name;
  E.getCell('B3').value = t.email.toUpperCase();
  E.getCell('B4').value = '06 12 34 56 78';
  const V = wb.getWorksheet('Vœux');
  V.getRow(2).values = [courseLabel, 'TD', 'Indifférent 2', 12, '1h30', 'Indifférent', 'Une séance par semaine'];
  V.getRow(3).values = ['ZZZ — inconnue', 'TD'];
  const D = wb.getWorksheet('Disponibilités');
  D.getCell('B2').value = 'Préféré';
  D.getCell('C3').value = 'impossible';
  const buf = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');

  const preview = await post('/api/admin/excel/import', { file: buf, filename: 'f.xlsx' });
  assert.equal(preview.teacher.id, t.id);
  assert.equal(preview.saved, false);
  assert.equal(preview.interventions, 1);
  assert.equal(preview.slots, 2);
  assert.ok(preview.issues.some((i) => i.includes('introuvable')));

  const done = await post('/api/admin/excel/import', { file: buf, filename: 'f.xlsx', confirm: true });
  assert.equal(done.saved, true);
  const row = db.prepare('SELECT data FROM responses WHERE teacher_id = ?').get(t.id);
  const draft = JSON.parse(row.data);
  assert.equal(draft.wishes[0].interventions[0].anyGroups, 2);
  assert.equal(draft.wishes[0].interventions[0].sessionLength, 1.5);
  assert.equal(db.prepare('SELECT phone FROM teachers WHERE id = ?').get(t.id).phone, '06 12 34 56 78');

  // La fiche pré-remplie se relit à l'identique
  const pre = await fetch(`${base}/api/admin/excel/fiche.xlsx?format=app&teacherId=${t.id}`, { headers: { Cookie: cookie } });
  const again = await post('/api/admin/excel/import', { file: Buffer.from(await pre.arrayBuffer()).toString('base64') });
  assert.equal(again.teacher.id, t.id);
  assert.equal(again.interventions, 1);
  assert.equal(again.slots, 2);
  assert.deepEqual(again.issues, []);
});

test('fichier illisible refusé proprement', async () => {
  const r = await post('/api/admin/excel/import', { file: Buffer.from('pas un excel').toString('base64') });
  assert.match(r.message, /Excel/);
});

test('Excel : remarque non dupliquée, heure Excel, valeurs hors limites signalées sans rejet', async () => {
  const t = db.prepare('SELECT * FROM teachers ORDER BY id LIMIT 1 OFFSET 1').get();
  const res = await fetch(`${base}/api/admin/excel/fiche.xlsx?format=app&teacherId=${t.id}`, { headers: { Cookie: cookie } });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
  const label = wb.getWorksheet('Listes').getCell('A2').value;
  const V = wb.getWorksheet('Vœux');
  V.getRow(2).values = [label, 'CM', '', 10, '2h', '', '', '', '', '', '', '', 'Une remarque'];
  V.getRow(3).values = [label, 'TD', 'Indifférent 1', 600, '90 min', 'S37–S39'];
  wb.getWorksheet('Organisation').getCell('B3').value = new Date(Date.UTC(1899, 11, 30, 9, 0));
  const b64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
  const r = await post('/api/admin/excel/import', { file: b64, teacherId: t.id, confirm: true });
  assert.equal(r.saved, true, JSON.stringify(r));
  assert.ok(r.issues.some((i) => i.includes('600')));
  const d = JSON.parse(db.prepare('SELECT data FROM responses WHERE teacher_id = ?').get(t.id).data);
  assert.equal(d.organisation.earliestStart, '09:00');
  const td = d.wishes[0].interventions.find((i) => i.type === 'TD');
  assert.equal(td.sessionLength, 1.5);
  assert.deepEqual(td.weeks, [37, 38, 39]);
  // Aller-retour : la remarque reste unique
  const again = await fetch(`${base}/api/admin/excel/fiche.xlsx?format=app&teacherId=${t.id}`, { headers: { Cookie: cookie } });
  await post('/api/admin/excel/import', { file: Buffer.from(await again.arrayBuffer()).toString('base64'), teacherId: t.id, confirm: true });
  const d2 = JSON.parse(db.prepare('SELECT data FROM responses WHERE teacher_id = ?').get(t.id).data);
  assert.equal(d2.wishes[0].note, 'Une remarque');
});
