/** Import de la liste des enseignants : NOM, Prénom, Mail, Tél., Statut ; cases vides sautées. Données fictives. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-liste-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.ADMIN_PASSWORD = 'secret-test';

const { db } = await import('../db/connection.js');
const { seed, applyDataMigrations } = await import('../db/seed.js');
const { createApp } = await import('../index.js');
const R = await import('../lib/responses.js');
const { formatPhone } = await import('../lib/teacherList.js');

let server, base, cookie;
before(async () => {
  seed({ withTeachers: false });
  applyDataMigrations();
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(base + '/api/auth/admin-login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ password: 'secret-test' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(() => { server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const api = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const row = (email) => db.prepare('SELECT * FROM teachers WHERE email = ?').get(email);

const LIST = [
  'NOM\tPrénom\tMail Universitaire\tTél. Portable\tStatut',
  'ALPHA\tAnne\tanne.alpha@exemple.fr\t06 11 22 33 44\tVACATAIRE',
  'BETA\tBruno\tbruno.beta@exemple.fr\t\tVacataire ',
  'GAMMA\tChloé\tchloe.gamma@exemple.fr\t06.11.22.33.45\tMCF HDR',
  'DELTA ( DELTA-OMEGA)\tDina\tDina.Delta@Exemple.fr \t0611223346\tESAS',
  'EPSILON\tEric\teric.epsilon@exemple.fr\t06 11 22 33 47\tDoctorant ATER',
  'ZETA\tZoé\tzoe.zeta@exemple.fr\t06 11 22 33 48\tDoctorante Vacataire',
  'ETA\tEmma\temma.eta@exemple.fr\t06 11 22 33 49\tMAST',
  'THETA\tTom\t\t06 11 22 33 50\tEnseignant RT',
  'IOTA\tInès\tines.iota@exemple.fr\t06 11 22 33 51\tEnseignant RT',
  'KAPPA\tKarim\tkarim.kappa@exemple.fr\t06 11 22 33 52\tPR',
  'LAMBDA\tLéa\tlea.lambda@exemple.fr\t06 11 22 33 53\tCDD',
  'MU\tMarc\tmarc.mu@exemple.fr\t06 11 22 33 54\tDoctorante',
].join('\n');

test('liste collée : téléphone et statut repris, cases vides sautées', async () => {
  assert.equal(formatPhone('06.11.22.33.45'), '06 11 22 33 45');
  assert.equal(formatPhone('0611223346'), '06 11 22 33 46');
  assert.equal(formatPhone(611223346), '06 11 22 33 46'); // nombre Excel : 0 du début perdu
  assert.equal(formatPhone('+33 6 11 22 33 46'), '+33 6 11 22 33 46');
  const r = await api('POST', '/api/admin/teachers/import', { text: LIST });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.added, 11);
  assert.equal(r.body.errors.length, 1, JSON.stringify(r.body)); // THETA : pas d'e-mail
  assert.match(r.body.errors[0], /THETA/);
  assert.equal(r.body.warnings.length, 1, JSON.stringify(r.body.warnings)); // IOTA : statut non reconnu
  assert.match(r.body.warnings[0], /Enseignant RT/);
  const expect = {
    'anne.alpha@exemple.fr': ['vacataire', '06 11 22 33 44'],
    'bruno.beta@exemple.fr': ['vacataire', null],
    'chloe.gamma@exemple.fr': ['ec', '06 11 22 33 45'],
    'dina.delta@exemple.fr': ['second_degre', '06 11 22 33 46'],
    'eric.epsilon@exemple.fr': ['ater', '06 11 22 33 47'],
    'zoe.zeta@exemple.fr': ['vacataire', '06 11 22 33 48'],
    'emma.eta@exemple.fr': ['contractuel', '06 11 22 33 49'],
    'ines.iota@exemple.fr': [null, '06 11 22 33 51'],
    'karim.kappa@exemple.fr': ['ec', '06 11 22 33 52'],
    'lea.lambda@exemple.fr': ['contractuel', '06 11 22 33 53'],
    'marc.mu@exemple.fr': ['doctorant', '06 11 22 33 54'],
  };
  for (const [email, [status, phone]] of Object.entries(expect)) {
    const t = row(email);
    assert.ok(t, email);
    assert.equal(t.status, status, email);
    assert.equal(t.phone, phone, email);
  }
  assert.equal(row('dina.delta@exemple.fr').last_name, 'DELTA ( DELTA-OMEGA)');
  // statut connu affiché dans la liste et repris dans la fiche
  const alpha = r.body.teachers.find((t) => t.email === 'anne.alpha@exemple.fr');
  assert.equal(alpha.teacherStatus, 'vacataire');
  const c = R.getCurrentCampaign();
  assert.equal(R.getResponse(alpha.id, c.id).knownStatus, 'vacataire');
});

test('nouvel import : cases vides sautées, enseignant sans e-mail retrouvé par son nom', async () => {
  // THETA créé à la main, puis la liste (sans e-mail pour lui) met à jour son téléphone
  db.prepare("INSERT INTO teachers (last_name, first_name, email) VALUES ('THETA', 'Tom', 'tom.theta@exemple.fr')").run();
  const text = [
    'NOM;Prénom;Mail;Tél.;Statut',
    'ALPHA;Anne;anne.alpha@exemple.fr;;',
    'THETA;Tom;;06 11 22 33 50;MCF',
    'BETA;Bruno;bruno.beta@exemple.fr;07 11 22 33 44;',
  ].join('\n');
  const r = await api('POST', '/api/admin/teachers/import', { text });
  assert.equal(r.body.updated, 3, JSON.stringify(r.body));
  assert.equal(r.body.errors.length, 0);
  assert.equal(row('anne.alpha@exemple.fr').phone, '06 11 22 33 44'); // gardé
  assert.equal(row('anne.alpha@exemple.fr').status, 'vacataire'); // gardé
  assert.equal(row('tom.theta@exemple.fr').phone, '06 11 22 33 50');
  assert.equal(row('tom.theta@exemple.fr').status, 'ec');
  assert.equal(row('bruno.beta@exemple.fr').phone, '07 11 22 33 44');
});

test('liste en fichier Excel', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Liste');
  ws.addRow(['Statut', 'NOM', 'Prénom', 'Tél.', 'Mail']);
  ws.addRow(['PRAG', 'NU', 'Nora', '06 11 22 33 60', 'nora.nu@exemple.fr']);
  ws.addRow(['', 'XI', 'Xavier', '', { text: 'xavier.xi@exemple.fr', hyperlink: 'mailto:xavier.xi@exemple.fr' }]);
  const file = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
  const r = await api('POST', '/api/admin/teachers/import', { file, filename: 'liste.xlsx' });
  assert.equal(r.body.added, 2, JSON.stringify(r.body));
  assert.equal(row('nora.nu@exemple.fr').status, 'second_degre');
  assert.equal(row('xavier.xi@exemple.fr').status, null);
  assert.equal(row('xavier.xi@exemple.fr').phone, null);
});

test('session de l’équipe prolongée tant qu’on s’en sert ; message clair une fois expirée', async () => {
  const { hashToken } = await import('../lib/tokens.js');
  const sid = cookie.split('=')[1];
  const soon = new Date(Date.now() + 30 * 60_000).toISOString();
  db.prepare('UPDATE sessions SET expires_at = ? WHERE id_hash = ?').run(soon, hashToken(sid));
  const r = await fetch(base + '/api/admin/teachers', { headers: { Cookie: cookie, Origin: base } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie') || '', /sid=/);
  const exp = db.prepare('SELECT expires_at FROM sessions WHERE id_hash = ?').get(hashToken(sid)).expires_at;
  assert.ok(new Date(exp) - Date.now() > 7 * 3600_000, exp);
  db.prepare('UPDATE sessions SET expires_at = ? WHERE id_hash = ?').run(new Date(Date.now() - 1000).toISOString(), hashToken(sid));
  const gone = await fetch(base + '/api/admin/teachers', { headers: { Cookie: cookie, Origin: base } });
  assert.equal(gone.status, 401);
  assert.match((await gone.json()).message, /reconnectez-vous/);
});

test('valider tous les brouillons, même campagne close', async () => {
  const S = await import('../../shared/schemas.js');
  // la session a expiré dans le test précédent : reconnexion
  const r0 = await fetch(base + '/api/auth/admin-login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ password: 'secret-test' }) });
  cookie = r0.headers.get('set-cookie').split(';')[0];
  const c = R.getCurrentCampaign();
  const course = R.getCourses(c.id, { activeOnly: true })[0];
  const t1 = row('anne.alpha@exemple.fr');
  const t2 = row('bruno.beta@exemple.fr');
  const wish = { ...S.newWish(course), courseId: course.id, interventions: [{ ...S.newIntervention('TD', null), anyGroups: 1, hoursPerGroup: 10, sessionLength: 2 }] };
  R.saveDraft(t1.id, c.id, { ...S.emptyDraft(), wishes: [wish] }, c.config);
  R.saveDraft(t2.id, c.id, S.emptyDraft(), c.config); // fiche vide : laissée en brouillon
  db.prepare("UPDATE campaigns SET closes_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(c.id);
  const r = await api('POST', '/api/admin/teachers/validate-drafts');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.validated, 1);
  assert.equal(r.body.skipped, 1);
  assert.equal(r.body.incomplete.length, 1); // grille vide notamment
  assert.equal(R.getResponse(t1.id, c.id).state, 'submitted');
  assert.equal(R.getResponse(t2.id, c.id).state, 'draft');
});
