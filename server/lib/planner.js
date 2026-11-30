/**
 * Proposition d'emploi du temps, niveau par niveau (BUT1, BUT2, BUT3).
 *
 * Point de départ : le tableau de répartition (qui fait quoi, combien d'heures, pour quel groupe).
 * Chaque affectation est découpée en séances (durée de séance de la fiche de vœux), étalées sur les
 * semaines de cours du semestre selon le rythme demandé, puis placées une à une sur un créneau :
 *
 *  Contraintes strictes : enseignant, groupes (un CM occupe tous les groupes, un TD ses TP) et salle
 *  libres ; créneau non « Impossible » ; ni jour férié, ni absence déclarée ; semaines choisies,
 *  « disponible à partir de », 8h00, heure d'arrivée / de fin.
 *  Préférences (score) : même créneau d'une semaine à l'autre, créneaux « Préféré », éviter « À éviter »,
 *  nombre de jours de présence maximum, salles retenues dans la fiche.
 *
 * Les séances verrouillées et celles des autres niveaux sont conservées et comptent comme occupées.
 * Ce qui ne trouve pas de place est listé pour être placé à la main.
 */
import { db } from '../db/connection.js';
import * as R from './responses.js';
import { slotKey } from '../../shared/schemas.js';
import { activeSemesters, weekBeforeStart } from '../../shared/levels.js';

const NEED_FEATURE = { projector: 'projector', computer: 'computer', hybrid: 'hybrid' };
const toMin = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const slotStart = (s) => s.split('-')[0];
const slotEnd = (s) => s.split('-')[1];

export function dateOf(monday, dayIndex) {
  const d = new Date(`${monday}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dayIndex);
  return d.toISOString().slice(0, 10);
}

/** Toutes les données utiles au planning d'une campagne. */
export function loadContext(campaignId) {
  const campaign = R.getCampaign(campaignId);
  const cfg = campaign.config;
  const courses = new Map(R.getCourses(campaignId).map((c) => [c.id, c]));
  const teachers = new Map(db.prepare('SELECT id, last_name, first_name, email FROM teachers').all().map((t) => [t.id, t]));
  const assignments = db.prepare('SELECT id, course_id AS courseId, type, group_name AS groupName, teacher_id AS teacherId, hours FROM assignments WHERE campaign_id = ?').all(campaignId);
  const drafts = new Map();
  for (const r of db.prepare('SELECT teacher_id, data FROM responses WHERE campaign_id = ?').all(campaignId)) {
    try {
      drafts.set(r.teacher_id, JSON.parse(r.data || 'null'));
    } catch { /* fiche illisible : ignorée */ }
  }
  const rooms = R.getRooms(campaignId);
  const groups = cfg.groupList;
  const levels = activeSemesters(cfg); // [{ key: 'S1', level: 'BUT1', start }]
  return { campaign, cfg, courses, teachers, assignments, drafts, rooms, groups, levels };
}

/** Semaines de cours d'un niveau (n° de semaine, dans l'ordre du calendrier). */
export function levelWeeks(cfg, level) {
  return cfg.weeks.filter((w) => w.kind === 'teaching' && !weekBeforeStart(w.monday, level.start));
}

/** « Atomes » de public : la plus petite division (TP, sinon TD). Deux séances partageant un atome ne peuvent pas se chevaucher. */
function audienceAtoms(a, course, groups) {
  const sem = groups.filter((g) => g.semester === course.semester);
  const scoped = course.parcours ? sem.filter((g) => !g.parcours || g.parcours === course.parcours) : sem;
  const atomsOfTd = (td) => {
    const tps = sem.filter((g) => g.type === 'TP' && g.parentName === td.name);
    return tps.length ? tps.map((g) => `${course.semester}:${g.name}`) : [`${course.semester}:${td.name}`];
  };
  const orphanTps = (list) => list.filter((g) => g.type === 'TP' && !sem.some((t) => t.type === 'TD' && t.name === g.parentName)).map((g) => `${course.semester}:${g.name}`);
  if (a.type === 'CM' || !a.groupName) {
    const tds = scoped.filter((g) => g.type === 'TD');
    const atoms = [...tds.flatMap(atomsOfTd), ...orphanTps(scoped)];
    return atoms.length ? atoms : [`${course.semester}:*`];
  }
  const g = sem.find((x) => x.name === a.groupName);
  if (g?.type === 'TD') return atomsOfTd(g);
  return [`${course.semester}:${a.groupName}`];
}

function audienceSizeOf(a, course, groups) {
  const sem = groups.filter((g) => g.semester === course.semester && (!course.parcours || !g.parcours || g.parcours === course.parcours));
  if (a.type === 'CM' || !a.groupName) return sem.filter((g) => g.type === 'TD').reduce((s, g) => s + (g.size || 0), 0);
  return sem.find((g) => g.name === a.groupName)?.size || 0;
}

/** Ce que la fiche de vœux dit de cette affectation : durée de séance, rythme, semaines, salles. */
function wishFor(draft, a) {
  const w = draft?.wishes?.find((x) => x.courseId === a.courseId);
  const iv = w?.interventions?.find((x) => x.type === a.type);
  return { wish: w, iv };
}

/** Description lisible d'une affectation. */
export function describe(ctx, a) {
  const c = ctx.courses.get(a.courseId);
  const t = ctx.teachers.get(a.teacherId);
  return {
    assignmentId: a.id,
    code: c?.code, apogee: c?.apogee, title: c?.title, semester: c?.semester, type: a.type,
    group: a.groupName || (c?.parcours ? `${c.semester} ${c.parcours}` : `${c?.semester} promo`),
    teacher: t ? `${t.last_name} ${t.first_name}` : '?',
    teacherId: a.teacherId,
  };
}

/** Nombre de séances et durée d'une affectation. */
export function sessionPlan(ctx, a) {
  const { iv } = wishFor(ctx.drafts.get(a.teacherId), a);
  const length = iv?.sessionLength || (a.type === 'CM' ? 2 : 1.5);
  return { length, count: Math.max(0, Math.ceil((a.hours || 0) / length - 1e-9)), rhythm: iv?.rhythm || 'weekly' };
}

/**
 * Génère la proposition pour un niveau.
 * @returns {{ placed: number, unplaced: Array<{...describe, missing, reason}> }}
 */
export function generate(campaignId, levelKey) {
  const ctx = loadContext(campaignId);
  const { cfg, courses, rooms, groups } = ctx;
  const level = ctx.levels.find((l) => l.level === levelKey);
  if (!level) throw new Error('Niveau inconnu.');
  const weeks = levelWeeks(cfg, level);
  const weekIdx = new Map(weeks.map((w, i) => [w.week, i]));
  const holidays = new Set((cfg.publicHolidays || []).map((h) => h.date));

  const mine = ctx.assignments.filter((a) => courses.get(a.courseId)?.semester === level.key && a.hours > 0);
  const mineIds = new Set(mine.map((a) => a.id));

  // Repartir de zéro pour ce niveau, en gardant les séances verrouillées.
  const all = db.prepare('SELECT * FROM placements WHERE campaign_id = ?').all(campaignId);
  const drop = all.filter((p) => mineIds.has(p.assignment_id) && !p.locked);
  const del = db.prepare('DELETE FROM placements WHERE id = ?');
  db.transaction(() => drop.forEach((p) => del.run(p.id)))();
  const kept = all.filter((p) => !drop.includes(p));

  // Occupation
  const busy = new Set();
  const atomsCache = new Map();
  const byId = new Map(ctx.assignments.map((a) => [a.id, a]));
  const atomsOf = (a) => {
    if (!atomsCache.has(a.id)) atomsCache.set(a.id, audienceAtoms(a, courses.get(a.courseId), groups));
    return atomsCache.get(a.id);
  };
  const occupy = (a, w, d, s, room, on = true) => {
    const keys = [`T${a.teacherId}`, ...atomsOf(a).map((x) => `G${x}`), ...(room ? [`R${room}`] : [])];
    for (const k of keys) (on ? busy.add.bind(busy) : busy.delete.bind(busy))(`${k}|${w}|${d}|${s}`);
  };
  const teacherDays = new Map(); // `${tid}|${w}` -> Set(day)
  const groupLoad = new Map(); // `${atome}|${w}|${d}` -> séances ce jour-là
  const loadOf = (a, w, d) => Math.max(0, ...atomsOf(a).map((x) => groupLoad.get(`${x}|${w}|${d}`) || 0));
  const addLoad = (a, w, d) => atomsOf(a).forEach((x) => groupLoad.set(`${x}|${w}|${d}`, (groupLoad.get(`${x}|${w}|${d}`) || 0) + 1));
  const markDay = (tid, w, d) => {
    const k = `${tid}|${w}`;
    if (!teacherDays.has(k)) teacherDays.set(k, new Set());
    teacherDays.get(k).add(d);
  };
  const placedCount = new Map();
  for (const p of kept) {
    const a = byId.get(p.assignment_id);
    if (!a || !courses.get(a.courseId)) continue;
    occupy(a, p.week, p.day, p.slot, p.room);
    markDay(a.teacherId, p.week, p.day);
    addLoad(a, p.week, p.day);
    placedCount.set(a.id, (placedCount.get(a.id) || 0) + 1);
  }

  const ins = db.prepare('INSERT INTO placements (campaign_id, assignment_id, week, day, slot, room) VALUES (?, ?, ?, ?, ?, ?)');
  const unplaced = [];
  let placed = 0;

  // Préparation de chaque affectation : créneaux permis, semaines visées.
  const jobs = mine.map((a) => {
    const course = courses.get(a.courseId);
    const draft = ctx.drafts.get(a.teacherId) || {};
    const { wish, iv } = wishFor(draft, a);
    const plan = sessionPlan(ctx, a);
    const org = draft.organisation || {};
    const avail = draft.availability || {};
    const allowed = [];
    for (const [di, d] of cfg.days.entries()) {
      for (const s of cfg.slots) {
        const lvl = avail[slotKey(d.key, s)];
        if (lvl === 'unavailable') continue;
        if (org.earliestStart && toMin(slotStart(s)) < toMin(org.earliestStart)) continue;
        if (org.latestEnd && toMin(slotEnd(s)) > toMin(org.latestEnd)) continue;
        allowed.push({ d: d.key, di, s, score: lvl === 'preferred' ? 3 : lvl === 'avoid' ? -4 : 0 });
      }
    }
    let wk = weeks.map((w) => w.week);
    if (iv && !iv.anyWeeks && iv.weeks?.length) {
      const chosen = wk.filter((w) => iv.weeks.includes(w));
      if (chosen.length) wk = chosen;
    }
    if (draft.availableFromWeek && weekIdx.has(draft.availableFromWeek)) wk = wk.filter((w) => weekIdx.get(w) >= weekIdx.get(draft.availableFromWeek));
    // Séquence de semaines selon le rythme
    const perWeek = plan.rhythm === 'twice' || plan.rhythm === 'block' ? 2 : 1;
    const step = plan.rhythm === 'biweekly' ? 2 : 1;
    const order = [...wk.filter((_, i) => i % step === 0), ...wk.filter((_, i) => i % step !== 0)];
    const target = [];
    const remaining = plan.count - (placedCount.get(a.id) || 0);
    for (let pass = 0; target.length < remaining && pass < 4 && order.length; pass += 1) {
      for (const w of order) {
        for (let k = 0; k < perWeek && target.length < remaining; k += 1) target.push(w);
        if (target.length >= remaining) break;
      }
    }
    const needs = (wish?.rooms || []).map((r) => NEED_FEATURE[r]).filter(Boolean);
    const size = audienceSizeOf(a, course, groups);
    const roomCandidates = rooms
      .filter((r) => needs.every((f) => r.features.includes(f)) && (!size || !r.capacity || r.capacity >= size))
      .map((r) => ({ r, pref: (wish?.preferredRooms || []).includes(r.name) ? 0 : 1, fit: r.capacity ? r.capacity - size : 999 }))
      .sort((x, y) => x.pref - y.pref || x.fit - y.fit)
      .map((x) => x.r);
    const exceptions = (draft.exceptions || []).filter((e) => e.from);
    return { a, course, plan, org, allowed, wk, target, remaining, roomCandidates, exceptions, size };
  });
  // Les plus contraints d'abord : CM, peu de créneaux permis, beaucoup de séances.
  jobs.sort((x, y) => (x.a.type === 'CM' ? 0 : 1) - (y.a.type === 'CM' ? 0 : 1) || x.allowed.length - y.allowed.length || y.remaining - x.remaining);

  const weekOf = new Map(cfg.weeks.map((w) => [w.week, w]));
  const free = (job, w, d, s) => {
    const { a } = job;
    if (busy.has(`T${a.teacherId}|${w}|${d}|${s}`)) return false;
    return atomsOf(a).every((x) => !busy.has(`G${x}|${w}|${d}|${s}`));
  };
  const blockedDate = (job, w, di) => {
    const date = dateOf(weekOf.get(w).monday, di);
    if (holidays.has(date)) return true;
    return job.exceptions.some((e) => date >= e.from && date <= (e.to || e.from));
  };
  const pickRoom = (job, w, d, s) => {
    const key = slotKey(d, s);
    return job.roomCandidates.find((r) => !r.busy[key] && !busy.has(`R${r.name}|${w}|${d}|${s}`))?.name ?? null;
  };

  db.transaction(() => {
    for (const job of jobs) {
      const { a } = job;
      const usual = new Map(); // `${d}|${s}` -> nombre de semaines où l'affectation y est déjà
      let done = 0;
      const tryWeek = (w) => {
        const days = teacherDays.get(`${a.teacherId}|${w}`) || new Set();
        let best = null;
        for (const c of job.allowed) {
          if (!free(job, w, c.d, c.s) || blockedDate(job, w, c.di)) continue;
          const room = pickRoom(job, w, c.d, c.s);
          if (job.roomCandidates.length && !room) continue;
          let score = c.score + 5 * (usual.get(`${c.d}|${c.s}`) || 0);
          if (!days.has(c.d)) score -= job.org.maxDays && days.size >= job.org.maxDays ? 8 : 1;
          if (!room) score -= 2;
          // Journées équilibrées pour les étudiants, pause de midi et fin de journée épargnées
          score -= 1.5 * loadOf(a, w, c.d);
          if (c.s.startsWith('12:')) score -= 2.5;
          if (toMin(slotStart(c.s)) >= 17 * 60) score -= 1.5;
          if (!best || score > best.score) best = { ...c, room, score };
        }
        if (!best) return false;
        ins.run(campaignId, a.id, w, best.d, best.s, best.room);
        occupy(a, w, best.d, best.s, best.room);
        markDay(a.teacherId, w, best.d);
        addLoad(a, w, best.d);
        usual.set(`${best.d}|${best.s}`, (usual.get(`${best.d}|${best.s}`) || 0) + 1);
        done += 1;
        return true;
      };
      const missed = [];
      for (const w of job.target) if (!tryWeek(w)) missed.push(w);
      // Rattrapage : n'importe quelle semaine permise
      for (const w of job.wk) {
        if (done >= job.remaining) break;
        if (missed.length) tryWeek(w);
      }
      placed += done;
      const missing = job.remaining - done;
      if (missing > 0) {
        let reason = 'Créneaux déjà pris (enseignant, groupe ou salle) sur les semaines possibles.';
        if (!job.allowed.length) reason = 'Aucun créneau possible dans la fiche de l’enseignant (disponibilités, horaires).';
        else if (!job.wk.length) reason = 'Aucune semaine de cours disponible (calendrier, semaines choisies, date de début).';
        else if (!job.target.length) reason = 'Pas assez de semaines pour le rythme demandé.';
        else if (rooms.length && !job.roomCandidates.length) reason = `Aucune salle ne convient (effectif ${job.size}, équipements demandés).`;
        unplaced.push({ ...describe(ctx, a), missing, reason });
      }
    }
  })();
  return { placed, unplaced };
}

/** Écarts par affectation pour un niveau : séances prévues / placées. */
export function coverage(ctx, levelKey) {
  const level = ctx.levels.find((l) => l.level === levelKey);
  const counts = new Map(db.prepare('SELECT assignment_id AS id, COUNT(*) AS n FROM placements WHERE campaign_id = ? GROUP BY assignment_id').all(ctx.campaign.id).map((r) => [r.id, r.n]));
  return ctx.assignments
    .filter((a) => ctx.courses.get(a.courseId)?.semester === level?.key && a.hours > 0)
    .map((a) => ({ ...describe(ctx, a), planned: sessionPlan(ctx, a).count, placed: counts.get(a.id) || 0 }))
    .filter((x) => x.placed < x.planned);
}

/** Conflits d'une séance placée à (w, d, s, room) : liste de messages (vide = possible). */
export function conflictsFor(ctx, placementId, a, w, d, s, room) {
  const course = ctx.courses.get(a.courseId);
  const atoms = new Set(audienceAtoms(a, course, ctx.groups));
  const out = [];
  const others = db.prepare('SELECT * FROM placements WHERE campaign_id = ? AND week = ? AND day = ? AND slot = ? AND id <> ?').all(ctx.campaign.id, w, d, s, placementId || 0);
  const byId = new Map(ctx.assignments.map((x) => [x.id, x]));
  for (const p of others) {
    const b = byId.get(p.assignment_id);
    if (!b) continue;
    const desc = describe(ctx, b);
    if (b.teacherId === a.teacherId) out.push(`${desc.teacher} a déjà ${desc.code} ${desc.type} sur ce créneau.`);
    const c2 = ctx.courses.get(b.courseId);
    if (c2 && audienceAtoms(b, c2, ctx.groups).some((x) => atoms.has(x))) out.push(`Le groupe a déjà ${desc.code} ${desc.type} (${desc.group}).`);
    if (room && p.room === room) out.push(`La salle ${room} est prise par ${desc.code} ${desc.type}.`);
  }
  const r = ctx.rooms.find((x) => x.name === room);
  if (r?.busy?.[slotKey(d, s)]) out.push(`La salle ${room} est occupée sur ce créneau (planning des salles).`);
  const draft = ctx.drafts.get(a.teacherId);
  if (draft?.availability?.[slotKey(d, s)] === 'unavailable') out.push('L’enseignant a indiqué ce créneau comme impossible.');
  const wk = ctx.cfg.weeks.find((x) => x.week === w);
  const di = ctx.cfg.days.findIndex((x) => x.key === d);
  if (wk && di >= 0) {
    const date = dateOf(wk.monday, di);
    if ((ctx.cfg.publicHolidays || []).some((h) => h.date === date)) out.push('Jour férié.');
    if ((draft?.exceptions || []).some((e) => e.from && date >= e.from && date <= (e.to || e.from))) out.push('L’enseignant est absent ce jour-là.');
  }
  return [...new Set(out)];
}

/* ======================= Export Hyperplanning ======================= */

const DAY_FR = { MON: 'Lundi', TUE: 'Mardi', WED: 'Mercredi', THU: 'Jeudi', FRI: 'Vendredi', SAT: 'Samedi' };
const hpTime = (hhmm) => hhmm.replace(':', 'h');
const hpDuration = (s) => {
  const m = toMin(slotEnd(s)) - toMin(slotStart(s));
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
};
const frDate = (iso) => iso.split('-').reverse().join('/');

export const HP_COLUMNS = {
  matiere: { label: 'Matière (code Apogée, sinon code)', get: (r) => r.apogee || r.code },
  code: { label: 'Code programme', get: (r) => r.code },
  libelle: { label: 'Libellé de la matière', get: (r) => r.title },
  type: { label: 'Type (CM, TD, TP)', get: (r) => r.type },
  enseignant: { label: 'Enseignant (NOM Prénom)', get: (r) => r.teacher },
  email: { label: 'E-mail de l’enseignant', get: (r) => r.email },
  promotion: { label: 'Promotion (BUT1…)', get: (r) => r.level },
  semestre: { label: 'Semestre', get: (r) => r.semester },
  groupe: { label: 'Groupe / TD', get: (r) => r.group },
  salle: { label: 'Salle', get: (r) => r.room || '' },
  jour: { label: 'Jour', get: (r) => DAY_FR[r.day] || r.day },
  debut: { label: 'Heure de début (08h30)', get: (r) => hpTime(slotStart(r.slot)) },
  fin: { label: 'Heure de fin', get: (r) => hpTime(slotEnd(r.slot)) },
  duree: { label: 'Durée (1h30)', get: (r) => hpDuration(r.slot) },
  semaines: { label: 'Semaines (37,38,39)', get: (r) => r.weeks.join(',') },
  premiere: { label: 'Date de la 1re séance', get: (r) => frDate(r.firstDate) },
  derniere: { label: 'Date de la dernière séance', get: (r) => frDate(r.lastDate) },
  nb: { label: 'Nombre de séances', get: (r) => r.weeks.length },
};
export const HP_DEFAULT = { columns: ['matiere', 'libelle', 'type', 'enseignant', 'groupe', 'salle', 'jour', 'debut', 'duree', 'semaines'], separator: ';', perSession: false };

/**
 * Lignes d'export : une ligne par cours régulier (même affectation, jour, heure, salle) avec la liste
 * des semaines — c'est ce qu'attend l'import « cours » d'Hyperplanning. perSession : une ligne par séance.
 */
export function exportRows(campaignId, levelKey, { perSession = false } = {}) {
  const ctx = loadContext(campaignId);
  const levelOfSem = new Map(ctx.levels.map((l) => [l.key, l.level]));
  const byId = new Map(ctx.assignments.map((a) => [a.id, a]));
  const weekBy = new Map(ctx.cfg.weeks.map((w, i) => [w.week, { ...w, i }]));
  const dayIdx = new Map(ctx.cfg.days.map((d, i) => [d.key, i]));
  const rows = new Map();
  const ps = db.prepare('SELECT * FROM placements WHERE campaign_id = ?').all(campaignId);
  for (const p of ps) {
    const a = byId.get(p.assignment_id);
    if (!a) continue;
    const d = describe(ctx, a);
    const lvl = levelOfSem.get(d.semester);
    if (levelKey && levelKey !== 'all' && lvl !== levelKey) continue;
    const key = perSession ? p.id : `${a.id}|${p.day}|${p.slot}|${p.room || ''}`;
    if (!rows.has(key)) rows.set(key, { ...d, level: lvl, email: ctx.teachers.get(a.teacherId)?.email || '', day: p.day, slot: p.slot, room: p.room, weeks: [] });
    rows.get(key).weeks.push(p.week);
  }
  const out = [...rows.values()];
  for (const r of out) {
    r.weeks.sort((x, y) => (weekBy.get(x)?.i ?? 0) - (weekBy.get(y)?.i ?? 0));
    const date = (w) => (weekBy.get(w) ? dateOf(weekBy.get(w).monday, dayIdx.get(r.day) || 0) : '');
    r.firstDate = date(r.weeks[0]);
    r.lastDate = date(r.weeks.at(-1));
  }
  return out.sort((x, y) => (x.level || '').localeCompare(y.level || '') || x.code.localeCompare(y.code) || x.type.localeCompare(y.type) || x.group.localeCompare(y.group));
}
