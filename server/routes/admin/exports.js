/** Exports CSV / JSON (suivi, répartition). */
import { safeJson } from '../../lib/safe.js';
import { Router } from 'express';
import { db } from '../../db/connection.js';
import * as R from '../../lib/responses.js';
import { formatWeeks, normalizeDraft } from '../../../shared/schemas.js';
import { campaignOf } from './common.js';
import { repartition } from './repartition.js';

const router = Router();

/* ---------- export ---------- */

/** Autres enseignants sur un même groupe (« TD1#2 », « TD1#3 ») d'une ressource. */
const extraParts = (course, type, g) => course.assignments
  .filter((a) => a.type === type && a.groupName.startsWith(`${g}#`)).map((a) => [type, a.groupName]);
const partLabel = (g) => { const m = String(g).match(/^(.*)#(\d+)$/); return m ? `${m[1]} (${m[2]}e enseignant)` : g; };
const audienceOf = (g) => String(g || '').replace(/#\d+$/, '');
/** Libellé du public : « TD1+TD2 », « Promotion », avec « (2e enseignant) » pour un CM ou un groupe partagé. */
const cmPartLabel = (type, g) => {
  const nth = String(g || '').match(/#(\d+)$/)?.[1];
  const aud = audienceOf(g);
  const base = aud ? (type === 'CM' ? aud.split(',').join('+') : aud) : 'Promotion';
  return nth ? `${base} (${nth}e enseignant)` : base;
};

/** Cellule CSV : neutralise les formules (= + - @ en tête, injection dans Excel) puis échappe. */
const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Nombre au format français (virgule décimale) pour Excel. */
const frNum = (n) => (n === null || n === undefined || n === '' ? '' : String(Math.round(Number(n) * 100) / 100).replace('.', ','));
const sendCsv = (res, filename, lines) => {
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send('\uFEFF' + lines.map((l) => l.map(csvCell).join(';')).join('\r\n'));
};

/**
 * Export du tableau de répartition (préparation Hyperplanning et des services) :
 * une ligne par CM / groupe de TD / groupe de TP de chaque ressource, avec l'enseignant affecté
 * (ou « À affecter »), les heures affectées et le volume du programme.
 */
router.get('/export-repartition.csv', (_req, res) => {
  const c = campaignOf();
  const lines = [['Semestre', 'Parcours', 'Code', 'Code Apogée', 'Intitulé', 'Type', 'Groupe', 'Effectif', 'Enseignant', 'E-mail', 'Heures affectées', 'Volume programme / groupe', 'État']];
  const teachers = new Map(db.prepare('SELECT id, last_name, first_name, COALESCE(contact_email, email) AS email FROM teachers').all().map((t) => [t.id, t]));
  const sizes = new Map(R.getGroups(c.id).map((g) => [`${g.semester}/${g.name}`, g.size]));
  for (const course of repartition(c)) {
    const slots = [
      // un CM par public (toute la promotion, ou une partie des groupes : « TD1,TD2,TD3 »)
      ...(course.pnCm != null || course.assignments.some((a) => a.type === 'CM')
        ? [...new Set(course.assignments.filter((a) => a.type === 'CM').map((a) => a.groupName || ''))].map((g) => ['CM', g]).concat(
          course.assignments.some((a) => a.type === 'CM') ? [] : [['CM', '']])
        : []),
      // un groupe, puis ses éventuels autres enseignants (« TD1#2 » : SAÉ à plusieurs sur un groupe)
      ...(course.pnTd != null || course.assignments.some((a) => a.type === 'TD') ? course.groupsTD.flatMap((g) => [['TD', g], ...extraParts(course, 'TD', g)]) : []),
      ...(course.pnTp != null || course.assignments.some((a) => a.type === 'TP') ? course.groupsTP.flatMap((g) => [['TP', g], ...extraParts(course, 'TP', g)]) : []),
      ...course.orphanAssignments.map((a) => [a.type, a.groupName]),
    ];
    for (const [type, group] of slots) {
      const a = course.assignments.find((x) => x.type === type && x.groupName === group);
      const t = a ? teachers.get(a.teacherId) : null;
      const pn = { CM: course.pnCm, TD: course.pnTd, TP: course.pnTp }[type];
      lines.push([
        course.semester, course.parcours || 'Tronc commun', course.code, course.apogee, course.title, type,
        cmPartLabel(type, group),
        audienceOf(group) ? (type === 'CM' ? audienceOf(group).split(',').reduce((n, g) => n + (sizes.get(`${course.semester}/${g}`) || 0), 0) : sizes.get(`${course.semester}/${audienceOf(group)}`) ?? '') : '', t ? `${t.last_name} ${t.first_name}` : 'À affecter', t?.email || '',
        a ? frNum(a.hours) : '', frNum(pn), !a ? 'non affecté' : course.orphanAssignments.includes(a) ? 'groupe supprimé' : 'affecté',
      ]);
    }
  }
  sendCsv(res, 'repartition.csv', lines);
});

router.get('/export.csv', (_req, res) => {
  const c = campaignOf();
  const courses = new Map(R.getCourses(c.id).map((x) => [x.id, x]));
  const header = ['Nom', 'Prénom', 'E-mail', 'Téléphone', 'État fiche', 'Code', 'Code Apogée', 'Intitulé', 'Semestre', 'Parcours', 'Type',
    'Groupes souhaités', 'Heures / groupe', 'Durée séance (h)', 'Séances / groupe', 'Semaines', 'Salles souhaitées', 'Affecté (groupe)', 'Heures affectées'];
  const lines = [header];
  const rows = db
    .prepare(
      `SELECT t.id AS tid, t.last_name, t.first_name, COALESCE(t.contact_email, t.email) AS email, t.phone, r.state, r.data
         FROM responses r JOIN teachers t ON t.id = r.teacher_id WHERE r.campaign_id = ? ORDER BY t.last_name`
    )
    .all(c.id);
  const assignments = db.prepare('SELECT * FROM assignments WHERE campaign_id = ?').all(c.id);
  for (const r of rows) {
    const d = normalizeDraft(safeJson(r.data, {}, 'fiche enseignant'));
    for (const w of d.wishes || []) {
      const course = courses.get(w.courseId);
      if (!course) continue;
      for (const iv of w.interventions) {
        const mine = assignments.filter((a) => a.teacher_id === r.tid && a.course_id === w.courseId && a.type === iv.type);
        lines.push([
          r.last_name, r.first_name, r.email, r.phone, r.state === 'submitted' ? 'envoyée' : 'brouillon',
          course.code, course.apogee, course.title, course.semester, course.parcours || 'Tronc commun', iv.type,
          iv.type === 'CM' ? 'promotion' : iv.groups.length ? iv.groups.join(' ') : `${iv.anyGroups} au choix`,
          frNum(iv.hoursPerGroup), frNum(iv.sessionLength), Math.ceil(iv.hoursPerGroup / iv.sessionLength - 1e-9),
          iv.anyWeeks ? 'indifférent' : formatWeeks(iv.weeks, c.config), (w.preferredRooms || []).join(' '),
          mine.map((a) => (a.group_name ? partLabel(a.group_name).replace(/^#(\d+)$/, 'promotion ($1e enseignant)') : 'promotion')).join(' '), frNum(mine.reduce((s, a) => s + a.hours, 0) || ''),
        ]);
      }
    }
  }
  sendCsv(res, 'voeux-export.csv', lines);
});

router.get('/export.json', (_req, res) => {
  const c = campaignOf();
  const responses = db
    .prepare(
      `SELECT t.last_name AS lastName, t.first_name AS firstName, t.email, t.contact_email AS contactEmail, t.phone,
              r.state, r.submitted_at AS submittedAt, r.data
         FROM responses r JOIN teachers t ON t.id = r.teacher_id WHERE r.campaign_id = ?`
    )
    .all(c.id)
    .map(({ data, ...r }) => ({ ...r, fiche: safeJson(data, null, 'fiche enseignant') }));
  res.set('Content-Disposition', 'attachment; filename="voeux-export.json"');
  res.json({
    campaign: { label: c.label, opensAt: c.opensAt, closesAt: c.closesAt, config: c.config },
    courses: repartition(c).map(({ wishes, ...x }) => x),
    groups: R.getGroups(c.id),
    rooms: R.getRooms(c.id),
    responses,
  });
});

export default router;
