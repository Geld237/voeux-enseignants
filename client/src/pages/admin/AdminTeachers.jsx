/**
 * Onglet « Suivi des réponses » : liste des enseignants, import, liens personnels, export.
 * Les e-mails ne partent pas de l'application : « E-mail » ouvre le message préparé dans l'onglet Messages.
 */
import { useMemo, useState } from 'react';
import { api, errorMessage, formatDate } from '../../api.js';
import { Button, Card, Chip, Field, inputClass } from '../../components/ui.jsx';
import { Badge, Feedback, Loading, PageTitle, Stat, copyText, fmtHours, useAction, useIsPhone, useLoad } from './common.jsx';
import { Alert } from '../../components/ui.jsx';
import { Link, useNavigate, useOutletContext } from 'react-router-dom';
import { FilePen, FileSpreadsheet, Link2, Mail, Pencil, Trash2 } from 'lucide-react';

const STATE = {
  submitted: ['Envoyée', 'green'],
  draft: ['Brouillon', 'amber'],
  not_started: ['Pas commencée', 'slate'],
};

/**
 * Taux de contrainte : heures à faire ÷ heures disponibles. Couleur « chaleur » : rouge ≥ 50 %, orange ≥ 25 %, vert en dessous.
 */
/** Niveaux de BUT de la fiche de vœux (BUT1 bleu, BUT2 vert, BUT3 violet). */
const LEVEL_TONE = { BUT1: 'bg-blue-100 text-blue-900', BUT2: 'bg-emerald-100 text-emerald-900', BUT3: 'bg-purple-100 text-purple-900' };
function Levels({ t }) {
  if (!t.levels?.length) return <span className="text-xs text-slate-400" title="Aucun vœu dans la fiche">—</span>;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {t.levels.map((l) => <span key={l} className={`rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${LEVEL_TONE[l] || 'bg-slate-100 text-slate-700'}`}>{l}</span>)}
    </span>
  );
}

/** Rang dans l'ordre de placement, avec ↑ ↓ pour le modifier. */
function PlacementCell({ t, onMove, onSet, busy }) {
  if (t.placementRank == null) return <span className="text-xs text-slate-400">—</span>;
  const moved = t.placementAuto && t.placementAuto !== t.placementRank;
  return (
    <span className="inline-flex items-center gap-1">
      <button type="button" disabled={busy} onClick={onSet}
        title={`Rang ${t.placementRank}${moved ? ` (automatique : ${t.placementAuto})` : ''}${t.hasAssignments ? '' : ' — aucune affectation dans la répartition'}. Cliquer pour choisir un rang.`}
        className={`min-w-[2.2rem] rounded-full px-2 py-0.5 text-center text-[12.5px] font-bold tabular-nums ${moved ? 'bg-amber-100 text-amber-900' : t.hasAssignments ? 'bg-blue-100 text-blue-900' : 'bg-slate-100 text-slate-500'}`}>
        {t.placementRank}
      </button>
      <button type="button" disabled={busy} aria-label={`Monter ${t.lastName}`} title="Placer plus tôt" onClick={() => onMove(-1)} className="rounded px-1 text-slate-600 hover:bg-slate-200">↑</button>
      <button type="button" disabled={busy} aria-label={`Descendre ${t.lastName}`} title="Placer plus tard" onClick={() => onMove(1)} className="rounded px-1 text-slate-600 hover:bg-slate-200">↓</button>
    </span>
  );
}

export default function AdminTeachers() {
  const phone = useIsPhone();
  // Données sur cet ordinateur : pas de lien personnel (les enseignants remplissent la fiche Excel)
  const { localOnly } = useOutletContext() || {};
  const [data, setData, { error }] = useLoad('/api/admin/teachers');
  const navigate = useNavigate();
  const [action, run, clear] = useAction();
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  // Tri par colonne (croissant / décroissant) et colonnes affichées, gardés d'une fois sur l'autre
  const [sort, setSort] = useState(() => { try { return JSON.parse(localStorage.getItem('teachers:sort')) || null; } catch { return null; } });
  const [hiddenCols, setHiddenCols] = useState(() => { try { const v = JSON.parse(localStorage.getItem('teachers:hidden')); return Array.isArray(v) ? v : []; } catch { return []; } });
  const setSortKeep = (v) => { setSort(v); try { localStorage.setItem('teachers:sort', JSON.stringify(v)); } catch { /* stockage indisponible */ } };
  const toggleCol = (k) => { const v = hiddenCols.includes(k) ? hiddenCols.filter((x) => x !== k) : [...hiddenCols, k]; setHiddenCols(v); try { localStorage.setItem('teachers:hidden', JSON.stringify(v)); } catch { /* idem */ } };
  const show = (k) => !hiddenCols.includes(k);
  const sortOrder = sort?.key === 'order' ? sort.dir : null;
  const setSortOrder = (dir) => setSortKeep(dir ? { key: 'order', dir } : null);
  const [levelFilter, setLevelFilter] = useState(''); // BUT1 / BUT2 / BUT3 d'après la fiche // 'desc' : les plus contraints d'abord ; 'asc' : l'inverse
  const [panel, setPanel] = useState(() => new URLSearchParams(window.location.search).get('panel')); // 'import' | 'add' | 'excel'

  // Ordre de placement : un classement par niveau (BUT3, BUT2, BUT1 : ordre de départ en stage)
  const placementLevels = data?.placementLevels || [];
  const [placeLevelPick, setPlaceLevel] = useState('');
  const placeLevel = placementLevels.includes(placeLevelPick) ? placeLevelPick : placementLevels[0] || '';
  const teachers = (data?.teachers || []).map((t) => ({ ...t, placementRank: t.placement?.[placeLevel]?.rank ?? null,
    placementAuto: t.placement?.[placeLevel]?.auto ?? null, hasAssignments: t.placement?.[placeLevel]?.has ?? false }));
  const manualHere = Boolean(data?.placementManual?.[placeLevel]);
  const counts = useMemo(() => {
    const c = { submitted: 0, draft: 0, not_started: 0 };
    for (const t of teachers) c[t.state] += 1;
    return c;
  }, [teachers]);
  if (!data) return <Loading error={error} />;

  const statusLabel = Object.fromEntries(data.statuses.map((s) => [s.value, s.label]));
  const q = query.trim().toLowerCase();
  const shown = teachers.filter(
    (t) => (filter === 'all' || t.state === filter) && (!levelFilter || (t.levels || []).includes(levelFilter)) && (!q || `${t.lastName} ${t.firstName} ${t.email}`.toLowerCase().includes(q))
  );
  const update = (r) => r?.teachers && setData((d) => ({ ...d, teachers: r.teachers, ...(r.placementManual !== undefined ? { placementManual: r.placementManual } : {}) }));
  // Ordre de placement : la liste complète, modifiée puis enregistrée (elle sert à la génération de l'emploi du temps)
  const fullOrder = () => [...teachers].sort((x, y) => (x.placementRank ?? 1e6) - (y.placementRank ?? 1e6)).map((t) => t.id);
  const saveOrder = (order) => run(() => api('PUT', '/api/admin/teachers/placement-order', order ? { level: placeLevel, order } : { level: placeLevel, reset: true }),
    order ? `Ordre de placement ${placeLevel} modifié.` : `Ordre de placement automatique rétabli pour ${placeLevel}.`).then(update);
  const moveTeacher = (t, dir) => {
    const order = fullOrder();
    const i = order.indexOf(t.id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    saveOrder(order);
  };
  const setRank = (t) => {
    const v = window.prompt(`Rang de ${t.firstName} ${t.lastName} dans l’ordre de placement ${placeLevel} (1 = placé en premier) :`, String(t.placementRank || ''));
    const n = Number(v);
    if (!v || !Number.isInteger(n) || n < 1) return;
    const order = fullOrder().filter((id) => id !== t.id);
    order.splice(Math.min(n - 1, order.length), 0, t.id);
    saveOrder(order);
  };

  /** Message préparé pour cet enseignant (invitation s'il n'a jamais été invité, sinon relance ou accusé de réception). */
  const mailTo = (t) => {
    const kind = t.state === 'submitted' ? 'recu' : t.invitedAt ? 'relance' : 'invitation';
    navigate(`../messages?kind=${kind}&ids=${t.id}`);
  };
  /** Copie « Nom Prénom <e-mail> : lien », une ligne par enseignant, à coller dans un e-mail ou un tableau. */
  const copyLinks = (mode) => run(async () => {
    const r = await api('POST', '/api/admin/teachers/links', { mode });
    if (!r.links.length) return r;
    await navigator.clipboard?.writeText(r.links.map((l) => `${l.name} <${l.email}> : ${l.url}`).join('\n'));
    return r;
  }, (r) => (r.links.length ? `${r.links.length} lien(s) copié(s) : collez-les dans votre messagerie.` : 'Tout le monde a déjà envoyé sa fiche.'))
    .then((r) => r && update(r));
  const copyLink = (t) =>
    run(() => api('POST', `/api/admin/teachers/${t.id}/link`).then(async (r) => { await copyText(r.url); return r; }),
      `Lien de ${t.firstName} ${t.lastName} copié : collez-le dans votre e-mail. Les liens envoyés auparavant restent valables.`).then(update);
  const remove = (t) =>
    window.confirm(`Supprimer ${t.firstName} ${t.lastName} ?\n\nSa fiche de vœux et ses affectations dans la répartition seront aussi supprimées.`) &&
    run(() => api('DELETE', `/api/admin/teachers/${t.id}`), `${t.firstName} ${t.lastName} a été supprimé(e).`).then(update);
  const service = (t) => {
    const ref = t.maxHours ?? t.serviceHours;
    if (!t.assignedEqTD) return { text: '—', tone: null };
    const over = t.maxHours != null && t.assignedEqTD > t.maxHours;
    return { text: `${fmtHours(t.assignedEqTD)}${ref ? ` / ${ref} h` : ''}`, tone: over ? 'red' : null, title: over ? 'Plafond du statut dépassé' : undefined };
  };

  const STATE_RANK = { submitted: 0, draft: 1, not_started: 2 };
  const sortValue = {
    name: (t) => `${t.lastName} ${t.firstName}`.toLocaleLowerCase('fr'),
    state: (t) => STATE_RANK[t.state] ?? 9,
    status: (t) => (statusLabel[t.teacherStatus] || '~').toLocaleLowerCase('fr'),
    order: (t) => t.placementRank ?? 1e6,
    wishes: (t) => t.requestedEqTD || 0,
    assigned: (t) => t.assignedEqTD || 0,
    levels: (t) => (t.levels?.length ? t.levels.join(',') : '~'),
    invited: (t) => t.invitedAt || '',
  };
  if (sort && sortValue[sort.key]) {
    const f = sortValue[sort.key];
    shown.sort((x, y) => { const a = f(x); const b = f(y); const c = a < b ? -1 : a > b ? 1 : 0; return sort.dir === 'desc' ? -c : c; });
  }
  const COLS = [['name', 'Enseignant'], ['state', 'Fiche'], ['status', 'Statut'], ['order', 'Ordre de placement'], ['wishes', 'Vœux'], ['assigned', 'Affecté / service'], ['levels', 'Niveaux'], ['invited', 'Invité le']];
  // En-tête cliquable : 1er clic croissant ▲, 2e décroissant ▼, 3e sans tri
  const Th = ({ k, label, right, title, children }) => (
    <th className={`px-3 py-3 font-medium ${right ? 'text-right' : ''} ${k === 'name' ? 'px-4' : ''}`} title={title}>
      <span className={`inline-flex items-center gap-1 ${right ? 'flex-row-reverse' : ''}`}>
        <button type="button" className="inline-flex items-center gap-1 uppercase hover:text-slate-900" aria-label={`Trier par ${label}`}
          onClick={() => setSortKeep(sort?.key !== k ? { key: k, dir: 'asc' } : sort.dir === 'asc' ? { key: k, dir: 'desc' } : null)}>
          {label}<span className={sort?.key === k ? 'text-blue-900' : 'text-slate-300'}>{sort?.key === k ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}</span>
        </button>
        {children}
      </span>
    </th>
  );

  return (
    <>
      <PageTitle title="Suivi des réponses">
        {localOnly
          ? 'Importez la liste des enseignants, envoyez-leur la fiche Excel pré-remplie (bouton Excel, ou onglet Messages : e-mails prêts à copier), importez les fiches reçues et suivez qui a répondu.'
          : 'Importez la liste des enseignants, transmettez-leur leur lien personnel (onglet Messages : e-mails prêts à copier) et suivez qui a répondu.'} L&apos;export CSV (point-virgule, UTF-8) s&apos;ouvre dans Excel et sert à préparer l&apos;import Hyperplanning.
      </PageTitle>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Enseignants" value={teachers.length} />
        <Stat label="Fiches envoyées" value={counts.submitted} tone="green" hint={teachers.length ? `${Math.round((counts.submitted / teachers.length) * 100)} %` : null} />
        <Stat label="Brouillons" value={counts.draft} tone="amber" />
        <Stat label="Pas commencées" value={counts.not_started} tone={counts.not_started ? 'red' : 'slate'} />
      </div>

      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 print:hidden" role="tablist" aria-label="Ajouter, importer, exporter">
        {[['add', '+ Ajouter un enseignant'], ['import', 'Importer une liste'], ['excel', 'Importer des fiches Excel'], ['export', 'Exporter']].map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={panel === k} onClick={() => setPanel(panel === k ? null : k)}
            className={`-mb-px rounded-t-lg border-b-2 px-3 py-1.5 text-[13px] font-medium transition ${panel === k ? 'border-blue-700 bg-blue-50 text-blue-900' : 'border-transparent text-slate-600 hover:bg-slate-50 hover:text-slate-900'}`}>
            {l}
          </button>
        ))}
        {panel && <button type="button" className="ml-auto px-2 text-[12px] text-slate-500 hover:text-slate-800" onClick={() => setPanel(null)}>Fermer ✕</button>}
      </div>
      <Feedback state={action} onClose={clear} />
      {panel === 'add' && <AddTeacher onDone={(r) => { update(r); setPanel(null); }} run={run} onExcel={() => setPanel('excel')} />}
      {panel === 'excel' && <ExcelFiches teachers={teachers} onDone={update} />}
      {panel === 'export' && (
        <Card className="flex flex-wrap items-center gap-2 p-3 text-[13px]">
          <span className="text-slate-600">Liste des enseignants et de leurs réponses :</span>
          <a href="/api/admin/export.csv" className="rounded-lg px-2.5 py-1 font-medium text-blue-900 ring-1 ring-blue-200 hover:bg-blue-50">Export CSV (Excel)</a>
          <a href="/api/admin/export.json" className="rounded-lg px-2.5 py-1 font-medium text-blue-900 ring-1 ring-blue-200 hover:bg-blue-50">Export JSON</a>
        </Card>
      )}
      {panel === 'import' && <ImportTeachers onDone={(r) => { update(r); }} run={run} />}

      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          {[['all', 'Tous'], ['submitted', 'Envoyées'], ['draft', 'Brouillons'], ['not_started', 'Pas commencées']].map(([k, l]) => (
            <Chip key={k} active={filter === k} onClick={() => setFilter(k)}>{l}</Chip>
          ))}
          <span className="mx-1 h-5 w-px bg-slate-200" />
          {['BUT1', 'BUT2', 'BUT3'].map((l) => (
            <Chip key={l} active={levelFilter === l} onClick={() => setLevelFilter(levelFilter === l ? '' : l)}>{l}</Chip>
          ))}
          <input type="search" placeholder="Rechercher…" className={`${inputClass(false)} sm:ml-auto sm:max-w-xs`} value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {teachers.length > 0 && <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => navigate(`../messages?kind=${counts.submitted === teachers.length ? 'recu' : 'relance'}`)}>Préparer les e-mails</Button>
          {counts.draft > 0 && (
            <Button size="sm" variant="secondary" disabled={action.busy}
              onClick={() => window.confirm(`Valider les ${counts.draft} fiche(s) en brouillon ? Elles passent en « reçues » (même campagne close) ; les fiches incomplètes sont validées aussi et listées pour être revues.`)
                && run(() => api('POST', '/api/admin/teachers/validate-drafts'), (r) => `${r.validated} fiche(s) validée(s)${r.skipped ? `, ${r.skipped} vide(s) laissée(s) en brouillon` : ''}.${r.incomplete.length ? ` À revoir (incomplètes) : ${r.incomplete.map((x) => x.name).join(', ')}.` : ''}`).then(update)}>
              Valider tous les brouillons ({counts.draft})
            </Button>
          )}
          {!localOnly && <Button size="sm" variant="secondary" disabled={action.busy} onClick={() => copyLinks('pending')}>Copier les liens des non-répondants</Button>}
          {!localOnly && <Button size="sm" variant="secondary" disabled={action.busy} onClick={() => copyLinks('all')}>Copier les liens de tous</Button>}
        </div>}
      </Card>

      {/* Téléphone : cartes */}
      {phone && <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-slate-600">Ordre de placement
          {placementLevels.map((l) => (
            <Button key={l} size="sm" variant={placeLevel === l ? 'primary' : 'secondary'} onClick={() => setPlaceLevel(l)}>{l}</Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-slate-600">Trier par ordre de placement
          <Button size="sm" variant={sortOrder === 'asc' ? 'primary' : 'secondary'} onClick={() => setSortOrder(sortOrder === 'asc' ? null : 'asc')} aria-label="Du premier au dernier">1 → n</Button>
          <Button size="sm" variant={sortOrder === 'desc' ? 'primary' : 'secondary'} onClick={() => setSortOrder(sortOrder === 'desc' ? null : 'desc')} aria-label="Du dernier au premier">n → 1</Button>
          {manualHere && <Button size="sm" variant="ghost" disabled={action.busy} onClick={() => saveOrder(null)}>Ordre automatique</Button>}
        </div>
        {shown.length === 0 && <Card className="p-5 text-center text-slate-500">Aucun enseignant.</Card>}
        {shown.map((t) => {
          const [label, tone] = STATE[t.state];
          const sv = service(t);
          return (
            <Card key={t.id} className="space-y-2 p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold">{t.lastName} {t.firstName}</p>
                </div>
                <Badge tone={tone}>{label}</Badge>
              </div>
              <p className="text-[13px] text-slate-600">
                Vœux {t.requestedEqTD ? fmtHours(t.requestedEqTD) : '—'} · Affecté <span className={sv.tone ? 'font-semibold text-red-700' : ''}>{sv.text}</span>
                {' '}· {t.invitedAt ? `invité le ${formatDate(t.invitedAt)}` : 'jamais invité'}
              </p>
              {t.levels?.length > 0 && <p className="flex items-center gap-1.5 text-[13px] text-slate-600">Niveaux <Levels t={t} /></p>}
              <p className="flex items-center gap-2 text-[13px] text-slate-600">Ordre de placement <PlacementCell t={t} busy={action.busy} onMove={(d) => moveTeacher(t, d)} onSet={() => setRank(t)} /></p>
              <div className="flex flex-wrap gap-2">
                <Link to={`/admin/fiche/${t.id}`} className="inline-flex h-10 items-center rounded-full bg-blue-900/10 px-3.5 text-[14px] font-semibold text-blue-900">
                  {t.state === 'not_started' ? 'Saisir la fiche' : 'Modifier la fiche'}
                </Link>
                {!localOnly && <Button size="sm" variant="secondary" disabled={action.busy} onClick={() => copyLink(t)}>Copier le lien</Button>}
                <a href={`/api/admin/excel/fiche.xlsx?teacherId=${t.id}`} className="inline-flex h-10 items-center rounded-full bg-blue-900/10 px-3.5 text-[14px] font-semibold text-blue-900">Excel</a>
                <Button size="sm" variant="secondary" onClick={() => mailTo(t)}>E-mail</Button>
                <Button size="sm" variant="danger" onClick={() => remove(t)}>Supprimer</Button>
              </div>
            </Card>
          );
        })}
      </div>}

      {/* Ordinateur : tableau */}
      {!phone && <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-black/5 px-4 py-2 text-[13px] text-slate-600">
          <details className="relative">
            <summary className="cursor-pointer select-none rounded-lg px-2 py-1 font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50">Colonnes à afficher ({COLS.length - hiddenCols.filter((k) => COLS.some(([c]) => c === k)).length}/{COLS.length})</summary>
            <div className="absolute z-20 mt-1 w-60 space-y-1 rounded-xl bg-white p-3 shadow-xl ring-1 ring-black/10">
              {COLS.map(([k, l]) => (
                <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={show(k)} onChange={() => toggleCol(k)} /> {l}</label>
              ))}
              {hiddenCols.length > 0 && <button type="button" className="mt-1 text-[12px] font-semibold text-blue-900" onClick={() => { setHiddenCols([]); try { localStorage.removeItem('teachers:hidden'); } catch { /* idem */ } }}>Tout afficher</button>}
            </div>
          </details>
          {placementLevels.length > 0 && (
            <span className="inline-flex items-center gap-1" title="Chaque niveau a son ordre de placement. Les niveaux sont générés dans cet ordre : BUT3, puis BUT2, puis BUT1 (départ en stage).">
              Ordre de placement :
              {placementLevels.map((l) => (
                <button key={l} type="button" onClick={() => setPlaceLevel(l)}
                  className={`rounded-full px-2.5 py-0.5 text-[12.5px] font-semibold ${placeLevel === l ? 'bg-blue-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>
                  {l}{data.placementManual?.[l] ? ' ✎' : ''}
                </button>
              ))}
            </span>
          )}
          <span>Tri :</span>
          <select className="rounded-lg px-2 py-1 ring-1 ring-slate-300" value={sort?.key || ''} onChange={(e) => setSortKeep(e.target.value ? { key: e.target.value, dir: sort?.dir || 'asc' } : null)}>
            <option value="">aucun</option>
            {COLS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          {sort && (
            <>
              <button type="button" className={`rounded-lg px-2 py-1 ring-1 ${sort.dir === 'asc' ? 'bg-blue-900 text-white ring-blue-900' : 'ring-slate-300'}`} onClick={() => setSortKeep({ ...sort, dir: 'asc' })}>Croissant ▲</button>
              <button type="button" className={`rounded-lg px-2 py-1 ring-1 ${sort.dir === 'desc' ? 'bg-blue-900 text-white ring-blue-900' : 'ring-slate-300'}`} onClick={() => setSortKeep({ ...sort, dir: 'desc' })}>Décroissant ▼</button>
            </>
          )}
        </div>
        <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-[12px] text-slate-500 uppercase">
            <tr className="border-b border-black/5">
              {show('name') && Th({ k: "name",  label: "Enseignant" })}
              {show('state') && Th({ k: "state",  label: "Fiche" })}
              {show('status') && Th({ k: "status",  label: "Statut" })}
              {show('order') && Th({
                k: 'order', label: 'Ordre de placement', title: 'Ordre dans lequel les enseignants sont placés par la génération de l’emploi du temps (1 = choisit ses créneaux en premier). ↑ ↓ ou un clic sur le rang pour le modifier.',
                children: manualHere && <button type="button" disabled={action.busy} className="rounded px-1 text-[11px] font-semibold normal-case text-amber-800 hover:bg-amber-50" title="Revenir à l’ordre calculé automatiquement" onClick={() => saveOrder(null)}>auto</button>,
              })}
              {show('wishes') && Th({ k: "wishes",  label: "Vœux", right: true })}
              {show('assigned') && Th({ k: "assigned",  label: "Affecté / service", right: true })}
              {show('levels') && Th({ k: "levels",  label: "Niveaux",  title: "Niveaux de BUT où l’enseignant intervient d’après sa fiche de vœux" })}
              {show('invited') && Th({ k: "invited",  label: "Invité le" })}
              <th className="px-3 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-black/5">
            {shown.length === 0 && <tr><td colSpan={COLS.length + 1} className="px-4 py-6 text-center text-slate-500">Aucun enseignant.</td></tr>}
            {shown.map((t) => {
              const [label, tone] = STATE[t.state];
              const sv = service(t);
              return (
                <tr key={t.id} className="hover:bg-slate-50/60">
                  {show('name') && <td className="px-4 py-2.5 font-medium">{t.lastName} {t.firstName}</td>}
                  {show('state') && (
                    <td className="px-3 py-2.5">
                      <Badge tone={tone}>{label}</Badge>
                      {t.submittedAt && <p className="text-xs text-slate-500">{formatDate(t.submittedAt)}</p>}
                    </td>
                  )}
                  {show('status') && <td className="px-3 py-2.5 text-xs text-slate-600">{statusLabel[t.teacherStatus] || '—'}</td>}
                  {show('order') && <td className="px-3 py-2.5"><PlacementCell t={t} busy={action.busy} onMove={(d) => moveTeacher(t, d)} onSet={() => setRank(t)} /></td>}
                  {show('wishes') && <td className="px-3 py-2.5 text-right tabular-nums">{t.requestedEqTD ? fmtHours(t.requestedEqTD) : '—'}</td>}
                  {show('assigned') && (
                    <td className="px-3 py-2.5 text-right tabular-nums" title={sv.title}>
                      {sv.tone ? <Badge tone="red">{sv.text}</Badge> : sv.text}
                    </td>
                  )}
                  {show('levels') && <td className="px-3 py-2.5"><Levels t={t} /></td>}
                  {show('invited') && <td className="px-3 py-2.5 text-xs text-slate-600">{t.invitedAt ? formatDate(t.invitedAt) : <span className="text-red-700">jamais</span>}</td>}
                  <td className="px-3 py-2.5 text-right whitespace-nowrap">
                    {/* Actions en pictogrammes (libellé au survol et pour les lecteurs d'écran) */}
                    <Link to={`/admin/fiche/${t.id}`} className="inline-flex size-8 items-center justify-center rounded-full text-slate-500 hover:bg-blue-900/8 hover:text-blue-900 disabled:opacity-40"
                      title={t.state === 'not_started' ? 'Saisir la fiche de vœux' : 'Modifier la fiche de vœux'} aria-label={t.state === 'not_started' ? 'Saisir la fiche de vœux' : 'Modifier la fiche de vœux'}>
                      {t.state === 'not_started' ? <FilePen size={17} strokeWidth={1.75} aria-hidden="true" /> : <Pencil size={17} strokeWidth={1.75} aria-hidden="true" />}
                    </Link>
                    <a href={`/api/admin/excel/fiche.xlsx?teacherId=${t.id}`} className="inline-flex size-8 items-center justify-center rounded-full text-slate-500 hover:bg-blue-900/8 hover:text-blue-900 disabled:opacity-40" title="Fiche Excel pré-remplie" aria-label="Fiche Excel pré-remplie"><FileSpreadsheet size={17} strokeWidth={1.75} aria-hidden="true" /></a>
                    {!localOnly && <button type="button" className="inline-flex size-8 items-center justify-center rounded-full text-slate-500 hover:bg-blue-900/8 hover:text-blue-900 disabled:opacity-40" disabled={action.busy} onClick={() => copyLink(t)} title="Copier le lien de la fiche" aria-label="Copier le lien de la fiche"><Link2 size={17} strokeWidth={1.75} aria-hidden="true" /></button>}
                    <button type="button" className="inline-flex size-8 items-center justify-center rounded-full text-slate-500 hover:bg-blue-900/8 hover:text-blue-900 disabled:opacity-40" onClick={() => mailTo(t)} title="Écrire un e-mail" aria-label="Écrire un e-mail"><Mail size={17} strokeWidth={1.75} aria-hidden="true" /></button>
                    <button type="button" className="inline-flex size-8 items-center justify-center rounded-full text-slate-500 hover:bg-blue-900/8 hover:text-blue-900 disabled:opacity-40 hover:!bg-red-50 hover:!text-red-700" onClick={() => remove(t)} title="Supprimer l’enseignant" aria-label="Supprimer l’enseignant"><Trash2 size={17} strokeWidth={1.75} aria-hidden="true" /></button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </Card>}
      <p className="text-xs text-slate-500">Vœux et affecté en heures équivalent TD (1 h CM = 1,5 h TD). Un nouveau lien ne désactive pas ceux déjà envoyés.</p>
    </>
  );
}

function AddTeacher({ run, onDone, onExcel }) {
  const [f, setF] = useState({ lastName: '', firstName: '', email: '' });
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <Card className="p-4">
      <form className="grid gap-3 sm:grid-cols-[1fr_1fr_1.5fr_auto] sm:items-end"
        onSubmit={(e) => { e.preventDefault(); run(() => api('POST', '/api/admin/teachers', f), 'Enseignant ajouté.').then((r) => r && onDone(r)); }}>
        <Field label="Nom"><input className={inputClass(false)} value={f.lastName} onChange={set('lastName')} /></Field>
        <Field label="Prénom"><input className={inputClass(false)} value={f.firstName} onChange={set('firstName')} /></Field>
        <Field label="E-mail (envoi du lien)"><input type="email" className={inputClass(false)} value={f.email} onChange={set('email')} /></Field>
        <Button type="submit">Ajouter</Button>
      </form>
      <p className="mt-3 text-[13px] text-slate-600">
        Vous avez reçu sa fiche de vœux en Excel ?{' '}
        <button type="button" className="font-semibold text-blue-900" onClick={onExcel}>Ajoutez-le directement avec sa fiche</button> :
        nom, e-mail, vœux et disponibilités sont repris de la fiche.
      </p>
    </Card>
  );
}

function ImportTeachers({ run, onDone }) {
  const [text, setText] = useState('');
  const [report, setReport] = useState(null);
  const send = (body) => run(() => api('POST', '/api/admin/teachers/import', body), (r) => `${r.added} ajouté(s), ${r.updated} mis à jour.`)
    .then((r) => { if (r) { onDone(r); setText(''); setReport(r); } });
  const pickFile = async (file) => { if (file) send({ file: await readB64(file), filename: file.name }); };
  return (
    <Card className="space-y-3 p-4">
      <Field label="Collez la liste (depuis Excel ou un CSV)"
        hint="Une ligne par enseignant, avec la ligne d’en-tête : NOM, Prénom, Mail, Tél., Statut (dans n’importe quel ordre ; Tél. et Statut facultatifs). Une case vide est sautée : ce qui est déjà connu est gardé. Un enseignant déjà connu (même e-mail, ou même nom et prénom) est mis à jour. Statuts reconnus : MCF, PR, PRAG, PRCE, ESAS, ATER, doctorant, vacataire, contractuel, CDD, MAST…">
        <textarea rows={6} className={`${inputClass(false)} font-mono`} value={text} onChange={(e) => setText(e.target.value)}
          placeholder={'NOM\tPrénom\tMail\tTél.\tStatut\nDUPONT\tMarie\tmarie.dupont@univ.fr\t06 12 34 56 78\tMCF'} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={!text.trim()} onClick={() => send({ text })}>Importer</Button>
        <label className="inline-flex cursor-pointer items-center rounded-lg px-3 py-1.5 text-sm font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50">
          ou choisir le fichier (.xlsx, .csv)…
          <input type="file" accept=".xlsx,.csv,.txt" className="sr-only" onChange={(e) => { pickFile(e.target.files[0]); e.target.value = ''; }} />
        </label>
      </div>
      {report && (report.errors.length > 0 || report.warnings.length > 0) && (
        <div className="space-y-2 rounded-xl bg-slate-50 p-3 text-sm">
          {report.errors.length > 0 && (
            <div>
              <div className="font-medium text-red-800">Non importés ({report.errors.length})</div>
              <ul className="list-disc space-y-0.5 pl-5 text-red-700">{report.errors.map((m, k) => <li key={k}>{m}</li>)}</ul>
            </div>
          )}
          {report.warnings.length > 0 && (
            <div>
              <div className="font-medium text-amber-900">Importés, à vérifier ({report.warnings.length})</div>
              <ul className="list-disc space-y-0.5 pl-5 text-amber-800">{report.warnings.map((m, k) => <li key={k}>{m}</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

const readB64 = (file) => new Promise((ok, ko) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1]);
  r.onerror = ko;
  r.readAsDataURL(file);
});

/** Fiches de vœux au format Excel : modèle à envoyer, import des fiches reçues (aperçu puis enregistrement). */
/** Réglages de la fiche du département : semestres demandés (ex. S2 et S4 quand le S6 a déjà été demandé) et destinataires. */
function FicheOptions() {
  const [o, setO] = useLoad('/api/admin/excel/options');
  const [msg, setMsg] = useState(null);
  if (!o) return null;
  const save = async (next) => {
    setMsg(null);
    try {
      setO(await api('PUT', '/api/admin/excel/options', { semesters: next.semesters, contact: next.contact }));
      setMsg({ tone: 'success', text: 'Enregistré.' });
    } catch (e) {
      setMsg({ tone: 'error', text: errorMessage(e) });
    }
  };
  const toggle = (k) => {
    const semesters = o.semesters.includes(k) ? o.semesters.filter((x) => x !== k) : [...o.semesters, k].sort((a, b) => a.localeCompare(b, 'fr', { numeric: true }));
    save({ ...o, semesters });
  };
  return (
    <div className="space-y-2 rounded-xl bg-slate-50 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-medium">Semestres demandés dans la fiche :</span>
        {o.active.map((k) => (
          <label key={k} className="inline-flex items-center gap-1.5">
            <input type="checkbox" checked={o.semesters.includes(k)} onChange={() => toggle(k)} /> {k}
          </label>
        ))}
      </div>
      <label className="flex flex-wrap items-center gap-2">
        <span className="font-medium">À renvoyer à :</span>
        <input className={`${inputClass(false)} min-w-[16rem] flex-1`} defaultValue={o.contact} placeholder="adresses de l’équipe programme"
          onBlur={(e) => e.target.value.trim() !== o.contact && save({ ...o, contact: e.target.value })} />
      </label>
      <p className="text-slate-600">
        Date limite écrite sur la fiche : {o.closesAt ? formatDate(o.closesAt) : '—'} (« Date limite de réponse », réglable dans Organisation › Calendrier).
      </p>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
    </div>
  );
}

function ExcelFiches({ teachers, onDone }) {
  const [items, setItems] = useState([]); // { file, b64, result, teacherId, error, busy }
  const set = (i, patch) => setItems((xs) => xs.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const preview = async (file, b64, teacherId) => {
    try {
      return { result: await api('POST', '/api/admin/excel/import', { file: b64, filename: file.name, teacherId }), error: null };
    } catch (e) {
      return { result: null, error: errorMessage(e) };
    }
  };
  const pick = async (files) => {
    const list = [];
    for (const file of files) {
      const b64 = await readB64(file);
      list.push({ file, b64, ...(await preview(file, b64)) });
    }
    setItems(list);
  };
  const choose = async (i, teacherId) => {
    const it = items[i];
    set(i, { teacherId, ...(await preview(it.file, it.b64, teacherId)) });
  };
  /** Enseignant absent de la liste : il est créé avec le nom et l'e-mail de la fiche, et sa fiche importée, en une fois. */
  const createAndImport = async (i) => {
    const it = items[i];
    const f = { ...it.result.found, ...(it.edit || {}) };
    set(i, { busy: true, error: null });
    try {
      const r = await api('POST', '/api/admin/excel/import', {
        file: it.b64, filename: it.file.name, confirm: true, createTeacher: true, lastName: f.lastName, firstName: f.firstName, email: f.email, phone: f.phone,
      });
      set(i, { result: r, busy: false });
      onDone(r);
    } catch (e) {
      set(i, { busy: false, error: errorMessage(e) });
    }
  };
  const save = async (i) => {
    const it = items[i];
    set(i, { busy: true });
    try {
      const r = await api('POST', '/api/admin/excel/import', { file: it.b64, filename: it.file.name, teacherId: it.result.teacher.id, confirm: true });
      set(i, { result: r, busy: false });
      onDone(r);
    } catch (e) {
      set(i, { error: errorMessage(e), busy: false });
    }
  };
  return (
    <Card className="space-y-4 p-4">
      <div>
        <h3 className="font-semibold">Fiches de vœux Excel</h3>
        <p className="text-sm text-slate-600">
          Importez les fiches reçues par e-mail : le modèle de l&apos;application <strong>ou la fiche Excel du département</strong>
          (« FICHE DE VŒUX », grille des disponibilités coloriée en rouge / vert). Si l&apos;enseignant n&apos;est pas encore dans la liste,
          il est créé avec le nom et l&apos;e-mail de sa fiche, en même temps. Elle remplit automatiquement sa fiche dans le logiciel, que vous pouvez ensuite relire et corriger.
          La fiche téléchargée est le modèle du logiciel (plusieurs onglets, listes de choix) ; depuis la liste, « Excel » la télécharge déjà pré-remplie au nom de l&apos;enseignant. L&apos;import lit aussi la fiche du département (un onglet).
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <a href="/api/admin/excel/fiche.xlsx" className="inline-flex items-center rounded-lg bg-blue-900 px-3 py-1.5 text-sm font-medium text-white hover:opacity-90">Télécharger la fiche vierge</a>
      </div>
      <details className="rounded-xl bg-slate-50 p-3 text-sm">
        <summary className="cursor-pointer font-medium text-slate-700">Fiche du département (un seul onglet)</summary>
        <div className="mt-3 space-y-3">
          <FicheOptions />
          <a href="/api/admin/excel/fiche.xlsx?format=departement" className="inline-flex items-center rounded-lg px-3 py-1.5 text-sm font-medium text-blue-900 ring-1 ring-blue-900/30 hover:bg-blue-900/8">Télécharger la fiche du département</a>
        </div>
      </details>
      <div className="flex flex-wrap gap-2">
        <label className="inline-flex cursor-pointer items-center rounded-lg px-3 py-1.5 text-sm font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50">
          Importer des fiches remplies…
          <input type="file" multiple accept=".xlsx" className="sr-only" onChange={(e) => { pick([...e.target.files]); e.target.value = ''; }} />
        </label>
      </div>
      {items.map((it, i) => (
        <div key={i} className="space-y-2 rounded-xl bg-slate-50 p-3 text-sm">
          <div className="font-medium">{it.file.name}</div>
          {it.error && <Alert tone="error">{it.error}</Alert>}
          {it.result && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span>Enseignant :</span>
                <select className={`${inputClass(!it.result.teacher)} max-w-xs`} value={it.result.teacher?.id || ''} onChange={(e) => choose(i, Number(e.target.value) || undefined)} disabled={it.result.saved}>
                  <option value="">— à choisir (fichier : {[it.result.found.lastName, it.result.found.firstName].filter(Boolean).join(' ') || 'nom absent'}) —</option>
                  {teachers.map((t) => <option key={t.id} value={t.id}>{t.lastName} {t.firstName}</option>)}
                </select>
                {it.result.teacher?.state === 'submitted' && !it.result.saved && <Badge tone="amber">a déjà envoyé une fiche en ligne : elle sera remplacée</Badge>}
              </div>
              <div className="text-slate-600">
                {it.result.wishes} ressource(s), {it.result.interventions} intervention(s), {it.result.slots} créneau(x) de disponibilité renseigné(s).
              </div>
              <div className="text-slate-600">
                Téléphone : {it.result.found.phone || <em>absent de la fiche — celui déjà connu est gardé</em>}
                {' · '}Statut : {it.result.found.status || <em>absent de la fiche — celui déjà connu est gardé</em>}
              </div>
              {!it.result.teacher && !it.result.saved && (() => {
                const f = { ...it.result.found, ...(it.edit || {}) };
                const field = (k, label, type = 'text') => (
                  <Field label={label}>
                    <input type={type} className={inputClass(false)} value={f[k] || ''} onChange={(e) => set(i, { edit: { ...(it.edit || {}), [k]: e.target.value } })} />
                  </Field>
                );
                return (
                  <div className="space-y-2 rounded-lg bg-white p-3 ring-1 ring-blue-200">
                    <p className="font-medium">Nouvel enseignant ? Vérifiez ce qui a été lu dans la fiche :</p>
                    <div className="grid gap-2 sm:grid-cols-3">{field('lastName', 'Nom')}{field('firstName', 'Prénom')}{field('email', 'E-mail', 'email')}{field('phone', 'Téléphone (facultatif)', 'tel')}</div>
                    <Button size="sm" disabled={it.busy || !f.lastName || !/@/.test(f.email || '')} onClick={() => createAndImport(i)}>
                      Créer l’enseignant et importer sa fiche
                    </Button>
                  </div>
                );
              })()}
              {it.result.issues.length > 0 && (
                <div>
                  <div className="font-medium text-amber-900">À vérifier dans le fichier</div>
                  <ul className="list-disc space-y-0.5 pl-5 text-amber-800">{it.result.issues.slice(0, 12).map((m, k) => <li key={k}>{m}</li>)}</ul>
                </div>
              )}
              {it.result.errors.length > 0 && (
                <div>
                  <div className="font-medium text-slate-700">Fiche incomplète — elle sera importée en brouillon, à compléter ensuite :</div>
                  <ul className="list-disc space-y-0.5 pl-5 text-slate-600">{it.result.errors.slice(0, 8).map((m, k) => <li key={k}>{m}</li>)}</ul>
                </div>
              )}
              {it.result.saved ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="green">Importée en brouillon</Badge>
                  <Link to={`/admin/fiche/${it.result.teacher.id}`} className="font-semibold text-blue-700">Relire et valider la fiche →</Link>
                </div>
              ) : (
                <Button size="sm" disabled={!it.result.teacher || it.busy} onClick={() => save(i)}>Importer cette fiche</Button>
              )}
            </>
          )}
        </div>
      ))}
    </Card>
  );
}
