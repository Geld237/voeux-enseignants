/**
 * Onglet « Groupes » : constitution manuelle des groupes de TD et de TP, par semestre.
 * Les enseignants choisissent parmi ces groupes dans leur fiche ; la répartition s'en sert
 * pour calculer les besoins et proposer une case d'affectation par groupe.
 * Un TP peut être coupé en deux sous-groupes (moitiés) ; des groupes de langue réunissent ces sous-groupes.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { Button, Card, Chip, Field, Select, inputClass } from '../../components/ui.jsx';
import { Badge, Feedback, Loading, NumberCell, PageTitle, useAction, useLoad } from './common.jsx';

export default function AdminGroups() {
  const [data, setData, { error }] = useLoad('/api/admin/groups');
  const [action, run, clear] = useAction();
  const [semester, setSemester] = useState('S1');
  const [panel, setPanel] = useState(null);
  if (!data) return <Loading error={error} />;

  const groups = data.groups.filter((g) => g.semester === semester);
  const tds = groups.filter((g) => g.type === 'TD' && !g.kind);
  const orphanTps = groups.filter((g) => g.type === 'TP' && !g.kind && !tds.some((t) => t.id === g.parentId));
  const langs = groups.filter((g) => g.kind === 'lang');
  const subsOf = (tp) => groups.filter((g) => g.kind === 'sub' && g.parentId === tp.id);
  const split = (tp) => run(() => api('POST', `/api/admin/groups/${tp.id}/split`, { parts: 2 }), (r) => `${tp.name} coupé en deux : ${r.created.join(', ')}.`).then(setGroups);
  const setGroups = (r) => r?.groups && setData((d) => ({ ...d, groups: r.groups }));
  const payload = (g, patch = {}) => {
    const x = { ...g, ...patch };
    return { semester: x.semester, name: x.name, type: x.type, parcours: x.parcours || null, parentId: x.parentId ?? null, size: x.size ?? null, sort: x.sort,
      kind: x.kind || null, members: x.members || [], courses: x.courses || [] };
  };
  const save = (g, patch) => run(() => api('PUT', `/api/admin/groups/${g.id}`, payload(g, patch))).then(setGroups);
  const remove = async (g) => {
    const impact = await api('GET', `/api/admin/groups/${g.id}/impact`).catch(() => ({ assignments: 0, tps: 0 }));
    const details = [
      impact.tps ? `ses ${impact.tps} groupe(s) de TP ne seront plus rattachés à un TD` : null,
      impact.assignments ? `${impact.assignments} affectation(s) d'enseignant sur ce groupe seront supprimées` : null,
    ].filter(Boolean);
    if (!window.confirm(`Supprimer le groupe ${g.name} ?${details.length ? `\n\nAttention : ${details.join(' ; ')}.` : ''}`)) return;
    run(() => api('DELETE', `/api/admin/groups/${g.id}`), (r) => `Groupe ${g.name} supprimé${r.removedAssignments ? ` (${r.removedAssignments} affectation(s) retirée(s))` : ''}.`).then(setGroups);
  };
  const total = tds.reduce((s, g) => s + (g.size || 0), 0);

  return (
    <>
      <PageTitle title="Groupes"
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={() => setPanel(panel === 'add' ? null : 'add')}>+ Ajouter un groupe</Button>
            <Button size="sm" variant="secondary" onClick={() => setPanel(panel === 'generate' ? null : 'generate')}>Générer une série</Button>
            <Button size="sm" variant="secondary"
              onClick={() => run(() => api('POST', '/api/admin/groups', { semester, type: 'TP', kind: 'lang', name: nextLangName(groups), members: [], courses: [] }),
                'Groupe de langue créé : donnez-lui un nom, choisissez ses sous-groupes et ses ressources.').then(setGroups)}>
              + Groupe de langue
            </Button>
          </>
        }>
        Constituez vos groupes de TD et leurs groupes de TP. Ce sont ceux que les enseignants cocheront dans leur fiche et ceux du tableau de répartition.
        Renommer un groupe met à jour les affectations, mais pas les fiches déjà remplies.
      </PageTitle>

      <div className="flex flex-wrap gap-1.5">
        {data.semesters.map((s) => (
          <Chip key={s.key} active={semester === s.key} onClick={() => setSemester(s.key)}>
            {s.label}&nbsp;<span className="opacity-70">({data.groups.filter((g) => g.semester === s.key && g.type === 'TD').length} TD)</span>
          </Chip>
        ))}
      </div>

      <Feedback state={action} onClose={clear} />
      {panel === 'add' && <AddGroup data={data} semester={semester} tds={tds} run={run} onDone={setGroups} />}
      {panel === 'generate' && <Generate data={data} semester={semester} run={run} onDone={setGroups} />}

      <p className="text-sm text-slate-600">
        {tds.length} groupe(s) de TD · {groups.filter((g) => g.type === 'TP' && !g.kind).length} groupe(s) de TP
        {groups.some((g) => g.kind === 'sub') ? ` · ${groups.filter((g) => g.kind === 'sub').length} sous-groupe(s) de TP` : ''}
        {langs.length ? ` · ${langs.length} groupe(s) de langue` : ''} · {total} étudiant(s) au total (effectifs des TD).
      </p>

      {tds.length === 0 && <Card className="p-6 text-center text-sm text-slate-500">Aucun groupe pour ce semestre. Ajoutez-en ou générez une série.</Card>}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {tds.map((td) => {
          const tps = groups.filter((g) => g.type === 'TP' && !g.kind && g.parentId === td.id);
          return (
            <Card key={td.id} className="space-y-3 p-4">
              <GroupRow group={td} data={data} onSave={save} onRemove={remove} />
              <div className="space-y-2 border-l-2 border-slate-100 pl-3">
                {tps.map((tp) => (
                  <div key={tp.id} className="space-y-1.5">
                    <GroupRow group={tp} data={data} onSave={save} onRemove={remove}
                      extra={!subsOf(tp).length && (
                        <button type="button" className="text-xs font-semibold text-blue-800 hover:underline" title="Deux sous-groupes de TP (moitiés), pour les langues"
                          onClick={() => split(tp)}>Couper en 2</button>
                      )} />
                    {subsOf(tp).length > 0 && (
                      <div className="space-y-1.5 border-l-2 border-dashed border-slate-200 pl-3">
                        {subsOf(tp).map((st) => <GroupRow key={st.id} group={st} data={data} onSave={save} onRemove={remove} />)}
                      </div>
                    )}
                  </div>
                ))}
                <Button size="sm" variant="ghost"
                  onClick={() => run(() => api('POST', '/api/admin/groups', {
                    semester, type: 'TP', name: nextTpName(td.name, tps, groups), parcours: td.parcours, parentId: td.id,
                    size: td.size ? Math.ceil(td.size / 2) : null,
                  })).then(setGroups)}>
                  + Ajouter un TP à {td.name}
                </Button>
              </div>
            </Card>
          );
        })}
      </div>
      <LanguageGroups langs={langs} groups={groups} courses={data.courses.filter((c) => c.semester === semester)} onSave={save} onRemove={remove} />
      {orphanTps.length > 0 && (
        <Card className="space-y-2 p-4">
          <p className="text-sm font-semibold">TP non rattachés à un TD</p>
          {orphanTps.map((tp) => <GroupRow key={tp.id} group={tp} data={data} tds={tds} onSave={save} onRemove={remove} />)}
        </Card>
      )}
    </>
  );
}

function nextTpName(tdName, tps, all) {
  const base = tdName.replace(/^TD/i, 'TP');
  for (const suffix of ['A', 'B', 'C', 'D', 'E']) {
    const name = base === tdName ? `${tdName}-${suffix}` : `${base}${suffix}`;
    if (!all.some((g) => g.name === name)) return name;
  }
  return `${base}-${tps.length + 1}`;
}

function GroupRow({ group, data, tds, onSave, onRemove, extra }) {
  const [name, setName] = useState(group.name);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge tone={group.type === 'TD' ? 'blue' : 'amber'}>{group.kind === 'sub' ? '½ TP' : group.type}</Badge>
      <input aria-label="Nom du groupe" className="w-28 rounded-md border-0 px-2 py-1 text-sm font-medium ring-1 ring-inset ring-slate-300 focus:ring-2 focus:ring-blue-700"
        value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== group.name && onSave(group, { name: name.trim() })}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      <select aria-label="Parcours" className="rounded-md border-0 py-1 pr-7 pl-2 text-sm ring-1 ring-inset ring-slate-300"
        value={group.parcours || ''} onChange={(e) => onSave(group, { parcours: e.target.value || null })}>
        <option value="">Tronc commun</option>
        {Object.keys(data.parcours).map((p) => <option key={p} value={p}>{p}</option>)}
      </select>
      {tds && (
        <select aria-label="TD de rattachement" className="rounded-md border-0 py-1 pr-7 pl-2 text-sm ring-1 ring-inset ring-slate-300"
          value={group.parentId || ''} onChange={(e) => onSave(group, { parentId: e.target.value ? Number(e.target.value) : null })}>
          <option value="">Sans TD</option>
          {tds.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      )}
      <span className="flex items-center gap-1 text-xs text-slate-500">
        <NumberCell ariaLabel={`Effectif ${group.name}`} value={group.size} step="1" onCommit={(v) => onSave(group, { size: v === null ? null : Math.round(v) })} /> étudiants
      </span>
      {extra}
      <button type="button" className="ml-auto text-xs text-red-700 hover:underline" onClick={() => onRemove(group)}>Supprimer</button>
    </div>
  );
}

function nextLangName(groups) {
  for (let i = 1; i < 50; i += 1) {
    const name = `Langue ${i}`;
    if (!groups.some((g) => g.name === name)) return name;
  }
  return `Langue ${Date.now() % 1000}`;
}

/**
 * Groupes de langue (Espagnol débutant, Allemand…) : formés de sous-groupes de TP (moitiés) ou de TP entiers,
 * et rattachés aux ressources de langue. Pour ces ressources, la répartition, la fiche de vœux et l'emploi du
 * temps proposent ces groupes à la place des TD et des TP (comme un CM par niveau). Leurs étudiants (toute la promotion, un parcours, des TD…) sont occupés pendant
 * leurs cours ; deux groupes de langue d’une même ressource (débutants, intermédiaires) peuvent avoir cours en même temps.
 */
function LanguageGroups({ langs, groups, courses, onSave, onRemove }) {
  const pool = groups.filter((g) => g.kind === 'sub' || (g.type === 'TP' && !g.kind));
  // un TP coupé en deux se choisit par ses moitiés
  const tpChoices = pool.filter((g) => g.kind === 'sub' || !groups.some((x) => x.kind === 'sub' && x.parentId === g.id));
  // étudiants répartis sans savoir qui va où : toute la promotion, un parcours, ou des TD entiers
  const parcours = [...new Set(groups.filter((g) => !g.kind && g.parcours).map((g) => g.parcours))];
  const tdSize = (list) => list.filter((g) => g.type === 'TD' && !g.kind).reduce((s, g) => s + (g.size || 0), 0);
  const choices = [
    { id: 'all', name: '*', label: 'Toute la promotion', size: tdSize(groups) },
    ...parcours.map((p) => ({ id: `p-${p}`, name: `parcours:${p}`, label: `Parcours ${p}`, size: tdSize(groups.filter((g) => g.parcours === p)) })),
    ...groups.filter((g) => g.type === 'TD' && !g.kind).map((g) => ({ id: g.id, name: g.name, label: g.name, size: g.size || 0 })),
    ...tpChoices.map((g) => ({ id: g.id, name: g.name, label: g.name, size: g.size || 0 })),
  ];
  const [open, setOpen] = useState(null);
  if (!langs.length) {
    return (
      <Card className="space-y-1 p-4 text-sm text-slate-600">
        <p className="font-semibold text-slate-800">Groupes de langue</p>
        <p>Pour les langues (débutants, intermédiaires, LV2…), créez des groupes de langue avec « + Groupe de langue » : chacun dit de quels
          étudiants il est tiré (toute la promotion, un parcours, des TD, des TP ou des moitiés de TP) et se rattache aux ressources de langue
          concernées. Pendant ses cours, ces étudiants sont occupés ; deux groupes de la même ressource peuvent avoir cours en même temps.</p>
      </Card>
    );
  }
  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold">Groupes de langue</p>
      <div className="grid gap-3 md:grid-cols-2">
        {langs.map((l) => {
          const size = l.size ?? (l.members.length ? l.members.reduce((s, m) => s + (choices.find((g) => g.name === m)?.size || 0), 0) : tdSize(groups));
          const toggle = (field, value) => {
            const cur = l[field] || [];
            onSave(l, { [field]: cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value] });
          };
          return (
            <Card key={l.id} className="space-y-3 p-4">
              <LangHeader l={l} size={size} onSave={onSave} onRemove={onRemove} />
              <div className="space-y-1">
                <p className="text-xs font-semibold text-slate-500 uppercase">Étudiants pris dans {l.members.length ? `(${l.members.length})` : ': toute la promotion (rien de choisi)'}</p>
                <div className="flex flex-wrap gap-1">
                  {(open === l.id ? choices : choices.filter((g) => l.members.includes(g.name))).map((g) => (
                    <Chip key={g.id} active={l.members.includes(g.name)} onClick={() => toggle('members', g.name)}>{g.label}</Chip>
                  ))}
                  <button type="button" className="px-2 text-xs font-semibold text-blue-800 hover:underline" onClick={() => setOpen(open === l.id ? null : l.id)}>
                    {open === l.id ? 'Terminé' : l.members.length ? 'Modifier' : 'Choisir'}
                  </button>
                </div>
              </div>
              <p className="text-[12px] text-slate-500">Ces étudiants sont occupés pendant les cours de ce groupe (on ne sait pas qui va où). Les groupes de langue d’une même ressource (débutants, intermédiaires…) peuvent avoir cours en même temps.</p>
              <div className="space-y-1">
                <p className="text-xs font-semibold text-slate-500 uppercase">Ressources concernées</p>
                <select aria-label={`Ajouter une ressource à ${l.name}`} className="w-full rounded-md border-0 py-1 pr-7 pl-2 text-sm ring-1 ring-inset ring-slate-300"
                  value="" onChange={(e) => e.target.value && toggle('courses', e.target.value)}>
                  <option value="">+ Ajouter une ressource…</option>
                  {courses.filter((c) => !l.courses.includes(c.code)).map((c) => <option key={c.code} value={c.code}>{c.code} · {c.title}</option>)}
                </select>
                <div className="flex flex-wrap gap-1">
                  {l.courses.map((code) => (
                    <Chip key={code} active onClick={() => toggle('courses', code)}>
                      {code} {courses.find((c) => c.code === code)?.title?.slice(0, 28) || ''} ✕
                    </Chip>
                  ))}
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function LangHeader({ l, size, onSave, onRemove }) {
  const [name, setName] = useState(l.name);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge tone="violet">Langue</Badge>
      <input aria-label="Nom du groupe de langue" className="w-48 rounded-md border-0 px-2 py-1 text-sm font-semibold ring-1 ring-inset ring-slate-300 focus:ring-2 focus:ring-blue-700"
        value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== l.name && onSave(l, { name: name.trim() })}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} placeholder="Espagnol débutant" />
      <span className="text-xs text-slate-500">{size} étudiant(s)</span>
      <button type="button" className="ml-auto text-xs text-red-700 hover:underline" onClick={() => onRemove(l)}>Supprimer</button>
    </div>
  );
}

function AddGroup({ data, semester, tds, run, onDone }) {
  const [g, setG] = useState({ name: '', type: 'TD', parcours: null, parentId: null, size: null });
  return (
    <Card className="p-4">
      <form className="grid gap-3 sm:grid-cols-5 sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => api('POST', '/api/admin/groups', { ...g, semester, name: g.name.trim() }), `Groupe ${g.name} ajouté.`).then((r) => {
            if (r) { onDone(r); setG((x) => ({ ...x, name: '' })); }
          });
        }}>
        <Field label="Nom"><input className={inputClass(false)} value={g.name} onChange={(e) => setG({ ...g, name: e.target.value })} placeholder="TD6" /></Field>
        <Field label="Type"><Select value={g.type} onChange={(v) => setG({ ...g, type: v })} options={[{ value: 'TD', label: 'TD' }, { value: 'TP', label: 'TP' }]} /></Field>
        <Field label="Parcours">
          <Select value={g.parcours} onChange={(v) => setG({ ...g, parcours: v })} options={[{ value: null, label: 'Tronc commun' }, ...Object.keys(data.parcours).map((p) => ({ value: p, label: p }))]} />
        </Field>
        {g.type === 'TP' ? (
          <Field label="TD de rattachement">
            <Select value={g.parentId} onChange={(v) => setG({ ...g, parentId: v })} options={[{ value: null, label: 'Aucun' }, ...tds.map((t) => ({ value: t.id, label: t.name }))]} />
          </Field>
        ) : (
          <Field label="Effectif">
            <input type="number" min="0" className={inputClass(false)} value={g.size ?? ''} onChange={(e) => setG({ ...g, size: e.target.value === '' ? null : Number(e.target.value) })} />
          </Field>
        )}
        <Button type="submit" disabled={!g.name.trim()}>Ajouter en {semester}</Button>
      </form>
    </Card>
  );
}

/** Crée d'un coup N TD (TD1…TDn) et leurs TP (TP1A, TP1B…) ; les noms déjà pris sont ignorés. */
function Generate({ data, semester, run, onDone }) {
  const [p, setP] = useState({ prefix: 'TD', count: 5, tpPerTd: 2, size: 28, parcours: null });
  const generate = () => api('POST', '/api/admin/groups/generate', { ...p, semester, size: p.size || null });
  return (
    <Card className="space-y-3 p-4">
      <div className="grid gap-3 sm:grid-cols-5">
        <Field label="Préfixe des TD"><input className={inputClass(false)} value={p.prefix} onChange={(e) => setP({ ...p, prefix: e.target.value })} /></Field>
        <Field label="Nombre de TD"><input type="number" min="1" max="20" className={inputClass(false)} value={p.count} onChange={(e) => setP({ ...p, count: Number(e.target.value) })} /></Field>
        <Field label="TP par TD"><Select value={p.tpPerTd} onChange={(v) => setP({ ...p, tpPerTd: v })} options={[0, 1, 2, 3].map((n) => ({ value: n, label: String(n) }))} /></Field>
        <Field label="Effectif par TD"><input type="number" min="0" className={inputClass(false)} value={p.size ?? ''} onChange={(e) => setP({ ...p, size: Number(e.target.value) })} /></Field>
        <Field label="Parcours">
          <Select value={p.parcours} onChange={(v) => setP({ ...p, parcours: v })} options={[{ value: null, label: 'Tronc commun' }, ...Object.keys(data.parcours).map((x) => ({ value: x, label: x }))]} />
        </Field>
      </div>
      <p className="text-sm text-slate-500">
        Créera {p.prefix}1 à {p.prefix}{p.count}{p.tpPerTd ? `, chacun avec ${p.tpPerTd} TP (${p.prefix.replace(/^TD/i, 'TP')}1A…)` : ''} en {semester}. Les noms déjà utilisés sont ignorés.
      </p>
      <Button disabled={!p.prefix.trim() || !(p.count > 0)}
        onClick={() => run(generate, (r) => `${r.created.length} groupe(s) créé(s).${r.skipped.length ? ` Déjà existants, ignorés : ${r.skipped.join(', ')}.` : ''}`).then(onDone)}>
        Générer
      </Button>
    </Card>
  );
}
