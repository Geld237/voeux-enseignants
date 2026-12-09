/**
 * Fiche de vœux au format du département (un seul onglet « FICHE VOEUX »), vierge ou pré-remplie.
 *
 * Part du modèle server/assets/fiche-departement.xlsx (mise en page du département, sans données) et le complète :
 * titre et semestres demandés, destinataires et date limite, liste déroulante « code — intitulé » des ressources
 * (colonnes masquées AA:AC du même onglet), grille horaire de la campagne, et — pour un enseignant — ses
 * coordonnées, ses vœux, ses disponibilités coloriées et ses remarques. Relue par parseFicheWorkbook.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { activeSemesters } from '../../shared/levels.js';
import { slotKey } from '../../shared/schemas.js';
import { weeksToText } from './excelFiche.js';

// chemin texte (et non URL) : lisible aussi dans l'archive asar de la version bureau
const TEMPLATE = fileURLToPath(new URL('../assets/fiche-departement.xlsx', import.meta.url));
const FIRST_ROW = 12;
const ROWS = 8; // lignes 12 à 19 du modèle (plus si l'enseignant a plus de vœux)
const GRID_ROW = 23; // premier créneau ; 7 lignes (23 à 29)
const GRID_ROWS = 7; // créneaux du modèle (plus si la campagne en a plus)
const DAY_COLS = [['I', 'L'], ['M', 'O'], ['P', 'S'], ['T', 'V'], ['W', 'W']];
const LIST_COL = 27; // AA
const COLORS = { unavailable: 'FFFF0000', avoid: 'FFFFC000', possible: 'FF92D050', preferred: 'FF00B050' };

const fmtH = (h) => (Number.isInteger(h) ? `${h}h` : `${Math.floor(h)}h${String(Math.round((h % 1) * 60)).padStart(2, '0')}`);
const slotLabel = (s) => s.split('-').map((t) => t.replace(/^0/, '').replace(':00', 'h').replace(':', 'h')).join(' - ');
const weeksText = (weeks) => weeksToText(weeks).replace(/(\d+)/g, 'S$1');
const num = (n) => Math.round(n * 100) / 100;
const colNum = (letter) => letter.charCodeAt(0) - 64;
const semNum = (k) => k.replace(/^S/, '');
const joinFr = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} et ${xs.at(-1)}`);

/** Semestres proposés dans la fiche : réglage « fiche:semesters » s'il est renseigné, sinon tous ceux de la campagne. */
export function ficheSemesters(config, chosen) {
  const active = activeSemesters(config);
  const keep = Array.isArray(chosen) && chosen.length ? active.filter((s) => chosen.includes(s.key)) : active;
  return { active, keep: keep.length ? keep : active };
}

/* ---------- insertion de lignes dans le modèle (styles, cases fusionnées et formules suivent) ---------- */

const shiftRef = (ref, after, n) => ref.replace(/(\$?[A-Z]{1,3}\$?)(\d+)/g, (m, col, row) => (Number(row) > after ? `${col}${Number(row) + n}` : m));
const setRow = (ref, row) => ref.replace(/(\$?[A-Z]{1,3}\$?)\d+/g, `$1${row}`);

/** Insère `n` lignes après la ligne `after`, copies de la ligne `after` (style, hauteur, fusions horizontales, formules). */
function insertRowsAfter(ws, after, n) {
  if (n <= 0) return;
  const m = ws.model;
  const shiftCell = (c, row) => {
    const out = { ...c, address: row ? setRow(c.address, row) : shiftRef(c.address, after, n) };
    if (out.master) out.master = row ? setRow(out.master, row) : shiftRef(out.master, after, n);
    if (out.formula) out.formula = row ? out.formula.replace(new RegExp(`(\\$?[A-Z]{1,3}\\$?)${after}\\b`, 'g'), `$1${row}`) : shiftRef(out.formula, after, n);
    if (out.sharedFormula) delete out.sharedFormula;
    return out;
  };
  const model = m.rows.find((r) => r.number === after);
  const rows = m.rows.map((r) => (r.number > after ? { ...r, number: r.number + n, cells: r.cells.map((c) => shiftCell(c)) } : r));
  for (let k = 1; k <= n; k += 1) {
    if (model) rows.push({ ...model, number: after + k, cells: model.cells.map((c) => ({ ...shiftCell(c, after + k), value: c.formula ? undefined : null })) });
  }
  rows.sort((a, b) => a.number - b.number);
  const merges = [];
  for (const range of m.merges) {
    const [a, b] = range.split(':');
    const top = Number(a.match(/\d+/)[0]);
    const bottom = Number(b.match(/\d+/)[0]);
    if (top > after) merges.push(shiftRef(range, after, n));
    else if (bottom > after) merges.push(`${a}:${shiftRef(b, after, n)}`); // fusion qui traverse : agrandie
    else {
      merges.push(range);
      if (top === after && bottom === after) for (let k = 1; k <= n; k += 1) merges.push(setRow(range, after + k));
    }
  }
  ws._merges = {}; // le setter d'ExcelJS ajoute les fusions sans retirer les anciennes
  ws.model = { ...m, rows, mergeCells: merges };
}

function setFill(ws, row, [from, to], argb) {
  for (let c = colNum(from); c <= colNum(to); c += 1) {
    const cell = ws.getCell(row, c);
    // nouvel objet style : ExcelJS partage les styles entre cellules issues du modèle
    cell.style = { ...cell.style, fill: argb ? { type: 'pattern', pattern: 'solid', fgColor: { argb } } : { type: 'pattern', pattern: 'none' } };
  }
}

export async function buildDepartmentFiche({ campaign, courses, teacher = null, draft = null, contact = '', semesters = null }) {
  const cfg = campaign.config;
  const { active, keep } = ficheSemesters(cfg, semesters);
  const keys = new Set(keep.map((s) => s.key));
  const list = courses.filter((c) => keys.has(c.semester));
  const promo = (c) => {
    const s = active.find((x) => x.key === c.semester);
    return [s?.level || c.semester, c.parcours].filter(Boolean).join(' ');
  };

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(TEMPLATE));
  const ws = wb.worksheets[0];

  // Vœux de l'enseignant (une ligne par ressource) et créneaux : lignes ajoutées si le modèle n'en a pas assez
  const rows = [];
  for (const w of draft?.wishes || []) {
    const c = list.find((x) => x.id === w.courseId);
    if (c) rows.push({ c, w });
  }
  const extraSlots = Math.max(0, cfg.slots.length - GRID_ROWS);
  const extraWishes = Math.max(0, rows.length - ROWS);
  insertRowsAfter(ws, GRID_ROW + GRID_ROWS - 1, extraSlots); // d'abord la grille (plus bas), puis le tableau
  insertRowsAfter(ws, FIRST_ROW + ROWS - 1, extraWishes);
  const wishRows = ROWS + extraWishes;
  const gridRow = GRID_ROW + extraWishes;
  const gridRows = GRID_ROWS + extraSlots;
  const notesRow = 31 + extraWishes + extraSlots;
  const totalRow = FIRST_ROW + wishRows;
  ws.getCell(`X${totalRow}`).value = { formula: `SUM(X${FIRST_ROW}:X${totalRow - 1})` };
  ws.name = `FICHE VOEUX ${keep.map((s) => s.key).join('-')}`.slice(0, 31);
  wb.creator = 'Vœux enseignants';
  wb.calcProperties = { ...(wb.calcProperties || {}), fullCalcOnLoad: true };

  /* En-tête */
  const even = cfg.parity === 'even';
  const ym = String(campaign.label || '').match(/(20\d\d)\s*[-/–]\s*(?:20)?(\d\d)\b/);
  const year = ym ? `${ym[1]}/${ym[2]} ` : '';
  ws.getCell('A1').value = `FICHE DE VŒUX ${year}- Semestre${keep.length > 1 ? 's' : ''} ${joinFr(keep.map((s) => semNum(s.key)))} (${even ? 'Pairs' : 'Impairs'})`.replace(/\s+/g, ' ');
  const deadline = campaign.closesAt ? new Date(campaign.closesAt).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' }).toUpperCase() : '';
  ws.getCell('A2').value = [contact ? `A renvoyer à : ${contact}` : 'A renvoyer à l’équipe programme', deadline && `AU PLUS TARD LE ${deadline}`].filter(Boolean).join('  ');
  const others = active.filter((s) => !keys.has(s.key)).map((s) => s.key);
  ws.getCell('A8').value = `ATTENTION !!! N'INDIQUEZ QUE VOS VŒUX POUR LE BUT GEA FORMATION INITIALE — ${joinFr(keep.map((s) => `${s.key} (${s.level})`))}.`
    + (others.length ? ` Le${others.length > 1 ? 's' : ''} ${joinFr(others)} ${others.length > 1 ? 'ont' : 'a'} déjà été demandé${others.length > 1 ? 's' : ''}.` : '');

  /* Liste des ressources (colonnes masquées du même onglet) et liste déroulante */
  ws.getCell(1, LIST_COL).value = 'Ressource (liste)';
  ws.getCell(1, LIST_COL + 1).value = 'Intitulé';
  ws.getCell(1, LIST_COL + 2).value = 'Promotion';
  list.forEach((c, i) => {
    ws.getCell(i + 2, LIST_COL).value = `${c.code} — ${c.title}`;
    ws.getCell(i + 2, LIST_COL + 1).value = c.title;
    ws.getCell(i + 2, LIST_COL + 2).value = promo(c);
  });
  for (let k = 0; k < 3; k += 1) ws.getColumn(LIST_COL + k).hidden = true;
  const last = Math.max(2, list.length + 1);
  const rng = `$AA$2:$AC$${last}`;

  /* Vœux de l'enseignant : une ligne par ressource */
  for (let i = 0; i < wishRows; i += 1) {
    const r = FIRST_ROW + i;
    ws.getCell(`A${r}`).dataValidation = {
      type: 'list', allowBlank: true, showErrorMessage: false, showInputMessage: true,
      promptTitle: 'Ressource', prompt: 'Choisissez la ressource dans la liste, ou tapez son code.', formulae: [`$AA$2:$AA$${last}`],
    };
    ws.getRow(r).height = 62;
    for (const col of ['A', 'B', 'W']) ws.getCell(`${col}${r}`).alignment = { wrapText: true, vertical: 'middle', horizontal: 'left' };
    const e = rows[i];
    ws.getCell(`B${r}`).value = { formula: `IFERROR(VLOOKUP(A${r},${rng},2,FALSE),"")`, result: e ? e.c.title : '' };
    ws.getCell(`C${r}`).value = { formula: `IFERROR(VLOOKUP(A${r},${rng},3,FALSE),"")`, result: e ? promo(e.c) : '' };
    if (!e) continue;
    const { c, w } = e;
    ws.getCell(`A${r}`).value = `${c.code} — ${c.title}`;
    const put = (type, cols) => {
      const iv = w.interventions.find((x) => x.type === type);
      if (!iv) return;
      const per = iv.sessionLength;
      const n = per ? iv.hoursPerGroup / per : 0;
      ws.getCell(`${cols.volume}${r}`).value = num(iv.hoursPerGroup);
      ws.getCell(`${cols.per}${r}`).value = num(per);
      if (n && Number.isInteger(num(n))) ws.getCell(`${cols.weeksN}${r}`).value = num(n);
      ws.getCell(`${cols.weeks}${r}`).value = iv.anyWeeks || !iv.weeks.length ? 'indifférent' : weeksText(iv.weeks);
      if (cols.names) {
        ws.getCell(`${cols.names}${r}`).value = iv.groups.length ? iv.groups.join(', ') : 'indifférent';
        ws.getCell(`${cols.groups}${r}`).value = iv.groups.length || iv.anyGroups || 1;
      }
    };
    put('CM', { volume: 'D', weeksN: 'E', per: 'F', weeks: 'H' });
    put('TD', { names: 'I', volume: 'J', groups: 'K', per: 'L', weeksN: 'M', weeks: 'O' });
    put('TP', { names: 'P', volume: 'Q', groups: 'R', per: 'S', weeksN: 'T', weeks: 'V' });
    const ev = w.evaluation || {};
    if (ev.kind && ev.kind !== 'none') {
      const parts = [ev.kind === 'common' ? 'Contrôle commun' : ev.kind === 'oral' ? 'Oral' : '', ev.duration ? fmtH(ev.duration) : '', ev.weeks?.length ? weeksText(ev.weeks) : ''];
      const t = parts.filter(Boolean).join(' ');
      if (t) ws.getCell(`W${r}`).value = t;
    }
  }

  /* Grille des disponibilités : créneaux de la campagne, cases coloriées */
  const days = cfg.days.slice(0, DAY_COLS.length);
  for (let j = 0; j < gridRows; j += 1) {
    const slot = cfg.slots[j];
    days.forEach((d, i) => {
      const [from, to] = DAY_COLS[i];
      ws.getCell(`${from}${gridRow + j}`).value = slot ? slotLabel(slot) : null;
      const lvl = slot && draft?.availability?.[slotKey(d.key, slot)];
      setFill(ws, gridRow + j, [from, to], lvl ? COLORS[lvl] : null);
    });
  }

  /* Remarques */
  const notes = [draft?.comment, draft?.availabilityNote].filter(Boolean).join('\n');
  if (notes) {
    ws.getCell(`A${notesRow}`).value = notes;
    ws.getCell(`A${notesRow}`).alignment = { wrapText: true, vertical: 'top' };
  }

  /* Statut (ligne 7, liste déroulante ; facultatif : laissé vide, le statut déjà connu est gardé à l'import) */
  const STATUS_COL = LIST_COL + 3; // AD, masquée
  ws.getCell('A7').value = 'Statut :';
  ws.getCell('A7').style = { ...ws.getCell('A5').style };
  ws.mergeCells('B7:I7');
  for (let c = 2; c <= 9; c += 1) ws.getCell(7, c).style = { ...ws.getCell(5, Math.min(c, 4)).style };
  cfg.statuses.forEach((st, i) => { ws.getCell(i + 2, STATUS_COL).value = st.label; });
  ws.getCell(1, STATUS_COL).value = 'Statuts';
  ws.getColumn(STATUS_COL).hidden = true;
  ws.getCell('B7').dataValidation = {
    type: 'list', allowBlank: true, showErrorMessage: false, showInputMessage: true,
    promptTitle: 'Statut', prompt: 'Choisissez votre statut dans la liste (ou écrivez-le : MCF, PRAG, vacataire…).',
    formulae: [`$AD$2:$AD$${cfg.statuses.length + 1}`],
  };
  const status = cfg.statuses.find((x) => x.value === draft?.teacherStatus);
  if (status) ws.getCell('B7').value = status.label;

  /* Coordonnées */
  if (teacher) {
    ws.getCell('B3').value = teacher.lastName || '';
    ws.getCell('B5').value = teacher.firstName || '';
    ws.getCell('G3').value = teacher.contactEmail || teacher.email || '';
    ws.getCell('G5').value = teacher.phone || '';
  }

  // ExcelJS écrit <pageSetUpPr> avant <outlinePr> dans <sheetPr> : ordre refusé par Excel (« problème dans le contenu »).
  // Le modèle n'a pas de plan (groupes de lignes) : on retire outlinePr.
  for (const sheet of wb.worksheets) delete sheet.properties.outlineProperties;
  return { buffer: await wb.xlsx.writeBuffer() };
}
