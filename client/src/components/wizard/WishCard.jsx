/**
 * Carte d'un vœu : une ressource ou SAÉ, ses interventions CM / TD / TP,
 * l'évaluation, les besoins de salle et la coordination avec d'autres modules.
 */
import { ChevronDown, ChevronUp, Copy, X } from 'lucide-react';
import { useState } from 'react';
import {
  suggestRooms, EVALUATION_KINDS, ROOM_NEEDS, RHYTHMS, fmtH, formatWeeks, groupCount, interventionHours,
  newIntervention, sessionsPerGroup,
  courseGroups, sessionPlanHours, sessionPlanTotal, SESSION_AT, scheduleHours, scheduleHoursPerGroup, scheduleFor, schedulePerGroup, scheduleWeeks, weekOfDate,
} from '@shared/schemas.js';
import { Card, Chip, DecimalInput, Field, Segmented, Select, inputClass } from '../ui.jsx';
import WeekPicker from './WeekPicker.jsx';
import CrossDeclarations from './CrossDeclarations.jsx';
import { semesterOf, weekOutside } from '@shared/levels.js';

const TYPE_STYLE = { CM: 'bg-emerald-100 text-emerald-900', TD: 'bg-blue-100 text-blue-900', TP: 'bg-amber-100 text-amber-900' };

export function CourseBadges({ course, config }) {
  const sem = config.semesters.find((s) => s.key === course.semester);
  return (
    <span className="flex flex-wrap items-center gap-1 text-xs text-slate-500">
      <span className="font-mono">{course.code}</span>
      {course.apogee && <span className="font-mono text-slate-400">· {course.apogee}</span>}
      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">{sem?.label ?? course.semester}</span>
      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">{course.parcours ? `Parcours ${course.parcours}` : 'Tronc commun'}</span>
      {course.kind === 'SAE' && <span className="rounded bg-violet-100 px-1.5 py-0.5 text-violet-800">SAÉ</span>}
      {course.toConfirm && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-800" title="Intitulé ou code reconstitué, à vérifier">à confirmer</span>}
    </span>
  );
}

export default function WishCard({ wish, index, count, course, wishes, coursesById, config, rooms = [], availability = {}, readOnly, issues, showErrors, onChange, onRemove, onMove, defaultOpen,
  colleagues = [], adminMode = false, teacherId = null, onOpenFiche = null }) {
  const [open, setOpen] = useState(defaultOpen);
  const [cross, setCross] = useState(false); // équipe programme : déclarations de tous les enseignants pour cette ressource
  const hasErrors = showErrors && issues.length > 0;
  const setIv = (type, patch) =>
    onChange({ interventions: wish.interventions.map((iv) => (iv.type === type ? { ...iv, ...patch } : iv)) });
  const toggleType = (type) => {
    const exists = wish.interventions.some((iv) => iv.type === type);
    const next = exists
      ? wish.interventions.filter((iv) => iv.type !== type)
      : [...wish.interventions, newIntervention(type, course)].sort((a, b) => 'CMTDTP'.indexOf(a.type) - 'CMTDTP'.indexOf(b.type));
    onChange({ interventions: next });
  };
  const ev = wish.evaluation;
  const setEv = (patch) => onChange({ evaluation: { ...ev, ...patch } });
  const totalHours = wish.interventions.reduce((s, iv) => s + interventionHours(iv), 0);
  const overPn = wish.interventions.some((iv) => {
    const pn = { CM: course.pnCm, TD: course.pnTd, TP: course.pnTp }[iv.type];
    return pn && iv.hoursPerGroup > pn;
  });

  return (
    <Card className={`overflow-hidden ${hasErrors ? 'ring-2 ring-red-300' : ''}`}>
      {/* En-tête */}
      <div className="flex items-start gap-3 p-4">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-blue-900 text-sm font-semibold text-white" title="Ordre de préférence">{index + 1}</span>
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <p className="font-medium leading-snug">{course.title}</p>
          <CourseBadges course={course} config={config} />
          {!open && (
            <p className="mt-1 text-sm text-slate-600">
              {wish.interventions.length
                ? wish.interventions.map((iv) => `${iv.type} ${fmtH(interventionHours(iv))}`).join(' · ')
                : 'Aucune intervention choisie'}
              {hasErrors && <span className="ml-2 font-medium text-red-700">· à compléter</span>}
            </p>
          )}
        </button>
        <div className="flex shrink-0 items-center">
          {!readOnly && (
            <>
              <IconButton label="Monter" disabled={index === 0} onClick={() => onMove(-1)}>↑</IconButton>
              <IconButton label="Descendre" disabled={index === count - 1} onClick={() => onMove(1)}>↓</IconButton>
              <IconButton label="Retirer ce vœu" className="ml-1 text-red-700"
                onClick={() => window.confirm(`Retirer « ${course.title} » de vos vœux ? Tout ce que vous avez saisi pour ce module sera perdu.`) && onRemove()}>✕</IconButton>
            </>
          )}
          <IconButton label={open ? 'Replier' : 'Déplier'} onClick={() => setOpen((o) => !o)}>{open ? '▴' : '▾'}</IconButton>
        </div>
      </div>

      {open && (
        <div className="space-y-5 border-t border-slate-100 p-4">
          {adminMode && (
            <div className="rounded-lg ring-1 ring-blue-200">
              <button type="button" className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm font-semibold text-blue-900" onClick={() => setCross((v) => !v)} aria-expanded={cross}>
                <span>⇄ Croiser avec les autres déclarations de {course.code}</span><span>{cross ? '▴' : '▾'}</span>
              </button>
              {cross && <div className="border-t border-blue-100 p-3"><CrossDeclarations courseId={course.id} currentTeacherId={teacherId} config={config} onOpenFiche={onOpenFiche} /></div>}
            </div>
          )}
          {hasErrors && (
            <ul className="list-disc space-y-0.5 rounded-lg bg-red-50 py-2 pr-3 pl-7 text-sm text-red-800">
              {issues.map((i, k) => <li key={k}>{i.message}</li>)}
            </ul>
          )}

          {/* Types d'intervention */}
          <div className="space-y-2">
            <p className="text-sm font-medium text-slate-800">Je souhaite assurer</p>
            <div className="flex flex-wrap gap-2">
              {['CM', 'TD', 'TP'].map((t) => (
                <Chip key={t} active={wish.interventions.some((iv) => iv.type === t)} disabled={readOnly} onClick={() => toggleType(t)}>
                  {t === 'CM' ? 'CM (amphi)' : t}
                </Chip>
              ))}
            </div>
            {wish.interventions.some((iv) => iv.type === 'CM') && (
              <p className="text-xs text-slate-500">Un CM mobilise toute la {course.parcours ? `promotion du parcours ${course.parcours}` : 'promotion'} : il sera placé avant les TD.</p>
            )}
          </div>

          {/* Co-intervenants : choisis dès le début (ils servent ensuite au déroulé par séance) */}
          {wish.interventions.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-sm font-medium text-slate-800">Co-intervenant(s) <span className="font-normal text-slate-500">— facultatif</span></p>
              <CoTeachers ids={wish.coTeacherIds || []} colleagues={colleagues} readOnly={readOnly} adminMode={adminMode} onOpenFiche={onOpenFiche}
                anyOn={Boolean(wish.coAny)} onAny={(v) => onChange({ coAny: v })}
                onChange={(coTeacherIds) => onChange({ coTeacherIds })} />
              {(wish.coTeachers || !readOnly) && (
                <input className={`${inputClass(false)} !py-1.5 text-sm`} value={wish.coTeachers} disabled={readOnly} maxLength={200} placeholder="Autre personne, hors liste (facultatif)"
                  onChange={(e) => onChange({ coTeachers: e.target.value })} />
              )}
            </div>
          )}

          {wish.interventions.map((iv) => (
            <InterventionEditor key={iv.type} iv={iv} course={course} config={config} readOnly={readOnly}
              colleagues={colleagues} coIds={wish.coTeacherIds || []} coAny={Boolean(wish.coAny)} teacherId={teacherId}
              showErrors={showErrors} onChange={(p) => setIv(iv.type, p)} />
          ))}

          {wish.interventions.length > 0 && (
            <>
              {/* Évaluation */}
              <section className="space-y-3 rounded-lg bg-slate-50 p-3 sm:p-4">
                <p className="text-sm font-medium text-slate-800">Évaluation</p>
                <Select value={ev.kind} disabled={readOnly} onChange={(v) => setEv({ kind: v })}
                  options={Object.entries(EVALUATION_KINDS).map(([value, label]) => ({ value, label }))} />
                {(ev.kind === 'common' || ev.kind === 'oral') && (
                  <>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label="Durée" required>
                        <Select value={ev.duration} disabled={readOnly} invalid={showErrors && !ev.duration} onChange={(v) => setEv({ duration: v })}
                          options={[{ value: null, label: 'Choisir…' }, ...[1, 1.5, 2, 2.25, 3, 4, 6].map((h) => ({ value: h, label: fmtH(h) }))]} />
                      </Field>
                      <Field label="Précision (facultatif)">
                        <input className={inputClass(false)} value={ev.note} disabled={readOnly} maxLength={300}
                          placeholder="Ex. le mardi pour la présence des secrétaires, en amphi…" onChange={(e) => setEv({ note: e.target.value })} />
                      </Field>
                    </div>
                    <Field label="Semaine(s) de l'évaluation" required>
                      <WeekPicker config={config} semester={semesterOf(config, course.semester)} forEval value={ev.weeks} readOnly={readOnly} invalid={showErrors && !ev.weeks.length} onChange={(weeks) => setEv({ weeks })} />
                    </Field>
                  </>
                )}
              </section>

              {/* Salle */}
              <section className="space-y-2">
                <p className="text-sm font-medium text-slate-800">Besoins de salle</p>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(ROOM_NEEDS).map(([k, label]) => (
                    <Chip key={k} active={wish.rooms.includes(k)} disabled={readOnly}
                      onClick={() => onChange({ rooms: wish.rooms.includes(k) ? wish.rooms.filter((r) => r !== k) : [...wish.rooms, k] })}>
                      {label}
                    </Chip>
                  ))}
                </div>
                {wish.rooms.includes('online') && (
                  <p className="rounded-lg bg-blue-50 px-3 py-2 text-[13px] text-blue-900">Cours en ligne : pas de salle. Il sera placé de préférence tôt le matin (les étudiants viennent ensuite à l’IUT) ou en fin de journée (ils le suivent de chez eux).</p>
                )}
                {!wish.rooms.includes('online') && <RoomSuggestions wish={wish} course={course} rooms={rooms} availability={availability} config={config}
                  readOnly={readOnly} onChange={onChange} />}
                <input className={inputClass(false)} value={wish.roomNote} disabled={readOnly} maxLength={200}
                  placeholder="Autre précision sur la salle (facultatif)" onChange={(e) => onChange({ roomNote: e.target.value })} />
              </section>

              {/* Coordination */}
              <section className="grid gap-4 sm:grid-cols-2">
                <Field label="En même temps qu’un autre groupe (facultatif)" hint="Choisissez la ressource, le type et le groupe ; l’équipe programme placera les deux groupes sur le même créneau, chacun dans sa salle.">
                  <CourseTypePicker value={wish.parallelWith} coursesById={coursesById} current={course} config={config} readOnly={readOnly} withGroup
                    emptyLabel="Pas de contrainte" onChange={(v) => onChange({ parallelWith: v })} />
                  <input className={`${inputClass(false)} mt-2`} value={wish.parallel || ''} disabled={readOnly} maxLength={200} placeholder="Précision (ex. : mon TP1 pendant le TP2 de Mme Martin)"
                    onChange={(e) => onChange({ parallel: e.target.value })} />
                </Field>
                <Field label={course.kind === 'SAE' ? 'Cette SAÉ doit être placée après' : 'À placer après (facultatif)'}
                  hint="N’importe quelle ressource de la liste (y compris celle-ci : ex. mes TD après 2 séances de CM). Le logiciel attend ce nombre de séances, pour les mêmes étudiants.">
                  <CourseTypePicker value={wish.afterCourseId ? { courseId: wish.afterCourseId, type: wish.afterType || null } : null} coursesById={coursesById} current={course} config={config}
                    readOnly={readOnly} anyType emptyLabel="Pas de contrainte"
                    onChange={(v) => onChange({ afterCourseId: v?.courseId || null, afterType: v?.type || null, afterSessions: v ? wish.afterSessions : null })} />
                  {wish.afterCourseId && (
                    <label className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-700">
                      Commencer après
                      <Select className="!w-20" value={wish.afterSessions || 1} disabled={readOnly} onChange={(v) => onChange({ afterSessions: v })}
                        options={Array.from({ length: 20 }, (_, i) => ({ value: i + 1, label: String(i + 1) }))} />
                      séance{(wish.afterSessions || 1) > 1 ? 's' : ''} de {coursesById.get(wish.afterCourseId)?.code}{wish.afterType ? ` (${wish.afterType})` : ''}
                    </label>
                  )}
                </Field>
              </section>

              {overPn && (
                <Field label="Précision sur le dépassement du volume programme (facultatif)">
                  <textarea rows={2} className={inputClass(false)} value={wish.extraHoursReason} disabled={readOnly}
                    onChange={(e) => onChange({ extraHoursReason: e.target.value })} />
                </Field>
              )}

              <Field label="Remarque sur ce module (facultatif)">
                <textarea rows={2} className={inputClass(false)} value={wish.note} disabled={readOnly} maxLength={1000}
                  placeholder="Ex. 6 séances de TD + 4 de TP + une séance finale d'évaluation"
                  onChange={(e) => onChange({ note: e.target.value })} />
              </Field>

              <p className="text-right text-sm text-slate-600">Total pour ce module : <strong>{fmtH(totalHours)}</strong> enseignant</p>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

function InterventionEditor({ iv, course, config, readOnly, showErrors, onChange, colleagues = [], coIds = [], coAny = false, teacherId = null }) {
  // Groupes constitués par l'équipe programme (onglet « Groupes »), filtrés par semestre et parcours.
  const options = courseGroups(config.groupList, course, iv.type);
  const anyMode = iv.anyGroups !== null && iv.anyGroups !== undefined;
  const pn = { CM: course.pnCm, TD: course.pnTd, TP: course.pnTp }[iv.type];
  const n = sessionsPerGroup(iv);
  const g = groupCount(iv);
  const lastSession = iv.hoursPerGroup - (n - 1) * iv.sessionLength;
  const noHours = showErrors && !(iv.hoursPerGroup > 0);
  const noGroups = showErrors && iv.type !== 'CM' && !iv.groups.length && !iv.anyGroups;
  const custom = iv.rhythm === 'custom';
  const bySession = custom && iv.customMode === 'sessions';
  const noWeeks = showErrors && (!custom || bySession) && !iv.anyWeeks && !iv.weeks.length;
  // Rythme personnalisé : les heures et les semaines se déduisent du détail saisi
  const setSchedule = (schedule) => onChange({ schedule, hoursPerGroup: scheduleHoursPerGroup({ ...iv, schedule }), weeks: scheduleWeeks(config, schedule), anyWeeks: false });

  return (
    <section className="space-y-4 rounded-lg p-3 ring-1 ring-slate-200 sm:p-4">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <span className={`rounded px-2 py-0.5 ${TYPE_STYLE[iv.type]}`}>{iv.type}</span>
        {iv.type === 'CM' ? (course.parcours ? `Tout le parcours ${course.parcours}` : 'Toute la promotion') : 'Groupes et volume'}
      </p>

      {iv.type !== 'CM' && (
        <Field label="Groupes" required error={noGroups ? 'Choisissez vos groupes ou « indifférent ».' : null}>
          <div className="flex flex-wrap gap-1.5">
            {options.length === 0 && <span className="text-sm text-slate-500">Aucun groupe {iv.type} déclaré pour ce semestre : choisissez « Indifférent ».</span>}
            {options.map(({ name: grp, size }) => (
              <Chip key={grp} active={!anyMode && iv.groups.includes(grp)} disabled={readOnly || anyMode} title={size ? `${size} étudiants` : undefined}
                onClick={() => onChange({ groups: iv.groups.includes(grp) ? iv.groups.filter((x) => x !== grp) : [...iv.groups, grp] })}>
                {grp}
              </Chip>
            ))}
            <Chip active={anyMode} disabled={readOnly} onClick={() => onChange(anyMode ? { anyGroups: null } : { anyGroups: iv.groups.length || 1, groups: [] })}>
              Indifférent
            </Chip>
          </div>
          {anyMode && (
            <div className="mt-2 flex items-center gap-2 text-sm">
              <span>Nombre de groupes :</span>
              <Select className="!w-24" value={iv.anyGroups} disabled={readOnly} onChange={(v) => onChange({ anyGroups: v })}
                options={Array.from({ length: Math.max(options.length, 1) }, (_, i) => ({ value: i + 1, label: String(i + 1) }))} />
            </div>
          )}
        </Field>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={iv.type === 'CM' ? 'Heures de CM' : 'Heures par groupe'} required hint={custom ? 'Total du détail ci-dessous' : pn ? `Programme : ${fmtH(pn)}` : undefined}
          error={noHours ? 'Obligatoire' : pn && iv.hoursPerGroup > pn ? `Au-delà du programme (${fmtH(pn)})` : null}>
          <DecimalInput invalid={noHours} disabled={readOnly || custom} value={iv.hoursPerGroup} onChange={(n) => onChange({ hoursPerGroup: n })} />
        </Field>
        <Field label="Durée d'une séance" required>
          <Select value={iv.sessionLength} disabled={readOnly} onChange={(v) => onChange({ sessionLength: v })}
            options={config.sessionLengths.map((h) => ({ value: h, label: fmtH(h) }))} />
        </Field>
        <Field label="Rythme">
          <Select value={iv.rhythm} disabled={readOnly} onChange={(v) => onChange({ rhythm: v })}
            options={Object.entries(RHYTHMS).map(([value, label]) => ({ value, label }))} />
        </Field>
      </div>

      {custom && (
        <Segmented name="Rythme personnalisé" value={iv.customMode || 'weeks'} disabled={readOnly}
          onChange={(m) => onChange(m === 'sessions'
            ? { customMode: m, hoursPerGroup: sessionPlanHours(iv.sessionPlan || []), weeks: iv.weeks, anyWeeks: iv.anyWeeks }
            : { customMode: m, hoursPerGroup: scheduleHoursPerGroup(iv), weeks: scheduleWeeks(config, iv.schedule || []), anyWeeks: false })}
          options={[{ value: 'weeks', label: 'Par semaine ou par date' }, { value: 'sessions', label: 'Par séance (sans numéro de semaine)' }]} />
      )}

      {bySession && <SessionPlanEditor plan={iv.sessionPlan || []} readOnly={readOnly} sessionLength={iv.sessionLength} colleagues={colleagues}
        suggested={coIds} coAny={coAny} teacherId={teacherId} invalid={showErrors && !(iv.sessionPlan || []).length}
        onChange={(sessionPlan) => onChange({ sessionPlan, hoursPerGroup: sessionPlanHours(sessionPlan) })} />}

      {custom && !bySession && <ScheduleEditor schedule={iv.schedule || []} config={config} course={course} readOnly={readOnly} sessionLength={iv.sessionLength}
        groups={iv.type === 'CM' ? [] : iv.groups}
        invalid={showErrors && !(iv.schedule || []).length} onChange={setSchedule} />}

      {iv.hoursPerGroup > 0 && !custom && (
        <p className="rounded-md bg-blue-50 px-3 py-2 text-sm text-blue-900">
          → <strong>{n} séance{n > 1 ? 's' : ''}</strong> de {fmtH(iv.sessionLength)}
          {lastSession > 0 && lastSession < iv.sessionLength - 1e-9 ? ` (dernière : ${fmtH(lastSession)})` : ''}
          {iv.type !== 'CM' && g > 0 ? ` par groupe × ${g} groupe${g > 1 ? 's' : ''}` : ''}
          {' '}= <strong>{fmtH(interventionHours(iv))}</strong>
          {!iv.anyWeeks && iv.weeks.length > 0 && ` sur ${iv.weeks.length} semaine${iv.weeks.length > 1 ? 's' : ''}`}
          {/* heures par semaine et par groupe : utile quand plusieurs intervenants se partagent la matière */}
          {['weekly', 'twice', 'block'].includes(iv.rhythm) && ` — soit ${fmtH(iv.sessionLength * (iv.rhythm === 'weekly' ? 1 : 2))} par semaine${iv.type !== 'CM' ? ' et par groupe' : ''}`}
          {iv.rhythm === 'biweekly' && ` — soit ${fmtH(iv.sessionLength)} toutes les deux semaines${iv.type !== 'CM' ? ' par groupe' : ''}`}
        </p>
      )}

      {(!custom || bySession) && (
        <Field label={bySession ? 'Période (semaines où les séances peuvent avoir lieu)' : 'Semaines'} required error={noWeeks ? 'Choisissez les semaines ou activez « Semaines indifférentes ».' : null}>
          <WeekPicker config={config} semester={semesterOf(config, course.semester)} value={iv.weeks} any={iv.anyWeeks} readOnly={readOnly} invalid={noWeeks}
            onChange={(weeks) => onChange({ weeks })} onAnyChange={(anyWeeks) => onChange({ anyWeeks })} />
        </Field>
      )}
    </section>
  );
}

/**
 * Choix d'une ressource de la liste globale (CM, TD, TP de tous les semestres), de son type, et éventuellement d'un groupe.
 * value : { courseId, type, group? } ou null.
 */
function CourseTypePicker({ value, coursesById, current, config, readOnly, withGroup = false, anyType = false, emptyLabel, onChange }) {
  const all = [...coursesById.values()];
  const sorted = [current, ...all.filter((c) => c.id !== current.id && c.semester === current.semester), ...all.filter((c) => c.semester !== current.semester)];
  const c = value ? coursesById.get(value.courseId) : null;
  const types = c ? ['CM', 'TD', 'TP'].filter((t) => (t === 'CM' ? c.pnCm : t === 'TD' ? c.pnTd : c.pnTp) || value?.type === t) : [];
  const groups = c && value?.type && value.type !== 'CM' ? courseGroups(config.groupList, c, value.type) : [];
  return (
    <div className="flex flex-wrap gap-2">
      <Select className="min-w-56 flex-1" value={value?.courseId ?? null} disabled={readOnly}
        onChange={(id) => onChange(id ? { courseId: id, type: anyType ? null : (value?.type && coursesById.get(id) ? value.type : 'CM'), ...(withGroup ? { group: null } : {}) } : null)}
        options={[{ value: null, label: emptyLabel }, ...sorted.filter(Boolean).map((x) => ({ value: x.id, label: `${x.id === current.id ? '(cette ressource) ' : ''}${x.code} — ${x.title} · ${x.semester}` }))]} />
      {c && (
        <Select className="!w-36" value={value.type ?? null} disabled={readOnly} onChange={(t) => onChange({ ...value, type: t, ...(withGroup ? { group: null } : {}) })}
          options={[...(anyType ? [{ value: null, label: 'Toutes séances' }] : []), ...(types.length ? types : ['CM', 'TD', 'TP']).map((t) => ({ value: t, label: t }))]} />
      )}
      {withGroup && c && value?.type && value.type !== 'CM' && (
        <Select className="!w-32" value={value.group ?? null} disabled={readOnly} onChange={(g) => onChange({ ...value, group: g })}
          options={[{ value: null, label: 'Groupe…' }, ...groups.map((g) => ({ value: g.name, label: g.name }))]} />
      )}
    </div>
  );
}

/** Co-intervenants choisis dans la liste des enseignants ; pour l'équipe programme, un clic ouvre leur fiche. */
function CoTeachers({ ids, colleagues, readOnly, adminMode, onOpenFiche, onChange, anyOn = false, onAny = null }) {
  const [q, setQ] = useState('');
  const byId = new Map(colleagues.map((c) => [c.id, c]));
  const label = (c) => `${c.lastName} ${c.firstName}`;
  const norm = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const found = q.trim() ? colleagues.filter((c) => !ids.includes(c.id) && norm(label(c)).includes(norm(q.trim()))).slice(0, 8) : [];
  return (
    <div className="space-y-1.5">
      {ids.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {ids.map((id) => {
            const c = byId.get(id);
            if (!c) return null;
            return (
              <span key={id} className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-[13px] text-blue-900 ring-1 ring-blue-200">
                {adminMode && onOpenFiche ? <button type="button" className="font-semibold hover:underline" title="Ouvrir sa fiche de vœux" onClick={() => onOpenFiche(id)}>{label(c)} ↗</button> : <span className="font-semibold">{label(c)}</span>}
                {!readOnly && <button type="button" aria-label={`Retirer ${label(c)}`} className="ml-0.5 text-blue-700" onClick={() => onChange(ids.filter((x) => x !== id))}>✕</button>}
              </span>
            );
          })}
        </div>
      )}
      {onAny && (
        <Chip active={anyOn} disabled={readOnly} title="Un ou des collègues, à définir par l’équipe programme" onClick={() => onAny(!anyOn)}>Indifférent (à définir)</Chip>
      )}
      {!readOnly && ids.length < 10 && (
        <div className="relative">
          <input className={inputClass(false)} value={q} placeholder="Rechercher un collègue (nom ou prénom)…" onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && found[0]) { e.preventDefault(); onChange([...ids, found[0].id]); setQ(''); } }} />
          {found.length > 0 && (
            <ul className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg bg-white shadow-lg ring-1 ring-slate-200">
              {found.map((c) => (
                <li key={c.id}><button type="button" className="w-full px-3 py-1.5 text-left text-sm hover:bg-blue-50" onClick={() => { onChange([...ids, c.id]); setQ(''); }}>{label(c)}</button></li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** Initiales des collègues (prénom + nom), allongées si deux se ressemblent : « HB », « AD »… */
function initialsOf(people) {
  const ini = (c, n) => `${c.firstName.slice(0, n)}${c.lastName.slice(0, n)}`.toUpperCase().replace(/[^A-ZÀ-Ý]/g, '');
  const out = new Map();
  for (const c of people) {
    let n = 1;
    while (n < 3 && people.some((o) => o.id !== c.id && ini(o, n) === ini(c, n))) n += 1;
    out.set(c.id, ini(c, n) || '?');
  }
  return out;
}

/**
 * Rythme « par séance » : une ligne par séance — durée, semaine (indifférente, 1re, dernière) et qui est là :
 * « Moi » et les initiales des co-intervenants choisis plus haut (« ? » : un collègue à définir).
 * « Moi » éteint = séance assurée par le(s) collègue(s) seul(s).
 */
function SessionPlanEditor({ plan, readOnly, sessionLength, colleagues, suggested, coAny, teacherId, invalid, onChange }) {
  const byId = new Map(colleagues.map((c) => [c.id, c]));
  const name = (id) => { const c = byId.get(id); return c ? `${c.lastName} ${c.firstName}` : `#${id}`; };
  const people = [...new Set([...suggested, ...plan.flatMap((x) => x.with || [])])].filter((id) => id !== teacherId && byId.has(id)).map((id) => byId.get(id));
  const ini = initialsOf(people);
  const set = (i, patch) => onChange(plan.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const move = (i, d) => { const j = i + d; if (j < 0 || j >= plan.length) return; const n = [...plan]; [n[i], n[j]] = [n[j], n[i]]; onChange(n); };
  const toggle = (i, id) => {
    const x = plan[i];
    const w = (x.with || []).includes(id) ? x.with.filter((y) => y !== id) : [...(x.with || []), id];
    set(i, { with: w, without: x.without && w.length > 0 });
  };
  const pill = (on, extra = '') => `inline-flex h-7 min-w-9 items-center justify-center rounded-full px-2 text-[12.5px] font-bold ring-1 transition ${on ? 'bg-blue-900 text-white ring-blue-900' : 'bg-white text-slate-500 ring-slate-300 hover:ring-blue-400'} ${extra}`;
  const icon = 'inline-flex size-7 items-center justify-center rounded-full text-[14px] text-slate-500 hover:bg-slate-100';
  return (
    <div className={`space-y-2 rounded-lg bg-blue-50/40 p-3 ring-1 ${invalid ? 'ring-red-400' : 'ring-blue-200'}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-semibold text-blue-950">Séances dans l’ordre</p>
        <p className="text-[12px] text-slate-600">
          Qui est là : <b>Moi</b>{people.map((c) => <span key={c.id}> · <b>{ini.get(c.id)}</b> {c.firstName} {c.lastName}</span>)}{coAny ? <span> · <b>?</b> collègue à définir</span> : ''}
        </p>
      </div>
      {people.length === 0 && !coAny && <p className="text-[12px] text-slate-500">Pour des séances en commun, choisissez d’abord vos co-intervenants (en haut de la ressource).</p>}
      {plan.length > 0 && (
        <ol className="divide-y divide-slate-200 rounded-md bg-white ring-1 ring-slate-200">
          {plan.map((x, i) => {
            const meOn = !x.without;
            const alone = !(x.with || []).length && !x.withAny;
            return (
              <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1.5 text-sm">
                <span className="w-7 text-center text-[12px] font-bold text-slate-500" title={`Séance ${i + 1}`}>{i + 1}</span>
                <DecimalInput className="!h-8 !w-16 !px-2" disabled={readOnly} value={x.hours} onChange={(n) => set(i, { hours: Math.min(12, Math.max(0.25, n || 0.25)) })} />
                <span className="-ml-1 text-slate-500">h</span>
                <Select className="!h-8 !w-48 !py-0 text-[13px]" value={x.at || 'any'} disabled={readOnly} onChange={(v) => set(i, { at: v })}
                  options={Object.entries(SESSION_AT).map(([value, label]) => ({ value, label }))} />
                <span className="flex flex-wrap items-center gap-1" role="group" aria-label={`Qui est là à la séance ${i + 1}`}>
                  <button type="button" className={pill(meOn)} disabled={readOnly || (meOn && alone)} title={meOn && alone ? 'Seul : ajoutez un collègue pour une séance sans vous' : meOn ? 'Je suis là (cliquer : séance sans moi)' : 'Séance sans moi (cliquer : j’y suis)'}
                    onClick={() => set(i, { without: meOn })}>Moi</button>
                  {people.map((c) => (
                    <button key={c.id} type="button" className={pill((x.with || []).includes(c.id))} disabled={readOnly} title={name(c.id)} onClick={() => toggle(i, c.id)}>{ini.get(c.id)}</button>
                  ))}
                  {(coAny || x.withAny) && (
                    <button type="button" className={pill(Boolean(x.withAny))} disabled={readOnly} title="Un collègue à définir" onClick={() => set(i, { withAny: !x.withAny })}>?</button>
                  )}
                </span>
                <span className="text-[12px] text-slate-500">{x.without ? 'sans moi' : alone ? 'seul' : 'en commun'}</span>
                {!readOnly && (
                  <span className="ml-auto flex">
                    <button type="button" className={icon} aria-label="Monter" title="Monter" onClick={() => move(i, -1)}><ChevronUp size={16} strokeWidth={1.9} aria-hidden="true" /></button>
                    <button type="button" className={icon} aria-label="Descendre" title="Descendre" onClick={() => move(i, 1)}><ChevronDown size={16} strokeWidth={1.9} aria-hidden="true" /></button>
                    <button type="button" className={icon} aria-label="Dupliquer" title="Dupliquer" onClick={() => onChange([...plan.slice(0, i + 1), { ...x, at: 'any' }, ...plan.slice(i + 1)])}><Copy size={14} strokeWidth={1.9} aria-hidden="true" /></button>
                    <button type="button" className={`${icon} hover:text-red-700`} aria-label="Retirer" title="Retirer" onClick={() => onChange(plan.filter((_, k) => k !== i))}><X size={16} strokeWidth={1.9} aria-hidden="true" /></button>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {!readOnly && (
        <div className="flex flex-wrap gap-2">
          <Chip onClick={() => onChange([...plan, { hours: plan.at(-1)?.hours || sessionLength, with: [], at: 'any' }])}>+ Une séance</Chip>
          {plan.length === 0 && suggested.length > 0 && (
            <Chip onClick={() => onChange([{ hours: sessionLength, with: [...suggested], at: 'first' }, { hours: sessionLength, with: [], at: 'any' }, { hours: sessionLength, with: [...suggested], at: 'last' }])}>
              Exemple : 1re et dernière en commun, une seul entre les deux
            </Chip>
          )}
        </div>
      )}
      <p className="text-sm text-blue-900">
        Vos heures : <strong>{fmtH(sessionPlanHours(plan))}</strong> · déroulé complet : {fmtH(sessionPlanTotal(plan))} en {plan.length} séance(s)
        {plan.some((x) => (x.with?.length || x.withAny) && !x.without) ? ` · ${plan.filter((x) => (x.with?.length || x.withAny) && !x.without).length} en commun` : ''}
        {plan.some((x) => x.without) ? ` · ${plan.filter((x) => x.without).length} sans vous` : ''}
      </p>
      <p className="text-[12px] text-slate-500">Pour plusieurs groupes, ce déroulé vaut pour chacun d’eux. Une séance sans vous compte dans les heures du collègue (sa ligne dans Répartition pour ce groupe).</p>
    </div>
  );
}

const fmtDate = (iso) => iso.split('-').reverse().slice(0, 2).join('/');
const shortMonday = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const DAY_NAMES = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];

/**
 * Rythme personnalisé : heures exactes, semaine par semaine (le logiciel découpe en séances de la durée choisie),
 * ou à une date précise (une séance ce jour-là). Le nombre d'heures peut changer d'une semaine ou d'un jour à l'autre.
 */
function ScheduleEditor({ schedule: all, config, course, readOnly, sessionLength, groups = [], invalid, onChange: onAll }) {
  // Plusieurs groupes : le même détail pour tous, ou un détail par groupe (lignes marquées du groupe)
  const perGroup = groups.length > 1 && schedulePerGroup(all);
  const [tab, setTab] = useState(groups[0] || null);
  const current = perGroup ? (groups.includes(tab) ? tab : groups[0]) : null;
  const schedule = perGroup ? all.filter((e) => e.group === current) : all.filter((e) => !e.group);
  const onChange = (list) => onAll(perGroup ? [...all.filter((e) => e.group !== current), ...list.map((e) => ({ ...e, group: current }))] : list.map((e) => ({ ...e, group: null })));
  const setMode = (v) => {
    if (v === 'each' && !perGroup) onAll(groups.flatMap((g) => all.filter((e) => !e.group).map((e) => ({ ...e, group: g }))));
    if (v === 'all' && perGroup) {
      if (!window.confirm(`Garder le détail de ${current} pour tous les groupes ? Celui des autres groupes sera effacé.`)) return;
      onAll(all.filter((e) => e.group === current).map((e) => ({ ...e, group: null })));
    }
  };
  const sem = semesterOf(config, course.semester);
  const weeks = config.weeks.filter((w) => w.kind === 'teaching' && !weekOutside(w.monday, sem));
  const usable = weeks.length ? weeks : config.weeks.filter((w) => w.kind === 'teaching');
  const set = (i, patch) => onChange(schedule.map((e, k) => (k === i ? { ...e, ...patch } : e)));
  const del = (i) => onChange(schedule.filter((_, k) => k !== i));
  const nextWeek = () => usable.find((w) => !schedule.some((e) => e.week === w.week))?.week ?? usable[0]?.week;
  const sorted = [...schedule.keys()].sort((x, y) => {
    const wx = schedule[x].date ? weekOfDate(config, schedule[x].date)?.week : schedule[x].week;
    const wy = schedule[y].date ? weekOfDate(config, schedule[y].date)?.week : schedule[y].week;
    const ox = config.weeks.findIndex((w) => w.week === wx);
    const oy = config.weeks.findIndex((w) => w.week === wy);
    return ox - oy || String(schedule[x].date || '').localeCompare(String(schedule[y].date || ''));
  });
  const total = scheduleHours(schedule);
  return (
    <div className={`space-y-2 rounded-lg p-3 ring-1 ${invalid ? 'ring-red-400' : 'ring-blue-200'} bg-blue-50/40`}>
      <p className="text-sm font-semibold text-blue-950">Heures exactes, semaine par semaine ou à une date précise</p>
      {groups.length > 1 && (
        <div className="space-y-2">
          <Segmented name="Groupes concernés" value={perGroup ? 'each' : 'all'} disabled={readOnly} onChange={setMode}
            options={[{ value: 'all', label: `Le même pour ${groups.join(', ')}` }, { value: 'each', label: 'Un détail par groupe' }]} />
          {perGroup && (
            <div className="flex flex-wrap gap-1" role="tablist" aria-label="Groupe">
              {groups.map((g) => {
                const h = scheduleHours(scheduleFor(all.filter((e) => e.group), g));
                return (
                  <button key={g} type="button" role="tab" aria-selected={g === current} onClick={() => setTab(g)}
                    className={`rounded-full px-3 py-1 text-[13px] font-semibold ${g === current ? 'bg-blue-900 text-white' : h ? 'bg-white text-blue-900 ring-1 ring-blue-200' : 'bg-red-50 text-red-800 ring-1 ring-red-200'}`}>
                    {g} · {h ? fmtH(h) : 'à remplir'}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
      <p className="text-[13px] text-slate-600">
        Une semaine est découpée en séances de {fmtH(sessionLength)} (la dernière plus courte si besoin) ; une date précise donne une séance ce jour-là,
        de la durée indiquée. Le nombre d’heures peut changer d’une semaine ou d’un jour à l’autre.
      </p>
      {schedule.length > 0 && (
        <ul className="space-y-1.5">
          {sorted.map((i) => {
            const e = schedule[i];
            const inWeek = e.date ? weekOfDate(config, e.date) : null;
            const badDate = e.date && !(inWeek && usable.some((w) => w.week === inWeek.week));
            return (
              <li key={i} className="flex flex-wrap items-center gap-2 text-sm">
                {e.date ? (
                  <>
                    <span className="w-24 text-slate-600">Le</span>
                    <input type="date" className={`${inputClass(badDate)} !w-44`} disabled={readOnly} value={e.date}
                      min={usable[0]?.monday} onChange={(ev) => ev.target.value && set(i, { date: ev.target.value })} />
                    <span className="text-[12px] text-slate-500">{badDate ? 'pas une semaine de cours' : inWeek ? `${DAY_NAMES[inWeek.dayIndex]} · S${inWeek.week}` : ''}</span>
                  </>
                ) : (
                  <>
                    <span className="w-24 text-slate-600">Semaine</span>
                    <Select className="!w-44" value={e.week} disabled={readOnly} onChange={(v) => set(i, { week: v })}
                      options={usable.map((w) => ({ value: w.week, label: `S${w.week} · ${shortMonday(w.monday)}` }))} />
                  </>
                )}
                <DecimalInput className="!w-24" disabled={readOnly} value={e.hours} onChange={(n) => set(i, { hours: Math.min(12, Math.max(0.25, n || 0.25)) })} />
                <span className="text-slate-600">h</span>
                {!readOnly && <button type="button" className="text-[13px] font-semibold text-red-700" onClick={() => del(i)} aria-label="Retirer">Retirer</button>}
              </li>
            );
          })}
        </ul>
      )}
      {!readOnly && (
        <div className="flex flex-wrap gap-2">
          <Chip onClick={() => onChange([...schedule, { week: nextWeek(), date: null, hours: sessionLength }])}>+ Une semaine</Chip>
          <Chip onClick={() => onChange([...schedule, { week: null, date: usable[0]?.monday || new Date().toISOString().slice(0, 10), hours: sessionLength }])}>+ Une date précise</Chip>
          {schedule.length > 0 && schedule.length < 60 && (
            <Chip onClick={() => {
              const last = schedule[sorted[sorted.length - 1]];
              const lw = last.date ? weekOfDate(config, last.date)?.week : last.week;
              const idx = usable.findIndex((w) => w.week === lw);
              const nxt = usable[idx + 1];
              if (nxt) onChange([...schedule, last.date ? { week: null, date: (() => { const d = new Date(`${last.date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 7 * Math.max(1, Math.round((Date.parse(nxt.monday) - Date.parse(usable[idx].monday)) / 6048e5))); return d.toISOString().slice(0, 10); })(), hours: last.hours } : { week: nxt.week, date: null, hours: last.hours }]);
            }}>+ La suivante, mêmes heures</Chip>
          )}
        </div>
      )}
      <p className="text-sm text-blue-900">{perGroup ? `Total ${current}` : groups.length > 1 ? 'Total par groupe' : 'Total'} : <strong>{fmtH(total)}</strong>{schedule.length ? ` sur ${scheduleWeeks(config, schedule).length} semaine(s)` : ''}</p>
    </div>
  );
}

const KIND_LABEL = { amphi: 'Amphi', td: 'Salle de TD', info: 'Salle informatique', hybride: 'Salle hybride', autre: 'Salle' };

/**
 * Salles proposées d'après le planning des salles (onglet « Salles ») : équipements demandés,
 * capacité suffisante pour les groupes choisis, et créneaux libres là où l'enseignant est disponible.
 */
function RoomSuggestions({ wish, course, rooms, availability, config, readOnly, onChange }) {
  if (!rooms.length || !wish.interventions.length) return null;
  const suggestions = suggestRooms(wish, course, rooms, availability, config).slice(0, 6);
  const chosen = wish.preferredRooms || [];
  const toggle = (name) =>
    onChange({ preferredRooms: chosen.includes(name) ? chosen.filter((n) => n !== name) : [...chosen, name].slice(0, 3) });
  const availabilityFilled = Object.keys(availability).length > 0;
  return (
    <div className="space-y-2 rounded-lg bg-slate-50 p-3">
      <p className="text-sm font-medium text-slate-800">
        Salles proposées <span className="font-normal text-slate-500">(selon le planning des salles — jusqu&apos;à 3 au choix)</span>
      </p>
      {suggestions.length === 0 ? (
        <p className="text-sm text-slate-500">Aucune salle libre ne correspond à ces besoins : l&apos;équipe programme cherchera une solution.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {suggestions.map(({ room, freeSlots, preferredSlots }) => {
            const on = chosen.includes(room.name);
            return (
              <button key={room.id} type="button" disabled={readOnly || (!on && chosen.length >= 3)} aria-pressed={on} onClick={() => toggle(room.name)}
                className={`rounded-lg px-3 py-2 text-left text-sm ring-1 transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  on ? 'bg-blue-900 text-white ring-blue-900' : 'bg-white ring-slate-300 hover:bg-blue-50'}`}>
                <span className="block font-medium">{room.name}</span>
                <span className={`block text-xs ${on ? 'text-blue-100' : 'text-slate-500'}`}>
                  {KIND_LABEL[room.kind]}{room.capacity ? ` · ${room.capacity} places` : ''} · {freeSlots} créneau{freeSlots > 1 ? 'x' : ''} libre{freeSlots > 1 ? 's' : ''}
                  {preferredSlots ? ` dont ${preferredSlots} préféré${preferredSlots > 1 ? 's' : ''}` : ''}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {!availabilityFilled && (
        <p className="text-xs text-slate-500">Les propositions s&apos;affineront quand vous aurez rempli vos disponibilités (étape suivante).</p>
      )}
    </div>
  );
}

function IconButton({ label, className = '', ...props }) {
  return (
    <button type="button" aria-label={label} title={label}
      className={`grid size-11 place-items-center rounded-full text-[17px] text-slate-600 hover:bg-slate-100 disabled:opacity-30 sm:size-9 ${className}`} {...props} />
  );
}

export { formatWeeks };
