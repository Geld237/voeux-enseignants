/**
 * Travail à plusieurs par un dossier partagé (Google Drive, OneDrive…) : deux ordinateurs qui ne se joignent pas.
 * Chacun garde sa base ; les états complets passent par le dossier ; les modifications de chacun sont rejouées sur
 * l'état de l'autre ; rien n'est perdu ni appliqué deux fois, même quand les deux écrivent en même temps.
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-dossier-'));
const shared = path.join(tmp, 'Mon Drive', 'Voeux GEA');
const dirA = path.join(tmp, 'a');
const dirB = path.join(tmp, 'b');
for (const d of [shared, dirA, dirB]) fs.mkdirSync(d, { recursive: true });
const portA = 5000 + Math.floor(Math.random() * 300);
const portB = portA + 1;
const A = `http://127.0.0.1:${portA}`;
const B = `http://127.0.0.1:${portB}`;
const procs = {};

async function start(name, dir, port) {
  fs.writeFileSync(path.join(dir, 'reseau.json'), JSON.stringify({ role: 'dossier', folder: shared }));
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(root, 'server', 'index.js')], {
    env: { ...process.env, APP_MODE: 'desktop', VOEUX_ROLE: 'dossier', DB_PATH: path.join(dir, 'voeux-local.db'), PORT: String(port), ADMIN_PASSWORD: '', DEMO_MODE: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  procs[name] = p;
  let err = '';
  p.stderr.on('data', (d) => { err += d; });
  p.stdout.on('data', (d) => { err += d; });
  p.once('exit', (code) => { err += `\n(processus arrêté, code ${code})`; });
  for (let i = 0; i < 400; i += 1) { // jusqu’à 40 s : démarrage lent sur les machines Windows de GitHub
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
const sync = async (base) => {
  const r = await call(base, 'POST', '/api/admin/network/folder-sync');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const emails = async (base) => (await call(base, 'GET', '/api/admin/teachers')).body.teachers.map((t) => t.email).sort();

before(async () => {
  await start('A', dirA, portA);
  await start('B', dirB, portB);
  assert.equal((await call(A, 'POST', '/api/auth/admin-setup', { password: 'motdepasse-a' })).status, 200);
  assert.equal((await call(B, 'POST', '/api/auth/admin-setup', { password: 'motdepasse-b' })).status, 200);
});
after(async () => {
  await stop('A');
  await stop('B');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('le premier ordinateur dépose ses données, le second les reçoit', async () => {
  assert.equal((await call(A, 'POST', '/api/admin/teachers', { lastName: 'DUPONT', firstName: 'Marie', email: 'marie@exemple.fr' })).status, 200);
  const a = await sync(A);
  assert.equal(a.sent, true);
  assert.equal(fs.readdirSync(shared).filter((n) => n.startsWith('etat-')).length, 1);
  const b = await sync(B);
  assert.equal(b.received, true);
  assert.deepEqual(await emails(B), ['marie@exemple.fr']);
  const net = await call(B, 'GET', '/api/admin/changes');
  assert.equal(net.body.net.role, 'dossier');
  assert.equal(net.body.net.upToDate, true);
});

test('chacun modifie de son côté : les deux modifications arrivent partout', async () => {
  assert.equal((await call(B, 'POST', '/api/admin/teachers', { lastName: 'MARTIN', firstName: 'Paul', email: 'paul@exemple.fr' })).status, 200);
  assert.equal((await call(A, 'POST', '/api/admin/teachers', { lastName: 'DURAND', firstName: 'Léa', email: 'lea@exemple.fr' })).status, 200);
  await sync(B); // B écrit l'état 2
  const a = await sync(A); // A charge l'état 2, y rejoue sa modification, écrit l'état 3
  assert.equal(a.received, true);
  assert.equal(a.sent, true);
  await sync(B);
  const want = ['lea@exemple.fr', 'marie@exemple.fr', 'paul@exemple.fr'];
  assert.deepEqual(await emails(A), want);
  assert.deepEqual(await emails(B), want);
  // rien n'est rejoué deux fois
  await sync(A); await sync(B);
  assert.deepEqual(await emails(A), want);
  assert.deepEqual(await emails(B), want);
});

test('écritures simultanées (même numéro d’état) : rien n’est perdu ; fiche modifiée des deux côtés → à vérifier', async () => {
  const marie = (await call(A, 'GET', '/api/admin/teachers')).body.teachers.find((t) => t.email === 'marie@exemple.fr').id;
  // les deux écrivent « en même temps » : B écrit son état sans voir celui de A (copié de côté puis remis)
  assert.equal((await call(A, 'POST', '/api/admin/teachers', { lastName: 'PETIT', firstName: 'Jean', email: 'jean@exemple.fr' })).status, 200);
  assert.equal((await call(B, 'POST', '/api/admin/teachers', { lastName: 'ROUX', firstName: 'Anne', email: 'anne@exemple.fr' })).status, 200);
  const meA = await call(A, 'GET', `/api/admin/fiches/${marie}/me`);
  assert.equal((await call(A, 'PUT', `/api/admin/fiches/${marie}/draft`, { ...emptyDraft(), comment: 'Version A', baseUpdatedAt: meA.body.response?.updatedAt ?? null })).status, 200);
  const meB = await call(B, 'GET', `/api/admin/fiches/${marie}/me`);
  assert.equal((await call(B, 'PUT', `/api/admin/fiches/${marie}/draft`, { ...emptyDraft(), comment: 'Version B', baseUpdatedAt: meB.body.response?.updatedAt ?? null })).status, 200);
  await sync(A);
  const hidden = path.join(tmp, 'cache');
  fs.mkdirSync(hidden, { recursive: true });
  const newest = fs.readdirSync(shared).filter((n) => n.startsWith('etat-')).sort().at(-1);
  fs.renameSync(path.join(shared, newest), path.join(hidden, newest)); // B ne le voit pas encore (Drive pas synchronisé)
  await sync(B); // B écrit le même numéro
  fs.renameSync(path.join(hidden, newest), path.join(shared, newest)); // le fichier de A arrive
  for (let i = 0; i < 3; i += 1) { await sync(A); await sync(B); }
  const want = ['anne@exemple.fr', 'jean@exemple.fr', 'lea@exemple.fr', 'marie@exemple.fr', 'paul@exemple.fr'];
  assert.deepEqual(await emails(A), want);
  assert.deepEqual(await emails(B), want);
  const ca = (await call(A, 'GET', `/api/admin/fiches/${marie}/me`)).body.response.draft.comment;
  const cb = (await call(B, 'GET', `/api/admin/fiches/${marie}/me`)).body.response.draft.comment;
  assert.equal(ca, cb, 'même version partout');
  const na = (await call(A, 'GET', '/api/admin/network')).body;
  const nb = (await call(B, 'GET', '/api/admin/network')).body;
  assert.equal(na.conflicts.length + nb.conflicts.length, 1, 'la fiche modifiée des deux côtés est à vérifier (une fois)');
});

test('relier un ordinateur qui a déjà des données : il faut choisir lesquelles garder', async () => {
  const dirC = path.join(tmp, 'c');
  fs.mkdirSync(dirC);
  await start('C', dirC, portB + 1);
  const C = `http://127.0.0.1:${portB + 1}`;
  // C démarre seul avec ses propres données, puis se relie au dossier depuis les Réglages : le choix est demandé
  assert.equal((await call(C, 'POST', '/api/auth/admin-setup', { password: 'motdepasse-c' })).status, 200);
  assert.equal((await call(C, 'POST', '/api/admin/teachers', { lastName: 'SEUL', firstName: 'Ici', email: 'seul@exemple.fr' })).status, 200);
  const r = await call(C, 'PUT', '/api/admin/network/role', { role: 'dossier', folder: shared });
  // le rôle « dossier » est déjà actif dans ce processus : l'écran demande le choix
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.error, 'choose');
  assert.equal(r.body.there.teachers, 5);
  assert.equal((await call(C, 'PUT', '/api/admin/network/role', { role: 'dossier', folder: shared, join: 'folder' })).status, 200);
  await sync(C);
  assert.deepEqual(await emails(C), ['anne@exemple.fr', 'jean@exemple.fr', 'lea@exemple.fr', 'marie@exemple.fr', 'paul@exemple.fr']);
  await stop('C');
});
