/**
 * Étape « Disponibilités ».
 * - Grille jours × créneaux réels du département, 4 niveaux + « non renseigné » (neutre, plus de
 *   grille pré-remplie en rouge dont on ne sait pas si elle a été modifiée).
 * - Absences datées, première semaine de disponibilité, début possible à 8h.
 */
import { useState } from 'react';
import { ABSENCE_PERIODS, absenceRange, availabilityStats, slotKey } from '@shared/schemas.js';
import { Button, Card, Field, Select, inputClass } from '../ui.jsx';

export const LEVELS = {
  preferred: { label: 'Préféré', cell: 'bg-emerald-700 text-white', chip: 'bg-emerald-600', symbol: '★' },
  possible: { label: 'Possible', cell: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200', chip: 'bg-emerald-50 ring-1 ring-emerald-300', symbol: '✓' },
  avoid: { label: 'À éviter', cell: 'bg-amber-300 text-amber-950', chip: 'bg-amber-300', symbol: '~' },
  unavailable: { label: 'Impossible', cell: 'bg-slate-700 text-white', chip: 'bg-slate-700', symbol: '✕' },
};
const UNSET = 'bg-[repeating-linear-gradient(45deg,#fff,#fff_5px,#f1f5f9_5px,#f1f5f9_10px)] text-slate-400 ring-1 ring-inset ring-slate-300';

export default function StepAvailability({ draft, update, config, readOnly, showErrors }) {
  const [brush, setBrush] = useState('unavailable');
  const av = draft.availability;
  const stats = availabilityStats(av, config);
  const fmtSlot = (s) => s.split('-').map((t) => t.replace(':', 'h').replace(/^0/, ''));

  function paint(cells, toggle = false) {
    if (readOnly) return;
    update((d) => {
      const next = { ...d.availability };
      const clear = toggle && cells.every(([day, s]) => next[slotKey(day, s)] === brush);
      for (const [day, s] of cells) {
        if (clear) delete next[slotKey(day, s)];
        else next[slotKey(day, s)] = brush;
      }
      return { availability: next };
    });
  }
  const fillRest = (level) =>
    update((d) => {
      const next = { ...d.availability };
      for (const day of config.days) for (const s of config.slots) next[slotKey(day.key, s)] ??= level;
      return { availability: next };
    });
  const setEx = (fn) => update((d) => ({ exceptions: fn(d.exceptions) }));
  const teaching = config.weeks.filter((w) => w.kind === 'teaching' || w.kind === 'intro');

  return (
    <div className="space-y-5">
      <p className="text-sm text-slate-600">
        Choisissez un niveau puis touchez les cases (toucher à nouveau une case l&apos;efface). Toucher un jour ou un horaire remplit toute la colonne ou la ligne.
        Toutes les cases doivent être renseignées.
      </p>

      {!readOnly && (
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Niveau à appliquer">
          {Object.entries(LEVELS).map(([key, l]) => (
            <button key={key} type="button" role="radio" aria-checked={brush === key} onClick={() => setBrush(key)}
              className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ring-1 ${
                brush === key ? 'bg-blue-50 text-blue-900 ring-2 ring-blue-900' : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'
              }`}>
              <span className={`size-4 rounded ${l.chip}`} /> {l.label}
            </button>
          ))}
        </div>
      )}

      <Card className={`overflow-x-auto p-2 sm:p-4 ${showErrors && stats.unset ? 'ring-2 ring-red-300' : ''}`}>
        <table className="w-full table-fixed border-separate border-spacing-1 text-sm">
          <thead>
            <tr>
              <th className="w-14 sm:w-20" />
              {config.days.map((d) => (
                <th key={d.key} className="font-medium text-slate-700">
                  <button type="button" disabled={readOnly} onClick={() => paint(config.slots.map((s) => [d.key, s]))}
                    className="w-full rounded py-1 hover:bg-slate-100 disabled:hover:bg-transparent">
                    <span className="sm:hidden">{d.short}</span>
                    <span className="hidden sm:inline">{d.label}</span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {config.slots.map((s) => (
              <tr key={s}>
                <th className="text-left text-xs font-normal whitespace-nowrap text-slate-500">
                  <button type="button" disabled={readOnly} onClick={() => paint(config.days.map((d) => [d.key, s]))}
                    className="rounded px-1 py-1 text-left hover:bg-slate-100 disabled:hover:bg-transparent">
                    {fmtSlot(s).map((t, i) => <span key={i} className="block leading-tight">{t}</span>)}
                  </button>
                </th>
                {config.days.map((d) => {
                  const level = av[slotKey(d.key, s)];
                  return (
                    <td key={d.key}>
                      <button type="button" disabled={readOnly} onClick={() => paint([[d.key, s]], true)}
                        aria-label={`${d.label} ${s} : ${level ? LEVELS[level].label : 'non renseigné'}`}
                        className={`h-11 w-full rounded-md text-base font-semibold transition ${level ? LEVELS[level].cell : UNSET} ${readOnly ? '' : 'hover:opacity-80'}`}>
                        {level ? LEVELS[level].symbol : '?'}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-600">
        <span><strong className="text-emerald-700">{stats.preferred}</strong> préférés</span>
        <span><strong>{stats.possible}</strong> possibles</span>
        <span><strong className="text-amber-700">{stats.avoid}</strong> à éviter</span>
        <span><strong className="text-slate-800">{stats.unavailable}</strong> impossibles</span>
        {stats.unset > 0 && <span className={showErrors ? 'font-medium text-red-700' : 'text-slate-500'}>{stats.unset} non renseignés</span>}
        {stats.unset > 0 && !readOnly && (
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-slate-500">Compléter les cases vides avec :</span>
            <Button size="sm" variant="secondary" onClick={() => fillRest('possible')}>Possible</Button>
            <Button size="sm" variant="secondary" onClick={() => fillRest('unavailable')}>Impossible</Button>
          </span>
        )}
      </div>

      <Card className="space-y-4 p-5">
        <label className="flex flex-row-reverse items-center justify-between gap-4 text-sm">
          <input type="checkbox" className="ios-switch" checked={!!draft.early8h} disabled={readOnly}
            onChange={(e) => update({ early8h: e.target.checked })} />
          <span>Je peux commencer à <strong>8h00</strong> si nécessaire (avant le premier créneau de {fmtSlot(config.slots[0])[0]}).</span>
        </label>
        <Field label="Disponible à partir de">
          <Select value={draft.availableFromWeek} disabled={readOnly} onChange={(v) => update({ availableFromWeek: v })}
            options={[{ value: null, label: 'Dès le début du semestre' }, ...teaching.map((w) => ({ value: w.week, label: `Sem. ${w.week} (du ${w.monday.split('-').reverse().slice(0, 2).join('/')})` }))]} />
        </Field>
      </Card>

      <DatedList kind="absent" title="Absences ponctuelles" addLabel="+ Ajouter une absence"
        text="Colloque, jury, congé, jours pris par un autre établissement… (dates comprises) — toute la journée, ou seulement le matin, le midi, l’après-midi, en fin de journée ou de telle heure à telle heure."
        draft={draft} config={config} readOnly={readOnly} showErrors={showErrors} setEx={setEx} />
      <DatedList kind="available" title="Disponibilités exceptionnelles" addLabel="+ Ajouter une disponibilité exceptionnelle"
        text="Des jours où vous êtes disponible alors que votre grille dit « impossible » ou « à éviter » (ex. un mercredi précis, une semaine sans votre autre établissement) — toute la journée ou seulement le matin, le midi, l’après-midi, en fin de journée ou de telle heure à telle heure. Ces créneaux seront proposés en priorité."
        draft={draft} config={config} readOnly={readOnly} showErrors={showErrors} setEx={setEx} />

      <Card className="p-5">
        <Field
          label="Précisions sur vos disponibilités (facultatif)" htmlFor="availabilityNote"
          hint="Ex. cours en apprentissage le jeudi une semaine sur deux, autre département le mardi…"
        >
          <textarea id="availabilityNote" rows={3} className={inputClass(false)} disabled={readOnly}
            value={draft.availabilityNote || ''} onChange={(e) => update({ availabilityNote: e.target.value })} />
        </Field>
      </Card>
    </div>
  );
}

/**
 * Dates précises de la fiche (tableau « exceptions ») : absences (kind « absent ») ou disponibilités exceptionnelles
 * (kind « available »), du … au …, toute la journée ou une partie (matin, midi, après-midi, fin de journée, plage horaire).
 */
function DatedList({ kind, title, text, addLabel, draft, config, readOnly, showErrors, setEx }) {
  const mine = draft.exceptions.map((e, i) => ({ e, i })).filter(({ e }) => (e.kind || 'absent') === kind);
  return (
    <Card className={`space-y-3 p-5 ${kind === 'available' ? 'ring-1 ring-emerald-200' : ''}`}>
      <div>
        <p className="font-medium">{title}</p>
        <p className="text-sm text-slate-500">{text}</p>
      </div>
      {mine.map(({ e, i }) => {
        const badHours = (e.period || 'day') === 'hours' && !absenceRange(e);
        const bad = showErrors && (!e.from || (e.to && e.to < e.from) || badHours);
        const setE = (patch) => setEx((xs) => xs.map((x, k) => (k === i ? { ...x, ...patch } : x)));
        return (
          <div key={i} className={`grid gap-2 rounded-lg p-3 ring-1 sm:grid-cols-[auto_auto_1fr] sm:items-end ${bad ? 'ring-red-300' : kind === 'available' ? 'bg-emerald-50/50 ring-emerald-200' : 'ring-slate-200'}`}>
            <Field label={kind === 'available' ? 'Le (ou du)' : 'Du'}>
              <input type="date" className={inputClass(bad && !e.from)} value={e.from} disabled={readOnly}
                min={config.weeks[0].monday} onChange={(ev) => setE({ from: ev.target.value })} />
            </Field>
            <Field label="Au (inclus, facultatif)">
              <input type="date" className={inputClass(bad && e.to && e.to < e.from)} value={e.to} disabled={readOnly}
                min={e.from || config.weeks[0].monday} onChange={(ev) => setE({ to: ev.target.value })} />
            </Field>
            <Field label="Moment">
              <div className="flex flex-wrap items-center gap-1.5">
                <Select className="!w-48" value={e.period || 'day'} disabled={readOnly}
                  onChange={(v) => setE({ period: v, ...(v === 'hours' && !e.start ? { start: '10:00', end: '12:00' } : {}) })}
                  options={Object.entries(ABSENCE_PERIODS).map(([value, p]) => ({ value, label: p.from ? `${p.label} (${p.from.replace(':', 'h')}–${p.to.replace(':', 'h')})` : p.label }))} />
                {(e.period || 'day') === 'hours' && (
                  <>
                    <input type="time" step={900} className={`${inputClass(showErrors && badHours)} !w-28`} value={e.start || ''} disabled={readOnly} aria-label="De" onChange={(ev) => setE({ start: ev.target.value || null })} />
                    <span className="text-sm text-slate-500">à</span>
                    <input type="time" step={900} className={`${inputClass(showErrors && badHours)} !w-28`} value={e.end || ''} disabled={readOnly} aria-label="À" onChange={(ev) => setE({ end: ev.target.value || null })} />
                  </>
                )}
              </div>
            </Field>
            <div className="sm:col-span-2">
              <Field label={kind === 'available' ? 'Précision (facultatif)' : 'Motif (facultatif)'}>
                <input className={inputClass(false)} value={e.note} maxLength={200} disabled={readOnly} onChange={(ev) => setE({ note: ev.target.value })} />
              </Field>
            </div>
            {!readOnly && <Button variant="ghost" size="sm" onClick={() => setEx((xs) => xs.filter((_, k) => k !== i))}>Retirer</Button>}
          </div>
        );
      })}
      {!readOnly && (
        <Button variant="secondary" size="sm" onClick={() => setEx((xs) => [...xs, { from: '', to: '', note: '', period: 'day', start: null, end: null, kind }])}>{addLabel}</Button>
      )}
    </Card>
  );
}
