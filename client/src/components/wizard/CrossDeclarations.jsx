/**
 * Croisement des déclarations d'une ressource (équipe programme) : les fiches de tous les enseignants qui ont
 * déclaré cette ressource, côte à côte, avec un bilan — heures déclarées par rapport au programme, groupes pris
 * par plusieurs enseignants ou par personne, affectations du tableau de répartition.
 */
import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../api.js';
import { EVALUATION_KINDS, RHYTHMS, ROOM_NEEDS, fmtH, formatWeeks, groupCount, scheduleToText } from '@shared/schemas.js';

const STATE = { submitted: 'Fiche reçue', draft: 'Brouillon', not_started: 'Pas de fiche' };

export default function CrossDeclarations({ courseId, currentTeacherId, config, onOpenFiche }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    api('GET', `/api/admin/declarations?courseId=${courseId}`).then(setData).catch((e) => setError(errorMessage(e)));
  }, [courseId]);
  if (error) return <p className="text-sm text-red-700">{error}</p>;
  if (!data) return <p className="text-sm text-slate-500">Chargement des déclarations…</p>;

  const cols = [...data.teachers].sort((x, y) => Number(y.teacherId === currentTeacherId) - Number(x.teacherId === currentTeacherId));
  const ivOf = (t, type) => t.wish?.interventions.find((iv) => iv.type === type);
  const types = ['CM', 'TD', 'TP'].filter((type) => cols.some((t) => ivOf(t, type)) || (type === 'CM' ? data.course.pnCm : type === 'TD' ? data.course.pnTd : data.course.pnTp));
  const pnOf = (type) => ({ CM: data.course.pnCm, TD: data.course.pnTd, TP: data.course.pnTp })[type] || 0;

  // Bilan par type : CM = heures déclarées en tout ; TD / TP = qui prend chaque groupe, et combien d'heures
  const summary = types.map((type) => {
    if (type === 'CM') {
      const who = cols.filter((t) => ivOf(t, 'CM'));
      const h = who.reduce((s, t) => s + (ivOf(t, 'CM').hoursPerGroup || 0), 0);
      return { type, h, pn: pnOf('CM'), who };
    }
    const groups = data.groups[type] || [];
    const byGroup = groups.map((g) => {
      const who = cols.filter((t) => ivOf(t, type)?.groups.includes(g));
      return { g, who, h: who.reduce((s, t) => s + (ivOf(t, type).hoursPerGroup || 0), 0) };
    });
    const anyGroups = cols.filter((t) => ivOf(t, type) && !ivOf(t, type).groups.length).map((t) => ({ t, n: groupCount(ivOf(t, type)) }));
    return { type, pn: pnOf(type), byGroup, anyGroups };
  });

  const ivText = (iv) => {
    if (!iv) return <span className="text-slate-400">—</span>;
    return (
      <div className="space-y-0.5">
        {iv.type !== 'CM' && <div className="font-semibold">{iv.groups.length ? iv.groups.join(', ') : `${groupCount(iv)} groupe(s) au choix`}</div>}
        <div>{fmtH(iv.hoursPerGroup)}{iv.type !== 'CM' ? ' par groupe' : ''} · séances de {fmtH(iv.sessionLength)}</div>
        <div className="text-slate-600">{iv.rhythm === 'custom' ? `Personnalisé : ${scheduleToText(iv.schedule)}` : `${RHYTHMS[iv.rhythm]} · ${iv.anyWeeks ? 'semaines indifférentes' : formatWeeks(iv.weeks, config)}`}</div>
      </div>
    );
  };
  const rows = [
    ['Fiche', (t) => <span className={t.state === 'submitted' ? 'text-emerald-700' : t.state === 'draft' ? 'text-amber-700' : 'text-slate-500'}>{STATE[t.state] || t.state}</span>],
    ...types.map((type) => [type, (t) => ivText(ivOf(t, type))]),
    ['Évaluation', (t) => (t.wish && t.wish.evaluation.kind !== 'none' ? `${EVALUATION_KINDS[t.wish.evaluation.kind]}${t.wish.evaluation.duration ? `, ${fmtH(t.wish.evaluation.duration)}` : ''}${t.wish.evaluation.weeks.length ? `, ${formatWeeks(t.wish.evaluation.weeks, config)}` : ''}` : '—')],
    ['Salles', (t) => (t.wish?.rooms.length ? t.wish.rooms.map((k) => ROOM_NEEDS[k]).join(', ') : '—')],
    ['Co-intervenants', (t) => {
      const named = (t.wish?.coTeacherIds || []).map((id) => data.teachers.find((x) => x.teacherId === id)?.name || cols.find((x) => x.teacherId === id)?.name).filter(Boolean);
      const txt = [...named, t.wish?.coTeachers, t.wish?.coAny && 'indifférent (à définir)'].filter(Boolean).join(', ');
      return <>{txt || '—'}{t.citedBy.length ? <div className="text-[12px] text-slate-500">cité(e) par {t.citedBy.join(', ')}</div> : null}</>;
    }],
    ['Après', (t) => (t.wish?.afterCourseId ? `${t.wish.afterSessions || 1} séance(s) de ${t.wish.afterCode || `#${t.wish.afterCourseId}`}${t.wish.afterType ? ` ${t.wish.afterType}` : ''}` : '—')],
    ['En même temps que', (t) => [t.wish?.parallelWith && `${t.wish.parallelCode || ''} ${t.wish.parallelWith.type}${t.wish.parallelWith.group ? ` ${t.wish.parallelWith.group}` : ''}`, t.wish?.parallel].filter(Boolean).join(' — ') || '—'],
    ['Remarque', (t) => t.wish?.note || '—'],
    ['Répartition', (t) => (t.assigned.length ? t.assigned.map((a) => `${a.type}${a.group ? ` ${a.group}` : ''} ${fmtH(a.hours)}`).join(' · ') : '—')],
  ];

  return (
    <div className="space-y-3">
      <div className="space-y-1.5 rounded-lg bg-slate-50 p-3 text-[13px]">
        <p className="font-semibold">Bilan {data.course.code} — {data.course.title}</p>
        {summary.map((s) => (
          <div key={s.type} className="flex flex-wrap items-center gap-1.5">
            <span className="w-8 font-semibold">{s.type}</span>
            {s.type === 'CM' ? (
              <span className={s.pn && Math.abs(s.h - s.pn) > 0.01 ? 'text-amber-800' : 'text-slate-700'}>
                {fmtH(s.h)} déclarées{s.pn ? ` pour ${fmtH(s.pn)} au programme` : ''}{s.who.length > 1 ? ` (${s.who.map((t) => t.name).join(' + ')})` : ''}{!s.who.length ? ' — personne' : ''}
              </span>
            ) : (
              <>
                {s.byGroup.map(({ g, who, h }) => (
                  <span key={g} title={who.map((t) => t.name).join(', ') || 'Personne'}
                    className={`rounded-full px-2 py-0.5 ${!who.length ? 'bg-white text-slate-500 ring-1 ring-slate-200' : s.pn && Math.abs(h - s.pn) > 0.01 ? 'bg-amber-100 text-amber-900' : 'bg-emerald-100 text-emerald-900'}`}>
                    {g} : {who.length ? `${who.map((t) => t.name.split(' ')[0]).join(' + ')} · ${fmtH(h)}` : 'personne'}
                  </span>
                ))}
                {s.anyGroups.map(({ t, n }) => <span key={t.teacherId} className="rounded-full bg-blue-50 px-2 py-0.5 text-blue-900">{t.name.split(' ')[0]} : {n} groupe(s) au choix</span>)}
                {s.pn ? <span className="text-slate-500">· programme {fmtH(s.pn)} par groupe</span> : null}
              </>
            )}
          </div>
        ))}
        <p className="text-[12px] text-slate-500">Vert : le groupe a ses heures. Orange : plus ou moins que le programme (plusieurs intervenants, ou heures manquantes). Blanc : personne ne l’a déclaré.</p>
      </div>
      {cols.length === 0 ? <p className="text-sm text-slate-500">Personne n’a encore déclaré cette ressource.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-[13px]">
            <thead>
              <tr>
                <th className="w-28" />
                {cols.map((t) => (
                  <th key={t.teacherId} className={`border-b border-slate-200 px-2 py-1.5 text-left align-bottom ${t.teacherId === currentTeacherId ? 'bg-blue-50' : ''}`}>
                    {t.teacherId === currentTeacherId ? <span className="font-semibold">{t.name} <span className="font-normal text-slate-500">(cette fiche)</span></span>
                      : <button type="button" className="font-semibold text-blue-900 hover:underline" onClick={() => onOpenFiche(t.teacherId)} title="Ouvrir sa fiche de vœux">{t.name} ↗</button>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, cell]) => (
                <tr key={label} className="align-top">
                  <th className="border-b border-slate-100 py-1.5 pr-2 text-left font-semibold text-slate-600">{label}</th>
                  {cols.map((t) => <td key={t.teacherId} className={`border-b border-slate-100 px-2 py-1.5 ${t.teacherId === currentTeacherId ? 'bg-blue-50/60' : ''}`}>{cell(t)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
