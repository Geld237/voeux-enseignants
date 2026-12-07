/**
 * Onglet « Emploi du temps » : proposition de placement par niveau, puis ajustements à la main
 * sur une grille au quart d'heure (15 minutes).
 *  - glisser une séance pour la déplacer (autre jour, autre horaire) ;
 *  - tirer son bord haut ou bas pour l'allonger ou la raccourcir ;
 *  - clic droit : verrouiller, changer de salle, durée, reproduire sur les autres semaines, supprimer… ;
 *  - enseignements incomplets : suggestions de créneaux en un clic ;
 *  - décompte des heures par enseignant, mis à jour à chaque modification ;
 *  - toute modification qui enfreint une règle (pauses de l'enseignant ou des étudiants, une séance par semaine,
 *    disponibilités, salle…) est signalée avant d'être faite.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage, REMOTE_CHANGE } from '../../api.js';
import { Alert, Button, Card, Chip, Segmented, Select } from '../../components/ui.jsx';
import { Feedback, Loading, PageTitle, Stat, useAction, useIsPhone } from './common.jsx';

const TYPE_STYLE = {
  CM: { box: 'bg-[#e8f1ff] border-[#0a66d6] text-[#0b3d7a]', dot: 'bg-[#0a66d6]' },
  TD: { box: 'bg-[#e7f6ec] border-[#1f9d55] text-[#14532d]', dot: 'bg-[#1f9d55]' },
  TP: { box: 'bg-[#fff2e0] border-[#d97706] text-[#7c3d03]', dot: 'bg-[#d97706]' },
  EVAL: { box: 'bg-[#f3e8ff] border-[#7e22ce] text-[#4c1d95]', dot: 'bg-[#7e22ce]' },
};
const styleOf = (s) => (s.kind === 'eval' ? TYPE_STYLE.EVAL : TYPE_STYLE[s.type] || TYPE_STYLE.TD);
const STEP = 15; // minutes : grille au quart d'heure (10h15, 17h15…)
const ROW = 11; // pixels pour 15 minutes
const fmtH = (h) => `${String(Math.round(h * 100) / 100).replace('.', ',')} h`;
const fmtMonday = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}h${String(m % 60).padStart(2, '0')}`;
const span = (slot) => ({ start: toMin(slot.slice(0, 5)), end: toMin(slot.slice(6, 11)) });
const slotOf = (start, end) => `${hhmm(start).replace('h', ':')}-${hhmm(end).replace('h', ':')}`;

/** Répartit les séances qui se chevauchent sur des colonnes côte à côte. */
function lanes(items) {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const out = new Map();
  let cluster = [];
  let clusterEnd = -1;
  const flush = () => {
    const cols = [];
    for (const it of cluster) {
      let c = cols.findIndex((end) => end <= it.start);
      if (c < 0) { c = cols.length; cols.push(0); }
      cols[c] = it.end;
      out.set(it.id, { lane: c });
    }
    for (const it of cluster) out.get(it.id).lanes = cols.length;
    cluster = [];
  };
  for (const it of sorted) {
    if (cluster.length && it.start >= clusterEnd) flush();
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.end);
  }
  flush();
  return out;
}

export default function AdminPlanning() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [action, run, clear] = useAction();
  const [selected, setSelected] = useState(null);
  const [adding, setAdding] = useState(null); // enseignement incomplet à placer (clic sur la grille)
  const [unplaced, setUnplaced] = useState(null);
  const [warnings, setWarnings] = useState([]);
  const [conflict, setConflict] = useState(null); // { messages, retry, label }
  const [menu, setMenu] = useState(null); // menu contextuel { x, y, session?, day?, start? }
  const [filter, setFilter] = useState(''); // « t:12 » enseignant, « g:TD1 » groupe
  const [suggest, setSuggest] = useState(null); // { item, list }
  const [undo, setUndo] = useState([]); // modifications annulables (dernière en tête)
  const phone = useIsPhone();
  const [day, setDay] = useState('MON');
  const gridRef = useRef(null);
  const where = useRef({ level: null, week: null, room: null });

  const load = useCallback((lvl = where.current.level, wk = where.current.week, room = where.current.room) => {
    const q = new URLSearchParams();
    if (lvl) q.set('level', lvl);
    if (wk) q.set('week', wk);
    if (room) q.set('room', room);
    return api('GET', `/api/admin/planning?${q}`)
      .then((d) => { where.current = { level: d.level, week: d.week, room: d.room?.name || null }; setData(d); setError(null); })
      .catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const on = () => load();
    window.addEventListener(REMOTE_CHANGE, on);
    return () => window.removeEventListener(REMOTE_CHANGE, on);
  }, [load]);
  useEffect(() => {
    const close = () => setMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    return () => { window.removeEventListener('click', close); window.removeEventListener('scroll', close, true); };
  }, []);
  useEffect(() => { if (window.location.hash === '#export') document.getElementById('export')?.scrollIntoView(); }, [data?.level]);
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
        e.preventDefault();
        document.getElementById('undo-btn')?.click();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!data) return <Loading error={error} />;

  /** Envoie une modification ; en cas de règle enfreinte, propose de la faire quand même. */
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
  const update = (s, body, label = 'Faire quand même') =>
    send(async (force) => {
      await api('PUT', `/api/admin/planning/sessions/${s.id}`, { ...body, force, from: { week: s.week, day: s.day, slot: s.slot } });
      // mémorisé pour « Annuler » (Ctrl+Z)
      setUndo((u) => [{ id: s.id, before: { week: s.week, day: s.day, slot: s.slot, room: s.room ?? null, locked: s.locked }, after: { week: body.week ?? s.week, day: body.day ?? s.day, slot: body.slot ?? s.slot } }, ...u].slice(0, 30));
    }, label);
  const undoLast = async () => {
    const [last, ...rest] = undo;
    if (!last) return;
    setUndo(rest);
    try {
      await api('PUT', `/api/admin/planning/sessions/${last.id}`, { ...last.before, force: true, from: last.after });
      clear();
      await load();
    } catch (e) {
      run(() => Promise.reject(e));
    }
  };
  const create = (item, dayKey, slot, room = data.room?.name || null) =>
    send((force) => api('POST', '/api/admin/planning/sessions', { assignmentId: item.assignmentId, week: data.week, day: dayKey, slot, room, force }), 'Placer quand même');

  const generate = (lvl) => {
    const all = lvl === 'all';
    if (!window.confirm(all ? 'Générer tous les niveaux d’un coup ?\n\nLes séances non verrouillées seront replacées ; les séances verrouillées sont conservées.'
      : `${data.total ? 'Recalculer' : 'Générer'} la proposition pour ${data.level} ?\n\nLes séances non verrouillées seront replacées ; les séances verrouillées (🔒) sont conservées.`)) return;
    run(() => api('POST', '/api/admin/planning/generate', { level: lvl }), (r) => `${fmtH(r.placedHours)} placées${r.evals ? `, ${r.evals} évaluation(s)` : ''}.${r.unplaced.length ? ` ${r.unplaced.length} enseignement(s) incomplet(s) : voir « À placer ».` : ' Tout est placé.'}`)
      .then((r) => { if (r) { setUnplaced(r.unplaced); setWarnings(r.warnings); load(data.level, null); } });
  };

  const days = data.days.filter((d) => !phone || d.key === day);
  const { open, last } = data.grid;
  const top = open;
  const bottom = Math.max(last, 19 * 60);
  const rows = (bottom - top) / STEP;
  const items = data.sessions.map((s) => ({ ...s, ...span(s.slot) }));
  const matches = (s) => !filter || (filter.startsWith('t:') ? String(s.teacherId) === filter.slice(2) : s.group === filter.slice(2));
  const wIdx = data.weeks.findIndex((w) => w.week === data.week);
  const goWeek = (w) => { setSelected(null); setSuggest(null); load(data.level, w); };
  const teacherOptions = [...new Map(data.tally.teachers.map((t) => [t.teacherId, t.teacher])).entries()];
  const groupOptions = [...new Set(data.tally.assignments.map((a) => a.group))].sort();
  // Portée de l'impression / de l'export « toutes les semaines » : ce qui est affiché (salle, enseignant, groupe ou niveau)
  const allWeeksQuery = new URLSearchParams(data.room ? { room: data.room.name }
    : filter.startsWith('t:') ? { teacher: filter.slice(2) }
      : filter.startsWith('g:') ? { level: data.level, group: filter.slice(2) }
        : { level: data.level }).toString();

  /* ---------- glisser / redimensionner ---------- */
  const startDrag = (e, s, mode) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const grid = gridRef.current.getBoundingClientRect();
    const colW = (grid.width - 56) / days.length;
    const y0 = e.clientY;
    const ghost = { id: s.id, day: s.day, start: s.start, end: s.end };
    let moved = false;
    const el = document.getElementById(`s-${s.id}`);
    const onMove = (ev) => {
      const dy = Math.round((ev.clientY - y0) / ROW) * STEP;
      if (Math.abs(ev.clientY - y0) > 3) moved = true;
      if (mode === 'move') {
        const col = Math.min(days.length - 1, Math.max(0, Math.floor((ev.clientX - grid.left - 56) / colW)));
        const dur = s.end - s.start;
        ghost.start = Math.min(bottom - dur, Math.max(top, s.start + dy));
        ghost.end = ghost.start + dur;
        ghost.day = days[col].key;
        if (Math.abs(ev.clientX - e.clientX) > 3) moved = true;
        el.style.transform = `translate(${(col - days.findIndex((d) => d.key === s.day)) * colW}px, ${((ghost.start - s.start) / STEP) * ROW}px)`;
      } else if (mode === 'top') {
        ghost.start = Math.min(s.end - STEP, Math.max(top, s.start + dy));
        el.style.top = `${((ghost.start - top) / STEP) * ROW}px`;
        el.style.height = `${((s.end - ghost.start) / STEP) * ROW - 2}px`;
      } else {
        ghost.end = Math.max(s.start + STEP, Math.min(bottom, s.end + dy));
        el.style.height = `${((ghost.end - s.start) / STEP) * ROW - 2}px`;
      }
      el.dataset.label = `${hhmm(ghost.start)} – ${hhmm(ghost.end)}`;
      el.classList.add('dragging');
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      el.classList.remove('dragging');
      if (!moved) {
        setSelected(selected?.id === s.id ? null : s);
        return;
      }
      el.style.transform = '';
      if (ghost.day === s.day && ghost.start === s.start && ghost.end === s.end) return;
      update(s, { day: ghost.day, slot: slotOf(ghost.start, ghost.end) }, mode === 'move' ? 'Déplacer quand même' : 'Changer la durée quand même');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const clickGrid = (e, dayKey) => {
    if (!adding) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const start = top + Math.floor((e.clientY - rect.top) / ROW) * STEP;
    const item = adding;
    setAdding(null);
    create(item, dayKey, slotOf(start, start + Math.min(item.minutes, Math.ceil(((item.planned - item.placed) * 60) / STEP) * STEP)));
  };

  const openSuggest = async (item) => {
    setSuggest({ item, list: null });
    try {
      const r = await api('GET', `/api/admin/planning/suggest?assignmentId=${item.assignmentId}&week=${data.week}`);
      setSuggest({ item, list: r.suggestions });
    } catch (e) {
      setSuggest(null);
      run(() => Promise.reject(e));
    }
  };

  return (
    <>
      <PageTitle title="Emploi du temps"
        actions={<a href="#export" className="text-[14px] font-semibold text-blue-900 hover:underline">Export Hyperplanning ↓</a>}>
        Proposition automatique par niveau, puis ajustements : glissez une séance pour la déplacer, tirez son bord pour changer sa durée,
        clic droit pour plus d’options. Grille au quart d’heure.
      </PageTitle>

      <div className="flex flex-wrap items-center gap-2">
        <Segmented name="Niveau" value={data.level} onChange={(l) => { setUnplaced(null); setWarnings([]); setSelected(null); setAdding(null); setFilter(''); clear(); load(l, null); }}
          options={data.levels.map((l) => ({ value: l.level, label: `${l.level} · ${l.key}` }))} />
        <Button onClick={() => generate(data.level)} disabled={action.busy || !data.assignments}>{data.total ? 'Recalculer' : 'Générer'} {data.level}</Button>
        <Button variant="secondary" disabled={action.busy} onClick={() => generate('all')}>Générer tous les niveaux</Button>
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
          Remplissez d&apos;abord le <Link to="../repartition" className="font-semibold text-blue-900">tableau de répartition</Link> ({data.semester}) :
          chaque enseignement affecté devient des séances à placer.
        </Alert>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Enseignements" value={data.assignments} />
        <Stat label="Heures placées" value={fmtH(data.hoursPlaced)} tone="green" />
        <Stat label="Heures à placer" value={fmtH(data.missing.reduce((h, m) => h + m.planned - m.placed, 0))} tone={data.missing.length ? 'amber' : 'slate'} />
        <Stat label="Séances en conflit" value={data.sessions.filter((s) => s.conflicts.length).length} tone={data.sessions.some((s) => s.conflicts.length) ? 'amber' : 'slate'} />
      </div>

      <Feedback state={action} onClose={clear} />
      {warnings.length > 0 && (
        <Alert tone="warning" title="Points à vérifier">
          <ul className="list-disc pl-5">{warnings.slice(0, 12).map((m) => <li key={m}>{m}</li>)}</ul>
          {warnings.length > 12 && <p>… et {warnings.length - 12} autre(s).</p>}
        </Alert>
      )}
      {data.outside > 0 && <Alert tone="warning">{data.outside} séance(s) tombent sur des semaines qui ne sont plus des semaines de cours de {data.level}. Recalculez ou effacez-les.</Alert>}
      {conflict && (
        <Alert tone="warning" title="Cette modification enfreint des règles">
          <ul className="list-disc pl-5">{conflict.messages.map((m) => <li key={m}>{m}</li>)}</ul>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => conflict.retry().catch((e) => run(() => Promise.reject(e)))}>{conflict.label}</Button>
            <Button size="sm" variant="ghost" onClick={() => setConflict(null)}>Annuler</Button>
          </div>
        </Alert>
      )}

      <div className="grid gap-4 xl:grid-cols-[1fr_300px]">
        {data.weeks.length > 0 && (
          <Card className="print-area space-y-3 p-3 sm:p-4">
            <div className="hidden print:block text-[16px] font-semibold">{data.room ? `Occupation de la salle ${data.room.name}` : `Emploi du temps ${data.level}`} — semaine {data.week}{filter ? ` — ${filter.startsWith('t:') ? teacherOptions.find(([id]) => `t:${id}` === filter)?.[1] : filter.slice(2)}` : ''}</div>
            <div className="flex flex-wrap items-center gap-2 print:hidden">
              <Button size="sm" variant="secondary" disabled={wIdx <= 0} onClick={() => goWeek(data.weeks[wIdx - 1].week)} aria-label="Semaine précédente">‹</Button>
              <Select className="max-w-56" value={String(data.week)} onChange={(v) => goWeek(Number(v))}
                options={data.weeks.map((w) => ({ value: String(w.week), label: `Sem. ${w.week} · ${fmtMonday(w.monday)}${w.exam ? ' · éval.' : ''} (${w.count})` }))} />
              <Button size="sm" variant="secondary" disabled={wIdx >= data.weeks.length - 1} onClick={() => goWeek(data.weeks[wIdx + 1].week)} aria-label="Semaine suivante">›</Button>
              <Select className="max-w-56" value={data.room ? `r:${data.room.name}` : filter} aria-label="Afficher"
                onChange={(v) => {
                  setSelected(null); setSuggest(null);
                  if (v.startsWith('r:')) { setFilter(''); load(data.level, data.week, v.slice(2)); return; }
                  setFilter(v);
                  if (data.room) load(data.level, null, null);
                }}
                options={[{ value: '', label: data.room ? `Niveau ${data.level}` : 'Tout afficher' },
                  ...teacherOptions.map(([id, n]) => ({ value: `t:${id}`, label: `Enseignant : ${n}` })),
                  ...groupOptions.map((g) => ({ value: `g:${g}`, label: `Groupe : ${g}` })),
                  ...data.rooms.map((n) => ({ value: `r:${n}`, label: `Salle : ${n}` }))]} />
              <span className="flex-1" />
              <Button id="undo-btn" size="sm" variant="secondary" disabled={!undo.length} onClick={undoLast} title="Annuler la dernière modification (Ctrl+Z)">↶ Annuler</Button>
              <Button size="sm" variant="secondary" onClick={() => window.print()} title="Imprimer la semaine affichée">Imprimer la semaine</Button>
              <a className="inline-flex h-8 items-center rounded-lg px-2.5 text-sm font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50"
                href={`/api/admin/planning/print?${allWeeksQuery}`} target="_blank" rel="noreferrer"
                title="Toutes les semaines, une par page (A4 paysage) : imprimer ou enregistrer en PDF">Toutes les semaines (impression / PDF)</a>
              <a className="inline-flex h-8 items-center rounded-lg px-2.5 text-sm font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50"
                href={`/api/admin/planning/edt.xlsx?${allWeeksQuery}`} title="Classeur Excel : la liste des séances et une feuille par semaine">Excel (toutes les semaines)</a>
              {filter.startsWith('t:') && (
                <a className="inline-flex h-8 items-center rounded-full bg-blue-900/10 px-3 text-[13px] font-semibold text-blue-900" href={`/api/admin/planning/teacher/${filter.slice(2)}.ics`}
                  title="Toutes les séances de cet enseignant, à importer dans Outlook, Google Agenda…">Agenda (.ics)</a>
              )}
              {adding && (
                <span className="rounded-full bg-blue-50 px-3 py-1 text-[13px] text-blue-900">
                  Placer {adding.code} {adding.type} {adding.group} : cliquez à l’heure voulue
                  <button type="button" className="ml-2 font-semibold" onClick={() => setAdding(null)}>Annuler</button>
                </span>
              )}
            </div>
            {data.room && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-slate-50 px-3 py-2 text-[13px] print:hidden">
                <span className="font-semibold">Salle {data.room.name}{data.room.capacity ? ` · ${data.room.capacity} places` : ''}</span>
                <span>Occupée {fmtH(data.room.hoursWeek)} sur {fmtH(data.room.openHours)} cette semaine ({data.room.openHours ? Math.round((data.room.hoursWeek / data.room.openHours) * 100) : 0} %)</span>
                <span className="text-slate-500">Tous niveaux confondus · hachures = réservée dans le planning des salles</span>
                <button type="button" className="ml-auto font-semibold text-blue-900" onClick={() => load(data.level, null, null)}>Revenir au niveau {data.level}</button>
              </div>
            )}
            {phone && <Segmented name="Jour" value={day} onChange={setDay} options={data.days.map((d) => ({ value: d.key, label: d.label.slice(0, 3) }))} />}

            <div className="overflow-x-auto">
              <div ref={gridRef} className={`relative select-none ${phone ? '' : 'min-w-[760px]'}`}>
                <div className="grid border-b border-slate-200 pb-1" style={{ gridTemplateColumns: `56px repeat(${days.length}, 1fr)` }}>
                  <div />
                  {days.map((d) => <div key={d.key} className="text-center text-[13px] font-semibold text-slate-600">{d.label}</div>)}
                </div>
                <div className="relative grid" style={{ gridTemplateColumns: `56px repeat(${days.length}, 1fr)`, height: rows * ROW }}>
                  <div className="relative">
                    {Array.from({ length: rows }, (_, i) => top + i * STEP).filter((m) => m % 60 === 0).map((m) => (
                      <div key={m} className="absolute right-2 -translate-y-1/2 text-[11px] tabular-nums text-slate-400" style={{ top: ((m - top) / STEP) * ROW }}>{hhmm(m)}</div>
                    ))}
                  </div>
                  {days.map((d) => {
                    const dayItems = items.filter((s) => s.day === d.key);
                    const lay = lanes(dayItems);
                    return (
                      <div key={d.key} className={`relative border-l border-slate-100 ${adding ? 'cursor-copy bg-blue-50/40' : ''}`}
                        onClick={(e) => clickGrid(e, d.key)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          const rect = e.currentTarget.getBoundingClientRect();
                          setMenu({ x: e.clientX, y: e.clientY, day: d.key, start: top + Math.floor((e.clientY - rect.top) / ROW) * STEP });
                        }}>
                        {Array.from({ length: rows }, (_, i) => (
                          (top + i * STEP) % 30 === 0 && <div key={i} className={`absolute inset-x-0 border-t ${(top + i * STEP) % 60 === 0 ? 'border-slate-200' : 'border-dashed border-slate-100'}`} style={{ top: i * ROW }} />
                        ))}
                        {[11 * 60 + 30].map((m) => <div key={m} className="pointer-events-none absolute inset-x-0 bg-amber-50/60" style={{ top: ((m - top) / STEP) * ROW, height: (150 / STEP) * ROW }} title="Fenêtre du déjeuner" />)}
                        {data.room?.busy.filter((b) => b.day === d.key).map((b) => {
                          const sp = span(b.slot);
                          return <div key={b.slot} className="pointer-events-none absolute inset-x-0 rounded-sm border border-slate-300 bg-[repeating-linear-gradient(45deg,#e2e8f0_0_4px,transparent_4px_9px)]"
                            style={{ top: ((sp.start - top) / STEP) * ROW, height: ((sp.end - sp.start) / STEP) * ROW }} title="Réservée (planning des salles)" />;
                        })}
                        {dayItems.map((s) => {
                          const l = lay.get(s.id);
                          const st = styleOf(s);
                          const bad = s.conflicts.length > 0;
                          return (
                            <div key={s.id} id={`s-${s.id}`} data-label=""
                              onPointerDown={(e) => startDrag(e, s, 'move')}
                              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, session: s }); }}
                              title={`${s.kind === 'eval' ? 'Évaluation — ' : ''}${s.code} — ${s.title}\n${s.type} ${s.group} · ${s.teacher}\n${hhmm(s.start)} – ${hhmm(s.end)} · ${s.room || 'sans salle'}${bad ? `\n⚠ ${s.conflicts.join('\n⚠ ')}` : ''}`}
                              className={`session group absolute cursor-grab overflow-hidden rounded-md border-l-[3px] px-1.5 py-0.5 text-[11px] leading-tight shadow-sm ${bad ? 'border-red-600 bg-red-50 text-red-900' : st.box} ${selected?.id === s.id ? 'ring-2 ring-blue-600' : ''} ${matches(s) ? '' : 'opacity-25'}`}
                              style={{ top: ((s.start - top) / STEP) * ROW + 1, height: ((s.end - s.start) / STEP) * ROW - 2, left: `calc(${(l.lane / l.lanes) * 100}% + 2px)`, width: `calc(${100 / l.lanes}% - 4px)` }}>
                              <div onPointerDown={(e) => startDrag(e, s, 'top')} className="absolute inset-x-0 top-0 h-1.5 cursor-ns-resize opacity-0 group-hover:opacity-100 group-hover:bg-black/10" />
                              {l.lanes >= 4 ? (
                                <>
                                  <div className="truncate font-semibold">{bad ? '⚠' : ''}{s.group}</div>
                                  <div className="truncate opacity-80">{s.code.replace(/^R/, '')}</div>
                                </>
                              ) : (
                                <>
                                  <div className="truncate font-semibold">{bad ? '⚠ ' : ''}{s.locked ? '🔒 ' : ''}{s.kind === 'eval' ? 'Éval · ' : ''}{s.sync ? '∥ ' : ''}{s.code} · {s.kind === 'eval' ? '' : s.type} {data.room && !s.group.startsWith(s.semester) ? `${s.semester} ` : ''}{s.group}</div>
                                  <div className="truncate opacity-80">{s.teacher}</div>
                                  <div className="truncate opacity-70">{hhmm(s.start)}–{hhmm(s.end)} · {s.room || 'sans salle'}</div>
                                </>
                              )}
                              <div onPointerDown={(e) => startDrag(e, s, 'bottom')} className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize opacity-0 group-hover:opacity-100 group-hover:bg-black/10" />
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[12px] text-slate-500">
              {[['CM', 'CM'], ['TD', 'TD'], ['TP', 'TP'], ['EVAL', 'Évaluation (hors service)']].map(([k, l]) => (
                <span key={k} className="inline-flex items-center gap-1.5"><span className={`size-2.5 rounded-sm ${TYPE_STYLE[k].dot}`} />{l}</span>
              ))}
              {data.evals > 0 && !data.room && <span>· {data.evals} évaluation(s) placée(s) pour {data.level}</span>}
            </div>
            {selected && <SessionPanel s={data.sessions.find((x) => x.id === selected.id) || selected} rooms={data.rooms} onClose={() => setSelected(null)}
              onUpdate={(body, label) => update(selected, body, label)} />}
          </Card>
        )}

        <div className="space-y-4">
          {data.missing.length > 0 && (
            <Card className="space-y-2 p-4">
              <h3 className="font-semibold">À placer ({data.missing.length})</h3>
              <ul className="space-y-2 text-[13px]">
                {data.missing.map((m) => {
                  const why = unplaced?.find((u) => u.assignmentId === m.assignmentId)?.reason;
                  const open = suggest?.item.assignmentId === m.assignmentId;
                  return (
                    <li key={m.assignmentId} className="rounded-lg bg-slate-50 p-2">
                      <div className="flex items-center gap-1.5">
                        <span className={`size-2 rounded-full ${(TYPE_STYLE[m.type] || TYPE_STYLE.TD).dot}`} />
                        <span className="font-semibold">{m.code} {m.type} {m.group}</span>
                      </div>
                      <div className="text-slate-600">{m.teacher} · {fmtH(m.planned - m.placed)} sur {fmtH(m.planned)}</div>
                      {why && <div className="text-[12px] text-slate-500">{why}</div>}
                      <div className="mt-1 flex gap-1.5">
                        <Button size="sm" variant="secondary" onClick={() => (open ? setSuggest(null) : openSuggest(m))}>Suggestions</Button>
                        <Button size="sm" variant="ghost" onClick={() => { setSelected(null); setAdding(m); gridRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }}>Placer à la main</Button>
                      </div>
                      {open && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {suggest.list === null ? <span className="text-slate-500">Recherche…</span>
                            : suggest.list.length === 0 ? <span className="text-slate-500">Aucun créneau libre respectant les règles cette semaine. Essayez une autre semaine.</span>
                              : suggest.list.map((c) => (
                                <Chip key={`${c.day}${c.start}`} onClick={() => { setSuggest(null); create(m, c.day, c.slot, c.room); }}>
                                  {data.days.find((d) => d.key === c.day)?.label.slice(0, 3)} {hhmm(c.start)}–{hhmm(c.end)}{c.room ? ` · ${c.room}` : ''}
                                </Chip>
                              ))}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
          <Tally tally={data.tally} filter={filter} setFilter={setFilter} />
        </div>
      </div>

      {menu && <ContextMenu menu={menu} data={data} onClose={() => setMenu(null)}
        actions={{
          lock: (s) => update(s, { locked: !s.locked }),
          kind: (s) => update(s, { kind: s.kind === 'eval' ? null : 'eval' }, s.kind === 'eval' ? 'En faire un cours quand même' : 'En faire une évaluation quand même'),
          room: (s, r) => update(s, { room: r }, 'Changer de salle quand même'),
          duration: (s, minutes) => update(s, { slot: slotOf(s.start, s.start + minutes) }, 'Changer la durée quand même'),
          repeat: (s, scope) => run(() => api('POST', `/api/admin/planning/sessions/${s.id}/repeat`, { scope }),
            (r) => `${r.created} séance(s) ajoutée(s)${r.skipped.length ? ` ; ${r.skipped.length} semaine(s) impossible(s) : ${r.skipped.slice(0, 3).join(' · ')}` : ''}.`).then(() => load()),
          remove: (s) => window.confirm('Supprimer cette séance ?') && run(() => api('DELETE', `/api/admin/planning/sessions/${s.id}`), 'Séance supprimée.').then(() => { setSelected(null); load(); }),
          focus: (s) => { setFilter(`t:${s.teacherId}`); if (data.room) load(data.level, data.week, null); },
          place: (item, dayKey, start) => create(item, dayKey, slotOf(start, start + Math.min(item.minutes, Math.ceil(((item.planned - item.placed) * 60) / STEP) * STEP))),
        }} />}

      <ExportSettings level={data.level} />
    </>
  );
}

/** Menu du clic droit : sur une séance, ou sur un emplacement vide (placer un enseignement incomplet). */
function ContextMenu({ menu, data, actions, onClose }) {
  const s = menu.session ? { ...menu.session, ...span(menu.session.slot) } : null;
  const [sub, setSub] = useState(null);
  const style = { left: Math.min(menu.x, window.innerWidth - 260), top: Math.min(menu.y, window.innerHeight - 320) };
  const Item = ({ children, onClick, danger, disabled }) => (
    <button type="button" disabled={disabled} onClick={(e) => { e.stopPropagation(); onClick(); if (!disabled) onClose(); }}
      className={`block w-full rounded-md px-3 py-1.5 text-left text-[13px] hover:bg-blue-600 hover:text-white disabled:opacity-40 ${danger ? 'text-red-700' : 'text-slate-800'}`}>{children}</button>
  );
  const Sep = () => <div className="my-1 border-t border-slate-200" />;
  return (
    <div className="fixed z-50 w-60 rounded-lg border border-slate-200 bg-white/95 p-1 shadow-xl backdrop-blur" style={style} onClick={(e) => e.stopPropagation()} role="menu">
      {s ? (
        <>
          <div className="px-3 py-1 text-[12px] font-semibold text-slate-500">{s.kind === 'eval' ? 'Évaluation · ' : ''}{s.code} {s.type} {s.group} · {hhmm(s.start)}–{hhmm(s.end)}</div>
          <Item onClick={() => actions.lock(s)}>{s.locked ? 'Déverrouiller' : 'Verrouiller (garder au recalcul)'}</Item>
          <Sep />
          {sub === 'room' ? (
            <div className="max-h-48 overflow-y-auto">
              <Item onClick={() => actions.room(s, null)}>Sans salle</Item>
              {data.rooms.map((r) => <Item key={r} onClick={() => actions.room(s, r)}>{r === s.room ? '✓ ' : ''}{r}</Item>)}
            </div>
          ) : <button type="button" className="block w-full rounded-md px-3 py-1.5 text-left text-[13px] hover:bg-slate-100" onClick={() => setSub('room')}>Changer de salle ›</button>}
          {sub === 'dur' ? (
            [60, 90, 105, 120, 150, 180, 240].map((m) => <Item key={m} onClick={() => actions.duration(s, m)}>{m === s.end - s.start ? '✓ ' : ''}{hhmm(m).replace('h00', ' h')}</Item>)
          ) : <button type="button" className="block w-full rounded-md px-3 py-1.5 text-left text-[13px] hover:bg-slate-100" onClick={() => setSub('dur')}>Durée ›</button>}
          <Sep />
          <Item onClick={() => actions.kind(s)}>{s.kind === 'eval' ? 'En faire une séance de cours' : 'En faire une séance d’évaluation'}</Item>
          <Item disabled={s.kind === 'eval'} onClick={() => actions.repeat(s, 'following')}>Reproduire sur les semaines suivantes</Item>
          <Item disabled={s.kind === 'eval'} onClick={() => actions.repeat(s, 'all')}>Reproduire sur toutes les semaines</Item>
          <Item onClick={() => actions.focus(s)}>Afficher l’emploi du temps de {s.teacher}</Item>
          <Item onClick={() => window.open(`/admin/fiche/${s.teacherId}`, '_self')}>Ouvrir la fiche de vœux de l’enseignant</Item>
          <Sep />
          <Item danger onClick={() => actions.remove(s)}>Supprimer la séance</Item>
        </>
      ) : (
        <>
          <div className="px-3 py-1 text-[12px] font-semibold text-slate-500">{data.days.find((d) => d.key === menu.day)?.label} {hhmm(menu.start)} — placer ici :</div>
          {data.missing.length === 0 && <div className="px-3 py-1.5 text-[13px] text-slate-500">Tout est placé pour ce niveau.</div>}
          <div className="max-h-64 overflow-y-auto">
            {data.missing.map((m) => <Item key={m.assignmentId} onClick={() => actions.place(m, menu.day, menu.start)}>{m.code} {m.type} {m.group} · {m.teacher}</Item>)}
          </div>
        </>
      )}
    </div>
  );
}

/** Décompte des heures par enseignant (affectées / placées), mis à jour à chaque modification. */
function Tally({ tally, filter, setFilter }) {
  return (
    <Card className="space-y-2 p-4">
      <h3 className="font-semibold">Décompte des heures</h3>
      <ul className="space-y-1.5 text-[13px]">
        {tally.teachers.map((t) => {
          const pct = t.planned ? Math.min(100, (t.placed / t.planned) * 100) : 0;
          const on = filter === `t:${t.teacherId}`;
          return (
            <li key={t.teacherId}>
              <button type="button" onClick={() => setFilter(on ? '' : `t:${t.teacherId}`)} className={`w-full rounded-md px-1.5 py-1 text-left hover:bg-slate-50 ${on ? 'bg-blue-50' : ''}`}>
                <div className="flex justify-between gap-2"><span className="truncate">{t.teacher}</span><span className="tabular-nums text-slate-600">{fmtH(t.placed)} / {fmtH(t.planned)}</span></div>
                <div className="mt-0.5 h-1.5 rounded-full bg-slate-100"><div className={`h-1.5 rounded-full ${pct >= 99.9 ? 'bg-emerald-500' : 'bg-blue-600'}`} style={{ width: `${pct}%` }} /></div>
              </button>
            </li>
          );
        })}
        {tally.teachers.length === 0 && <li className="text-slate-500">Aucun enseignement affecté pour ce niveau.</li>}
      </ul>
    </Card>
  );
}

function SessionPanel({ s, rooms, onClose, onUpdate }) {
  const t = span(s.slot);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-3 text-[13px]">
      <div className="min-w-0 grow">
        <div className="font-semibold">{s.code} — {s.title}</div>
        <div className="text-slate-600">{s.type} · {s.group} · {s.teacher} · {hhmm(t.start)}–{hhmm(t.end)}</div>
        {s.conflicts.length > 0 && <ul className="mt-1 list-disc pl-5 text-red-800">{s.conflicts.map((m) => <li key={m}>{m}</li>)}</ul>}
      </div>
      <Select className="max-w-44" value={s.room || ''} onChange={(v) => onUpdate({ room: v || null }, 'Changer de salle quand même')}
        options={[{ value: '', label: 'Sans salle' }, ...rooms.map((r) => ({ value: r, label: r }))]} />
      <Button size="sm" variant="secondary" onClick={() => onUpdate({ locked: !s.locked })}>{s.locked ? 'Déverrouiller' : 'Verrouiller'}</Button>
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
    <Card id="export" className="scroll-mt-20 space-y-3 p-4">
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
