/** Enseignants et liens personnels (onglet Suivi des réponses). */
import { Router } from 'express';
import ExcelJS from 'exceljs';
import { importTeacherList } from '../../lib/teacherList.js';
import { z } from 'zod';
import { db, nowIso } from '../../db/connection.js';
import { equivalentTD, normalizeDraft, validateSubmission } from '../../../shared/schemas.js';
import * as R from '../../lib/responses.js';
import * as P from '../../lib/planner.js';
import { getSetting, setSetting } from '../../lib/settings.js';
import { safeJson } from '../../lib/safe.js';
import { issueToken } from '../../lib/tokens.js';
import { campaignOf, conflict, isUnique, parse, splitRows, str } from './common.js';

const router = Router();

/* ---------- enseignants ---------- */

export function teacherRows(c) {
  return withPlacement(c, baseTeacherRows(c));
}
function baseTeacherRows(c) {
  const rows = db
    .prepare(
      `SELECT t.id, t.last_name AS lastName, t.first_name AS firstName, t.email, t.contact_email AS contactEmail, t.phone, t.priority, t.status AS knownStatus,
              COALESCE(r.state, 'not_started') AS state, r.submitted_at AS submittedAt, r.updated_at AS updatedAt, r.data,
              (SELECT MAX(sent_at) FROM email_log e WHERE e.teacher_id = t.id AND e.kind = 'invitation' AND e.status IN ('sent', 'queued')) AS invitedAt
         FROM teachers t LEFT JOIN responses r ON r.teacher_id = t.id AND r.campaign_id = ?
        ORDER BY t.last_name, t.first_name`
    )
    .all(c.id);
  // Niveaux de BUT où l'enseignant intervient d'après sa fiche (S1-S2 → BUT1, S3-S4 → BUT2, S5-S6 → BUT3)
  const courseSem = new Map(db.prepare('SELECT id, semester FROM courses WHERE campaign_id = ?').all(c.id).map((x) => [x.id, x.semester]));
  const levelOf = (sem) => { const n = Number(String(sem || '').replace(/\D/g, '')); return n ? `BUT${Math.ceil(n / 2)}` : null; };
  const levelsOf = (d) => [...new Set((d?.wishes || []).map((w) => levelOf(courseSem.get(w.courseId))).filter(Boolean))].sort();
  const assigned = new Map();
  const assignedRaw = new Map(); // heures réelles (pour le taux de contrainte)
  for (const a of db.prepare('SELECT teacher_id, type, hours FROM assignments WHERE campaign_id = ?').all(c.id)) {
    const k = c.config.coefficients[String(a.type || '').toLowerCase()] ?? 1;
    assigned.set(a.teacher_id, (assigned.get(a.teacher_id) || 0) + a.hours * k);
    assignedRaw.set(a.teacher_id, (assignedRaw.get(a.teacher_id) || 0) + (Number(a.hours) || 0));
  }
  // Taux de contrainte : heures à faire ÷ heures où l'enseignant est disponible sur les semaines de cours
  const toM = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const slotH = (c.config.slots || []).reduce((h, x) => h + (toM(x.slice(6)) - toM(x.slice(0, 5))), 0) / Math.max(1, (c.config.slots || []).length) / 60 || 1.5;
  const teachingWeeks = Math.max(1, (c.config.weeks || []).filter((w) => w.kind === 'teaching').length);
  const tensionOf = (d, hours) => {
    const av = Object.values(d?.availability || {});
    if (!av.length || !hours) return null;
    const free = av.filter((v) => v === 'possible' || v === 'preferred').length + av.filter((v) => v === 'avoid').length * 0.5;
    if (!free) return 999;
    return Math.round((hours / (free * slotH * teachingWeeks)) * 100);
  };
  return rows.map(({ data, knownStatus, ...t }) => {
    const d = data ? normalizeDraft(safeJson(data, {}, `fiche de l'enseignant ${t.id}`)) : null;
    const status = d?.teacherStatus || knownStatus || null;
    const st = c.config.statuses.find((x) => x.value === status);
    return {
      ...t,
      serviceHours: st?.serviceHours ?? null,
      maxHours: st?.maxHours ?? null,
      teacherStatus: status,
      requestedEqTD: d ? equivalentTD(d.wishes || [], c.config.coefficients) : 0,
      assignedEqTD: Math.round((assigned.get(t.id) || 0) * 100) / 100,
      // sur la répartition si elle existe, sinon sur les vœux
      tension: tensionOf(d, assignedRaw.get(t.id) || (d?.wishes || []).reduce((h, w) => h + (w.interventions || [])
        .reduce((x, iv) => x + (Number(iv.hoursPerGroup) || 0) * (iv.groups?.length || iv.anyGroups || 1), 0), 0)),
      tensionBasis: assignedRaw.get(t.id) ? 'répartition' : 'vœux',
      levels: levelsOf(d),
    };
  });
}

router.get('/teachers', (_req, res) => {
  const c = campaignOf();
  res.json({ teachers: teacherRows(c), statuses: c.config.statuses, placementManual: placementManual(c), placementLevels: placementLevels(c) });
});

/* ---------- ordre de placement (emploi du temps), par niveau ---------- */
/** Niveaux de la campagne dans l'ordre de génération (BUT3, BUT2, BUT1 : départ en stage). */
const placementLevels = (c) => P.levelGenerationOrder(P.loadContext(c.id).levels).map((l) => l.level);
function withPlacement(c, rows) {
  const levels = placementLevels(c);
  const orders = Object.fromEntries(levels.map((l) => [l, P.teacherPlacementOrder(c.id, l)]));
  const by = Object.fromEntries(levels.map((l) => [l, new Map(orders[l].rows.map((r) => [r.teacherId, r]))]));
  return rows.map((t) => ({
    ...t,
    // { BUT3: { rank, auto, has }, … } : rang de l'enseignant dans l'ordre de chaque niveau
    placement: Object.fromEntries(levels.map((l) => {
      const r = by[l].get(t.id);
      return [l, { rank: r?.rank ?? null, auto: r?.autoRank ?? null, has: r?.hasAssignments ?? false }];
    })),
  }));
}
const placementManual = (c) => Object.fromEntries(placementLevels(c).map((l) => [l, P.teacherPlacementOrder(c.id, l).manual]));
/**
 * Ordre fixé à la main pour un niveau : la liste complète des enseignants dans l'ordre voulu ; { reset: true } revient à
 * l'ordre automatique de ce niveau. L'ancien ordre commun à tous les niveaux est recopié dans chaque niveau puis retiré.
 */
router.put('/teachers/placement-order', (req, res) => {
  const c = campaignOf();
  const body = parse(z.object({ level: z.string().max(12).optional(), order: z.array(z.number().int().positive()).max(2000).optional(), reset: z.boolean().optional() }), req.body, res);
  if (!body) return;
  const levels = placementLevels(c);
  const level = body.level && levels.includes(body.level) ? body.level : null;
  if (!level) return res.status(422).json({ error: 'invalid', message: 'Niveau inconnu.' });
  const legacy = getSetting(`placementOrder:${c.id}`);
  if (legacy) {
    for (const l of levels) if (!getSetting(`placementOrder:${c.id}:${l}`)) setSetting(`placementOrder:${c.id}:${l}`, legacy);
    setSetting(`placementOrder:${c.id}`, null);
  }
  if (body.reset || !body.order?.length) setSetting(`placementOrder:${c.id}:${level}`, null);
  else setSetting(`placementOrder:${c.id}:${level}`, JSON.stringify([...new Set(body.order)]));
  res.json({ teachers: teacherRows(c), placementManual: placementManual(c), placementLevels: levels });
});

const teacherSchema = z.object({
  lastName: str(80).min(1, 'Nom obligatoire'),
  firstName: str(80).min(1, 'Prénom obligatoire'),
  email: str(254).email('E-mail invalide'),
});

router.post('/teachers', (req, res) => {
  const t = parse(teacherSchema, req.body, res);
  if (!t) return;
  let id;
  try {
    id = Number(db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(t.lastName, t.firstName, t.email.toLowerCase()).lastInsertRowid);
  } catch (e) {
    if (isUnique(e)) return conflict(res, 'Cet e-mail existe déjà.');
    throw e;
  }
  res.json({ id, teachers: teacherRows(campaignOf()) });
});

/**
 * Liste des enseignants : texte collé (Excel, CSV) ou fichier (.xlsx, .csv). Colonnes NOM, Prénom, Mail, Tél., Statut ;
 * case vide sautée (ce qui est connu est gardé). Voir lib/teacherList.js.
 */
router.post('/teachers/import', async (req, res) => {
  let rows;
  if (req.body?.file) {
    const buf = Buffer.from(String(req.body.file), 'base64');
    if (/\.xlsx$/i.test(String(req.body.filename || ''))) {
      try {
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(buf);
        const ws = wb.worksheets.find((w) => w.state !== 'hidden' && w.actualRowCount > 0) || wb.worksheets[0];
        rows = [];
        ws.eachRow({ includeEmpty: false }, (row) => {
          const cols = [];
          for (let c = 1; c <= Math.min(ws.columnCount, 30); c += 1) {
            const v = row.getCell(c).value;
            cols.push(v == null ? '' : typeof v === 'object' ? String(v.text ?? v.result ?? v.richText?.map((x) => x.text).join('') ?? '') : String(v));
          }
          rows.push(cols.map((x) => x.trim()));
        });
      } catch {
        return res.status(422).json({ error: 'invalid', message: 'Fichier Excel illisible.' });
      }
    } else rows = splitRows(buf.toString('utf8').replace(/^\uFEFF/, ''));
  } else rows = splitRows(req.body?.text);
  const c = campaignOf();
  const r = importTeacherList(rows, c.config.statuses);
  res.json({ ...r, teachers: teacherRows(c) });
});

/**
 * « Valider tous les brouillons » : l'équipe programme marque comme reçues toutes les fiches en brouillon (même campagne
 * close). Les fiches incomplètes sont validées aussi, et listées pour être revues.
 */
router.post('/teachers/validate-drafts', (_req, res) => {
  const c = campaignOf();
  const courses = R.getCourses(c.id, { activeOnly: true });
  const rows = db.prepare("SELECT r.teacher_id, t.last_name, t.first_name, t.contact_email, t.phone FROM responses r JOIN teachers t ON t.id = r.teacher_id WHERE r.campaign_id = ? AND r.state = 'draft'").all(c.id);
  const incomplete = [];
  let validated = 0;
  db.transaction(() => {
    for (const r of rows) {
      const resp = R.getResponse(r.teacher_id, c.id);
      if (!resp.draft || !resp.draft.wishes?.length) continue; // fiche vide : laissée en brouillon
      const { errors } = validateSubmission(resp.draft, { config: c.config, courses, profile: { contactEmail: r.contact_email ?? '', phone: r.phone ?? '' } });
      R.markSubmitted(r.teacher_id, c.id);
      validated += 1;
      if (errors.length) incomplete.push({ id: r.teacher_id, name: `${r.last_name} ${r.first_name}`, errors: errors.length });
    }
  })();
  res.json({ validated, skipped: rows.length - validated, incomplete, teachers: teacherRows(c) });
});

router.delete('/teachers/:id', (req, res) => {
  db.prepare('DELETE FROM teachers WHERE id = ?').run(Number(req.params.id));
  res.json({ teachers: teacherRows(campaignOf()) });
});

/**
 * Priorité de l'enseignant fixée par l'équipe : élevée, moyenne (par défaut) ou faible. Départage les vœux concurrents
 * dans « Proposer depuis les fiches ». Stockée en nombre : 1 = élevée, NULL = moyenne, 5 = faible.
 */
export const PRIORITY_VALUE = { high: 1, medium: null, low: 5 };
router.put('/teachers/:id/priority', (req, res) => {
  const p = req.body?.priority;
  if (!Object.hasOwn(PRIORITY_VALUE, p)) return res.status(422).json({ error: 'invalid', message: 'Priorité : élevée, moyenne ou faible.' });
  const r = db.prepare('UPDATE teachers SET priority = ?, updated_at = ? WHERE id = ?').run(PRIORITY_VALUE[p], nowIso(), Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'not_found', message: 'Enseignant introuvable.' });
  res.json({ teachers: teacherRows(campaignOf()) });
});

/** Liens de plusieurs enseignants d'un coup (« Nom Prénom : lien »), à coller dans un e-mail ou un tableau. */
router.post('/teachers/links', (req, res) => {
  const c = campaignOf();
  const rows = teacherRows(c).filter((t) => (req.body?.mode === 'all' ? true : t.state !== 'submitted'));
  const lines = [];
  const log = db.prepare("INSERT INTO email_log (teacher_id, kind, recipient, subject, status) VALUES (?, 'invitation', '(lien copié)', 'Lien copié par l''équipe programme', 'sent')");
  db.transaction(() => {
    for (const t of rows) {
      const { url } = issueToken({ teacherId: t.id, campaignId: c.id, revokePrevious: false });
      log.run(t.id);
      lines.push({ name: `${t.lastName} ${t.firstName}`, email: t.contactEmail || t.email, url });
    }
  })();
  res.json({ links: lines, teachers: teacherRows(c) });
});

router.post('/teachers/:id/link', (req, res) => {
  const c = campaignOf();
  const t = db.prepare('SELECT id FROM teachers WHERE id = ?').get(Number(req.params.id));
  if (!t) return res.status(404).json({ error: 'not_found' });
  // Lien supplémentaire : ceux déjà transmis à l'enseignant restent valables.
  const { url, expiresAt } = issueToken({ teacherId: t.id, campaignId: c.id, revokePrevious: false });
  db.prepare("INSERT INTO email_log (teacher_id, kind, recipient, subject, status) VALUES (?, 'invitation', '(lien copié)', 'Lien copié par l''équipe programme', 'sent')").run(t.id);
  res.json({ url, expiresAt, teachers: teacherRows(c) });
});

export default router;
