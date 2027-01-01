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
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ChevronDown, Eye, EyeOff, Laptop, Lock, LockOpen, MapPin, StickyNote, X } from 'lucide-react';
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
// pixels pour 15 minutes : ajusté à la hauteur de l'écran pour que la journée entière tienne (entre 10 et 20 px)
let ROW = 16;
const fmtH = (h) => `${String(Math.round(h * 100) / 100).replace('.', ',')} h`;
const fmtMonday = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}h${String(m % 60).padStart(2, '0')}`;
const span = (slot) => ({ start: toMin(slot.slice(0, 5)), end: toMin(slot.slice(6, 11)) });
const slotOf = (start, end) => `${hhmm(start).replace('h', ':')}-${hhmm(end).replace('h', ':')}`;

const ddmm = (iso, i) => { const d = new Date(`${iso}T00:00:00`); d.setDate(d.getDate() + i); return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }); };
/**
 * Autres créneaux d'une séance sélectionnée : une couleur par situation.
 * Enseignant (fiche, cours déjà placés), étudiants (cours déjà placés), souhaits de la fiche.
 */
const OPTION_STYLE = {
  ideal: { short: 'Idéal', tag: '✓', cls: 'bg-emerald-500 border-emerald-800 text-white', label: 'Idéal : enseignant et étudiants libres, créneau souhaité dans la fiche' },
  ok: { short: 'Possible', tag: '', cls: 'bg-sky-200 border-sky-600 text-sky-950', label: 'Possible : enseignant et étudiants libres, toutes les règles respectées' },
  rules: { short: 'Libres, règle à revoir', tag: '!', cls: 'bg-[repeating-linear-gradient(135deg,#fde68a_0_5px,#fef3c7_5px_10px)] border-amber-500 text-amber-950', label: 'Enseignant et étudiants libres, mais une règle n’est pas respectée (voir l’infobulle)' },
  students: { short: 'Étudiants pris', tag: 'étud.', cls: 'bg-rose-200 border-rose-600 text-rose-950', label: 'Enseignant disponible, mais les étudiants ont déjà cours' },
  teacher: { short: 'Enseignant indisponible', tag: 'ens.', cls: 'bg-violet-200 border-violet-600 text-violet-950', label: 'Étudiants libres, mais l’enseignant n’est pas disponible (déjà en cours, « impossible » ou absent)' },
  forbidden: { short: 'Impossible', tag: '⛔', cls: 'bg-[repeating-linear-gradient(135deg,#fca5a5_0_5px,#fee2e2_5px_10px)] border-red-600 text-red-800', label: 'Impossible : enseignant indisponible ou absent, créneau bloqué, jour sans cours' },
  both: { short: 'Tous deux pris', tag: '×', cls: 'bg-[repeating-linear-gradient(45deg,#cbd5e1_0_3px,#f1f5f9_3px_7px)] border-slate-500 text-slate-600', label: 'Enseignant et étudiants pris (ou indisponibles)' },
};
const optionKind = (o) => (o.forbidden ? 'forbidden' : o.teacher === 'free' && o.students === 'free' ? (o.ok ? (o.wish === 'preferred' ? 'ideal' : 'ok') : 'rules')
  : o.teacher === 'free' ? 'students' : o.students === 'free' ? 'teacher' : 'both');
const WISH_LABEL = { preferred: 'souhaité', possible: 'possible', avoid: 'à éviter', unavailable: 'impossible' };

/**
 * Onglet d'un TD découpé en TP (ou d'un TP découpé en moitiés) : une colonne par sous-groupe dans chaque jour.
 * Une séance de TP n'occupe que la colonne de son TP : on voit que l'autre TP est libre à ce moment-là.
 * Les séances de tout le groupe (CM, TD) prennent toute la largeur.
 */
function partLayout(items, parts) {
  const out = new Map();
  const full = items.filter((it) => !parts.includes(it.group));
  const n = parts.length;
  for (const [id, l] of lanes(full)) out.set(id, { left: l.lane / l.lanes, width: 1 / l.lanes, dense: l.lanes });
  parts.forEach((p, i) => {
    for (const [id, l] of lanes(items.filter((it) => it.group === p))) out.set(id, { left: (i + l.lane / l.lanes) / n, width: 1 / (n * l.lanes), dense: n * l.lanes });
  });
  return out;
}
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
  const [editing, setEditing] = useState(null); // « Modifier… » (clic droit sur une séance)
  const [adding, setAdding] = useState(null); // enseignement incomplet à placer (clic sur la grille)
  const [unplaced, setUnplaced] = useState(null);
  const [warnings, setWarnings] = useState([]);
  const [conflict, setConflict] = useState(null); // { messages, retry, label }
  const [menu, setMenu] = useState(null); // menu contextuel { x, y, session?, day?, start? }
  const [filter, setFilter] = useState('');
  const [roomF, setRoomF] = useState(''); // 2e filtre : une salle (« - » : sans salle), combiné au groupe ou à l'enseignant
  const [showOthers, setShowOthers] = useState(false); // avec un filtre : voir aussi le reste, en grisé // « t:12 » enseignant, « g:TD1 » groupe
  const [suggest, setSuggest] = useState(null); // { item, list }
  const [undo, setUndo] = useState([]); // modifications annulables (dernière en tête)
  const [sel, setSel] = useState(null); // plage sélectionnée en glissant sur la grille { day, start, end }
  const hoverRef = useRef(null); // case de la grille sous la souris (coller avec Ctrl+V)
  const [blockDialog, setBlockDialog] = useState(null); // création / modification d'un créneau bloqué
  const [scenarios, setScenarios] = useState(null); // { level, list } : trois propositions à comparer
  const [order, setOrder] = useState(null); // ordre de placement du niveau affiché
  const [remoteNote, setRemoteNote] = useState(null); // « Mis à jour par … »
  // Suggestions et autres créneaux : en tenant compte des vœux de la fiche, ou sans
  const [wishMode, setWishModeState] = useState(() => localStorage.getItem('planning:wishes') || 'respect');
  const setWishMode = (v) => { localStorage.setItem('planning:wishes', v); setWishModeState(v); };
  const [showOptions, setShowOptionsState] = useState(() => localStorage.getItem('planning:options') !== '0');
  const setShowOptions = (v) => { localStorage.setItem('planning:options', v ? '1' : '0'); setShowOptionsState(v); };
  const [options, setOptions] = useState(null); // { id, list } : autres créneaux de la séance sélectionnée
  const [sharedOpen, setSharedOpen] = useState(false); // « À placer » : cours communs à toute la promotion
  const [hideWarnings, setHideWarningsState] = useState(() => localStorage.getItem('planning:hideWarnings') === '1');
  const setHideWarnings = (v) => { localStorage.setItem('planning:hideWarnings', v ? '1' : '0'); setHideWarningsState(v); };
  const [touched, setTouched] = useState(() => new Set()); // « À placer » : enseignements placés à la main ou par suggestion (en gris)
  const [detail, setDetail] = useState(null); // « À placer » : détail ouvert (assignmentId)
  // Enseignant filtré : ses séances des autres niveaux cette semaine, en pointillés (voir les conflits entre niveaux)
  const [allLevels, setAllLevelsState] = useState(() => localStorage.getItem('planning:allLevels') !== '0');
  const setAllLevels = (v) => { localStorage.setItem('planning:allLevels', v ? '1' : '0'); setAllLevelsState(v); };
  const [ghosts, setGhosts] = useState([]);
  // hauteur d'une ligne de 15 min : la journée entière tient dans la hauteur de la grille
  const boxRef = useRef(null);
  const [rowPx, setRowPx] = useState(16);
  const stripRef = useRef(null);
  const [boxH, setBoxH] = useState(560);
  // Hauteur de la grille : tout l'écran restant, pour que la page elle-même ne défile pas
  useLayoutEffect(() => {
    const fitH = () => {
      const el = boxRef.current; const strip = stripRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const below = strip ? strip.getBoundingClientRect().bottom - r.bottom : 90;
      const h = Math.max(320, Math.floor(window.innerHeight - (r.top + window.scrollY) - below - 14));
      setBoxH((v) => (Math.abs(v - h) < 2 ? v : h));
    };
    fitH();
    window.addEventListener('resize', fitH);
    return () => window.removeEventListener('resize', fitH);
  });
  // onglet ouvert au-dessus de la grille (null : grille seule, presque plein écran)
  // outils du haut : une liste qui s'ouvre par-dessus la grille (sans la pousser vers le bas)
  const [panel, setPanel] = useState(null);
  const [genMenu, setGenMenu] = useState(false);
  const barRef = useRef(null);
  useEffect(() => {
    if (!panel && !genMenu) return undefined;
    const close = (e) => { if (barRef.current && !barRef.current.contains(e.target)) { setPanel(null); setGenMenu(false); } };
    const esc = (e) => { if (e.key === 'Escape') { setPanel(null); setGenMenu(false); } };
    document.addEventListener('pointerdown', close, true); // phase de capture : même si la grille arrête l'événement
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', esc); };
  }, [panel, genMenu]);
  // mémos de l'équipe (partagés avec les collègues)
  const [memos, setMemos] = useState([]);
  const [bubble, setBubble] = useState(null); // { id, messages, revert } : bulle d'explication posée sur une séance
  const undoLastRef = useRef(() => {});
  const menuAt = useRef(0);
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
    const esc = (e) => { if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) { setSelected(null); setSuggest(null); } };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, []);
  useEffect(() => { api('GET', '/api/admin/memos').then((r) => setMemos(r.memos)).catch(() => {}); }, [data]);
  // conflits de toutes les semaines du niveau (bouton « n conflits » du haut)
  const [conflictList, setConflictList] = useState(null);
  useEffect(() => {
    if (!data?.level) return;
    api('GET', `/api/admin/planning/conflicts?level=${encodeURIComponent(data.level)}`).then((r) => setConflictList(r.conflicts)).catch(() => setConflictList(null));
  }, [data]);
  // vue d'un enseignant : ses moments impossibles (grille, heures, absences), hachurés en rouge
  const [tOff, setTOff] = useState([]);
  useEffect(() => {
    // enseignant affiché, ou enseignant de la séance sélectionnée
    const sel = selected && data?.sessions?.find((x) => x.id === selected.id);
    const t = filter.startsWith('t:') ? filter.slice(2) : sel ? String(sel.teacherId) : null;
    if (!t || !data?.week) { setTOff([]); return; }
    api('GET', `/api/admin/planning/teacher-off?teacher=${t}&week=${data.week}`).then((r) => setTOff(r.spans)).catch(() => setTOff([]));
  }, [filter, data, selected?.id]);
  // Travail à plusieurs : la page se met à jour toute seule quand un collègue modifie l'emploi du temps.
  useEffect(() => {
    const on = (e) => {
      if (e.detail?.path?.startsWith('/teacher')) return; // fiche d'un enseignant : rien à redessiner ici
      // pas pendant un glisser-déposer : on attend qu'il soit fini
      const later = () => (document.querySelector('.session.dragging, #drag-badge') ? setTimeout(later, 800) : load());
      later();
      const by = e.detail?.by;
      if (by) setRemoteNote(`Mis à jour par ${by} à ${new Date(e.detail.at || Date.now()).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`);
    };
    window.addEventListener(REMOTE_CHANGE, on);
    return () => window.removeEventListener(REMOTE_CHANGE, on);
  }, [load]);
  useEffect(() => {
    // le clic qui suit l'ouverture du menu (fin d'une sélection) ne doit pas le refermer
    const close = (e) => {
      if (Date.now() - menuAt.current < 300) return;
      // défiler à la molette dans une liste du menu (semaines, salles…) ne ferme pas le menu
      if (e?.type === 'scroll' && e.target instanceof Element && e.target.closest('[data-menu]')) return;
      setMenu(null); setSel(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    return () => { window.removeEventListener('click', close); window.removeEventListener('scroll', close, true); };
  }, []);
  // Raccourcis : Ctrl+C / Ctrl+X une séance sélectionnée, Ctrl+V là où est la souris (ou la plage sélectionnée, sinon même
  // jour et même heure dans la semaine affichée), Suppr pour supprimer, Ctrl+Z pour annuler.
  const keysRef = useRef({});
  const [clip, setClip] = useState(null); // { id, cut, assignmentId, minutes, room, label }
  useEffect(() => {
    const onKey = (e) => {
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || document.querySelector('[role="dialog"]');
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey && !typing) {
        e.preventDefault();
        document.getElementById('undo-btn')?.click();
        return;
      }
      if (typing) return;
      const k = keysRef.current;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && (key === 'c' || key === 'x') && k.selectedNow) {
        e.preventDefault();
        const t = span(k.selectedNow.slot);
        setClip({ id: k.selectedNow.id, cut: key === 'x', assignmentId: k.selectedNow.assignmentId, minutes: t.end - t.start, room: k.selectedNow.room || null, week: k.selectedNow.week, day: k.selectedNow.day, start: t.start, slot: k.selectedNow.slot,
          label: `${k.selectedNow.code} ${k.selectedNow.type} ${k.selectedNow.group}` });
        return;
      }
      if (mod && key === 'v' && k.clip) {
        e.preventDefault();
        k.paste();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && k.selectedNow) {
        e.preventDefault();
        k.remove(k.selectedNow);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const selKey = selected ? `${selected.id}|${data?.sessions.find((x) => x.id === selected.id)?.slot}|${data?.sessions.find((x) => x.id === selected.id)?.day}|${data?.week}|${data?.total}` : '';
  useEffect(() => {
    if (!selected || !showOptions) { setOptions(null); return undefined; }
    let gone = false;
    api('GET', `/api/admin/planning/sessions/${selected.id}/options${wishMode === 'ignore' ? '?wishes=0' : ''}`)
      .then((r) => { if (!gone) setOptions({ id: selected.id, list: r.options }); })
      .catch(() => { if (!gone) setOptions(null); });
    return () => { gone = true; };
  }, [selKey, showOptions, wishMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const ghostKey = `${filter}|${data?.week}|${data?.level}|${data?.total}|${allLevels}|${data?.room?.name || ''}`;
  useEffect(() => {
    if (!filter.startsWith('t:') || !allLevels || !data?.week || data.room) { setGhosts([]); return undefined; }
    let gone = false;
    api('GET', `/api/admin/planning/teacher-week?teacher=${filter.slice(2)}&week=${data.week}`)
      .then((r) => { if (!gone) setGhosts(r.sessions.filter((x) => x.level !== data.level)); })
      .catch(() => { if (!gone) setGhosts([]); });
    return () => { gone = true; };
  }, [ghostKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = boxRef.current;
    if (!el || !data) return undefined;
    const fit = () => {
      const rowsN = Math.max(1, Math.round((Math.max(data.grid.last, 19 * 60) - data.grid.open) / STEP));
      const h = el.clientHeight - 24; // en-tête des jours
      const px = Math.max(10, Math.min(20, Math.floor(h / rowsN)));
      setRowPx((v) => (v === px ? v : px));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [data?.level, data?.week, panel, Boolean(data)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Séance en conflit (ou règle à revoir) sélectionnée : sa bulle d'explication
  useEffect(() => {
    if (!selected) return;
    const s0 = data?.sessions.find((x) => x.id === selected.id);
    const msgs = s0 ? [...s0.conflicts, ...(s0.rules || [])] : [];
    if (msgs.length) setBubble((b) => (b?.id === s0.id ? b : { id: s0.id, messages: msgs, revert: null }));
  }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cliquer à côté (hors séance, panneau, cases colorées, menus) désélectionne la séance
  useEffect(() => {
    if (!selected) return undefined;
    const onDown = (e) => {
      if (e.button !== 0 || e.target.closest?.('.session, [data-keep-sel], [role="menu"], [role="dialog"]')) return;
      setSelected(null);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [selected]);

  if (!data) return <Loading error={error} />;

  /** Envoie une modification ; en cas de règle enfreinte, propose de la faire quand même. */
  // place : (réponse) => { id, revert } — la modification est faite tout de suite ; la séance passe en rouge (ou orange)
  // et une bulle, posée sur elle, explique la règle enfreinte et propose d'annuler. Sinon : alerte en haut (repli).
  const send = async (fn, label, place = null) => {
    try {
      await fn(false);
      setConflict(null);
      setBubble(null);
      clear();
      await load();
    } catch (e) {
      if (e.status === 409 && e.body?.error === 'stale') { setSelected(null); await load(); run(() => Promise.reject(e)); return; }
      if (e.status === 409 && e.body?.conflicts && place) {
        try {
          const r = await fn(true);
          await load();
          const { id, revert } = place(r);
          setBubble({ id, messages: e.body.conflicts, revert });
        } catch (e2) { run(() => Promise.reject(e2)); }
        return;
      }
      if (e.status === 409 && e.body?.conflicts) setConflict({ messages: e.body.conflicts, retry: async () => { await fn(true); setConflict(null); load(); }, label });
      else run(() => Promise.reject(e));
    }
  };
  const update = (s, body, label = 'Faire quand même') =>
    send(async (force) => {
      await api('PUT', `/api/admin/planning/sessions/${s.id}`, { ...body, force, from: { week: s.week, day: s.day, slot: s.slot } });
      // mémorisé pour « Annuler » (Ctrl+Z)
      setUndo((u) => [{ id: s.id, before: { week: s.week, day: s.day, slot: s.slot, room: s.room ?? null, locked: s.locked }, after: { week: body.week ?? s.week, day: body.day ?? s.day, slot: body.slot ?? s.slot } }, ...u].slice(0, 30));
    }, label, body.week && body.week !== s.week ? null : () => ({ id: s.id, revert: () => undoLastRef.current() }));
  undoLastRef.current = () => undoLast();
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
    setTouched((t) => new Set(t).add(item.assignmentId)) || send((force) => api('POST', '/api/admin/planning/sessions', { assignmentId: item.assignmentId, week: data.week, day: dayKey, slot, room, force }), 'Placer quand même',
      (r) => ({ id: r.id, revert: async () => { await api('DELETE', `/api/admin/planning/sessions/${r.id}`); await load(); } }));

  const compare = (lvl) => run(() => api('POST', '/api/admin/planning/scenarios', { level: lvl }), null)
    .then((r) => r && setScenarios({ level: lvl, list: r.scenarios }));
  const applyScenario = (sc) => {
    const lvl = scenarios.level;
    if (!window.confirm(`Appliquer « ${sc.title} » ${lvl === 'all' ? 'à tous les niveaux' : `à ${lvl}`} ?\n\nLes séances non verrouillées seront replacées ; les séances verrouillées (cadenas) sont conservées.`)) return;
    setScenarios(null);
    run(() => api('POST', '/api/admin/planning/generate', { level: lvl, scenario: sc.id }), (r) => `${sc.title} appliqué : ${fmtH(r.placedHours)} placées.${r.unplaced.length ? ` ${r.unplaced.length} enseignement(s) incomplet(s) : voir « À placer ».` : ' Tout est placé.'}`)
      .then((r) => { if (r) { setUnplaced(r.unplaced); setWarnings([...(r.notRespected || []).map((n) => `Non respecté (${n.count} séance(s)) : ${n.label} — ${n.items.join(', ')}`), ...r.warnings]); load(lvl === 'all' ? data.level : lvl, null); } });
  };
  const generate = (lvl) => {
    const all = lvl === 'all';
    if (!window.confirm(all ? 'Générer tous les niveaux d’un coup ?\n\nLes séances non verrouillées seront replacées ; les séances verrouillées sont conservées.'
      : `${data.total ? 'Recalculer' : 'Générer'} la proposition pour ${data.level} ?\n\nLes séances non verrouillées seront replacées ; les séances verrouillées (cadenas) sont conservées.`)) return;
    run(() => api('POST', '/api/admin/planning/generate', { level: lvl }), (r) => `${fmtH(r.placedHours)} placées${r.evals ? `, ${r.evals} évaluation(s)` : ''}.${r.unplaced.length ? ` ${r.unplaced.length} enseignement(s) incomplet(s) : voir « À placer ».` : ' Tout est placé.'}`)
      .then((r) => { if (r) { setUnplaced(r.unplaced); setWarnings(r.warnings); load(data.level, null); } });
  };

  const days = data.days.filter((d) => !phone || d.key === day);
  const { open, last } = data.grid;
  const top = open;
  const bottom = Math.max(last, 19 * 60);
  const rows = (bottom - top) / STEP;
  const items = data.sessions.map((s) => ({ ...s, ...span(s.slot) }));
  // Filtre par onglet (promotion › parcours › TD › TP › sous-groupe, langues) : les séances de ce groupe,
  // et aussi les CM / TD / TP qu'il suit (mêmes étudiants). Filtre « t: » : un enseignant.
  const tabNames = filterNames(filter, data.groups || []);
  const langNames = new Set((data.groups || []).filter((g) => g.kind === 'lang').map((g) => g.name));
  // groupe de langue : « Langue · Espagnol débutant (TD1, TD2…) » ou « (toute la promotion) »
  const langWho = (name) => {
    const g = (data.groups || []).find((x) => x.name === name && x.kind === 'lang');
    if (!g) return '';
    const m = g.members || [];
    return !m.length || m.includes('*') ? 'toute la promotion' : m.map((x) => (x.startsWith('parcours:') ? `parcours ${x.slice(9)}` : x)).join(', ');
  };
  // sous-groupes de l'onglet (TP d'un TD, moitiés d'un TP) : une colonne chacun
  const tabParts = (() => {
    if (!filter.startsWith('g:') || showOthers) return null;
    const name = filter.slice(2);
    const me = (data.groups || []).find((g) => g.name === name);
    if (!me || me.kind === 'lang') return null;
    const kids = (data.groups || []).filter((g) => g.parent === name && (me.type === 'TD' ? g.type === 'TP' && !g.kind : g.kind === 'sub')).map((g) => g.name);
    return kids.length >= 2 ? kids : null;
  })();
  const inTab = (group, shared) => !tabNames || tabNames.has(group) || (shared || []).some((n) => tabNames.has(n));
  const matchesRoom = (s) => !roomF || data.room || (roomF === '-' ? !s.room : s.room === roomF);
  const matches = (s) => matchesRoom(s) && (!filter || (filter.startsWith('t:') ? String(s.teacherId) === filter.slice(2) || (s.co || []).some((x) => String(x.id) === filter.slice(2)) : inTab(s.group, data.audience?.[s.id])));
  // Infos de l'onglet sélectionné : « À placer » et décompte des heures limités à ce qui le concerne
  const matchesA = (a) => !filter || (filter.startsWith('t:') ? String(a.teacherId) === filter.slice(2) : inTab(a.group, data.assignmentGroups?.[a.assignmentId]));
  const wIdx = data.weeks.findIndex((w) => w.week === data.week);
  const goWeek = (w) => { setSelected(null); setSuggest(null); load(data.level, w); };
  // aller à une séance en conflit : sa semaine, l'onglet de son groupe (ou toute la promotion), séance sélectionnée
  const goConflict = (c) => {
    setPanel(null);
    const g = (data.groups || []).find((x) => x.name === String(c.group).split('#')[0]);
    setFilter(g ? `g:${g.name}` : '');
    setSuggest(null);
    load(data.level, c.week).then(() => {
      setSelected({ id: c.id });
      setTimeout(() => document.getElementById(`s-${c.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 150);
    });
  };
  // Liens dans les séances : un clic sur l'enseignant, le groupe ou la salle affiche son emploi du temps
  const goTeacher = (s) => { setSelected(null); setSuggest(null); setFilter(`t:${s.teacherId}`); if (data.room) load(data.level, data.week, null); };
  const goGroup = (s) => {
    setSelected(null); setSuggest(null);
    const lvl = data.levels.find((l) => l.key === s.semester)?.level || data.level;
    const tab = (data.groups || []).some((g) => g.name === s.group) || lvl !== data.level;
    setFilter(s.type === 'CM' && !tab ? '' : `g:${s.group}`);
    if (data.room || lvl !== data.level) load(lvl, data.week, null);
  };
  const goRoom = (s) => { if (!s.room) return; setSelected(null); setSuggest(null); setFilter(''); setRoomF(''); load(data.level, data.week, s.room); };
  const weekMonday = data.weeks.find((w) => w.week === data.week)?.monday;
  const dayDate = (key) => { const i = data.days.findIndex((d) => d.key === key); return weekMonday && i >= 0 ? ddmm(weekMonday, i) : ''; };
  // « À placer » dans un onglet (parcours, TD…) : d'abord les cours de cet onglet, puis ceux communs à toute la promotion
  const missingHere = data.missing.filter(matchesA);
  const missingOwn = tabNames ? missingHere.filter((m) => tabNames.has(m.group)) : missingHere;
  const missingShared = tabNames ? missingHere.filter((m) => !tabNames.has(m.group)) : [];
  // « Une séance en plus » : les cours de l'onglet déjà entièrement placés (2e séance dans la semaine, rattrapage…)
  const missingIds = new Set(data.missing.map((m) => m.assignmentId));
  const extraAll = data.tally.assignments.filter((a) => matchesA(a) && !missingIds.has(a.assignmentId))
    .map((a) => {
      const s0 = data.sessions.find((x) => x.assignmentId === a.assignmentId);
      const t = s0 ? span(s0.slot) : null;
      const minutes = t ? t.end - t.start : 90;
      return { ...a, minutes, planned: (a.placed || 0) + minutes / 60, placed: a.placed || 0 };
    })
    .sort((x, y) => `${x.teacher}${x.code}`.localeCompare(`${y.teacher}${y.code}`));
  const extraOwn = extraAll.filter((a) => !tabNames || tabNames.has(a.group));
  const extraShared = tabNames ? extraAll.filter((a) => !tabNames.has(a.group)) : [];
  const selectedNow = selected ? data.sessions.find((x) => x.id === selected.id) : null;
  keysRef.current = {
    selectedNow, clip,
    remove: (s) => window.confirm(`Supprimer la séance ${s.code} ${s.type} ${s.group} ?`) && run(() => api('DELETE', `/api/admin/planning/sessions/${s.id}`), 'Séance supprimée.').then(() => { setSelected(null); load(); }),
    paste: () => {
      // où coller : la case sous la souris, sinon la plage sélectionnée, sinon même jour et même heure
      const at = hoverRef.current || (sel ? { day: sel.day, start: sel.start } : { day: clip.day, start: clip.start });
      const slot = slotOf(at.start, at.start + clip.minutes);
      if (clip.cut) {
        const c0 = clip;
        setClip(null);
        return send((force) => api('PUT', `/api/admin/planning/sessions/${c0.id}`, { week: data.week, day: at.day, slot, force }), 'Déplacer quand même',
          () => ({ id: c0.id, revert: async () => { await api('PUT', `/api/admin/planning/sessions/${c0.id}`, { week: c0.week, day: c0.day, slot: c0.slot, force: true }); await load(); } }));
      }
      return send((force) => api('POST', '/api/admin/planning/sessions', { assignmentId: clip.assignmentId, week: data.week, day: at.day, slot, room: clip.room, force }), 'Coller quand même',
        (r) => ({ id: r.id, revert: async () => { await api('DELETE', `/api/admin/planning/sessions/${r.id}`); await load(); } }));
    },
  };
  const teacherOptions = [...new Map(data.tally.teachers.map((t) => [t.teacherId, t.teacher])).entries()];
  const groupOptions = [...new Set(data.tally.assignments.map((a) => a.group))].sort();
  // Portée de l'impression / de l'export « toutes les semaines » : ce qui est affiché (salle, enseignant, groupe ou niveau)
  const allWeeksQuery = new URLSearchParams(data.room ? { room: data.room.name }
    : filter.startsWith('t:') ? { teacher: filter.slice(2) }
      : filter.startsWith('g:') ? { level: data.level, group: filter.slice(2) }
        : tabNames ? { level: data.level, groups: [...tabNames].join(',') }
        : { level: data.level }).toString();

  /* ---------- glisser / redimensionner ---------- */
  const startDrag = (e, s, mode) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const grid0 = gridRef.current.getBoundingClientRect();
    const colW = (grid0.width - 56) / days.length;
    // position du pointeur dans la grille (et non à l'écran) : reste juste si la page défile à la molette pendant le glisser
    const off0 = e.clientY - grid0.top;
    const ghost = { id: s.id, day: s.day, start: s.start, end: s.end };
    let moved = false;
    let dropWeek = null; // semaine visée dans la frise du bas
    let last = e;
    const el = document.getElementById(`s-${s.id}`);
    const onMove = (ev) => {
      last = ev;
      const grid = gridRef.current.getBoundingClientRect();
      const dy = Math.round((ev.clientY - grid.top - off0) / ROW) * STEP;
      if (Math.abs(ev.clientY - grid.top - off0) > 3) moved = true;
      if (mode === 'move') {
        const tile = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-week]');
        const wk = tile ? Number(tile.dataset.week) : null;
        if (wk !== dropWeek) {
          document.querySelectorAll('[data-week].drop-target').forEach((t) => t.classList.remove('drop-target'));
          if (tile && wk !== s.week) tile.classList.add('drop-target');
          dropWeek = wk;
        }
        // étiquette qui suit le pointeur au-dessus de la frise des semaines (la séance reste dans la grille)
        let badge = document.getElementById('drag-badge');
        if (dropWeek && dropWeek !== s.week) {
          if (!badge) { badge = document.createElement('div'); badge.id = 'drag-badge'; document.body.appendChild(badge); }
          badge.textContent = `${s.code} ${s.type} ${s.group} → semaine ${dropWeek}`;
          badge.style.left = `${ev.clientX + 14}px`;
          badge.style.top = `${ev.clientY + 14}px`;
          el.classList.add('dragging');
          el.style.opacity = '0.35';
          return;
        }
        badge?.remove();
        el.style.opacity = '';
      }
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
    const onScroll = () => onMove(last);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('scroll', onScroll, true);
      el.classList.remove('dragging');
      document.querySelectorAll('[data-week].drop-target').forEach((t) => t.classList.remove('drop-target'));
      document.getElementById('drag-badge')?.remove();
      el.style.opacity = '';
      if (!moved) {
        setSelected(selected?.id === s.id ? null : s);
        return;
      }
      el.style.transform = '';
      if (dropWeek && dropWeek !== s.week) {
        update(s, { week: dropWeek }, 'Déplacer quand même');
        return;
      }
      if (ghost.day === s.day && ghost.start === s.start && ghost.end === s.end) return;
      update(s, { day: ghost.day, slot: slotOf(ghost.start, ghost.end) }, mode === 'move' ? 'Déplacer quand même' : 'Changer la durée quand même');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('scroll', onScroll, true);
  };

  /* ---------- sélectionner une plage horaire en glissant (puis menu : bloquer, placer…) ---------- */
  const openMenu = (m) => { menuAt.current = Date.now(); setMenu(m); };
  const startSelect = (e, dayKey) => {
    if (e.button !== 0 || adding || e.pointerType === 'touch' || e.target.closest('.session')) return;
    e.preventDefault();
    const col = e.currentTarget;
    // toujours la position actuelle de la colonne : la sélection reste juste si la page défile à la molette
    const at = (y) => Math.min(bottom, Math.max(top, top + Math.round((y - col.getBoundingClientRect().top) / ROW) * STEP));
    const a0 = Math.min(bottom - STEP, top + Math.floor((e.clientY - col.getBoundingClientRect().top) / ROW) * STEP);
    let cur = { day: dayKey, start: a0, end: a0 + STEP };
    let moved = false;
    let lastY = e.clientY;
    const onMove = (ev) => {
      lastY = ev.clientY;
      if (Math.abs(at(ev.clientY) - a0) >= STEP || Math.abs(ev.clientY - e.clientY) > 4) moved = true;
      if (!moved) return;
      const m = at(ev.clientY);
      cur = { day: dayKey, start: Math.min(a0, m), end: Math.max(a0 + STEP, m) };
      setSel(cur);
    };
    const onScroll = () => onMove({ clientY: lastY });
    const onUp = (ev) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('scroll', onScroll, true);
      if (!moved) { setSel(null); return; }
      setSel(cur);
      openMenu({ x: ev.clientX, y: ev.clientY, ...cur, range: true });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('scroll', onScroll, true);
  };
  // Créneaux bloqués visibles dans la vue affichée (niveau et ses groupes, enseignant filtré, salle)
  const viewBlocks = (data.blocks || []).filter((b) => {
    if (data.room) return b.scope === 'room' && b.ref === data.room.name;
    if (b.scope === 'level') return b.ref === data.semester;
    if (b.scope === 'group') return b.ref.startsWith(`${data.semester}|`);
    if (b.scope === 'teacher') return filter === `t:${b.ref}` || (selected && String(data.sessions.find((x) => x.id === selected.id)?.teacherId) === b.ref);
    return false;
  });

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
      const r = await api('GET', `/api/admin/planning/suggest?assignmentId=${item.assignmentId}&week=${data.week}${wishMode === 'ignore' ? '&wishes=0' : ''}`);
      setSuggest({ item, list: r.suggestions });
    } catch (e) {
      setSuggest(null);
      run(() => Promise.reject(e));
    }
  };

  ROW = rowPx;
  const missingHours = data.missing.reduce((h, m) => h + m.planned - m.placed, 0);
  const openMemos = memos.filter((m) => !m.done && (!m.level || m.level === data.level));
  const TABS = [
    ['bord', 'Tableau de bord', null],
    ['placer', 'À placer', missingOwn.length || null],
    ['suggestions', 'Suggestions', null],
    ['heures', 'Heures', null],
    ['verifier', 'Points à vérifier', warnings.length || null],
    ['exporter', 'Exporter', null],
    ['memos', 'Mémos', openMemos.length || null],
  ];
  const genItems = [
    [`${data.total ? 'Recalculer' : 'Générer'} ${data.level}`, () => generate(data.level), !data.assignments],
    ['Générer tous les niveaux', () => generate('all'), false],
    [`3 scénarios (${data.level})`, () => compare(data.level), !data.assignments],
    ['3 scénarios, tous niveaux', () => compare('all'), false],
    ['Ordre de placement', () => run(() => api('GET', `/api/admin/planning/order?level=${encodeURIComponent(data.level)}`), null).then((r) => r && setOrder({ level: data.level, ...r })), false],
  ];
  return (
    <div className="planning-compact space-y-1.5">
      {/* Une seule barre : niveau, outils (listes qui s'ouvrent par-dessus la grille), génération, enregistrement */}
      <div ref={barRef} className="relative print:hidden">
        <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 pb-1">
          <h1 className="sr-only">Emploi du temps</h1>
          <Segmented name="Niveau" value={data.level} onChange={(l) => { setUnplaced(null); setWarnings([]); setSelected(null); setAdding(null); setFilter(''); clear(); load(l, null); }}
            options={data.levels.map((l) => ({ value: l.level, label: l.level }))} />
          <span className="mx-1 h-4 w-px bg-slate-200" />
          {TABS.map(([k, label, n]) => (
            <button key={k} type="button" aria-expanded={panel === k}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12.5px] font-semibold ${panel === k ? 'bg-blue-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
              onClick={() => { setGenMenu(false); setPanel(panel === k ? null : k); }}>
              {k === 'memos' && <StickyNote className="size-3.5" />}{label}
              {n ? <span className={`rounded-full px-1.5 text-[10.5px] ${panel === k ? 'bg-white/25' : k === 'verifier' ? 'bg-amber-100 text-amber-900' : k === 'memos' ? 'bg-yellow-200 text-yellow-900' : 'bg-blue-100 text-blue-900'}`}>{n}</span> : ''}
              <ChevronDown className={`size-3 opacity-60 transition ${panel === k ? 'rotate-180' : ''}`} />
            </button>
          ))}
          <span className="flex-1" />
          {clip && (
            <span className="inline-flex max-w-40 items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11.5px] font-semibold text-blue-900" title={`${clip.label} — Ctrl+V : coller là où est la souris (ou même jour, même heure dans la semaine affichée)`}>
              <span className="truncate">{clip.cut ? 'Coupé' : 'Copié'} · Ctrl+V</span>
              <button type="button" aria-label="Vider" className="text-blue-900/60 hover:text-blue-900" onClick={() => setClip(null)}><X className="size-3" /></button>
            </span>
          )}
          <span className="text-[11.5px] text-slate-500" title={`${fmtH(data.hoursPlaced)} placées · ${fmtH(missingHours)} à placer`}>
            <span className={missingHours ? 'text-amber-700' : ''}>{fmtH(missingHours)} à placer</span>
            {conflictList?.length ? (
              <button type="button" className="ml-1 rounded-full bg-red-100 px-2 py-0.5 font-semibold text-red-800 hover:bg-red-200" title="Voir la liste des conflits et aller à la séance"
                onClick={() => { setGenMenu(false); setPanel(panel === 'conflits' ? null : 'conflits'); }}>
                {conflictList.length} conflit{conflictList.length > 1 ? 's' : ''} ▾
              </button>
            ) : ''}
          </span>
          <div className="relative">
            <Button size="sm" disabled={action.busy} onClick={() => { setPanel(null); setGenMenu(!genMenu); }}>
              {action.busy ? 'Calcul…' : `${data.total ? 'Recalculer' : 'Générer'}`} <ChevronDown className="ml-0.5 inline size-3.5" />
            </Button>
            {genMenu && (
              <div className="absolute right-0 top-full z-50 mt-1 w-60 rounded-xl bg-white p-1 text-[13px] shadow-xl ring-1 ring-slate-200">
                {genItems.map(([label, fn, dis]) => (
                  <button key={label} type="button" disabled={dis || action.busy} onClick={() => { setGenMenu(false); fn(); }}
                    className="block w-full rounded-lg px-3 py-1.5 text-left hover:bg-slate-100 disabled:opacity-40">{label}</button>
                ))}
              </div>
            )}
          </div>
          <span className="text-[11.5px] text-slate-500" title="Chaque modification est enregistrée dès qu’elle est faite, et apparaît chez vos collègues en quelques secondes.">
            {remoteNote ? <span className="font-semibold text-blue-900">↻ {remoteNote.replace('Mis à jour par ', '')}</span> : '✓'}
          </span>
          <Button id="undo-btn" size="sm" variant="secondary" disabled={!undo.length} onClick={undoLast} title="Annuler la dernière modification (Ctrl+Z)">↶</Button>
        </div>
      {panel && (
        <Card className="absolute left-0 right-0 top-full z-40 mt-1 max-h-[70vh] space-y-2 overflow-auto p-3 pt-2 text-[13px] shadow-2xl ring-1 ring-slate-200">
          <div className="sticky -top-2 z-10 -mx-3 -mt-2 flex items-center justify-between bg-white px-3 py-1.5">
            <span className="text-[13px] font-semibold text-slate-800">{panel === 'conflits' ? `Conflits (${conflictList?.length || 0})` : TABS.find(([k]) => k === panel)?.[1]}</span>
            <button type="button" onClick={() => setPanel(null)} aria-label="Fermer" title="Fermer (Échap)"
              className="grid size-6 place-items-center rounded-full bg-red-50 text-red-600 hover:bg-red-100"><X className="size-3.5" /></button>
          </div>
          {panel === 'conflits' && (
            <div className="space-y-1">
              <p className="text-[12px] text-slate-500">Toutes les semaines de {data.level}. Cliquez sur un conflit pour ouvrir sa semaine, l’emploi du temps du groupe et la séance.</p>
              {!conflictList?.length && <p className="text-[13px] text-emerald-700">Aucun conflit.</p>}
              <ul className="divide-y divide-slate-100">
                {(conflictList || []).map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => goConflict(c)} className="w-full rounded-lg px-2 py-1.5 text-left hover:bg-red-50">
                      <span className="font-semibold text-slate-900">S{c.week} · {data.days.find((d) => d.key === c.day)?.label || c.day} {c.slot.replace('-', '–')}</span>
                      <span className="text-slate-600"> · {c.code} {c.type} {c.group} · {c.teacher}</span>
                      <span className="block text-[12px] text-red-700">{c.messages.join(' · ')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {panel === 'memos' && <MemosPanel memos={memos} setMemos={setMemos} level={data.level} week={data.week} />}
          {panel === 'bord' && (
            <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label="Enseignements" value={data.assignments} />
        <Stat label="Heures placées" value={fmtH(data.hoursPlaced)} tone="green" />
        <Stat label="Heures à placer" value={fmtH(data.missing.reduce((h, m) => h + m.planned - m.placed, 0))} tone={data.missing.length ? 'amber' : 'slate'} />
        <button type="button" className="rounded-2xl text-left ring-red-300 hover:ring-2" title="Voir la liste et aller à la séance" onClick={() => setPanel('conflits')}>
          <Stat label="Séances en conflit ›" value={conflictList ? conflictList.length : '…'} tone={conflictList?.length ? 'red' : 'slate'}
            hint={`toutes les semaines · ${data.sessions.filter((s) => s.conflicts.length).length} cette semaine — cliquer pour la liste`} />
        </button>
      </div>

              <div className="flex flex-wrap items-center gap-2">
        {data.rules && !data.room && (
          <span className="inline-flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-[13px] text-slate-700" title="S’applique à la prochaine génération (et aux scénarios). Les séances verrouillées gardent leur salle.">
              Salles :
              <select aria-label="Salles à la génération" className="rounded-lg px-2 py-1 text-[13px] ring-1 ring-slate-300" value={data.rules.roomMode || 'all'} disabled={action.busy}
                onChange={(e) => run(() => api('PUT', '/api/admin/planning/room-mode', { roomMode: e.target.value }), 'Mode de salles enregistré : il s’applique à la prochaine génération.')
                  .then((r) => r && setData((d) => ({ ...d, rules: r.rules })))}>
                <option value="all">selon les vœux</option>
                <option value="essential">CM en amphi + informatique</option>
                <option value="none">sans salle pour tous</option>
              </select>
            </label>
            {data.lockStats && (
              <>
                <Button size="sm" variant="secondary" disabled={action.busy || !data.lockStats.total || data.lockStats.locked === data.lockStats.total}
                  title="Verrouille toutes les séances de ce niveau : elles ne bougeront plus aux prochaines générations (on construit niveau par niveau)"
                  onClick={() => run(() => api('POST', '/api/admin/planning/lock-level', { level: data.level, locked: true }), `${data.level} verrouillé : passez au niveau suivant.`).then((r) => r && setData((d) => ({ ...d, lockStats: r, sessions: d.sessions.map((s) => ({ ...s, locked: true })) })))}>
                  <Lock size={14} strokeWidth={2} className="mr-1 inline -mt-0.5" aria-hidden="true" />Verrouiller {data.level}{data.lockStats.total ? ` (${data.lockStats.locked}/${data.lockStats.total})` : ''}
                </Button>
                {data.lockStats.locked > 0 && (
                  <Button size="sm" variant="ghost" disabled={action.busy}
                    onClick={() => window.confirm(`Déverrouiller toutes les séances de ${data.level} ? Elles pourront être déplacées par la prochaine génération.`)
                      && run(() => api('POST', '/api/admin/planning/lock-level', { level: data.level, locked: false }), `${data.level} déverrouillé.`).then((r) => r && setData((d) => ({ ...d, lockStats: r, sessions: d.sessions.map((s) => ({ ...s, locked: false })) })))}>
                    Déverrouiller
                  </Button>
                )}
              </>
            )}
          </span>
        )}
        {data.rules && (
          <Link to="../calendrier#regles-edt" className="text-[12px] text-slate-500 hover:underline" title="Modifier les règles (Calendrier › Règles de l’emploi du temps)">
            Règles : pause déjeuner {data.rules.lunchMin ? `≥ ${fmtH(data.rules.lunchMin / 60)} entre ${(data.rules.lunchFrom || '11:30').replace(':', 'h')} et ${(data.rules.lunchTo || '14:00').replace(':', 'h')}` : 'libre'} · {data.rules.maxDailyHours ? `${data.rules.maxDailyHours} h de cours max par jour (hors pauses)` : 'pas de maximum par jour'} · {data.rules.spread === 'early' ? 'cours démarrés au plus tôt' : 'départs de cours échelonnés'} — modifier
          </Link>
        )}
              </div>
              <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
                <span className="font-semibold text-slate-700">Supprimer :</span>
                <Button size="sm" variant="secondary" disabled={action.busy || !data.total}
                  title="Les séances verrouillées restent ; tout le reste de ce niveau est retiré"
                  onClick={() => window.confirm(`Supprimer toutes les séances NON verrouillées de ${data.level} ? Les séances verrouillées restent.`)
                    && run(() => api('POST', '/api/admin/planning/clear', { level: data.level, keepLocked: true }), `Séances non verrouillées de ${data.level} supprimées.`).then(() => load(data.level, null))}>
                  Séances non verrouillées de {data.level}
                </Button>
                <Button size="sm" variant="secondary" disabled={action.busy}
                  onClick={() => window.confirm('Supprimer toutes les séances NON verrouillées de TOUS les niveaux ? Les séances verrouillées restent.')
                    && run(() => api('POST', '/api/admin/planning/clear', { level: 'all', keepLocked: true }), 'Séances non verrouillées supprimées dans tous les niveaux.').then(() => load(data.level, null))}>
                  Séances non verrouillées de tous les niveaux
                </Button>
                {data.total > 0 && (
                  <Button variant="danger" size="sm" disabled={action.busy}
                    onClick={() => window.confirm(`Effacer toutes les séances de ${data.level}, y compris les verrouillées ?`) &&
                      run(() => api('POST', '/api/admin/planning/clear', { level: data.level }), 'Emploi du temps du niveau effacé.').then(() => load(data.level, null))}>
                    Tout effacer ({data.level}, verrouillées comprises)
                  </Button>
                )}
              </div>
            </div>
          )}
          {panel === 'placer' && (
            missingHere.length === 0 ? <p className="text-slate-500">Tout est placé{filter ? ` pour ${filterLabel(filter, teacherOptions)}` : ''}.</p> : (
              <div className="space-y-2">
                <p className="font-semibold">À placer ({missingOwn.length}){filter ? <span className="font-normal text-slate-500"> · {filterLabel(filter, teacherOptions)}</span> : ''}</p>
              {missingOwn.length === 0 && <p className="text-[13px] text-slate-500">Tout ce qui est propre à cet onglet est placé.</p>}
              <ul className="grid gap-2 text-[12.5px] sm:grid-cols-2 xl:grid-cols-3">
                {[...missingOwn, ...(sharedOpen ? missingShared : [])].map((m, i) => {
                  const why = unplaced?.find((u) => u.assignmentId === m.assignmentId)?.reason;
                  const open = suggest?.item.assignmentId === m.assignmentId;
                  const det = detail === m.assignmentId;
                  const done = touched.has(m.assignmentId);
                  return (
                    <li key={m.assignmentId} className={`rounded-lg p-2 ${done ? 'bg-slate-100 text-slate-400' : 'bg-slate-50'} ${i === missingOwn.length ? 'mt-3' : ''}`}>
                      {/* 3 lignes au plus ; le détail s'ouvre d'un clic */}
                      <button type="button" className="block w-full text-left" onClick={() => setDetail(det ? null : m.assignmentId)} aria-expanded={det}
                        title={det ? 'Masquer le détail' : 'Voir le détail'}>
                        <span className="flex items-center gap-1.5">
                          <span className={`size-2 shrink-0 rounded-full ${done ? 'bg-slate-300' : (TYPE_STYLE[m.type] || TYPE_STYLE.TD).dot}`} />
                          <span className="truncate font-semibold">{m.code} {m.type} {m.group}</span>
                          {done && <span className="ml-auto shrink-0 text-[11px] font-semibold">✓ traité</span>}
                        </span>
                        <span className={`block truncate ${done ? '' : 'text-slate-600'}`}>{m.teacher} · reste {fmtH(m.planned - m.placed)} / {fmtH(m.planned)}</span>
                        {why && <span className={`block ${det ? '' : 'truncate'} text-[12px] ${done ? '' : 'text-slate-500'}`}>{why}</span>}
                      </button>
                      {det && (
                        <div className="mt-1 space-y-0.5 rounded-md bg-white px-2 py-1.5 text-[12px] text-slate-600 ring-1 ring-slate-200">
                          {m.title && <div><b>{m.code}</b> — {m.title}</div>}
                          <div>Placé : {fmtH(m.placed)} sur {fmtH(m.planned)}{m.minutes ? ` · séances de ${fmtH(m.minutes / 60)}` : ''}</div>
                          {!why && <div>Pas encore placé (lancez la génération ou placez à la main).</div>}
                        </div>
                      )}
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
              {missingShared.length > 0 && (
                <button type="button" className="text-[13px] font-semibold text-blue-900" onClick={() => setSharedOpen((v) => !v)}>
                  {sharedOpen ? '▾' : '▸'} Cours communs à toute la promotion ({missingShared.length}) — {sharedOpen ? 'masquer' : 'afficher'}
                </button>
              )}
              </div>
            )
          )}
          {panel === 'suggestions' && (
            <div className="max-w-3xl space-y-2">
            <Segmented name="Vœux" value={wishMode} onChange={setWishMode}
              options={[{ value: 'respect', label: 'Selon les vœux' }, { value: 'ignore', label: 'Sans les vœux' }]} />
            <p className="text-[12px] text-slate-500">
              {wishMode === 'respect' ? 'Seuls les créneaux qui respectent la fiche de l’enseignant (créneaux impossibles, horaires, jours, heures par jour, pauses) sont proposés.'
                : 'La fiche de l’enseignant ne bloque plus les propositions. Les cours déjà placés, les blocages, les jours fériés, les absences et la pause déjeuner minimale restent respectés.'}
            </p>
            <label className="flex items-center gap-1.5 text-[13px]"><input type="checkbox" checked={showOptions} onChange={(e) => setShowOptions(e.target.checked)} /> Colorer les autres créneaux quand je clique sur une séance</label>
            </div>
          )}
          {panel === 'heures' && <Tally tally={filterTally(data.tally, matchesA)} filter={filter} setFilter={setFilter} label={filter ? filterLabel(filter, teacherOptions) : ''} />}
          {panel === 'verifier' && (
            warnings.length === 0 && !data.outside ? <p className="text-slate-500">Rien à vérifier pour l’instant (les points apparaissent après une génération).</p> : (
              <div className="space-y-2">
                {warnings.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-amber-950">{warnings.map((m) => <li key={m}>{m}</li>)}</ul>}
      {data.outside > 0 && <Alert tone="warning">{data.outside} séance(s) tombent sur des semaines qui ne sont plus des semaines de cours de {data.level}. Recalculez ou effacez-les.</Alert>}
              </div>
            )
          )}
          {panel === 'exporter' && (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => window.print()} title="Imprimer la semaine affichée">Imprimer la semaine</Button>
              <a className="inline-flex h-8 items-center rounded-lg px-2.5 text-sm font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50"
                href={`/api/admin/planning/print?${allWeeksQuery}`} target="_blank" rel="noreferrer"
                title="Toutes les semaines de ce qui est affiché (onglet, enseignant ou salle), une par page en A4 paysage. Dans l’application de bureau, un fichier PDF est enregistré puis ouvert.">PDF (toutes les semaines)</a>
              <a className="inline-flex h-8 items-center rounded-lg px-2.5 text-sm font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50"
                href={`/api/admin/planning/edt.xlsx?${allWeeksQuery}`} title="Classeur Excel : la liste des séances et une feuille par semaine">Excel (toutes les semaines)</a>
              <a className="inline-flex h-8 items-center rounded-lg px-2.5 text-sm font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50"
                href={`/api/admin/planning/summary${filter.startsWith('t:') ? `?teacher=${filter.slice(2)}` : ''}`} target="_blank" rel="noreferrer"
                title={filter.startsWith('t:') ? 'Liste détaillée de ses séances (dates, horaires, groupes, salles) et total par enseignement' : 'Une page par enseignant : liste détaillée de ses séances et total par enseignement'}>
                {filter.startsWith('t:') ? 'Résumé de l’enseignant (PDF)' : 'Résumé par enseignant (PDF)'}</a>
              <a className="inline-flex h-8 items-center rounded-lg px-2.5 text-sm font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50"
                href={`/api/admin/planning/summary.xlsx${filter.startsWith('t:') ? `?teacher=${filter.slice(2)}` : ''}`} title="Le même résumé en Excel : toutes les séances et un récapitulatif par enseignement">Résumé (Excel)</a>
              {filter.startsWith('t:') && (
                <a className="inline-flex h-8 items-center rounded-full bg-blue-900/10 px-3 text-[13px] font-semibold text-blue-900" href={`/api/admin/planning/teacher/${filter.slice(2)}.ics`}
                  title="Toutes les séances de cet enseignant, à importer dans Outlook, Google Agenda…">Agenda (.ics)</a>
              )}
              <Link to="../hyperplanning" className="inline-flex h-8 items-center rounded-lg px-2.5 text-sm font-semibold text-blue-900 ring-1 ring-blue-200 hover:bg-blue-50">Export Hyperplanning (format, essai, contrôle) →</Link>
            </div>
          )}
        </Card>
      )}
      </div>

      {!data.assignments && (
        <Alert tone="info" title="Rien à placer pour ce niveau">
          Remplissez d&apos;abord le <Link to="../repartition" className="font-semibold text-blue-900">tableau de répartition</Link> ({data.semester}) :
          chaque enseignement affecté devient des séances à placer.
        </Alert>
      )}
      <Feedback state={action} onClose={clear} />
      {conflict && (
        <Alert tone="warning" title="Cette modification enfreint des règles">
          <ul className="list-disc pl-5">{conflict.messages.map((m) => <li key={m}>{m}</li>)}</ul>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => conflict.retry().catch((e) => run(() => Promise.reject(e)))}>{conflict.label}</Button>
            <Button size="sm" variant="ghost" onClick={() => setConflict(null)}>Annuler</Button>
          </div>
        </Alert>
      )}


      <div>
        {data.weeks.length > 0 && (
          <Card className="print-area space-y-1 p-1.5 sm:p-2">
            <div className="hidden print:block text-[16px] font-semibold">{data.room ? `Occupation de la salle ${data.room.name}` : `Emploi du temps ${data.level}`} — semaine {data.week}{filter ? ` — ${filterLabel(filter, teacherOptions)}` : ''}</div>
            <div className="flex flex-wrap items-center gap-2 print:hidden">
              <Button size="sm" variant="secondary" disabled={wIdx <= 0} onClick={() => goWeek(data.weeks[wIdx - 1].week)} aria-label="Semaine précédente">‹</Button>
              <Select className="max-w-56" value={String(data.week)} onChange={(v) => goWeek(Number(v))}
                options={data.weeks.map((w) => ({ value: String(w.week), label: `Sem. ${w.week} · ${fmtMonday(w.monday)}${w.exam ? ' · éval.' : ''} (${w.count})` }))} />
              <Button size="sm" variant="secondary" disabled={wIdx >= data.weeks.length - 1} onClick={() => goWeek(data.weeks[wIdx + 1].week)} aria-label="Semaine suivante">›</Button>
              {/* Double filtre : groupe ou enseignant, et salle */}
              <Select className="max-w-60" value={filter.startsWith('t:') || filter.startsWith('g:') ? filter : ''} aria-label="Enseignant ou groupe"
                onChange={(v) => {
                  setSelected(null); setSuggest(null);
                  setFilter(v);
                  if (data.room) load(data.level, data.week, null);
                }}
                options={[{ value: '', label: 'Tous les enseignants (onglets de groupes)' },
                  ...teacherOptions.map(([id, n]) => ({ value: `t:${id}`, label: `Enseignant : ${n}` })),
                  ...groupOptions.filter((g) => !(data.groups || []).some((x) => x.name === g)).map((g) => ({ value: `g:${g}`, label: `Groupe : ${g}` }))]} />
              {!data.room && (
                <Select className="max-w-52" value={roomF} aria-label="Salle"
                  onChange={(v) => { setSelected(null); setSuggest(null); setRoomF(v); }}
                  options={[{ value: '', label: 'Toutes les salles' }, { value: '-', label: 'Sans salle / en ligne' }, ...data.rooms.map((n) => ({ value: n, label: `Salle : ${n}` }))]} />
              )}
              {roomF && roomF !== '-' && !data.room && (
                <button type="button" className="text-[13px] font-semibold text-blue-900 hover:underline" title="Toutes les séances de cette salle, tous niveaux confondus"
                  onClick={() => { setSelected(null); setSuggest(null); setFilter(''); load(data.level, data.week, roomF); }}>Occupation de {roomF} (tous niveaux) →</button>
              )}
              <span className="flex-1" />
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                {[['CM', 'CM'], ['TD', 'TD'], ['TP', 'TP'], ['EVAL', 'Évaluation (hors service)']].map(([k, l]) => (
                  <span key={k} className="inline-flex items-center gap-1.5"><span className={`size-2.5 rounded-sm ${TYPE_STYLE[k].dot}`} />{l}</span>
                ))}
                {data.evals > 0 && !data.room && <span>· {data.evals} évaluation(s) placée(s) pour {data.level}</span>}
              </div>
              {adding && (
                <span className="rounded-full bg-blue-50 px-3 py-1 text-[13px] text-blue-900">
                  Placer {adding.code} {adding.type} {adding.group} : cliquez à l’heure voulue
                  <button type="button" className="ml-2 font-semibold" onClick={() => setAdding(null)}>Annuler</button>
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
            {!data.room && !filter.startsWith('t:') && (
              <GroupTabs groups={data.groups || []} level={data.level} filter={filter} onPick={(v) => { setSelected(null); setSuggest(null); setFilter(v); }} />
            )}
            {(filter || roomF) && !data.room && (
              <div className="ml-auto flex flex-wrap items-center gap-3 self-end text-[11.5px] text-slate-600 print:hidden">
                <span title={filter && !filter.startsWith('t:') ? 'Avec les CM, TD et cours de langue que suivent aussi ces étudiants' : undefined}><b>{[filter && filterLabel(filter, teacherOptions), roomF && (roomF === '-' ? 'sans salle' : `salle ${roomF}`)].filter(Boolean).join(' · ')}</b> : {items.filter(matches).length} séance(s)</span>
                <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={showOthers} onChange={(e) => setShowOthers(e.target.checked)} /> Voir aussi les autres groupes en grisé</label>
                {filter.startsWith('t:') && (
                  <label className="inline-flex items-center gap-1.5" title="Ses séances des autres niveaux cette semaine, en pointillés (en rouge si elles se chevauchent)">
                    <input type="checkbox" checked={allLevels} onChange={(e) => setAllLevels(e.target.checked)} /> Ses cours des autres niveaux{allLevels && ghosts.length ? ` (${ghosts.length})` : ''}
                  </label>
                )}
                {filter.startsWith('t:') && (
                  <a className="font-semibold text-blue-900 hover:underline" target="_blank" rel="noreferrer" href={`/api/admin/planning/print?teacher=${filter.slice(2)}`}
                    title="Emploi du temps de l’enseignant, tous niveaux, toutes les semaines (imprimable)">Son EDT tous niveaux ↗</a>
                )}
                <button type="button" className="font-semibold text-blue-900" onClick={() => { setFilter(''); setRoomF(''); }}>Tout afficher</button>
              </div>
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
            {phone && <Segmented name="Jour" value={day} onChange={setDay} options={data.days.map((d) => ({ value: d.key, label: `${d.label.slice(0, 3)} ${dayDate(d.key)}` }))} />}

            {/* La grille occupe presque tout l'écran ; les jours restent visibles en haut */}
            <div ref={boxRef} className="overflow-auto print:h-auto print:overflow-visible" style={phone ? undefined : { height: boxH }}>
              <div ref={gridRef} className={`relative select-none ${phone ? '' : 'min-w-[860px]'}`}>
                <div className="sticky top-0 z-30 grid border-b border-slate-200 bg-white pb-0.5" style={{ gridTemplateColumns: `48px repeat(${days.length}, 1fr)` }}>
                  <div />
                  {days.map((d) => (
                    <div key={d.key} className="text-center text-[12px] font-semibold text-slate-600">{d.label} <span className="font-normal tabular-nums text-slate-500">{dayDate(d.key)}</span>
                      {tabParts && <div className="flex text-[9.5px] font-medium text-amber-800">{tabParts.map((p) => <span key={p} className="flex-1 border-l border-dashed border-amber-200 first:border-l-0">{p}</span>)}</div>}
                    </div>
                  ))}
                </div>
                <div className="relative grid" style={{ gridTemplateColumns: `48px repeat(${days.length}, 1fr)`, height: rows * ROW }}>
                  <div className="relative">
                    {Array.from({ length: rows }, (_, i) => top + i * STEP).filter((m) => m % 60 === 0).map((m) => (
                      <div key={m} className="absolute right-1.5 -translate-y-1/2 text-[10px] tabular-nums text-slate-400" style={{ top: ((m - top) / STEP) * ROW }}>{hhmm(m)}</div>
                    ))}
                  </div>
                  {days.map((d) => {
                    // filtre : seules les séances de l'onglet / de l'enseignant (le reste masqué, ou grisé sur demande)
                    const dayItems = items.filter((s) => s.day === d.key && (showOthers || matches(s)));
                    const dayGhosts = ghosts.filter((g) => g.day === d.key).map((g) => ({ ...g, ...span(g.slot), id: `g${g.id}` }));
                    const lay = tabParts ? partLayout([...dayItems, ...dayGhosts], tabParts)
                      : new Map([...lanes([...dayItems, ...dayGhosts])].map(([id, l]) => [id, { left: l.lane / l.lanes, width: 1 / l.lanes, dense: l.lanes }]));
                    return (
                      <div key={d.key} className={`relative border-l border-slate-100 ${adding ? 'cursor-copy bg-blue-50/40' : 'cursor-cell'}`}
                        onClick={(e) => clickGrid(e, d.key)}
                        onPointerDown={(e) => startSelect(e, d.key)}
                        onMouseMove={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          hoverRef.current = { day: d.key, start: Math.min(bottom - STEP, top + Math.floor((e.clientY - rect.top) / ROW) * STEP) };
                        }}
                        onMouseLeave={() => { hoverRef.current = null; }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          const rect = e.currentTarget.getBoundingClientRect();
                          const start = Math.min(bottom - STEP, top + Math.floor((e.clientY - rect.top) / ROW) * STEP);
                          // clic droit dans une plage déjà sélectionnée : menu de cette plage
                          const inSel = sel && sel.day === d.key && start >= sel.start && start < sel.end;
                          const range = inSel ? sel : { day: d.key, start, end: Math.min(bottom, start + 60) };
                          setSel(range);
                          openMenu({ x: e.clientX, y: e.clientY, ...range, range: true });
                        }}>
                        {Array.from({ length: rows }, (_, i) => (
                          (top + i * STEP) % 30 === 0 && <div key={i} className={`absolute inset-x-0 border-t ${(top + i * STEP) % 60 === 0 ? 'border-slate-200' : 'border-dashed border-slate-100'}`} style={{ top: i * ROW }} />
                        ))}
                        {tabParts?.slice(1).map((p, i) => <div key={p} className="pointer-events-none absolute inset-y-0 border-l border-dashed border-amber-200" style={{ left: `${((i + 1) / tabParts.length) * 100}%` }} />)}
                        {(data.rules?.lunchMin === 0 ? [] : [toMin(data.rules?.lunchFrom || '11:30')]).map((m) => <div key={m} className="pointer-events-none absolute inset-x-0 bg-amber-50/60" style={{ top: ((m - top) / STEP) * ROW, height: ((toMin(data.rules?.lunchTo || '14:00') - m) / STEP) * ROW }} title="Fenêtre du déjeuner" />)}
                        {(data.offDays || []).filter((o) => o.day === d.key).map((o) => (
                          <div key="off" className="pointer-events-none absolute inset-0 z-[1] bg-[repeating-linear-gradient(135deg,rgba(254,202,202,.75)_0_6px,rgba(255,255,255,.35)_6px_12px)] ring-1 ring-inset ring-red-300" title={o.label}>
                            <span className="absolute left-1 top-1 rounded bg-red-600 px-1.5 text-[10.5px] font-semibold text-white">⛔ {o.label}</span>
                          </div>
                        ))}
                        {tOff.filter((o) => o.day === d.key).map((o) => (
                          <div key={`t${o.start}`} className="pointer-events-none absolute inset-x-0 z-[1] overflow-hidden border-y border-red-200 bg-[repeating-linear-gradient(135deg,rgba(254,226,226,.85)_0_5px,rgba(255,255,255,.4)_5px_10px)] px-1 text-[10px] font-semibold text-red-700"
                            style={{ top: ((o.start - top) / STEP) * ROW, height: ((o.end - o.start) / STEP) * ROW }} title={`${o.why} · ${hhmm(o.start)}–${hhmm(o.end)}`}>
                            {(o.end - o.start) >= 45 && <span>{o.why}</span>}
                          </div>
                        ))}
                        {data.room?.busy.filter((b) => b.day === d.key).map((b) => {
                          const sp = span(b.slot);
                          return <div key={b.slot} className="pointer-events-none absolute inset-x-0 rounded-sm border border-slate-300 bg-[repeating-linear-gradient(45deg,#e2e8f0_0_4px,transparent_4px_9px)]"
                            style={{ top: ((sp.start - top) / STEP) * ROW, height: ((sp.end - sp.start) / STEP) * ROW }} title="Réservée (planning des salles)" />;
                        })}
                        {viewBlocks.filter((b) => b.day === d.key).map((b) => {
                          const bs = toMin(b.start);
                          const be = toMin(b.end);
                          return (
                            <div key={`b${b.id}`} className="block-zone absolute inset-x-0 flex items-end overflow-hidden rounded-sm border border-red-300 bg-[repeating-linear-gradient(135deg,rgba(254,226,226,.9)_0_5px,rgba(255,255,255,.6)_5px_10px)] px-1 text-[10.5px] font-semibold leading-tight text-red-800"
                              style={{ top: ((bs - top) / STEP) * ROW, height: ((be - bs) / STEP) * ROW }}
                              title={`Bloqué${b.label ? ` : ${b.label}` : ''}\n${b.scopeLabel} · ${hhmm(bs)}–${hhmm(be)}\n${b.weeks.length ? `Semaines ${b.weeks.join(', ')}` : 'Toutes les semaines'}\nClic droit pour modifier ou débloquer`}
                              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setSel(null); openMenu({ x: e.clientX, y: e.clientY, block: b }); }}>
                              <span className="truncate pb-0.5">⛔ {b.label || (b.with ? 'Occupé' : 'Bloqué')}{b.with ? ` · ${b.with}` : ''} · {b.scope === 'group' ? b.ref.split('|')[1] : b.scope === 'level' ? 'promo' : b.scopeLabel}</span>
                            </div>
                          );
                        })}
                        {sel?.day === d.key && (
                          <div className="pointer-events-none absolute inset-x-0.5 z-20 rounded-md border-2 border-blue-600 bg-blue-500/15"
                            style={{ top: ((sel.start - top) / STEP) * ROW, height: ((sel.end - sel.start) / STEP) * ROW }}>
                            <span className="absolute -top-5 left-0 rounded bg-blue-600 px-1.5 text-[11px] font-semibold text-white">{hhmm(sel.start)} – {hhmm(sel.end)}</span>
                          </div>
                        )}
                        {options && selectedNow && options.id === selectedNow.id && options.list.filter((o) => o.day === d.key).map((o) => {
                          const k = optionKind(o);
                          if (!k) return null;
                          return (
                            <button key={`o${o.start}`} type="button" data-keep-sel aria-label={`Déplacer ici : ${hhmm(o.start)}–${hhmm(o.end)}`} disabled={k === 'forbidden'}
                              className={`absolute inset-x-1 rounded-sm border-l-4 text-left text-[10px] font-semibold leading-none ${k === 'forbidden' ? 'cursor-not-allowed' : 'hover:z-30 hover:ring-2 hover:ring-blue-700'} ${OPTION_STYLE[k].cls}`}
                              style={{ top: ((o.start - top) / STEP) * ROW + 1, height: (30 / STEP) * ROW - 2 }}
                              title={`Déplacer ${selectedNow.code} ${selectedNow.type} ${selectedNow.group} ici : ${dayDate(o.day) ? `${data.days.find((x) => x.key === o.day)?.label} ${dayDate(o.day)} ` : ''}${hhmm(o.start)}–${hhmm(o.end)}\n${OPTION_STYLE[k].label}\nFiche : ${WISH_LABEL[o.wish] || o.wish}${o.room ? ` · salle ${o.room}` : ''}${o.problems.length ? `\n⚠ ${o.problems.join('\n⚠ ')}` : ''}`}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => { e.stopPropagation(); const s0 = selectedNow; update(s0, { day: o.day, slot: o.slot, ...(o.room !== s0.room && o.room ? { room: o.room } : {}) }, 'Déplacer quand même'); }}>
                              <span className="flex h-full items-center gap-1 overflow-hidden whitespace-nowrap px-1">{hhmm(o.start)}{OPTION_STYLE[k].tag ? <span className="opacity-80">{OPTION_STYLE[k].tag}</span> : null}</span>
                            </button>
                          );
                        })}
                        {dayGhosts.map((g) => {
                          const l = lay.get(g.id);
                          const clash = dayItems.some((s) => matches(s) && s.start < g.end && g.start < s.end);
                          return (
                            <button key={g.id} type="button" data-keep-sel
                              className={`absolute overflow-hidden rounded-md border-2 border-dashed px-2 py-1 text-left text-[12px] leading-snug ${clash ? 'border-red-600 bg-red-50/90 text-red-900' : 'border-slate-400 bg-slate-100/90 text-slate-600'}`}
                              style={{ top: ((g.start - top) / STEP) * ROW + 1, height: ((g.end - g.start) / STEP) * ROW - 2, left: `calc(${l.left * 100}% + 2px)`, width: `calc(${l.width * 100}% - 4px)` }}
                              title={`${g.level} — ${g.code} ${g.type} ${g.group}\n${hhmm(g.start)}–${hhmm(g.end)}${g.room ? ` · ${g.room}` : ''}${clash ? '\n⚠ Conflit : l’enseignant a déjà cours dans ce niveau' : ''}\nCliquer pour aller sur ${g.level}`}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => { e.stopPropagation(); setSelected(null); load(g.level, data.week, null); }}>
                              <div className="flex items-center justify-between gap-1 text-[11px] font-semibold"><span>{clash ? '⚠ ' : ''}{hhmm(g.start)}–{hhmm(g.end)}</span><span className="rounded bg-white/80 px-1">{g.level}</span></div>
                              <div className="truncate font-bold">{g.code} · {g.group}</div>
                              <div className="truncate">{g.type}{g.room ? ` · ${g.room}` : ''}</div>
                            </button>
                          );
                        })}
                        {dayItems.map((s) => {
                          const l = lay.get(s.id);
                          const st = styleOf(s);
                          const bad = s.conflicts.length > 0;
                          const warn = !bad && (s.rules || []).length > 0;
                          return (
                            <div key={s.id} id={`s-${s.id}`} data-label=""
                              onPointerDown={(e) => startDrag(e, s, 'move')}
                              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, session: s }); }}
                              title={`${s.kind === 'eval' ? 'Évaluation — ' : ''}${s.code} — ${s.title}\n${s.type} ${s.group} · ${s.teacher}\n${hhmm(s.start)} – ${hhmm(s.end)} · ${s.room || 'sans salle'}${bad ? `\n⚠ ${s.conflicts.join('\n⚠ ')}` : ''}${(s.rules || []).length ? `\n• ${s.rules.join('\n• ')}` : ''}`}
                              className={`session group absolute cursor-grab overflow-hidden rounded-md border-l-4 px-1.5 py-0.5 text-[11px] leading-tight shadow-sm ${bad ? 'border-red-600 bg-red-50 text-red-900 ring-1 ring-red-300' : warn ? `${st.box} !border-amber-500 ring-1 ring-amber-300` : st.box} ${selected?.id === s.id ? 'ring-2 ring-blue-600' : ''} ${matches(s) ? 'hover:z-10 hover:shadow-md' : 'opacity-25'}`}
                              style={{ top: ((s.start - top) / STEP) * ROW + 1, height: ((s.end - s.start) / STEP) * ROW - 2, left: `calc(${l.left * 100}% + 2px)`, width: `calc(${l.width * 100}% - 4px)` }}>
                              <div onPointerDown={(e) => startDrag(e, s, 'top')} className="absolute inset-x-0 top-0 h-1.5 cursor-ns-resize opacity-0 group-hover:opacity-100 group-hover:bg-black/10" />
                              {l.dense >= 4 ? (
                                <>
                                  <div className="truncate font-bold">{bad ? '⚠' : ''}{s.group}</div>
                                  <div className="truncate">{s.code.replace(/^R/, '')} {s.kind === 'eval' ? 'Éval' : s.type}</div>
                                  <div className="truncate text-[11px] opacity-75">{hhmm(s.start)}</div>
                                </>
                              ) : (
                                <>
                                  {/* 1. horaire + type, 2. code + groupe, 3. intitulé, 4. enseignant, 5. salle */}
                                  <div className="flex items-center justify-between gap-1 text-[10px] font-semibold tabular-nums opacity-90">
                                    <span className="truncate">{bad ? '⚠ ' : ''}{s.locked ? <span className="mr-1 inline-grid size-[15px] place-items-center rounded-[4px] bg-red-600 align-[-3px] text-white" title="Séance verrouillée : le calcul ne la déplace pas"><Lock size={10} strokeWidth={2.6} aria-label="verrouillée" /></span> : ''}{s.validated ? <span className="mr-1 inline-grid size-[15px] place-items-center rounded-[4px] bg-emerald-600 align-[-3px] text-[10px] font-bold text-white" title={`Validée : accord de l’enseignant${s.accepted?.length ? ` (${s.accepted.join(' · ')})` : ''}`}>✓</span> : ''}{hhmm(s.start)}–{hhmm(s.end)}</span>
                                    <span className="shrink-0 rounded bg-white/70 px-1 text-[9.5px]" title={langNames.has(s.group) ? `Groupe de langue — étudiants concernés : ${langWho(s.group)}` : undefined}>{s.kind === 'eval' ? 'Éval' : langNames.has(s.group) ? 'Langue' : s.type}{s.sync ? ' ∥' : ''}</span>
                                  </div>
                                  <div className="truncate text-[11.5px] font-bold">{s.code} · <TileLink title={`Emploi du temps du groupe ${s.group}`} onGo={() => goGroup(s)}>{data.room && !s.group.startsWith(s.semester) ? `${s.semester} ` : ''}{s.group}</TileLink></div>
                                  {langNames.has(s.group) && <div className="truncate text-[10.5px] font-semibold text-violet-800" title={`Étudiants concernés : ${langWho(s.group)}`}>Langue · {langWho(s.group)}</div>}
                                  {s.end - s.start >= 90 && !langNames.has(s.group) && <div className="line-clamp-1 opacity-85">{s.title}</div>}
                                  <div className="truncate font-medium"><TileLink title={`Emploi du temps de ${s.teacher}`} onGo={() => goTeacher(s)}>{s.teacher}</TileLink></div>
                                  <div className="truncate opacity-75">{s.online ? <><Laptop size={12} strokeWidth={2} className="mr-0.5 inline -mt-0.5" aria-hidden="true" />en ligne</> : s.room ? <TileLink title={`Occupation de la salle ${s.room}`} onGo={() => goRoom(s)}><MapPin size={12} strokeWidth={2} className="mr-0.5 inline -mt-0.5" aria-hidden="true" />{s.room}</TileLink> : (data.rules?.roomMode === 'all' ? 'sans salle' : 'salle à trouver')}</div>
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
            <div ref={stripRef}><WeekStrip weeks={data.weeks} current={data.week} onGo={goWeek} teachers={teacherOptions}
              memoWeeks={new Set(openMemos.filter((m) => m.week).map((m) => m.week))}
              teacher={filter.startsWith('t:') ? filter.slice(2) : ''} levels={data.levels} /></div>
            {selected && <SessionPanel s={selectedNow || selected} rooms={data.rooms} onClose={() => setSelected(null)}
              onUpdate={(body, label) => update(selected, body, label)} onGoTeacher={goTeacher} onGoGroup={goGroup} onGoRoom={goRoom}
              showOptions={showOptions} setShowOptions={setShowOptions} options={options?.id === selected.id ? options.list : null} />}
          </Card>
        )}

      </div>

      {order && <OrderDialog order={order} onClose={() => setOrder(null)} />}
      {scenarios && <ScenarioDialog scenarios={scenarios} busy={action.busy} onApply={applyScenario} onClose={() => setScenarios(null)} />}

      {editing && <EditSessionDialog s={editing} data={data} onClose={() => setEditing(null)}
        onSave={(body) => { const s0 = editing; setEditing(null); update(s0, body, 'Modifier quand même'); }} />}
      {blockDialog && <BlockDialog init={blockDialog} data={data} onClose={() => { setBlockDialog(null); setSel(null); }}
        onSaved={(msg) => { setBlockDialog(null); setSel(null); run(() => Promise.resolve(), msg); load(); }} />}

      {bubble && <ConflictBubble bubble={bubble} onClose={() => setBubble(null)}
        onRevert={bubble.revert ? async () => { const r = bubble.revert; setBubble(null); await r(); } : null} />}
      {menu && <ContextMenu menu={menu} data={data} filter={filter} teachers={teacherOptions} missingOwn={missingOwn} missingShared={missingShared} extraOwn={extraOwn} extraShared={extraShared} onClose={() => { setMenu(null); setSel(null); }}
        actions={{
          move: (s, week) => update(s, { week }, 'Déplacer quand même'),
          block: (range, scope, ref, refLabel) => { setSel(range); setBlockDialog({ ...range, scope, ref, refLabel }); },
          editBlock: (b) => setBlockDialog({ edit: b, day: b.day, start: toMin(b.start), end: toMin(b.end), scope: b.scope, ref: b.ref, refLabel: b.scopeLabel }),
          // bloqués ensemble : débloquer / supprimer vaut pour tout le lot (promotions, groupes, enseignants)
          unblockWeek: (b) => {
            const weeks = (b.weeks.length ? b.weeks : data.weeks.map((w) => w.week)).filter((w) => w !== data.week);
            run(async () => { for (const id of [b.id, ...(b.batchIds || [])]) await (weeks.length ? api('PUT', `/api/admin/planning/blocks/${id}`, { weeks }) : api('DELETE', `/api/admin/planning/blocks/${id}`)); return {}; },
              `Débloqué pour la semaine ${data.week}.`).then(() => load());
          },
          removeBlock: (b) => window.confirm(`Supprimer ce blocage${b.label ? ` « ${b.label} »` : ''} sur toutes ses semaines${b.batchIds?.length ? ` (et pour ${b.batchIds.length} autre(s) cible(s) bloquée(s) avec lui)` : ''} ?`)
            && run(async () => { for (const id of [b.id, ...(b.batchIds || [])]) await api('DELETE', `/api/admin/planning/blocks/${id}`); return {}; }, 'Créneau débloqué.').then(() => load()),
          lock: (s) => update(s, { locked: !s.locked }),
          validate: (s, v) => update(s, { validated: v }),
          edit: (s) => setEditing(s),
          kind: (s) => update(s, { kind: s.kind === 'eval' ? null : 'eval' }, s.kind === 'eval' ? 'En faire un cours quand même' : 'En faire une évaluation quand même'),
          room: (s, r) => update(s, { room: r }, 'Changer de salle quand même'),
          duration: (s, minutes) => update(s, { slot: slotOf(s.start, s.start + minutes) }, 'Changer la durée quand même'),
          repeat: (s, scope) => run(() => api('POST', `/api/admin/planning/sessions/${s.id}/repeat`, { scope }),
            (r) => `${r.created} séance(s) ajoutée(s)${r.skipped.length ? ` ; ${r.skipped.length} semaine(s) impossible(s) : ${r.skipped.slice(0, 3).join(' · ')}` : ''}.`).then(() => load()),
          remove: (s) => window.confirm('Supprimer cette séance ?') && run(() => api('DELETE', `/api/admin/planning/sessions/${s.id}`), 'Séance supprimée.').then(() => { setSelected(null); load(); }),
          focus: (s) => { setFilter(`t:${s.teacherId}`); if (data.room) load(data.level, data.week, null); },
          place: (item, dayKey, start, end) => create(item, dayKey, slotOf(start, end && end - start > STEP ? end
            : start + Math.min(item.minutes, Math.ceil(((item.planned - item.placed) * 60) / STEP) * STEP))),
        }} />}

    </div>
  );
}

/**
 * Menu du clic droit, avec sous-menus (›) qui s'ouvrent au survol ou au clic :
 *  - sur une séance : verrouiller, déplacer vers une autre semaine, salle, durée, reproduire, bloquer, supprimer… ;
 *  - sur une plage vide (ou sélectionnée en glissant) : bloquer le créneau (promotion, groupe, enseignant, salle), placer un cours ;
 *  - sur un créneau bloqué : modifier, débloquer cette semaine, supprimer.
 */
function ContextMenu({ menu, data, filter, teachers, missingOwn, missingShared, extraOwn = [], extraShared = [], actions, onClose }) {
  const s = menu.session ? { ...menu.session, ...span(menu.session.slot) } : null;
  const dayLabel = (k) => data.days.find((d) => d.key === k)?.label;
  const range = s ? { day: s.day, start: s.start, end: s.end } : { day: menu.day, start: menu.start, end: menu.end };
  const blockItems = () => {
    const filtered = filter.startsWith('t:') ? teachers.find(([id]) => `t:${id}` === filter) : null;
    return [
      { header: `Bloquer ${dayLabel(range.day)} ${hhmm(range.start)}–${hhmm(range.end)} pour :` },
      ...(data.room ? [{ label: `La salle ${data.room.name}`, onClick: () => actions.block(range, 'room', data.room.name, `salle ${data.room.name}`) }] : []),
      ...(filtered ? [{ label: filtered[1], onClick: () => actions.block(range, 'teacher', String(filtered[0]), filtered[1]) }] : []),
      { label: `Toute la promotion (${data.level} · ${data.semester})`, onClick: () => actions.block(range, 'level', data.semester, `${data.level} (toute la promotion)`) },
      { label: 'Plusieurs promotions ou groupes…', onClick: () => actions.block(range, 'level', data.semester, 'plusieurs promotions ou groupes') },
      { label: 'Un groupe', sub: data.groups.map((g) => ({ label: `${g.type} · ${g.name}`, onClick: () => actions.block(range, 'group', `${data.semester}|${g.name}`, `groupe ${g.name}`) })) },
      { label: 'Un enseignant', sub: teachers.map(([id, n]) => ({ label: n, onClick: () => actions.block(range, 'teacher', String(id), n) })) },
      { label: 'Une salle', sub: data.rooms.map((r) => ({ label: r, onClick: () => actions.block(range, 'room', r, `salle ${r}`) })) },
    ];
  };
  let items;
  if (menu.block) {
    const b = menu.block;
    items = [
      { header: `⛔ ${b.label || 'Créneau bloqué'} · ${b.scopeLabel}` },
      { header: `${dayLabel(b.day)} ${b.start.replace(':', 'h')}–${b.end.replace(':', 'h')} · ${b.weeks.length ? `semaine(s) ${b.weeks.join(', ')}` : 'toutes les semaines'}` },
      { label: 'Modifier (libellé, horaire, semaines)…', onClick: () => actions.editBlock(b) },
      { label: `Débloquer la semaine ${data.week} seulement`, onClick: () => actions.unblockWeek(b) },
      '-',
      { label: 'Supprimer le blocage (toutes ses semaines)', danger: true, onClick: () => actions.removeBlock(b) },
    ];
  } else if (s) {
    items = [
      { header: `${s.kind === 'eval' ? 'Évaluation · ' : ''}${s.code} ${s.type} ${s.group} · ${hhmm(s.start)}–${hhmm(s.end)}` },
      { label: 'Modifier… (jour, heure, durée, semaine, salle, enseignant, groupe)', onClick: () => actions.edit(menu.session) },
      { label: s.locked ? 'Déverrouiller' : 'Verrouiller (garder au recalcul)', onClick: () => actions.lock(s) },
      ...(s.validated ? [{ label: 'Retirer la validation', onClick: () => actions.validate(s, false) }]
        : (s.teacherSide || []).length ? [{ label: 'Valider (l’enseignant est d’accord)', onClick: () => actions.validate(s, true) }] : []),
      '-',
      { label: 'Déplacer vers la semaine', sub: data.weeks.map((w) => ({ label: `Semaine ${w.week} · ${fmtMonday(w.monday)}${w.exam ? ' · éval.' : ''}`, check: w.week === s.week, disabled: w.week === s.week, hint: String(w.count), onClick: () => actions.move(s, w.week) })) },
      { label: 'Salle', sub: [{ label: 'Sans salle', check: !s.room, onClick: () => actions.room(s, null) }, ...data.rooms.map((r) => ({ label: r, check: r === s.room, onClick: () => actions.room(s, r) }))] },
      { label: 'Durée', sub: [45, 60, 90, 105, 120, 150, 180, 210, 240].map((m) => ({ label: hhmm(m).replace(/^0/, '').replace('h00', ' h'), check: m === s.end - s.start, onClick: () => actions.duration(s, m) })) },
      { label: 'Reproduire', disabled: s.kind === 'eval', sub: [
        { label: 'Sur les semaines suivantes', onClick: () => actions.repeat(s, 'following') },
        { label: 'Sur toutes les semaines', onClick: () => actions.repeat(s, 'all') },
      ] },
      '-',
      { label: s.kind === 'eval' ? 'En faire une séance de cours' : 'En faire une séance d’évaluation', onClick: () => actions.kind(s) },
      { label: `Afficher l’emploi du temps de ${s.teacher}`, onClick: () => actions.focus(s) },
      { label: 'Ouvrir la fiche de vœux de l’enseignant', onClick: () => window.open(`/admin/fiche/${s.teacherId}`, '_self') },
      { label: 'Bloquer ce créneau', sub: blockItems() },
      '-',
      { label: 'Supprimer la séance', danger: true, onClick: () => actions.remove(s) },
    ];
  } else {
    items = [
      { header: `${dayLabel(range.day)} ${hhmm(range.start)} – ${hhmm(range.end)}` },
      { label: 'Bloquer ce créneau', sub: blockItems() },
      // seulement ce qui concerne l'onglet affiché (ex. parcours GEMA : ses CM, TD et TP) ; les cours communs à part
      { label: 'Placer un cours ici', disabled: !missingOwn.length && !missingShared.length, hint: missingOwn.length || missingShared.length ? String(missingOwn.length) : 'tout est placé',
        sub: [...missingOwn.map((m) => ({ label: `${m.code} ${m.type} ${m.group} · ${m.teacher}`, onClick: () => actions.place(m, range.day, range.start, menu.range && range.end - range.start > STEP ? range.end : null) })),
          ...(missingShared.length ? [{ label: `Cours communs à toute la promotion`, hint: String(missingShared.length),
            sub: missingShared.map((m) => ({ label: `${m.code} ${m.type} ${m.group} · ${m.teacher}`, onClick: () => actions.place(m, range.day, range.start, menu.range && range.end - range.start > STEP ? range.end : null) })) }] : [])] },
      // cours déjà tous placés : une séance de plus (2e dans la semaine, rattrapage) — signalée en orange si elle dépasse
      { label: 'Ajouter une séance en plus', disabled: !extraOwn.length && !extraShared.length, hint: extraOwn.length || extraShared.length ? String(extraOwn.length + extraShared.length) : '',
        sub: [...extraOwn.map((m) => ({ label: `${m.code} ${m.type} ${m.group} · ${m.teacher}`, hint: `${hhmm(m.minutes).replace(/^0/, '')}`, onClick: () => actions.place(m, range.day, range.start, menu.range && range.end - range.start > STEP ? range.end : null) })),
          ...(extraShared.length ? [{ label: 'Cours communs (CM, langues…)', hint: String(extraShared.length),
            sub: extraShared.map((m) => ({ label: `${m.code} ${m.type} ${m.group} · ${m.teacher}`, hint: `${hhmm(m.minutes).replace(/^0/, '')}`, onClick: () => actions.place(m, range.day, range.start, menu.range && range.end - range.start > STEP ? range.end : null) })) }] : [])] },
    ];
  }
  // Molette au-dessus du menu : fait défiler la liste survolée, jamais la page (qui fermerait le menu).
  const boxRef = useRef(null);
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      const list = e.target instanceof Element ? e.target.closest('.overflow-y-auto') : null;
      if (list) list.scrollTop += e.deltaY;
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, []);
  // Toujours entièrement à l'écran : mesuré après affichage, remonté ou décalé à gauche s'il dépasse
  const [pos, setPos] = useState({ left: menu.x, top: menu.y, ready: false });
  useLayoutEffect(() => {
    const el = boxRef.current?.firstElementChild;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(menu.x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(menu.y, window.innerHeight - r.height - 8)),
      ready: true,
    });
  }, [menu.x, menu.y]);
  const flip = pos.left + 2 * 264 > window.innerWidth;
  return (
    <div ref={boxRef} data-menu className="fixed z-50" style={{ left: pos.left, top: pos.top, visibility: pos.ready ? 'visible' : 'hidden' }}
      onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      <MenuList items={items} onClose={onClose} flip={flip} root />
    </div>
  );
}

/** Sous-menu : ouvert à droite (ou à gauche), remonté s'il dépasse en bas, et défilant s'il est plus haut que l'écran. */
function SubMenu({ flip, children }) {
  const ref = useRef(null);
  const [st, setSt] = useState({ dy: 0, side: flip ? 'left' : 'right', ready: false });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const parent = el.parentElement.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const h = Math.min(r.height, window.innerHeight - 16);
    const dy = Math.min(0, window.innerHeight - 8 - (parent.top + h)); // remonter ce qui dépasse en bas
    let side = flip ? 'left' : 'right';
    if (side === 'right' && parent.right + r.width > window.innerWidth - 4) side = 'left';
    else if (side === 'left' && parent.left - r.width < 4) side = 'right';
    setSt({ dy: Math.max(dy, 8 - parent.top), side, ready: true });
  }, [flip]);
  return (
    <div ref={ref} className={`absolute top-0 z-10 ${st.side === 'left' ? 'right-full pr-1' : 'left-full pl-1'}`}
      style={{ transform: `translateY(${st.dy}px)`, visibility: st.ready ? 'visible' : 'hidden' }}>
      {children(st.side === 'left')}
    </div>
  );
}

function MenuList({ items, onClose, flip, scroll, root }) {
  const [open, setOpen] = useState(null);
  return (
    <div role="menu" data-root={root || undefined}
      className={`w-64 rounded-lg border border-slate-200 bg-white/95 p-1 shadow-xl backdrop-blur ${scroll ? 'max-h-80 overflow-y-auto overscroll-contain' : ''}`}>
      {items.map((it, i) => {
        if (it === '-') return <div key={i} className="my-1 border-t border-slate-200" />;
        if (it.header) return <div key={i} className="px-3 py-1 text-[12px] font-semibold text-slate-500">{it.header}</div>;
        const hasSub = Array.isArray(it.sub);
        return (
          <div key={i} className="relative" onMouseEnter={() => setOpen(hasSub && !it.disabled ? i : null)}>
            <button type="button" role="menuitem" disabled={it.disabled} aria-haspopup={hasSub || undefined} aria-expanded={hasSub ? open === i : undefined}
              onClick={(e) => {
                e.stopPropagation();
                if (hasSub) { setOpen(open === i ? null : i); return; }
                it.onClick();
                onClose();
              }}
              className={`flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-[13px] disabled:opacity-40 ${open === i ? 'bg-slate-100' : ''} ${it.danger ? 'text-red-700 hover:bg-red-600 hover:text-white' : 'text-slate-800 hover:bg-blue-600 hover:text-white'}`}>
              <span className="w-3 shrink-0">{it.check ? '✓' : ''}</span>
              <span className="grow truncate">{it.label}</span>
              {it.hint && <span className="text-[11px] opacity-60">{it.hint}</span>}
              {hasSub && <span aria-hidden="true">›</span>}
            </button>
            {hasSub && open === i && (
              <SubMenu flip={flip}>
                {(left) => (it.sub.length ? <MenuList items={it.sub} onClose={onClose} flip={left} scroll={it.sub.length > 10} />
                  : <div className="w-56 rounded-lg border border-slate-200 bg-white p-3 text-[13px] text-slate-500 shadow-xl">Aucun choix.</div>)}
              </SubMenu>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Frise des semaines, en bas de la grille : cliquer pour changer de semaine, faire défiler en glissant,
 * et y déposer une séance (glisser une séance de la grille sur une semaine) pour la déplacer à la même heure.
 */
function WeekStrip({ weeks, current, onGo, teachers = [], teacher = '', levels = [], memoWeeks = new Set() }) {
  const ref = useRef(null);
  const drag = useRef(null);
  // Sélection de semaines (glisser sur la frise) : résumé / EDT d'un enseignant pour ces semaines, à exporter
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState([]);
  const [who, setWho] = useState(teacher);
  const [lv, setLv] = useState([]); // niveaux de l'EDT (vide : tous)
  const anchor = useRef(null);
  useEffect(() => { if (teacher) setWho(teacher); }, [teacher]);
  const range = (a, b) => { const i = weeks.findIndex((w) => w.week === a); const k = weeks.findIndex((w) => w.week === b); const [x, y] = i < k ? [i, k] : [k, i]; return weeks.slice(x, y + 1).map((w) => w.week); };
  const max = Math.max(1, ...weeks.map((w) => w.count));
  // Molette au-dessus de la frise : défilement horizontal de la frise seulement (la page ne bouge pas)
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);
  useEffect(() => {
    // Défile la bande seulement (pas la page)
    const box = ref.current; const el = box?.querySelector(`[data-week="${current}"]`);
    if (box && el) box.scrollTo({ left: el.offsetLeft - box.offsetLeft - box.clientWidth / 2 + el.offsetWidth / 2, behavior: 'smooth' });
  }, [current]);
  return (
    <div className="space-y-1 print:hidden">
      <div className="flex items-center gap-2">
      <button type="button" title={picking ? 'Glissez sur les semaines à garder (Ctrl + clic : ajouter ou retirer une semaine)' : 'Choisir plusieurs semaines (résumé, exports). Cliquez sur une semaine pour l’afficher ; glissez une séance sur une semaine pour l’y déplacer (même jour, même heure).'}
        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${picking ? 'bg-blue-900 text-white ring-blue-900' : 'text-blue-900 ring-blue-200 hover:bg-blue-50'}`}
        onClick={() => { setPicking(!picking); setPicked([]); }}>{picking ? 'Terminer' : 'Semaines…'}</button>
      <div ref={ref} className="flex min-w-0 flex-1 cursor-grab gap-1 overflow-x-auto overscroll-x-contain pb-0.5 [scrollbar-width:thin]"
        onPointerDown={(e) => { if (e.button === 0 && !picking) drag.current = { x: e.clientX, left: ref.current.scrollLeft, moved: false }; }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || picking) return;
          if (Math.abs(e.clientX - d.x) > 5) d.moved = true;
          if (d.moved) ref.current.scrollLeft = d.left - (e.clientX - d.x);
        }}
        onPointerUp={() => { anchor.current = null; setTimeout(() => { drag.current = null; }, 0); }}
        onPointerLeave={() => { drag.current = null; }}>
        {weeks.map((w) => {
          const on = picking ? picked.includes(w.week) : w.week === current;
          return (
            <button key={w.week} type="button" data-week={w.week}
              onClick={(e) => {
                if (picking) { if (e.ctrlKey || e.metaKey) setPicked((p) => (p.includes(w.week) ? p.filter((x) => x !== w.week) : [...p, w.week])); return; }
                if (!drag.current?.moved) onGo(w.week);
              }}
              onPointerDown={(e) => {
                if (!picking || e.button !== 0 || e.ctrlKey || e.metaKey) return;
                e.preventDefault();
                anchor.current = w.week;
                setPicked([w.week]);
              }}
              onPointerEnter={() => { if (picking && anchor.current != null) setPicked(range(anchor.current, w.week)); }}
              aria-current={on ? 'true' : undefined}
              title={`Semaine ${w.week} · lundi ${fmtMonday(w.monday)}${w.exam ? ' · évaluations' : ''} · ${w.count} séance(s)`}
              title={`Semaine ${w.week} · ${fmtMonday(w.monday)} · ${w.count} séance${w.count > 1 ? 's' : ''}`}
              className={`week-tile flex w-[62px] shrink-0 flex-col items-stretch rounded-md px-1 pt-0.5 pb-1 text-left transition ${on ? 'bg-blue-600 text-white shadow' : w.exam ? 'bg-violet-50 text-violet-900 hover:bg-violet-100' : 'bg-slate-50 text-slate-700 hover:bg-slate-100'}`}>
              <span className="flex items-baseline gap-1 whitespace-nowrap leading-tight">
                <span className="text-[10.5px] font-semibold">S{w.week}</span>
                <span className={`text-[9px] ${on ? 'text-white/80' : 'text-slate-500'}`}>{w.monday.slice(8, 10)}/{w.monday.slice(5, 7)}</span>
                {memoWeeks.has(w.week) && <span className="inline-block size-1.5 self-center rounded-full bg-yellow-400" title="Mémo pour cette semaine" />}
              </span>
              <span className={`mt-0.5 h-1 rounded-full ${on ? 'bg-white/30' : 'bg-slate-200'}`}>
                <span className={`block h-1 rounded-full ${on ? 'bg-white' : w.exam ? 'bg-violet-500' : 'bg-blue-500'}`} style={{ width: `${(w.count / max) * 100}%` }} />
              </span>
            </button>
          );
        })}
      </div>
      </div>
      {picking && picked.length > 0 && (() => {
        const ws = weeks.map((w) => w.week).filter((x) => picked.includes(x));
        const qs = (extra = '') => `weeks=${ws.join(',')}${who ? `&teacher=${who}` : ''}${extra}`;
        const lk = 'inline-flex items-center rounded-lg px-2.5 py-1 text-[13px] font-semibold text-blue-900 ring-1 ring-blue-200 hover:bg-blue-50';
        return (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-blue-50/60 px-3 py-2 text-[13px]">
            <b>{ws.length} semaine(s) : S{ws.join(', S')}</b>
            <Select className="max-w-64" value={who} aria-label="Enseignant" onChange={setWho}
              options={[{ value: '', label: 'Tous les enseignants' }, ...teachers.map(([id, n]) => ({ value: String(id), label: n }))]} />
            <a className={lk} target="_blank" rel="noreferrer" href={`/api/admin/planning/summary?${qs()}`}>Résumé ↗</a>
            <a className={lk} href={`/api/admin/planning/summary.xlsx?${qs()}`}>Résumé (Excel)</a>
            {who && (
              <>
                <span className="text-slate-500">EDT :</span>
                {levels.map((l) => (
                  <label key={l.level} className="inline-flex items-center gap-1"><input type="checkbox" checked={!lv.length || lv.includes(l.level)}
                    onChange={(e) => { const all = levels.map((x) => x.level); const cur = lv.length ? lv : all; const n = e.target.checked ? [...cur, l.level] : cur.filter((x) => x !== l.level); setLv(n.length === all.length ? [] : n); }} />{l.level}</label>
                ))}
                <a className={lk} target="_blank" rel="noreferrer" href={`/api/admin/planning/print?${qs(lv.length ? `&levels=${lv.join(',')}` : '')}`}>EDT imprimable ↗</a>
                <a className={lk} href={`/api/admin/planning/edt.xlsx?${qs(lv.length ? `&levels=${lv.join(',')}` : '')}`}>EDT (Excel)</a>
              </>
            )}
          </div>
        );
      })()}
    </div>
  );
}

/** Ordre de placement : critères appliqués et classement des enseignants du niveau. */
function OrderDialog({ order, onClose }) {
  const STATUS = ['Vacataire / doctorant', 'Contractuel / ATER', 'Titulaire'];
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Ordre de placement" className="max-h-[90vh] w-full max-w-4xl space-y-3 overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-[17px] font-semibold">Ordre de placement — {order.level}</h2>
        <p className="text-[13px] text-slate-500">Le premier de la liste choisit ses créneaux en premier (génération et scénarios). {order.levelOrder?.length ? `« Générer tous les niveaux » traite ${order.levelOrder.join(', puis ')} (ordre de départ en stage). ` : ''}{order.manual ? `L’ordre de ${order.level} a été modifié à la main dans Enseignants › Suivi des réponses : il s’applique (les CM restent placés d’abord). Sinon, critères dans l’ordre :` : 'Critères, dans l’ordre (modifiable à la main par niveau dans Enseignants › Suivi des réponses) :'}</p>
        <ol className="list-decimal space-y-0.5 pl-5 text-[13px] text-slate-700">{order.criteria.map((c) => <li key={c}>{c}</li>)}</ol>
        <table className="w-full text-[13px]">
          <thead><tr className="border-b text-left text-slate-500">
            <th className="py-1 pr-2">#</th><th className="pr-2">Enseignant</th><th className="pr-2">Contrainte fixe</th>
            <th className="pr-2" title="Heures à placer ÷ heures disponibles">Taux de contrainte</th><th className="pr-2">Salle rare</th>
            <th className="pr-2" title="Groupes du même enseignant sur la ressource">Groupes</th><th className="pr-2">Type</th>
            <th className="pr-2">Charge</th><th>Catégorie</th>
          </tr></thead>
          <tbody>{order.rows.map((r) => (
            <tr key={r.rank} className="border-b border-slate-100">
              <td className="py-1 pr-2 text-slate-400">{r.rank}</td>
              <td className="pr-2 font-medium">{r.teacher}</td>
              <td className="pr-2">{r.fixed}</td>
              <td className={`pr-2 ${r.tension >= 50 ? 'font-semibold text-red-700' : r.tension >= 25 ? 'text-amber-700' : ''}`}>{r.tension} %</td>
              <td className="pr-2">{r.rare ? 'Oui' : ''}</td>
              <td className="pr-2 tabular-nums">{r.groups || ''}</td>
              <td className="pr-2">{r.kind}</td>
              <td className="pr-2">{fmtH(r.charge)}</td>
              <td>{STATUS[r.status]}</td>
            </tr>
          ))}</tbody>
        </table>
        <div className="flex justify-end"><Button variant="ghost" onClick={onClose}>Fermer</Button></div>
      </div>
    </div>
  );
}

/** Comparaison des trois scénarios : heures placées, enseignements incomplets, règles non respectées. */
function ScenarioDialog({ scenarios, busy, onApply, onClose }) {
  const best = Math.max(...scenarios.list.map((s) => s.placedHours));
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Trois scénarios" className="max-h-[90vh] w-full max-w-5xl space-y-4 overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div>
          <h2 className="text-[17px] font-semibold">Trois scénarios {scenarios.level === 'all' ? '— tous les niveaux' : `— ${scenarios.level}`}</h2>
          <p className="text-[13px] text-slate-500">Calculés sans rien modifier. Toujours respectés dans les trois : pas de chevauchement (enseignant, groupe, salle), pause déjeuner minimale et maximum d’heures par jour, créneaux « impossible », créneaux bloqués, jours fériés et périodes sans cours, absences, calendrier. Les séances verrouillées sont conservées.</p>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          {scenarios.list.map((s) => (
            <div key={s.id} className={`flex flex-col gap-2 rounded-xl border p-3 ${s.placedHours === best ? 'border-blue-300 bg-blue-50/40' : 'border-slate-200'}`}>
              <h3 className="text-[15px] font-semibold">{s.title}</h3>
              <p className="text-[12px] text-slate-500">{s.text}</p>
              <div className="text-[13px]">
                <div><b>{fmtH(s.placedHours)}</b> placées{s.evals ? ` · ${s.evals} évaluation(s)` : ''}</div>
                <div className={s.unplaced.length ? 'text-amber-800' : 'text-emerald-700'}>
                  {s.unplaced.length ? `${s.unplaced.length} enseignement(s) incomplet(s), ${fmtH(s.missingHours)} manquantes` : 'Tous les enseignants sont placés'}
                </div>
              </div>
              <div className="text-[13px]">
                <div className="font-medium text-slate-700">Ce qui n’est pas respecté</div>
                {s.notRespected.length ? (
                  <ul className="mt-1 space-y-1">
                    {s.notRespected.map((n) => (
                      <li key={n.code} className="rounded-md bg-amber-50 px-2 py-1 text-amber-900">
                        <b>{n.label}</b> — {n.count} séance(s)
                        <div className="text-[12px] text-amber-800">{n.items.slice(0, 8).join(', ')}{n.items.length > 8 ? `, +${n.items.length - 8}` : ''}</div>
                      </li>
                    ))}
                  </ul>
                ) : <div className="text-emerald-700">Rien : fiches et règles respectées.</div>}
              </div>
              {s.unplaced.length > 0 && (
                <details className="text-[12px] text-slate-600">
                  <summary className="cursor-pointer font-medium">Restent à placer</summary>
                  <ul className="mt-1 space-y-1">{s.unplaced.map((u, i) => <li key={i}><b>{u.code} {u.type} {u.group}</b> ({u.teacher}) : {fmtH(u.missingHours)} — {u.reason}</li>)}</ul>
                </details>
              )}
              <div className="mt-auto pt-1"><Button disabled={busy} onClick={() => onApply(s)}>Appliquer ce scénario</Button></div>
            </div>
          ))}
        </div>
        <div className="flex justify-end"><Button variant="ghost" onClick={onClose}>Fermer</Button></div>
      </div>
    </div>
  );
}

const BLOCK_LABELS = ['Réunion', 'Sport', 'Langues', 'Journée banalisée', 'Projet tutoré', 'Conseil'];

/** Fenêtre « Bloquer ce créneau » : libellé, horaire, semaines concernées. */
function BlockDialog({ init, data, onClose, onSaved }) {
  const edit = init.edit || null;
  const [label, setLabel] = useState(edit?.label || '');
  const [day, setDay] = useState(init.day);
  const [start, setStart] = useState(hhmm(init.start).replace('h', ':'));
  const [end, setEnd] = useState(hhmm(init.end).replace('h', ':'));
  const allWeeks = data.weeks.map((w) => w.week);
  const startMode = edit ? (edit.weeks.length ? 'pick' : 'all') : 'this';
  const [mode, setMode] = useState(startMode);
  const [picked, setPicked] = useState(edit?.weeks.length ? edit.weeks : [data.week]);
  const [action, run, clear] = useAction();
  // Plusieurs promotions et / ou plusieurs groupes d'un coup (création seulement) : un créneau bloqué pour chacun
  // Même fenêtre pour créer et pour modifier : les promotions, groupes et enseignants bloqués ensemble (lot) se retrouvent
  const multi = ['level', 'group', 'teacher'].includes(init.scope);
  const curKey = data.levels.find((l) => l.level === data.level)?.key;
  const startTargets = edit ? (edit.batchTargets || [{ scope: edit.scope, ref: edit.ref }]) : [{ scope: init.scope, ref: init.ref }];
  const [targets, setTargets] = useState(startTargets.filter((t) => t.scope === 'level' || t.scope === 'group').map((t) => ({ scope: t.scope, ref: t.ref })));
  // enseignants concernés (sans matière) : le créneau s'affiche aussi dans leur emploi du temps, et ils n'y ont pas cours
  const [teachers, setTeachers] = useState(startTargets.filter((t) => t.scope === 'teacher').map((t) => String(t.ref)));
  const tName = (id) => (data.allTeachers || []).find((t) => String(t.id) === String(id))?.name || id;
  const has = (scope, ref) => targets.some((t) => t.scope === scope && t.ref === ref);
  const toggleT = (scope, ref) => setTargets(has(scope, ref) ? targets.filter((t) => !(t.scope === scope && t.ref === ref)) : [...targets, { scope, ref }]);
  const blockGroups = (data.groups || []).filter((g) => g.kind !== 'sub');
  const targetLabel = (t) => (t.scope === 'level' ? data.levels.find((l) => l.key === t.ref)?.level || t.ref : t.ref.split('|')[1]);
  const weeks = mode === 'all' ? [] : mode === 'this' ? [data.week] : mode === 'from' ? allWeeks.filter((w) => allWeeks.indexOf(w) >= allWeeks.indexOf(data.week)) : picked;
  const save = () => run(async () => {
    const body = { scope: init.scope, ref: init.ref, weeks, day, slot: `${start}-${end}`, label: label.trim() };
    if (multi) {
      // un blocage par cible, bloqués ensemble (modifiables ensemble ensuite) ; en modification, le lot est remplacé
      const ids = edit ? [edit.id, ...(edit.batchIds || [])] : [];
      return api('POST', '/api/admin/planning/blocks/batch', { ids, targets: [...targets, ...teachers.map((id) => ({ scope: 'teacher', ref: String(id) }))], weeks, day, slot: `${start}-${end}`, label: label.trim() });
    }
    if (edit) { await api('PUT', `/api/admin/planning/blocks/${edit.id}`, body); return {}; }
    return api('POST', '/api/admin/planning/blocks', body);
  }).then((r) => {
    const who = multi ? [...targets.map(targetLabel), ...teachers.map(tName)].join(', ') : init.refLabel;
    return r && onSaved(`${edit ? 'Créneau bloqué modifié' : 'Créneau bloqué'} pour ${who}${r.overlapping ? ` : ${r.overlapping} séance(s) déjà placée(s) dessus, en rouge (à déplacer ou recalculer)` : ''}.`);
  });
  const quarter = Array.from({ length: (21 - 7) * 4 + 1 }, (_, i) => 7 * 60 + i * 15).map((m) => hhmm(m).replace('h', ':'));
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Bloquer un créneau" className="max-h-[94vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div>
          <h2 className="text-[17px] font-semibold">{edit ? 'Modifier le créneau bloqué' : 'Bloquer un créneau'}</h2>
          <p className="text-[13px] text-slate-500">{multi ? 'Pour les promotions, groupes et enseignants choisis (plusieurs possibles). Pas besoin de matière : par exemple une réunion d’un enseignant avec une promotion.' : `Pour ${init.refLabel}.`} Aucun cours n’y sera placé (génération et déplacements).</p>
        </div>
        {multi && (
          <div className="space-y-2">
            <div className="space-y-1">
              <span className="block text-[13px] font-medium text-slate-700">Promotions entières</span>
              <div className="flex flex-wrap gap-1.5">
                {data.levels.map((l) => <Chip key={l.key} active={has('level', l.key)} onClick={() => toggleT('level', l.key)}>{l.level} · {l.key}</Chip>)}
              </div>
            </div>
            <div className="space-y-1">
              <span className="block text-[13px] font-medium text-slate-700">Enseignants concernés <span className="font-normal text-slate-500">(facultatif, sans matière : le créneau apparaît dans leur emploi du temps)</span></span>
              <div className="flex flex-wrap items-center gap-1">
                {teachers.map((id) => (
                  <span key={id} className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-2.5 py-0.5 text-[12.5px] font-medium text-white">
                    {tName(id)}<button type="button" aria-label={`Retirer ${tName(id)}`} onClick={() => setTeachers(teachers.filter((x) => x !== id))}><X className="size-3" /></button>
                  </span>
                ))}
                <select className="h-7 rounded-lg bg-slate-100 px-2 text-[12.5px]" value="" aria-label="Ajouter un enseignant"
                  onChange={(e) => e.target.value && setTeachers([...new Set([...teachers, e.target.value])])}>
                  <option value="">+ Ajouter un enseignant…</option>
                  {(data.allTeachers || []).filter((t) => !teachers.includes(String(t.id))).map((t) => <option key={t.id} value={String(t.id)}>{t.name}</option>)}
                </select>
              </div>
            </div>
            {curKey && blockGroups.length > 0 && (
              <div className="space-y-1">
                <span className="block text-[13px] font-medium text-slate-700">Groupes de {data.level}</span>
                <div className="flex max-h-40 flex-wrap gap-1 overflow-auto">
                  {blockGroups.map((g) => {
                    const on = has('group', `${curKey}|${g.name}`);
                    return (
                      <button key={g.name} type="button" aria-pressed={on} onClick={() => toggleT('group', `${curKey}|${g.name}`)}
                        className={`rounded-full px-2.5 py-0.5 text-[12.5px] font-medium ${on ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>
                        {g.kind === 'lang' ? `Langue · ${g.name}` : g.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
        <label className="block space-y-1 text-[13px] font-medium text-slate-700">
          <span>Motif (facultatif)</span>
          <input autoFocus className="w-full rounded-lg bg-slate-100 px-3 py-2 text-[14px]" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Réunion, sport, langues…"
            onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
        </label>
        <div className="flex flex-wrap gap-1.5">{BLOCK_LABELS.map((l) => <Chip key={l} onClick={() => setLabel(l)}>{l}</Chip>)}</div>
        <div className="flex flex-wrap items-end gap-2 text-[13px]">
          <label className="space-y-1"><span className="block font-medium text-slate-700">Jour</span>
            <Select value={day} onChange={setDay} options={data.days.map((d) => ({ value: d.key, label: d.label }))} /></label>
          <label className="space-y-1"><span className="block font-medium text-slate-700">De</span>
            <Select value={start} onChange={setStart} options={quarter.map((q) => ({ value: q, label: q.replace(':', 'h') }))} /></label>
          <label className="space-y-1"><span className="block font-medium text-slate-700">À</span>
            <Select value={end} onChange={setEnd} options={quarter.filter((q) => q > start).map((q) => ({ value: q, label: q.replace(':', 'h') }))} /></label>
        </div>
        <div className="space-y-2">
          <span className="block text-[13px] font-medium text-slate-700">Semaines</span>
          <Segmented name="Semaines" value={mode} onChange={setMode}
            options={[{ value: 'this', label: `Semaine ${data.week}` }, { value: 'from', label: 'Celle-ci et les suivantes' }, { value: 'all', label: 'Toutes' }, { value: 'pick', label: 'Choisir' }]} />
          {mode === 'pick' && (
            <div className="flex flex-wrap gap-1">
              {data.weeks.map((w) => {
                const on = picked.includes(w.week);
                return (
                  <button key={w.week} type="button" onClick={() => setPicked(on ? picked.filter((x) => x !== w.week) : [...picked, w.week])}
                    className={`rounded-md px-2 py-1 text-[12px] font-semibold ${on ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>S{w.week}</button>
                );
              })}
            </div>
          )}
        </div>
        <Feedback state={action} onClose={clear} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Annuler</Button>
          <Button disabled={action.busy || (mode === 'pick' && !picked.length) || end <= start || (multi && !targets.length && !teachers.length)} onClick={save}>{edit ? 'Enregistrer' : 'Bloquer'}</Button>
        </div>
      </div>
    </div>
  );
}

/** Décompte des heures par enseignant (affectées / placées), mis à jour à chaque modification. */
/** Décompte limité aux affectations de l'onglet sélectionné. */
function filterTally(tally, keep) {
  const rows = tally.assignments.filter(keep);
  const byT = new Map();
  for (const r of rows) {
    const t = byT.get(r.teacherId) || { teacherId: r.teacherId, teacher: r.teacher, planned: 0, placed: 0 };
    t.planned += r.planned;
    t.placed += r.placed;
    byT.set(r.teacherId, t);
  }
  return { assignments: rows, teachers: [...byT.values()].sort((x, y) => x.teacher.localeCompare(y.teacher)) };
}

/** Noms de groupes couverts par un filtre d'onglet (null = tout). */
function filterNames(filter, groups) {
  if (!filter || filter.startsWith('t:')) return null;
  if (filter.startsWith('g:')) return new Set([filter.slice(2)]);
  if (filter.startsWith('p:')) return new Set(groups.filter((g) => g.parcours === filter.slice(2) && !g.kind).map((g) => g.name));
  if (filter === 'lang') return new Set(groups.filter((g) => g.kind === 'lang').map((g) => g.name));
  return null;
}
const filterLabel = (filter, teachers) => (filter.startsWith('t:') ? teachers.find(([id]) => `t:${id}` === filter)?.[1] || ''
  : filter.startsWith('p:') ? `parcours ${filter.slice(2)}` : filter === 'lang' ? 'groupes de langue' : filter.slice(2));

/**
 * Onglets de groupes : promotion › (parcours) › TD › TP › sous-groupes, et « Langues ».
 * Chaque niveau d'onglets apparaît quand le niveau au-dessus est sélectionné.
 */
function GroupTabs({ groups, level, filter, onPick }) {
  const base = groups.filter((g) => !g.kind);
  const byName = new Map(groups.map((g) => [g.name, g]));
  const tds = base.filter((g) => g.type === 'TD');
  const orphanTps = base.filter((g) => g.type === 'TP' && !byName.has(g.parent));
  const parcours = [...new Set(base.map((g) => g.parcours).filter(Boolean))].sort();
  const langs = groups.filter((g) => g.kind === 'lang');
  // chemin sélectionné : [parcours?, TD, TP, sous-groupe]
  const sel = filter.startsWith('g:') ? byName.get(filter.slice(2)) : null;
  const chain = [];
  for (let g = sel; g; g = g.kind === 'lang' ? null : byName.get(g.parent)) chain.unshift(g);
  const selParcours = filter.startsWith('p:') ? filter.slice(2) : chain[0]?.parcours || null;
  const usePar = parcours.length >= 2;
  const rows = [];
  const tab = (value, label, on, title) => ({ value, label, on, title });
  // 1. promotion (+ parcours ou TD)
  const tops = usePar ? parcours.map((p) => tab(`p:${p}`, p, selParcours === p, `Parcours ${p}`))
    : [...tds, ...orphanTps].map((g) => tab(`g:${g.name}`, g.name, chain[0]?.name === g.name));
  // (pas d'onglet « Langues » : les cours de langue apparaissent dans les onglets des promotions et TD concernés)
  rows.push([tab('', `Toute la promotion ${level}`, !filter), ...tops]);
  // 2. TD du parcours ; un groupe de langue ouvert depuis une séance (lien) : affiché seul
  if (filter === 'lang' || sel?.kind === 'lang') {
    rows.push(langs.filter((g) => filter === 'lang' || sel?.name === g.name).map((g) => tab(`g:${g.name}`, `Langue · ${g.name}`, true)));
  } else {
    if (usePar && selParcours) {
      const list = [...tds, ...orphanTps].filter((g) => g.parcours === selParcours);
      if (list.length) rows.push([tab(`p:${selParcours}`, `Tout ${selParcours}`, filter === `p:${selParcours}`), ...list.map((g) => tab(`g:${g.name}`, g.name, chain[0]?.name === g.name))]);
    }
    // 3. TP du TD sélectionné, 4. sous-groupes du TP sélectionné
    for (let depth = 0; depth < chain.length; depth += 1) {
      const g = chain[depth];
      const kids = groups.filter((x) => x.parent === g.name && (g.type === 'TD' ? x.type === 'TP' && !x.kind : x.kind === 'sub'));
      if (!kids.length) break;
      rows.push([tab(`g:${g.name}`, `Tout le ${g.name}`, sel?.name === g.name), ...kids.map((k) => tab(`g:${k.name}`, k.name, chain[depth + 1]?.name === k.name))]);
    }
  }
  return (
    <div className="space-y-1 print:hidden" role="tablist" aria-label="Groupes">
      {rows.map((r, i) => (
        <div key={i} className={`flex flex-wrap gap-1 ${i ? 'border-l-2 border-slate-200 pl-2' : ''}`} style={{ marginLeft: i * 12 }}>
          {r.map((t) => (
            <button key={t.value || 'all'} type="button" role="tab" aria-selected={t.on} title={t.title} onClick={() => onPick(t.value)}
              className={`rounded-full px-2.5 py-0.5 text-[12px] font-medium ${t.on ? 'bg-blue-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>{t.label}</button>
          ))}
        </div>
      ))}
    </div>
  );
}

function Tally({ tally, filter, setFilter, label }) {
  return (
    <Card className="space-y-2 p-4">
      <h3 className="font-semibold">Décompte des heures{label ? <span className="font-normal text-slate-500"> · {label}</span> : ''}</h3>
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

/**
 * Bulle posée sur une séance : pourquoi elle est en rouge (ou en orange), et « Annuler » juste après un déplacement.
 * Placée sous la séance (au-dessus si la place manque), toujours dans l'écran — lisible sur petit écran.
 */
function ConflictBubble({ bubble, onClose, onRevert }) {
  const [pos, setPos] = useState(null);
  const ref = useRef(null);
  useEffect(() => {
    const place = () => {
      const el = document.getElementById(`s-${bubble.id}`);
      if (!el) { setPos(null); return; }
      const r = el.getBoundingClientRect();
      const w = Math.min(320, window.innerWidth - 16);
      const h = ref.current?.offsetHeight || 140;
      const below = r.bottom + 8 + h < window.innerHeight;
      setPos({ left: Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8)), top: below ? r.bottom + 8 : Math.max(8, r.top - h - 8), w, below, arrow: Math.max(16, Math.min(r.left + r.width / 2, window.innerWidth - 16)) });
    };
    // suit la séance (défilement, grille qui se décale, rechargement) image par image
    let raf = 0;
    let last = '';
    const loop = () => {
      const el = document.getElementById(`s-${bubble.id}`);
      const r = el?.getBoundingClientRect();
      const k = r ? `${r.left}|${r.top}|${r.width}|${r.height}|${window.innerWidth}|${window.innerHeight}` : 'none';
      if (k !== last) { last = k; place(); }
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [bubble]);
  useEffect(() => {
    const onDown = (e) => { if (!ref.current?.contains(e.target) && !e.target.closest?.(`#s-${bubble.id}`)) onClose(); };
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [bubble, onClose]);
  if (!pos) return null;
  return (
    <div ref={ref} role="dialog" aria-label="Règles enfreintes" data-keep-sel
      className="fixed z-50 rounded-xl bg-white p-3 text-[13px] shadow-2xl ring-1 ring-red-300" style={{ left: pos.left, top: pos.top, width: pos.w }}>
      <span className={`absolute size-3 rotate-45 bg-white ring-1 ring-red-300 ${pos.below ? '-top-1.5 [clip-path:polygon(0_0,100%_0,0_100%)]' : '-bottom-1.5 [clip-path:polygon(100%_0,100%_100%,0_100%)]'}`}
        style={{ left: pos.arrow - pos.left - 6 }} />
      <p className="font-semibold text-red-800">{onRevert ? 'Placé, mais une règle n’est pas respectée' : 'Pourquoi cette séance est signalée'}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-700">{bubble.messages.map((m) => <li key={m}>{m}</li>)}</ul>
      <div className="mt-2 flex flex-wrap justify-end gap-2">
        {onRevert && <Button size="sm" variant="secondary" onClick={onRevert}>Annuler</Button>}
        <Button size="sm" variant={onRevert ? 'primary' : 'ghost'} onClick={onClose}>{onRevert ? 'Garder' : 'Fermer'}</Button>
      </div>
    </div>
  );
}

/** Lien dans une séance de la grille : ne déclenche pas le glisser-déposer. */
function TileLink({ children, title, onGo }) {
  return (
    <span role="link" tabIndex={0} title={title} className="cursor-pointer underline-offset-2 hover:underline"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => { e.stopPropagation(); onGo(); }}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); onGo(); } }}>{children}</span>
  );
}

function SessionPanel({ s, rooms, onClose, onUpdate, onGoTeacher, onGoGroup, onGoRoom, showOptions, setShowOptions, options }) {
  const t = span(s.slot);
  const [open, setOpen] = useState(false); // problèmes détaillés (au-dessus de la barre, à la demande)
  const counts = (options || []).reduce((m, o) => { const k = optionKind(o); if (k) m[k] = (m[k] || 0) + 1; return m; }, {});
  const link = 'font-semibold text-blue-900 hover:underline';
  const nProblems = s.conflicts.length + (s.rules || []).length;
  // Barre fine collée en bas de l'écran (sur la bande des semaines), pour ne pas cacher la grille
  return (
    <div data-keep-sel className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/97 px-3 py-1.5 text-[12px] shadow-[0_-4px_16px_rgb(0_0_0/0.08)] backdrop-blur print:hidden">
      {open && nProblems > 0 && (
        <div className="absolute bottom-full left-3 mb-1 max-h-[40vh] w-[min(640px,94vw)] overflow-auto rounded-xl bg-white p-2.5 shadow-xl ring-1 ring-slate-200">
          {s.conflicts.length > 0 && <ul className="list-disc pl-5 text-red-800">{s.conflicts.map((m) => <li key={m}>{m}</li>)}</ul>}
          {(s.rules || []).length > 0 && <ul className="mt-1 list-disc pl-5 text-amber-800">{s.rules.map((m) => <li key={m}>{m}</li>)}</ul>}
        </div>
      )}
      <div className="mx-auto flex max-w-[1400px] items-center gap-2">
        <div className="min-w-0 flex-1 truncate">
          <span className="font-semibold">{s.code}</span> <span className="text-slate-600">{s.title}</span>
          <span className="text-slate-500"> · {s.type} · </span><button type="button" className={link} onClick={() => onGoGroup(s)}>{s.group}</button>
          <span className="text-slate-500"> · </span><button type="button" className={link} onClick={() => onGoTeacher(s)}>{s.teacher}</button>
          {s.room ? <><span className="text-slate-500"> · </span><button type="button" className={link} onClick={() => onGoRoom(s)}>{s.room}</button></> : ''}
          <span className="text-slate-500"> · {hhmm(t.start)}–{hhmm(t.end)}</span>
        </div>
        {showOptions && (
          <div className="hidden shrink-0 items-center gap-2 text-[11px] text-slate-600 lg:flex" title="Autres créneaux de la semaine, en couleur sur la grille : cliquez sur une case pour y déplacer la séance">
            {!options ? <span>Calcul…</span> : Object.entries(OPTION_STYLE).map(([k, o]) => (
              <span key={k} className="inline-flex items-center gap-1" title={o.label}><span className={`inline-block h-2.5 w-4 rounded-sm border-l-4 ${o.cls}`} />{o.short}{counts[k] ? ` ${counts[k]}` : ''}</span>
            ))}
          </div>
        )}
        {s.validated ? (
          <button type="button" onClick={() => onUpdate({ validated: false })} title={`Validée : l’enseignant a donné son accord.${s.accepted?.length ? `\nAcceptés : ${s.accepted.join(' · ')}` : ''}\nCliquer pour retirer la validation.`}
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800 hover:bg-emerald-200">✓ Validée</button>
        ) : (s.teacherSide || []).length > 0 && (
          <button type="button" onClick={() => onUpdate({ validated: true })}
            title={`L’enseignant a été contacté et il est d’accord : ce qui ne concerne que lui ne comptera plus comme conflit.\n${s.teacherSide.join('\n')}`}
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white px-2 py-0.5 font-semibold text-emerald-800 ring-1 ring-emerald-300 hover:bg-emerald-50">✓ Valider (accord)</button>
        )}
        {nProblems > 0 && (
          <button type="button" onClick={() => setOpen(!open)} title="Voir le détail"
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-semibold ${s.conflicts.length ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-900'}`}>
            <AlertTriangle className="size-3.5" />{nProblems} {nProblems > 1 ? 'problèmes' : 'problème'}
          </button>
        )}
        <select className="h-7 max-w-36 shrink-0 rounded-md bg-slate-100 px-1.5 text-[12px]" aria-label="Salle" value={s.room || ''}
          onChange={(e) => onUpdate({ room: e.target.value || null }, 'Changer de salle quand même')}>
          <option value="">Sans salle</option>
          {rooms.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <button type="button" onClick={() => onUpdate({ locked: !s.locked })} title={s.locked ? 'Déverrouiller' : 'Verrouiller (le calcul ne la déplace plus)'}
          className={`grid size-7 shrink-0 place-items-center rounded-md ${s.locked ? 'bg-red-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>
          {s.locked ? <Lock className="size-3.5" /> : <LockOpen className="size-3.5" />}
        </button>
        <button type="button" onClick={() => setShowOptions(!showOptions)} title={showOptions ? 'Masquer les autres créneaux' : 'Voir les autres créneaux (couleurs sur la grille)'}
          className={`grid size-7 shrink-0 place-items-center rounded-md ${showOptions ? 'bg-blue-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>
          {showOptions ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
        </button>
        <button type="button" onClick={onClose} aria-label="Fermer" title="Fermer (Échap)"
          className="grid size-7 shrink-0 place-items-center rounded-full bg-red-50 text-red-600 hover:bg-red-100"><X className="size-4" /></button>
      </div>
    </div>
  );
}

/** « Modifier… » : tout changer d'une séance (enseignement, semaine, jour, heure, durée, salle, verrou, évaluation). */
function EditSessionDialog({ s, data, onClose, onSave }) {
  const t0 = span(s.slot);
  const list0 = data.tally?.assignments || [];
  const cur = list0.find((a) => a.assignmentId === s.assignmentId);
  const co0 = (s.co || []).map((x) => Number(x.id));
  const extra0 = s.extra || [];
  const [f, setF] = useState({ extra: extra0, validated: Boolean(s.validated), co: co0, assignmentId: s.assignmentId, group: String(cur?.group || s.group).split('#')[0], teacherId: cur?.teacherId ?? s.teacherId, week: s.week, day: s.day, start: t0.start, minutes: t0.end - t0.start, room: s.room || '', locked: Boolean(s.locked), eval: s.kind === 'eval' });
  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const { first, last } = data.grid;
  const starts = [];
  for (let m = Math.min(first, 7 * 60 + 30); m <= Math.max(last, 20 * 60) - 15; m += 15) starts.push(m);
  const durations = [30, 45, 60, 75, 90, 105, 120, 135, 150, 180, 210, 240, 270, 300, 360, 420, 480];
  if (!durations.includes(f.minutes)) durations.push(f.minutes);
  const list = list0.slice().sort((x, y) => `${x.code}${x.type}${x.group}`.localeCompare(`${y.code}${y.type}${y.group}`));
  const base = list0.find((a) => a.assignmentId === Number(f.assignmentId)) || cur;
  // matières (code + type) : une entrée par couple, l'affectation choisie sert de point de départ
  const subjects = [...new Map(list.map((a) => [`${a.code}|${a.type}`, a])).values()];
  // groupes possibles pour ce type : TD (ou groupes de langue), TP (TP, moitiés, langue)
  // tous les groupes (TD, TP, langues) : une séance de TP peut passer sur un TD et inversement
  const groupChoices = base?.type === 'CM' ? [] : (data.groups || []).map((g) => g.name);
  const sameSubject = list0.filter((a) => base && a.code === base.code && a.type === base.type);
  const existing = sameSubject.find((a) => String(a.group).split('#')[0] === f.group && Number(a.teacherId) === Number(f.teacherId));
  const teachers = data.allTeachers || [];
  const sel = 'h-9 w-full rounded-lg bg-slate-100 px-2 text-[13px]';
  const save = () => {
    const body = { week: Number(f.week), day: f.day, slot: slotOf(f.start, f.start + f.minutes), room: f.room || null, locked: f.locked, kind: f.eval ? 'eval' : null };
    if (JSON.stringify([...f.co].sort()) !== JSON.stringify([...co0].sort())) body.co = f.co;
    if (JSON.stringify([...f.extra].sort()) !== JSON.stringify([...extra0].sort())) body.extra = f.extra;
    if (f.validated !== Boolean(s.validated)) body.validated = f.validated;
    if (base?.type !== 'CM' && (f.group !== String(cur?.group || '').split('#')[0] || Number(f.teacherId) !== Number(cur?.teacherId))) {
      if (existing) body.assignmentId = existing.assignmentId;
      else { body.assignmentId = base.assignmentId; body.groupName = f.group; body.teacherId = Number(f.teacherId); }
    } else if (Number(f.assignmentId) !== s.assignmentId) body.assignmentId = Number(f.assignmentId);
    onSave(body);
  };
  return (
    <div className="fixed inset-0 z-[60] grid place-items-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Modifier la séance" onClick={onClose}>
      <div className="w-full max-w-lg space-y-3 rounded-2xl bg-white p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-semibold">Modifier la séance</h2>
          <button type="button" onClick={onClose} aria-label="Fermer" className="grid size-7 place-items-center rounded-full bg-red-50 text-red-600 hover:bg-red-100"><X className="size-4" /></button>
        </div>
        <label className="block text-[12px] font-medium text-slate-600">Matière et type
          <select className={sel} value={`${base?.code}|${base?.type}`} onChange={(e) => {
            const a = subjects.find((x) => `${x.code}|${x.type}` === e.target.value);
            if (a) set({ assignmentId: a.assignmentId, group: String(a.group).split('#')[0], teacherId: a.teacherId });
          }}>
            {subjects.map((a) => <option key={`${a.code}|${a.type}`} value={`${a.code}|${a.type}`}>{a.code} {a.type} · {a.title}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-[12px] font-medium text-slate-600">Groupe
            <select className={sel} value={f.group} disabled={base?.type === 'CM'} onChange={(e) => {
              const g = e.target.value;
              // l'enseignant déjà affecté à ce groupe pour cette matière, s'il y en a un
              const a = sameSubject.find((x) => String(x.group).split('#')[0] === g);
              set({ group: g, ...(a && !sameSubject.some((x) => String(x.group).split('#')[0] === g && Number(x.teacherId) === Number(f.teacherId)) ? { teacherId: a.teacherId } : {}) });
            }}>
              {base?.type === 'CM' ? <option value={f.group}>{f.group}</option>
                : (() => {
                  const opt = (g) => <option key={g} value={g}>{g}{sameSubject.some((x) => String(x.group).split('#')[0] === g) ? '' : ' (pas encore affecté)'}</option>;
                  const gs = data.groups || [];
                  const known = new Set(groupChoices);
                  return [
                    ...(known.has(f.group) ? [] : [opt(f.group)]),
                    ...[['TD', (g) => g.type === 'TD' && g.kind !== 'lang'], ['TP', (g) => g.type === 'TP' && g.kind !== 'lang'], ['Langues', (g) => g.kind === 'lang']]
                      .map(([label, keep]) => { const l = gs.filter(keep); return l.length ? <optgroup key={label} label={label}>{l.map((g) => opt(g.name))}</optgroup> : null; }),
                  ];
                })()}
            </select>
          </label>
          <label className="block text-[12px] font-medium text-slate-600">Enseignant
            <select className={sel} value={f.teacherId} onChange={(e) => set({ teacherId: Number(e.target.value) })}>
              {teachers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
        </div>
        {base?.type !== 'CM' && (
          <div className="space-y-1">
            <span className="block text-[12px] font-medium text-slate-600">Groupes ou sous-groupes en plus <span className="font-normal text-slate-500">(même séance, même enseignant, même moment)</span></span>
            {[['TD', (g) => g.type === 'TD' && g.kind !== 'lang'], ['TP', (g) => g.type === 'TP' && g.kind !== 'lang'], ['Langues', (g) => g.kind === 'lang']].map(([label, keep]) => {
              const gs = (data.groups || []).filter((g) => keep(g) && g.name !== f.group);
              if (!gs.length) return null;
              return (
                <div key={label} className="flex items-start gap-2">
                  <span className="w-14 shrink-0 pt-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</span>
                  <div className="flex flex-wrap gap-1">
                    {gs.map((g) => {
                      const on = f.extra.includes(g.name);
                      return (
                        <button key={g.name} type="button" aria-pressed={on} onClick={() => set({ extra: on ? f.extra.filter((x) => x !== g.name) : [...f.extra, g.name] })}
                          className={`rounded-full px-2.5 py-0.5 text-[12px] font-medium ${on ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>
                          {g.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div className="space-y-1">
          <span className="block text-[12px] font-medium text-slate-600">Co-intervenants <span className="font-normal text-slate-500">(séance conjointe : même groupe, même moment, plusieurs enseignants)</span></span>
          <div className="flex flex-wrap items-center gap-1">
            {f.co.map((id) => (
              <span key={id} className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-2.5 py-0.5 text-[12.5px] font-medium text-white">
                {teachers.find((t) => t.id === id)?.name || id}
                <button type="button" aria-label="Retirer" onClick={() => set({ co: f.co.filter((x) => x !== id) })}><X className="size-3" /></button>
              </span>
            ))}
            <select className="h-8 rounded-lg bg-slate-100 px-2 text-[12.5px]" value="" aria-label="Ajouter un co-intervenant"
              onChange={(e) => e.target.value && set({ co: [...new Set([...f.co, Number(e.target.value)])] })}>
              <option value="">+ Ajouter un enseignant…</option>
              {teachers.filter((t) => t.id !== Number(f.teacherId) && !f.co.includes(t.id)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
        </div>
        {base?.type !== 'CM' && !existing && (
          <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-[12px] text-amber-900">
            Cet enseignant n’est pas encore affecté au groupe {f.group} pour {base?.code} {base?.type} : l’affectation sera ajoutée à la Répartition ({hhmm(f.minutes).replace(/^0/, '')}).
          </p>
        )}
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-[12px] font-medium text-slate-600">Semaine
            <select className={sel} value={f.week} onChange={(e) => set({ week: Number(e.target.value) })}>
              {data.weeks.map((w) => <option key={w.week} value={w.week}>S{w.week} · {fmtMonday(w.monday)}{w.exam ? ' · éval.' : ''}</option>)}
            </select>
          </label>
          <label className="block text-[12px] font-medium text-slate-600">Jour
            <select className={sel} value={f.day} onChange={(e) => set({ day: e.target.value })}>
              {data.days.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
            </select>
          </label>
          <label className="block text-[12px] font-medium text-slate-600">Début
            <select className={sel} value={f.start} onChange={(e) => set({ start: Number(e.target.value) })}>
              {starts.map((m) => <option key={m} value={m}>{hhmm(m)}</option>)}
            </select>
          </label>
          <label className="block text-[12px] font-medium text-slate-600">Durée (fin à {hhmm(f.start + f.minutes)})
            <select className={sel} value={f.minutes} onChange={(e) => set({ minutes: Number(e.target.value) })}>
              {durations.sort((x, y) => x - y).map((m) => <option key={m} value={m}>{hhmm(m).replace(/^0/, '')}</option>)}
            </select>
          </label>
          <label className="col-span-2 block text-[12px] font-medium text-slate-600">Salle
            <select className={sel} value={f.room} onChange={(e) => set({ room: e.target.value })}>
              <option value="">Sans salle</option>
              {data.rooms.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
        </div>
        <div className="flex flex-wrap gap-4 text-[13px]">
          <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={f.locked} onChange={(e) => set({ locked: e.target.checked })} /> Verrouillée (le calcul ne la déplace pas)</label>
          <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={f.eval} onChange={(e) => set({ eval: e.target.checked })} /> Séance d’évaluation</label>
          <label className="inline-flex items-center gap-1.5" title="L’enseignant a été contacté et a donné son accord : ce qui ne concerne que lui (indisponibilité, horaires, préférences) ne compte plus comme conflit">
            <input type="checkbox" checked={f.validated} onChange={(e) => set({ validated: e.target.checked })} /> Validée (accord de l’enseignant)</label>
        </div>
        <p className="text-[12px] text-slate-500">Si la modification enfreint une règle (enseignant pris, indisponible…), elle vous est signalée avant d’être appliquée.</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Annuler</Button>
          <Button onClick={save}>Enregistrer</Button>
        </div>
      </div>
    </div>
  );
}

/** Mémos de l'équipe : pour tout le semestre ou pour la semaine affichée ; cochés quand c'est fait. */
function MemosPanel({ memos, setMemos, level, week }) {
  const [text, setText] = useState('');
  const [scope, setScope] = useState('week'); // week | level | all
  const [show, setShow] = useState('open'); // open | all
  const [err, setErr] = useState(null);
  const call = (method, url, body) => api(method, url, body).then((r) => { setMemos(r.memos); setErr(null); return r; }).catch((e) => setErr(errorMessage(e)));
  const add = () => {
    if (!text.trim()) return;
    call('POST', '/api/admin/memos', { text, week: scope === 'week' ? week : null, level: scope === 'all' ? null : level }).then((r) => r && setText(''));
  };
  const mine = memos.filter((m) => (!m.level || m.level === level) && (show === 'all' || !m.done));
  const when = (m) => (m.week ? `S${m.week}` : 'Tout le semestre') + (m.level ? ` · ${m.level}` : ' · tous niveaux');
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-start gap-2">
        <textarea className="min-h-[38px] flex-1 rounded-lg bg-yellow-50 px-2.5 py-1.5 text-[13px] ring-1 ring-yellow-200 focus:outline-none focus:ring-2 focus:ring-yellow-400"
          rows={1} maxLength={1000} placeholder="Nouveau mémo pour l’équipe (ex. demander à M. X sa salle pour la SAÉ)…" value={text}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); add(); } }} />
        <select className="h-9 rounded-lg bg-slate-100 px-2 text-[12.5px]" value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Pour quand">
          <option value="week">Semaine {week} · {level}</option>
          <option value="level">Tout le semestre · {level}</option>
          <option value="all">Tout le semestre · tous niveaux</option>
        </select>
        <Button size="sm" onClick={add} disabled={!text.trim()}>Ajouter</Button>
      </div>
      {err && <p className="text-[12px] text-red-700">{err}</p>}
      <div className="flex items-center gap-3 text-[12px] text-slate-500">
        <label className="inline-flex items-center gap-1"><input type="radio" checked={show === 'open'} onChange={() => setShow('open')} /> À faire</label>
        <label className="inline-flex items-center gap-1"><input type="radio" checked={show === 'all'} onChange={() => setShow('all')} /> Tous (avec les faits)</label>
        <span>Partagés avec vos collègues · Entrée pour ajouter</span>
      </div>
      {!mine.length && <p className="text-[12.5px] text-slate-500">Aucun mémo{show === 'open' ? ' à faire' : ''}.</p>}
      <ul className="grid gap-1.5 md:grid-cols-2">
        {mine.map((m) => (
          <li key={m.id} className={`flex items-start gap-2 rounded-lg px-2.5 py-1.5 ring-1 ${m.done ? 'bg-slate-50 text-slate-400 ring-slate-200' : m.week === week ? 'bg-yellow-50 ring-yellow-300' : 'bg-yellow-50/60 ring-yellow-200'}`}>
            <input type="checkbox" className="mt-1" checked={m.done} title="Fait" onChange={(e) => call('PUT', `/api/admin/memos/${m.id}`, { done: e.target.checked })} />
            <div className="min-w-0 flex-1">
              <p className={`whitespace-pre-wrap text-[13px] ${m.done ? 'line-through' : 'text-slate-900'}`}>{m.text}</p>
              <p className="text-[11px] text-slate-500">{when(m)} · {m.author} · {new Date(m.createdAt).toLocaleDateString('fr-FR')}</p>
            </div>
            <button type="button" className="text-slate-400 hover:text-red-600" aria-label="Supprimer le mémo" title="Supprimer"
              onClick={() => window.confirm('Supprimer ce mémo pour toute l’équipe ?') && call('DELETE', `/api/admin/memos/${m.id}`)}><X className="size-3.5" /></button>
          </li>
        ))}
      </ul>
    </div>
  );
}
