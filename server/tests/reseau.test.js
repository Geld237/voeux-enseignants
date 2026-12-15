/**
 * Travail à deux en réseau : un ordinateur-serveur et un poste relié (deux processus, deux bases).
 * Poste hors ligne : modifications notées, envoyées au retour du serveur ; fiche modifiée des deux côtés → conflit.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { emptyDraft } from '../../shared/schemas.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-reseau-'));
const dirA = path.join(tmp, 'serveur');
const dirB = path.join(tmp, 'poste');
fs.mkdirSync(dirA);
fs.mkdirSync(dirB);
const portA = 4600 + Math.floor(Math.random() * 300);
const portB = portA + 1;
const A = `http://127.0.0.1:${portA}`;
const B = `http://127.0.0.1:${portB}`;
const procs = {};

async function start(name, dir, port, role) {
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(root, 'server', 'index.js')], {
    env: { ...process.env, APP_MODE: 'desktop', VOEUX_ROLE: role, DB_PATH: path.join(dir, 'voeux-local.db'), PORT: String(port), ADMIN_PASSWORD: '', DEMO_MODE: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  procs[name] = p;
  let err = '';
  p.stderr.on('data', (d) => { err += d; });
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/auth/admin`)).ok) return; } catch { /* pas encore prêt */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${name} ne démarre pas : ${err}`);
}
const stop = (name) => new Promise((r) => { const p = procs[name]; if (!p || p.exitCode !== null) return r(); p.once('exit', r); p.kill(); });
const cookies = {};
async function call(base, method, url, body) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Origin: base, ...(cookies[base] ? { Cookie: cookies[base] } : {}) }, body: body && JSON.stringify(body) });
  const c = r.headers.get('set-cookie');
  if (c) cookies[base] = c.split(';')[0];
  let data = null;
  try { data = await r.json(); } catch { /* vide */ }
  return { status: r.status, body: data };
}

let teacherX;
before(async () => {
  await start('A', dirA, portA, 'serveur');
  assert.equal((await call(A, 'POST', '/api/auth/admin-setup', { password: 'motdepasse-local' })).status, 200);
  const acc = await call(A, 'POST', '/api/admin/users', { email: 'georges@exemple.fr', name: 'Georges', password: 'motdepasse-georges' });
  assert.equal(acc.status, 200, JSON.stringify(acc.body));
  const t = await call(A, 'POST', '/api/admin/teachers', { lastName: 'DUPONT', firstName: 'Marie', email: 'marie.dupont@exemple.fr' });
  teacherX = t.body.id;
  const poste = await call(A, 'POST', '/api/admin/network/postes', { userId: acc.body.me.id, name: 'Ordinateur de Jhonatan' });
  assert.equal(poste.status, 200, JSON.stringify(poste.body));
  fs.writeFileSync(path.join(dirB, 'reseau.json'), JSON.stringify({ role: 'poste', serverUrl: A, token: poste.body.token }));
  await start('B', dirB, portB, 'poste');
  assert.equal((await call(B, 'POST', '/api/auth/admin-setup', { password: 'motdepasse-poste' })).status, 200);
});
after(async () => {
  await stop('A');
  await stop('B');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('le poste reçoit une copie des données du serveur', async () => {
  const s = await call(B, 'POST', '/api/admin/network/sync');
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const list = await call(B, 'GET', '/api/admin/teachers');
  assert.ok(list.body.teachers.some((t) => t.email === 'marie.dupont@exemple.fr'));
  const net = await call(A, 'GET', '/api/admin/network');
  assert.equal(net.body.role, 'serveur');
  assert.equal(net.body.postes[0].name, 'Ordinateur de Jhonatan');
  assert.ok(net.body.postes[0].lastSeenAt);
});

test('hors ligne : modifications notées, envoyées au retour du serveur ; conflit sur une fiche modifiée des deux côtés', async () => {
  await stop('A');
  // Sur le poste, hors ligne : un nouvel enseignant, puis sa fiche ; et la fiche de Marie Dupont
  const nt = await call(B, 'POST', '/api/admin/teachers', { lastName: 'NOUVEAU', firstName: 'Paul', email: 'paul.nouveau@exemple.fr' });
  assert.equal(nt.status, 200);
  const newId = nt.body.id;
  const d1 = await call(B, 'PUT', `/api/admin/fiches/${newId}/draft`, { ...emptyDraft(), comment: 'Fiche saisie hors ligne' });
  assert.equal(d1.status, 200, JSON.stringify(d1.body));
  const me = await call(B, 'GET', `/api/admin/fiches/${teacherX}/me`);
  const d2 = await call(B, 'PUT', `/api/admin/fiches/${teacherX}/draft`, { ...emptyDraft(), comment: 'Version du poste', baseUpdatedAt: me.body.response?.updatedAt ?? null });
  assert.equal(d2.status, 200, JSON.stringify(d2.body));
  const net = await call(B, 'GET', '/api/admin/network');
  assert.equal(net.body.poste.pending, 3);
  // Le serveur n'est pas joignable : rien n'est perdu
  const fail = await call(B, 'POST', '/api/admin/network/sync');
  assert.equal(fail.status, 502);
  assert.equal(fail.body.poste.pending, 3);

  // Retour du serveur ; entre-temps, la fiche de Marie Dupont y a été modifiée
  await start('A', dirA, portA, 'serveur');
  cookies[A] = null;
  assert.equal((await call(A, 'POST', '/api/auth/admin-login', { email: 'georges@exemple.fr', password: 'motdepasse-georges' })).status, 200);
  assert.equal((await call(A, 'PUT', `/api/admin/fiches/${teacherX}/draft`, { ...emptyDraft(), comment: 'Version du serveur' })).status, 200);

  const s = await call(B, 'POST', '/api/admin/network/sync');
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.sent, 2);
  assert.equal(s.body.conflicts, 1);
  assert.equal(s.body.poste.pending, 0);

  // Sur le serveur : le nouvel enseignant et sa fiche (identifiant du serveur), la fiche en conflit gardée de côté
  const ta = await call(A, 'GET', '/api/admin/teachers');
  const paul = ta.body.teachers.find((t) => t.email === 'paul.nouveau@exemple.fr');
  assert.ok(paul);
  assert.equal((await call(A, 'GET', `/api/admin/fiches/${paul.id}/me`)).body.response.draft.comment, 'Fiche saisie hors ligne');
  assert.equal((await call(A, 'GET', `/api/admin/fiches/${teacherX}/me`)).body.response.draft.comment, 'Version du serveur');
  const net2 = await call(A, 'GET', '/api/admin/network');
  assert.equal(net2.body.conflicts.length, 1);
  assert.match(net2.body.conflicts[0].label, /DUPONT Marie/);
  // L'équipe choisit d'appliquer la version du poste
  const ap = await call(A, 'POST', `/api/admin/network/conflicts/${net2.body.conflicts[0].id}/apply`);
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  assert.equal(ap.body.conflicts.length, 0);
  assert.equal((await call(A, 'GET', `/api/admin/fiches/${teacherX}/me`)).body.response.draft.comment, 'Version du poste');
  // Et le poste a la copie à jour
  const tb = await call(B, 'GET', '/api/admin/teachers');
  assert.ok(tb.body.teachers.some((t) => t.email === 'paul.nouveau@exemple.fr'));
});

test('code de liaison retiré : le poste est refusé', async () => {
  const net = await call(A, 'GET', '/api/admin/network');
  await call(A, 'DELETE', `/api/admin/network/postes/${net.body.postes[0].id}`);
  const s = await call(B, 'POST', '/api/admin/network/sync');
  assert.equal(s.status, 502);
  assert.match(s.body.message, /401/);
});

test('mot de passe oublié par un collègue : redéfini depuis un autre compte', async () => {
  const inv = await call(A, 'POST', '/api/admin/users', { email: 'jhonatan@exemple.fr', name: 'Jhonatan' });
  assert.equal(inv.status, 200, JSON.stringify(inv.body));
  const j = inv.body.users.find((u) => u.email === 'jhonatan@exemple.fr');
  const r = await call(A, 'PUT', `/api/admin/users/${j.id}/password`, { password: 'nouveau-mdp-jhonatan' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const saved = cookies[A];
  cookies[A] = null;
  assert.equal((await call(A, 'POST', '/api/auth/admin-login', { email: 'jhonatan@exemple.fr', password: 'nouveau-mdp-jhonatan' })).status, 200);
  cookies[A] = saved;
});

test('depuis le réseau : connexion par e-mail, mot de passe oublié par code e-mail (pas de réinitialisation locale)', async (t) => {
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  if (!lan) return t.skip('pas d’adresse réseau');
  const L = `http://${lan}:${portA}`;
  const st = await call(L, 'GET', '/api/auth/admin');
  assert.equal(st.body.onThisComputer, false);
  assert.equal((await call(L, 'POST', '/api/auth/admin-login', { password: 'motdepasse-local' })).status, 401); // mot de passe du poste : non
  assert.equal((await call(L, 'POST', '/api/auth/admin-login', { email: 'jhonatan@exemple.fr', password: 'nouveau-mdp-jhonatan' })).status, 200);
  assert.equal((await call(L, 'GET', '/api/admin/teachers')).status, 200);
  // code par e-mail : autorisé depuis le réseau (ici : envoi non configuré) ; réinitialisation « depuis cet ordinateur » : refusée
  assert.equal((await call(L, 'POST', '/api/auth/password-reset/request', { email: 'jhonatan@exemple.fr' })).status, 409);
  assert.equal((await call(L, 'POST', '/api/auth/account-recover', { email: 'jhonatan@exemple.fr', password: 'piratage-123456' })).status, 403);
  // réglages réseau : seulement sur l'ordinateur-serveur lui-même
  assert.equal((await call(L, 'PUT', '/api/admin/network/role', { role: 'seul' })).status, 403);
});
