/**
 * Onglet « Messages » : l'application n'envoie aucun e-mail. Elle prépare, pour chaque situation, des messages
 * complets (destinataires, objet, texte personnalisé, lien) que l'équipe copie et envoie depuis sa messagerie.
 */
import { useEffect, useMemo, useState } from 'react';
import { api, formatDate } from '../../api.js';
import { Alert, Button, Card, Chip, Field, Segmented, inputClass } from '../../components/ui.jsx';
import { Badge, Feedback, Loading, PageTitle, copyText, useAction, useLoad } from './common.jsx';

const KIND_ORDER = ['invitation', 'relance', 'recu', 'service', 'edt'];
const STATE = { submitted: ['Fiche envoyée', 'green'], draft: ['Brouillon', 'amber'], not_started: ['Pas commencée', 'slate'] };

const params = () => new URLSearchParams(window.location.search);

/** Lien « mailto: » : ouvre un nouveau message tout rempli dans la messagerie de l'ordinateur. */
function mailtoOf(m, body) {
  const q = [`subject=${encodeURIComponent(m.subject)}`, `body=${encodeURIComponent(body.replace(/\r?\n/g, '\r\n'))}`];
  if (m.bcc.length) q.unshift(`bcc=${encodeURIComponent(m.bcc.join(','))}`);
  return `mailto:${m.to.map(encodeURIComponent).join(',')}?${q.join('&')}`;
}

export default function AdminMessages() {
  const [data, setData, { error }] = useLoad('/api/admin/messages');
  const [action, run, clear] = useAction();
  const [kind, setKind] = useState(() => (KIND_ORDER.includes(params().get('kind')) ? params().get('kind') : 'invitation'));
  const [chosen, setChosen] = useState(null); // Set d'ids
  const [grouped, setGrouped] = useState(false);
  const [messages, setMessages] = useState(null);
  const [signature, setSignature] = useState(null);

  const k = data?.kinds[kind];
  const eligible = useMemo(() => (data && k ? data.teachers.filter((t) => k.eligible.includes(t.id)) : []), [data, k]);

  // Destinataires proposés à chaque changement de situation (ou ceux passés dans l'adresse, depuis le Suivi des réponses).
  useEffect(() => {
    if (!data) return;
    const fromUrl = params().get('ids');
    if (fromUrl && params().get('kind') === kind) {
      setChosen(new Set(fromUrl.split(',').map(Number)));
      window.history.replaceState(null, '', window.location.pathname);
    } else setChosen(new Set(data.kinds[kind].suggested));
    setMessages(null);
    if (!data.kinds[kind].grouped) setGrouped(false);
  }, [data, kind]);
  useEffect(() => { if (data && signature === null) setSignature(data.signature); }, [data, signature]);

  if (!data || !chosen) return <Loading error={error} />;

  const ids = eligible.filter((t) => chosen.has(t.id)).map((t) => t.id);
  const toggle = (id) => setChosen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const prepare = () => run(() => api('POST', '/api/admin/messages/prepare', { kind, ids, grouped: grouped && k.grouped }), null)
    .then((r) => {
      if (!r) return;
      setMessages(r.messages.map((m, i) => ({ ...m, key: `${kind}-${i}-${Date.now()}`, body: m.body, done: false })));
      // les dates « invité le » ont pu changer
      api('GET', '/api/admin/messages').then(setData).catch(() => {});
    });
  const saveSignature = () => run(() => api('PUT', '/api/admin/messages/signature', { signature }), 'Signature enregistrée : elle figurera dans les prochains messages préparés.')
    .then((r) => r && setData((d) => ({ ...d, signature: r.signature })));

  const allAddresses = messages ? [...new Set(messages.flatMap((m) => [...m.to, ...m.bcc]))] : [];

  return (
    <>
      <PageTitle title="Messages">
        L&apos;application n&apos;envoie aucun e-mail : elle rédige pour vous des messages complets, adaptés à la situation de chaque enseignant
        (destinataire, objet, texte, lien personnel). Copiez-les, ou ouvrez-les directement dans votre messagerie, puis envoyez-les vous-même.
      </PageTitle>
      <Feedback state={action} onClose={clear} />

      <Card className="space-y-4 p-4 sm:p-5">
        <div>
          <p className="mb-2 text-[13px] font-semibold text-slate-500 uppercase">1. Situation</p>
          <div className="flex flex-wrap gap-2">
            {KIND_ORDER.map((key) => (
              <Chip key={key} active={kind === key} onClick={() => setKind(key)}>
                {data.kinds[key].short} <span className="ml-1 text-[12px] opacity-70">{data.kinds[key].suggested.length}</span>
              </Chip>
            ))}
          </div>
          <p className="mt-2 text-[14px] text-slate-600"><strong>{k.label}.</strong> {k.help}</p>
        </div>

        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <p className="text-[13px] font-semibold text-slate-500 uppercase">2. Destinataires ({ids.length})</p>
            <div className="ml-auto flex flex-wrap gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => setChosen(new Set(k.suggested))}>Proposés ({k.suggested.length})</Button>
              <Button size="sm" variant="ghost" onClick={() => setChosen(new Set(k.eligible))}>Tous ({k.eligible.length})</Button>
              <Button size="sm" variant="ghost" onClick={() => setChosen(new Set())}>Aucun</Button>
            </div>
          </div>
          {eligible.length === 0 ? (
            <Alert>{kind === 'service' ? 'Aucun enseignement n’est encore attribué (onglet Répartition).'
              : kind === 'edt' ? 'Aucun emploi du temps n’est encore construit (onglet Emploi du temps).'
                : kind === 'recu' ? 'Aucune fiche reçue pour l’instant.' : 'Tout le monde a envoyé sa fiche.'}</Alert>
          ) : (
            <div className="grid max-h-80 gap-x-4 overflow-y-auto rounded-lg border border-black/5 sm:grid-cols-2">
              {eligible.map((t) => {
                const [label, tone] = STATE[t.state];
                return (
                  <label key={t.id} className="flex cursor-pointer items-center gap-2.5 border-b border-black/5 px-3 py-2 text-[14px] hover:bg-slate-50">
                    <input type="checkbox" className="size-4 accent-blue-900" checked={chosen.has(t.id)} onChange={() => toggle(t.id)} />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{t.lastName} {t.firstName}</span>
                      <span className="block truncate text-[12px] text-slate-500">{t.email}{t.invitedAt ? ` · lien transmis le ${formatDate(t.invitedAt)}` : ' · jamais invité'}</span>
                    </span>
                    <Badge tone={tone}>{label}</Badge>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        {k.grouped && (
          <div>
            <p className="mb-2 text-[13px] font-semibold text-slate-500 uppercase">3. Forme</p>
            <Segmented name="Forme du message" value={grouped ? 'group' : 'each'} onChange={(v) => setGrouped(v === 'group')}
              options={[{ value: 'each', label: 'Un e-mail par enseignant' }, { value: 'group', label: 'Un seul e-mail groupé' }]} />
            <p className="mt-1.5 text-[13px] text-slate-500">
              {grouped ? 'Un message commun, adresses en copie cachée (Cci) : les enseignants ne voient pas les adresses des autres. Sans lien personnel ni détail individuel.'
                : 'Chaque message est personnalisé (situation, détails' + (k.link ? ', lien personnel' : '') + ').'}
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 border-t border-black/5 pt-4">
          <Button disabled={!ids.length || action.busy} onClick={prepare}>
            {grouped && k.grouped ? 'Préparer le message groupé' : `Préparer ${ids.length} message${ids.length > 1 ? 's' : ''}`}
          </Button>
          {k.link && !grouped && <span className="text-[13px] text-slate-500">Un nouveau lien personnel est créé pour chacun ; ceux transmis auparavant restent valables.</span>}
        </div>
      </Card>

      {messages && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[17px] font-semibold">{messages.length} message{messages.length > 1 ? 's' : ''} prêt{messages.length > 1 ? 's' : ''}</h2>
            <span className="text-[13px] text-slate-500">{messages.filter((m) => m.done).length} marqué(s) comme envoyé(s)</span>
            {allAddresses.length > 1 && (
              <Button size="sm" variant="secondary" className="ml-auto" onClick={() => copyText(allAddresses.join('; ')).then(() => run(async () => null, `${allAddresses.length} adresses copiées.`))}>
                Copier toutes les adresses
              </Button>
            )}
          </div>
          {messages.map((m, i) => (
            <MessageCard key={m.key} m={m} run={run}
              onChange={(patch) => setMessages((list) => list.map((x, j) => (j === i ? { ...x, ...patch } : x)))} />
          ))}
        </section>
      )}

      <Card className="space-y-3 p-4 sm:p-5">
        <Field label="Signature des messages" hint="Ajoutée à la fin de chaque message préparé (nom de l’équipe, département, téléphone…).">
          <textarea rows={3} className={`${inputClass(false)} h-auto py-2`} value={signature ?? ''} onChange={(e) => setSignature(e.target.value)} />
        </Field>
        <Button size="sm" variant="secondary" disabled={signature === data.signature} onClick={saveSignature}>Enregistrer la signature</Button>
      </Card>
    </>
  );
}

function CopyButton({ text, label, what, run, variant = 'secondary' }) {
  return (
    <Button size="sm" variant={variant} onClick={() => run(async () => { await copyText(text); return true; }, `${what} copié${what.endsWith('s') ? 's' : ''}.`)}>
      {label}
    </Button>
  );
}

function MessageCard({ m, onChange, run }) {
  const addresses = (m.to.length ? m.to : m.bcc).join('; ');
  const full = `${m.to.length ? `À : ${m.to.join('; ')}` : `Cci : ${m.bcc.join('; ')}`}\nObjet : ${m.subject}\n\n${m.body}`;
  const mailto = mailtoOf(m, m.body);
  return (
    <Card className={`space-y-3 p-4 sm:p-5 ${m.done ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-[16px] font-semibold">{m.grouped ? 'Message groupé' : m.name}</p>
        {m.done && <Badge tone="green">Envoyé</Badge>}
        <label className="ml-auto flex items-center gap-2 text-[13px] text-slate-600">
          <input type="checkbox" className="size-4 accent-blue-900" checked={m.done} onChange={(e) => onChange({ done: e.target.checked })} />
          Envoyé
        </label>
      </div>
      <dl className="grid gap-2 text-[14px] sm:grid-cols-[5.5rem_1fr_auto] sm:items-center">
        <dt className="font-medium text-slate-500">{m.to.length ? 'À' : 'Cci'}</dt>
        <dd className="min-w-0 break-words">{addresses}</dd>
        <dd><CopyButton text={addresses} label={m.bcc.length > 1 ? 'Copier les adresses' : 'Copier l’adresse'} what={m.bcc.length > 1 ? 'Adresses' : 'Adresse'} run={run} /></dd>
        <dt className="font-medium text-slate-500">Objet</dt>
        <dd className="min-w-0 break-words">{m.subject}</dd>
        <dd><CopyButton text={m.subject} label="Copier l’objet" what="Objet" run={run} /></dd>
        {m.link && <>
          <dt className="font-medium text-slate-500">Lien</dt>
          <dd className="min-w-0 truncate text-blue-900">{m.link}</dd>
          <dd><CopyButton text={m.link} label="Copier le lien" what="Lien" run={run} /></dd>
        </>}
      </dl>
      <textarea aria-label={`Texte du message ${m.name}`} className={`${inputClass(false)} h-auto min-h-56 py-2.5 font-[inherit] leading-relaxed`}
        rows={Math.min(24, m.body.split('\n').length + 1)} value={m.body} onChange={(e) => onChange({ body: e.target.value })} />
      <div className="flex flex-wrap gap-2">
        <CopyButton text={m.body} label="Copier le texte" what="Texte" run={run} variant="primary" />
        <CopyButton text={full} label="Copier tout (adresses, objet, texte)" what="Message complet" run={run} />
        <a href={mailto} onClick={() => onChange({ done: true })}
          className="inline-flex h-10 items-center rounded-full bg-blue-900/10 px-3.5 text-[14px] sm:h-8 sm:px-3 sm:text-[13px] font-semibold text-blue-900 hover:bg-blue-900/15">
          Ouvrir dans ma messagerie
        </a>
      </div>
      {mailto.length > 1900 && <p className="text-[12px] text-slate-500">Message long : certaines messageries coupent le texte ouvert par « Ouvrir dans ma messagerie ». Préférez alors « Copier le texte ».</p>}
    </Card>
  );
}
