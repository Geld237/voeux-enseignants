/**
 * Essai de bout en bout de l'espace en ligne, dans le simulateur Cloudflare (wrangler dev --var TEST_HOOKS:1).
 * Vérifie en particulier que tout fonctionne après un redémarrage de l'objet par Cloudflare (cause de la panne
 * de décembre 2026 : « Cannot perform I/O on behalf of a different Durable Object »).
 *   node online/test/e2e.mjs [http://127.0.0.1:8787]
 */
const B = process.argv[2] || 'http://127.0.0.1:8787';
let cookie = '';
let failed = 0;
async function api(method, path, body) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', Origin: B, Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* pas du JSON */ }
  return { status: r.status, json, text };
}
function expect(label, cond, extra = '') {
  console.log(`${cond ? '✓' : '✗'} ${label}${cond ? '' : ` — ${extra}`}`);
  if (!cond) failed += 1;
}
const restart = async () => {
  await fetch(B + '/api/__test/restart').catch(() => {});
  await new Promise((r) => setTimeout(r, 1500));
};
const SCREENS = ['/api/admin/teachers', '/api/admin/messages', '/api/admin/courses', '/api/admin/campaign', '/api/admin/groups',
  '/api/admin/rooms', '/api/admin/planning', '/api/admin/settings', '/api/admin/users', '/api/admin/health'];
async function screens(label) {
  for (const p of SCREENS) {
    const r = await api('GET', p);
    expect(`${label} : ${p}`, r.status === 200, `${r.status} ${r.text.slice(0, 160)}`);
  }
}

let r = await api('GET', '/api/health');
expect('santé au démarrage', r.status === 200 && r.json?.ok, r.text.slice(0, 200));
r = await api('POST', '/api/auth/account-setup', { code: 'code-de-test-1234567890', name: 'Essai', email: 'essai@iut.fr', password: 'motdepasse-solide' });
expect('création du premier compte', r.status === 200, r.text.slice(0, 200));
await screens('avant redémarrage');
r = await api('POST', '/api/admin/teachers', { lastName: 'Avant', firstName: 'Redémarrage', email: 'avant@iut.fr' });
expect('ajout d’un enseignant', r.status === 200, r.text.slice(0, 200));

for (let i = 1; i <= 3; i++) {
  await restart();
  r = await api('GET', '/api/health');
  expect(`redémarrage ${i} : santé`, r.status === 200 && r.json?.ok, r.text.slice(0, 200));
  r = await api('GET', '/api/admin/teachers');
  expect(`redémarrage ${i} : session conservée et données relues`, r.status === 200 && r.json?.teachers?.some((t) => t.email === 'avant@iut.fr'), `${r.status} ${r.text.slice(0, 160)}`);
  r = await api('POST', '/api/admin/teachers', { lastName: `Après${i}`, firstName: 'Redémarrage', email: `apres${i}@iut.fr` });
  expect(`redémarrage ${i} : écriture`, r.status === 200, r.text.slice(0, 160));
}
await screens('après redémarrages');
r = await api('POST', '/api/admin/messages/prepare', { kind: 'invitation', ids: [r.json?.teachers?.[0]?.id].filter(Boolean) });
expect('message préparé (lien court)', r.status === 200 && /\/v\/[a-z2-9]{4}-/.test(r.json?.messages?.[0]?.link || ''), r.text.slice(0, 200));

console.log(failed ? `\n${failed} échec(s)` : '\nTout fonctionne.');
process.exit(failed ? 1 : 0);
