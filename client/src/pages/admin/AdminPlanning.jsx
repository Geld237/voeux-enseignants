/**
 * Onglet « Emploi du temps » : proposition de placement par niveau, vue semaine, séances à placer,
 * déplacements à la main et export Hyperplanning.
 */
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage, REMOTE_CHANGE } from '../../api.js';
import { Alert, Button, Card, Chip, Segmented, Select } from '../../components/ui.jsx';
import { Feedback, Loading, PageTitle, Stat, useAction, useIsPhone } from './common.jsx';

const TYPE_STYLE = {
  CM: 'bg-[#007aff]/12 text-[#004a99] ring-[#007aff]/30',
  TD: 'bg-[#34c759]/14 text-[#1a6b31] ring-[#34c759]/35',
  TP: 'bg-[#ff9500]/14 text-[#8a4b00] ring-[#ff9500]/35',
};
const fmtH = (h) => `${String(Math.round(h * 100) / 100).replace('.', ',')} h`;
const fmtMonday = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });

export default function AdminPlanning() {
  const [level, setLevel] = useState(null);
  const [week, setWeek] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [action, run, clear] = useAction();
  const [selected, setSelected] = useState(null); // séance sélectionnée (à déplacer)
  const [adding, setAdding] = useState(null); // affectation incomplète à placer
  const [unplaced, setUnplaced] = useState(null);
  const [warnings, setWarnings] = useState([]);
  const [conflict, setConflict] = useState(null); // { messages, retry }
  const phone = useIsPhone();
  const [day, setDay] = useState('MON');
  const gridRef = useRef(null);

  const load = (lvl = level, wk = week) => {
    const q = new URLSearchParams();
    if (lvl) q.set('level', lvl);
    if (wk) q.set('week', wk);
    return api('GET', `/api/admin/planning?${q}`)
      .then((d) => { setData(d); setLevel(d.level); setWeek(d.week); setError(null); })
      .catch((e) => setError(errorMessage(e)));
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Un collègue a modifié le planning : on recharge la semaine affichée.
  const levelRef = useRef(null);
  levelRef.current = { level, week };
  useEffect(() => {
    const on = () => load(levelRef.current.level, levelRef.current.week);
    window.addEventListener(REMOTE_CHANGE, on);
    return () => window.removeEventListener(REMOTE_CHANGE, on);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return <Loading error={error} />;

  const generate = () => {
    if (data.total && !window.confirm(`Recalculer la proposition pour ${data.level} ?\n\nLes séances non verrouillées seront replacées. Les séances verrouillées (🔒) et celles déplacées à la main sont conservées.`)) return;
    run(() => api('POST', '/api/admin/planning/generate', { level: data.level }), (r) => `${fmtH(r.placedHours)} placées.${r.unplaced.length ? ` ${r.unplaced.length} enseignement(s) incomplet(s) : voir la liste « À placer ».` : ' Tout est placé.'}`)
      .then((r) => { if (r) { setUnplaced(r.unplaced); setWarnings(r.warnings); load(data.level, null); } });
  };

  // Déplacement / ajout avec gestion des conflits (on peut forcer)
  const send = async (fn, label) => {
    try {
      await fn(false);
      setConflict(null);
      clear();
      await load();
    } catch (e) {
      if (e.status === 409 && e.body?.error === 'stale') { setSelected(null); await load(); run(() => Promise.reject(e)); return; }
      if (e.status === 409 && e.body?.conflicts) setConflict({ messages: e.body.conflicts, retry: async () => { await fn(true); setConflict(null); load(); }, label });
      else run(() => Promise.reject(e));
    }
  };
  const dropOn = (day, slot) => {
    if (selected) {
      const s = selected;
      setSelected(null);
      send((force) => api('PUT', `/api/admin/planning/sessions/${s.id}`, { week: data.week, day, slot, force, from: { week: s.week, day: s.day, slot: s.slot } }), 'Déplacer quand même');
    } else if (adding) {
      const a = adding;
      setAdding(null);
      send((force) => api('POST', '/api/admin/planning/sessions', { assignmentId: a.assignmentId, week: data.week, day, slot, force }), 'Placer quand même');
    }
  };
  const byCell = new Map();
  for (const s of data.sessions) {
    const k = `${s.day}|${s.slot}`;
    if (!byCell.has(k)) byCell.set(k, []);
    byCell.get(k).push(s);
  }
  const wIdx = data.weeks.findIndex((w) => w.week === data.week);
  const goWeek = (w) => { setSelected(null); load(data.level, w); };

  return (
    <>
      <PageTitle title="Emploi du temps"
        actions={<a href={`/api/admin/planning/hyperplanning.csv?level=${data.level}`} className="inline-flex items-center rounded-lg px-2.5 py-1.5 text-sm font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50">Export Hyperplanning ({data.level})</a>}>
        Le logiciel propose un placement à partir du tableau de répartition et des fiches de vœux (disponibilités, rythme, semaines,
        salles). Générez niveau par niveau, puis ajustez à la main : cliquez sur une séance puis sur un créneau pour la déplacer.
      </PageTitle>

      <div className="flex flex-wrap items-center gap-3">
        <Segmented name="Niveau" value={data.level} onChange={(l) => { setUnplaced(null); setWarnings([]); setSelected(null); setAdding(null); clear(); load(l, null); }}
          options={data.levels.map((l) => ({ value: l.level, label: `${l.level} · ${l.key}` }))} />
        <Button onClick={generate} disabled={action.busy || !data.assignments}>{data.total ? 'Recalculer la proposition' : 'Générer la proposition'}</Button>
        <Button variant="secondary" disabled={action.busy}
          onClick={() => window.confirm('Générer tous les niveaux (BUT1, BUT2, BUT3) d’un coup ?\n\nLes séances non verrouillées de tous les niveaux seront replacées ; les séances verrouillées sont conservées.') &&
            run(() => api('POST', '/api/admin/planning/generate', { level: 'all' }), (r) => `${fmtH(r.placedHours)} placées : ${Object.entries(r.byLevel).map(([k, v]) => `${k}${v.unplaced ? ` (${v.unplaced} incomplet·s)` : ''}`).join(' · ')}.`)
              .then((r) => { if (r) { setUnplaced(r.unplaced); setWarnings(r.warnings); load(data.level, null); } })}>
          Générer tous les niveaux
        </Button>
        {data.total > 0 && (
          <Button variant="danger" size="sm" disabled={action.busy}
            onClick={() => window.confirm(`Effacer toutes les séances de ${data.level}, y compris les verrouillées ?`) &&
              run(() => api('POST', '/api/admin/planning/clear', { level: data.level }), 'Emploi du temps du niveau effacé.').then(() => load(data.level, null))}>
            Tout effacer
          </Button>
        )}
      </div>

      {!data.assignments && (
        <Alert tone="info" title="Rien à placer pour ce niveau">
          Remplissez d&apos;abord le tableau de répartition ({data.semester}) : chaque ligne affectée (enseignant + heures) devient des séances à placer.
        </Alert>
      )}
      {!data.start && <Alert tone="info">Date de début de {data.semester} non renseignée (onglet Calendrier) : toutes les semaines de cours sont utilisées.</Alert>}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Enseignements" value={data.assignments} />
        <Stat label="Heures placées" value={fmtH(data.hoursPlaced)} tone="green" />
        <Stat label="Enseignements incomplets" value={data.missing.length} tone={data.missing.length ? 'amber' : 'slate'} />
        <Stat label="Semaines de cours" value={data.weeks.length} />
      </div>

      <Feedback state={action} onClose={clear} />
      {warnings.length > 0 && (
        <Alert tone="warning" title="Points à vérifier">
          <ul className="list-disc pl-5">{warnings.slice(0, 15).map((m) => <li key={m}>{m}</li>)}</ul>
          {warnings.length > 15 && <p>… et {warnings.length - 15} autre(s).</p>}
        </Alert>
      )}
      {data.outside > 0 && (
        <Alert tone="warning">{data.outside} séance(s) tombent sur des semaines qui ne sont plus des semaines de cours de {data.level} (calendrier modifié). Recalculez la proposition ou effacez-les.</Alert>
      )}
      {conflict && (
        <Alert tone="warning" title="Ce créneau pose problème">
          <ul className="list-disc pl-5">{conflict.messages.map((m) => <li key={m}>{m}</li>)}</ul>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => conflict.retry().catch((e) => run(() => Promise.reject(e)))}>{conflict.label}</Button>
            <Button size="sm" variant="ghost" onClick={() => setConflict(null)}>Annuler</Button>
          </div>
        </Alert>
      )}

      {data.weeks.length > 0 && (
        <Card className="space-y-3 p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" disabled={wIdx <= 0} onClick={() => goWeek(data.weeks[wIdx - 1].week)} aria-label="Semaine précédente">‹</Button>
            <Select className="max-w-56" value={String(data.week)} onChange={(v) => goWeek(Number(v))}
              options={data.weeks.map((w) => ({ value: String(w.week), label: `Sem. ${w.week} · ${fmtMonday(w.monday)} (${w.count})` }))} />
            <Button size="sm" variant="secondary" disabled={wIdx >= data.weeks.length - 1} onClick={() => goWeek(data.weeks[wIdx + 1].week)} aria-label="Semaine suivante">›</Button>
            {(selected || adding) && (
              <span className="rounded-full bg-blue-50 px-3 py-1 text-sm text-blue-900">
                {selected ? `Déplacer ${selected.code} ${selected.type} ${selected.group}` : `Placer ${adding.code} ${adding.type} ${adding.group}`} : cliquez sur un créneau
                <button type="button" className="ml-2 font-semibold" onClick={() => { setSelected(null); setAdding(null); }}>Annuler</button>
              </span>
            )}
          </div>
          {phone && (
            <Segmented name="Jour" value={day} onChange={setDay} options={data.days.map((d) => ({ value: d.key, label: d.short || d.label.slice(0, 3) }))} />
          )}
          <div className="overflow-x-auto" ref={gridRef}>
            <table className={`w-full table-fixed ${phone ? '' : 'min-w-[760px]'} border-separate border-spacing-1 text-xs`}>
              <thead>
                <tr>
                  <th className="w-20" />
                  {data.days.filter((d) => !phone || d.key === day).map((d) => <th key={d.key} className="py-1 text-[13px] font-semibold text-slate-600">{d.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {data.slots.map((s) => (
                  <tr key={s}>
                    <th className="align-top pt-1.5 text-right font-medium text-slate-500">{s.replace('-', ' ')}</th>
                    {data.days.filter((d) => !phone || d.key === day).map((d) => {
                      const items = byCell.get(`${d.key}|${s}`) || [];
                      const target = selected || adding;
                      return (
                        <td key={d.key} onClick={() => target && dropOn(d.key, s)}
                          className={`h-16 rounded-lg align-top ${target ? 'cursor-pointer bg-blue-50/60 hover:bg-blue-100' : 'bg-slate-50'}`}>
                          <div className="space-y-1 p-0.5">
                            {items.map((x) => (
                              <button key={x.id} type="button"
                                onClick={(e) => { e.stopPropagation(); setAdding(null); setSelected(selected?.id === x.id ? null : x); }}
                                className={`block w-full rounded-md px-1.5 py-1 text-left ring-1 ${x.conflicts.length ? 'bg-red-50 text-red-900 ring-red-400' : TYPE_STYLE[x.type]} ${selected?.id === x.id ? 'outline-2 outline-blue-600' : ''}`}
                                title={`${x.code} ${x.title}\n${x.teacher}\n${x.room || 'sans salle'}${x.conflicts.length ? `\n⚠ ${x.conflicts.join('\n⚠ ')}` : ''}`}>
                                <div className="truncate font-semibold">{x.conflicts.length ? '⚠ ' : ''}{x.locked ? '🔒 ' : ''}{x.code} · {x.type}</div>
                                <div className="truncate">{x.group} · {x.teacher}</div>
                                <div className="truncate opacity-80">{x.room || 'sans salle'}</div>
                              </button>
                            ))}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {selected && <SessionPanel s={selected} rooms={data.rooms} days={data.days} onClose={() => setSelected(null)}
            onChange={(body, label) => send((force) => api('PUT', `/api/admin/planning/sessions/${selected.id}`, { ...body, force }), label).then(() => setSelected(null))}
            onDelete={() => run(() => api('DELETE', `/api/admin/planning/sessions/${selected.id}`), 'Séance supprimée.').then(() => { setSelected(null); load(); })} />}
        </Card>
      )}

      {data.missing.length > 0 && (
        <Card className="space-y-2 p-4">
          <h3 className="font-semibold">À placer ({data.missing.length})</h3>
          <p className="text-sm text-slate-600">Heures pas encore placées (pas de créneau trouvé, ou séances supprimées). Choisissez « Placer », puis cliquez sur un créneau de la semaine affichée.</p>
          <ul className="divide-y divide-slate-100 text-sm">
            {data.missing.map((m) => {
              const why = unplaced?.find((u) => u.assignmentId === m.assignmentId)?.reason;
              return (
                <li key={m.assignmentId} className="flex flex-wrap items-center gap-2 py-2">
                  <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ring-1 ${TYPE_STYLE[m.type]}`}>{m.type}</span>
                  <span className="font-medium">{m.code}</span>
                  <span className="text-slate-600">{m.group} · {m.teacher}</span>
                  <span className="text-amber-800">{fmtH(m.planned - m.placed)} à placer sur {fmtH(m.planned)}</span>
                  {why && <span className="w-full text-xs text-slate-500">{why}</span>}
                  <Button size="sm" variant="secondary" className="ml-auto" onClick={() => { setSelected(null); setAdding(m); gridRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }}>Placer</Button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <ExportSettings level={data.level} />
    </>
  );
}

function SessionPanel({ s, rooms, days, onClose, onChange, onDelete }) {
  const dayLabel = days.find((d) => d.key === s.day)?.label || s.day;
  // Feuille fixée en bas de l'écran : visible sans faire défiler, sur ordinateur comme sur téléphone.
  return (
    <div className="fixed inset-x-0 bottom-0 z-50 flex flex-wrap items-center gap-2 border-t border-slate-200 bg-white/95 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-sm shadow-[0_-8px_24px_rgb(0_0_0/0.08)] backdrop-blur md:left-auto md:right-4 md:bottom-4 md:max-w-2xl md:rounded-2xl md:border">
      <div className="min-w-0 grow">
        <div className="font-semibold">{s.code} — {s.title}</div>
        <div className="text-slate-600">{s.type} · {s.group} · {s.teacher} · {dayLabel} {s.slot.replace('-', ' – ')}</div>
        {s.conflicts.length > 0 && <ul className="mt-1 list-disc pl-5 text-red-800">{s.conflicts.map((m) => <li key={m}>{m}</li>)}</ul>}
      </div>
      <Select className="max-w-44" value={s.room || ''} onChange={(v) => onChange({ room: v || null }, 'Changer de salle quand même')}
        options={[{ value: '', label: 'Sans salle' }, ...rooms.map((r) => ({ value: r, label: r }))]} />
      <Button size="sm" variant="secondary" onClick={() => onChange({ locked: !s.locked })}>{s.locked ? 'Déverrouiller' : 'Verrouiller'}</Button>
      <Button size="sm" variant="ghost" onClick={() => window.confirm('Supprimer cette séance ?') && onDelete()}>Supprimer</Button>
      <Button size="sm" variant="ghost" onClick={onClose}>Fermer</Button>
    </div>
  );
}

/** Colonnes de l'export Hyperplanning (ordre, séparateur, une ligne par cours ou par séance). */
function ExportSettings({ level }) {
  const [data, setData] = useState(null);
  const [action, run, clear] = useAction();
  const [dirty, setDirty] = useState(false);
  useEffect(() => { api('GET', '/api/admin/planning/export-config').then(setData).catch(() => {}); }, []);
  if (!data) return null;
  const cfg = data.config;
  const set = (patch) => { setDirty(true); setData((d) => ({ ...d, config: { ...d.config, ...patch } })); };
  const sepKey = { ';': 'semicolon', ',': 'comma', '\t': 'tab' };
  const url = (lvl) => `/api/admin/planning/hyperplanning.csv?level=${lvl}&columns=${cfg.columns.join(',')}&sep=${sepKey[cfg.separator]}&perSession=${cfg.perSession ? 1 : 0}`;
  const label = Object.fromEntries(data.columns.map((c) => [c.key, c.label]));
  const move = (i, dir) => {
    const cols = [...cfg.columns];
    [cols[i], cols[i + dir]] = [cols[i + dir], cols[i]];
    set({ columns: cols });
  };
  return (
    <Card className="space-y-3 p-4">
      <div>
        <h3 className="font-semibold">Export Hyperplanning</h3>
        <p className="text-sm text-slate-600">
          Fichier CSV à importer dans Hyperplanning (Fichier › Imports/Exports › Importer un fichier texte). Choisissez les colonnes et leur ordre
          pour qu&apos;elles correspondent à votre modèle d&apos;import ; par défaut, une ligne par cours régulier avec la liste de ses semaines.
        </p>
      </div>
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
        <Segmented name="Séparateur" value={cfg.separator} onChange={(v) => set({ separator: v })}
          options={[{ value: ';', label: 'Point-virgule' }, { value: ',', label: 'Virgule' }, { value: '\t', label: 'Tabulation' }]} />
        <Segmented name="Lignes" value={cfg.perSession} onChange={(v) => set({ perSession: v })}
          options={[{ value: false, label: 'Une ligne par cours' }, { value: true, label: 'Une ligne par séance' }]} />
      </div>
      <Feedback state={action} onClose={clear} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={action.busy || !cfg.columns.length}
          onClick={() => run(() => api('PUT', '/api/admin/planning/export-config', cfg), 'Format d’export enregistré.').then((r) => r && setDirty(false))}>Enregistrer le format</Button>
        {dirty && <span className="self-center text-xs text-amber-800">Format modifié, pas encore enregistré (le téléchargement l&apos;utilise déjà)</span>}
        <a href={url(level)} className="inline-flex items-center rounded-lg px-2.5 py-1.5 text-sm font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50">Télécharger ({level})</a>
        <a href={url('all')} className="inline-flex items-center rounded-lg px-2.5 py-1.5 text-sm font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50">Télécharger (tous niveaux)</a>
      </div>
    </Card>
  );
}
