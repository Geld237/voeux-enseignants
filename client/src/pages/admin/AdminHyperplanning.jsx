/**
 * Onglet « Hyperplanning » : envoyer l'emploi du temps vers Hyperplanning.
 *  - copier pour Hyperplanning (coller avec Ctrl+V : procédure d'import d'Index Éducation) ;
 *  - ou fichier texte (.txt, tabulations) / CSV ;
 *  - colonnes, ordre, séparateur, une ligne par cours ou par séance ;
 *  - aperçu des premières lignes, et le pas-à-pas dans Hyperplanning.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../../api.js';
import { Alert, Button, Card, Chip, Segmented } from '../../components/ui.jsx';
import { copyText, Feedback, Loading, PageTitle, useAction } from './common.jsx';

const SEP_KEY = { ';': 'semicolon', ',': 'comma', '\t': 'tab' };
const fail = (message) => Object.assign(new Error(message), { body: { message } });

export default function AdminHyperplanning() {
  const [data, setData] = useState(null);
  const [levels, setLevels] = useState(null);
  const [level, setLevel] = useState('all');
  const [error, setError] = useState(null);
  const [action, run, clear] = useAction();
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState(null);
  const [previewTick, setPreviewTick] = useState(0);

  useEffect(() => {
    api('GET', '/api/admin/planning/export-config').then(setData).catch((e) => setError(errorMessage(e)));
    api('GET', '/api/admin/planning').then((d) => setLevels(d.levels)).catch(() => setLevels([]));
  }, []);

  const cfg = data?.config;
  // Copier-coller et fichier .txt : toujours en tabulations (ce qu'attend Hyperplanning) ; le CSV suit le séparateur choisi.
  const query = (lvl, sep) => cfg && `level=${lvl}&columns=${cfg.columns.join(',')}&sep=${SEP_KEY[sep]}&perSession=${cfg.perSession ? 1 : 0}${cfg.week1 ? `&week1=${cfg.week1}` : ''}`;
  const previewKey = cfg ? `${level}|${cfg.columns.join(',')}|${cfg.perSession}|${cfg.week1}|${previewTick}` : '';
  useEffect(() => {
    if (!cfg) return;
    let stop = false;
    fetch(`/api/admin/planning/hyperplanning.csv?${query(level, '\t')}&inline=1`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error())))
      .then((t) => { if (!stop) setPreview(t.split('\r\n').filter(Boolean).map((l) => l.split('\t'))); })
      .catch(() => { if (!stop) setPreview(null); });
    return () => { stop = true; };
  }, [previewKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const label = useMemo(() => Object.fromEntries((data?.columns || []).map((c) => [c.key, c.label])), [data]);
  if (!data) return <Loading error={error} />;
  const set = (patch) => { setDirty(true); setData((d) => ({ ...d, config: { ...d.config, ...patch } })); };
  const move = (i, dir) => {
    const cols = [...cfg.columns];
    [cols[i], cols[i + dir]] = [cols[i + dir], cols[i]];
    set({ columns: cols });
  };
  const rows = preview ? preview.length - 1 : 0;
  const copy = () => run(async () => {
    const r = await fetch(`/api/admin/planning/hyperplanning.csv?${query(level, '\t')}&inline=1`, { credentials: 'same-origin' });
    if (!r.ok) throw fail('Export impossible : réessayez.');
    const text = await r.text();
    if (!(await copyText(text))) throw fail('Copie refusée par le navigateur : utilisez le fichier .txt.');
    return text.split('\r\n').length - 1;
  }, (n) => `${n} ligne(s) copiée(s). Dans Hyperplanning, faites Ctrl+V sur un affichage de l’onglet Plannings.`);
  const linkClass = 'inline-flex items-center rounded-lg px-2.5 py-1.5 text-sm font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50';

  return (
    <>
      <PageTitle title="Hyperplanning">
        Envoyez l’emploi du temps construit ici vers Hyperplanning : une ligne par cours (matière, enseignant, groupe, salle, jour, heure,
        durée et semaines). Hyperplanning crée les séances de chaque semaine indiquée.
      </PageTitle>

      <Card className="space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented name="Niveau" value={level} onChange={setLevel}
            options={[{ value: 'all', label: 'Tous les niveaux' }, ...(levels || []).map((l) => ({ value: l.level, label: `${l.level} · ${l.key}` }))]} />
          <span className="text-[13px] text-slate-500">{preview ? `${rows} ligne(s) à envoyer` : ''}</span>
        </div>
        <Feedback state={action} onClose={clear} />
        <div className="flex flex-wrap gap-2">
          <Button disabled={action.busy || !cfg.columns.length || rows === 0} onClick={copy}>Copier pour Hyperplanning</Button>
          <a className={linkClass} href={`/api/admin/planning/hyperplanning.csv?${query(level, '\t')}&ext=txt`}>Fichier texte (.txt)</a>
          <a className={linkClass} href={`/api/admin/planning/hyperplanning.csv?${query(level, cfg.separator)}`}>Fichier CSV (Excel)</a>
        </div>
        {preview && rows === 0 && <Alert tone="info">Aucune séance placée pour l’instant : générez d’abord l’<Link to="../emploi-du-temps" className="font-semibold text-blue-900">emploi du temps</Link>.</Alert>}
        {preview && rows > 0 && (
          <div className="overflow-x-auto rounded-lg ring-1 ring-slate-200">
            <table className="w-full text-[12px]">
              <thead className="bg-slate-50 text-left text-slate-600">
                <tr>{preview[0].map((h, i) => <th key={i} className="whitespace-nowrap px-2 py-1.5 font-semibold">{h}</th>)}</tr>
              </thead>
              <tbody>
                {preview.slice(1, 7).map((r, i) => (
                  <tr key={i} className="border-t border-slate-100">{r.map((c, j) => <td key={j} className="max-w-56 truncate whitespace-nowrap px-2 py-1">{c}</td>)}</tr>
                ))}
              </tbody>
            </table>
            {rows > 6 && <p className="px-2 py-1 text-[12px] text-slate-500">… et {rows - 6} autre(s) ligne(s).</p>}
          </div>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3 p-4">
          <h2 className="font-semibold">Importer dans Hyperplanning, pas à pas</h2>
          <ol className="list-decimal space-y-1.5 pl-5 text-[14px] text-slate-700">
            <li>Ici, choisissez le niveau puis cliquez sur <b>Copier pour Hyperplanning</b>.</li>
            <li>Dans Hyperplanning (client, avec le droit de modifier), ouvrez <b>n’importe quel affichage de l’onglet Plannings</b> (par exemple la liste des cours).</li>
            <li>Faites <b>Ctrl+V</b> : la fenêtre d’import s’ouvre.</li>
            <li>En haut, choisissez le type de données <b>Cours</b>. Séparateur de champ : <b>Tabulation</b>. Cochez <b>Ne pas importer la 1re ligne</b> (les titres).</li>
            <li>Associez chaque colonne : Matière › code (UID-Identifiant), Libellé › Matière › libellé, <b>Type</b>, Enseignant › <b>UID-Identifiant</b> (format par code)
              ou › nom, <b>Promotion</b> › nom
              (les groupes sont déjà écrits &lt;PROMOTION&gt;&lt;PARTITION&gt;GROUPE), <b>Code promotion › Promotion › code</b>
              (c’est lui qui distingue vos promotions de celles d’un autre institut), Salle › nom, Jour, Heure début, Durée,
              <b>Période - Semaines</b>, Nombre de séances du cours, <b>Mémo</b>. Les lignes restent en rouge tant qu’un champ obligatoire manque.</li>
            <li>Cliquez sur <b>Importer</b> (Hyperplanning passe en usage exclusif), lisez le rapport, puis <b>enregistrez le format</b> : la prochaine fois,
              il suffira de le rouvrir.</li>
          </ol>
          <p className="text-[13px] text-slate-500">
            Sans copier-coller : téléchargez le <b>fichier texte (.txt)</b> puis, dans Hyperplanning, menu <b>Imports/Exports › TXT/CSV/XML/SQL ›
            Importer un fichier texte</b> ; mêmes étapes ensuite. Les matières, enseignants, groupes et salles absents de votre base sont créés :
            vérifiez que les noms s’écrivent comme dans Hyperplanning pour éviter les doublons.
          </p>
        </Card>
        <Card className="space-y-3 p-4">
          <h2 className="font-semibold">La fenêtre « Import standard pour un partenaire (EDT) »</h2>
          <p className="text-[14px] text-slate-700">
            N’utilisez pas cette fenêtre pour ce fichier. Elle sert à récupérer un fichier produit par le logiciel <b>EDT</b> d’Index Éducation
            (format d’échange des collèges et lycées), qui porte le n° d’établissement (RNE/UAI) et les dates de l’année scolaire de votre base :
            tout autre fichier est refusé.
          </p>
          <p className="text-[14px] text-slate-700">
            Le chemin à suivre est l’import de <b>cours</b> par copier-coller ou par fichier texte, décrit à gauche.
          </p>
          <h3 className="pt-1 font-semibold">Groupes</h3>
          <p className="text-[13px] text-slate-500">
            Hyperplanning range un cours dans un groupe quand il est écrit <b>&lt;NOM DE LA PROMOTION&gt;&lt;NOM DE LA PARTITION&gt;NOM DU GROUPE</b>,
            par exemple &lt;BUT1 GEA&gt;&lt;TD&gt;TD1. La colonne « Promotion » est écrite ainsi, d’après la correspondance ci-dessous ;
            un CM commun à plusieurs parcours donne la liste des promotions séparées par une virgule.
          </p>
        </Card>
      </div>

      <HpMapCard onSaved={() => setPreviewTick((t) => t + 1)} />

      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-semibold">Colonnes du fichier</h2>
            <p className="text-sm text-slate-600">Choisissez les colonnes et leur ordre pour qu’elles correspondent à votre format d’import Hyperplanning.</p>
          </div>
          <div className="flex flex-wrap gap-2">
          {data.byCode && cfg.columns.join() !== data.byCode.join() && (
            <Button size="sm" onClick={() => set({ columns: data.byCode, perSession: false })}
              title="Matière, Libellé, Type, Enseignant (code), Promotion, Code promotion, Salle, Jour, Heure de début, Durée, Semaines (numérotation Hyperplanning), Nombre de séances, Mémo">
              Format import par code enseignant (avec Mémo)
            </Button>
          )}
          {data.recommended && cfg.columns.join() !== data.recommended.join() && (
            <Button size="sm" variant="secondary" onClick={() => set({ columns: data.recommended, perSession: false })}
              title="Matière, Libellé, Type, Enseignant, Promotion (groupes au format Hyperplanning), Salle, Jour, Heure début, Durée, Semaines, Nombre de séances">
              Format par nom d’enseignant
            </Button>
          )}
          </div>
        </div>
        {cfg.columns.includes('semainesHp') && (
          <label className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
            <span>Semaine 1 du calendrier Hyperplanning : la semaine du lundi</span>
            <input type="date" className="rounded-md bg-white px-2 py-1 ring-1 ring-slate-300" value={cfg.week1 || data.week1Default || ''}
              onChange={(e) => set({ week1: e.target.value || null })} />
            <span className="text-[12.5px] text-slate-500">(par défaut, la semaine du 1er septembre ; vérifiez dans Hyperplanning › Paramètres › Calendrier)</span>
          </label>
        )}
        {cfg.columns.includes('memo') && (
          <p className="rounded-lg bg-blue-50 px-3 py-2 text-[13px] text-blue-950">
            <b>Mémo</b> : « Agent à créer dans Hyperplanning : NOM Prénom (e-mail) » pour un enseignant sans code (la ligne est importée quand même,
            sans enseignant) ; « Salle demandée : Amphi / Salle informatique / Grande salle — n° … » d’après la fiche ; « Contrôle commun » avec
            sa durée et sa semaine. Associez cette colonne à la rubrique <b>Mémo</b>.
          </p>
        )}
        <ol className="space-y-1">
          {cfg.columns.map((k, i) => (
            <li key={k} className="flex items-center gap-2 rounded-lg bg-slate-50 px-2 py-1 text-sm">
              <span className="w-5 text-right text-slate-400">{i + 1}</span>
              <span className="grow">{label[k]}</span>
              <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Monter">↑</Button>
              <Button size="sm" variant="ghost" disabled={i === cfg.columns.length - 1} onClick={() => move(i, 1)} aria-label="Descendre">↓</Button>
              <Button size="sm" variant="ghost" onClick={() => set({ columns: cfg.columns.filter((x) => x !== k) })} aria-label="Retirer">✕</Button>
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap gap-1.5">
          {data.columns.filter((c) => !cfg.columns.includes(c.key)).map((c) => (
            <Chip key={c.key} onClick={() => set({ columns: [...cfg.columns, c.key] })}>+ {c.label}</Chip>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented name="Lignes" value={cfg.perSession} onChange={(v) => set({ perSession: v })}
            options={[{ value: false, label: 'Une ligne par cours (avec ses semaines)' }, { value: true, label: 'Une ligne par séance' }]} />
          <Segmented name="Séparateur du CSV" value={cfg.separator} onChange={(v) => set({ separator: v })}
            options={[{ value: ';', label: 'CSV : point-virgule' }, { value: ',', label: 'virgule' }, { value: '\t', label: 'tabulation' }]} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" disabled={action.busy || !cfg.columns.length}
            onClick={() => run(() => api('PUT', '/api/admin/planning/export-config', cfg), 'Format enregistré pour toute l’équipe.').then((r) => r && setDirty(false))}>Enregistrer le format</Button>
          {dirty && <span className="text-xs text-amber-800">Format modifié, pas encore enregistré (les boutons ci-dessus l’utilisent déjà)</span>}
        </div>
      </Card>
    </>
  );
}

/** Correspondance avec la base Hyperplanning : promotions, groupes et codes des enseignants (modifiables). */
function HpMapCard({ onSaved }) {
  const [view, setView] = useState(null);
  const EMPTY = { promos: {}, groups: {}, teachers: {}, promoCodes: {}, groupCodes: {} };
  const [edits, setEdits] = useState(EMPTY);
  const [action, run, clear] = useAction();
  useEffect(() => { api('GET', '/api/admin/planning/hp-map').then(setView).catch(() => {}); }, []);
  if (!view) return null;
  const val = (kind, x, key = x.key, field = 'value') => edits[kind][key] ?? x[field];
  const put = (kind, key, v) => setEdits((e) => ({ ...e, [kind]: { ...e[kind], [key]: v } }));
  const dirty = Object.values(edits).some((o) => Object.keys(o).length);
  const save = () => {
    const body = {
      promos: Object.fromEntries(view.promos.map((p) => [p.key, val('promos', p)])),
      groups: Object.fromEntries(view.groups.map((g) => [g.key, val('groups', g)])),
      teachers: Object.fromEntries(view.teachers.map((t) => [String(t.id), val('teachers', t, t.id)])),
      promoCodes: Object.fromEntries(view.promos.map((p) => [p.key, val('promoCodes', p, p.key, 'code') || ''])),
      groupCodes: Object.fromEntries(view.groups.map((g) => [g.key, val('groupCodes', g, g.key, 'code') || ''])),
    };
    run(() => api('PUT', '/api/admin/planning/hp-map', body), 'Correspondance enregistrée pour toute l’équipe.')
      .then((r) => { if (r) { setView(r); setEdits(EMPTY); onSaved(); } });
  };
  const levels = [...new Set(view.promos.map((p) => p.level))];
  const input = 'w-full rounded-md bg-slate-100 px-2 py-1 font-mono text-[12.5px]';
  return (
    <Card className="space-y-3 p-4">
      <div>
        <h2 className="font-semibold">Correspondance avec votre base Hyperplanning</h2>
        <p className="text-sm text-slate-600">
          Nom et <b>code Apogée</b> de chaque promotion (code étape : V1GA, V2GAF…) et de chaque groupe, tels qu’ils sont dans Hyperplanning
          (pré-remplis d’après votre base). Le code distingue vos promotions de celles d’un autre institut qui porteraient le même nom.
          Les codes Apogée des matières (VGER101…) se règlent dans le catalogue de la Répartition.
        </p>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        {levels.map((lvl) => (
          <div key={lvl} className="space-y-1.5">
            <h3 className="text-[13px] font-semibold text-slate-700">{lvl}</h3>
            {view.promos.filter((p) => p.level === lvl).map((p) => (
              <div key={p.key} className="grid grid-cols-[88px_1fr_72px] items-center gap-2 text-[12.5px]">
                <span className="font-semibold text-slate-600">{p.parcours ? `Promo ${p.parcours}` : 'Promotion'}</span>
                <input className={input} aria-label={`Nom Hyperplanning ${lvl} ${p.parcours || ''}`} value={val('promos', p)} onChange={(e) => put('promos', p.key, e.target.value)} />
                <input className={`${input} font-semibold`} aria-label={`Code étape Apogée ${lvl} ${p.parcours || ''}`} title="Code étape Apogée (code de la promotion dans Hyperplanning)"
                  value={val('promoCodes', p, p.key, 'code')} onChange={(e) => put('promoCodes', p.key, e.target.value)} placeholder="V1GA" />
              </div>
            ))}
            {view.groups.filter((g) => g.level === lvl).map((g) => (
              <div key={g.key} className="grid grid-cols-[88px_1fr_72px] items-center gap-2 text-[12.5px]">
                <span className="text-slate-600">{g.type} {g.name}</span>
                <input className={input} aria-label={`Nom Hyperplanning ${lvl} ${g.name}`} value={val('groups', g)} onChange={(e) => put('groups', g.key, e.target.value)} />
                <input className={input} aria-label={`Code Apogée du groupe ${lvl} ${g.name}`} title="Code Apogée du groupe (facultatif)"
                  value={val('groupCodes', g, g.key, 'code')} onChange={(e) => put('groupCodes', g.key, e.target.value)} placeholder="code" />
              </div>
            ))}
          </div>
        ))}
      </div>
      <details className="rounded-lg bg-slate-50 p-3">
        <summary className="cursor-pointer text-[13px] font-semibold text-slate-700">
          Codes des enseignants dans Hyperplanning — {view.teachers.filter((t) => !val('teachers', t, t.id)).length} sans code
        </summary>
        <p className="mt-1 text-[12.5px] text-slate-500">
          Le code (UID-Identifiant) de chaque enseignant dans Hyperplanning, pour l’import par code. Sans code : la ligne est importée sans
          enseignant et le Mémo demande la création de l’agent, avec son nom et son e-mail.
        </p>
        <div className="mt-2 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
          {[...view.teachers].sort((x, y) => Number(Boolean(val('teachers', x, x.id))) - Number(Boolean(val('teachers', y, y.id)))).map((t) => (
            <label key={t.id} className="grid grid-cols-[1fr_110px] items-center gap-2 text-[12.5px]">
              <span className="truncate">{t.name}</span>
              <input className={input} value={val('teachers', t, t.id)} onChange={(e) => put('teachers', t.id, e.target.value)} placeholder="Code" />
            </label>
          ))}
        </div>
      </details>
      <Feedback state={action} onClose={clear} />
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={action.busy || !dirty} onClick={save}>Enregistrer la correspondance</Button>
        {dirty && <span className="text-xs text-amber-800">Modifications pas encore enregistrées</span>}
      </div>
    </Card>
  );
}
