/** Tableau de répartition : ressources, affectations, propositions depuis les fiches. */
import { safeJson } from '../../lib/safe.js';
import { Router } from 'express';
import { z } from 'zod';
import { db, nowIso } from '../../db/connection.js';
import * as R from '../../lib/responses.js';
import { campaignOf, conflict, isUnique, num, optNum, parse, splitRows, str } from './common.js';
import { courseGroups, cmAudience, cmPart, withCmPart } from '../../../shared/schemas.js';

const router = Router();

/* ---------- tableau de répartition ---------- */

export function repartition(c) {
  const courses = R.getCourses(c.id);
  const groups = R.getGroups(c.id);
  const teachers = new Map(db.prepare('SELECT id, last_name, first_name FROM teachers').all().map((t) => [t.id, `${t.last_name} ${t.first_name}`]));
  const wishRows = db
    .prepare(
      `SELECT w.course_id, w.type, w.groups, w.any_groups, w.hours_per_group, w.priority, r.teacher_id, r.state
         FROM wishes w JOIN responses r ON r.id = w.response_id WHERE r.campaign_id = ?`
    )
    .all(c.id);
  const assignRows = db.prepare('SELECT * FROM assignments WHERE campaign_id = ?').all(c.id);

  return courses.map((course) => {
    const td = courseGroups(groups, course, 'TD');
    const tp = courseGroups(groups, course, 'TP');
    const scope = [...td, ...tp];
    // CM partagé en plusieurs publics (TD1-TD3 / TD4-TD5) : le volume CM est dû pour chacun
    // (un CM assuré à deux enseignants, « #2 », reste un seul public)
    const cmSections = new Set(assignRows.filter((a) => a.course_id === course.id && a.type === 'CM').map((a) => cmAudience(a.group_name))).size;
    const need = {
      CM: course.pnCm != null ? course.pnCm * Math.max(1, cmSections) : null,
      TD: course.pnTd != null ? course.pnTd * td.length : null,
      TP: course.pnTp != null ? course.pnTp * tp.length : null,
    };
    const wishes = wishRows
      .filter((w) => w.course_id === course.id)
      .map((w) => {
        const g = safeJson(w.groups, [], 'groupes d’un vœu') || [];
        const n = w.type === 'CM' ? 1 : g.length || w.any_groups || 0;
        return {
          teacherId: w.teacher_id, teacher: teachers.get(w.teacher_id), state: w.state, type: w.type, priority: w.priority,
          groups: g, anyGroups: w.any_groups, hoursPerGroup: w.hours_per_group, hours: w.hours_per_group * n,
        };
      });
    const requested = { CM: 0, TD: 0, TP: 0 };
    for (const w of wishes) requested[w.type] += w.hours;
    const assignments = assignRows
      .filter((a) => a.course_id === course.id)
      .map((a) => ({ id: a.id, syncGroup: a.sync_group ?? null, type: a.type, groupName: a.group_name, teacherId: a.teacher_id, teacher: teachers.get(a.teacher_id), hours: a.hours, updatedAt: a.updated_at, perWeek: a.per_week ?? null }));
    const assigned = { CM: 0, TD: 0, TP: 0 };
    for (const a of assignments) assigned[a.type] += a.hours;
    const known = new Set(scope.map((g) => g.name));
    // « TD1#2 » : un 2e enseignant sur le groupe TD1 (SAÉ à plusieurs) — pas un groupe disparu
    const orphanAssignments = assignments.filter((a) => a.type !== 'CM' && !known.has(cmAudience(a.groupName)));
    return { ...course, groupsTD: td.map((g) => g.name), groupsTP: tp.map((g) => g.name), need, requested, assigned, wishes, assignments, orphanAssignments };
  });
}

router.get('/courses', (_req, res) => {
  const c = campaignOf();
  res.json({
    courses: repartition(c),
    teachers: db.prepare('SELECT id, last_name AS lastName, first_name AS firstName FROM teachers ORDER BY last_name').all(),
    semesters: c.config.allSemesters,
    parcours: c.config.parcours,
  });
});

const courseSchema = z.object({
  code: str(40).min(1, 'Code obligatoire'),
  apogee: str(40).nullable().optional(),
  title: str(200).min(1, 'Intitulé obligatoire'),
  semester: str(10).min(1),
  parcours: str(20).nullable().optional(),
  kind: z.enum(['R', 'SAE']),
  pnCm: optNum,
  pnTd: optNum,
  pnTp: optNum,
  toConfirm: z.boolean().optional(),
});
const courseArgs = (c, d) => [d.code, d.apogee || null, d.title, d.semester, d.parcours || null, d.kind, d.pnCm ?? null, d.pnTd ?? null, d.pnTp ?? null, d.toConfirm ? 1 : 0];

router.post('/courses', (req, res) => {
  const c = campaignOf();
  const d = parse(courseSchema, req.body, res);
  if (!d) return;
  try {
    db.prepare(
      `INSERT INTO courses (code, apogee_code, title, semester, parcours, kind, pn_cm, pn_td, pn_tp, to_confirm, campaign_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(...courseArgs(c, d), c.id);
  } catch (e) {
    if (isUnique(e)) return conflict(res, `Le code ${d.code} existe déjà.`);
    throw e;
  }
  res.json({ courses: repartition(c) });
});

router.put('/courses/:id', (req, res) => {
  const c = campaignOf();
  const d = parse(courseSchema, req.body, res);
  if (!d) return;
  try {
    db.prepare(
      `UPDATE courses SET code = ?, apogee_code = ?, title = ?, semester = ?, parcours = ?, kind = ?, pn_cm = ?, pn_td = ?, pn_tp = ?, to_confirm = ?
        WHERE id = ? AND campaign_id = ?`
    ).run(...courseArgs(c, d), Number(req.params.id), c.id);
  } catch (e) {
    if (isUnique(e)) return conflict(res, `Le code ${d.code} existe déjà.`);
    throw e;
  }
  res.json({ courses: repartition(c) });
});

router.delete('/courses/:id', (req, res) => {
  const c = campaignOf();
  const id = Number(req.params.id);
  db.transaction(() => {
    db.prepare('DELETE FROM courses WHERE id = ? AND campaign_id = ?').run(id, c.id);
    R.purgeCourseFromResponses(c.id, id); // les fiches ne gardent pas de vœu « fantôme »
  })();
  res.json({ courses: repartition(c) });
});

/**
 * Import d'un tableau collé : Code ; Code Apogée ; Intitulé ; Semestre ; Parcours ; CM ; TD ; TP
 * (une ligne d'en-tête est ignorée). Les codes existants sont mis à jour.
 */
router.post('/courses/import', (req, res) => {
  const c = campaignOf();
  const sems = new Set(c.config.allSemesters.map((s) => s.key));
  const parcours = new Set(Object.keys(c.config.parcours));
  let added = 0;
  let updated = 0;
  const errors = [];
  db.transaction(() => {
    splitRows(req.body?.text).forEach((cols, i) => {
      const [code, apogee, title, semester, parc, cm, td, tp] = cols;
      if (!code || /^code/i.test(code)) return;
      const sem = String(semester || '').toUpperCase().replace(/\s/g, '');
      if (!title) return errors.push(`Ligne ${i + 1} : intitulé manquant.`);
      if (!sems.has(sem)) return errors.push(`Ligne ${i + 1} : semestre « ${semester} » inconnu (${[...sems].join(', ')}).`);
      const p = String(parc || '').toUpperCase().trim();
      if (p && !parcours.has(p) && !/^(TC|TRONC)/.test(p)) return errors.push(`Ligne ${i + 1} : parcours « ${parc} » inconnu.`);
      const d = {
        code, apogee: apogee || null, title, semester: sem, parcours: p && parcours.has(p) ? p : null,
        kind: /^SA/i.test(code) ? 'SAE' : 'R', pnCm: num(cm), pnTd: num(td), pnTp: num(tp), toConfirm: false,
      };
      const existing = db.prepare('SELECT id FROM courses WHERE campaign_id = ? AND code = ?').get(c.id, code);
      if (existing) {
        db.prepare(
          `UPDATE courses SET code = ?, apogee_code = ?, title = ?, semester = ?, parcours = ?, kind = ?, pn_cm = ?, pn_td = ?, pn_tp = ?, to_confirm = ? WHERE id = ?`
        ).run(...courseArgs(c, d), existing.id);
        updated += 1;
      } else {
        db.prepare(
          `INSERT INTO courses (code, apogee_code, title, semester, parcours, kind, pn_cm, pn_td, pn_tp, to_confirm, campaign_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(...courseArgs(c, d), c.id);
        added += 1;
      }
    });
  })();
  res.json({ added, updated, errors, courses: repartition(c) });
});

const assignmentSchema = z.object({
  courseId: z.number().int().positive(),
  type: z.enum(['CM', 'TD', 'TP']),
  groupName: str(200).default(''),
  teacherId: z.number().int().positive().nullable(),
  hours: z.number().min(0).max(500).default(0),
  perWeek: z.number().int().min(1).max(5).nullable().optional(), // séances par semaine autorisées (vide = norme)
});

/**
 * Groupes en parallèle : deux affectations (groupes différents, enseignants différents) dont les séances doivent
 * avoir lieu au même moment. with = { type, groupName } d'une autre affectation de la même ressource, ou null (seul).
 */
const parallelSchema = z.object({
  courseId: z.number().int().positive(),
  type: z.enum(['TD', 'TP']),
  groupName: str(40),
  with: z.object({ type: z.enum(['TD', 'TP']), groupName: str(40) }).nullable(),
});
router.put('/assignments/parallel', (req, res) => {
  const c = campaignOf();
  const b = parse(parallelSchema, req.body, res);
  if (!b) return;
  const find = (type, group) => db.prepare('SELECT * FROM assignments WHERE campaign_id = ? AND course_id = ? AND type = ? AND group_name = ?').get(c.id, b.courseId, type, group);
  const me = find(b.type, b.groupName);
  if (!me) return res.status(404).json({ error: 'not_found', message: 'Affectez d’abord un enseignant à ce groupe.' });
  db.transaction(() => {
    const old = me.sync_group;
    db.prepare('UPDATE assignments SET sync_group = NULL WHERE id = ?').run(me.id);
    // Un groupe parallèle réduit à une seule affectation n'a plus de sens.
    if (old && db.prepare('SELECT COUNT(*) n FROM assignments WHERE sync_group = ?').get(old).n < 2) db.prepare('UPDATE assignments SET sync_group = NULL WHERE sync_group = ?').run(old);
    if (b.with) {
      const other = find(b.with.type, b.with.groupName);
      if (!other || other.id === me.id) throw Object.assign(new Error('Affectation à mettre en parallèle introuvable.'), { status: 404, expose: true });
      if (other.teacher_id && other.teacher_id === me.teacher_id) throw Object.assign(new Error('Un même enseignant ne peut pas être devant deux groupes en même temps.'), { status: 422, expose: true });
      const key = other.sync_group || Math.min(me.id, other.id);
      db.prepare('UPDATE assignments SET sync_group = ? WHERE id IN (?, ?)').run(key, me.id, other.id);
    }
  })();
  res.json({ course: repartition(c).find((x) => x.id === b.courseId) });
});

/**
 * Public d'un CM : '' = toute la promotion (ou tout le parcours) ; sinon une partie des TD, « TD1,TD2,TD3 »
 * (dans l'ordre des groupes). Tous les TD cochés = toute la promotion.
 */
function cmGroupName(campaignId, courseId, raw) {
  const part = cmPart(raw); // 2e enseignant du même CM : « #2 » gardé
  const course = R.getCourses(campaignId).find((x) => x.id === courseId);
  if (!course) return '';
  const aud = cmAudience(raw);
  if (!aud) return withCmPart('', part);
  const tds = courseGroups(R.getGroups(campaignId), course, 'TD', { lang: false }).map((g) => g.name);
  const wanted = new Set(aud.split(',').map((x) => x.trim()).filter(Boolean));
  const list = tds.filter((n) => wanted.has(n));
  return withCmPart(!list.length || list.length === tds.length ? '' : list.join(','), part);
}

/** Change les groupes d'un CM déjà affecté (séances gardées). */
router.put('/assignments/cm-groups', (req, res) => {
  const c = campaignOf();
  const b = parse(z.object({ courseId: z.number().int().positive(), from: str(200).default(''), to: str(200).default('') }), req.body, res);
  if (!b) return;
  const from = cmGroupName(c.id, b.courseId, b.from) || b.from;
  const to = cmGroupName(c.id, b.courseId, b.to);
  const me = db.prepare("SELECT id FROM assignments WHERE campaign_id = ? AND course_id = ? AND type = 'CM' AND group_name = ?").get(c.id, b.courseId, from);
  if (!me) return res.status(404).json({ error: 'not_found', message: 'CM introuvable : affectez d’abord un enseignant.' });
  if (to !== from && db.prepare("SELECT 1 FROM assignments WHERE campaign_id = ? AND course_id = ? AND type = 'CM' AND group_name = ?").get(c.id, b.courseId, to)) {
    return conflict(res, 'Un autre CM de cette ressource a déjà exactement ces groupes.');
  }
  db.prepare('UPDATE assignments SET group_name = ?, updated_at = ? WHERE id = ?').run(to, nowIso(), me.id);
  res.json({ course: repartition(c).find((x) => x.id === b.courseId) });
});

router.put('/assignments', (req, res) => {
  const c = campaignOf();
  const a = parse(assignmentSchema, req.body, res);
  if (!a) return;
  const groupName = a.type === 'CM' ? cmGroupName(c.id, a.courseId, a.groupName) : a.groupName;
  // Vue périmée (un collègue a modifié cette affectation entre-temps) : refus plutôt qu'écrasement.
  if (req.body && 'baseUpdatedAt' in req.body) {
    const cur = db.prepare('SELECT updated_at FROM assignments WHERE course_id = ? AND type = ? AND group_name = ? AND campaign_id = ?').get(a.courseId, a.type, groupName, c.id);
    if ((cur?.updated_at ?? null) !== (req.body.baseUpdatedAt ?? null)) {
      return res.status(409).json({ error: 'conflict', message: 'Cette affectation vient d’être modifiée par un collègue : la page a été actualisée, vérifiez puis recommencez.', course: repartition(c).find((x) => x.id === a.courseId) });
    }
  }
  if (!db.prepare('SELECT 1 FROM courses WHERE id = ? AND campaign_id = ?').get(a.courseId, c.id)) return res.status(404).json({ error: 'not_found', message: 'Ressource introuvable.' });
  if (a.teacherId !== null && !db.prepare('SELECT 1 FROM teachers WHERE id = ?').get(a.teacherId)) return res.status(404).json({ error: 'not_found', message: 'Enseignant introuvable.' });
  const prev = db.prepare('SELECT id, teacher_id FROM assignments WHERE course_id = ? AND type = ? AND group_name = ? AND campaign_id = ?').get(a.courseId, a.type, groupName, c.id);
  // Nouvel enseignant : ses séances non verrouillées sont retirées de l'emploi du temps (à régénérer) ;
  // les verrouillées restent et apparaissent en conflit si besoin.
  if (prev && a.teacherId !== null && prev.teacher_id !== a.teacherId) db.prepare('DELETE FROM placements WHERE assignment_id = ? AND locked = 0').run(prev.id);
  if (a.teacherId === null) {
    db.prepare('DELETE FROM assignments WHERE course_id = ? AND type = ? AND group_name = ? AND campaign_id = ?').run(a.courseId, a.type, groupName, c.id);
  } else {
    db.prepare(
      `INSERT INTO assignments (campaign_id, course_id, type, group_name, teacher_id, hours, updated_at, per_week) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (course_id, type, group_name) DO UPDATE SET teacher_id = excluded.teacher_id, hours = excluded.hours, updated_at = excluded.updated_at,
         per_week = CASE WHEN ? THEN excluded.per_week ELSE assignments.per_week END`
    ).run(c.id, a.courseId, a.type, groupName, a.teacherId, a.hours, nowIso(), a.perWeek ?? null, a.perWeek !== undefined ? 1 : 0);
  }
  res.json({ course: repartition(c).find((x) => x.id === a.courseId) });
});

/* ---------- propositions d'affectation depuis les fiches reçues ---------- */

/**
 * Pour chaque CM et chaque groupe encore sans enseignant, propose qui l'a demandé dans une fiche reçue
 * (état « envoyée »). Les vœux sur des groupes précis passent d'abord ; les vœux « indifférent n »
 * complètent ensuite les groupes restants. Plusieurs candidats pour le même groupe → « à arbitrer ».
 * Les fiches encore en brouillon (y compris les imports Excel non validés) ne sont pas utilisées.
 */
export function proposals(c) {
  const rows = repartition(c);
  const active = new Set(c.config.semesters.map((s) => s.key));
  const drafts = db.prepare("SELECT COUNT(*) AS n FROM responses WHERE campaign_id = ? AND state = 'draft'").get(c.id).n;
  // Pour départager : disponibilités déclarées et heures déjà affectées de chaque enseignant.
  const avail = new Map();
  for (const r of db.prepare('SELECT teacher_id, data FROM responses WHERE campaign_id = ?').all(c.id)) {
    try {
      const a = safeJson(r.data, {}, 'fiche enseignant')?.availability || {};
      avail.set(r.teacher_id, Object.values(a).filter((v) => v === 'preferred' || v === 'possible').length);
    } catch { /* fiche illisible */ }
  }
  const assigned = new Map(db.prepare('SELECT teacher_id, SUM(hours) AS h FROM assignments WHERE campaign_id = ? GROUP BY teacher_id').all(c.id).map((r) => [r.teacher_id, r.h || 0]));
  // Priorité fixée par l'équipe (Suivi des réponses) ; vide = 3 (normale).
  const prio = new Map(db.prepare('SELECT id, priority FROM teachers').all().map((t) => [t.id, t.priority]));
  const rankOf = (w) => {
    const slots = avail.get(w.teacherId) ?? 0;
    const h = assigned.get(w.teacherId) ?? 0;
    const p = prio.get(w.teacherId);
    // élevée (1) passe avant moyenne (vide), qui passe avant faible (5) ; puis disponibilités et heures déjà affectées
    const score = -10 * (p ?? 3) + slots / 8 - h / 60;
    const label = p === 1 ? 'priorité élevée' : p === 5 ? 'priorité faible' : 'priorité moyenne';
    return { score, why: `${label} · ${slots} créneau(x) disponible(s) · ${Math.round(h)} h déjà affectées` };
  };
  const items = [];
  for (const course of rows) {
    if (!active.has(course.semester)) continue;
    const received = course.wishes.filter((w) => w.state === 'submitted');
    if (!received.length) continue;
    const taken = new Set(course.assignments.map((a) => `${a.type}|${a.groupName}`));
    for (const type of ['CM', 'TD', 'TP']) {
      const wishes = received.filter((w) => w.type === type);
      if (!wishes.length) continue;
      const slots = type === 'CM' ? [''] : type === 'TD' ? course.groupsTD : course.groupsTP;
      const pn = type === 'CM' ? course.pnCm : type === 'TD' ? course.pnTd : course.pnTp;
      const free = slots.filter((g) => !taken.has(`${type}|${g}`));
      const plan = new Map(free.map((g) => [g, []]));
      // 1. groupes demandés nommément (le CM compte comme « demandé »)
      for (const w of wishes) {
        const named = type === 'CM' ? [''] : w.groups;
        for (const g of named) if (plan.has(g)) plan.get(g).push({ w, how: 'demandé' });
      }
      // 2. « indifférent n » : complète les groupes encore vides, n par enseignant
      for (const w of wishes.filter((x) => type !== 'CM' && !x.groups.length && x.anyGroups)) {
        let left = w.anyGroups;
        for (const g of free) {
          if (!left) break;
          if (plan.get(g).length) continue;
          plan.get(g).push({ w, how: 'indifférent' });
          left -= 1;
        }
      }
      for (const [g, cands] of plan) {
        if (!cands.length) continue;
        // Classement des candidats : rang du vœu dans sa fiche, disponibilités, heures déjà affectées.
        const uniq = [...new Map(cands.map((x) => [x.w.teacherId, x])).values()]
          .map((x) => ({ ...x, rank: rankOf(x.w) }))
          .sort((p, q) => q.rank.score - p.rank.score);
        const best = uniq[0];
        items.push({
          courseId: course.id, code: course.code, title: course.title, semester: course.semester, type, group: g,
          teacherId: best.w.teacherId, teacher: best.w.teacher, how: best.how,
          hours: best.w.hoursPerGroup || pn || 0, pn,
          why: best.rank.why,
          alternatives: uniq.map((x) => ({ teacherId: x.w.teacherId, teacher: x.w.teacher, hours: x.w.hoursPerGroup || pn || 0, why: x.rank.why })),
          conflict: uniq.length > 1,
        });
      }
    }
  }
  return { items, drafts };
}

router.get('/repartition/proposals', (_req, res) => res.json(proposals(campaignOf())));

/** Valide les propositions cochées. Une affectation déjà saisie n'est jamais remplacée. */
router.post('/repartition/apply', (req, res) => {
  const c = campaignOf();
  const items = z.array(z.object({
    courseId: z.number().int().positive(), type: z.enum(['CM', 'TD', 'TP']), group: str(40),
    teacherId: z.number().int().positive(), hours: z.number().min(0).max(1000),
  })).max(2000).safeParse(req.body?.items);
  if (!items.success) return res.status(422).json({ error: 'invalid', message: 'Propositions invalides.' });
  let created = 0;
  let skipped = 0;
  db.transaction(() => {
    for (const it of items.data) {
      const groupName = it.type === 'CM' ? '' : it.group;
      if (!db.prepare('SELECT 1 FROM courses WHERE id = ? AND campaign_id = ?').get(it.courseId, c.id)) { skipped += 1; continue; }
      if (!db.prepare('SELECT 1 FROM teachers WHERE id = ?').get(it.teacherId)) { skipped += 1; continue; }
      const r = db.prepare(
        `INSERT INTO assignments (campaign_id, course_id, type, group_name, teacher_id, hours, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (course_id, type, group_name) DO NOTHING`
      ).run(c.id, it.courseId, it.type, groupName, it.teacherId, it.hours, nowIso());
      if (r.changes) created += 1;
      else skipped += 1;
    }
  })();
  res.json({ created, skipped, courses: repartition(c), ...proposals(c) });
});

export default router;
