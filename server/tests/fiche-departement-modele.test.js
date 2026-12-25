/** Fiche du département générée par le logiciel (un onglet) : vierge, pré-remplie, puis relue par l'import. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-modele-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.ADMIN_PASSWORD = 'secret-test';

const { db } = await import('../db/connection.js');
const { seed, applyDataMigrations } = await import('../db/seed.js');
const { createApp } = await import('../index.js');
const R = await import('../lib/responses.js');
const { parseFicheWorkbook } = await import('../lib/excelFiche.js');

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
  return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()), headers: r.headers };
};

test('fiche vierge : un onglet, semestres choisis, liste des ressources, date limite et destinataires', async () => {
  const o = await api('PUT', '/api/admin/excel/options', { semesters: ['S1', 'S3'], contact: 'equipe@exemple.fr' });
  assert.equal(o.status, 200);
  assert.deepEqual(o.body.semesters, ['S1', 'S3']);
  const r = await api('GET', '/api/admin/excel/fiche.xlsx?format=departement');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /S1-S3/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(r.body);
  assert.equal(wb.worksheets.length, 1);
  const ws = wb.worksheets[0];
  assert.match(ws.getCell('A1').value, /Semestres 1 et 3/);
  assert.match(ws.getCell('A2').value, /equipe@exemple\.fr.*AU PLUS TARD LE/);
  assert.match(ws.getCell('A8').value, /S5 a déjà été demandé/);
  const listed = [];
  for (let r2 = 2; ws.getCell(r2, 27).value; r2 += 1) listed.push(ws.getCell(r2, 27).value);
  assert.ok(listed.some((x) => x.startsWith('R1.01 — ')));
  assert.ok(!listed.some((x) => /^R5\./.test(x)));
  assert.ok(ws.getColumn(27).hidden);
  assert.equal(ws.getCell('I23').value, '8h30 - 10h');
  assert.equal(ws.getCell('B3').value, null);
  // ordre des éléments exigé par Excel : <outlinePr> avant <pageSetUpPr> (sinon « problème dans le contenu »)
  const xml = await (await JSZip.loadAsync(r.body)).file('xl/worksheets/sheet1.xml').async('string');
  const sheetPr = xml.match(/<sheetPr>(.*?)<\/sheetPr>/)?.[1] || '';
  assert.ok(!/<pageSetUpPr[^>]*\/>\s*<outlinePr/.test(sheetPr), sheetPr);
  // retour à « tous les semestres »
  await api('PUT', '/api/admin/excel/options', { semesters: ['S1', 'S3', 'S5'], contact: '' });
});

test('fiche pré-remplie : relue à l’identique par l’import', async () => {
  const c = R.getCurrentCampaign();
  const courses = R.getCourses(c.id, { activeOnly: true });
  const r101 = courses.find((x) => x.code === 'R1.01');
  const id = Number(db.prepare("INSERT INTO teachers (last_name, first_name, email, phone) VALUES ('ESSAI', 'Paul', 'paul.essai@exemple.fr', '0600000000')").run().lastInsertRowid);
  const [s0, s1] = c.config.slots;
  const draft = {
    wishes: [{
      courseId: r101.id,
      interventions: [
        { type: 'CM', groups: [], anyGroups: null, hoursPerGroup: 9, sessionLength: 1.5, rhythm: 'weekly', weeks: [], anyWeeks: true },
        { type: 'TD', groups: [], anyGroups: 2, hoursPerGroup: 12, sessionLength: 2, rhythm: 'weekly', weeks: [38, 39, 40], anyWeeks: false },
      ],
      evaluation: { kind: 'common', duration: 2, weeks: [50] },
    }],
    availability: { [`MON|${s0}`]: 'unavailable', [`TUE|${s1}`]: 'possible', [`WED|${s0}`]: 'avoid' },
    comment: 'Salle avec vidéoprojecteur',
  };
  R.saveDraft(id, c.id, draft, c.config);
  const r = await api('GET', `/api/admin/excel/fiche.xlsx?format=departement&teacherId=${id}`);
  assert.equal(r.status, 200);
  const p = await parseFicheWorkbook(r.body, { campaign: c, courses, allCourses: R.getCourses(c.id) });
  assert.equal(p.format, 'departement');
  assert.equal(p.teacher.lastName, 'ESSAI');
  assert.equal(p.teacher.email, 'paul.essai@exemple.fr');
  const w = p.draft.wishes.find((x) => x.courseId === r101.id);
  assert.ok(w, JSON.stringify(p.issues));
  const cm = w.interventions.find((x) => x.type === 'CM');
  const td = w.interventions.find((x) => x.type === 'TD');
  assert.equal(cm.hoursPerGroup, 9);
  assert.equal(td.hoursPerGroup, 12);
  assert.equal(td.anyGroups, 2);
  assert.deepEqual(td.weeks, [38, 39, 40]);
  assert.equal(w.evaluation.kind, 'common');
  assert.deepEqual(w.evaluation.weeks, [50]);
  assert.equal(p.draft.availability[`MON|${s0}`], 'unavailable');
  assert.equal(p.draft.availability[`TUE|${s1}`], 'possible');
  assert.equal(p.draft.availability[`WED|${s0}`], 'avoid');
  assert.match(p.draft.comment, /vidéoprojecteur/);
  // le modèle détaillé reste disponible
  const app = await api('GET', `/api/admin/excel/fiche.xlsx?teacherId=${id}`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(app.body);
  assert.ok(wb.worksheets.length > 1);
});

test('plus de 8 ressources et plus de 7 créneaux : lignes ajoutées, rien de perdu', async () => {
  const { buildDepartmentFiche } = await import('../lib/ficheDepartement.js');
  const c = structuredClone(R.getCurrentCampaign());
  c.config.slots = ['08:00-09:00', '09:00-10:30', '10:30-12:00', '12:00-13:00', '13:00-14:30', '14:30-16:00', '16:00-17:30', '17:30-19:00', '19:00-20:00'];
  const courses = R.getCourses(c.id, { activeOnly: true }).slice(0, 11);
  const draft = {
    wishes: courses.map((x, i) => ({ courseId: x.id, interventions: [{ type: 'TD', groups: [], anyGroups: 1, hoursPerGroup: 3 + i, sessionLength: 1.5, weeks: [], anyWeeks: true }], evaluation: { kind: 'none' } })),
    availability: { 'MON|19:00-20:00': 'unavailable', 'FRI|08:00-09:00': 'avoid' },
    comment: 'Note de fin',
  };
  const { buffer } = await buildDepartmentFiche({ campaign: c, courses, teacher: { lastName: 'ESSAI', firstName: 'Paul', email: 'p@exemple.fr' }, draft });
  const p = await parseFicheWorkbook(Buffer.from(buffer), { campaign: c, courses, allCourses: courses });
  assert.equal(p.draft.wishes.length, 11);
  assert.deepEqual(p.draft.wishes.map((w) => w.interventions[0].hoursPerGroup), courses.map((_, i) => 3 + i));
  assert.equal(p.draft.availability['MON|19:00-20:00'], 'unavailable');
  assert.equal(p.draft.availability['FRI|08:00-09:00'], 'avoid');
  assert.equal(p.draft.comment, 'Note de fin');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(buffer));
  const ws = wb.worksheets[0];
  assert.equal(ws.getCell('X23').value.formula, 'SUM(X12:X22)');
  assert.equal(ws.getCell('N22').value.formula, 'K22*L22*M22');
  assert.equal(ws.getCell('I34').value, '19h - 20h');
  assert.ok(ws.getCell('L34').isMerged);
});

test('statut et téléphone : lus s’ils sont écrits, sinon ceux déjà connus sont gardés', async () => {
  const { matchStatus } = await import('../lib/excelFiche.js');
  const { buildDepartmentFiche } = await import('../lib/ficheDepartement.js');
  const c = R.getCurrentCampaign();
  const S = c.config.statuses;
  assert.equal(matchStatus('MCF', S), 'ec');
  assert.equal(matchStatus('Prag', S), 'second_degre');
  assert.equal(matchStatus('vacataire', S), 'vacataire');
  assert.equal(matchStatus('ATER', S), 'ater');
  assert.equal(matchStatus(S[1].label, S), S[1].value);
  assert.equal(matchStatus('astronaute', S), null);

  const courses = R.getCourses(c.id, { activeOnly: true });
  const id = Number(db.prepare("INSERT INTO teachers (last_name, first_name, email, phone) VALUES ('DURAND', 'Léa', 'lea.durand@exemple.fr', '0611111111')").run().lastInsertRowid);
  R.saveDraft(id, c.id, { ...(await import('../../shared/schemas.js')).emptyDraft(), teacherStatus: 'ater' }, c.config);
  const imp = async (buf) => (await api('POST', '/api/admin/excel/import', { file: Buffer.from(buf).toString('base64'), filename: 'f.xlsx', teacherId: id, confirm: true })).body;
  const statusOf = () => R.getResponse(id, c.id).draft.teacherStatus;
  const phoneOf = () => db.prepare('SELECT phone FROM teachers WHERE id = ?').get(id).phone;

  // fiche vierge (ni téléphone ni statut) : rien n'est effacé
  const blank = await buildDepartmentFiche({ campaign: c, courses, teacher: { lastName: 'DURAND', firstName: 'Léa', email: 'lea.durand@exemple.fr' } });
  const r1 = await imp(blank.buffer);
  assert.equal(r1.saved, true, JSON.stringify(r1));
  assert.equal(r1.found.status, '');
  assert.equal(statusOf(), 'ater');
  assert.equal(phoneOf(), '0611111111');

  // statut écrit à la main et téléphone renseignés : mis à jour
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(blank.buffer));
  const ws = wb.worksheets[0];
  assert.equal(ws.getCell('A7').value, 'Statut :');
  ws.getCell('B7').value = 'PRAG';
  ws.getCell('G5').value = '07 22 33 44 55';
  const r2 = await imp(await wb.xlsx.writeBuffer());
  assert.ok(r2.saved, JSON.stringify(r2.found) + JSON.stringify(r2.issues));
  assert.equal(r2.found.status, S.find((s) => s.value === 'second_degre').label);
  assert.equal(statusOf(), 'second_degre');
  assert.equal(phoneOf(), '07 22 33 44 55');

  // fiche pré-remplie : le statut est écrit dans la fiche
  const pre = await buildDepartmentFiche({ campaign: c, courses, teacher: { lastName: 'DURAND', firstName: 'Léa' }, draft: R.getResponse(id, c.id).draft });
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(Buffer.from(pre.buffer));
  assert.equal(wb2.worksheets[0].getCell('B7').value, S.find((s) => s.value === 'second_degre').label);
});

test('2.6.16 : modèle de l’application — rythme personnalisé relu à l’identique', async () => {
  const c = R.getCurrentCampaign();
  const courses = R.getCourses(c.id, { activeOnly: true });
  const r101 = courses.find((x) => x.code === 'R1.01');
  const id = Number(db.prepare("INSERT INTO teachers (last_name, first_name, email) VALUES ('PERSO', 'Rythme', 'rythme@exemple.fr')").run().lastInsertRowid);
  const tw = c.config.weeks.filter((w) => w.kind === 'teaching');
  const d = new Date(`${tw[1].monday}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 3);
  const schedule = [{ week: tw[0].week, date: null, hours: 3 }, { week: null, date: d.toISOString().slice(0, 10), hours: 1.5 }];
  R.saveDraft(id, c.id, { wishes: [{ courseId: r101.id, interventions: [{ type: 'CM', groups: [], anyGroups: null, hoursPerGroup: 4.5, sessionLength: 1.5, rhythm: 'custom', weeks: [tw[0].week, tw[1].week], anyWeeks: false, schedule }] }] }, c.config);
  const r = await api('GET', `/api/admin/excel/fiche.xlsx?teacherId=${id}`);
  assert.equal(r.status, 200);
  const p = await parseFicheWorkbook(r.body, { campaign: c, courses, allCourses: R.getCourses(c.id) });
  const iv = p.draft.wishes.find((x) => x.courseId === r101.id).interventions[0];
  assert.equal(iv.rhythm, 'custom');
  assert.deepEqual(iv.schedule, schedule.map((e) => ({ ...e, group: null })));
  assert.equal(iv.hoursPerGroup, 4.5);
});

test('2.6.18 : modèle de l’application — rythme « par séance » relu à l’identique (co-intervenants reliés)', async () => {
  const c = R.getCurrentCampaign();
  const courses = R.getCourses(c.id, { activeOnly: true });
  const r101 = courses.find((x) => x.code === 'R1.01');
  const id = Number(db.prepare("INSERT INTO teachers (last_name, first_name, email) VALUES ('SEQUENCE', 'Coordo', 'coordo@exemple.fr')").run().lastInsertRowid);
  const x = Number(db.prepare("INSERT INTO teachers (last_name, first_name, email) VALUES ('COMMUN', 'Intervenant', 'commun@exemple.fr')").run().lastInsertRowid);
  const tw = c.config.weeks.filter((w) => w.kind === 'teaching');
  const sessionPlan = [{ hours: 3, with: [x], at: 'first', without: false, withAny: false }, { hours: 1.5, with: [x], at: 'any', without: true, withAny: false }, { hours: 2, with: [x], at: 'last', without: false, withAny: true }, { hours: 1, with: [], at: 'any', without: false, withAny: true }];
  R.saveDraft(id, c.id, { wishes: [{ courseId: r101.id, coTeacherIds: [x], coAny: true, interventions: [{ type: 'CM', groups: [], anyGroups: null, hoursPerGroup: 6, sessionLength: 1.5, rhythm: 'custom', customMode: 'sessions', sessionPlan, weeks: [tw[0].week, tw[1].week, tw[2].week], anyWeeks: false }] }] }, c.config);
  const r = await api('GET', `/api/admin/excel/fiche.xlsx?teacherId=${id}`);
  assert.equal(r.status, 200);
  const p = await parseFicheWorkbook(r.body, { campaign: c, courses, allCourses: R.getCourses(c.id) });
  const iv = p.draft.wishes.find((w) => w.courseId === r101.id).interventions[0];
  assert.equal(iv.customMode, 'sessions');
  assert.deepEqual(iv.sessionPlan, sessionPlan);
  assert.deepEqual(iv.weeks, [tw[0].week, tw[1].week, tw[2].week]);
  assert.equal(iv.hoursPerGroup, 6);
  assert.equal(p.draft.wishes.find((w) => w.courseId === r101.id).coAny, true);
});
