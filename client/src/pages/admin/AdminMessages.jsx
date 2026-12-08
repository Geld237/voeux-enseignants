/**
 * Onglet « Messages » : l'application n'envoie aucun e-mail. Elle prépare, pour chaque situation, des messages
 * complets (destinataires, objet, texte personnalisé, lien) que l'équipe copie et envoie depuis sa messagerie.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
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
  const { localOnly } = useOutletContext() || {};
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
  // Seulement au chargement et au changement de situation : pas quand la liste est simplement rafraîchie
  // (sinon les messages qui viennent d'être préparés disparaissaient aussitôt).
  const ready = Boolean(data);
  useEffect(() => {
    if (!ready) return;
    const fromUrl = params().get('ids');
    if (fromUrl && params().get('kind') === kind) {
      setChosen(new Set(fromUrl.split(',').map(Number)));
      window.history.replaceState(null, '', window.location.pathname);
    } else setChosen(new Set(data.kinds[kind].suggested));
    setMessages(null);
    if (!data.kinds[kind].grouped) setGrouped(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, kind]);
  useEffect(() => { if (data && signature === null) setSignature(data.signature); }, [data, signature]);

  if (!data || !chosen) return <Loading error={error} />;

  const ids = eligible.filter((t) => chosen.has(t.id)).map((t) => t.id);
  const tplKey = grouped && k.grouped ? `${kind}_groupe` : kind;
  const toggle = (id) => setChosen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const prepare = () => run(() => api('POST', '/api/admin/messages/prepare', { kind, ids, grouped: grouped && k.grouped }), null)
    .then((r) => {
      if (!r) return;
      setMessages(r.messages.map((m, i) => ({ ...m, key: `${kind}-${i}-${Date.now()}`, done: false })));
      // les dates « lien transmis le » ont pu changer (rafraîchit la liste sans effacer les messages)
      api('GET', '/api/admin/messages').then(setData).catch(() => {});
      setTimeout(() => document.getElementById('messages-prets')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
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

        <TemplateEditor key={tplKey} tplKey={tplKey} tpl={data.templates[tplKey]} run={run}
          step={k.grouped ? 4 : 3} onSaved={(templates) => setData((d) => ({ ...d, templates }))} />

        <div className="flex flex-wrap items-center gap-3 border-t border-black/5 pt-4">
          <Button disabled={!ids.length || action.busy} onClick={prepare}>
            {grouped && k.grouped ? 'Préparer le message groupé' : `Préparer ${ids.length} message${ids.length > 1 ? 's' : ''}`}
          </Button>
          {k.link && !grouped && <span className="text-[13px] text-slate-500">Un nouveau lien personnel est créé pour chacun ; ceux transmis auparavant restent valables.</span>}
        </div>
      </Card>

      {messages && (
        <section id="messages-prets" className="scroll-mt-20 space-y-3">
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
            <MessageCard key={m.key} m={m} run={run} attachExcel={localOnly && !m.grouped && ['invitation', 'relance', 'recu'].includes(kind)}
              onChange={(patch) => setMessages((list) => list.map((x, j) => (j === i ? { ...x, ...patch } : x)))} />
          ))}
        </section>
      )}

      <Card className="space-y-3 p-4 sm:p-5">
        <Field label="Signature des messages" hint="Remplace {signature} dans les modèles (nom de l’équipe, département, téléphone…).">
          <textarea rows={3} className={`${inputClass(false)} h-auto py-2`} value={signature ?? ''} onChange={(e) => setSignature(e.target.value)} />
        </Field>
        <Button size="sm" variant="secondary" disabled={signature === data.signature} onClick={saveSignature}>Enregistrer la signature</Button>
      </Card>
    </>
  );
}

/** Modèle de la situation : objet et texte avec {variables}, corrigé et enregistré par l'équipe. */
function TemplateEditor({ tplKey, tpl, step, run, onSaved }) {
  const [subject, setSubject] = useState(tpl.subject);
  const [body, setBody] = useState(tpl.body);
  const [open, setOpen] = useState(false);
  const area = useRef(null);
  const focused = useRef('body');
  const subj = useRef(null);
  useEffect(() => { setSubject(tpl.subject); setBody(tpl.body); }, [tpl.subject, tpl.body]);
  const dirty = subject !== tpl.subject || body !== tpl.body;
  const names = new Set(tpl.vars.map((v) => v.name));
  const unknown = [...new Set([...`${subject}\n${body}`.matchAll(/\{([\p{L}_]+)\}/gu)].map((m) => m[1]).filter((n) => !names.has(n)))];
  const insert = (name) => {
    const el = focused.current === 'subject' ? subj.current : area.current;
    const [value, set] = focused.current === 'subject' ? [subject, setSubject] : [body, setBody];
    const at = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? at;
    set(`${value.slice(0, at)}{${name}}${value.slice(end)}`);
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + name.length + 2, at + name.length + 2); });
  };
  const save = () => run(() => api('PUT', `/api/admin/messages/templates/${tplKey}`, { subject, body }), 'Modèle enregistré : il servira pour tous les prochains messages de cette situation.')
    .then((r) => r && onSaved(r.templates));
  const reset = () => window.confirm('Revenir au texte d’origine pour ce modèle ?')
    && run(() => api('DELETE', `/api/admin/messages/templates/${tplKey}`), 'Texte d’origine rétabli.').then((r) => r && onSaved(r.templates));

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="text-[13px] font-semibold text-slate-500 uppercase">{step}. Modèle du message</p>
        {tpl.custom ? <Badge tone="blue">Modifié par l’équipe</Badge> : <Badge>Texte d’origine</Badge>}
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setOpen((o) => !o)}>{open ? 'Fermer' : 'Modifier le modèle'}</Button>
      </div>
      {!open ? (
        <div className="rounded-lg bg-slate-50 px-3 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap text-slate-600">
          <strong className="text-slate-800">{tpl.subject}</strong>{'\n\n'}{tpl.body}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-[13px] text-slate-500">
            Les mots entre accolades sont remplacés pour chaque enseignant. Cliquez sur une variable pour l’insérer à l’endroit du curseur.
            Une ligne qui ne contient qu’une variable vide est retirée.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {tpl.vars.map((v) => (
              <button key={v.name} type="button" title={v.help} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(v.name)}
                className="rounded-full bg-blue-900/8 px-2.5 py-1 font-mono text-[12px] text-blue-900 hover:bg-blue-900/15">{`{${v.name}}`}</button>
            ))}
          </div>
          <Field label="Objet">
            <input ref={subj} className={inputClass(false)} value={subject} onFocus={() => { focused.current = 'subject'; }} onChange={(e) => setSubject(e.target.value)} />
          </Field>
          <Field label="Texte">
            <textarea ref={area} rows={Math.min(18, body.split('\n').length + 2)} className={`${inputClass(false)} h-auto py-2.5 leading-relaxed`}
              value={body} onFocus={() => { focused.current = 'body'; }} onChange={(e) => setBody(e.target.value)} />
          </Field>
          {unknown.length > 0 && <Alert tone="warning">Variable(s) inconnue(s), laissée(s) telle(s) quelle(s) : {unknown.map((n) => `{${n}}`).join(', ')}.</Alert>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={!dirty || !subject.trim() || !body.trim()} onClick={save}>Enregistrer le modèle</Button>
            {dirty && <Button size="sm" variant="ghost" onClick={() => { setSubject(tpl.subject); setBody(tpl.body); }}>Annuler les changements</Button>}
            {tpl.custom && <Button size="sm" variant="danger" onClick={reset}>Rétablir le texte d’origine</Button>}
          </div>
          {dirty && <p className="text-[13px] text-amber-700">Modifications non enregistrées : les messages préparés utilisent le modèle enregistré.</p>}
        </div>
      )}
    </div>
  );
}

const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/**
 * Copie le message en « texte riche » : collé dans Outlook, Gmail, Thunderbird…, le lien personnel apparaît
 * sous la forme d'un lien cliquable « Ouvrir ma fiche de vœux » au lieu de la longue adresse.
 * Les logiciels qui ne lisent que le texte brut reçoivent le texte avec l'adresse complète.
 */
async function copyRich(body, link) {
  const anchor = link ? `<a href="${esc(link)}">Ouvrir ma fiche de vœux</a>` : '';
  const html = body.split(/\n{2,}/).map((para) => {
    let h = esc(para).replace(/\n/g, '<br>');
    if (link) h = h.split(esc(link)).join(anchor);
    return `<p style="margin:0 0 12px">${h}</p>`;
  }).join('');
  const page = `<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt">${html}</div>`;
  if (window.ClipboardItem && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new window.ClipboardItem({
        'text/html': new Blob([page], { type: 'text/html' }),
        'text/plain': new Blob([body], { type: 'text/plain' }),
      })]);
      return;
    } catch { /* navigateur sans copie riche : texte brut */ }
  }
  await copyText(body);
}

function CopyButton({ text, label, what, run, variant = 'secondary' }) {
  return (
    <Button size="sm" variant={variant} onClick={() => run(async () => { await copyText(text); return true; }, `${what} copié${what.endsWith('s') ? 's' : ''}.`)}>
      {label}
    </Button>
  );
}

function MessageCard({ m, onChange, run, attachExcel }) {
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
        {attachExcel && m.teacherIds?.length === 1 && <>
          <dt className="font-medium text-slate-500">Pièce jointe</dt>
          <dd className="min-w-0 text-slate-700">Fiche de vœux Excel pré-remplie, à joindre à l’e-mail</dd>
          <dd><a href={`/api/admin/excel/fiche.xlsx?teacherId=${m.teacherIds[0]}`}
            className="inline-flex h-8 items-center rounded-full bg-blue-900/10 px-3 text-[13px] font-semibold text-blue-900 hover:bg-blue-900/15">Télécharger la fiche</a></dd>
        </>}
        {m.link && <>
          <dt className="font-medium text-slate-500">Lien</dt>
          <dd className="min-w-0 truncate text-blue-900">{m.link}</dd>
          <dd><CopyButton text={m.link} label="Copier le lien" what="Lien" run={run} /></dd>
        </>}
      </dl>
      <textarea aria-label={`Texte du message ${m.name}`} className={`${inputClass(false)} h-auto min-h-56 py-2.5 font-[inherit] leading-relaxed`}
        rows={Math.min(24, m.body.split('\n').length + 1)} value={m.body} onChange={(e) => onChange({ body: e.target.value })} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => run(async () => { await copyRich(m.body, m.link); return true; },
          m.link ? 'Texte copié : collé dans votre messagerie, le lien apparaît sous la forme « Ouvrir ma fiche de vœux », cliquable.' : 'Texte copié.')}>
          Copier le texte
        </Button>
        {m.link && <CopyButton text={m.body} label="Copier en texte brut" what="Texte" run={run} variant="ghost" />}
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
