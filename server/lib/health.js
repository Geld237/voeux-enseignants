/**
 * Autodiagnostic : recalcule, sans rien modifier, ce qu'affiche chaque écran de l'espace équipe.
 * Utilisé par la surveillance automatique (toutes les heures), après chaque mise en ligne,
 * et dans Réglages › Diagnostic. Si un écran ne peut plus s'afficher, on le sait avant les utilisateurs.
 */
import { db } from '../db/connection.js';
import * as R from './responses.js';
import * as P from './planner.js';
import { audience } from './messages.js';
import { teacherRows } from '../routes/admin/teachers.js';
import { repartition, proposals } from '../routes/admin/repartition.js';

export function runHealthChecks() {
  const checks = [];
  const check = (name, fn) => {
    const t0 = Date.now();
    try {
      fn();
      checks.push({ name, ok: true, ms: Date.now() - t0 });
    } catch (e) {
      checks.push({ name, ok: false, ms: Date.now() - t0, error: String(e?.message || e).slice(0, 300) });
    }
  };
  let c = null;
  check('Base de données', () => db.prepare('SELECT 1').get());
  check('Campagne en cours', () => {
    c = R.getCurrentCampaign();
    if (!c) throw new Error('aucune campagne');
  });
  if (c) {
    check('Suivi des réponses', () => teacherRows(c));
    check('Messages', () => audience(c));
    check('Fiches des enseignants', () => {
      for (const t of db.prepare('SELECT teacher_id FROM responses WHERE campaign_id = ?').all(c.id)) R.getResponse(t.teacher_id, c.id);
    });
    check('Répartition', () => repartition(c));
    check('Propositions', () => proposals(c));
    check('Groupes et salles', () => { R.getGroups(c.id); R.getRooms(c.id); R.getCourses(c.id); });
    check('Emploi du temps', () => {
      const ctx = P.loadContext(c.id);
      for (const l of ctx.levels) { P.coverage(ctx, l.level); P.tally(ctx, l.level); }
    });
  }
  return { ok: checks.every((x) => x.ok), at: new Date().toISOString(), checks };
}
