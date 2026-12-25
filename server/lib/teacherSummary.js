/**
 * Résumé par enseignant : liste détaillée de ses séances (date, horaire, enseignement, groupe, salle),
 * le total par enseignement comparé à la répartition, et le total général.
 * Page imprimable (une page par enseignant, A4 portrait) et classeur Excel.
 */
import ExcelJS from 'exceljs';
import { db } from '../db/connection.js';
import * as P from './planner.js';

const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (m) => `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
const fmtH = (h) => {
  const r = Math.round(h * 100) / 100;
  const whole = Math.floor(r);
  const min = Math.round((r - whole) * 60);
  return min ? `${whole}h${String(min).padStart(2, '0')}` : `${whole}h`;
};
const frDate = (iso) => iso.split('-').reverse().join('/');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** teacherId null : tous les enseignants qui ont au moins une affectation. */
export function summaryData(campaignId, teacherId = null, { weeks = null } = {}) {
  const ctx = P.loadContext(campaignId);
  const byId = new Map(ctx.assignments.map((a) => [a.id, a]));
  const weekBy = new Map((ctx.cfg.weeks || []).map((w) => [w.week, w]));
  const dayIdx = new Map(ctx.cfg.days.map((d, i) => [d.key, i]));
  const dayLabel = new Map(ctx.cfg.days.map((d) => [d.key, d.label]));
  // weeks : seulement ces semaines (sélection de semaines dans l'emploi du temps)
  const weekSet = weeks?.length ? new Set(weeks) : null;
  const placements = db.prepare('SELECT * FROM placements WHERE campaign_id = ?').all(campaignId).filter((p) => !weekSet || weekSet.has(p.week));
  const ids = teacherId ? [Number(teacherId)] : [...new Set(ctx.assignments.map((a) => a.teacherId))];
  const teachers = [];
  for (const id of ids) {
    const t = ctx.teachers.get(id);
    if (!t) continue;
    const mine = ctx.assignments.filter((a) => a.teacherId === id);
    // ses séances, et les séances communes d'un coordinateur où il est co-intervenant
    const rows = placements.filter((p) => byId.get(p.assignment_id) && (byId.get(p.assignment_id).teacherId === id || P.coOf(p).includes(id))).map((p) => {
      const a = byId.get(p.assignment_id);
      const d = P.describeSession(ctx, a, p);
      const w = weekBy.get(p.week);
      const start = toMin(p.slot.slice(0, 5));
      const end = toMin(p.slot.slice(6));
      return {
        date: w ? P.dateOf(w.monday, dayIdx.get(p.day) || 0) : '', week: p.week, day: dayLabel.get(p.day) || p.day,
        start, end, hours: (end - start) / 60, code: d.code, title: d.title, type: d.type, group: d.group.startsWith(d.semester) ? d.group : `${d.semester} · ${d.group}`,
        room: P.isOnline(ctx, a) ? 'En ligne' : p.room || '', eval: p.kind === 'eval',
        with: a.teacherId === id ? d.co.map((x) => x.name).join(', ') : [P.describe(ctx, a).teacher, ...d.co.filter((x) => x.id !== id).map((x) => x.name)].join(', '),
      };
    }).sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.start - y.start));
    // totaux par enseignement (hors évaluations, comme le service)
    const byCourse = new Map();
    for (const a of mine) {
      const d = P.describe(ctx, a);
      const k = `${d.code}|${a.type}`;
      const cur = byCourse.get(k) || { code: d.code, title: d.title, type: a.type, groups: [], planned: 0, placed: 0, sessions: 0 };
      cur.planned += Number(a.hours) || 0;
      cur.groups.push(d.group.startsWith(d.semester) ? d.group : `${d.semester} · ${d.group}`);
      byCourse.set(k, cur);
    }
    for (const r of rows) {
      if (r.eval) continue;
      const cur = byCourse.get(`${r.code}|${r.type}`);
      if (cur) { cur.placed += r.hours; cur.sessions += 1; }
    }
    const courses = [...byCourse.values()].sort((x, y) => x.code.localeCompare(y.code) || x.type.localeCompare(y.type));
    teachers.push({
      id, name: `${t.last_name} ${t.first_name}`, email: t.email,
      rows, courses,
      planned: courses.reduce((h, c) => h + c.planned, 0),
      placed: rows.filter((r) => !r.eval).reduce((h, r) => h + r.hours, 0),
      evals: rows.filter((r) => r.eval).length,
      days: new Set(rows.map((r) => r.date)).size,
    });
  }
  teachers.sort((x, y) => x.name.localeCompare(y.name));
  const sel = weekSet ? (ctx.cfg.weeks || []).filter((w) => weekSet.has(w.week)) : [];
  const period = sel.length ? `${sel.length > 1 ? 'Semaines' : 'Semaine'} ${sel.map((w) => w.week).join(', ')} (du ${frDate(sel[0].monday)} au ${frDate(P.dateOf(sel.at(-1).monday, 5))})` : '';
  return { campaign: ctx.campaign.label, teachers, period };
}

export function summaryHtml(data) {
  const pages = data.teachers.map((t) => {
    const courseRows = t.courses.map((c) => `<tr><td><b>${esc(c.code)}</b> ${esc(c.title)}</td><td>${esc(c.type)}</td><td>${esc([...new Set(c.groups)].join(', '))}</td>
      <td class="n">${c.sessions}</td><td class="n">${fmtH(c.placed)}</td><td class="n">${fmtH(c.planned)}</td>
      <td class="n ${Math.abs(c.placed - c.planned) > 0.01 ? 'warn' : 'ok'}">${c.placed - c.planned > 0.01 ? '+' : ''}${Math.abs(c.placed - c.planned) > 0.01 ? fmtH(c.placed - c.planned).replace('-', '−') : '✓'}</td></tr>`).join('');
    let lastWeek = null;
    const list = t.rows.map((r) => {
      const sep = r.week !== lastWeek ? `<tr class="wk"><td colspan="7">Semaine ${r.week}</td></tr>` : '';
      lastWeek = r.week;
      return `${sep}<tr${r.eval ? ' class="ev"' : ''}><td>${esc(r.day)} ${frDate(r.date)}</td><td class="n">${hhmm(r.start)}–${hhmm(r.end)}</td><td class="n">${fmtH(r.hours)}</td>
        <td><b>${esc(r.code)}</b> ${esc(r.title)}${r.with ? ` <span class="muted">· avec ${esc(r.with)}</span>` : ''}</td><td>${r.eval ? 'Évaluation' : esc(r.type)}</td><td>${esc(r.group)}</td><td>${esc(r.room) || '<span class="muted">—</span>'}</td></tr>`;
    }).join('');
    return `<section class="page">
  <header><h1>${esc(t.name)}</h1><p>${esc(data.campaign)} · ${esc(t.email || '')}${data.period ? ` · <b>${esc(data.period)}</b>` : ''}</p></header>
  <div class="kpi"><div><b>${fmtH(t.placed)}</b> placées</div><div><b>${fmtH(t.planned)}</b> prévues (répartition)</div><div><b>${t.rows.filter((r) => !r.eval).length}</b> séances</div><div><b>${t.days}</b> jours de présence</div>${t.evals ? `<div><b>${t.evals}</b> évaluation(s)</div>` : ''}</div>
  <h2>Par enseignement${data.period ? ' <span class="muted">(placé sur ces semaines, prévu sur le semestre)</span>' : ''}</h2>
  <table><thead><tr><th>Enseignement</th><th>Type</th><th>Groupes</th><th class="n">Séances</th><th class="n">Placé</th><th class="n">Prévu</th><th class="n">Écart</th></tr></thead><tbody>${courseRows || '<tr><td colspan="7" class="muted">Aucune affectation.</td></tr>'}</tbody></table>
  <h2>Toutes les séances</h2>
  <table class="list"><thead><tr><th>Date</th><th class="n">Horaire</th><th class="n">Durée</th><th>Enseignement</th><th>Type</th><th>Groupe</th><th>Salle</th></tr></thead><tbody>${list || '<tr><td colspan="7" class="muted">Aucune séance placée.</td></tr>'}</tbody></table>
</section>`;
  }).join('\n');
  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><title>${esc(data.teachers.length === 1 ? `Résumé — ${data.teachers[0].name}` : 'Résumé par enseignant')}</title>
<style>
@page { size: A4 portrait; margin: 10mm; }
* { box-sizing: border-box; }
body { font: 11.5px/1.35 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 0; background: #f1f5f9; }
.bar { position: sticky; top: 0; display: flex; gap: 12px; align-items: center; padding: 10px 16px; background: #0b3d7a; color: #fff; }
.bar button { font: inherit; font-size: 14px; font-weight: 600; padding: 6px 14px; border-radius: 8px; border: 0; background: #fff; color: #0b3d7a; cursor: pointer; }
.page { background: #fff; max-width: 820px; margin: 16px auto; padding: 18px 22px; page-break-after: always; break-after: page; }
.page:last-child { page-break-after: auto; break-after: auto; }
header { border-bottom: 2px solid #0b3d7a; margin-bottom: 8px; display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
h1 { font-size: 18px; margin: 0 0 4px; color: #0b3d7a; } header p { margin: 0; color: #475569; }
h2 { font-size: 13px; margin: 14px 0 4px; color: #0b3d7a; }
.kpi { display: flex; flex-wrap: wrap; gap: 8px; } .kpi div { background: #eef4ff; border-radius: 8px; padding: 6px 10px; }
table { width: 100%; border-collapse: collapse; } th { text-align: left; font-size: 10.5px; text-transform: uppercase; color: #64748b; border-bottom: 1px solid #cbd5e1; padding: 4px 6px; }
td { padding: 3px 6px; border-bottom: 1px solid #eef2f7; vertical-align: top; } .n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
tr.wk td { background: #f1f5f9; font-weight: 700; color: #334155; padding-top: 5px; } tr.ev td { color: #6b21a8; }
.warn { color: #b45309; font-weight: 700; } .ok { color: #15803d; } .muted { color: #94a3b8; }
@media print { body { background: #fff; } .bar { display: none; } .page { margin: 0; padding: 0; max-width: none; } tr { break-inside: avoid; } }
</style></head><body>
<div class="bar"><button id="print" type="button">Imprimer / enregistrer en PDF</button><p>${data.teachers.length} enseignant(s) · une page par enseignant</p></div>
${pages || '<section class="page"><p>Aucun enseignant.</p></section>'}
<script src="/api/admin/planning/print.js"></script>
</body></html>`;
}

export async function summaryXlsx(data) {
  const wb = new ExcelJS.Workbook();
  const all = wb.addWorksheet('Toutes les séances', { views: [{ state: 'frozen', ySplit: 1 }] });
  all.columns = [
    { header: 'Enseignant', key: 'teacher', width: 26 }, { header: 'Semaine', key: 'week', width: 9 }, { header: 'Date', key: 'date', width: 12 },
    { header: 'Jour', key: 'day', width: 10 }, { header: 'Début', key: 'start', width: 8 }, { header: 'Fin', key: 'end', width: 8 },
    { header: 'Durée (h)', key: 'hours', width: 9 }, { header: 'Code', key: 'code', width: 14 }, { header: 'Enseignement', key: 'title', width: 40 },
    { header: 'Type', key: 'type', width: 8 }, { header: 'Groupe', key: 'group', width: 16 }, { header: 'Salle', key: 'room', width: 14 }, { header: 'Nature', key: 'nature', width: 12 },
  ];
  const recap = wb.addWorksheet('Récapitulatif', { views: [{ state: 'frozen', ySplit: 1 }] });
  recap.columns = [
    { header: 'Enseignant', key: 'teacher', width: 26 }, { header: 'Code', key: 'code', width: 14 }, { header: 'Enseignement', key: 'title', width: 40 },
    { header: 'Type', key: 'type', width: 8 }, { header: 'Groupes', key: 'groups', width: 22 }, { header: 'Séances', key: 'sessions', width: 9 },
    { header: 'Heures placées', key: 'placed', width: 14 }, { header: 'Heures prévues', key: 'planned', width: 14 }, { header: 'Écart', key: 'gap', width: 9 },
  ];
  for (const t of data.teachers) {
    for (const r of t.rows) {
      all.addRow({ teacher: t.name, week: r.week, date: frDate(r.date), day: r.day, start: hhmm(r.start), end: hhmm(r.end), hours: Math.round(r.hours * 100) / 100,
        code: r.code, title: r.with ? `${r.title} (avec ${r.with})` : r.title, type: r.type, group: r.group, room: r.room, nature: r.eval ? 'Évaluation' : 'Cours' });
    }
    for (const c of t.courses) {
      recap.addRow({ teacher: t.name, code: c.code, title: c.title, type: c.type, groups: [...new Set(c.groups)].join(', '), sessions: c.sessions,
        placed: Math.round(c.placed * 100) / 100, planned: Math.round(c.planned * 100) / 100, gap: Math.round((c.placed - c.planned) * 100) / 100 });
    }
    const tot = recap.addRow({ teacher: `Total ${t.name}`, placed: Math.round(t.placed * 100) / 100, planned: Math.round(t.planned * 100) / 100, gap: Math.round((t.placed - t.planned) * 100) / 100 });
    tot.font = { bold: true };
  }
  for (const ws of [all, recap]) {
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B3D7A' } };
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
  }
  return wb.xlsx.writeBuffer();
}
