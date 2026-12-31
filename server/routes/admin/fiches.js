/** Fiche d’un enseignant ouverte par l’équipe, et fiches de vœux Excel (modèle, import). */
import { Router } from 'express';
import { db, nowIso } from '../../db/connection.js';
import { buildFicheRouter } from '../teacher.js';
import * as R from '../../lib/responses.js';
import { buildFicheWorkbook, parseFicheWorkbook, norm as normText } from '../../lib/excelFiche.js';
import { campaignOf } from './common.js';
import { teacherRows } from './teachers.js';
import { buildDepartmentFiche, ficheSemesters } from '../../lib/ficheDepartement.js';
import { getSetting, setSetting } from '../../lib/settings.js';
import { courseGroups } from '../../../shared/schemas.js';

const router = Router();

/* ---------- fiche d'un enseignant ouverte par l'équipe programme ---------- */

const ficheRouter = buildFicheRouter({ asAdmin: true });
router.use('/fiches/:teacherId', (req, res, next) => {
  const t = db.prepare('SELECT id FROM teachers WHERE id = ?').get(Number(req.params.teacherId));
  if (!t) return res.status(404).json({ error: 'not_found' });
  req.teacherId = t.id;
  req.campaignId = campaignOf().id;
  next();
}, ficheRouter);

/* ---------- croisement : toutes les déclarations d'une ressource, côte à côte ---------- */

router.get('/declarations', (req, res) => {
  const c = campaignOf();
  const courseId = Number(req.query.courseId);
  const course = R.getCourses(c.id).find((x) => x.id === courseId);
  if (!course) return res.status(404).json({ error: 'not_found' });
  const name = (t) => `${t.last_name} ${t.first_name}`;
  const teachers = new Map(db.prepare('SELECT id, last_name, first_name FROM teachers').all().map((t) => [t.id, t]));
  const out = new Map();
  const entry = (id) => {
    if (!out.has(id)) {
      const t = teachers.get(id);
      if (!t) return null;
      out.set(id, { teacherId: id, name: name(t), state: 'not_started', submittedAt: null, wish: null, assigned: [], citedBy: [] });
    }
    return out.get(id);
  };
  for (const { teacher_id: id } of db.prepare('SELECT teacher_id FROM responses WHERE campaign_id = ?').all(c.id)) {
    const r = R.getResponse(id, c.id);
    const wish = r.draft?.wishes?.find((w) => w.courseId === courseId);
    if (!wish) continue;
    const e = entry(id);
    if (!e) continue;
    const codeOf = (id) => (id ? R.getCourses(c.id).find((x) => x.id === id)?.code : null);
    Object.assign(e, { state: r.state, submittedAt: r.submittedAt, wish: { ...wish, afterCode: codeOf(wish.afterCourseId), parallelCode: codeOf(wish.parallelWith?.courseId) } });
    for (const other of wish.coTeacherIds || []) entry(other)?.citedBy.push(id);
  }
  // affectations du tableau de répartition
  for (const a of db.prepare('SELECT type, group_name AS groupName, teacher_id AS teacherId, hours FROM assignments WHERE campaign_id = ? AND course_id = ?').all(c.id, courseId)) {
    entry(a.teacherId)?.assigned.push({ type: a.type, group: a.groupName, hours: a.hours });
  }
  const list = [...out.values()].map((e) => ({ ...e, citedBy: [...new Set(e.citedBy)].map((id) => out.get(id)?.name).filter(Boolean) }));
  list.sort((x, y) => Number(!x.wish) - Number(!y.wish) || x.name.localeCompare(y.name));
  const groups = Object.fromEntries(['TD', 'TP'].map((type) => [type, courseGroups(c.config.groupList, course, type).map((g) => g.name)]));
  res.json({ course: { id: course.id, code: course.code, title: course.title, semester: course.semester, pnCm: course.pnCm, pnTd: course.pnTd, pnTp: course.pnTp }, groups, teachers: list });
});

/* ---------- fiche de vœux Excel ---------- */

router.get('/excel/fiche.xlsx', async (req, res) => {
  const c = campaignOf();
  const courses = R.getCourses(c.id, { activeOnly: true });
  let teacher = null;
  let draft = null;
  if (req.query.teacherId) {
    const t = db.prepare('SELECT * FROM teachers WHERE id = ?').get(Number(req.query.teacherId));
    if (!t) return res.status(404).json({ error: 'not_found' });
    teacher = { id: t.id, lastName: t.last_name, firstName: t.first_name, email: t.email, contactEmail: t.contact_email, phone: t.phone };
    draft = R.getResponse(t.id, c.id).draft;
  }
  // Par défaut : modèle de l'application (plusieurs onglets, listes fermées). ?format=departement : fiche du département (un onglet).
  let buf;
  let label = '';
  if (req.query.format !== 'departement') buf = await buildFicheWorkbook({ campaign: c, courses, teacher, draft });
  else {
    const o = ficheOptions(c);
    ({ buffer: buf } = await buildDepartmentFiche({ campaign: c, courses, teacher, draft, contact: o.contact, semesters: o.semesters }));
    label = ` ${ficheSemesters(c.config, o.semesters).keep.map((s) => s.key).join('-')}`;
  }
  const name = teacher ? `Fiche de voeux${label} - ${teacher.lastName} ${teacher.firstName}` : `Fiche de voeux${label}`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name.normalize('NFD').replace(/[^\w .-]/g, '')}.xlsx"`);
  res.send(Buffer.from(buf));
});

/* ---------- réglages de la fiche du département : semestres demandés, destinataires ---------- */

function ficheOptions(c) {
  let semesters = [];
  try { semesters = JSON.parse(getSetting('fiche:semesters') || '[]'); } catch { /* réglage illisible : tous */ }
  const active = ficheSemesters(c.config, []).active.map((s) => s.key);
  semesters = Array.isArray(semesters) ? semesters.filter((k) => active.includes(k)) : [];
  return { contact: getSetting('fiche:contact') || '', semesters: semesters.length ? semesters : active, active, closesAt: c.closesAt };
}

router.get('/excel/options', (req, res) => res.json(ficheOptions(campaignOf())));

router.put('/excel/options', (req, res) => {
  const c = campaignOf();
  const active = ficheSemesters(c.config, []).active.map((s) => s.key);
  const sem = Array.isArray(req.body?.semesters) ? req.body.semesters.filter((k) => active.includes(k)) : [];
  if (!sem.length) return res.status(422).json({ error: 'invalid', message: 'Choisissez au moins un semestre.' });
  const contact = String(req.body?.contact ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  setSetting('fiche:semesters', sem.length === active.length ? '' : JSON.stringify(sem));
  setSetting('fiche:contact', contact);
  res.json(ficheOptions(c));
});

/** Import : { file: base64, filename, teacherId?, confirm? }. Sans confirm → aperçu seulement. */
router.post('/excel/import', async (req, res) => {
  const c = campaignOf();
  const b64 = String(req.body?.file || '');
  if (!b64 || b64.length > 14_000_000) return res.status(422).json({ error: 'invalid', message: 'Fichier absent ou trop volumineux (10 Mo maximum).' });
  let parsed;
  try {
    parsed = await parseFicheWorkbook(Buffer.from(b64, 'base64'), { campaign: c, courses: R.getCourses(c.id, { activeOnly: true }), allCourses: R.getCourses(c.id) });
  } catch (e) {
    return res.status(422).json({ error: 'invalid', message: e.message });
  }
  const { teacher: tx, teacherIdHint, draft, issues, validation } = parsed;
  // Qui est l'enseignant ? choix explicite > e-mail > fiche pré-remplie (si le nom concorde) > nom
  const all = db.prepare('SELECT * FROM teachers').all();
  const sameName = (x) => tx.lastName && normText(x.last_name) === normText(tx.lastName) && (!tx.firstName || normText(x.first_name) === normText(tx.firstName));
  let t = null;
  if (req.body?.teacherId) t = all.find((x) => x.id === Number(req.body.teacherId)) || null;
  if (!t && tx.email) t = all.find((x) => x.email?.toLowerCase() === tx.email || x.contact_email?.toLowerCase() === tx.email) || null;
  if (!t && teacherIdHint) {
    const h = all.find((x) => x.id === teacherIdHint);
    if (h && (!tx.lastName || sameName(h))) t = h;
    else if (h) issues.push(`Fiche préparée pour ${h.last_name} ${h.first_name}, mais remplie au nom de ${tx.lastName} ${tx.firstName} : choisissez l’enseignant.`);
  }
  if (!t && tx.lastName) {
    const same = all.filter(sameName);
    if (same.length === 1) [t] = same;
    else if (same.length > 1) issues.push(`Plusieurs enseignants s’appellent ${tx.lastName} : choisissez le bon.`);
  }
  // Nom composé ou d'usage (« TEBOUL » / « TEBOUL-FARADJI ») avec le même prénom : proposé, à vérifier.
  if (!t && tx.lastName && tx.firstName) {
    const parts = (v) => normText(v).split(/[\s\-()]+/).filter((x) => x.length > 1);
    const mine = parts(tx.lastName);
    const near = all.filter((x) => normText(x.first_name) === normText(tx.firstName) && parts(x.last_name).some((p) => mine.includes(p)));
    if (near.length === 1) {
      [t] = near;
      issues.push(`Fiche au nom de ${tx.lastName} ${tx.firstName}, rattachée à ${t.last_name} ${t.first_name} (nom proche) : vérifiez.`);
    }
  }
  // Enseignant absent de la liste : créé à partir de la fiche (nom, prénom, e-mail), puis sa fiche est importée.
  if (!t && req.body?.confirm && req.body?.createTeacher) {
    const lastName = String(req.body.lastName ?? tx.lastName ?? '').trim().slice(0, 80);
    const firstName = String(req.body.firstName ?? tx.firstName ?? '').trim().slice(0, 80) || '-';
    const email = String(req.body.email ?? tx.email ?? '').trim().toLowerCase().slice(0, 254);
    if (!lastName) return res.status(422).json({ error: 'invalid', message: 'Nom de l’enseignant absent de la fiche : saisissez-le.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(422).json({ error: 'invalid', message: 'Adresse e-mail absente ou invalide : saisissez-la.' });
    if (all.some((x) => x.email?.toLowerCase() === email)) return res.status(409).json({ error: 'conflict', message: `Un enseignant a déjà l’adresse ${email} : choisissez-le dans la liste.` });
    const phone = String(req.body.phone ?? tx.phone ?? '').trim().slice(0, 30) || null;
    const id = Number(db.prepare('INSERT INTO teachers (last_name, first_name, email, phone) VALUES (?, ?, ?, ?)').run(lastName, firstName, email, phone).lastInsertRowid);
    t = db.prepare('SELECT * FROM teachers WHERE id = ?').get(id);
    all.push(t);
  }
  const current = t ? R.getResponse(t.id, c.id) : null;
  const summary = {
    filename: String(req.body?.filename || ''),
    teacher: t ? { id: t.id, name: `${t.last_name} ${t.first_name}`, state: current.state } : null,
    found: { ...tx, status: c.config.statuses.find((x) => x.value === draft.teacherStatus)?.label || '' },
    wishes: draft.wishes.length,
    interventions: draft.wishes.reduce((n, w) => n + w.interventions.length, 0),
    slots: Object.keys(draft.availability).length,
    issues,
    errors: validation.errors.map((e) => e.message),
    warnings: validation.warnings.map((e) => e.message),
    saved: false,
  };
  if (!req.body?.confirm || !t) return res.json(summary);
  // E-mail de contact : seulement s'il est valide et n'appartient pas à un autre enseignant.
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(tx.email) && !all.some((x) => x.id !== t.id && (x.email?.toLowerCase() === tx.email || x.contact_email?.toLowerCase() === tx.email));
  db.prepare('UPDATE teachers SET contact_email = COALESCE(?, contact_email), phone = COALESCE(NULLIF(?, \'\'), phone), updated_at = ? WHERE id = ?').run(emailOk ? tx.email : null, tx.phone.slice(0, 30), nowIso(), t.id);
  // Statut, employeur, autres engagements : absents ou vides dans la fiche → ceux déjà connus sont gardés.
  const prev = current?.draft || {};
  if (!draft.teacherStatus) draft.teacherStatus = prev.teacherStatus ?? null;
  if (!draft.mainEmployer) draft.mainEmployer = prev.mainEmployer || '';
  if (!draft.otherCommitments) draft.otherCommitments = prev.otherCommitments || '';
  // Champs absents du modèle Excel : repris de la fiche existante.
  if (!draft.availabilityHours?.length) draft.availabilityHours = prev.availabilityHours || [];
  if (!draft.availabilityPatterns?.length) draft.availabilityPatterns = prev.availabilityPatterns || [];
  const before = current?.draft?.wishes || [];
  for (const w of draft.wishes) {
    const old = before.find((x) => x.courseId === w.courseId);
    if (!old) continue;
    w.preferredRooms = old.preferredRooms || [];
    w.afterCourseId = old.afterCourseId ?? null;
    w.extraHoursReason = old.extraHoursReason || '';
    if (!w.roomNote) w.roomNote = old.roomNote || '';
  }
  R.saveDraft(t.id, c.id, draft, c.config);
  db.prepare('UPDATE responses SET submitted_at = NULL WHERE teacher_id = ? AND campaign_id = ?').run(t.id, c.id);
  res.json({ ...summary, saved: true, teachers: teacherRows(c) });
});

export default router;
