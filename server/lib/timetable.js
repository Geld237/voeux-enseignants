/**
 * Emploi du temps de toutes les semaines, pour l'impression (page HTML, une semaine par page) et l'export Excel
 * (une feuille par semaine + la liste de toutes les séances).
 *
 * Portée : un niveau (toute la promotion), un groupe (ses TD/TP, les CM de la promotion), un enseignant ou une salle.
 */
import ExcelJS from 'exceljs';
import { db } from '../db/connection.js';
import * as P from './planner.js';
import { weekOutside } from '../../shared/levels.js';

const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (m) => `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const frDay = (iso) => { const [, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]}`; };
const frYear = (iso) => iso.slice(0, 4);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Sessions et semaines à afficher. Renvoie null si la portée est inconnue. */
export function timetableData(campaignId, { level = null, group = null, teacherId = null, room = null, weeks = null, levels = null } = {}) {
  const ctx = P.loadContext(campaignId);
  const { cfg } = ctx;
  const lvl = level ? ctx.levels.find((l) => l.level === level) : null;
  if (level && !lvl) return null;
  const byId = new Map(ctx.assignments.map((a) => [a.id, a]));
  let keep = () => true;
  let title = 'Emploi du temps';
  let levelsShown = ctx.levels;
  if (teacherId) {
    const t = ctx.teachers.get(teacherId);
    if (!t) return null;
    title = `${t.last_name.toLocaleUpperCase('fr-FR')} ${t.first_name}`;
    // ses séances (tous niveaux, ou ceux choisis) et les séances communes où il est co-intervenant
    const lv = levels?.length ? new Set(ctx.levels.filter((l) => levels.includes(l.level)).map((l) => l.key)) : null;
    if (lv) { levelsShown = ctx.levels.filter((l) => lv.has(l.key)); title += ` — ${levelsShown.map((l) => l.level).join(', ')}`; }
    keep = (a, p) => (a.teacherId === teacherId || P.coOf(p).includes(teacherId)) && (!lv || lv.has(ctx.courses.get(a.courseId)?.semester));
  } else if (room) {
    if (!ctx.rooms.some((r) => r.name === room)) return null;
    title = `Salle ${room}`;
    keep = (a, p) => p.room === room;
  } else if (lvl) {
    levelsShown = [lvl];
    const inLevel = (a) => ctx.courses.get(a.courseId)?.semester === lvl.key;
    if (group) {
      // un groupe, ou plusieurs (onglet parcours / langues : « TD1,TD2 »)
      const names = group.split(',').map((x) => x.trim()).filter(Boolean);
      const gs = names.map((n) => ctx.groups.find((x) => x.semester === lvl.key && x.name === n)).filter(Boolean);
      title = `${lvl.key} · ${names.length > 3 ? `${names.slice(0, 3).join(', ')}…` : names.join(', ')}`;
      if (!gs.length) {
        // groupe absent de l'onglet Groupes : ses seules séances
        keep = (a) => inLevel(a) && names.includes(a.groupName);
      } else {
        // le(s) groupe(s) et tout ce qui partage leur public (CM de la promotion, TD parent, TP enfants)
        const mine = new Set(gs.flatMap((g) => P.audienceAtoms({ type: g.type, groupName: g.name }, { semester: lvl.key, parcours: g.parcours || null }, ctx.groups)));
        const par = new Set(gs.map((g) => g.parcours || ''));
        const onePar = par.size === 1 ? [...par][0] : '';
        keep = (a) => {
          if (!inLevel(a)) return false;
          const course = ctx.courses.get(a.courseId);
          if (course.parcours && onePar && course.parcours !== onePar) return false;
          return P.audienceAtoms(a, course, ctx.groups).some((x) => mine.has(x) && !x.endsWith(':*'))
            || !a.groupName;
        };
      }
    } else {
      title = `${lvl.level} · ${lvl.key} — toute la promotion`;
      keep = inLevel;
    }
  }
  const placements = db.prepare('SELECT * FROM placements WHERE campaign_id = ? ORDER BY week, day, slot').all(campaignId)
    .filter((p) => byId.has(p.assignment_id) && keep(byId.get(p.assignment_id), p) && (!weeks?.length || weeks.includes(p.week)));
  const dayIdx = new Map(cfg.days.map((d, i) => [d.key, i]));
  // Semaines : toutes celles du calendrier dans la période du niveau (ou de l'un des niveaux), vacances comprises.
  const inRange = (w) => levelsShown.some((l) => !weekOutside(w.monday, { ...l, stage: null }, { forEval: true }));
  const weekList = cfg.weeks.filter((w) => (weeks?.length ? weeks.includes(w.week) : inRange(w) || placements.some((p) => p.week === w.week))).map((w) => {
    const days = cfg.days.map((d) => {
      const date = P.dateOf(w.monday, dayIdx.get(d.key));
      const off = (cfg.publicHolidays || []).find((h) => date >= h.date && date <= (h.to || h.date)
        && (!h.levels?.length || levelsShown.length > 1 || h.levels.includes(levelsShown[0]?.level)));
      const sessions = placements.filter((p) => p.week === w.week && p.day === d.key).map((p) => {
        const info = P.describeSession(ctx, byId.get(p.assignment_id), p);
        return { ...info, start: toMin(p.slot.slice(0, 5)), end: toMin(p.slot.slice(6, 11)), room: p.room, kind: p.kind || null, locked: Boolean(p.locked) };
      }).sort((a, b) => a.start - b.start || a.end - b.end);
      return { key: d.key, label: d.label, date, off: off ? off.label || 'Jour férié' : null, sessions };
    });
    // période de stage d'un niveau affiché seul
    const st = levelsShown.length === 1 ? levelsShown[0].stage : null;
    const stage = st?.start && st.start <= P.dateOf(w.monday, 4) && (!st.end || st.end >= w.monday);
    return { week: w.week, monday: w.monday, kind: w.kind, label: w.label || '', stage: Boolean(stage), days };
  });
  const { first, last } = P.dayWindow(cfg);
  const all = weekList.flatMap((w) => w.days.flatMap((d) => d.sessions));
  const top = Math.min(first, ...all.map((s) => s.start));
  const bottom = Math.max(last, ...all.map((s) => s.end));
  return { title, program: cfg.program || '', campaign: ctx.campaign.label, weeks: weekList, top, bottom, count: all.length };
}

/** Colonnes côte à côte pour les séances qui se chevauchent dans une journée. */
function lanes(sessions) {
  const out = new Map();
  let cluster = [];
  let clusterEnd = -1;
  const flush = () => {
    const ends = [];
    for (const s of cluster) {
      let i = ends.findIndex((e) => e <= s.start);
      if (i === -1) { i = ends.length; ends.push(0); }
      ends[i] = s.end;
      out.set(s, i);
    }
    for (const s of cluster) out.set(s, { lane: out.get(s), lanes: ends.length });
    cluster = [];
  };
  for (const s of sessions) {
    if (s.start >= clusterEnd && cluster.length) flush();
    cluster.push(s);
    clusterEnd = Math.max(clusterEnd, s.end);
    if (cluster.length === 1) clusterEnd = s.end;
  }
  if (cluster.length) flush();
  return out;
}

const COLORS = { CM: ['#e8f1ff', '#0a66d6'], TD: ['#e7f6ec', '#1f9d55'], TP: ['#fff2e0', '#d97706'], EVAL: ['#f3e8ff', '#7e22ce'] };
const colorOf = (s) => (s.kind === 'eval' ? COLORS.EVAL : COLORS[s.type] || COLORS.TD);

function weekTitle(w) {
  const fri = P.dateOf(w.monday, 4);
  return `Semaine ${w.week} — du lundi ${frDay(w.monday)} au vendredi ${frDay(fri)} ${frYear(fri)}`;
}

/** Page HTML imprimable : une semaine par page (A4 paysage). */
export function timetableHtml(data, { scope = '' } = {}) {
  const PX = 0.95; // pixels par minute
  const height = (data.bottom - data.top) * PX;
  const hours = [];
  for (let m = Math.ceil(data.top / 60) * 60; m <= data.bottom; m += 60) hours.push(m);
  const pages = data.weeks.map((w) => {
    const head = `<header><h2>${esc(weekTitle(w))}</h2><p>${esc(data.title)}${w.label ? ` · ${esc(w.label)}` : ''}</p></header>`;
    if (w.kind === 'holiday' && !w.days.some((d) => d.sessions.length)) {
      return `<section class="week holiday">${head}<div class="banner">${esc(w.label || 'Vacances')}</div></section>`;
    }
    if (w.stage && !w.days.some((d) => d.sessions.length)) {
      return `<section class="week holiday">${head}<div class="banner">Période de stage</div></section>`;
    }
    const cols = w.days.map((d) => {
      const lay = lanes(d.sessions);
      const blocks = d.sessions.map((s) => {
        const { lane, lanes: n } = lay.get(s);
        const [bg, border] = colorOf(s);
        const h = (s.end - s.start) * PX;
        const lines = [
          `<b>${esc(s.code)} ${s.kind === 'eval' ? 'Éval.' : esc(s.type)}</b> ${esc(s.group)}`,
          `${hhmm(s.start)}–${hhmm(s.end)}${s.room ? ` · ${esc(s.room)}` : ''}`,
          `<span class="t">${esc(s.title || '')}</span>`,
          esc(s.teacher),
        ];
        return `<div class="s" style="top:${(s.start - data.top) * PX}px;height:${h - 2}px;left:calc(${(lane / n) * 100}% + 1px);width:calc(${100 / n}% - 2px);background:${bg};border-left-color:${border}">${lines.join('<br>')}</div>`;
      }).join('');
      const off = d.off ? `<div class="off">${esc(d.off)}</div>` : '';
      return `<div class="day"><div class="dh">${esc(d.label)} ${esc(frDay(d.date))}</div><div class="dc" style="height:${height}px">${hours.map((m) => `<i style="top:${(m - data.top) * PX}px"></i>`).join('')}${off}${blocks}</div></div>`;
    }).join('');
    const axis = `<div class="axis"><div class="dh">&nbsp;</div><div class="dc" style="height:${height}px">${hours.map((m) => `<span style="top:${(m - data.top) * PX}px">${hhmm(m).replace('h00', 'h')}</span>`).join('')}</div></div>`;
    const empty = w.days.every((d) => !d.sessions.length) ? '<p class="empty">Aucune séance placée cette semaine.</p>' : '';
    return `<section class="week">${head}${empty}<div class="grid">${axis}${cols}</div></section>`;
  }).join('\n');
  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><title>${esc(`Emploi du temps — ${data.title}`)}</title>
<style>
@page { size: A4 landscape; margin: 8mm; }
* { box-sizing: border-box; }
body { font: 11px/1.25 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 0; background: #f1f5f9; }
.bar { position: sticky; top: 0; z-index: 5; display: flex; gap: 12px; align-items: center; padding: 10px 16px; background: #0b3d7a; color: #fff; }
.bar button { font: inherit; font-size: 14px; font-weight: 600; padding: 6px 14px; border-radius: 8px; border: 0; background: #fff; color: #0b3d7a; cursor: pointer; }
.bar p { margin: 0; font-size: 13px; }
.week { background: #fff; margin: 16px auto; padding: 10px 12px; max-width: 1120px; page-break-after: always; break-after: page; }
.week:last-child { page-break-after: auto; break-after: auto; }
header { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; border-bottom: 2px solid #0b3d7a; margin-bottom: 6px; }
h2 { font-size: 15px; margin: 0 0 4px; color: #0b3d7a; }
header p { margin: 0; color: #475569; font-size: 12px; text-align: right; }
.grid { display: grid; grid-template-columns: 38px repeat(${Math.max(1, data.weeks[0]?.days.length || 5)}, 1fr); }
.dh { text-align: center; font-weight: 600; font-size: 12px; padding: 2px 0 4px; }
.dc { position: relative; border-left: 1px solid #e2e8f0; }
.dc i { position: absolute; left: 0; right: 0; border-top: 1px solid #e2e8f0; }
.axis .dc { border: 0; }
.axis span { position: absolute; right: 4px; transform: translateY(-50%); color: #64748b; font-size: 10px; }
.s { position: absolute; overflow: hidden; border-left: 3px solid; border-radius: 3px; padding: 1px 3px; font-size: 9.5px; line-height: 1.2; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.s .t { color: #334155; }
.off { position: absolute; inset: 0; background: repeating-linear-gradient(45deg, #f1f5f9 0 6px, #fff 6px 12px); display: flex; align-items: flex-start; justify-content: center; padding-top: 30px; font-weight: 600; color: #475569; text-align: center; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.banner { padding: 60px 0; text-align: center; font-size: 18px; color: #475569; background: #f8fafc; }
.holiday { min-height: 0; }
.empty { color: #64748b; margin: 4px 0; }
@media print { body { background: #fff; } .bar { display: none; } .week { margin: 0; padding: 0; max-width: none; } }
</style></head><body>
<div class="bar"><button type="button" id="print">Imprimer / Enregistrer en PDF</button><p>${esc(data.title)} · ${data.weeks.length} semaine(s) · ${data.count} séance(s)${scope ? ` · ${esc(scope)}` : ''} — une semaine par page (A4 paysage).</p></div>
${pages || '<section class="week"><p class="empty">Aucune semaine à afficher.</p></section>'}
<script src="/api/admin/planning/print.js"></script>
</body></html>`;
}

/** Classeur Excel : une feuille « Séances » (liste) + une feuille par semaine (grille au quart d'heure). */
export async function timetableXlsx(data) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Vœux enseignants';
  const list = wb.addWorksheet('Séances', { views: [{ state: 'frozen', ySplit: 1 }] });
  list.columns = [
    { header: 'Semaine', width: 9 }, { header: 'Date', width: 12 }, { header: 'Jour', width: 10 }, { header: 'Début', width: 7 }, { header: 'Fin', width: 7 },
    { header: 'Code', width: 10 }, { header: 'Intitulé', width: 40 }, { header: 'Type', width: 6 }, { header: 'Groupe', width: 12 },
    { header: 'Enseignant', width: 24 }, { header: 'Salle', width: 9 }, { header: 'Nature', width: 11 },
  ];
  list.getRow(1).font = { bold: true };
  for (const w of data.weeks) for (const d of w.days) for (const s of d.sessions) {
    list.addRow([w.week, d.date.split('-').reverse().join('/'), d.label, hhmm(s.start), hhmm(s.end), s.code, s.title, s.type, s.group, s.teacher, s.room || '', s.kind === 'eval' ? 'Évaluation' : 'Cours']);
  }
  list.autoFilter = { from: 'A1', to: 'L1' };

  const STEP = P.STEP;
  for (const w of data.weeks) {
    const ws = wb.addWorksheet(`S${w.week}`, {
      pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 1, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } },
    });
    const lay = w.days.map((d) => lanes(d.sessions));
    const widths = w.days.map((d, i) => Math.max(1, ...d.sessions.map((s) => lay[i].get(s).lanes)));
    const total = 1 + widths.reduce((a, b) => a + b, 0);
    ws.getColumn(1).width = 7;
    let col = 2;
    const startCol = w.days.map((_, i) => { const c = col; col += widths[i]; return c; });
    w.days.forEach((d, i) => { for (let k = 0; k < widths[i]; k++) ws.getColumn(startCol[i] + k).width = Math.max(10, 34 / widths[i]); });
    ws.mergeCells(1, 1, 1, total);
    const t = ws.getCell(1, 1);
    t.value = `${weekTitle(w)} · ${data.title}${w.label ? ` · ${w.label}` : ''}`;
    t.font = { bold: true, size: 13, color: { argb: 'FF0B3D7A' } };
    w.days.forEach((d, i) => {
      if (widths[i] > 1) ws.mergeCells(2, startCol[i], 2, startCol[i] + widths[i] - 1);
      const c = ws.getCell(2, startCol[i]);
      c.value = `${d.label} ${frDay(d.date)}${d.off ? ` — ${d.off}` : ''}`;
      c.font = { bold: true };
      c.alignment = { horizontal: 'center' };
    });
    const rowOf = (m) => 3 + (m - data.top) / STEP;
    for (let m = data.top; m < data.bottom; m += STEP) {
      const r = ws.getRow(rowOf(m));
      r.height = 11;
      if (m % 60 === 0) r.getCell(1).value = hhmm(m).replace('h00', 'h');
      r.getCell(1).font = { size: 8, color: { argb: 'FF64748B' } };
      r.getCell(1).alignment = { vertical: 'top' };
      if (m % 60 === 0) for (let c = 2; c <= total; c++) r.getCell(c).border = { top: { style: 'hair', color: { argb: 'FFCBD5E1' } } };
    }
    if (w.kind === 'holiday' && !w.days.some((d) => d.sessions.length)) {
      ws.mergeCells(3, 2, rowOf(data.bottom) - 1, total);
      ws.getCell(3, 2).value = w.label || 'Vacances';
      ws.getCell(3, 2).alignment = { horizontal: 'center', vertical: 'middle' };
      ws.getCell(3, 2).font = { size: 16, color: { argb: 'FF475569' } };
      continue;
    }
    w.days.forEach((d, i) => {
      for (const s of d.sessions) {
        const { lane } = lay[i].get(s);
        const c0 = startCol[i] + lane;
        const r0 = rowOf(Math.max(data.top, s.start));
        const r1 = Math.max(r0, rowOf(Math.min(data.bottom, s.end)) - 1);
        if (r1 > r0) ws.mergeCells(r0, c0, r1, c0);
        const cell = ws.getCell(r0, c0);
        const [bg, border] = colorOf(s);
        cell.value = `${s.code} ${s.kind === 'eval' ? 'Éval.' : s.type} ${s.group}\n${hhmm(s.start)}–${hhmm(s.end)}${s.room ? ` · ${s.room}` : ''}\n${s.title || ''}\n${s.teacher}`;
        cell.alignment = { wrapText: true, vertical: 'top' };
        cell.font = { size: 8 };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${bg.slice(1).toUpperCase()}` } };
        cell.border = { left: { style: 'thick', color: { argb: `FF${border.slice(1).toUpperCase()}` } }, top: { style: 'thin', color: { argb: 'FFCBD5E1' } }, bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } }, right: { style: 'thin', color: { argb: 'FFCBD5E1' } } };
      }
    });
  }
  return wb.xlsx.writeBuffer();
}
