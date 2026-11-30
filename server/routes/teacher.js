/**
 * Espace enseignant (session ouverte par lien unique).
 *   GET  /api/teacher/me        profil, campagne (avec groupes), catalogue, salles, réponse
 *   PUT  /api/teacher/profile   e-mail de contact + téléphone
 *   PUT  /api/teacher/draft     enregistrement automatique du brouillon
 *   POST /api/teacher/submit    validation finale côté serveur + e-mail de confirmation
 */
import { Router } from 'express';
import { db } from '../db/connection.js';
import { requireTeacher } from '../middleware/requireTeacher.js';
import { profileSchema, draftSchema, validateSubmission } from '../../shared/schemas.js';
import * as R from '../lib/responses.js';
import { sendMail, submissionConfirmationEmail } from '../lib/mailer.js';

/**
 * Routes de la fiche, partagées entre :
 * - l'enseignant (session ouverte par son lien) ;
 * - l'équipe programme (asAdmin) qui consulte, corrige ou saisit la fiche à sa place
 *   (fiche reçue sur papier ou en Excel) : pas de blocage campagne close / profil incomplet,
 *   pas d'e-mail de confirmation, envoi possible même incomplet avec { force: true }.
 */
export function buildFicheRouter({ asAdmin = false } = {}) {
const router = Router({ mergeParams: true });
if (!asAdmin) router.use(requireTeacher);

const zodIssues = (error) => error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
const load = (req) => ({ teacher: R.getTeacher(req.teacherId), campaign: R.getCampaign(req.campaignId) });

router.get('/me', (req, res) => {
  const { teacher, campaign } = load(req);
  if (!teacher || !campaign) return res.status(404).json({ error: 'not_found' });
  res.json({
    teacher,
    profileComplete: asAdmin || R.isProfileComplete(teacher),
    adminMode: asAdmin,
    campaign,
    courses: R.getCourses(campaign.id, { activeOnly: true }),
    // Salles : on ne transmet que ce qui sert à la proposition (pas de notes internes).
    rooms: R.getRooms(campaign.id).map(({ note, ...r }) => r),
    response: R.getResponse(teacher.id, campaign.id),
  });
});

router.put('/profile', (req, res) => {
  const parsed = profileSchema.safeParse(req.body);
  if (!parsed.success) return res.status(422).json({ error: 'validation', issues: zodIssues(parsed.error) });
  R.updateProfile(req.teacherId, parsed.data);
  const teacher = R.getTeacher(req.teacherId);
  res.json({ teacher, profileComplete: R.isProfileComplete(teacher) });
});

router.put('/draft', (req, res) => {
  const { teacher, campaign } = load(req);
  if (!asAdmin && !campaign.isOpen) return res.status(403).json({ error: 'campaign_closed' });
  if (!asAdmin && !R.isProfileComplete(teacher)) return res.status(409).json({ error: 'profile_incomplete' });
  const { baseUpdatedAt, ...body } = req.body || {};
  const parsed = draftSchema.safeParse(body);
  if (!parsed.success) return res.status(422).json({ error: 'validation', issues: zodIssues(parsed.error) });
  // Fiche modifiée entre-temps (autre onglet, autre appareil) : on refuse d'écraser.
  const current = R.getResponse(teacher.id, campaign.id);
  if (baseUpdatedAt !== undefined && current.updatedAt && baseUpdatedAt !== current.updatedAt) {
    return res.status(409).json({ error: 'conflict', message: 'Votre fiche a été modifiée dans un autre onglet ou sur un autre appareil.' });
  }
  // Enseignements supprimés entre-temps du catalogue : ignorés plutôt que bloquants.
  const updatedAt = R.saveDraft(teacher.id, campaign.id, R.sanitizeDraft(parsed.data, campaign.id), campaign.config);
  // Correction par l'équipe programme d'une fiche déjà reçue : elle reste « reçue ».
  if (asAdmin && current.state === 'submitted') {
    db.prepare("UPDATE responses SET state = 'submitted' WHERE teacher_id = ? AND campaign_id = ?").run(teacher.id, campaign.id);
    return res.json({ ok: true, state: 'submitted', updatedAt });
  }
  res.json({ ok: true, state: 'draft', updatedAt });
});

router.post('/submit', async (req, res) => {
  const { teacher, campaign } = load(req);
  if (!asAdmin && !campaign.isOpen) return res.status(403).json({ error: 'campaign_closed' });
  const response = R.getResponse(teacher.id, campaign.id);
  if (!response.draft) return res.status(422).json({ error: 'validation', errors: [{ step: 'wishes', message: 'Formulaire vide.' }] });
  const courses = R.getCourses(campaign.id, { activeOnly: true });
  const { errors, warnings } = validateSubmission(response.draft, {
    config: campaign.config,
    courses,
    profile: { contactEmail: teacher.contactEmail ?? '', phone: teacher.phone ?? '' },
  });
  if (errors.length && !(asAdmin && req.body?.force)) return res.status(422).json({ error: 'validation', errors, warnings });
  const submittedAt = R.markSubmitted(teacher.id, campaign.id);
  if (asAdmin) return res.json({ ok: true, state: 'submitted', submittedAt, warnings, incomplete: errors.length > 0 });
  const mail = submissionConfirmationEmail({
    teacher: { first_name: teacher.firstName },
    campaign: { label: campaign.label, closes_at: campaign.closesAt },
    summary: R.summarize(response.draft, courses, campaign.config),
  });
  const mailed = await sendMail({ teacherId: teacher.id, kind: 'confirmation', to: teacher.contactEmail || teacher.email, ...mail });
  res.json({ ok: true, state: 'submitted', submittedAt, warnings, mailed: mailed === 'sent' });
});

return router;
}

export default buildFicheRouter();
