/**
 * Onglet « Calendrier » : déclaration manuelle du calendrier universitaire.
 * - Ouverture / clôture de la collecte des vœux.
 * - Semaines du semestre (générées entre deux dates) : cours, vacances, évaluations, banalisée…
 * - Jours fériés, créneaux horaires de la grille de disponibilités, semaine de début des SAÉ.
 */
import { useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { api } from '../../api.js';
import { WEEK_KINDS, buildWeeks } from '@shared/calendar.js';
import { DEFAULT_SLOTS, ROOM_MODES, TIMETABLE_DEFAULTS } from '@shared/schemas.js';
import { geaWeeks, weeksLookLike } from '@shared/calendarGea.js';
import { Alert, Button, Card, Field, Segmented, Select, inputClass } from '../../components/ui.jsx';
import { Feedback, Loading, PageTitle, useAction } from './common.jsx';

const KIND_STYLE = {
  intro: 'bg-sky-50',
  teaching: 'bg-white',
  holiday: 'bg-slate-100 text-slate-500',
  exam: 'bg-violet-50',
  free: 'bg-amber-50',
};
const toDate = (iso) => (iso ? iso.slice(0, 10) : '');
const fmt = (iso) => iso.split('-').reverse().join('/');

export default function AdminCalendar() {
  const { campaign, reloadCampaign, setDirty: setLayoutDirty } = useOutletContext();
  const [form, setForm] = useState(null);
  const [range, setRange] = useState({ start: '', end: '' });
  const [dirty, setDirtyLocal] = useState(false);
  const [rangeError, setRangeError] = useState(null);
  const [swapped, setSwapped] = useState(null); // semaines remplacées au changement de parité
  const setDirty = (v) => {
    setDirtyLocal(v);
    setLayoutDirty(v);
  };
  useEffect(() => () => setLayoutDirty(false), [setLayoutDirty]);
  const [action, run, clear] = useAction();

  useEffect(() => {
    if (!campaign || dirty) return;
    const c = campaign.config;
    setForm({
      label: campaign.label,
      opensAt: toDate(campaign.opensAt),
      closesAt: toDate(campaign.closesAt),
      weeks: c.weeks,
      publicHolidays: c.publicHolidays || [],
      slots: c.slots,
      saeFromWeek: c.saeFromWeek ?? null,
      timetable: { ...TIMETABLE_DEFAULTS, ...(c.timetable || {}) },
      parity: c.parity || 'odd',
      levels: c.levels,
    });
    setRange({ start: c.weeks[0]?.monday || '', end: c.weeks.at(-1)?.monday || '' });
  }, [campaign, dirty]);

  // lien « Régler → » (Réglages, Emploi du temps) : aller directement à la section visée
  useEffect(() => {
    if (form && window.location.hash) document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [Boolean(form)]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!form) return <Loading />;
  const set = (patch) => {
    setForm((f) => ({ ...f, ...patch }));
    setDirty(true);
  };
  const setWeek = (i, patch) => set({ weeks: form.weeks.map((w, k) => (k === i ? { ...w, ...patch } : w)) });
  const counts = Object.fromEntries(Object.keys(WEEK_KINDS).map((k) => [k, form.weeks.filter((w) => w.kind === k).length]));
  const slotsChanged = campaign && JSON.stringify(form.slots) !== JSON.stringify(campaign.config.slots);

  const datesMissing = !form.opensAt || !form.closesAt;
  async function save() {
    if (datesMissing) return;
    const body = {
      ...form,
      opensAt: new Date(`${form.opensAt}T00:00:00`).toISOString(),
      closesAt: new Date(`${form.closesAt}T23:59:59`).toISOString(),
      slots: form.slots.map((s) => s.trim()),
    };
    const r = await run(() => api('PUT', '/api/admin/campaign', body), (x) => x.warnings?.length
      ? `Calendrier enregistré. À vérifier : ${x.warnings.join(' ')}`
      : 'Calendrier enregistré : il s’applique immédiatement aux fiches des enseignants.');
    if (r) {
      setDirty(false);
      reloadCampaign();
    }
  }

  return (
    <>
      <PageTitle title="Calendrier universitaire"
        actions={<Button onClick={save} disabled={!dirty || action.busy || datesMissing}>{action.busy ? 'Enregistrement…' : dirty ? 'Enregistrer le calendrier' : 'Enregistré'}</Button>}>
        Déclarez les semaines du semestre et leur nature. Les enseignants ne peuvent choisir que des semaines qui ne sont pas des vacances.
      </PageTitle>
      <Feedback state={action} onClose={clear} />

      <Card className="grid gap-4 p-5 sm:grid-cols-3">
        <div className="sm:col-span-3">
          <Field label="Nom de la campagne"><input className={inputClass(false)} value={form.label} onChange={(e) => set({ label: e.target.value })} /></Field>
        </div>
        <Field label="Ouverture de la collecte des vœux">
          <input type="date" className={inputClass(false)} value={form.opensAt} onChange={(e) => set({ opensAt: e.target.value })} />
        </Field>
        <Field label="Date limite de réponse" error={form.closesAt && form.opensAt && form.closesAt < form.opensAt ? 'Doit être après l’ouverture.' : null}>
          <input type="date" className={inputClass(false)} value={form.closesAt} onChange={(e) => set({ closesAt: e.target.value })} />
        </Field>
        <Field label="Les SAÉ commencent à partir de" hint="Contrôle affiché aux enseignants (avertissement)">
          <Select value={form.saeFromWeek} onChange={(v) => set({ saeFromWeek: v })}
            options={[{ value: null, label: 'Pas de règle' }, ...form.weeks.filter((w) => w.kind !== 'holiday').map((w) => ({ value: w.week, label: `Sem. ${w.week} (${fmt(w.monday)})` }))]} />
        </Field>
      </Card>

      <Card className="space-y-4 p-5" id="regles-edt">
        <div>
          <h2 className="font-semibold">Règles de l’emploi du temps</h2>
          <p className="text-sm text-slate-500">Respectées par la génération automatique et par les trois scénarios ; signalées en rouge si une séance déplacée à la main ne les respecte pas.</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Pause déjeuner minimale" hint="Pour les étudiants ; 0 = pas de règle">
            <Select value={form.timetable.lunchMin} onChange={(v) => set({ timetable: { ...form.timetable, lunchMin: v } })}
              options={[0, 30, 45, 60, 75, 90, 105, 120].map((m) => ({ value: m, label: m ? (m % 60 ? `${Math.floor(m / 60) ? `${Math.floor(m / 60)} h ` : ''}${m % 60} min` : `${m / 60} h`) : 'Pas de règle' }))} />
          </Field>
          <Field label="Pause déjeuner : à partir de" hint="Début de la fenêtre où doit tenir la pause">
            <Select value={form.timetable.lunchFrom || '11:30'} onChange={(v) => set({ timetable: { ...form.timetable, lunchFrom: v } })}
              options={['11:00', '11:15', '11:30', '11:45', '12:00', '12:30'].map((t) => ({ value: t, label: t.replace(':', 'h') }))} />
          </Field>
          <Field label="Pause déjeuner : jusqu’à" hint="Fin de la fenêtre où doit tenir la pause">
            <Select value={form.timetable.lunchTo || '14:00'} onChange={(v) => set({ timetable: { ...form.timetable, lunchTo: v } })}
              options={['13:00', '13:30', '14:00', '14:30', '15:00'].map((t) => ({ value: t, label: t.replace(':', 'h') }))} />
          </Field>
          <Field label="Heures de cours maximum par jour" hint="Seulement le temps des séances programmées, pauses non comptées ; par groupe d’étudiants et par enseignant ; 0 = pas de limite">
            <Select value={form.timetable.maxDailyHours} onChange={(v) => set({ timetable: { ...form.timetable, maxDailyHours: v } })}
              options={[0, 4, 5, 6, 7, 8, 9, 10].map((h) => ({ value: h, label: h ? `${h} h` : 'Pas de limite' }))} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-[14px] text-slate-700">
          <input type="checkbox" checked={form.timetable.teacherLunch} onChange={(e) => set({ timetable: { ...form.timetable, teacherLunch: e.target.checked } })} />
          La pause déjeuner minimale s’applique aussi aux enseignants
        </label>
        <label className="flex items-start gap-2 text-[14px] text-slate-700">
          <span className="w-full">Démarrage des cours dans le semestre
            <select className="mt-1 block w-full rounded-lg px-2 py-1.5 ring-1 ring-slate-300" value={form.timetable.spread || 'even'}
              onChange={(e) => set({ timetable: { ...form.timetable, spread: e.target.value } })}>
              <option value="even">Départs échelonnés : chaque cours toutes les semaines une fois commencé, les cours ne démarrent pas tous la 1re semaine</option>
              <option value="early">Tous au plus tôt (chaque cours dès la 1re semaine possible)</option>
            </select>
          </span>
        </label>
        <label className="flex items-start gap-2 text-[14px] text-slate-700">
          <span className="w-full">Salles à la génération
            <select className="mt-1 block w-full rounded-lg px-2 py-1.5 ring-1 ring-slate-300" value={form.timetable.roomMode || (form.timetable.useRooms === false ? 'none' : 'all')}
              onChange={(e) => set({ timetable: { ...form.timetable, roomMode: e.target.value, useRooms: e.target.value !== 'none' } })}>
              {Object.entries(ROOM_MODES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            <span className="block text-[12px] text-slate-500">Se change aussi depuis l’emploi du temps. Les cours en ligne n’ont jamais besoin de salle. Astuce : générer un niveau, le verrouiller, puis passer au suivant.</span>
          </span>
        </label>
      </Card>

      <Card className="space-y-4 p-5">
        <div>
          <h2 className="font-semibold">Niveaux et semestres</h2>
          <p className="text-sm text-slate-500">Choisissez les semestres concernés par cette campagne, puis les dates de chaque niveau. Les enseignants ne voient que les ressources des semestres actifs.</p>
        </div>
        <Segmented value={form.parity} name="Parité" onChange={(v) => {
          // Semaines du calendrier 2026-2027 de l'autre parité : remplacées par celles du semestre choisi
          if (v !== form.parity && weeksLookLike(form.weeks, form.parity)) {
            set({ parity: v, weeks: geaWeeks(v) });
            setSwapped(v);
          } else set({ parity: v });
        }}
          options={[{ value: 'odd', label: 'Impairs (S1 · S3 · S5)' }, { value: 'even', label: 'Pairs (S2 · S4 · S6)' }]} />
        {swapped && (
          <Alert tone="info">
            Semaines remplacées par celles des semestres {swapped === 'even' ? 'pairs (S6 dès le 7/12, S2 et S4 dès le 11/01, jusqu’aux soutenances de juin)' : 'impairs (rentrée de septembre → évaluations de janvier)'}
            {' '}d’après le calendrier universitaire 2026-2027 : vérifiez-les plus bas, puis enregistrez.
          </Alert>
        )}
        <div className="grid gap-3 lg:grid-cols-3">
          {form.levels.map((l, i) => {
            const P = form.parity === 'odd' ? 'Odd' : 'Even';
            const sem = form.parity === 'odd' ? l.odd : l.even;
            const setL = (f, v) => set({ levels: form.levels.map((x, k) => (k === i ? { ...x, [`${f}${P}`]: v || null } : x)) });
            const date = (f, label, hint) => (
              <Field label={label} hint={hint}>
                <input type="date" aria-label={`${sem} — ${label}`} className={inputClass(false)} value={l[`${f}${P}`] || ''} onChange={(e) => setL(f, e.target.value)} />
              </Field>
            );
            return (
              <div key={l.key} className="space-y-2 rounded-lg bg-slate-50 p-3">
                <p className="text-sm font-semibold">{l.label} · {sem}</p>
                <div className="grid grid-cols-2 gap-2">
                  {date('start', 'Début')}
                  {date('end', 'Fin des cours')}
                  {date('evalEnd', 'Fin des évaluations', 'Contrôles, soutenances')}
                  <div />
                  {date('stageStart', 'Stage du')}
                  {date('stageEnd', 'au')}
                </div>
              </div>
            );
          })}
        </div>
        <p className="text-[13px] text-slate-500">Hors de ces dates (avant le début, après la fin, pendant le stage), les semaines ne sont proposées ni aux enseignants ni à la génération de l’emploi du temps pour ce niveau. Les évaluations peuvent aller jusqu’à la fin des évaluations.</p>
        <p className="text-[13px] text-slate-500">En changeant de parité, pensez à regénérer les semaines ci-dessous pour le nouveau semestre.</p>
      </Card>

      <Card className="space-y-4 p-5">
        <div>
          <h2 className="font-semibold">Semaines du semestre</h2>
          <p className="text-sm text-slate-500">Choisissez la première et la dernière semaine, générez la liste, puis indiquez la nature de chaque semaine. Les types déjà saisis sont conservés.</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Première semaine (un jour de la semaine)">
            <input type="date" className={inputClass(false)} value={range.start} onChange={(e) => setRange((r) => ({ ...r, start: e.target.value }))} />
          </Field>
          <Field label="Dernière semaine">
            <input type="date" className={inputClass(false)} value={range.end} onChange={(e) => setRange((r) => ({ ...r, end: e.target.value }))} />
          </Field>
          <Button variant="secondary" disabled={!range.start || !range.end || range.end < range.start}
            onClick={() => {
              const weeks = buildWeeks(range.start, range.end, form.weeks);
              if ((new Date(range.end) - new Date(range.start)) / 86_400_000 > 7 * 53) {
                setRangeError('La période dépasse un an : choisissez des dates d\u2019un même semestre ou d\u2019une même année universitaire.');
                return;
              }
              setRangeError(null);
              set({ weeks });
            }}>
            Générer les semaines
          </Button>
        </div>
        {rangeError && <Alert tone="error">{rangeError}</Alert>}
        {datesMissing && <Alert tone="warning">Renseignez la date d&apos;ouverture et la date limite pour pouvoir enregistrer.</Alert>}
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600">
          {Object.entries(WEEK_KINDS).map(([k, l]) => counts[k] > 0 && <span key={k}><strong>{counts[k]}</strong> {l.replace(' (non sélectionnable)', '').toLowerCase()}</span>)}
        </p>
        <div className="overflow-x-auto">
          <table className="block w-full text-sm sm:table">
            <thead className="hidden text-left text-xs text-slate-500 uppercase sm:table-header-group">
              <tr><th className="py-2 pr-3 font-medium">Semaine</th><th className="py-2 pr-3 font-medium">Du lundi</th><th className="py-2 pr-3 font-medium">Nature</th><th className="py-2 font-medium">Libellé (facultatif)</th></tr>
            </thead>
            <tbody className="block space-y-1.5 sm:table-row-group sm:space-y-0">
              {form.weeks.map((w, i) => (
                <tr key={`${w.year}-${w.week}`} className={`grid grid-cols-2 gap-1.5 rounded-lg p-2 sm:table-row sm:p-0 ${KIND_STYLE[w.kind]}`}>
                  <td className="font-medium sm:py-1 sm:pr-3 sm:pl-2">Sem. {w.week} <span className="text-xs font-normal text-slate-400">{w.year}</span></td>
                  <td className="text-right text-slate-600 sm:py-1 sm:pr-3 sm:text-left">{fmt(w.monday)}</td>
                  <td className="col-span-2 sm:py-1 sm:pr-3">
                    <select aria-label={`Nature de la semaine ${w.week}`} className="w-full rounded-md border-0 bg-white py-1 pl-2 text-sm ring-1 ring-inset ring-slate-300"
                      value={w.kind} onChange={(e) => setWeek(i, { kind: e.target.value })}>
                      {Object.entries(WEEK_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                  </td>
                  <td className="col-span-2 sm:py-1 sm:pr-2">
                    <input aria-label={`Libellé de la semaine ${w.week}`} className="w-full rounded-md border-0 bg-white px-2 py-1 text-sm ring-1 ring-inset ring-slate-300"
                      value={w.label || ''} maxLength={60} placeholder="Ex. Toussaint, contrôles communs…" onChange={(e) => setWeek(i, { label: e.target.value })} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="space-y-3 p-5">
          <h2 className="font-semibold">Jours fériés et périodes sans cours</h2>
          {form.publicHolidays.map((h, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2">
              <Field label={i === 0 ? 'Du' : undefined}>
                <input type="date" aria-label="Premier jour sans cours" className={inputClass(false)} value={h.date}
                  onChange={(e) => set({ publicHolidays: form.publicHolidays.map((x, k) => (k === i ? { ...x, date: e.target.value } : x)) })} />
              </Field>
              <Field label={i === 0 ? 'Au (période)' : undefined}>
                <input type="date" aria-label="Dernier jour sans cours (vide = un seul jour)" title="Vide = un seul jour" className={inputClass(false)} value={h.to || ''} min={h.date || undefined}
                  onChange={(e) => set({ publicHolidays: form.publicHolidays.map((x, k) => (k === i ? { ...x, to: e.target.value || undefined } : x)) })} />
              </Field>
              <div className="min-w-40 flex-1">
                <Field label={i === 0 ? 'Libellé' : undefined}>
                  <input aria-label="Libellé du jour férié" className={inputClass(false)} value={h.label} maxLength={80}
                    onChange={(e) => set({ publicHolidays: form.publicHolidays.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)) })} />
                </Field>
              </div>
              <div className="flex items-center gap-2 pb-2 text-[13px]" role="group" aria-label="Niveaux concernés">
                {form.levels.map((l) => {
                  const on = !h.levels?.length || h.levels.includes(l.key);
                  const toggle = () => {
                    const cur = h.levels?.length ? h.levels : form.levels.map((x) => x.key);
                    const next = on ? cur.filter((k) => k !== l.key) : [...cur, l.key];
                    const levels = next.length === form.levels.length || !next.length ? undefined : next;
                    set({ publicHolidays: form.publicHolidays.map((x, k) => (k === i ? { ...x, levels } : x)) });
                  };
                  return (
                    <label key={l.key} className="inline-flex items-center gap-1 whitespace-nowrap">
                      <input type="checkbox" checked={on} onChange={toggle} aria-label={`${l.label} — ${h.label || h.date}`} />{l.key}
                    </label>
                  );
                })}
              </div>
              <Button variant="ghost" size="sm" onClick={() => set({ publicHolidays: form.publicHolidays.filter((_, k) => k !== i) })}>Retirer</Button>
            </div>
          ))}
          <p className="text-[13px] text-slate-500">Aucun cours n’est placé ces jours-là pour les niveaux cochés : un jour (laissez « Au » vide) ou une période du … au … (ex. oraux de SAÉ du 25 au 29 janvier pour le BUT1, journée des posters pour BUT1 et BUT2).</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={() => set({ publicHolidays: [...form.publicHolidays, { date: '', label: '' }] })}>+ Ajouter un jour</Button>
            <Button variant="secondary" size="sm" onClick={() => set({ publicHolidays: [...form.publicHolidays, { date: '', to: '', label: '' }] })}>+ Ajouter une période</Button>
          </div>
        </Card>

        <Card className="space-y-3 p-5">
          <div>
            <h2 className="font-semibold">Créneaux horaires</h2>
            <p className="text-sm text-slate-500">Lignes de la grille de disponibilités des enseignants et du planning des salles.</p>
          </div>
          {form.slots.map((s, i) => {
            const [start = '', end = ''] = s.split('-');
            const update = (a, b) => set({ slots: form.slots.map((x, k) => (k === i ? `${a}-${b}` : x)) });
            return (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <input type="time" aria-label={`Début du créneau ${i + 1}`} className={`${inputClass(false)} !w-28`} value={start} onChange={(e) => update(e.target.value, end)} />
                <span className="text-slate-400">→</span>
                <input type="time" aria-label={`Fin du créneau ${i + 1}`} className={`${inputClass(false)} !w-28`} value={end} onChange={(e) => update(start, e.target.value)} />
                <Button variant="ghost" size="sm" disabled={form.slots.length <= 1} onClick={() => set({ slots: form.slots.filter((_, k) => k !== i) })}>Retirer</Button>
              </div>
            );
          })}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={() => {
              // nouveau créneau de 1h30, juste après le dernier
              const last = [...form.slots].sort().at(-1)?.slice(6, 11) || '08:30';
              const m = Number(last.slice(0, 2)) * 60 + Number(last.slice(3, 5));
              const t = (x) => `${String(Math.floor(x / 60) % 24).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
              set({ slots: [...form.slots, `${t(m)}-${t(m + 90)}`] });
            }}>+ Ajouter un créneau</Button>
            <Button variant="ghost" size="sm" title="8h30-10h, 10h-11h30, 11h30-13h, 13h-14h30, 14h30-16h, 16h-17h30, 17h30-19h"
              onClick={() => set({ slots: DEFAULT_SLOTS })}>Créneaux de 1h30 sans pause (8h30 → 19h)</Button>
          </div>
          <p className="text-[13px] text-slate-500">Changer les créneaux ne fait rien perdre : les grilles déjà remplies par les enseignants sont reportées sur les nouveaux créneaux à l’enregistrement.</p>
          {slotsChanged && (
            <Alert tone="warning">
              Modifier les créneaux en cours de campagne : les disponibilités et le planning des salles saisis sur les créneaux supprimés ne seront plus pris en compte, et les enseignants devront renseigner les nouveaux créneaux.
            </Alert>
          )}
        </Card>
      </div>
    </>
  );
}
