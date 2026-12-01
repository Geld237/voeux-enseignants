/** Enseignants, invitations et liens personnels (onglet Suivi des réponses). */
import { Router } from 'express';
import { z } from 'zod';
import { db, nowIso } from '../../db/connection.js';
import { inviteTeachers } from '../../lib/invitations.js';
import { equivalentTD } from '../../../shared/schemas.js';
import { issueToken } from '../../lib/tokens.js';
import { campaignOf, conflict, isUnique, parse, splitRows, str } from './common.js';

const router = Router();

/* ---------- enseignants ---------- */

export function teacherRows(c) {
  const rows = db
    .prepare(
      `SELECT t.id, t.last_name AS lastName, t.first_name AS firstName, t.email, t.contact_email AS contactEmail, t.phone, t.priority,
              COALESCE(r.state, 'not_started') AS state, r.submitted_at AS submittedAt, r.updated_at AS updatedAt, r.data,
              (SELECT MAX(sent_at) FROM email_log e WHERE e.teacher_id = t.id AND e.kind = 'invitation' AND e.status IN ('sent', 'queued')) AS invitedAt
         FROM teachers t LEFT JOIN responses r ON r.teacher_id = t.id AND r.campaign_id = ?
        ORDER BY t.last_name, t.first_name`
    )
    .all(c.id);
  const assigned = new Map();
  for (const a of db.prepare('SELECT teacher_id, type, hours FROM assignments WHERE campaign_id = ?').all(c.id)) {
    const k = c.config.coefficients[a.type.toLowerCase()] ?? 1;
    assigned.set(a.teacher_id, (assigned.get(a.teacher_id) || 0) + a.hours * k);
  }
  return rows.map(({ data, ...t }) => {
    const d = data ? JSON.parse(data) : null;
    const st = c.config.statuses.find((x) => x.value === d?.teacherStatus);
    return {
      ...t,
      serviceHours: st?.serviceHours ?? null,
      maxHours: st?.maxHours ?? null,
      teacherStatus: d?.teacherStatus ?? null,
      requestedEqTD: d ? equivalentTD(d.wishes || [], c.config.coefficients) : 0,
      assignedEqTD: Math.round((assigned.get(t.id) || 0) * 100) / 100,
    };
  });
}

router.get('/teachers', (_req, res) => {
  const c = campaignOf();
  res.json({ teachers: teacherRows(c), statuses: c.config.statuses });
});

const teacherSchema = z.object({
  lastName: str(80).min(1, 'Nom obligatoire'),
  firstName: str(80).min(1, 'Prénom obligatoire'),
  email: str(254).email('E-mail invalide'),
});

router.post('/teachers', (req, res) => {
  const t = parse(teacherSchema, req.body, res);
  if (!t) return;
  try {
    db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(t.lastName, t.firstName, t.email.toLowerCase());
  } catch (e) {
    if (isUnique(e)) return conflict(res, 'Cet e-mail existe déjà.');
    throw e;
  }
  res.json({ teachers: teacherRows(campaignOf()) });
});

router.post('/teachers/import', (req, res) => {
  const rows = splitRows(req.body?.text);
  let added = 0;
  let updated = 0;
  const errors = [];
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  db.transaction(() => {
    rows.forEach((cols, i) => {
      const email = cols.find((c) => emailRe.test(c));
      if (!email) {
        if (i === 0) return; // ligne d'en-tête
        errors.push(`Ligne ${i + 1} : pas d'adresse e-mail.`);
        return;
      }
      const names = cols.filter((c) => c !== email && c);
      const [lastName = '', firstName = ''] = names;
      if (!lastName) {
        errors.push(`Ligne ${i + 1} : nom manquant.`);
        return;
      }
      const existing = db.prepare('SELECT id FROM teachers WHERE email = ?').get(email.toLowerCase());
      if (existing) {
        db.prepare('UPDATE teachers SET last_name = ?, first_name = ?, updated_at = ? WHERE id = ?').run(lastName, firstName, nowIso(), existing.id);
        updated += 1;
      } else {
        db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)').run(lastName, firstName, email.toLowerCase());
        added += 1;
      }
    });
  })();
  res.json({ added, updated, errors, teachers: teacherRows(campaignOf()) });
});

router.delete('/teachers/:id', (req, res) => {
  db.prepare('DELETE FROM teachers WHERE id = ?').run(Number(req.params.id));
  res.json({ teachers: teacherRows(campaignOf()) });
});

router.post('/invite', async (req, res) => {
  const c = campaignOf();
  let ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : [];
  if (req.body?.mode === 'all') ids = db.prepare('SELECT id FROM teachers').all().map((t) => t.id);
  if (req.body?.mode === 'pending') ids = teacherRows(c).filter((t) => t.state !== 'submitted').map((t) => t.id);
  const r = await inviteTeachers(c, ids);
  res.json({ ...r, teachers: teacherRows(c) });
});

/** Liens de plusieurs enseignants d'un coup (« Nom Prénom : lien »), à coller dans un e-mail ou un tableau. */
/** Priorité de l'enseignant fixée par l'équipe (1 = la plus haute ; vide = normale) : départage les vœux concurrents. */
router.put('/teachers/:id/priority', (req, res) => {
  const p = req.body?.priority;
  if (p !== null && !(Number.isInteger(p) && p >= 1 && p <= 5)) return res.status(422).json({ error: 'invalid', message: 'Priorité de 1 à 5, ou vide.' });
  db.prepare('UPDATE teachers SET priority = ?, updated_at = ? WHERE id = ?').run(p, nowIso(), Number(req.params.id));
  res.json({ teachers: teacherRows(campaignOf()) });
});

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
