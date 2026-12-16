/** Mot de passe oublié par e-mail : code à 6 chiffres envoyé par le serveur d'envoi (SMTP factice local). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-mdp-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
delete process.env.ADMIN_PASSWORD;
process.env.DEMO_MODE = 'false';

const { db } = await import('../db/connection.js');
const { seed, applyDataMigrations } = await import('../db/seed.js');
const { createApp } = await import('../index.js');
const { setSetting, hashPassword } = await import('../lib/settings.js');

/** Serveur SMTP minimal : garde les messages reçus. */
const inbox = [];
const smtp = net.createServer((sock) => {
  let data = false;
  let buf = '';
  sock.write('220 test ESMTP\r\n');
  sock.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    if (data) {
      const end = buf.indexOf('\r\n.\r\n');
      if (end < 0) return;
      inbox.push(buf.slice(0, end));
      buf = buf.slice(end + 5);
      data = false;
      sock.write('250 OK\r\n');
    }
    let i;
    while (!data && (i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 test\r\n');
      else if (cmd === 'DATA') { data = true; sock.write('354 go\r\n'); }
      else if (cmd === 'QUIT') { sock.end('221 bye\r\n'); return; }
      else sock.write('250 OK\r\n');
    }
  });
});

let server, base;
before(async () => {
  seed({ withTeachers: false });
  applyDataMigrations();
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); smtp.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const call = async (method, url, body, cookie) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0] };
};
const lastCode = () => {
  const raw = inbox.at(-1).replace(/=\r\n/g, '');
  return raw.match(/Code à saisir dans le logiciel : (\d{6})|Code =C3=A0 saisir dans le logiciel : (\d{6})/)?.slice(1).find(Boolean) || raw.match(/\b(\d{6})\b/)[1];
};

test('mot de passe unique : code envoyé à l’adresse de récupération, puis nouveau mot de passe', async () => {
  setSetting('passwordHash', hashPassword('ancien-mot-de-passe'));
  // connexion pour régler l'envoi
  const login = await call('POST', '/api/auth/admin-login', { password: 'ancien-mot-de-passe' });
  assert.equal(login.status, 200);
  const saved = await call('PUT', '/api/admin/settings/mail', {
    smtpHost: '127.0.0.1', smtpPort: String(smtp.address().port), smtpSecurity: 'none', smtpUser: '', smtpPass: '', mailFrom: 'equipe@exemple.fr', recoveryEmail: 'Moi@Exemple.fr',
  }, login.cookie);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.mail.configured, true);
  assert.equal(saved.body.mail.recoveryEmail, 'moi@exemple.fr');
  // le réglage du serveur d'envoi ne part pas avec « Passer la main »
  const exp = await fetch(`${base}/api/admin/transfer/export.json`, { headers: { Cookie: login.cookie } }).then((r) => r.json());
  assert.ok(!exp.tables.settings.some((r) => ['smtpHost', 'mailFrom', 'recoveryEmail', 'smtpSecurity'].includes(r.key)));
  const test1 = await call('POST', '/api/admin/settings/mail/test', { to: 'moi@exemple.fr' }, login.cookie);
  assert.equal(test1.status, 200, JSON.stringify(test1.body));

  const st = await call('GET', '/api/auth/admin');
  assert.equal(st.body.mailReset, true);

  // adresse inconnue : même réponse, aucun e-mail
  const n = inbox.length;
  assert.equal((await call('POST', '/api/auth/password-reset/request', { email: 'autre@exemple.fr' })).status, 200);
  assert.equal(inbox.length, n);

  assert.equal((await call('POST', '/api/auth/password-reset/request', { email: 'moi@exemple.fr' })).status, 200);
  assert.equal(inbox.length, n + 1);
  assert.match(inbox.at(-1), /To: eloundou29@gmail\.com/i); // toujours l'adresse de récupération du responsable
  assert.doesNotMatch(inbox.at(-1), /ancien-mot-de-passe/);
  const code = lastCode();
  const wrong = await call('POST', '/api/auth/password-reset/confirm', { email: 'moi@exemple.fr', code: code === '000000' ? '111111' : '000000', password: 'nouveau-mdp-1' });
  assert.equal(wrong.status, 422);
  const ok = await call('POST', '/api/auth/password-reset/confirm', { email: 'moi@exemple.fr', code, password: 'nouveau-mdp-1' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  // code à usage unique
  assert.equal((await call('POST', '/api/auth/password-reset/confirm', { email: 'moi@exemple.fr', code, password: 'encore-un-autre' })).status, 422);
  assert.equal((await call('POST', '/api/auth/admin-login', { password: 'ancien-mot-de-passe' })).status, 401);
  assert.equal((await call('POST', '/api/auth/admin-login', { password: 'nouveau-mdp-1' })).status, 200);
});

test('comptes : code envoyé à l’adresse du compte ; 5 essais au plus', async () => {
  db.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES ('collegue@exemple.fr', 'Collègue', ?, ?)").run(hashPassword('mot-de-passe-du-compte'), new Date().toISOString());
  const n = inbox.length;
  assert.equal((await call('POST', '/api/auth/password-reset/request', { email: 'collegue@exemple.fr' })).status, 200);
  assert.equal(inbox.length, n + 1);
  for (let k = 0; k < 5; k += 1) {
    const r = await call('POST', '/api/auth/password-reset/confirm', { email: 'collegue@exemple.fr', code: 'abcdef', password: 'nouveau-mot-de-passe' });
    assert.equal(r.status, 422);
  }
  // après 5 erreurs le bon code ne marche plus
  const blocked = await call('POST', '/api/auth/password-reset/confirm', { email: 'collegue@exemple.fr', code: lastCode(), password: 'nouveau-mot-de-passe' });
  assert.equal(blocked.status, 422);
  assert.equal((await call('POST', '/api/auth/password-reset/request', { email: 'collegue@exemple.fr' })).status, 200);
  const ok = await call('POST', '/api/auth/password-reset/confirm', { email: 'collegue@exemple.fr', code: lastCode(), password: 'nouveau-mot-de-passe' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await call('POST', '/api/auth/admin-login', { email: 'collegue@exemple.fr', password: 'nouveau-mot-de-passe' })).status, 200);
});
