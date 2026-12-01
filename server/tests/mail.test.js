/** Envoi des e-mails par Brevo (API HTTP, utilisable dans l'espace en ligne). */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-mail-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.SMTP_HOST = '';
process.env.ADMIN_PASSWORD = 'secret-test';

const { db } = await import('../db/connection.js');
const { seed } = await import('../db/seed.js');
const { setSetting, mailConfigured, mailProvider } = await import('../lib/settings.js');
const { sendMail, sendTestEmail, parseSender } = await import('../lib/mailer.js');
seed();
after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('expéditeur « Nom <adresse> »', () => {
  assert.deepEqual(parseSender('Département GEA <gea@exemple.fr>'), { name: 'Département GEA', email: 'gea@exemple.fr' });
  assert.deepEqual(parseSender('gea@exemple.fr'), { email: 'gea@exemple.fr' });
  assert.equal(parseSender('pas une adresse'), null);
});

test('Brevo : envoi, erreurs lisibles, boîte d’envoi sans clé', async () => {
  assert.equal(mailConfigured(), false);
  assert.equal(await sendMail({ kind: 'test', to: 'a@exemple.fr', subject: 'S', text: 'T' }), 'queued');

  setSetting('brevoKey', 'xkeysib-test');
  setSetting('mailFrom', 'Équipe GEA <gea@exemple.fr>');
  assert.equal(mailProvider(), 'brevo');
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return new Response('{"messageId":"x"}', { status: 201 }); };
  try {
    assert.equal(await sendMail({ kind: 'invitation', to: 'b@exemple.fr', subject: 'Vos vœux', text: 'Bonjour', html: '<p>Bonjour</p>' }), 'sent');
    assert.equal(calls[0].url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(calls[0].init.headers['api-key'], 'xkeysib-test');
    const body = JSON.parse(calls[0].init.body);
    assert.deepEqual(body.sender, { name: 'Équipe GEA', email: 'gea@exemple.fr' });
    assert.deepEqual(body.to, [{ email: 'b@exemple.fr' }]);
    assert.equal(body.htmlContent, '<p>Bonjour</p>');

    globalThis.fetch = async () => new Response('{"message":"Key not found"}', { status: 401 });
    await assert.rejects(sendTestEmail('c@exemple.fr'), /401.*Key not found.*clé API/);
    assert.equal(await sendMail({ kind: 'test', to: 'c@exemple.fr', subject: 'S', text: 'T' }), false);
    assert.equal(db.prepare("SELECT status FROM email_log ORDER BY id DESC LIMIT 1").get().status, 'failed');
  } finally {
    globalThis.fetch = realFetch;
  }
});
