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

/** « Atomes » de public : la plus petite division (TP, sinon TD). Deux séances partageant un atome ne peuvent pas se chevaucher.
 *  L'atome « S1:* » représente la promotion entière : le CM l'occupe, et un groupe inconnu de l'onglet Groupes aussi,
 *  pour qu'il ne puisse jamais avoir cours en même temps que le CM. */
export function audienceAtoms(a, course, groups) {
  const sem = groups.filter((g) => g.semester === course.semester);
  const scoped = course.parcours ? sem.filter((g) => !g.parcours || g.parcours === course.parcours) : sem;
  const all = `${course.semester}:*`;
  const atomsOfTd = (td) => {
    const tps = sem.filter((g) => g.type === 'TP' && g.parentName === td.name);
    return tps.length ? tps.map((g) => `${course.semester}:${g.name}`) : [`${course.semester}:${td.name}`];
  };
  const orphanTps = (list) => list.filter((g) => g.type === 'TP' && !sem.some((t) => t.type === 'TD' && t.name === g.parentName)).map((g) => `${course.semester}:${g.name}`);
  if (a.type === 'CM' || !a.groupName) {
    const tds = scoped.filter((g) => g.type === 'TD');
    return [...tds.flatMap(atomsOfTd), ...orphanTps(scoped), all];
  }
  const g = sem.find((x) => x.name === a.groupName);
  if (g?.type === 'TD') return atomsOfTd(g);
  if (g) return [`${course.semester}:${a.groupName}`];
  return [`${course.semester}:${a.groupName}`, all];
}

export function audienceSizeOf(a, course, groups) {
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
    teacherHp: t ? `${t.last_name.toLocaleUpperCase('fr-FR')} ${t.first_name}` : '?',
    teacherId: a.teacherId,
  };
}

/** Durée réelle d'un créneau, en heures. */
export const slotHours = (s) => (toMin(slotEnd(s)) - toMin(slotStart(s))) / 60;
const TOL = 0.25; // un quart d'heure de tolérance

/**
 * Durée de séance souhaitée et rythme. Une séance occupe un créneau de la grille, ou plusieurs créneaux
 * qui se suivent quand la séance demandée est plus longue (3 h, 4 h…). On place jusqu'à atteindre
 * les heures affectées, en comptant la durée réelle des créneaux.
 */
export function sessionPlan(ctx, a) {
  const { iv } = wishFor(ctx.drafts.get(a.teacherId), a);
  const length = iv?.sessionLength || (a.type === 'CM' ? 2 : 1.5);
  return { length, hours: a.hours || 0, rhythm: iv?.rhythm || 'weekly' };
}

/** Blocs de créneaux consécutifs (même jour, sans trou de plus de 15 min) d'au moins `length` heures (tolérance 15 min). */
function blocksFor(slots, length) {
  const out = [];
  for (let i = 0; i < slots.length; i += 1) {
    const block = [slots[i]];
    let h = slotHours(slots[i]);
    let j = i + 1;
    while (h < length - TOL && j < slots.length && toMin(slotStart(slots[j])) - toMin(slotEnd(slots[j - 1])) <= 15) {
      block.push(slots[j]);
      h += slotHours(slots[j]);
      j += 1;
    }
    // Séance courte (≤ 2 h) : un seul créneau suffit, même s'il est un peu plus court que demandé.
    if (h >= length - TOL || block.length === 1) out.push({ slots: block, hours: h });
  }
  return out;
}

/**
 * Règles de la journée de l'enseignant (fiche « Organisation ») pour un bloc candidat :
 * pause déjeuner (30/45/60 min libres entre 11h30 et 14h), quart d'heure entre deux cours,
 * durée maximale d'affilée avec un même groupe.
 */
function respectsDay(job, a, today, c) {
  const start = toMin(slotStart(c.slots[0]));
  const end = toMin(slotEnd(c.slots.at(-1)));
  const all = [...today, { start, end, aid: a.id, atoms: new Set(job.atoms) }].sort((x, y) => x.start - y.start);
  const org = job.org;
  if (org.quarterBreak === 'yes') {
    for (const x of today) {
      if (x.aid === a.id) continue; // créneaux d'une même séance longue : pas de pause entre eux
      const gap = x.start >= end ? x.start - end : start - x.end;
      if (gap >= 0 && gap < 15) return false;
    }
  }
  const lunch = org.lunch && org.lunch !== 'none' ? Number(org.lunch) : 0;
  if (lunch) {
    const W0 = 11 * 60 + 30;
    const W1 = 14 * 60;
    let cursor = W0;
    let best = 0;
    for (const x of all) {
      if (x.end <= W0 || x.start >= W1) continue;
      best = Math.max(best, Math.max(W0, x.start) - cursor);
      cursor = Math.max(cursor, Math.min(W1, x.end));
    }
    best = Math.max(best, W1 - cursor);
    if (best < lunch) return false;
  }
  if (org.maxSameGroup) {
    // Chaîne de cours sans vraie coupure (≤ 15 min) avec un public commun, qui contient le bloc candidat
    const same = all.filter((x) => [...x.atoms].some((t) => job.atomSet.has(t)));
    let chainStart = start;
    let chainEnd = end;
    let grown = true;
    while (grown) {
      grown = false;
      for (const x of same) {
        if (x.end <= chainStart && chainStart - x.end <= 15 && x.start < chainStart) { chainStart = x.start; grown = true; }
        if (x.start >= chainEnd && x.start - chainEnd <= 15 && x.end > chainEnd) { chainEnd = x.end; grown = true; }
      }
    }
    if (chainEnd - chainStart > org.maxSameGroup * 60 + 15) return false;
  }
  return true;
}

/**
 * Génère la proposition pour un niveau.
 * @returns {{ placed: number, placedHours: number, unplaced: Array<{...describe, missing, reason}>, warnings: string[] }}
 */
export function generate(campaignId, levelKey) {
  const ctx = loadContext(campaignId);
  const { cfg, courses, rooms, groups } = ctx;
  const level = ctx.levels.find((l) => l.level === levelKey);
  if (!level) throw new Error('Niveau inconnu.');
  const weeks = levelWeeks(cfg, level);
  const calIdx = new Map(cfg.weeks.map((w, i) => [w.week, i]));
  const holidays = new Set((cfg.publicHolidays || []).map((h) => h.date));

  const ofLevel = ctx.assignments.filter((a) => courses.get(a.courseId)?.semester === level.key);
  const mine = ofLevel.filter((a) => a.hours > 0);
  const levelIds = new Set(ofLevel.map((a) => a.id));

  // Repartir de zéro pour ce niveau, en gardant les séances verrouillées.
  const all = db.prepare('SELECT * FROM placements WHERE campaign_id = ?').all(campaignId);
  const drop = all.filter((p) => levelIds.has(p.assignment_id) && !p.locked);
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
  const occupy = (a, w, d, s, room) => {
    for (const k of [`T${a.teacherId}`, ...atomsOf(a).map((x) => `G${x}`), ...(room ? [`R${room}`] : [])]) busy.add(`${k}|${w}|${d}|${s}`);
  };
  const teacherDays = new Map(); // `${tid}|${w}` -> Set(day)
  const groupLoad = new Map(); // `${atome}|${w}|${d}` -> créneaux ce jour-là
  const loadOf = (a, w, d) => Math.max(0, ...atomsOf(a).map((x) => groupLoad.get(`${x}|${w}|${d}`) || 0));
  const addLoad = (a, w, d) => atomsOf(a).forEach((x) => groupLoad.set(`${x}|${w}|${d}`, (groupLoad.get(`${x}|${w}|${d}`) || 0) + 1));
  const markDay = (tid, w, d) => {
    const k = `${tid}|${w}`;
    if (!teacherDays.has(k)) teacherDays.set(k, new Set());
    teacherDays.get(k).add(d);
  };
  // Journée de chaque enseignant : intervalles (minutes) avec l'affectation et le public, pour les pauses
  // et la durée d'affilée avec un même groupe.
  const dayPlan = new Map(); // `${tid}|${w}|${d}` -> [{ start, end, aid, atoms }]
  const addInterval = (a, w, d, s) => {
    const k = `${a.teacherId}|${w}|${d}`;
    if (!dayPlan.has(k)) dayPlan.set(k, []);
    dayPlan.get(k).push({ start: toMin(slotStart(s)), end: toMin(slotEnd(s)), aid: a.id, atoms: new Set(atomsOf(a)) });
  };
  const placedHours = new Map();
  for (const p of kept) {
    const a = byId.get(p.assignment_id);
    if (!a || !courses.get(a.courseId)) continue;
    occupy(a, p.week, p.day, p.slot, p.room);
    markDay(a.teacherId, p.week, p.day);
    addLoad(a, p.week, p.day);
    addInterval(a, p.week, p.day, p.slot);
    placedHours.set(a.id, (placedHours.get(a.id) || 0) + slotHours(p.slot));
  }

  const ins = db.prepare('INSERT INTO placements (campaign_id, assignment_id, week, day, slot, room) VALUES (?, ?, ?, ?, ?, ?)');
  const unplaced = [];
  const warnings = [];
  let placed = 0;
  let placedH = 0;

  // Préparation de chaque affectation : blocs de créneaux permis, semaines visées.
  const jobs = mine.map((a) => {
    const course = courses.get(a.courseId);
    const draft = ctx.drafts.get(a.teacherId) || {};
    const { wish, iv } = wishFor(draft, a);
    const plan = sessionPlan(ctx, a);
    const org = draft.organisation || {};
    const avail = draft.availability || {};
    const okSlot = (d, s) => {
      const lvl = avail[slotKey(d, s)];
      if (lvl === 'unavailable') return null;
      if (org.earliestStart && toMin(slotStart(s)) < toMin(org.earliestStart)) return null;
      if (org.latestEnd && toMin(slotEnd(s)) > toMin(org.latestEnd)) return null;
      return lvl === 'preferred' ? 3 : lvl === 'avoid' ? -4 : 0;
    };
    const allowed = [];
    for (const [di, d] of cfg.days.entries()) {
      for (const b of blocksFor(cfg.slots, plan.length)) {
        const scores = b.slots.map((s) => okSlot(d.key, s));
        if (scores.some((x) => x === null)) continue;
        allowed.push({ d: d.key, di, slots: b.slots, hours: b.hours, key: `${d.key}|${b.slots[0]}`, score: Math.min(...scores) });
      }
    }
    let wk = weeks.map((w) => w.week);
    if (iv && !iv.anyWeeks && iv.weeks?.length) {
      const chosen = wk.filter((w) => iv.weeks.includes(w));
      if (chosen.length) wk = chosen;
      else warnings.push(`${describe(ctx, a).code} ${a.type} ${describe(ctx, a).group} : aucune des semaines choisies n’est une semaine de cours du niveau, toutes les semaines ont été utilisées.`);
    }
    if (draft.availableFromWeek && calIdx.has(draft.availableFromWeek)) wk = wk.filter((w) => calIdx.get(w) >= calIdx.get(draft.availableFromWeek));
    // Séquence de semaines selon le rythme
    const perWeek = plan.rhythm === 'twice' || plan.rhythm === 'block' ? 2 : 1;
    const step = plan.rhythm === 'biweekly' ? 2 : 1;
    const order = [...wk.filter((_, i) => i % step === 0), ...wk.filter((_, i) => i % step !== 0)];
    const remaining = Math.max(0, plan.hours - (placedHours.get(a.id) || 0));
    const typical = allowed.length ? allowed.reduce((s, x) => s + x.hours, 0) / allowed.length : plan.length;
    const n = Math.ceil((remaining - TOL) / Math.max(typical, 0.5));
    const target = [];
    for (let pass = 0; target.length < n && pass < 4 && order.length; pass += 1) {
      for (const w of order) {
        for (let k = 0; k < perWeek && target.length < n; k += 1) target.push(w);
        if (target.length >= n) break;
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
    const atoms = audienceAtoms(a, course, groups);
    return { a, course, plan, org, allowed, wk, target, remaining, roomCandidates, exceptions, size, atoms, atomSet: new Set(atoms) };
  });
  // Les plus contraints d'abord : CM, peu de créneaux permis, beaucoup d'heures.
  jobs.sort((x, y) => (x.a.type === 'CM' ? 0 : 1) - (y.a.type === 'CM' ? 0 : 1) || x.allowed.length - y.allowed.length || y.remaining - x.remaining);

  const weekOf = new Map(cfg.weeks.map((w) => [w.week, w]));
  const free = (job, w, d, slots) => slots.every((s) => !busy.has(`T${job.a.teacherId}|${w}|${d}|${s}`) && atomsOf(job.a).every((x) => !busy.has(`G${x}|${w}|${d}|${s}`)));
  const blockedDate = (job, w, di) => {
    const date = dateOf(weekOf.get(w).monday, di);
    if (holidays.has(date)) return true;
    if (level.start && date < level.start) return true; // niveau qui commence en milieu de semaine
    return job.exceptions.some((e) => date >= e.from && date <= (e.to || e.from));
  };
  const pickRoom = (job, w, d, slots) =>
    job.roomCandidates.find((r) => slots.every((s) => !r.busy[slotKey(d, s)] && !busy.has(`R${r.name}|${w}|${d}|${s}`)))?.name ?? null;

  db.transaction(() => {
    for (const job of jobs) {
      const { a } = job;
      const usual = new Map(); // bloc -> nombre de semaines où l'affectation y est déjà
      const weeksUsed = new Map();
      let doneH = 0;
      let withoutRoom = 0;
      const tryWeek = (w) => {
        const days = teacherDays.get(`${a.teacherId}|${w}`) || new Set();
        let best = null;
        for (const c of job.allowed) {
          if (!free(job, w, c.d, c.slots) || blockedDate(job, w, c.di)) continue;
          // Nombre de jours de présence maximum : strict
          if (job.org.maxDays && !days.has(c.d) && days.size >= job.org.maxDays) continue;
          const planToday = dayPlan.get(`${a.teacherId}|${w}|${c.d}`) || [];
          if (!respectsDay(job, a, planToday, c)) continue;
          const room = pickRoom(job, w, c.d, c.slots);
          if (job.roomCandidates.length && !room) continue;
          let score = c.score + 5 * (usual.get(c.key) || 0);
          if (!days.has(c.d)) score -= 1;
          // Regrouper sur une même demi-journée (préférence)
          if (job.org.sameHalfDay && planToday.some((x) => (x.start < 13 * 60) === (toMin(slotStart(c.slots[0])) < 13 * 60))) score += 2;
          if (!room) score -= 2;
          // Journées équilibrées pour les étudiants, pause de midi et fin de journée épargnées
          score -= 1.5 * loadOf(a, w, c.d);
          if (c.slots.some((s) => s.startsWith('12:'))) score -= 2.5;
          if (toMin(slotStart(c.slots.at(-1))) >= 17 * 60) score -= 1.5;
          // Dernière séance : préférer un bloc qui n'excède pas trop les heures restantes
          // Durée du bloc proche de la durée de séance demandée (évite de dépasser les heures affectées)
          score -= 2 * Math.abs(c.hours - job.plan.length);
          const left = job.remaining - doneH;
          if (c.hours > left + TOL) score -= Math.min(3, c.hours - left);
          if (!best || score > best.score) best = { ...c, room, score };
        }
        if (!best) return false;
        for (const s of best.slots) {
          ins.run(campaignId, a.id, w, best.d, s, best.room);
          occupy(a, w, best.d, s, best.room);
          addLoad(a, w, best.d);
          addInterval(a, w, best.d, s);
          placed += 1;
        }
        markDay(a.teacherId, w, best.d);
        usual.set(best.key, (usual.get(best.key) || 0) + 1);
        weeksUsed.set(w, (weeksUsed.get(w) || 0) + 1);
        if (!best.room && rooms.length) withoutRoom += 1;
        doneH += best.hours;
        return true;
      };
      const enough = () => doneH >= job.remaining - TOL;
      for (const w of job.target) {
        if (enough()) break;
        tryWeek(w);
      }
      // Rattrapage : d'abord les semaines encore vides pour cette affectation, puis les autres.
      // Une semaine sur deux : jamais deux semaines de cours consécutives.
      const idx = new Map(job.wk.map((w, i) => [w, i]));
      const nextToUsed = (w) => job.plan.rhythm === 'biweekly' && [...weeksUsed.keys()].some((u) => u !== w && Math.abs(idx.get(u) - idx.get(w)) === 1);
      for (const pass of [0, 1, 2]) {
        for (const w of job.wk) {
          if (enough()) break;
          if (pass === 0 && weeksUsed.has(w)) continue;
          if (nextToUsed(w)) continue;
          if (job.plan.rhythm === 'biweekly' && weeksUsed.has(w)) continue;
          tryWeek(w);
        }
      }
      placedH += doneH;
      const label = `${job.course.code} ${a.type} ${describe(ctx, a).group}`;
      const { wish } = wishFor(ctx.drafts.get(a.teacherId), a);
      if (wish && wish.interventions?.[0]?.type === a.type) {
        // Points demandés dans la fiche que le placement automatique ne traite pas : signalés une fois par ressource.
        if (wish.evaluation?.kind && wish.evaluation.kind !== 'none') warnings.push(`${label} : évaluation demandée (${wish.evaluation.kind}${wish.evaluation.duration ? `, ${wish.evaluation.duration} h` : ''}) — séance d’évaluation à placer à la main.`);
        if (wish.coTeachers) warnings.push(`${label} : co-intervention « ${wish.coTeachers} » — à coordonner.`);
        if (wish.roomNote) warnings.push(`${label} : besoin de salle particulier « ${wish.roomNote} » — à vérifier.`);
        if (wish.afterCourseId) warnings.push(`${label} : doit commencer après ${ctx.courses.get(wish.afterCourseId)?.code || 'une autre ressource'} — ordre à vérifier.`);
      }
      if (withoutRoom) warnings.push(`${job.course.code} ${a.type} ${describe(ctx, a).group} : ${withoutRoom} séance(s) sans salle (aucune salle ne convient : effectif ${job.size}, équipements demandés).`);
      const missing = Math.round((job.remaining - doneH) * 100) / 100;
      if (missing > TOL) {
        let reason = 'Créneaux déjà pris (enseignant, groupe ou salle) ou règles de la fiche (jours de présence, pauses, durée d’affilée) sur les semaines possibles.';
        if (!job.allowed.length) reason = 'Aucun créneau possible dans la fiche de l’enseignant (disponibilités, horaires, durée de séance).';
        else if (!job.wk.length) reason = 'Aucune semaine de cours disponible (calendrier, semaines choisies, date de début).';
        else if (rooms.length && !job.roomCandidates.length) reason = `Aucune salle ne convient (effectif ${job.size}, équipements demandés).`;
        unplaced.push({ ...describe(ctx, a), missingHours: missing, reason });
      }
    }
  })();
  return { placed, placedHours: Math.round(placedH * 100) / 100, unplaced, warnings: [...new Set(warnings)] };
}

/** Écarts par affectation pour un niveau : heures affectées / heures placées. */
export function coverage(ctx, levelKey) {
  const level = ctx.levels.find((l) => l.level === levelKey);
  const hours = new Map();
  for (const p of db.prepare('SELECT assignment_id AS id, slot FROM placements WHERE campaign_id = ?').all(ctx.campaign.id)) {
    hours.set(p.id, (hours.get(p.id) || 0) + slotHours(p.slot));
  }
  return ctx.assignments
    .filter((a) => ctx.courses.get(a.courseId)?.semester === level?.key && a.hours > 0)
    .map((a) => ({ ...describe(ctx, a), planned: a.hours, placed: Math.round((hours.get(a.id) || 0) * 100) / 100 }))
    .filter((x) => x.placed < x.planned - TOL);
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
  if (r && course) {
    const size = audienceSizeOf(a, course, ctx.groups);
    if (size && r.capacity && r.capacity < size) out.push(`La salle ${room} (${r.capacity} places) est trop petite pour ${size} étudiants.`);
    const { wish } = wishFor(ctx.drafts.get(a.teacherId), a);
    const missing = (wish?.rooms || []).map((x) => NEED_FEATURE[x]).filter((f) => f && !r.features.includes(f));
    if (missing.length) out.push(`La salle ${room} n’a pas l’équipement demandé.`);
  }
  const draft = ctx.drafts.get(a.teacherId);
  if (draft?.availability?.[slotKey(d, s)] === 'unavailable') out.push('L’enseignant a indiqué ce créneau comme impossible.');
  const org = draft?.organisation || {};
  if (org.earliestStart && toMin(slotStart(s)) < toMin(org.earliestStart)) out.push(`L’enseignant ne peut pas commencer avant ${org.earliestStart.replace(':', 'h')}.`);
  if (org.latestEnd && toMin(slotEnd(s)) > toMin(org.latestEnd)) out.push(`L’enseignant doit finir avant ${org.latestEnd.replace(':', 'h')}.`);
  const level = ctx.levels.find((l) => l.key === course?.semester);
  const wk = ctx.cfg.weeks.find((x) => x.week === w);
  const di = ctx.cfg.days.findIndex((x) => x.key === d);
  if (wk && di >= 0) {
    const date = dateOf(wk.monday, di);
    if ((ctx.cfg.publicHolidays || []).some((h) => h.date === date)) out.push('Jour férié.');
    if (level?.start && date < level.start) out.push(`Avant le début du semestre ${level.key}.`);
    if (wk.kind !== 'teaching') out.push('Ce n’est pas une semaine de cours.');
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

/** label : ce que voit l'équipe ; header : l'en-tête écrit dans le fichier. */
export const HP_COLUMNS = {
  matiere: { label: 'Matière (code Apogée, sinon code)', header: 'Matière', get: (r) => r.apogee || r.code },
  code: { label: 'Code programme', header: 'Code', get: (r) => r.code },
  libelle: { label: 'Libellé de la matière', header: 'Libellé', get: (r) => r.title },
  type: { label: 'Type (CM, TD, TP)', header: 'Type', get: (r) => r.type },
  enseignant: { label: 'Enseignant (NOM Prénom)', header: 'Enseignant', get: (r) => r.teacherHp },
  email: { label: 'E-mail de l’enseignant', header: 'E-mail', get: (r) => r.email },
  promotion: { label: 'Promotion (BUT1…)', header: 'Promotion', get: (r) => r.level },
  semestre: { label: 'Semestre', header: 'Semestre', get: (r) => r.semester },
  groupe: { label: 'Groupe / TD', header: 'Groupe', get: (r) => r.group },
  salle: { label: 'Salle', header: 'Salle', get: (r) => r.room || '' },
  jour: { label: 'Jour', header: 'Jour', get: (r) => DAY_FR[r.day] || r.day },
  debut: { label: 'Heure de début (ex. 08h30)', header: 'Heure de début', get: (r) => hpTime(slotStart(r.slot)) },
  fin: { label: 'Heure de fin', header: 'Heure de fin', get: (r) => hpTime(slotEnd(r.slot)) },
  duree: { label: 'Durée (ex. 1h30)', header: 'Durée', get: (r) => hpDuration(r.slot) },
  semaines: { label: 'Semaines (ex. 37,38,39)', header: 'Semaines', get: (r) => r.weeks.join(',') },
  premiere: { label: 'Date de la 1re séance', header: 'Première séance', get: (r) => frDate(r.firstDate) },
  derniere: { label: 'Date de la dernière séance', header: 'Dernière séance', get: (r) => frDate(r.lastDate) },
  nb: { label: 'Nombre de séances', header: 'Nombre de séances', get: (r) => r.weeks.length },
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
  // Créneaux consécutifs d'une même séance (bloc de 3 h, 4 h…) → une seule séance, de la 1re heure à la dernière.
  const sessions = new Map();
  for (const p of db.prepare('SELECT * FROM placements WHERE campaign_id = ?').all(campaignId)) {
    const k = `${p.assignment_id}|${p.week}|${p.day}|${p.room || ''}`;
    if (!sessions.has(k)) sessions.set(k, []);
    sessions.get(k).push(p);
  }
  const blocks = [];
  for (const list of sessions.values()) {
    list.sort((x, y) => toMin(slotStart(x.slot)) - toMin(slotStart(y.slot)));
    const a0 = byId.get(list[0].assignment_id);
    // Fusion seulement pour une séance longue demandée (3 h, 4 h…) ; deux séances de 1h30 restent distinctes.
    const long = a0 && sessionPlan(ctx, a0).length > 2.25;
    let cur = null;
    for (const p of list) {
      if (long && cur && toMin(slotStart(p.slot)) - toMin(slotEnd(cur.slot)) <= 15) cur.slot = `${slotStart(cur.slot)}-${slotEnd(p.slot)}`;
      else blocks.push((cur = { ...p }));
    }
  }
  const rows = new Map();
  for (const p of blocks) {
    const a = byId.get(p.assignment_id);
    if (!a) continue;
    const d = describe(ctx, a);
    const lvl = levelOfSem.get(d.semester);
    if (levelKey && levelKey !== 'all' && lvl !== levelKey) continue;
    const key = perSession ? `${p.id}` : `${a.id}|${p.day}|${p.slot}|${p.room || ''}`;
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
  const dayRank = (r) => dayIdx.get(r.day) ?? 0;
  return out.sort((x, y) => (x.level || '').localeCompare(y.level || '') || x.code.localeCompare(y.code) || x.type.localeCompare(y.type) || x.group.localeCompare(y.group)
    || (weekBy.get(x.weeks[0])?.i ?? 0) - (weekBy.get(y.weeks[0])?.i ?? 0) || dayRank(x) - dayRank(y) || x.slot.localeCompare(y.slot));
}
