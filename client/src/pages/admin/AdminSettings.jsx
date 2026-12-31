/**
 * Onglet « Réglages » : adresse d'accès des enseignants, comptes, sauvegarde, mot de passe, version.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage, formatDate } from '../../api.js';
import { Alert, Button, Card, Chip, Field, SectionHeader, inputClass } from '../../components/ui.jsx';
import { Feedback, Loading, PageTitle, useAction, useLoad } from './common.jsx';
import { Icon } from './icons.jsx';

export default function AdminSettings() {
  const [s, setS, { error }] = useLoad('/api/admin/settings');
  const [action, run, clear] = useAction();
  if (!s) return <Loading error={error} />;
  const saved = (r) => r && setS(r);

  return (
    <>
      <PageTitle title="Réglages" />
      <Feedback state={action} onClose={clear} />
      <Card className="mb-6 flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <div className="font-semibold">Règles de l’emploi du temps</div>
          <div className="text-[13px] text-slate-500">Pause déjeuner minimale, heures de cours maximum par jour.</div>
        </div>
        <Link to="../calendrier#regles-edt" className="text-[14px] font-semibold text-blue-900 hover:underline">Régler →</Link>
      </Card>
      {s.desktop && <NetworkSection run={run} />}
      {s.desktop && <HandoffSection run={run} />}
      {/* Comptes : seulement sur l'ordinateur-serveur (vous créez le compte de vos collègues et leur envoyez le lien) */}
      {/* (jamais sur le poste relié de vos collègues ; sur votre ordinateur avant de le passer en serveur, pour créer les comptes) */}
      {(s.desktop ? s.net?.role !== 'poste' : !s.localOnly) && <AccountsSection s={s} run={run} />}
      {!s.desktop && <AccessSection s={s} run={run} onSaved={saved} />}
      {!s.desktop && <TransferSection s={s} run={run} />}
      {s.desktop && <BackupSection s={s} run={run} onSaved={saved} />}
      {s.cloud && <RestoreSection run={run} />}
      {s.mail && <MailSection s={s} run={run} onSaved={saved} />}
      <DiagnosticSection run={run} />
      <AboutSection s={s} />
    </>
  );
}

function Section({ title, footer, children }) {
  return (
    <section>
      <SectionHeader>{title}</SectionHeader>
      <Card className="space-y-4 p-4 sm:p-5">{children}</Card>
      {footer && <p className="px-4 pt-1.5 text-[13px] leading-snug text-slate-500">{footer}</p>}
    </section>
  );
}

function AccessSection({ s, run, onSaved }) {
  const [url, setUrl] = useState(s.appUrlSaved || s.appUrl);
  const [copied, setCopied] = useState(false);
  const [ttl, setTtl] = useState(String(s.tokenTtlDays));
  useEffect(() => setUrl(s.appUrlSaved || s.appUrl), [s.appUrlSaved, s.appUrl]);
  const copy = async () => {
    await navigator.clipboard?.writeText(s.appUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <Section title="Accès des enseignants"
      footer={s.desktop
        ? 'Les enseignants ouvrent leur lien personnel depuis leur navigateur, sur le même réseau que cet ordinateur (réseau de l’université ou VPN), pendant que le logiciel est ouvert.'
        : 'Adresse utilisée dans les liens envoyés aux enseignants.'}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid size-9 place-items-center rounded-[9px] bg-[#007aff] text-white"><Icon name="link" className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] text-slate-500">Adresse actuelle des liens</p>
          <p className="truncate font-mono text-[15px]">{s.appUrl}</p>
        </div>
        <Button size="sm" variant="secondary" onClick={copy}>{copied ? 'Copié' : 'Copier'}</Button>
      </div>
{!s.cloud && (
        <>
            <Field label="Adresse d'accès (laisser vide pour la détection automatique)"
        hint={s.lanUrls.length ? `Adresses de cet ordinateur sur le réseau : ${s.lanUrls.join(' · ')}` : undefined}>
        <input className={`${inputClass(false)} font-mono`} value={url} placeholder={s.lanUrls[0] || 'http://192.168.1.20:4310'} onChange={(e) => setUrl(e.target.value)} />
      </Field>
      {s.lanUrls.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {s.lanUrls.map((u) => <Button key={u} size="sm" variant="ghost" onClick={() => setUrl(u)}>Utiliser {u}</Button>)}
        </div>
      )}
        </>
      )}
      <Field label="Durée de validité des liens personnels (jours)" hint="S'applique aux liens envoyés ou copiés à partir de maintenant.">
        <input inputMode="numeric" className={`${inputClass(false)} !w-28`} value={ttl} onChange={(e) => setTtl(e.target.value.replace(/\D/g, ''))} />
      </Field>
      <Button onClick={() => run(() => api('PUT', '/api/admin/settings', { appUrl: url.trim() === s.appUrl && !s.appUrlSaved ? '' : url.trim(), tokenTtlDays: ttl }), 'Réglages d\u2019accès enregistrés.').then(onSaved)}>
        Enregistrer
      </Button>
    </Section>
  );
}

function AccountsSection({ s, run }) {
  const [data, setData] = useState(null);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [link, setLink] = useState(null);
  const [pwForm, setPwForm] = useState({ current: '', next: '' });
  useEffect(() => { api('GET', '/api/admin/users').then(setData).catch(() => {}); }, []);
  if (!data) return null;
  const first = !data.users.some((u) => u.active);
  const add = () => run(() => api('POST', '/api/admin/users', first ? { email, name, password: pw } : { email, name }),
    first ? 'Votre compte est créé : connectez-vous désormais avec votre adresse e-mail.' : 'Invitation créée : envoyez le lien à votre collègue.')
    .then((r) => { if (r) { setData((d) => ({ ...d, users: r.users, me: r.me || d.me })); setLink(r.link || null); setEmail(''); setName(''); setPw(''); } });
  return (
    <Section title="Comptes de vos collègues"
      footer={s.desktop
        ? 'Vous créez le compte d’un collègue (ex. Jhonatan) avec son adresse e-mail, puis vous lui envoyez le lien obtenu : il y choisit son mot de passe. Il se connecte ensuite à cet ordinateur depuis le réseau de l’université. S’il oublie son mot de passe : « Nouveau mot de passe » à côté de son compte.'
        : first
        ? 'Créez d’abord votre compte (adresse e-mail + mot de passe), puis invitez vos collègues : chacun aura son propre mot de passe et les mêmes droits. Le mot de passe unique actuel ne servira plus.'
        : 'Chaque membre se connecte avec son adresse e-mail et son mot de passe ; tous ont les mêmes droits. Pour inviter un collègue : saisissez son adresse, puis envoyez-lui le lien obtenu (valable 7 jours) ; il y choisira son mot de passe.'}>
      {data.users.length > 0 && (
        <ul className="divide-y divide-slate-100">
          {data.users.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center gap-2 py-2 text-[15px]">
              <span className="min-w-0 flex-1">
                <span className="block truncate">{u.name ? `${u.name} · ` : ''}<span className="text-slate-500">{u.email}</span></span>
                <span className={`block text-[12px] ${u.active ? 'text-emerald-700' : u.inviteExpires && u.inviteExpires > new Date().toISOString() ? 'text-amber-700' : 'text-red-700'}`}>
                  {u.active
                    ? `Compte actif — accès conservé${u.lastLoginAt ? ` · dernière connexion le ${formatDate(u.lastLoginAt, true)}` : ' · pas encore connecté'}`
                    : u.inviteExpires && u.inviteExpires > new Date().toISOString()
                      ? `Invitation en attente : le mot de passe n’a pas encore été choisi (lien valable jusqu’au ${formatDate(u.inviteExpires)})`
                      : 'Invitation expirée : créez un nouveau lien'}
                </span>
              </span>
              {data.me?.id === u.id && <span className="text-[13px] text-slate-500">vous</span>}
              {!u.active && (
                <Button size="sm" variant="secondary" onClick={() => run(() => api('POST', '/api/admin/users', { email: u.email, name: u.name }), 'Nouveau lien d’invitation créé : envoyez-le à votre collègue.')
                  .then((r) => { if (r) { setData((d) => ({ ...d, users: r.users })); setLink(r.link || null); } })}>Nouveau lien</Button>
              )}
              {data.me && data.me.id !== u.id && u.active && (
                <Button size="sm" variant="secondary" onClick={() => {
                  const pwd = window.prompt(`Nouveau mot de passe pour ${u.name || u.email} (10 caractères minimum). Communiquez-le-lui : il pourra le changer ensuite.`);
                  if (pwd) run(() => api('PUT', `/api/admin/users/${u.id}/password`, { password: pwd }), `Mot de passe de ${u.name || u.email} redéfini.`);
                }}>Nouveau mot de passe</Button>
              )}
              {data.me?.id !== u.id && (
                <Button size="sm" variant="ghost" onClick={() => window.confirm(`Supprimer le compte de ${u.name || u.email} ?`) &&
                  run(() => api('DELETE', `/api/admin/users/${u.id}`), 'Compte supprimé.').then((r) => r && setData((d) => ({ ...d, users: r.users })))}>Supprimer</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {<>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={first ? 'Votre adresse e-mail' : 'Adresse e-mail du collègue'}>
          <input type="email" className={inputClass(false)} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete={first ? 'username' : 'off'} />
        </Field>
        <Field label={first ? 'Votre nom' : 'Son nom'}>
          <input className={inputClass(false)} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {first && (
          <Field label="Votre mot de passe (10 caractères minimum)">
            <input type="password" autoComplete="new-password" className={inputClass(false)} value={pw} onChange={(e) => setPw(e.target.value)} />
          </Field>
        )}
      </div>
      <Button disabled={!email || (first && !pw)} onClick={add}>{first ? 'Créer mon compte' : 'Inviter'}</Button>
      </>}
      {link && (
        <div className="rounded-xl bg-emerald-50 p-3 text-sm">
          <p className="font-medium text-emerald-900">Lien d’invitation à envoyer (valable 7 jours) :</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-mono">{link}</span>
            <Button size="sm" variant="secondary" onClick={() => navigator.clipboard?.writeText(link)}>Copier</Button>
          </div>
        </div>
      )}
      {data.me && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-blue-900">Changer mon mot de passe</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <input type="password" placeholder="Mot de passe actuel" autoComplete="current-password" className={inputClass(false)} value={pwForm.current} onChange={(e) => setPwForm((f) => ({ ...f, current: e.target.value }))} />
            <input type="password" placeholder="Nouveau (10 caractères minimum)" autoComplete="new-password" className={inputClass(false)} value={pwForm.next} onChange={(e) => setPwForm((f) => ({ ...f, next: e.target.value }))} />
          </div>
          <Button size="sm" className="mt-2" disabled={!pwForm.current || !pwForm.next}
            onClick={() => run(() => api('PUT', '/api/admin/users/me/password', pwForm), 'Mot de passe changé. Vos autres connexions ont été fermées.').then((r) => r && setPwForm({ current: '', next: '' }))}>Enregistrer</Button>
        </details>
      )}
    </Section>
  );
}

/**
 * Travail à deux en réseau (logiciel installé) : cet ordinateur seul, ordinateur-serveur, ou poste relié au serveur.
 */
function NetworkSection({ run }) {
  const [n, setN, { reload }] = useLoad('/api/admin/network');
  const [role, setRole] = useState(null);
  const [form, setForm] = useState({ serverUrl: '', token: '', folder: '' });
  const [newPoste, setNewPoste] = useState({ userId: '', token: null });
  if (!n?.available) return null;
  const chosen = role ?? n.role;
  const names = { seul: 'Cet ordinateur seul', serveur: 'Cet ordinateur est le serveur', poste: 'Ce poste se relie au serveur', dossier: 'Dossier partagé (Google Drive, OneDrive…)' };
  const restart = () => window.desktop?.relaunch?.();
  const save = () => run(async () => {
    try {
      return await api('PUT', '/api/admin/network/role', { role: chosen, ...form });
    } catch (e) {
      if (e.status !== 409 || e.body?.error !== 'choose') throw e;
      // le dossier partagé contient déjà des données, cet ordinateur aussi : lesquelles garder ?
      const { there, here } = e.body;
      const when = there.at ? new Date(there.at).toLocaleString('fr-FR') : '';
      const keepFolder = window.confirm(`Le dossier partagé contient déjà des données${there.posteName ? ` de ${there.posteName}` : ''}${when ? ` (${when})` : ''} : `
        + `${there.teachers} enseignant(s), ${there.assignments} affectation(s), ${there.placements} séance(s).\n`
        + `Cet ordinateur en a : ${here.teachers} enseignant(s), ${here.assignments} affectation(s), ${here.placements} séance(s).\n\n`
        + 'OK : garder les données du dossier (celles de cet ordinateur sont sauvegardées avant).\n'
        + 'Annuler : choisir ensuite de mettre les données de cet ordinateur dans le dossier.');
      if (keepFolder) return api('PUT', '/api/admin/network/role', { role: chosen, ...form, join: 'folder' });
      if (!window.confirm('Mettre les données de CET ordinateur dans le dossier partagé ? Vos collègues les recevront à la place des leurs (les leurs sont sauvegardées sur leur ordinateur).')) return null;
      return api('PUT', '/api/admin/network/role', { role: chosen, ...form, join: 'mine' });
    }
  }, 'Réglage enregistré : le logiciel redémarre.').then((r) => r && setTimeout(restart, 900));
  const p = n.poste;
  return (
    <section id="reseau" className="scroll-mt-20">
      <SectionHeader>Travail à plusieurs</SectionHeader>
      <Card className="space-y-4 p-4">
        <p className="text-[15px]">
          Actuellement : <strong>{names[n.role]}</strong>
          {n.configured !== n.role && <span className="text-amber-800"> — « {names[n.configured]} » sera appliqué au prochain démarrage.</span>}
        </p>

        {n.role === 'serveur' && (
          <div className="space-y-3 rounded-xl bg-emerald-50 p-3 text-sm">
            <p className="font-medium text-emerald-900">Adresse à donner à vos collègues (même réseau de l’université) :</p>
            {n.addresses.length ? n.addresses.map((a) => (
              <div key={a} className="flex items-center gap-2"><span className="font-mono">{a}</span>
                <Button size="sm" variant="secondary" onClick={() => navigator.clipboard?.writeText(a)}>Copier</Button></div>
            )) : <p>Aucune adresse réseau : cet ordinateur n’est connecté à aucun réseau.</p>}
            <p className="text-emerald-900">Ils s’y connectent avec leur adresse e-mail (comptes ci-dessous). Tant que cet ordinateur est allumé et le logiciel ouvert, ils travaillent directement ici.</p>
          </div>
        )}
        {n.role === 'serveur' && (
          <div className="space-y-2">
            <h3 className="font-semibold">Postes reliés</h3>
            <p className="text-sm text-slate-600">Un poste relié travaille sur ce serveur quand il est joignable, sinon sur sa copie ; ses changements arrivent ici dès que le serveur répond de nouveau.</p>
            {n.postes.length > 0 && (
              <ul className="divide-y divide-slate-100 text-[15px]">
                {n.postes.map((x) => (
                  <li key={x.id} className="flex flex-wrap items-center gap-2 py-2">
                    <span className="flex-1">{x.name} <span className="text-slate-500">· {x.userName || x.email}</span>
                      <span className="block text-[12px] text-slate-500">{x.lastSeenAt ? `Dernier contact le ${formatDate(x.lastSeenAt, true)}` : 'Jamais connecté'}</span></span>
                    <Button size="sm" variant="ghost" onClick={() => window.confirm(`Retirer « ${x.name} » ? Il ne pourra plus envoyer ses changements.`)
                      && run(() => api('DELETE', `/api/admin/network/postes/${x.id}`), 'Poste retiré.').then((r) => r && reload())}>Retirer</Button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Compte de la personne qui utilisera le poste">
                <select className={inputClass(false)} value={newPoste.userId} onChange={(e) => setNewPoste({ userId: e.target.value, token: null })}>
                  <option value="">Choisir…</option>
                  {n.users.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
                </select>
              </Field>
              <Button disabled={!newPoste.userId} onClick={() => run(() => api('POST', '/api/admin/network/postes', { userId: Number(newPoste.userId) }), 'Code de liaison créé.')
                .then((r) => { if (r) { setNewPoste((x) => ({ ...x, token: r.token })); reload(); } })}>Créer un code de liaison</Button>
            </div>
            {newPoste.token && (
              <div className="rounded-xl bg-amber-50 p-3 text-sm">
                <p className="font-medium text-amber-900">Code de liaison (affiché une seule fois) : saisissez-le sur le poste, avec l’adresse ci-dessus.</p>
                <div className="mt-1 flex items-center gap-2"><span className="min-w-0 flex-1 break-all font-mono">{newPoste.token}</span>
                  <Button size="sm" variant="secondary" onClick={() => navigator.clipboard?.writeText(newPoste.token)}>Copier</Button></div>
              </div>
            )}
          </div>
        )}
        {n.role === 'serveur' && n.conflicts.length > 0 && (
          <div className="space-y-2">
            <h3 className="font-semibold text-amber-900">Changements reçus à vérifier ({n.conflicts.length})</h3>
            <p className="text-sm text-slate-600">Faits sur un poste hors ligne alors que la même chose avait changé ici : rien n’a été écrasé. Choisissez.</p>
            <ul className="divide-y divide-slate-100 text-[15px]">
              {n.conflicts.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="flex-1">{c.label} <span className="text-slate-500">· {c.poste} · {formatDate(c.at, true)}</span>
                    <span className="block text-[12px] text-amber-800">{c.message}</span></span>
                  <Button size="sm" onClick={() => run(() => api('POST', `/api/admin/network/conflicts/${c.id}/apply`), 'Changement du poste appliqué.').then((r) => r && reload())}>Appliquer la version du poste</Button>
                  <Button size="sm" variant="ghost" onClick={() => run(() => api('POST', `/api/admin/network/conflicts/${c.id}/ignore`), 'Version du serveur gardée.').then((r) => r && reload())}>Garder celle du serveur</Button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {n.role === 'dossier' && n.dossier && (
          <div className={`space-y-1.5 rounded-xl p-3 text-sm ${n.dossier.error ? 'bg-red-50 text-red-900' : 'bg-emerald-50 text-emerald-900'}`}>
            <p className="font-medium">Dossier partagé : <span className="break-all font-mono text-[12.5px]">{n.dossier.folder}</span></p>
            {n.dossier.error ? <p>{n.dossier.error}</p> : (
              <p>{n.dossier.upToDate ? 'Données à jour.' : 'Une version plus récente est dans le dossier : elle sera chargée au prochain tour (toutes les 20 s) ou maintenant.'}
                {n.dossier.pending ? ` ${n.dossier.pending} modification(s) d’ici pas encore partagée(s).` : ''}
                {n.dossier.last && ` Dernière mise à jour le ${formatDate(n.dossier.last.at, true)}${n.dossier.last.received && n.dossier.last.from ? ` (reçue de ${n.dossier.last.from})` : ''}.`}</p>
            )}
            <p className="text-[12.5px] opacity-80">Chaque ordinateur doit avoir ce même dossier synchronisé (Google Drive pour ordinateur, OneDrive…) et partagé entre vous. Les modifications circulent toutes les 20 secondes, même si vous n’êtes pas sur le même réseau.</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => run(() => api('POST', '/api/admin/network/folder-sync'), 'Mis à jour avec le dossier partagé.').then((r) => r && reload())}>Mettre à jour maintenant</Button>
              {window.desktop?.openFolder && <Button size="sm" variant="secondary" onClick={() => window.desktop.openFolder(n.dossier.folder)}>Ouvrir le dossier</Button>}
            </div>
          </div>
        )}
        {n.role === 'dossier' && n.conflicts?.length > 0 && (
          <div className="space-y-2">
            <h3 className="font-semibold text-amber-900">Modifications à vérifier ({n.conflicts.length})</h3>
            <p className="text-sm text-slate-600">Faites ici alors qu’un collègue avait changé la même chose : rien n’a été écrasé. Choisissez.</p>
            <ul className="divide-y divide-slate-100 text-[15px]">
              {n.conflicts.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="flex-1">{c.label} <span className="text-slate-500">· {formatDate(c.at, true)}</span>
                    <span className="block text-[12px] text-amber-800">{c.message}</span></span>
                  <Button size="sm" onClick={() => run(() => api('POST', `/api/admin/network/conflicts/${c.id}/apply`), 'Votre modification est appliquée.').then((r) => r && reload())}>Appliquer la mienne</Button>
                  <Button size="sm" variant="ghost" onClick={() => run(() => api('POST', `/api/admin/network/conflicts/${c.id}/ignore`), 'Version du collègue gardée.').then((r) => r && reload())}>Garder celle du collègue</Button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {n.role === 'poste' && p && (
          <div className={`space-y-1 rounded-xl p-3 text-sm ${p.online ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`}>
            <p className="font-medium">{p.online ? `Relié au serveur ${p.server}` : `Serveur ${p.server} injoignable : vous travaillez sur la copie de ce poste.`}</p>
            <p>{p.pending ? `${p.pending} modification(s) en attente : envoyées dès que le serveur répond.` : 'Aucune modification en attente.'}
              {p.last && ` Dernière synchronisation le ${formatDate(p.last.at, true)}${p.last.conflicts ? ` (${p.last.conflicts} à vérifier sur le serveur)` : ''}.`}</p>
            <Button size="sm" variant="secondary" onClick={() => run(() => api('POST', '/api/admin/network/sync'), 'Synchronisé avec le serveur.').then((r) => r && reload())}>Synchroniser maintenant</Button>
          </div>
        )}

        <details className="text-sm" open={n.role === 'seul'}>
          <summary className="cursor-pointer font-medium text-blue-900">Changer le rôle de cet ordinateur</summary>
          <div className="mt-3 space-y-3">
            {['seul', 'dossier', 'serveur', 'poste'].map((r) => (
              <label key={r} className="flex items-start gap-2">
                <input type="radio" name="netrole" checked={chosen === r} onChange={() => setRole(r)} className="mt-1" />
                <span><strong>{names[r]}</strong><span className="block text-slate-600">{{
                  seul: 'Les données restent ici ; on se passe la base par fichier (« Passer la main »).',
                  dossier: 'Recommandé pour travailler à plusieurs d’endroits différents (l’un chez lui, l’autre à l’IUT) : chacun garde sa copie, et les modifications passent par un dossier partagé de Google Drive ou OneDrive, synchronisé sur chaque ordinateur.',
                  serveur: 'Cet ordinateur garde la base. Vos collègues s’y connectent depuis le même réseau (pas depuis chez eux), avec leur adresse e-mail, tant qu’il est allumé et le logiciel ouvert. Il faut d’abord créer les comptes (ci-dessous).',
                  poste: 'Ce poste travaille sur le serveur quand il est joignable. Sinon il travaille sur sa copie (sauvegardée ici) et envoie ses changements au serveur dès son retour.',
                }[r]}</span></span>
              </label>
            ))}
            {chosen === 'dossier' && (
              <div className="space-y-2">
                <Field label="Dossier partagé (le même sur chaque ordinateur, dans Google Drive ou OneDrive)">
                  <div className="flex gap-2">
                    <input className={`${inputClass(false)} font-mono`} placeholder="G:\Mon Drive\Voeux GEA" value={form.folder} onChange={(e) => setForm((f) => ({ ...f, folder: e.target.value }))} />
                    {window.desktop?.chooseFolder && <Button variant="secondary" onClick={async () => { const d = await window.desktop.chooseFolder(); if (d) setForm((f) => ({ ...f, folder: d })); }}>Choisir…</Button>}
                  </div>
                </Field>
                <p className="text-[12.5px] text-slate-600">
                  1. Créez un dossier dans votre Google Drive et partagez-le avec votre collègue (droit de modification). 2. Chacun l’ajoute à son Drive (« Ajouter un raccourci dans Drive ») et le choisit ici.
                  Le premier ordinateur relié y dépose ses données ; les suivants les récupèrent (leurs données d’avant sont sauvegardées).
                </p>
              </div>
            )}
            {chosen === 'poste' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Adresse du serveur"><input className={inputClass(false)} placeholder="http://10.x.x.x:4310" value={form.serverUrl} onChange={(e) => setForm((f) => ({ ...f, serverUrl: e.target.value }))} /></Field>
                <Field label="Code de liaison (donné par le serveur)"><input className={`${inputClass(false)} font-mono`} value={form.token} onChange={(e) => setForm((f) => ({ ...f, token: e.target.value }))} /></Field>
              </div>
            )}
            <Button disabled={(chosen === n.configured && !['poste', 'dossier'].includes(chosen)) || (chosen === 'dossier' && !form.folder.trim())} onClick={save}>Enregistrer et redémarrer</Button>
          </div>
        </details>
      </Card>
    </section>
  );
}

/** Espace en ligne : revenir à l'état des données à une date donnée (historique Cloudflare, 30 jours). */
function RestoreSection({ run }) {
  const [at, setAt] = useState('');
  const go = () => {
    const when = new Date(at);
    if (!window.confirm(`Revenir à l’état des données du ${when.toLocaleString('fr-FR')} ?\n\nTout ce qui a été fait depuis (par vous ou vos collègues) sera perdu. Pensez à « Exporter toutes les données » avant, par précaution.`)) return;
    run(() => api('POST', '/api/admin/restore-point', { at: when.toISOString() }), 'Retour en arrière effectué : la page va se recharger.')
      .then((r) => r && setTimeout(() => window.location.reload(), 2500));
  };
  return (
    <Section title="Revenir en arrière"
      footer="En cas d’erreur (suppression, import malheureux) : choisissez un moment des 30 derniers jours, les données reviennent exactement à leur état d’alors. Cloudflare garde cet historique automatiquement ; pour une copie à vous, utilisez aussi « Exporter toutes les données » de temps en temps.">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Date et heure">
          <input type="datetime-local" className={inputClass(false)} value={at} onChange={(e) => setAt(e.target.value)} />
        </Field>
        <Button variant="danger" disabled={!at} onClick={go}>Revenir à ce moment</Button>
      </div>
    </Section>
  );
}

const fmtWhen = (iso) => (iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : '');

/**
 * Données sur cet ordinateur : « passer la main » à un collègue par fichier.
 * Envoyer = exporter un fichier daté et signé ; Recevoir = importer le fichier du collègue (copie de sécurité
 * d'abord ; refus s'il reste ici des modifications jamais envoyées, sauf confirmation).
 */
function HandoffSection({ run }) {
  const [st, setSt] = useState(null);
  const [poste, setPoste] = useState('');
  const load = () => api('GET', '/api/admin/transfer/status').then((r) => { setSt(r); setPoste(r.poste); }).catch(() => {});
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (window.location.hash === '#passer-la-main') document.getElementById('passer-la-main')?.scrollIntoView({ block: 'start' });
  }, [st !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!st) return null;
  const send = () => {
    // téléchargement du fichier, puis l'état se met à jour (plus rien à envoyer)
    const a = document.createElement('a');
    a.href = '/api/admin/transfer/export.json?handoff=1';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(load, 1200);
  };
  const receive = async (file) => {
    if (!file) return;
    let dump;
    try {
      dump = JSON.parse(await file.text());
    } catch {
      return run(() => Promise.reject(Object.assign(new Error('x'), { body: { message: 'Fichier illisible : choisissez le fichier .json envoyé par votre collègue.' } })));
    }
    const from = dump.handoff?.by ? `de ${dump.handoff.by}, ` : '';
    const when = dump.handoff?.at || dump.exportedAt;
    if (!window.confirm(`Recevoir le fichier ${from}du ${fmtWhen(when)} ?\n\nIl remplace toutes les données de cet ordinateur (une copie de sécurité est faite avant). Les mots de passe ne sont pas touchés.`)) return;
    const go = (force) => api('POST', `/api/admin/transfer/import${force ? '?force=1' : ''}`, dump);
    run(async () => {
      try {
        return await go(false);
      } catch (e) {
        const b = e.body || {};
        if (b.error !== 'unsent_changes' && b.error !== 'older_file') throw e;
        const msg = b.error === 'unsent_changes'
          ? `Attention : ${b.message}\n\nDernière modification ici : ${fmtWhen(b.lastChange?.at)}.\nPour les garder, annulez, cliquez sur « Envoyer mes données » et réglez la situation avec votre collègue.\n\nRemplacer quand même (une copie de sécurité est faite) ?`
          : `Attention : ${b.message}\n\nRemplacer quand même par ce fichier plus ancien ?`;
        if (!window.confirm(msg)) return { cancelled: true };
        return go(true);
      }
    }, (r) => (r.cancelled ? 'Import annulé : rien n’a changé.'
      : `Données reçues${r.from ? ` de ${r.from}` : ''} : ${r.counts.teachers ?? 0} enseignant(s), ${r.counts.responses ?? 0} fiche(s), ${r.counts.assignments ?? 0} affectation(s). Copie de sécurité : ${r.safetyCopy || '—'}.`))
      .then((r) => r && !r.cancelled && setTimeout(() => window.location.reload(), 1800));
  };
  const last = st.last;
  return (
    <section id="passer-la-main" className="scroll-mt-20">
      <SectionHeader>Passer la main</SectionHeader>
      <Card className="space-y-4 p-4 sm:p-5">
        <div className={`flex flex-wrap items-center gap-3 rounded-xl p-3 text-[14px] ${st.unsent ? 'bg-amber-50 text-amber-950' : 'bg-emerald-50 text-emerald-950'}`}>
          <span className="text-[22px]" aria-hidden="true">{st.unsent ? '↗' : '✓'}</span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{st.unsent ? `${st.unsent} modification(s) faite(s) ici, pas encore envoyée(s)` : 'Tout ce qui a été fait ici a été envoyé ou vient du dernier fichier reçu'}</p>
            <p className="text-[13px] opacity-80">
              {last ? (last.kind === 'export'
                ? `Dernier envoi : ${fmtWhen(last.at)}${last.file ? ` (${last.file})` : ''}.`
                : `Dernier fichier reçu${last.by ? ` de ${last.by}` : ''} : ${fmtWhen(last.at)}.`) : 'Rien n’a encore été envoyé ni reçu sur cet ordinateur.'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={send}>Envoyer mes données (fichier)</Button>
          <label className="inline-flex h-10 cursor-pointer items-center rounded-full px-4 text-[15px] font-semibold text-blue-900 ring-1 ring-blue-900/20 hover:bg-blue-900/5">
            Recevoir le fichier d’un collègue…
            <input type="file" accept=".json,application/json" className="sr-only" onChange={(e) => { receive(e.target.files[0]); e.target.value = ''; }} />
          </label>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Nom de cet ordinateur (signe les fichiers envoyés)">
            <input className={`${inputClass(false)} sm:w-72`} value={poste} maxLength={40} onChange={(e) => setPoste(e.target.value)} placeholder="Ordinateur de Jhonatan" />
          </Field>
          <Button variant="secondary" disabled={!poste.trim() || poste === st.poste}
            onClick={() => run(() => api('PUT', '/api/admin/transfer/poste', { name: poste }), 'Nom enregistré.').then((r) => r && setSt((x) => ({ ...x, ...r })))}>Enregistrer</Button>
        </div>
      </Card>
      <p className="px-4 pt-1.5 text-[13px] leading-snug text-slate-500">
        Les données sont sur cet ordinateur uniquement. Une seule personne travaille à la fois : quand vous avez fini, « Envoyer mes données »
        puis transmettez le fichier à votre collègue par la messagerie ou le Drive de l’université ; il clique sur « Recevoir le fichier d’un collègue ».
        Avant chaque réception, une copie de sécurité de cet ordinateur est faite (dossier des sauvegardes ci-dessous).
      </p>
    </section>
  );
}

/** Passer toutes les données du logiciel installé vers l'espace en ligne (ou l'inverse). */
function TransferSection({ s, run }) {
  const pick = async (file) => {
    if (!file) return;
    let dump;
    try {
      dump = JSON.parse(await file.text());
    } catch {
      return run(() => Promise.reject(new Error('Fichier illisible : choisissez le fichier .json exporté par le logiciel.')));
    }
    if (!window.confirm('Remplacer TOUTES les données d’ici (enseignants, fiches, répartition, calendrier, groupes, salles, planning) par celles de ce fichier ?\n\nLes comptes de l’équipe ne sont pas touchés.')) return;
    run(() => api('POST', '/api/admin/transfer/import', dump), (r) => `Données importées : ${r.counts.teachers ?? 0} enseignant(s), ${r.counts.responses ?? 0} fiche(s), ${r.counts.assignments ?? 0} affectation(s).`)
      .then((r) => r && setTimeout(() => window.location.reload(), 1500));
  };
  return (
    <Section title="Transférer les données"
      footer={s.cloud
        ? 'Pour reprendre ce qui a été saisi dans le logiciel installé : dans le logiciel, Réglages › Transférer les données › « Exporter », puis importez ici le fichier obtenu.'
        : 'Pour passer à l’espace en ligne : « Exporter » ici, puis dans l’espace en ligne, Réglages › Transférer les données › « Importer ».'}>
      <div className="flex flex-wrap gap-2">
        <a href="/api/admin/transfer/export.json" className="inline-flex h-10 items-center rounded-full bg-blue-900/10 px-4 text-[15px] font-semibold text-blue-900 hover:bg-blue-900/15">Exporter toutes les données</a>
        <label className="inline-flex h-10 cursor-pointer items-center rounded-full px-4 text-[15px] font-semibold text-blue-900 ring-1 ring-blue-900/20 hover:bg-blue-900/5">
          Importer un export…
          <input type="file" accept=".json,application/json" className="sr-only" onChange={(e) => { pick(e.target.files[0]); e.target.value = ''; }} />
        </label>
      </div>
    </Section>
  );
}

function BackupSection({ s, run, onSaved }) {
  const [dir, setDir] = useState(s.backupDir);
  useEffect(() => setDir(s.backupDir), [s.backupDir]);
  const desktop = typeof window !== 'undefined' ? window.desktop : null;
  const last = s.backupLast;
  const choose = async () => {
    const d = await desktop?.chooseFolder?.();
    if (d) setDir(d);
  };
  const restore = (name) => {
    if (!window.confirm(`Restaurer la sauvegarde « ${name} » ?\n\nLe logiciel va redémarrer et toutes les données actuelles seront remplacées par celles de cette sauvegarde. (Une copie de sécurité des données actuelles est faite juste avant.)`)) return;
    run(() => api('POST', '/api/admin/settings/backup/restore', { name }), 'Restauration programmée : redémarrage…').then((r) => r && desktop?.relaunch?.());
  };
  return (
    <Section title="Sauvegardes"
      footer="Le logiciel fait une copie complète des données à l’ouverture, toutes les 2 heures, à la fermeture et avant chaque fichier reçu d’un collègue ; les 30 dernières sont gardées. Par défaut, dans le dossier « sauvegardes » de cet ordinateur. Vous pouvez choisir un autre dossier, par exemple un partage ou un disque de l’université (évitez un service de stockage personnel : ce sont des données personnelles).">
      <Field label="Dossier des sauvegardes" hint="Par défaut : le dossier « sauvegardes » à côté des données, sur cet ordinateur.">
        <div className="flex flex-wrap gap-2">
          <input className={`${inputClass(false)} min-w-0 flex-1`} value={dir} onChange={(e) => setDir(e.target.value)} placeholder="Aucun dossier : pas de sauvegarde externe" />
          {desktop?.chooseFolder && <Button variant="secondary" onClick={choose}>Choisir…</Button>}
        </div>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button disabled={dir === s.backupDir} onClick={() => run(() => api('PUT', '/api/admin/settings/backup', { dir }), dir ? 'Dossier enregistré, première sauvegarde faite.' : 'Sauvegarde externe désactivée.').then(onSaved)}>Enregistrer</Button>
        {s.backupDir && <Button variant="secondary" onClick={() => run(() => api('POST', '/api/admin/settings/backup/now'), 'Sauvegarde faite.').then(onSaved)}>Sauvegarder maintenant</Button>}
        {s.backupDir && desktop?.openFolder && <Button variant="ghost" onClick={() => desktop.openFolder(s.backupDir)}>Ouvrir le dossier</Button>}
      </div>
      {last && (
        <p className={`text-sm ${last.ok ? 'text-emerald-700' : 'text-red-700'}`}>
          {last.ok ? `✓ Dernière sauvegarde le ${formatDate(last.at, true)} (${last.reason})` : `Dernière tentative le ${formatDate(last.at, true)} : ${last.error}`}
        </p>
      )}
      {s.backups.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-blue-900">Restaurer une sauvegarde ({s.backups.length} récentes)</summary>
          <ul className="mt-2 divide-y divide-slate-100">
            {s.backups.map((b) => (
              <li key={b.name} className="flex items-center gap-2 py-1.5">
                <span className="grow truncate">{b.name.replace('voeux-sauvegarde-', '').replace('.db', '').replace('_', ' à ')}</span>
                <span className="text-xs text-slate-500">{Math.round(b.size / 1024)} Ko</span>
                <Button size="sm" variant="ghost" onClick={() => restore(b.name)}>Restaurer</Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Section>
  );
}

function MailSection({ s, run, onSaved }) {
  const m = s.mail;
  const init = () => ({ smtpHost: m.smtpHost, smtpPort: m.smtpPort, smtpSecurity: m.smtpSecurity, smtpUser: m.smtpUser, smtpPass: '', mailFrom: m.mailFrom, recoveryEmail: m.recoveryEmail });
  const [f, setF] = useState(init);
  const [to, setTo] = useState('');
  useEffect(() => setF(init()), [m.smtpHost, m.smtpPort, m.smtpSecurity, m.smtpUser, m.mailFrom, m.recoveryEmail]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = (body = f) => run(() => api('PUT', '/api/admin/settings/mail', body), body.smtpHost ? 'Réglages enregistrés.' : 'Envoi des e-mails désactivé.')
    .then((r) => { if (r) { onSaved(r); setF((x) => ({ ...x, smtpPass: '' })); } });
  const ports = { starttls: '587', ssl: '465', none: '25' };
  return (
    <details className="mb-6 rounded-2xl bg-white p-4 ring-1 ring-black/5">
      <summary className="cursor-pointer text-[15px] font-semibold">Envoi des e-mails <span className="font-normal text-slate-500">— {m.configured ? 'configuré' : 'non configuré'} (sert seulement à « Mot de passe oublié »)</span></summary>
      <div className="mt-4 space-y-4">
      <p className="text-[13px] text-slate-600">En cas de mot de passe oublié, le code à 6 chiffres est envoyé automatiquement à <strong>{s.ownerRecovery || 'votre adresse'}</strong> (pour vos collègues : à l’adresse de leur compte). Il faut pour cela un serveur d’envoi (SMTP) de l’université ou de votre messagerie, à régler une seule fois ici.</p>
      <div className="flex items-center gap-3">
        <span className={`grid size-9 place-items-center rounded-[9px] text-white ${m.configured ? 'bg-[#34c759]' : 'bg-[#8e8e93]'}`}><Icon name="envelope" className="size-5" /></span>
        <p className="flex-1 text-[15px]">{m.configured ? 'Récupération par e-mail activée' : 'Récupération par e-mail non configurée'}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
        <Field label="Serveur d’envoi (SMTP)"><input className={inputClass(false)} value={f.smtpHost} onChange={set('smtpHost')} placeholder="smtp.univ.fr" autoComplete="off" /></Field>
        <Field label="Port"><input inputMode="numeric" className={inputClass(false)} value={f.smtpPort} onChange={set('smtpPort')} placeholder={ports[f.smtpSecurity]} /></Field>
      </div>
      <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Sécurité de la connexion">
        <span className="text-[14px] text-slate-600">Sécurité :</span>
        {[['starttls', 'STARTTLS (587)'], ['ssl', 'SSL/TLS (465)'], ['none', 'Aucune']].map(([k, l]) => (
          <Chip key={k} active={f.smtpSecurity === k} onClick={() => setF((x) => ({ ...x, smtpSecurity: k }))}>{l}</Chip>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Identifiant"><input className={inputClass(false)} value={f.smtpUser} onChange={set('smtpUser')} autoComplete="off" placeholder="souvent votre adresse ou votre identifiant université" /></Field>
        <Field label="Mot de passe du serveur" hint={m.hasSmtpPass ? 'Un mot de passe est enregistré : laissez vide pour le conserver.' : undefined}>
          <input type="password" className={inputClass(false)} value={f.smtpPass} onChange={set('smtpPass')} autoComplete="new-password" placeholder={m.hasSmtpPass ? '••••••••' : ''} />
        </Field>
      </div>
      <Field label="Adresse d’expédition"><input className={inputClass(false)} value={f.mailFrom} onChange={set('mailFrom')} placeholder="Équipe programme GEA <vous@univ.fr>" /></Field>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => save()}>Enregistrer</Button>
        {m.configured && <Button variant="ghost" className="text-red-600" onClick={() => save({ ...f, smtpHost: '', smtpPass: '' })}>Désactiver</Button>}
      </div>
      {m.configured && (
        <div className="flex flex-wrap items-end gap-2 border-t border-black/5 pt-4">
          <div className="min-w-56 flex-1">
            <Field label="Envoyer un message de test à"><input type="email" className={inputClass(false)} value={to} onChange={(e) => setTo(e.target.value)} placeholder={s.ownerRecovery || 'vous@univ.fr'} /></Field>
          </div>
          <Button variant="secondary" onClick={() => run(() => api('POST', '/api/admin/settings/mail/test', { to }), 'Message de test envoyé : vérifiez votre boîte de réception (et les indésirables).')}>Tester</Button>
        </div>
      )}
      </div>
    </details>
  );
}

/** Diagnostic : chaque écran recalculé à blanc, et le journal des erreurs (à envoyer en capture en cas de souci). */
function DiagnosticSection({ run }) {
  const [h, setH] = useState(null);
  const [err, setErr] = useState(null);
  const load = () => api('GET', '/api/admin/health').then((r) => { setH(r); setErr(null); }).catch((e) => setErr(errorMessage(e)));
  useEffect(() => { load(); }, []);
  return (
    <Section title="Diagnostic"
      footer="Vérifié aussi automatiquement toutes les heures et après chaque mise à jour : en cas de problème, une alerte part par e-mail (GitHub) et la version précédente est remise en place.">
      {err && <Alert tone="error">{err}</Alert>}
      {h && (
        <>
          <div className="flex items-center gap-3">
            <span className={`grid size-9 place-items-center rounded-[9px] text-white ${h.ok ? 'bg-[#34c759]' : 'bg-[#ff3b30]'}`}><Icon name={h.ok ? 'check' : 'warning'} className="size-5" /></span>
            <p className="flex-1 text-[15px]">{h.ok ? 'Tous les écrans fonctionnent' : 'Un écran ne peut pas s’afficher : envoyez une capture de cette section'}</p>
            <Button size="sm" variant="secondary" onClick={load}>Vérifier</Button>
          </div>
          <ul className="grid gap-1 text-[14px] sm:grid-cols-2">
            {h.checks.map((c) => (
              <li key={c.name} className={c.ok ? 'text-slate-600' : 'font-medium text-red-700'}>
                {c.ok ? '✓' : '✗'} {c.name}{c.ok ? '' : ` — ${c.error}`}
              </li>
            ))}
          </ul>
          <div className="border-t border-black/5 pt-3">
            <div className="mb-1.5 flex items-center gap-2">
              <p className="flex-1 text-[14px] font-medium">Journal des erreurs {h.issues.length ? `(${h.issues.length})` : ''}</p>
              {h.issues.length > 0 && <Button size="sm" variant="ghost" onClick={() => run(() => api('DELETE', '/api/admin/health/issues'), 'Journal vidé.').then((r) => r && setH(r))}>Vider</Button>}
            </div>
            {h.issues.length === 0 ? <p className="text-[13px] text-slate-500">Aucune erreur enregistrée.</p> : (
              <ul className="max-h-60 space-y-1.5 overflow-y-auto text-[13px]">
                {h.issues.map((i) => (
                  <li key={i.id} className="rounded-md bg-slate-50 px-2.5 py-1.5">
                    <span className="text-slate-500">{formatDate(i.lastAt, true)}{i.count > 1 ? ` · ${i.count} fois` : ''} · {i.kind}{i.place ? ` · ${i.place}` : ''}</span>
                    <span className="block break-words text-slate-800">{i.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </Section>
  );
}

function AboutSection({ s }) {
  const [desktop, setDesktop] = useState(null);
  useEffect(() => {
    window.desktop?.info().then(setDesktop);
  }, []);
  return (
    <Section title="À propos"
      footer={desktop ? 'Le logiciel ouvre l’espace en ligne de l’équipe : mêmes comptes et mêmes données que dans le navigateur. Les mises à jour du logiciel se téléchargent automatiquement et s’installent au redémarrage ; elles ne touchent ni aux données ni aux comptes.' : undefined}>
      <div className="flex items-center gap-3">
        <img src="/icon-64.png" alt="" className="size-12 rounded-[12px]" />
        <div className="flex-1">
          <p className="text-[17px] font-semibold">Vœux enseignants</p>
          <p className="text-[13px] text-slate-500">Version {s.version}{desktop ? ` · logiciel ${desktop.version} pour ${{ win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[desktop.platform] || desktop.platform}` : ' · navigateur'}</p>
        </div>
        {desktop && <Button size="sm" variant="secondary" onClick={() => window.desktop.checkUpdates()}>Rechercher une mise à jour</Button>}
      </div>
      {desktop && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={() => window.desktop.openDownloadPage()}>Mettre à jour à la main (télécharger la dernière version)</Button>
          {window.desktop?.oldData && <Button size="sm" variant="ghost" onClick={() => window.desktop.oldData()}>Données de l’ancienne version (sur cet ordinateur)</Button>}
          <a href="https://github.com/Geld237/voeux-enseignants#readme" target="_blank" rel="noreferrer" className="inline-flex h-8 items-center rounded-full px-3 text-[13px] font-semibold text-blue-900 hover:bg-blue-900/8">Guide d’utilisation</a>
        </div>
      )}
    </Section>
  );
}
