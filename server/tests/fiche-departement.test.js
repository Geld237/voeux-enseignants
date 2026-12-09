/** Fiche de vœux au format du département (Excel « FICHE DE VŒUX ») : lecture, création de l'enseignant et import en une fois. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-dept-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.ADMIN_PASSWORD = 'secret-test';

const { db } = await import('../db/connection.js');
const { seed, applyDataMigrations } = await import('../db/seed.js');
const { createApp } = await import('../index.js');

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
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

/** Fiche fictive au format du département (mêmes positions, titres fusionnés, grille coloriée). */
async function departmentFiche(tweak) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('FICHE VOEUX S1-S3-S5');
  ws.getCell('A1').value = 'FICHE DE VŒUX 2026/27 - Semestres 1, 3 et 5 (Impairs)';
  ws.getCell('A3').value = 'NOM :'; ws.getCell('B3').value = 'Dupont-Essai';
  ws.getCell('F3').value = 'Mail : '; ws.getCell('G3').value = { text: 'marie.essai@exemple.fr', hyperlink: 'mailto:marie.essai@exemple.fr' };
  ws.getCell('A5').value = 'Prénom :'; ws.getCell('B5').value = 'marie';
  ws.getCell('A10').value = 'Code ressource'; ws.getCell('B10').value = 'Intitulé ressource';
  ws.getCell('C10').value = 'CM'; ws.mergeCells('C10:H10');
  ws.getCell('I10').value = 'TD'; ws.mergeCells('I10:O10');
  ws.getCell('P10').value = 'TP'; ws.mergeCells('P10:V10');
  ws.getCell('W10').value = 'Evaluation : Durée + n° de semaine';
  const sub = ['Promotion', 'Volume horaire', 'Nombre de semaines', 'heures/amphi', 'Total', 'Semaines concernées (S+numéro)',
    'Intitulés des TD ou indiquer "indifférent"', 'Volume horaire', 'Nombre de groupes', 'heures/TD', 'Nombre de semaines', 'Total', 'Semaines concernées (S+numéro)',
    'Intitulés des TP ou indiquer "indifférent"', 'Volume horaire', 'Nombre de groupes', 'heures/TP', 'Nombre de semaines', 'Total', 'Semaines concernées (S+numéro)'];
  sub.forEach((t, i) => { ws.getCell(11, 3 + i).value = t; });
  // R1.09 : 3 groupes de TD, 1 h 30, 7 semaines (S37 à S43)
  ws.getCell('A12').value = 'R1.09'; ws.getCell('I12').value = 'indifférent'; ws.getCell('K12').value = 3; ws.getCell('L12').value = 1.5; ws.getCell('M12').value = 7; ws.getCell('O12').value = 'S37 à S43';
  // R1.01 par son code Apogée : CM 6 semaines × 1 h 30, TD1 et TD2 × 2 h × 6 semaines, contrôle commun
  ws.getCell('A13').value = 'VGER101'; ws.getCell('B13').value = 'Environnement économique';
  ws.getCell('E13').value = 6; ws.getCell('F13').value = 1.5;
  ws.getCell('I13').value = 'TD1, TD2'; ws.getCell('K13').value = 2; ws.getCell('L13').value = 2; ws.getCell('M13').value = 6;
  ws.getCell('W13').value = 'Contrôle commun 2h S50';
  // Module de S6 : hors campagne (impairs)
  ws.getCell('A14').value = 'R6.02'; ws.getCell('K14').value = 1; ws.getCell('L14').value = 2; ws.getCell('M14').value = 5;
  ws.getCell('B20').value = 'Remarques';
  ws.getCell('K21').value = 'Précisez vos indisponibilités en rouge / Précisez vos disponibilités en vert';
  const days = [['I', 'LUNDI'], ['M', 'MARDI'], ['P', 'MERCREDI'], ['T', 'JEUDI'], ['W', 'VENDREDI']];
  const slots = ['8h30 - 10h', '10h15 - 12h', '12h - 13h30', '13h30 - 15h', '15h - 17h', '17h15 - 18h45'];
  const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
  days.forEach(([col, d], di) => {
    ws.getCell(`${col}22`).value = d;
    slots.forEach((s, si) => {
      const c = ws.getCell(`${col}${23 + si}`);
      c.value = s;
      c.fill = fill(di === 4 ? 'FFFF0000' : di === 1 && si === 1 ? 'FFFEF2CB' : 'FF00B050'); // vendredi rouge, mardi 10h15 jaune
    });
  });
  ws.getCell('A30').value = 'Autres précisions  (salle spécialisée ou avec vidéoprojecteur…)';
  ws.getCell('A31').value = 'Salle avec vidéoprojecteur svp, pas de cours le lundi après les vacances.';
  if (tweak) tweak(ws);
  return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
}

test('fiche du département : enseignant créé et fiche importée en une fois', async () => {
  const file = await departmentFiche();
  // Aperçu : enseignant inconnu, nom et e-mail lus dans la fiche
  const p = await api('POST', '/api/admin/excel/import', { file, filename: 'Dupont.xlsx' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.teacher, null);
  assert.deepEqual([p.body.found.lastName, p.body.found.firstName, p.body.found.email], ['DUPONT-ESSAI', 'Marie', 'marie.essai@exemple.fr']);
  assert.equal(p.body.wishes, 2);
  assert.ok(p.body.issues.some((m) => /R6\.02 \(S6\)/.test(m)), JSON.stringify(p.body.issues));

  // Création + import
  const r = await api('POST', '/api/admin/excel/import', { file, filename: 'Dupont.xlsx', confirm: true, createTeacher: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.saved, true);
  const t = db.prepare("SELECT * FROM teachers WHERE email = 'marie.essai@exemple.fr'").get();
  assert.ok(t);
  const draft = JSON.parse(db.prepare('SELECT data FROM responses WHERE teacher_id = ?').get(t.id).data);
  const code = (w) => db.prepare('SELECT code FROM courses WHERE id = ?').get(w.courseId).code;
  const r109 = draft.wishes.find((w) => code(w) === 'R1.09');
  assert.deepEqual([r109.interventions[0].type, r109.interventions[0].anyGroups, r109.interventions[0].hoursPerGroup, r109.interventions[0].weeks.length], ['TD', 3, 10.5, 7]);
  const r101 = draft.wishes.find((w) => code(w) === 'R1.01');
  const cm = r101.interventions.find((i) => i.type === 'CM');
  const td = r101.interventions.find((i) => i.type === 'TD');
  assert.equal(cm.hoursPerGroup, 9);
  assert.deepEqual(td.groups, ['TD1', 'TD2']);
  assert.equal(td.hoursPerGroup, 12);
  assert.equal(r101.evaluation.kind, 'common');
  assert.ok(r101.rooms.includes('projector')); // « vidéoprojecteur » dans les précisions
  assert.equal(draft.availability['FRI|08:30-10:00'], 'unavailable');
  assert.equal(draft.availability['MON|08:30-10:00'], 'possible');
  assert.equal(draft.availability['TUE|10:00-11:30'], 'avoid'); // fiche en 10h15-12h ramenée sur les créneaux de 1h30
  assert.match(draft.comment, /lundi après les vacances/);
  assert.doesNotMatch(draft.comment, /R1\.09|indisponibilités en rouge/);

  // Le même fichier une seconde fois : l'enseignant est reconnu par son e-mail, pas de doublon
  const again = await api('POST', '/api/admin/excel/import', { file, filename: 'Dupont.xlsx' });
  assert.equal(again.body.teacher.id, t.id);
  assert.equal((await api('POST', '/api/admin/excel/import', { file, confirm: true, createTeacher: true, email: 'autre@exemple.fr' })).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM teachers WHERE last_name = 'DUPONT-ESSAI'").get().n, 1);
});

test('fiche du département : liste déroulante « code — intitulé », colonnes masquées, nom non rempli', async () => {
  const file = await departmentFiche((ws) => {
    ws.getCell('B3').value = null; // NOM laissé vide : ne pas lire « Mail : » à la place
    ws.getCell('A12').value = 'R1.09 — Outils numériques de gestion'; // valeur choisie dans la liste déroulante
    // liste des ressources dans des colonnes masquées de la même feuille : jamais lue comme une remarque
    ws.getColumn(27).hidden = true;
    ws.getCell('AA40').value = 'R1.01 — Environnement économique';
  });
  const { parseFicheWorkbook } = await import('../lib/excelFiche.js');
  const R = await import('../lib/responses.js');
  const c = R.getCurrentCampaign();
  const r = await parseFicheWorkbook(Buffer.from(file, 'base64'), { campaign: c, courses: R.getCourses(c.id, { activeOnly: true }), allCourses: R.getCourses(c.id) });
  assert.equal(r.teacher.lastName, '', JSON.stringify(r.teacher));
  assert.ok(r.draft.wishes.some((w) => w.interventions.some((i) => i.type === 'TD')), 'R1.09 reconnue depuis « code — intitulé »');
  assert.doesNotMatch(r.draft.comment, /Environnement économique/);
  assert.match(r.draft.comment, /vidéoprojecteur/);
});
