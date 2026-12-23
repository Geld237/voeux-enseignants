/**
 * Onglet « Répartition » : le tableau de répartition construit par l'équipe programme.
 *
 * - Ressources et SAÉ : code, code Apogée, intitulé, semestre, parcours, volumes programme par groupe.
 * - Besoin calculé = volume × nombre de groupes déclarés dans l'onglet « Groupes ».
 * - Vœux reçus (fiches) et affectations : un enseignant par CM et par groupe de TD / TP.
 */
import { Fragment, useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { Button, Card, Chip, Field, Segmented, Select, inputClass } from '../../components/ui.jsx';
import { Badge, Feedback, Loading, NumberCell, PageTitle, Stat, fmtHours, parseDecimal, useAction, useIsPhone, useLoad } from './common.jsx';

const EMPTY = { code: '', apogee: '', title: '', semester: 'S1', parcours: null, kind: 'R', pnCm: null, pnTd: null, pnTp: null, toConfirm: false };

export default function AdminRepartition() {
  const phone = useIsPhone();
  const [data, setData, { error }] = useLoad('/api/admin/courses');
  const [action, run, clear] = useAction();
  const [semester, setSemester] = useState('all');
  // Semestres impairs (S1, S3, S5) ou pairs (S2, S4, S6) : par défaut, ceux de la campagne en cours.
  const [parity, setParity] = useState(null);
  const [parcours, setParcours] = useState('all');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(null);
  const [panel, setPanel] = useState(null);

  const activeParity = data?.semesters?.some((x) => x.active && Number(x.key.slice(1)) % 2 === 0) ? 'even' : 'odd';
  const par = parity || activeParity;
  const inParity = (sem) => par === 'all' || (Number(String(sem).slice(1)) % 2 === 1) === (par === 'odd');
  const courses = (data?.courses || []).filter((c) => inParity(c.semester));
  const q = query.trim().toLowerCase();
  const shown = courses.filter(
    (c) =>
      (semester === 'all' || c.semester === semester) &&
      (parcours === 'all' || (parcours === 'common' ? !c.parcours : c.parcours === parcours)) &&
      (!q || `${c.code} ${c.apogee || ''} ${c.title}`.toLowerCase().includes(q))
  );
  const totals = useMemo(() => {
    const t = { need: 0, unknown: 0, requested: 0, assigned: 0 };
    for (const c of shown) {
      // Case vide = pas de CM / TD / TP pour cette ressource ; « sans volume » = aucune des trois renseignée.
      if (['CM', 'TD', 'TP'].every((k) => c.need[k] === null)) t.unknown += 1;
      for (const k of ['CM', 'TD', 'TP']) {
        if (c.need[k] !== null) t.need += c.need[k];
        t.requested += c.requested[k];
        t.assigned += c.assigned[k];
      }
    }
    return t;
  }, [shown]);
  if (!data) return <Loading error={error} />;

  const setCourses = (r) => r?.courses && setData((d) => ({ ...d, courses: r.courses }));
  const replaceCourse = (course) => course && setData((d) => ({ ...d, courses: d.courses.map((c) => (c.id === course.id ? course : c)) }));
  const save = (c, patch) =>
    run(() => api('PUT', `/api/admin/courses/${c.id}`, toPayload({ ...c, ...patch }))).then((r) => {
      setCourses(r);
      return r; // null en cas de refus : la cellule reprend sa valeur
    });

  return (
    <>
      <PageTitle title="Tableau de répartition"
        actions={
          <>
            <Button size="sm" onClick={() => setPanel(panel === 'propose' ? null : 'propose')}>Proposer depuis les fiches</Button>
            <Button size="sm" variant="secondary" onClick={() => setPanel(panel === 'add' ? null : 'add')}>+ Ajouter une ressource</Button>
            <Button size="sm" variant="secondary" onClick={() => setPanel(panel === 'import' ? null : 'import')}>Coller un tableau</Button>
            <a href="/api/admin/export-repartition.csv" className="inline-flex h-10 items-center rounded-full bg-blue-900/10 px-3.5 text-[14px] font-semibold text-blue-900 hover:bg-blue-900/15 sm:h-8 sm:text-[13px]">
              Exporter la répartition
            </a>
          </>
        }>
        Saisissez les volumes du programme <strong>par groupe</strong> : le besoin est calculé avec les groupes de l&apos;onglet « Groupes ».
        Dépliez une ligne pour voir les vœux reçus et affecter un enseignant à chaque CM et à chaque groupe.
      </PageTitle>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Ressources affichées" value={shown.length} />
        <Stat label="Besoin (h enseignant)" value={fmtHours(totals.need)} hint={totals.unknown ? `${totals.unknown} ressource(s) sans volume` : null} />
        <Stat label="Demandé dans les fiches" value={fmtHours(totals.requested)} tone="blue" />
        <Stat label="Affecté" value={fmtHours(totals.assigned)} tone={totals.need && totals.assigned >= totals.need ? 'green' : 'amber'}
          hint={totals.need ? `${Math.round((totals.assigned / totals.need) * 100)} % du besoin` : null} />
      </div>

      <Feedback state={action} onClose={clear} />
      {panel === 'add' && (
        <Card className="p-4">
          <CourseForm initial={EMPTY} data={data} submitLabel="Ajouter"
            onSubmit={(c) => run(() => api('POST', '/api/admin/courses', toPayload(c)), `${c.code} ajouté.`).then((r) => { if (r) { setCourses(r); setPanel(null); } })} />
        </Card>
      )}
      {panel === 'propose' && <Proposals run={run} onDone={setCourses} onClose={() => setPanel(null)} />}
      {panel === 'import' && <ImportCourses data={data} run={run} onDone={setCourses} />}

      <Card className="space-y-2 p-4">
        <input type="search" placeholder="Rechercher un code ou un intitulé…" className={inputClass(false)} value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="flex flex-wrap gap-1.5">
          <Segmented name="Semestres" value={par} onChange={(v) => { setParity(v); setSemester('all'); }}
            options={[{ value: 'odd', label: 'Semestres impairs' }, { value: 'even', label: 'Semestres pairs' }, { value: 'all', label: 'Toute l’année' }]} />
          <span className="mx-1 hidden w-px bg-slate-200 sm:block" />
          {[{ key: 'all', label: par === 'odd' ? 'S1, S3, S5' : par === 'even' ? 'S2, S4, S6' : 'Tous les semestres' }, ...data.semesters.filter((x) => inParity(x.key))].map((s) => (
            <Chip key={s.key} active={semester === s.key} onClick={() => setSemester(s.key)}>{s.label}</Chip>
          ))}
          <span className="mx-1 hidden w-px bg-slate-200 sm:block" />
          {[['all', 'Tous parcours'], ['common', 'Tronc commun'], ...Object.keys(data.parcours).map((p) => [p, p])].map(([k, l]) => (
            <Chip key={k} active={parcours === k} onClick={() => setParcours(k)}>{l}</Chip>
          ))}
        </div>
      </Card>

      {/* Téléphone : cartes */}
      {phone && <div className="space-y-2">
        {shown.length === 0 && <Card className="p-5 text-center text-slate-500">Aucune ressource.</Card>}
        {shown.map((c) => {
          const need = sum(c.need);
          const assigned = sum(c.assigned);
          const isOpen = open === c.id;
          return (
            <Card key={c.id} className="overflow-hidden">
              <button type="button" className="flex w-full items-start gap-3 p-4 text-left" onClick={() => setOpen(isOpen ? null : c.id)} aria-expanded={isOpen}>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{c.title}</span>
                  <span className="block text-[13px] text-slate-500">{c.code} · {c.semester} · {c.parcours || 'Tronc commun'}</span>
                  <span className="mt-1 block text-[13px] text-slate-600">
                    Besoin {need === null ? '?' : fmtHours(need)} · Vœux {c.wishes.length ? fmtHours(sum(c.requested)) : '—'} · Affecté {assigned ? fmtHours(assigned) : '—'}
                  </span>
                </span>
                <span className="pt-1 text-slate-400">{isOpen ? '▾' : '▸'}</span>
              </button>
              {isOpen && (
                <div className="space-y-4 border-t border-black/5 bg-slate-50 p-4">
                  <div className="flex flex-wrap items-center gap-2 text-[13px] text-slate-600">
                    Volume / groupe :
                    <span>CM <NumberCell ariaLabel={`CM ${c.code}`} value={c.pnCm} onCommit={(v) => save(c, { pnCm: v })} /></span>
                    <span>TD <NumberCell ariaLabel={`TD ${c.code}`} value={c.pnTd} onCommit={(v) => save(c, { pnTd: v })} /></span>
                    <span>TP <NumberCell ariaLabel={`TP ${c.code}`} value={c.pnTp} onCommit={(v) => save(c, { pnTp: v })} /></span>
                  </div>
                  <CourseDetail course={c} data={data} run={run} onCourse={replaceCourse} onCourses={setCourses} onDeleted={() => setOpen(null)} />
                </div>
              )}
            </Card>
          );
        })}
      </div>}

      {/* Ordinateur : tableau */}
      {!phone && <Card className="overflow-x-auto">
        <table className="w-full min-w-[980px] text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
            <tr>
              <th className="w-8" />
              <th className="px-3 py-2.5 text-left font-medium">Ressource</th>
              <th className="px-2 py-2.5 text-left font-medium">Sem.</th>
              <th className="px-2 py-2.5 text-center font-medium" colSpan={3}>Volume programme / groupe (CM · TD · TP)</th>
              <th className="px-2 py-2.5 text-center font-medium">Groupes</th>
              <th className="px-2 py-2.5 text-right font-medium">Besoin</th>
              <th className="px-2 py-2.5 text-right font-medium">Vœux</th>
              <th className="px-3 py-2.5 text-right font-medium">Affecté</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {shown.length === 0 && <tr><td colSpan={10} className="px-4 py-6 text-center text-slate-500">Aucune ressource. Ajoutez-en ou collez votre tableau.</td></tr>}
            {shown.map((c) => {
              const need = sum(c.need);
              const assigned = sum(c.assigned);
              const isOpen = open === c.id;
              return (
                <Fragment key={c.id}>
                  <tr className={`hover:bg-slate-50 ${isOpen ? 'bg-blue-50/50' : ''}`}>
                    <td className="pl-2">
                      <button type="button" aria-expanded={isOpen} aria-label={isOpen ? 'Replier' : 'Déplier'} onClick={() => setOpen(isOpen ? null : c.id)}
                        className="grid size-7 place-items-center rounded text-slate-500 hover:bg-slate-200">{isOpen ? '▾' : '▸'}</button>
                    </td>
                    <td className="px-3 py-2">
                      <button type="button" className="text-left" onClick={() => setOpen(isOpen ? null : c.id)}>
                        <span className="font-medium">{c.title}</span>
                        <span className="flex flex-wrap items-center gap-1 text-xs text-slate-500">
                          <span className="font-mono">{c.code}</span>{c.apogee && <span className="font-mono text-slate-400">· {c.apogee}</span>}
                          {c.kind === 'SAE' && <Badge tone="violet">SAÉ</Badge>}
                          <Badge>{c.parcours || 'Tronc commun'}</Badge>
                          {c.toConfirm && <Badge tone="amber">à confirmer</Badge>}
                        </span>
                      </button>
                    </td>
                    <td className="px-2 py-2 text-xs text-slate-600">{c.semester}</td>
                    <td className="px-1 py-2 text-center"><NumberCell ariaLabel={`CM ${c.code}`} value={c.pnCm} onCommit={(v) => save(c, { pnCm: v })} /></td>
                    <td className="px-1 py-2 text-center"><NumberCell ariaLabel={`TD ${c.code}`} value={c.pnTd} onCommit={(v) => save(c, { pnTd: v })} /></td>
                    <td className="px-1 py-2 text-center"><NumberCell ariaLabel={`TP ${c.code}`} value={c.pnTp} onCommit={(v) => save(c, { pnTp: v })} /></td>
                    <td className="px-2 py-2 text-center text-xs text-slate-600">{c.groupsTD.length} TD · {c.groupsTP.length} TP</td>
                    <td className="px-2 py-2 text-right tabular-nums">{need === null ? <span className="text-slate-400">?</span> : fmtHours(need)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{c.wishes.length ? fmtHours(sum(c.requested)) : '—'}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      <Badge tone={!assigned ? 'slate' : need && assigned > need ? 'red' : need && assigned >= need ? 'green' : 'amber'}
                        title={need && assigned > need ? 'Plus d\u2019heures affectées que le besoin' : undefined}>
                        {assigned ? fmtHours(assigned) : '—'}
                      </Badge>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr>
                      <td colSpan={10} className="bg-slate-50 px-3 py-4 sm:px-6">
                        <CourseDetail course={c} data={data} run={run} onCourse={replaceCourse} onCourses={setCourses} onDeleted={() => setOpen(null)} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </Card>}
    </>
  );
}

const sum = (o) => {
  const vals = Object.values(o).filter((v) => v !== null);
  return Object.values(o).every((v) => v === null) ? null : vals.reduce((s, v) => s + v, 0);
};
const toPayload = (c) => ({
  code: c.code.trim(), apogee: c.apogee?.trim() || null, title: c.title.trim(), semester: c.semester, parcours: c.parcours || null,
  kind: c.kind, pnCm: c.pnCm ?? null, pnTd: c.pnTd ?? null, pnTp: c.pnTp ?? null, toConfirm: !!c.toConfirm,
});

function CourseDetail({ course, data, run, onCourse, onCourses, onDeleted }) {
  const [editing, setEditing] = useState(false);
  // CM pour une partie des groupes, pas encore affecté (affiché en attendant le choix de l'enseignant)
  const [pendingCm, setPendingCm] = useState([]);
  // Autres enseignants sur un même groupe de TD / TP (SAÉ à plusieurs) : « TD1#2 », pas encore affectés
  const [pendingParts, setPendingParts] = useState([]); // [{ type, group }]
  const candidates = new Map(); // teacherId → ce qu'il a demandé
  for (const w of course.wishes) {
    const list = candidates.get(w.teacherId) || [];
    list.push(w);
    candidates.set(w.teacherId, list);
  }
  const cmAssigned = [...new Set(course.assignments.filter((a) => a.type === 'CM').map((a) => a.groupName || ''))];
  const cmSections = [...new Set([...(cmAssigned.length ? cmAssigned : ['']), ...pendingCm.filter((p) => !cmAssigned.includes(p))])];
  const showCm = course.need.CM !== null || course.wishes.some((w) => w.type === 'CM') || cmAssigned.length > 0;
  // Chaque groupe, suivi de ses autres enseignants (« TD1#2 ») déjà affectés ou ajoutés à l'écran
  const withParts = (type, list) => list.flatMap((g) => [g, ...[...new Set([
    ...course.assignments.filter((a) => a.type === type && a.groupName.startsWith(`${g}#`)).map((a) => a.groupName),
    ...pendingParts.filter((p) => p.type === type && p.group.startsWith(`${g}#`)).map((p) => p.group),
  ])].sort((x, y) => Number(x.split('#')[1]) - Number(y.split('#')[1]))]);
  const addPart = (type, g) => {
    const used = withParts(type, [g]).map((x) => Number(String(x).match(/#(\d+)$/)?.[1] || 1));
    setPendingParts((p) => [...p, { type, group: `${g}#${Math.max(...used, 1) + 1}` }]);
  };
  const rows = [
    ['CM', showCm ? cmSections : [], course.pnCm],
    ['TD', withParts('TD', course.groupsTD), course.pnTd],
    ['TP', withParts('TP', course.groupsTP), course.pnTp],
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-600">
          {course.wishes.length ? `${new Set(course.wishes.map((w) => w.teacherId)).size} enseignant(s) ont demandé ce module.` : 'Aucun vœu reçu pour ce module.'}
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => setEditing((e) => !e)}>{editing ? 'Annuler' : 'Modifier la ressource'}</Button>
          <Button size="sm" variant="danger"
            onClick={() => window.confirm(`Supprimer ${course.code} ? Les vœux et affectations correspondants seront perdus.`) &&
              run(() => api('DELETE', `/api/admin/courses/${course.id}`), `${course.code} supprimé.`).then((r) => { if (r) { onCourses(r); onDeleted(); } })}>
            Supprimer
          </Button>
        </div>
      </div>

      {editing && (
        <Card className="p-4">
          <CourseForm initial={{ ...course, apogee: course.apogee || '' }} data={data} submitLabel="Enregistrer"
            onSubmit={(c) => run(() => api('PUT', `/api/admin/courses/${course.id}`, toPayload(c)), 'Ressource enregistrée.').then((r) => { if (r) { onCourses(r); setEditing(false); } })} />
        </Card>
      )}

      {course.wishes.length > 0 && (
        <div>
          <p className="mb-2 text-sm font-semibold">Vœux reçus</p>
          <div className="flex flex-wrap gap-2">
            {course.wishes.map((w, i) => (
              <span key={i} className="rounded-lg bg-white px-3 py-2 text-xs ring-1 ring-slate-200">
                <strong className="text-sm">{w.teacher}</strong> {w.state === 'draft' && <Badge tone="amber">brouillon</Badge>}
                <br />
                {w.type} · {w.type === 'CM' ? 'promotion' : w.groups.length ? w.groups.join(', ') : `${w.anyGroups} groupe(s) au choix`} · {fmtHours(w.hoursPerGroup)}{w.type !== 'CM' ? ' / groupe' : ''} · vœu n°{w.priority}
              </span>
            ))}
          </div>
        </div>
      )}

      {course.orphanAssignments?.length > 0 && (
        <div className="space-y-2 rounded-xl bg-amber-50 p-3">
          <p className="text-sm font-semibold text-amber-950">Affectations sur des groupes qui n&apos;existent plus</p>
          {course.orphanAssignments.map((a) => (
            <div key={`${a.type}-${a.groupName}`} className="flex flex-wrap items-center gap-2 text-sm">
              <span>{a.type} {a.groupName} — {a.teacher} ({fmtHours(a.hours)})</span>
              <Button size="sm" variant="danger"
                onClick={() => run(() => api('PUT', '/api/admin/assignments', { courseId: course.id, type: a.type, groupName: a.groupName, teacherId: null }), 'Affectation retirée.').then((r) => r && onCourse(r.course))}>
                Retirer
              </Button>
            </div>
          ))}
        </div>
      )}

      <div>
        <p className="mb-2 text-sm font-semibold">Affectations</p>
        {rows.every(([, groups]) => !groups.length) && (
          <p className="text-sm text-slate-500">Renseignez un volume CM, ou déclarez des groupes pour ce semestre dans l&apos;onglet « Groupes ».</p>
        )}
        <div className="space-y-3">
          {rows.map(([type, groups, pn]) => groups.length > 0 && (
            <div key={type} className="space-y-1.5">
              <p className="text-xs font-semibold text-slate-500 uppercase">{type}{pn != null ? ` · ${fmtHours(pn)} par ${type === 'CM' ? 'public' : 'groupe'}` : ''}
                {type !== 'CM' && <span className="font-normal normal-case"> — « + » à côté d’un groupe : un autre enseignant sur ce groupe{/^SAE/i.test(course.code) ? ' (SAÉ à plusieurs)' : ''}</span>}</p>
              <div className="grid gap-2 sm:grid-cols-2 2xl:grid-cols-3">
                {groups.map((g) => (
                  <AssignmentCell key={g || 'promo'} course={course} type={type} group={g} pn={pn} data={data} candidates={candidates} run={run} onCourse={onCourse}
                    onPendingChange={type === 'CM' ? (from, to) => setPendingCm((p) => [...new Set(p.map((x) => (x === from ? to : x)))]) : undefined}
                    onPendingRemove={type === 'CM' && pendingCm.includes(g) ? () => setPendingCm((p) => p.filter((x) => x !== g))
                      : type !== 'CM' && pendingParts.some((p) => p.type === type && p.group === g) ? () => setPendingParts((p) => p.filter((x) => !(x.type === type && x.group === g))) : undefined}
                    onAddPart={type !== 'CM' && !/#\d+$/.test(g) ? () => addPart(type, g) : undefined} />
                ))}
              </div>
              {type === 'CM' && (
                <button type="button" className="mr-4 text-xs font-semibold text-blue-800 hover:underline"
                  title="Un même CM assuré par deux enseignants : chacun ses heures, même public (les séances ne se chevauchent pas)"
                  onClick={() => {
                    const base = (cmSections[0] || '').replace(/#\d+$/, '');
                    const used = cmSections.filter((x) => x.replace(/#\d+$/, '') === base).map((x) => Number(x.match(/#(\d+)$/)?.[1] || 1));
                    const next = Math.max(...used, 1) + 1;
                    setPendingCm((p) => [...p, `${base}#${next}`]);
                  }}>
                  + Un 2e enseignant pour ce CM
                </button>
              )}
              {type === 'CM' && course.groupsTD.length > 1 && (
                <button type="button" className="text-xs font-semibold text-blue-800 hover:underline"
                  title="Quand un CM ne réunit que quelques groupes (ex. TD1 à TD3), et un autre CM les groupes restants"
                  onClick={() => {
                    const used = new Set(cmSections.filter(Boolean).flatMap((x) => x.split(',')));
                    const rest = course.groupsTD.filter((n) => !used.has(n));
                    const half = rest.length ? rest : course.groupsTD.slice(Math.ceil(course.groupsTD.length / 2));
                    setPendingCm((p) => [...p, half.join(',')]);
                  }}>
                  + Un autre CM pour une partie des groupes
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function AssignmentCell({ course, type, group, pn, data, candidates, run, onCourse, onPendingChange, onPendingRemove, onAddPart }) {
  const current = course.assignments.find((a) => a.type === type && a.groupName === group);
  const [editGroups, setEditGroups] = useState(false);
  // « TD1,TD2#2 » : public TD1+TD2, 2e enseignant de ce CM
  const cmAud = (g) => String(g || '').replace(/#\d+$/, '');
  const cmNth = (g) => Number(String(g || '').match(/#(\d+)$/)?.[1] || 1);
  const cmLabel = (g) => `${cmAud(g) ? cmAud(g).split(',').join('+') : course.parcours ? `Parcours ${course.parcours}` : 'Promotion'}${cmNth(g) > 1 ? ` · ${cmNth(g)}e ens.` : ''}`;
  // Heures du CM déjà prises par les autres enseignants du même public (pour proposer le reste)
  // (aussi pour un groupe de TD / TP assuré à plusieurs, ex. SAÉ : « TD1 », « TD1#2 »)
  const otherParts = course.assignments.filter((a) => a.type === type && a.groupName !== group && cmAud(a.groupName) === cmAud(group));
  const rest = pn != null ? Math.max(0, pn - otherParts.reduce((n, a) => n + (a.hours || 0), 0)) : null;
  // Groupes d'un CM : enregistrés si le CM est affecté, sinon gardés à l'écran en attendant l'enseignant
  const setCmGroups = (list) => {
    const aud = list.length === course.groupsTD.length ? '' : list.join(',');
    const to = cmNth(group) > 1 ? `${aud}#${cmNth(group)}` : aud;
    onPendingChange?.(group, to);
    if (current) run(() => api('PUT', '/api/admin/assignments/cm-groups', { courseId: course.id, from: group, to }), 'Groupes du CM enregistrés.').then((r) => r && onCourse(r.course));
  };
  const wantedBy = (teacherId) =>
    (candidates.get(teacherId) || []).some((w) => w.type === type && (type === 'CM' || !w.groups.length || w.groups.includes(cmAud(group))));
  const asked = data.teachers.filter((t) => wantedBy(t.id));
  const others = data.teachers.filter((t) => !wantedBy(t.id));
  const assign = (teacherId, hours, perWeek) =>
    run(() => api('PUT', '/api/admin/assignments', {
      courseId: course.id, type, groupName: group, teacherId, hours: hours ?? current?.hours ?? (otherParts.length ? rest : pn) ?? 0,
      ...(perWeek !== undefined ? { perWeek } : {}),
      baseUpdatedAt: current?.updatedAt ?? null,
    }).catch((e) => {
      if (e.status === 409 && e.body?.course) onCourse(e.body.course); // vue actualisée
      throw e;
    })).then((r) => {
      if (r) onCourse(r.course);
      return r;
    });

  return (
    <div className={`flex items-center gap-2 rounded-xl bg-white p-2 ring-1 ${current && pn != null && current.hours > pn ? 'ring-red-400' : current ? 'ring-emerald-300' : 'ring-slate-200'}`}
      title={current && pn != null && current.hours > pn ? `Plus d'heures que le volume programme (${fmtHours(pn)})` : undefined}>
      {type === 'CM' ? (
        <span className="relative w-24 shrink-0">
          <button type="button" className="max-w-full truncate text-left text-sm font-medium text-blue-900 hover:underline" title="Groupes réunis dans ce CM : cliquez pour choisir"
            onClick={() => setEditGroups((v) => !v)}>{cmLabel(group)} ▾</button>
          {editGroups && (
            <div className="absolute top-6 left-0 z-20 w-64 space-y-2 rounded-xl bg-white p-3 shadow-xl ring-1 ring-slate-200" onClick={(e) => e.stopPropagation()}>
              <p className="text-xs font-semibold text-slate-600">Groupes réunis dans ce CM</p>
              <div className="flex flex-wrap gap-1">
                {course.groupsTD.map((n) => {
                  const list = cmAud(group) ? cmAud(group).split(',') : course.groupsTD;
                  const on = list.includes(n);
                  return (
                    <Chip key={n} active={on}
                      onClick={() => {
                        const next = course.groupsTD.filter((x) => (x === n ? !on : list.includes(x)));
                        if (next.length) setCmGroups(next);
                      }}>{n}</Chip>
                  );
                })}
              </div>
              <div className="flex justify-between">
                {onPendingRemove ? <button type="button" className="text-xs text-red-700 hover:underline" onClick={onPendingRemove}>Retirer ce CM</button> : <span />}
                <button type="button" className="text-xs font-semibold text-blue-800 hover:underline" onClick={() => setEditGroups(false)}>Fermer</button>
              </div>
            </div>
          )}
        </span>
      ) : (
        <span className="flex w-20 shrink-0 items-center gap-1 text-sm font-medium" title={cmNth(group) > 1 ? `${cmNth(group)}e enseignant sur le groupe ${cmAud(group)} (mêmes étudiants : séances jamais en même temps)` : undefined}>
          <span className="truncate">{cmAud(group)}{cmNth(group) > 1 && <span className="text-[11px] font-normal text-slate-500"> · {cmNth(group)}e</span>}</span>
          {onAddPart && (
            <button type="button" onClick={onAddPart} aria-label={`Ajouter un enseignant sur ${group}`}
              title="Ajouter un autre enseignant sur ce groupe (SAÉ à plusieurs, cours partagé) : chacun ses heures"
              className="rounded px-1 text-[13px] font-bold text-blue-800 hover:bg-blue-50">+</button>
          )}
          {onPendingRemove && cmNth(group) > 1 && !current && (
            <button type="button" onClick={onPendingRemove} aria-label="Retirer cette ligne" title="Retirer cette ligne" className="rounded px-1 text-[13px] text-red-700 hover:bg-red-50">×</button>
          )}
        </span>
      )}
      <select aria-label={`Enseignant ${type} ${group || 'promotion'}`} className="min-w-0 flex-1 rounded-md border-0 bg-white py-1.5 pr-7 pl-2 text-sm ring-1 ring-inset ring-slate-300 focus:ring-2 focus:ring-blue-700"
        value={current?.teacherId ?? ''} onChange={(e) => assign(e.target.value ? Number(e.target.value) : null)}>
        <option value="">— Non affecté —</option>
        {asked.length > 0 && (
          <optgroup label="Ont demandé ce module">
            {asked.map((t) => <option key={t.id} value={t.id}>★ {t.lastName} {t.firstName}</option>)}
          </optgroup>
        )}
        <optgroup label={asked.length ? 'Autres enseignants' : 'Enseignants'}>
          {others.map((t) => <option key={t.id} value={t.id}>{t.lastName} {t.firstName}</option>)}
        </optgroup>
      </select>
      <NumberCell ariaLabel={`Heures ${type} ${group || 'promotion'}`} value={current?.hours ?? null} disabled={!current}
        onCommit={(h) => current && assign(current.teacherId, h ?? 0)} placeholder={pn != null ? String(pn).replace('.', ',') : 'h'} />
      <select aria-label={`Séances par semaine ${type} ${group || 'promotion'}`} disabled={!current}
        title="Séances par semaine dans l’emploi du temps (norme : une ; « fiche » = ce que l’enseignant a demandé)"
        className="w-24 shrink-0 rounded-md border-0 bg-white py-1.5 pr-6 pl-2 text-[13px] ring-1 ring-inset ring-slate-300 disabled:opacity-50"
        value={current?.perWeek ?? ''} onChange={(e) => assign(current.teacherId, undefined, e.target.value ? Number(e.target.value) : null)}>
        <option value="">fiche</option>
        <option value="1">1 / sem.</option>
        <option value="2">2 / sem.</option>
        <option value="3">3 / sem.</option>
      </select>
      {type !== 'CM' && <ParallelSelect course={course} current={current} run={run} onCourse={onCourse} />}
    </div>
  );
}

/**
 * « En même temps que » : deux groupes (TD / TP) de la même ressource, avec des enseignants différents, placés
 * sur le même créneau dans l'emploi du temps (chacun dans sa salle). Ex. : TP1 avec A pendant le TP2 avec B.
 */
function ParallelSelect({ course, current, run, onCourse }) {
  const others = course.assignments.filter((a) => a.type !== 'CM' && a !== current && a.teacherId);
  const partner = current?.syncGroup ? others.find((a) => a.syncGroup === current.syncGroup) : null;
  if (!current || !others.length) return <span className="w-24 shrink-0" aria-hidden />;
  const key = (a) => `${a.type}|${a.groupName}`;
  const set = (v) => {
    const [t, g] = v ? v.split('|') : [];
    return run(() => api('PUT', '/api/admin/assignments/parallel', {
      courseId: course.id, type: current.type, groupName: current.groupName, with: v ? { type: t, groupName: g } : null,
    }), v ? `${current.groupName} sera placé en même temps que ${g}.` : `${current.groupName} n’est plus en parallèle.`).then((r) => r && onCourse(r.course));
  };
  return (
    <select aria-label={`En même temps que (${current.type} ${current.groupName})`}
      title="En même temps qu’un autre groupe : les deux séances sont placées sur le même créneau, chacune dans sa salle"
      className={`w-24 shrink-0 rounded-md border-0 py-1.5 pr-6 pl-2 text-[13px] ring-1 ring-inset ${partner ? 'bg-violet-50 font-medium text-violet-800 ring-violet-300' : 'bg-white ring-slate-300'}`}
      value={partner ? key(partner) : ''} onChange={(e) => set(e.target.value)}>
      <option value="">∥ seul</option>
      {others.map((a) => (
        <option key={key(a)} value={key(a)} disabled={a.teacherId === current.teacherId}>
          ∥ {a.type} {a.groupName}{a.teacher ? ` · ${a.teacher.split(' ')[0]}` : ''}
        </option>
      ))}
    </select>
  );
}

function CourseForm({ initial, data, onSubmit, submitLabel }) {
  const [c, setC] = useState(initial);
  const set = (k) => (v) => setC((x) => ({ ...x, [k]: v?.target ? v.target.value : v }));
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); onSubmit(c); }}>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Code programme" required><input className={inputClass(false)} value={c.code} onChange={set('code')} placeholder="R3.GC2F.11" /></Field>
        <Field label="Code Apogée / Hyperplanning"><input className={inputClass(false)} value={c.apogee || ''} onChange={set('apogee')} placeholder="VGFR311" /></Field>
        <div className="sm:col-span-2">
          <Field label="Intitulé" required><input className={inputClass(false)} value={c.title} onChange={set('title')} /></Field>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Semestre">
          <Select value={c.semester} onChange={set('semester')} options={data.semesters.map((s) => ({ value: s.key, label: s.label }))} />
        </Field>
        <Field label="Parcours">
          <Select value={c.parcours} onChange={set('parcours')} options={[{ value: null, label: 'Tronc commun' }, ...Object.keys(data.parcours).map((p) => ({ value: p, label: p }))]} />
        </Field>
        <Field label="Type">
          <Select value={c.kind} onChange={set('kind')} options={[{ value: 'R', label: 'Ressource' }, { value: 'SAE', label: 'SAÉ' }]} />
        </Field>
        <label className="flex items-center gap-2 pt-6 text-sm">
          <input type="checkbox" className="ios-switch" checked={!!c.toConfirm} onChange={(e) => setC((x) => ({ ...x, toConfirm: e.target.checked }))} />
          Intitulé à confirmer
        </label>
      </div>
      <div className="grid grid-cols-3 gap-3 sm:max-w-md">
        {[['pnCm', 'CM (h)'], ['pnTd', 'TD (h / groupe)'], ['pnTp', 'TP (h / groupe)']].map(([k, l]) => (
          <Field key={k} label={l}>
            <input type="text" inputMode="decimal" className={inputClass(false)} defaultValue={c[k] == null ? '' : String(c[k]).replace('.', ',')}
              onChange={(e) => {
                const n = parseDecimal(e.target.value);
                setC((x) => ({ ...x, [k]: Number.isNaN(n) ? x[k] : n }));
              }} />
          </Field>
        ))}
      </div>
      <Button type="submit" disabled={!c.code.trim() || !c.title.trim()}>{submitLabel}</Button>
    </form>
  );
}

function ImportCourses({ data, run, onDone }) {
  const [text, setText] = useState('');
  return (
    <Card className="space-y-3 p-4">
      <Field label="Collez votre tableau de répartition (depuis Excel)"
        hint={`Colonnes, dans cet ordre : Code · Code Apogée · Intitulé · Semestre (${data.semesters.map((s) => s.key).join(', ')}) · Parcours (vide = tronc commun) · CM · TD · TP (heures par groupe). Un code déjà présent est mis à jour.`}>
        <textarea rows={7} className={`${inputClass(false)} font-mono text-xs`} value={text} onChange={(e) => setText(e.target.value)}
          placeholder={'Code\tApogée\tIntitulé\tSemestre\tParcours\tCM\tTD\tTP\nR3.GC2F.11\tVGFR311\tFiscalité : imposition BIC\tS3\tGC2F\t\t20\t'} />
      </Field>
      <Button disabled={!text.trim()}
        onClick={() => run(() => api('POST', '/api/admin/courses/import', { text }),
          (r) => `${r.added} ajoutée(s), ${r.updated} mise(s) à jour.${r.errors.length ? ` Lignes ignorées : ${r.errors.join(' ')}` : ''}`).then((r) => { if (r) { onDone(r); setText(''); } })}>
        Importer
      </Button>
    </Card>
  );
}

/** Propositions d'affectation tirées des fiches reçues : l'équipe coche, choisit en cas de concurrence, valide. */
function Proposals({ run, onDone, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [picked, setPicked] = useState({}); // clé → { on, teacherId }
  const key = (it) => `${it.courseId}|${it.type}|${it.group}`;
  const load = (d) => {
    setData(d);
    setPicked(Object.fromEntries(d.items.map((it) => [key(it), { on: !it.conflict, teacherId: it.teacherId }])));
  };
  useEffect(() => { api('GET', '/api/admin/repartition/proposals').then(load).catch((e) => setError(e.message)); }, []);
  if (error) return <Card className="p-4 text-red-700">{error}</Card>;
  if (!data) return <Card className="p-4 text-slate-500">Analyse des fiches reçues…</Card>;
  const chosen = data.items.filter((it) => picked[key(it)]?.on);
  const apply = () => run(() => api('POST', '/api/admin/repartition/apply', {
    items: chosen.map((it) => {
      const p = picked[key(it)];
      const alt = it.alternatives.find((a) => a.teacherId === p.teacherId) || it;
      return { courseId: it.courseId, type: it.type, group: it.group, teacherId: p.teacherId, hours: alt.hours };
    }),
  }), (r) => `${r.created} affectation(s) créée(s)${r.skipped ? `, ${r.skipped} ignorée(s) (déjà affectées entre-temps)` : ''}.`)
    .then((r) => { if (r) { onDone(r); load(r); } });
  const conflicts = data.items.filter((it) => it.conflict).length;
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold">Propositions depuis les fiches reçues</h3>
          <p className="text-sm text-slate-600">
            Pour chaque CM et chaque groupe encore sans enseignant : qui l&apos;a demandé. Les groupes demandés nommément passent d&apos;abord,
            les vœux « indifférent » complètent. Rien n&apos;est enregistré avant « Valider » et les affectations déjà saisies ne sont jamais remplacées.
          </p>
          {data.drafts > 0 && <p className="mt-1 text-sm text-amber-800">{data.drafts} fiche(s) encore en brouillon ne sont pas prises en compte : marquez-les comme reçues (Suivi des réponses) pour les inclure.</p>}
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>Fermer</Button>
      </div>
      {data.items.length === 0 ? (
        <p className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">Aucune proposition : tous les groupes demandés sont déjà affectés, ou aucune fiche reçue ne porte sur des groupes libres.</p>
      ) : (
        <>
          {conflicts > 0 && <p className="text-sm text-amber-800">{conflicts} groupe(s) demandé(s) par plusieurs enseignants : le mieux classé est proposé (priorité fixée par l’équipe dans Suivi des réponses, puis disponibilités et heures déjà affectées) ; vérifiez puis cochez.</p>}
          <div className="max-h-[28rem] overflow-y-auto rounded-xl ring-1 ring-slate-200">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500 uppercase">
                <tr><th className="w-8 p-2" /><th className="p-2">Ressource</th><th className="p-2">Groupe</th><th className="p-2">Enseignant</th><th className="p-2 text-right">Heures</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((it) => {
                  const p = picked[key(it)] || {};
                  const alt = it.alternatives.find((a) => a.teacherId === p.teacherId) || it;
                  return (
                    <tr key={key(it)} className={it.conflict ? 'bg-amber-50/60' : ''}>
                      <td className="p-2"><input type="checkbox" aria-label={`Retenir ${it.code} ${it.type} ${it.group}`} checked={Boolean(p.on)} onChange={(e) => setPicked((x) => ({ ...x, [key(it)]: { ...p, on: e.target.checked } }))} /></td>
                      <td className="p-2"><span className="font-medium">{it.code}</span> <span className="text-slate-500">{it.semester}</span><div className="text-xs text-slate-500">{it.title}</div></td>
                      <td className="p-2">{it.type} {it.group || 'promotion'}</td>
                      <td className="p-2">
                        {it.alternatives.length > 1 ? (
                          <select className="rounded-md py-1 pr-7 pl-2 text-sm ring-1 ring-slate-300" value={p.teacherId}
                            onChange={(e) => setPicked((x) => ({ ...x, [key(it)]: { on: true, teacherId: Number(e.target.value) } }))}>
                            {it.alternatives.map((a) => <option key={a.teacherId} value={a.teacherId}>{a.teacher}</option>)}
                          </select>
                        ) : it.teacher}
                        {it.how === 'indifférent' && <span className="ml-1 text-xs text-slate-500">(groupe au choix)</span>}
                        <div className="text-[11px] text-slate-500">{alt.why}</div>
                      </td>
                      <td className="p-2 text-right">{fmtHours(alt.hours)}{it.pn != null && alt.hours > it.pn ? <span className="text-red-700" title="Plus que le volume programme"> !</span> : ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!chosen.length} onClick={apply}>Valider {chosen.length} affectation(s)</Button>
            <Button variant="secondary" onClick={() => setPicked((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, { ...v, on: true }])))}>Tout cocher</Button>
          </div>
        </>
      )}
    </Card>
  );
}
