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
import { normalizeDraft, availabilityLevelAt, slotKey, cmAudience, cmPart, timetableRules, fmtH, weekOfDate, absenceAt, absenceLabel, ROOM_NEEDS, EVALUATION_KINDS } from '../../shared/schemas.js';
import { safeJson } from './safe.js';
import { hpResolver } from './hpMap.js';
import { activeSemesters, weekOutside } from '../../shared/levels.js';

const NEED_FEATURE = { projector: 'projector', computer: 'computer', hybrid: 'hybrid' };
export const toMinutes = (hhmm) => toMin(hhmm);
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
  const teachers = new Map(db.prepare('SELECT id, last_name, first_name, email, status FROM teachers').all().map((t) => [t.id, t]));
  // CM assuré à plusieurs (« TD1,TD2#2 ») : même public, un enseignant par affectation → public sans le « #n ».
  const assignments = db.prepare('SELECT id, course_id AS courseId, type, group_name AS groupName, teacher_id AS teacherId, hours, per_week AS perWeek, sync_group AS syncGroup FROM assignments WHERE campaign_id = ?').all(campaignId)
    // « #2 » : 2e enseignant sur le même public (CM partagé, SAÉ à plusieurs sur un groupe) : mêmes étudiants
    .map((a) => ({ ...a, part: cmPart(a.groupName), groupName: cmAudience(a.groupName) }));
  const drafts = new Map();
  const submittedAt = new Map();
  for (const r of db.prepare('SELECT teacher_id, data, submitted_at FROM responses WHERE campaign_id = ?').all(campaignId)) {
    if (r.submitted_at) submittedAt.set(r.teacher_id, r.submitted_at);
    try {
      drafts.set(r.teacher_id, r.data ? normalizeDraft(safeJson(r.data, {}, `fiche de l'enseignant ${r.teacher_id}`)) : null);
    } catch { /* fiche illisible : ignorée */ }
  }
  const rooms = R.getRooms(campaignId);
  const groups = cfg.groupList;
  const levels = activeSemesters(cfg); // [{ key: 'S1', level: 'BUT1', start }]
  const blocks = loadBlocks(campaignId, groups);
  // ordre de placement fixé à la main (Enseignants › Suivi des réponses) : liste d'identifiants d'enseignants
  const manualOrder = safeJson(db.prepare('SELECT value FROM settings WHERE key = ?').get(`placementOrder:${campaignId}`)?.value, null);
  // ordre manuel propre à un niveau (« placementOrder:<campagne>:BUT2 ») ; l'ancien ordre global sert de repli
  const manualOrders = {};
  for (const r of db.prepare('SELECT key, value FROM settings WHERE key LIKE ?').all(`placementOrder:${campaignId}:%`)) {
    const v = safeJson(r.value, null);
    if (Array.isArray(v) && v.length) manualOrders[r.key.split(':').pop()] = v;
  }
  return { campaign, cfg, courses, teachers, assignments, drafts, rooms, groups, levels, blocks, submittedAt, manualOrder: Array.isArray(manualOrder) ? manualOrder : null, manualOrders };
}

/* ======================= Créneaux bloqués ======================= */

/** Créneaux bloqués de la campagne, avec les « atomes » de public d'un blocage de groupe. */
export function loadBlocks(campaignId, groups) {
  return db.prepare('SELECT * FROM blocks WHERE campaign_id = ? ORDER BY day, start_time').all(campaignId).map((b) => {
    const weeks = safeJson(b.weeks, [], 'créneau bloqué');
    const out = { id: b.id, scope: b.scope, ref: b.ref, weeks: Array.isArray(weeks) ? weeks.map(Number) : [], day: b.day, start: b.start_time, end: b.end_time, label: b.label || '', batch: b.batch || null };
    if (b.scope === 'group') {
      const [sem, name] = b.ref.split('|');
      const g = groups.find((x) => x.semester === sem && x.name === name);
      out.atoms = new Set(audienceAtoms({ type: g?.type || 'TD', groupName: name }, { semester: sem, parcours: null }, groups).filter((x) => !x.endsWith(':*')));
    }
    return out;
  });
}

/** Libellé lisible de la portée d'un blocage. */
export function blockScopeLabel(ctx, b) {
  if (b.scope === 'level') return `${ctx.levels.find((l) => l.key === b.ref)?.level || b.ref} (toute la promotion)`;
  if (b.scope === 'group') return `groupe ${b.ref.replace('|', ' ')}`;
  if (b.scope === 'teacher') {
    const t = ctx.teachers.get(Number(b.ref));
    return t ? `${t.first_name} ${t.last_name}` : 'enseignant';
  }
  return `salle ${b.ref}`;
}

/** Blocages qui empêchent cette séance (affectation a, semaine w, jour d, start–end, salle). */
export function blockHits(ctx, st, a, w, d, start, end, room) {
  const course = ctx.courses.get(a.courseId);
  return (ctx.blocks || []).filter((b) => {
    if (b.day !== d || (b.weeks.length && !b.weeks.includes(w))) return false;
    if (!(toMin(b.start) < end && toMin(b.end) > start)) return false;
    if (b.scope === 'level') return course?.semester === b.ref;
    if (b.scope === 'group') return course?.semester === b.ref.split('|')[0] && st.atomsOf(a).some((x) => b.atoms.has(x));
    if (b.scope === 'teacher') return a.teacherId === Number(b.ref);
    return room === b.ref;
  });
}

/** Semaines de cours d'un niveau (n° de semaine, dans l'ordre du calendrier). */
export function levelWeeks(cfg, level) {
  return cfg.weeks.filter((w) => w.kind === 'teaching' && !weekOutside(w.monday, level));
}
/** Semaines affichées pour un niveau : semaines de cours + semaines d'évaluations (séances d'évaluation). */
export function levelViewWeeks(cfg, level) {
  return cfg.weeks.filter((w) => (w.kind === 'teaching' || w.kind === 'exam') && !weekOutside(w.monday, level, { forEval: true }));
}

/** « Atomes » de public : la plus petite division (TP, sinon TD). Deux séances partageant un atome ne peuvent pas se chevaucher.
 *  L'atome « S1:* » représente la promotion entière : le CM l'occupe, et un groupe inconnu de l'onglet Groupes aussi,
 *  pour qu'il ne puisse jamais avoir cours en même temps que le CM. */
export function audienceAtoms(a, course, groups) {
  const S = course.semester;
  const sem = groups.filter((g) => g.semester === S);
  const scoped = course.parcours ? sem.filter((g) => !g.parcours || g.parcours === course.parcours) : sem;
  const all = `${S}:*`;
  // « Atomes » : les plus petits groupes d'étudiants. Un TP coupé en sous-groupes (moitiés) → ses sous-groupes ;
  // un TD → ses TP ; un groupe de langue → les sous-groupes / TP qui le composent.
  const tpAtoms = (tp) => {
    const subs = sem.filter((g) => g.kind === 'sub' && g.parentName === tp.name);
    return subs.length ? subs.map((g) => `${S}:${g.name}`) : [`${S}:${tp.name}`];
  };
  const atomsOfTd = (td) => {
    const tps = sem.filter((g) => g.type === 'TP' && !g.kind && g.parentName === td.name);
    return tps.length ? tps.flatMap(tpAtoms) : [`${S}:${td.name}`];
  };
  const allTds = (list) => [...list.filter((y) => y.type === 'TD' && !y.kind).flatMap(atomsOfTd), ...orphanTps(list)];
  const atomsOf = (g, depth = 0) => {
    if (g.kind === 'lang') {
      if (depth > 1) return [];
      // Étudiants répartis entre les groupes de langue sans savoir qui va où (débutants, intermédiaires…) :
      // « toute la promotion » (*), un parcours, ou rien de choisi → tous ces étudiants sont occupés pendant le cours
      const members = g.members || [];
      if (!members.length || members.includes('*')) return allTds(sem);
      return members.flatMap((m) => {
        if (m.startsWith('parcours:')) return allTds(sem.filter((y) => y.parcours === m.slice(9)));
        const x = sem.find((y) => y.name === m);
        return x ? atomsOf(x, depth + 1) : [`${S}:${m}`];
      });
    }
    if (g.kind === 'sub') return [`${S}:${g.name}`];
    return g.type === 'TD' ? atomsOfTd(g) : tpAtoms(g);
  };
  const orphanTps = (list) => list.filter((g) => g.type === 'TP' && !g.kind && !sem.some((t) => t.type === 'TD' && t.name === g.parentName)).flatMap(tpAtoms);
  // CM sur une partie des groupes : « TD1,TD2,TD3 »
  if (a.type === 'CM' && a.groupName) {
    const names = a.groupName.split(',').map((x) => x.trim()).filter(Boolean);
    return [...new Set(names.flatMap((n) => {
      const g = sem.find((x) => x.name === n);
      return g ? atomsOf(g) : [`${S}:${n}`];
    }))];
  }
  if (a.type === 'CM' || !a.groupName) {
    const tds = scoped.filter((g) => g.type === 'TD' && !g.kind);
    return [...tds.flatMap(atomsOfTd), ...orphanTps(scoped), all];
  }
  // « TD1#2 » : un 2e enseignant sur le TD1 (SAÉ à plusieurs) — mêmes étudiants que le TD1
  const gname = String(a.groupName).split('#')[0];
  const g = sem.find((x) => x.name === gname);
  if (g) return [...new Set(atomsOf(g))];
  return [`${S}:${gname}`, all];
}

export function audienceSizeOf(a, course, groups) {
  const sem = groups.filter((g) => g.semester === course.semester && (!course.parcours || !g.parcours || g.parcours === course.parcours));
  if (a.type === 'CM' && a.groupName) {
    const names = a.groupName.split(',').map((x) => x.trim());
    return sem.filter((g) => names.includes(g.name)).reduce((s, g) => s + (g.size || 0), 0);
  }
  if (a.type === 'CM' || !a.groupName) return sem.filter((g) => g.type === 'TD' && !g.kind).reduce((s, g) => s + (g.size || 0), 0);
  const gname = String(a.groupName).split('#')[0];
  return groups.find((g) => g.semester === course.semester && g.name === gname)?.size || 0;
}

/** Libellé du public d'un CM sur une partie des groupes : « TD1+TD2+TD3 ». */
export const cmGroupsLabel = (groupName) => groupName.split(',').map((x) => x.trim()).filter(Boolean).join('+');

/** Ce que la fiche de vœux dit de cette affectation : durée de séance, rythme, semaines, salles. */
function wishFor(draft, a) {
  const w = draft?.wishes?.find((x) => x.courseId === a.courseId);
  const iv = w?.interventions?.find((x) => x.type === a.type);
  return { wish: w, iv };
}

/** Ordre chronologique d'un moment (semaine du calendrier, jour, minute). */
function timeKey(ctx, w, d, minute) {
  ctx.weekIdx ??= new Map(ctx.cfg.weeks.map((x, i) => [x.week, i]));
  ctx.dayIdx ??= new Map(ctx.cfg.days.map((x, i) => [x.key, i]));
  return ((ctx.weekIdx.get(w) ?? 0) * 7 + (ctx.dayIdx.get(d) ?? 0)) * 1440 + minute;
}
/**
 * « À placer après » de la fiche : les affectations visées (même ressource ou une autre, ses CM / TD / TP), suivies
 * par les mêmes étudiants, et le nombre de séances à attendre. null : pas de contrainte (ou rien d'affecté à attendre).
 */
function afterTargets(ctx, st, a) {
  const { wish } = wishFor(ctx.drafts.get(a.teacherId), a);
  if (!wish?.afterCourseId) return null;
  if (wish.afterCourseId === a.courseId && (!wish.afterType || wish.afterType === a.type)) return null; // pas après soi-même
  ctx.afterCache ??= new Map();
  if (!ctx.afterCache.has(a.id)) {
    const mine = new Set(st.atomsOf(a));
    const targets = ctx.assignments.filter((b) => b.id !== a.id && b.courseId === wish.afterCourseId && (!wish.afterType || b.type === wish.afterType)
      && st.atomsOf(b).some((x) => mine.has(x)));
    const c = ctx.courses.get(wish.afterCourseId);
    ctx.afterCache.set(a.id, targets.length ? { targets, need: wish.afterSessions || 1, label: `${c?.code || 'la ressource'}${wish.afterType ? ` ${wish.afterType}` : ''}` } : null);
  }
  return ctx.afterCache.get(a.id);
}

/** Co-intervenants d'une séance (colonne placements.co, JSON) : identifiants d'enseignants. */
export function coOf(p) {
  if (!p?.co) return [];
  try { const v = JSON.parse(p.co); return Array.isArray(v) ? v.filter((x) => Number.isInteger(x)) : []; } catch { return []; }
}
/** Étudiants des groupes ajoutés à une séance (mêmes règles que le groupe principal : TD → ses TP, langue → ses membres). */
export function extraAtoms(ctx, a, extra) {
  const course = ctx.courses.get(a.courseId);
  if (!course) return [];
  return extra.flatMap((g) => {
    const x = ctx.groups.find((y) => y.semester === course.semester && y.name === g);
    return audienceAtoms({ type: x?.type || a.type, groupName: g }, course, ctx.groups).filter((t) => !t.endsWith(':*'));
  });
}
/** Groupes ou sous-groupes ajoutés à une séance (même séance, plusieurs groupes) : noms en JSON. */
export function extraOf(p) {
  if (!p?.extra) return [];
  try { const v = JSON.parse(p.extra); return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : []; } catch { return []; }
}
const teacherName = (ctx, id) => { const t = ctx.teachers.get(id); return t ? `${t.last_name} ${t.first_name}` : '?'; };
const teacherHpName = (ctx, id) => { const t = ctx.teachers.get(id); return t ? `${t.last_name.toLocaleUpperCase('fr-FR')} ${t.first_name}` : '?'; };
/** Description d'une séance : celle de son affectation, avec ses co-intervenants (« Martin Claire + Durand Paul »). */
export function describeSession(ctx, a, p) {
  const d0 = describe(ctx, a);
  // groupes ajoutés à la séance : « TD1 + TD2 »
  const extra = extraOf(p);
  const d = extra.length ? { ...d0, group: [d0.group, ...extra].join(' + '), extra } : { ...d0, extra: [] };
  const co = coOf(p);
  if (!co.length) return { ...d, co: [] };
  return { ...d, co: co.map((id) => ({ id, name: teacherName(ctx, id) })), teacher: [d.teacher, ...co.map((id) => teacherName(ctx, id))].join(' + '),
    teacherHp: [d.teacherHp, ...co.map((id) => teacherHpName(ctx, id))].join(', ') };
}
/**
 * Rythme « par séance » d'un coordinateur : séance commune avec X → X est présent. Si X a sa propre affectation sur
 * la même ressource et les mêmes étudiants, ses heures sont comptées par ces séances communes (elle n'est pas placée
 * à part). ctx.coLinks : `${aid}|${X}` → affectation de X ; ctx.coFollowers : affectations ainsi couvertes.
 */
function coLinks(ctx) {
  if (ctx.coLinks) return ctx.coLinks;
  ctx.coLinks = new Map();
  ctx.coFollowers = new Map(); // aid de X → aid du coordinateur
  // Coordinateurs d'abord (ceux qui déclarent le plus de séances communes) ; un enseignant déjà couvert par les séances
  // communes d'un collègue n'en devient pas à son tour le coordinateur (déroulé déclaré des deux côtés).
  const order = ctx.assignments.map((a) => ({ a, plan: sessionPlan(ctx, a) })).filter((x) => x.plan.seq)
    .sort((x, y) => y.plan.seq.filter((q) => q.with.length).length - x.plan.seq.filter((q) => q.with.length).length || x.a.id - y.a.id);
  for (const { a, plan } of order) {
    if (ctx.coFollowers.has(a.id)) continue;
    for (const X of new Set(plan.seq.flatMap((s) => s.with))) {
      const mine = ctx.assignments.filter((b) => b.teacherId === X && b.courseId === a.courseId && b.id !== a.id);
      const bx = mine.find((b) => b.type === a.type && b.groupName === a.groupName) || mine.find((b) => b.groupName === a.groupName) || (mine.length === 1 ? mine[0] : null);
      if (bx && !ctx.coFollowers.has(bx.id)) { ctx.coLinks.set(`${a.id}|${X}`, bx.id); ctx.coFollowers.set(bx.id, a.id); }
    }
  }
  return ctx.coLinks;
}

/** Description lisible d'une affectation. */
export function describe(ctx, a) {
  const c = ctx.courses.get(a.courseId);
  const t = ctx.teachers.get(a.teacherId);
  return {
    assignmentId: a.id,
    code: c?.code, apogee: c?.apogee, title: c?.title, semester: c?.semester, type: a.type,
    group: a.groupName ? (a.type === 'CM' ? cmGroupsLabel(a.groupName) : a.groupName) : (c?.parcours ? `${c.semester} ${c.parcours}` : `${c?.semester} promo`),
    teacher: t ? `${t.last_name} ${t.first_name}` : '?',
    teacherHp: t ? `${t.last_name.toLocaleUpperCase('fr-FR')} ${t.first_name}` : '?',
    teacherId: a.teacherId,
  };
}

/** Durée d'une séance (« HH:MM-HH:MM »), en heures. */
export const slotHours = (s) => (toMin(slotEnd(s)) - toMin(slotStart(s))) / 60;
const TOL = 0.25; // un quart d'heure de tolérance
const fmt = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const spanOf = (start, minutes) => `${fmt(start)}-${fmt(start + minutes)}`;

/* ======================= Grille de 15 minutes ======================= */

/**
 * Les séances commencent à n'importe quel quart d'heure (pas forcément 8h30) et durent un multiple de 15 minutes.
 * Journée : de 8h00 (si l'enseignant l'accepte, sinon début du premier créneau de la grille)
 * jusqu'à la fin du dernier créneau de la grille de disponibilités.
 */
export const STEP = 15;
export function dayWindow(cfg) {
  const starts = cfg.slots.map((s) => toMin(slotStart(s)));
  const ends = cfg.slots.map((s) => toMin(slotEnd(s)));
  return { first: Math.min(...starts), last: Math.max(...ends), open: 8 * 60 };
}
const units = (start, end) => {
  const out = [];
  for (let m = Math.floor(start / STEP) * STEP; m < end; m += STEP) out.push(m);
  return out;
};

/** Niveau de disponibilité de l'enseignant sur [start, end[ : le plus restrictif des créneaux de sa fiche qui chevauchent. */
/**
 * Pour l'affichage : jours sans cours de la semaine pour un niveau (fériés, périodes sans cours), et moments où un
 * enseignant ne peut pas avoir cours (grille « impossible », précisions à l'heure près, absences), jour par jour.
 */
export function offDays(ctx, level, week) {
  const wk = ctx.cfg.weeks.find((x) => x.week === week);
  if (!wk) return [];
  return ctx.cfg.days.map((d, di) => {
    const date = dateOf(wk.monday, di);
    const off = (ctx.cfg.publicHolidays || []).find((h) => date >= h.date && date <= (h.to || h.date) && (!h.levels?.length || h.levels.includes(level.level)));
    return off ? { day: d.key, label: off.label || (off.levels?.length ? 'Journée sans cours' : 'Jour férié') } : null;
  }).filter(Boolean);
}
export function teacherOff(ctx, teacherId, week) {
  const draft = ctx.drafts.get(teacherId) || {};
  const wk = ctx.cfg.weeks.find((x) => x.week === week);
  const { first, last } = dayWindow(ctx.cfg);
  const org = draft.organisation || {};
  const out = [];
  ctx.cfg.days.forEach((d, di) => {
    const date = wk ? dateOf(wk.monday, di) : null;
    let cur = null;
    const flush = () => { if (cur) { out.push(cur); cur = null; } };
    for (let m = Math.min(first, 8 * 60); m < Math.max(last, 19 * 60); m += STEP) {
      const absent = date && absenceAt(draft.exceptions, date, m, m + STEP);
      const lvl = availability(ctx.cfg, draft, d.key, m, m + STEP, date, week);
      const late = org.latestEnd && m + STEP > toMin(org.latestEnd);
      const early = org.earliestStart && m < toMin(org.earliestStart);
      const why = absent ? 'Absent' : lvl === 'unavailable' ? 'Indisponible' : late ? `Fin au plus tard ${org.latestEnd}` : early ? `Pas avant ${org.earliestStart}` : null;
      if (why && cur && cur.why === why && cur.end === m) cur.end = m + STEP;
      else { flush(); if (why) cur = { day: d.key, start: m, end: m + STEP, why }; }
    }
    flush();
  });
  return out;
}

function availability(cfg, draft, day, start, end, date = null, week = null) {
  // disponibilité exceptionnelle déclarée dans la fiche pour cette date (et ce moment) : proposée en priorité
  if (date && absenceAt(draft?.exceptions, date, start, end, 'available')) return 'preferred';
  // semaine type (ou autre semaine type de ces semaines), précisions à l'heure près comprises
  return availabilityLevelAt(draft, cfg.slots, day, start, end, week);
}

/** Ce que la fiche dit de cette affectation : durée de séance, rythme, séances par semaine. */
export function sessionPlan(ctx, a) {
  ctx.planCache ??= new Map();
  const key = `${a.id}|${a.perWeek ?? ''}|${a.hours}`;
  if (!ctx.planCache.has(key)) ctx.planCache.set(key, computePlan(ctx, a));
  return ctx.planCache.get(key);
}
function computePlan(ctx, a) {
  const { iv } = wishFor(ctx.drafts.get(a.teacherId), a);
  const length = iv?.sessionLength || (a.type === 'CM' ? 2 : 1.5);
  const minutes = Math.max(STEP, Math.ceil((length * 60) / STEP) * STEP);
  const rhythm = iv?.rhythm || 'weekly';
  // Norme : une séance par semaine pour un même enseignement, sauf si la fiche ou l'équipe en décide autrement.
  const perWeek = a.perWeek || (rhythm === 'twice' || rhythm === 'block' ? 2 : 1);
  if (rhythm === 'custom' && iv.customMode === 'sessions' && iv.sessionPlan?.length) {
    // Rythme « par séance » (coordination de SAÉ…) : séance 1, 2, 3… dans l'ordre, chacune avec sa durée et ses
    // co-intervenants ; la 1re / la dernière peut être fixée à la 1re / la dernière semaine, sans numéro de semaine.
    const round = (h) => Math.max(STEP, Math.ceil((h * 60) / STEP - 1e-9) * STEP);
    const seq = iv.sessionPlan.map((s) => {
      const w = (s.with || []).filter((x) => x !== a.teacherId);
      return { minutes: round(s.hours), with: w, at: s.at || 'any', without: Boolean(s.without && w.length) };
    });
    const nWeeks = Math.max(1, iv.anyWeeks || !iv.weeks?.length ? ctx.cfg.weeks.filter((w) => w.kind === 'teaching').length : iv.weeks.length);
    return { length, minutes, hours: a.hours || 0, rhythm: 'custom', perWeek: Math.max(1, Math.ceil(seq.length / nWeeks)), seq };
  }
  if (rhythm === 'custom' && iv.schedule?.length) {
    // Rythme personnalisé : séances prévues semaine par semaine (une semaine est découpée en séances de la durée
    // choisie, la dernière plus courte ; une date précise donne une séance ce jour-là, de la durée indiquée).
    const custom = new Map();
    const at = (w) => { if (!custom.has(w)) custom.set(w, { sessions: [] }); return custom.get(w); };
    const round = (h) => Math.max(STEP, Math.ceil((h * 60) / STEP - 1e-9) * STEP);
    // détail propre au groupe de l'affectation (TD1, TP2…), ou commun à tous les groupes
    for (const e of iv.schedule.filter((x) => !x.group || a.type === 'CM' || !a.groupName || x.group === String(a.groupName).split('#')[0])) {
      if (e.date) {
        const r = weekOfDate(ctx.cfg, e.date);
        const day = r && ctx.cfg.days[r.dayIndex]?.key;
        if (day) at(r.week).sessions.push({ minutes: round(e.hours), day, date: e.date });
      } else if (e.week) {
        let h = e.hours;
        while (h > 1e-9) { const x = Math.min(length, h); at(e.week).sessions.push({ minutes: round(x), day: null }); h -= x; }
      }
    }
    return { length, minutes, hours: a.hours || 0, rhythm, perWeek: Math.max(1, ...[...custom.values()].map((c) => c.sessions.length)), custom };
  }
  return { length, minutes, hours: a.hours || 0, rhythm: rhythm === 'custom' ? 'weekly' : rhythm, perWeek };
}

/* ---------- état d'occupation ---------- */

function buildState(ctx, placements) {
  const { courses, groups } = ctx;
  const byId = new Map(ctx.assignments.map((a) => [a.id, a]));
  const atomsCache = new Map();
  const atomsOf = (a) => {
    if (!atomsCache.has(a.id)) atomsCache.set(a.id, audienceAtoms(a, courses.get(a.courseId), groups));
    return atomsCache.get(a.id);
  };
  const busy = new Map(); // `${clé}|${w}|${d}|${minute}` -> id de séance
  const plans = new Map(); // `${T|G}${id}|${w}|${d}` -> [{ start, end, aid, atoms, pid }]
  const perWeek = new Map(); // `${aid}|${w}` -> nb
  const days = new Map(); // `${tid}|${w}` -> Set(jour)
  const sameCourse = new Map(); // `${courseId}|${tid}|${w}` -> [{ d, atoms, pid }] : même matière, même enseignant, même semaine
  const hours = new Map(); // aid -> heures placées
  const sessionsOf = new Map(); // aid -> [{ w, d, start, end, pid }] (hors évaluations) : « à placer après N séances de… »
  const keys = (a, room) => [`T${a.teacherId}`, ...atomsOf(a).map((x) => `G${x}`), ...(room ? [`R${room}`] : [])];
  const pushPlan = (k, item) => {
    if (!plans.has(k)) plans.set(k, []);
    plans.get(k).push(item);
  };
  const kinds = new Map(); // pid -> 'eval' (séance d'évaluation : hors décompte d'heures et hors norme hebdomadaire)
  const pidAid = new Map(); // pid -> affectation (groupes de langue en barrette)
  const links = coLinks(ctx);
  // séance avec des groupes en plus (même enseignant, même moment) : leurs étudiants sont occupés aussi ; leurs
  // heures comptent pour l'affectation de ce groupe s'il y en a une (même matière, même type, même enseignant)
  const extraAtomsOf = new Map(); // pid -> atomes des groupes en plus
  const sameAssign = new Map(ctx.assignments.map((x) => [`${x.courseId}|${x.type}|${x.teacherId}|${x.groupName}`, x.id]));
  const atomsWith = (a, extra) => (extra?.length ? [...new Set([...atomsOf(a), ...extraAtoms(ctx, a, extra)])] : atomsOf(a));
  const add = (a, w, d, slot, room, pid = 0, kind = null, co = [], extra = []) => {
    const start = toMin(slotStart(slot));
    const end = toMin(slotEnd(slot));
    const ats = atomsWith(a, extra);
    if (extra?.length) extraAtomsOf.set(pid, ats);
    for (const k of [`T${a.teacherId}`, ...ats.map((x) => `G${x}`), ...(room ? [`R${room}`] : [])]) for (const m of units(start, end)) busy.set(`${k}|${w}|${d}|${m}`, pid);
    const item = { start, end, aid: a.id, atoms: new Set(ats), pid, eval: kind === 'eval' };
    pidAid.set(pid, a.id);
    pushPlan(`T${a.teacherId}|${w}|${d}`, item);
    // co-intervenants présents : occupés eux aussi ; leurs heures comptent pour leur affectation reliée
    for (const X of co) {
      for (const m of units(start, end)) busy.set(`T${X}|${w}|${d}|${m}`, pid);
      pushPlan(`T${X}|${w}|${d}`, item);
      if (!days.has(`${X}|${w}`)) days.set(`${X}|${w}`, new Set());
      days.get(`${X}|${w}`).add(d);
      const bx = links.get(`${a.id}|${X}`);
      if (bx && kind !== 'eval') hours.set(bx, (hours.get(bx) || 0) + (end - start) / 60);
    }
    for (const x of ats) pushPlan(`G${x}|${w}|${d}`, item);
    if (kind !== 'eval') for (const g of extra || []) { const bx = sameAssign.get(`${a.courseId}|${a.type}|${a.teacherId}|${g}`); if (bx && bx !== a.id) hours.set(bx, (hours.get(bx) || 0) + (end - start) / 60); }
    if (!days.has(`${a.teacherId}|${w}`)) days.set(`${a.teacherId}|${w}`, new Set());
    days.get(`${a.teacherId}|${w}`).add(d);
    if (kind === 'eval') {
      if (pid) kinds.set(pid, 'eval');
      return;
    }
    perWeek.set(`${a.id}|${w}`, (perWeek.get(`${a.id}|${w}`) || 0) + 1);
    const sk = `${a.courseId}|${a.teacherId}|${w}`;
    if (!sameCourse.has(sk)) sameCourse.set(sk, []);
    sameCourse.get(sk).push({ d, atoms: item.atoms, pid });
    hours.set(a.id, (hours.get(a.id) || 0) + (end - start) / 60);
    if (!sessionsOf.has(a.id)) sessionsOf.set(a.id, []);
    sessionsOf.get(a.id).push({ w, d, start, end, pid });
  };
  /** Retire une séance de l'état (passe d'amélioration : on la déplace ailleurs). */
  const remove = (a, w, d, slot, room, pid) => {
    const start = toMin(slotStart(slot));
    const end = toMin(slotEnd(slot));
    const ats = extraAtomsOf.get(pid) || atomsOf(a);
    for (const k of [`T${a.teacherId}`, ...ats.map((x) => `G${x}`), ...(room ? [`R${room}`] : [])]) for (const m of units(start, end)) { const key = `${k}|${w}|${d}|${m}`; if (busy.get(key) === pid) busy.delete(key); }
    const drop = (k) => { const l = plans.get(k); if (l) plans.set(k, l.filter((x) => x.pid !== pid)); };
    drop(`T${a.teacherId}|${w}|${d}`);
    for (const x of ats) drop(`G${x}|${w}|${d}`);
    // groupe de langue en barrette : l'autre groupe, au même moment, occupe toujours ces étudiants
    for (const x of ats) {
      for (const y of plans.get(`G${x}|${w}|${d}`) || []) {
        if (y.start >= end || y.end <= start) continue;
        for (const m of units(y.start, y.end)) if (!busy.has(`G${x}|${w}|${d}|${m}`)) busy.set(`G${x}|${w}|${d}|${m}`, y.pid);
      }
    }
    if (!(plans.get(`T${a.teacherId}|${w}|${d}`) || []).length) days.get(`${a.teacherId}|${w}`)?.delete(d);
    if (kinds.get(pid) === 'eval') { kinds.delete(pid); return; }
    perWeek.set(`${a.id}|${w}`, Math.max(0, (perWeek.get(`${a.id}|${w}`) || 0) - 1));
    hours.set(a.id, (hours.get(a.id) || 0) - (end - start) / 60);
    const sk = `${a.courseId}|${a.teacherId}|${w}`;
    sameCourse.set(sk, (sameCourse.get(sk) || []).filter((o) => o.pid !== pid));
    sessionsOf.set(a.id, (sessionsOf.get(a.id) || []).filter((o) => o.pid !== pid));
  };
  for (const p of placements) {
    const a = byId.get(p.assignment_id);
    if (a && courses.get(a.courseId)) add(a, p.week, p.day, p.slot, p.room, p.id, p.kind, coOf(p), extraOf(p));
  }
  return { byId, atomsOf, atomsWith, busy, plans, perWeek, days, hours, kinds, add, remove, sameCourse, sessionsOf, pidAid };
}

/* ---------- règles d'une séance candidate ---------- */

/** Fenêtre du déjeuner réglée (Calendrier › Règles de l'emploi du temps), en minutes : { W0, W1 }. */
let LUNCH_WINDOW = { W0: 11 * 60 + 30, W1: 14 * 60 };
const lunchWindowOf = (rules) => ({ W0: toMin(rules.lunchFrom || '11:30'), W1: toMin(rules.lunchTo || '14:00') });
const lunchLabel = () => `entre ${hh(LUNCH_WINDOW.W0)} et ${hh(LUNCH_WINDOW.W1)}`;
const hh = (m) => `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`;
/** Plus grand temps libre (minutes) dans la fenêtre du déjeuner, compte tenu des cours de la journée. */
function lunchGap(intervals) {
  const { W0, W1 } = LUNCH_WINDOW;
  let cursor = W0;
  let best = 0;
  for (const x of [...intervals].sort((p, q) => p.start - q.start)) {
    if (x.end <= W0 || x.start >= W1) continue;
    best = Math.max(best, Math.max(W0, x.start) - cursor);
    cursor = Math.max(cursor, Math.min(W1, x.end));
  }
  return Math.max(best, W1 - cursor);
}
/** Pause déjeuner minimale par défaut (réglable : Calendrier → Règles de l'emploi du temps). */
export const LUNCH_MIN = 60;
/** Pause des étudiants : dès que la journée touche la fenêtre du déjeuner (11h30-14h par défaut), au moins `lunchMin` minutes libres (réglage, 1 h par défaut). */
export function studentLunchNeeded(intervals, lunchMin = LUNCH_MIN) {
  const touches = intervals.some((x) => x.start < LUNCH_WINDOW.W1 && x.end > LUNCH_WINDOW.W0);
  return touches ? lunchMin : 0;
}
// Heures de cours de la journée : seulement le temps des séances (les pauses et les trous ne comptent pas)
// (deux groupes de langue en même temps pour les mêmes étudiants : ce temps ne compte qu'une fois)
const dayMinutes = (intervals) => {
  let total = 0;
  let cur = -1;
  for (const x of [...intervals].sort((p, q) => p.start - q.start)) {
    if (x.end <= cur) continue;
    total += x.end - Math.max(x.start, cur);
    cur = x.end;
  }
  return total;
};

/**
 * Groupes de langue « en barrette » : deux groupes de langue d'une même ressource (Espagnol débutant et Espagnol
 * intermédiaire) réunissent des étudiants différents tirés des mêmes promotions ; ils peuvent donc avoir cours en même
 * temps, alors que ces promotions, elles, sont occupées pendant les deux.
 */
export function langParallel(ctx, a, b) {
  if (!a || !b || a.id === b.id) return false;
  const ka = langKey(ctx, a);
  if (!ka) return false;
  const kb = langKey(ctx, b);
  return Boolean(kb) && [...ka].some((x) => kb.has(x));
}
function langKey(ctx, a) {
  ctx.langCache ??= new Map();
  if (ctx.langCache.has(a.id)) return ctx.langCache.get(a.id);
  const course = ctx.courses.get(a.courseId);
  const name = String(a.groupName || '').split('#')[0];
  const g = course && a.type !== 'CM' && ctx.groups.find((x) => x.semester === course.semester && x.name === name && x.kind === 'lang');
  const k = g ? new Set([course.code, ...(g.courses || [])]) : null;
  ctx.langCache.set(a.id, k);
  return k;
}

/**
 * Règles qui ne concernent que l'enseignant (ses indisponibilités, absences, horaires, préférences, rythme) : si on l'a
 * contacté et qu'il est d'accord, la séance peut être « validée » et ces points ne comptent plus comme conflits.
 * Jamais : un groupe ou une salle déjà pris, un jour férié, un créneau bloqué, l'enseignant déjà en cours.
 */
export const TEACHER_OK = new Set(['unavailable', 'absent', 'earliest', 'latest', 'early', 'late', 'teacherLunch', 'maxDays', 'maxHoursDay',
  'quarterBreak', 'rhythm', 'weeks', 'customDay', 'perWeek', 'maxPerWeek', 'spacing', 'after', 'maxSameGroup']);
/** Problèmes d'une séance une fois l'accord de l'enseignant pris en compte (« validée ») : ceux qui restent. */
export function afterValidation(msgs, validated) {
  if (!validated || !msgs) return msgs || [];
  const ok = new Set(msgs.teacher || []);
  const rest = msgs.filter((m) => !ok.has(m));
  rest.soft = (msgs.soft || []).filter((m) => !ok.has(m));
  rest.teacher = [];
  rest.accepted = msgs.filter((m) => ok.has(m));
  return rest;
}

/**
 * Vérifie une séance (start, end) pour une affectation un jour donné. Renvoie la liste des règles enfreintes
 * (vide = possible). Utilisé par le placement automatique (strict) et par les modifications à la main (avertissements).
 */
function check(ctx, st, a, w, d, start, end, room, { ignorePid = 0, kind, co: coIds = null, extra = [] } = {}) {
  const myAtoms = st.atomsWith ? st.atomsWith(a, extra) : st.atomsOf(a);
  // kind absent : celui de la séance existante (ignorePid) ; null : un cours ; 'eval' : une évaluation
  const isEval = (kind === undefined ? st.kinds?.get(ignorePid) : kind) === 'eval';
  const out = [];
  // Scénarios : règles assouplies (ctx.relax) — la séance est acceptée, l'entorse est notée dans ctx.lastRelaxed.
  const relaxed = [];
  // « soft » : règles de la fiche ou de l'emploi du temps (pause, horaires, jours…) — signalées en orange ;
  // le reste (déjà en cours au même moment, salle prise, férié, hors calendrier, absence) est un vrai conflit (rouge).
  const soft = [];
  // « impossible » dans la fiche : un vrai conflit aussi (rouge), comme une absence
  // en rouge (conflit) : jamais possible — enseignant, groupe ou salle déjà pris, jour férié, absence, blocage, « impossible »
  const HARD = new Set(['holiday', 'calendar', 'absent', 'block', 'unavailable', 'busy']);
  const teacherSide = []; // ce que l'accord de l'enseignant peut lever (« Valider » la séance)
  const add = (code, msg) => {
    if (ctx.relax?.has(code)) { relaxed.push({ code, msg }); return; }
    out.push(msg);
    if (!HARD.has(code)) soft.push(msg);
    if (TEACHER_OK.has(code)) teacherSide.push(msg);
  };
  ctx.lastRelaxed = relaxed;
  const { cfg } = ctx;
  const course = ctx.courses.get(a.courseId);
  const draft = ctx.drafts.get(a.teacherId) || {};
  const org = draft.organisation || {};
  const desc = (pid) => {
    const p = st.pidInfo?.get(pid);
    return p ? ` (${p})` : '';
  };
  // Occupation : enseignant, groupes, salle
  const clash = (key, label, group = false) => {
    for (const m of units(start, end)) {
      const pid = st.busy.get(`${key}|${w}|${d}|${m}`);
      if (pid !== undefined && pid !== ignorePid) {
        // groupe de langue en barrette (même ressource, autres étudiants des mêmes promotions) : possible en même temps
        if (group && langParallel(ctx, a, st.byId.get(st.pidAid?.get(pid)))) {
          // … sauf si une autre séance, cachée derrière, occupe aussi ces étudiants
          const x = key.slice(1);
          const other = (st.plans.get(`G${x}|${w}|${d}`) || []).find((y) => y.pid !== ignorePid && y.start < end && y.end > start && !langParallel(ctx, a, st.byId.get(y.aid)));
          if (!other) continue;
          add('busy', `${label}${desc(other.pid)}.`);
          return;
        }
        add('busy', `${label}${desc(pid)}.`);
        return;
      }
      if (pid !== undefined && pid === ignorePid && ignorePid && key[0] !== 'R') {
        // deux séances au même moment : l'occupation n'en retient qu'une (celle-ci) ; l'autre est dans la liste du jour
        const other = (st.plans.get(`${key}|${w}|${d}`) || []).find((y) => y.pid !== ignorePid && y.start < m + STEP && y.end > m
          && !(group && langParallel(ctx, a, st.byId.get(y.aid))));
        if (other) { add('busy', `${label}${desc(other.pid)}.`); return; }
      }
    }
  };
  clash(`T${a.teacherId}`, 'L’enseignant a déjà cours sur ce créneau');
  // groupe de langue : ses étudiants viennent de plusieurs groupes / parcours — dire lesquels ont déjà cours
  for (const x of myAtoms) clash(`G${x}`, langKey(ctx, a) ? `Des étudiants de ce groupe de langue (${x.split(':')[1]}) ont déjà cours sur ce créneau` : 'Le groupe a déjà cours sur ce créneau', true);
  if (room) {
    clash(`R${room}`, `La salle ${room} est prise`);
    const r = ctx.rooms.find((x) => x.name === room);
    if (r && cfg.slots.some((s) => r.busy?.[slotKey(d, s)] && toMin(slotStart(s)) < end && toMin(slotEnd(s)) > start)) add('roomPlanning', `La salle ${room} est occupée sur ce créneau (planning des salles).`);
    if (r && course) {
      const size = audienceSizeOf(a, course, ctx.groups);
      if (size && r.capacity && r.capacity < size) add('roomSize', `La salle ${room} (${r.capacity} places) est trop petite pour ${size} étudiants.`);
    }
  }
  // Créneaux bloqués (réunion, sport, journée banalisée…)
  for (const b of blockHits(ctx, st, a, w, d, start, end, room)) add('block', `Créneau bloqué${b.label ? ` « ${b.label} »` : ''} pour ${blockScopeLabel(ctx, b)}.`);
  // Fiche de l'enseignant (une disponibilité exceptionnelle ce jour-là passe avant sa grille et ses horaires habituels)
  const wkX = cfg.weeks.find((x) => x.week === w);
  const dateX = wkX ? dateOf(wkX.monday, cfg.days.findIndex((x) => x.key === d)) : null;
  const exAvail = Boolean(dateX && absenceAt(draft.exceptions, dateX, start, end, 'available'));
  const lvl = availability(cfg, draft, d, start, end, dateX, w);
  if (lvl === 'unavailable') add('unavailable', 'L’enseignant a indiqué ce créneau comme impossible.');
  const { first, last } = dayWindow(cfg);
  if (start < (draft.early8h ? 8 * 60 : first)) add('early', draft.early8h ? 'Avant 8h00.' : `Avant ${fmt(first).replace(':', 'h')} (l’enseignant n’a pas accepté 8h00).`);
  if (end > last) add('late', `Après ${fmt(last).replace(':', 'h')}.`);
  if (!exAvail && org.earliestStart && start < toMin(org.earliestStart)) add('earliest', `L’enseignant ne peut pas commencer avant ${org.earliestStart.replace(':', 'h')}.`);
  if (!exAvail && org.latestEnd && end > toMin(org.latestEnd)) add('latest', `L’enseignant doit finir avant ${org.latestEnd.replace(':', 'h')}.`);
  const daysSet = st.days.get(`${a.teacherId}|${w}`) || new Set();
  if (!exAvail && org.maxDays && !daysSet.has(d) && daysSet.size >= org.maxDays) add('maxDays', `L’enseignant a demandé ${org.maxDays} jour(s) de présence au maximum.`);
  // Journée de l'enseignant : pauses, durée d'affilée avec un groupe
  const others = (k) => (st.plans.get(k) || []).filter((x) => x.pid !== ignorePid || !ignorePid);
  const today = others(`T${a.teacherId}|${w}|${d}`);
  const cand = { start, end, aid: a.id, atoms: new Set(myAtoms) };
  if (org.quarterBreak === 'yes' && today.some((x) => (x.start === end || x.end === start))) {
    add('quarterBreak', 'L’enseignant a demandé une pause entre deux cours.');
  }
  const rules = timetableRules(cfg);
  LUNCH_WINDOW = lunchWindowOf(rules);
  const asked = org.lunch && org.lunch !== 'none' ? Number(org.lunch) : 0;
  // pause déjeuner de l'enseignant : celle du réglage (pour tous), ou plus si sa fiche le demande
  const ruleLunch = rules.teacherLunch && rules.lunchMin && [...today, cand].some((x) => x.start < LUNCH_WINDOW.W1 && x.end > LUNCH_WINDOW.W0) ? rules.lunchMin : 0;
  if (ruleLunch && lunchGap([...today, cand]) < ruleLunch) add('lunchRule', `L’enseignant n’aurait pas ${ruleLunch} min de pause déjeuner (${lunchLabel()}).`);
  else if (asked > ruleLunch && lunchGap([...today, cand]) < asked) add('teacherLunch', `L’enseignant a demandé ${asked} min de pause déjeuner (${lunchLabel()}).`);
  // heures de cours maximum par jour (réglage) : enseignant
  const maxDay = rules.maxDailyHours ? rules.maxDailyHours * 60 : 0;
  if (maxDay && !isEval && dayMinutes([...today.filter((x) => !x.eval), cand]) > maxDay) add('maxDaily', `Plus de ${rules.maxDailyHours} h de cours dans la journée pour l’enseignant.`);
  // heures de cours maximum par jour demandées dans la fiche de l'enseignant
  if (org.maxHoursPerDay && !isEval && dayMinutes([...today.filter((x) => !x.eval), cand]) > org.maxHoursPerDay * 60) add('maxHoursDay', `L’enseignant a demandé ${fmtH(org.maxHoursPerDay)} de cours au maximum par jour.`);
  if (org.maxSameGroup) {
    const same = [...today, cand].filter((x) => [...x.atoms].some((t) => cand.atoms.has(t))).sort((p, q) => p.start - q.start);
    let chainStart = start;
    let chainEnd = end;
    for (let grown = true; grown;) {
      grown = false;
      for (const x of same) {
        if (x.end <= chainStart && chainStart - x.end <= 15 && x.start < chainStart) { chainStart = x.start; grown = true; }
        if (x.start >= chainEnd && x.start - chainEnd <= 15 && x.end > chainEnd) { chainEnd = x.end; grown = true; }
      }
    }
    if (chainEnd - chainStart > org.maxSameGroup * 60 + 15) add('maxSameGroup', `Plus de ${org.maxSameGroup} h d’affilée avec le même groupe.`);
  }
  // Journée des étudiants : pause déjeuner
  for (const x of myAtoms) {
    const iv = [...others(`G${x}|${w}|${d}`), cand];
    const need = studentLunchNeeded(iv, rules.lunchMin);
    const who = x.split(':')[1] === '*' ? 'promotion' : x.split(':')[1];
    if (need && lunchGap(iv) < need) {
      add('studentLunch', `Les étudiants (${who}) n’auraient pas ${need} min de pause déjeuner.`);
      break;
    }
    if (maxDay && !isEval && dayMinutes(iv.filter((y) => !y.eval)) > maxDay) {
      add('maxDaily', `Plus de ${rules.maxDailyHours} h de cours dans la journée pour les étudiants (${who}).`);
      break;
    }
  }
  // Norme : séances par semaine (les évaluations n'en font pas partie)
  const plan = sessionPlan(ctx, a);
  const already = (st.perWeek.get(`${a.id}|${w}`) || 0) - (ignorePid && st.pidWeek?.get(ignorePid) === w ? 1 : 0);
  const planned = plan.custom ? plan.custom.get(w)?.sessions || [] : null; // rythme personnalisé : séances de la semaine
  const maxPW = (planned ? planned.length : plan.perWeek) + (ctx.extraPerWeek || 0); // scénarios : séances supplémentaires tolérées
  if (planned && !isEval) {
    if (!planned.length) add('weeks', 'Cette semaine n’est pas prévue dans le rythme personnalisé de la fiche.');
    else if (planned.every((x) => x.day) && !planned.some((x) => x.day === d)) {
      add('customDay', `La fiche prévoit ce cours ${planned.map((x) => `le ${x.date.slice(8, 10)}/${x.date.slice(5, 7)}`).join(', ')}.`);
    }
  }
  // Même matière, même enseignant, même groupe deux fois dans la semaine : 2 jours pleins sans cette matière entre les
  // deux séances (lundi / jeudi, mardi / vendredi),
  // sauf enseignement concentré (SAÉ « bloc »)
  if (!isEval && plan.rhythm !== 'block' && plan.rhythm !== 'custom') {
    const di = ctx.cfg.days.findIndex((x) => x.key === d);
    const mineAtoms = new Set(st.atomsOf(a));
    const close = (st.sameCourse?.get(`${a.courseId}|${a.teacherId}|${w}`) || []).find((o) => o.pid !== ignorePid
      && Math.abs(ctx.cfg.days.findIndex((x) => x.key === o.d) - di) < 3 && [...o.atoms].some((x) => mineAtoms.has(x)));
    if (close) add('spacing', 'Même matière, même enseignant et même groupe : il faut 2 jours sans cette matière entre les deux séances (ex. lundi et jeudi).');
  }
  // Séance commune (rythme « par séance ») : chaque co-intervenant doit être libre et disponible
  for (const X of coIds || []) {
    const nm = teacherName(ctx, X);
    if (units(start, end).some((m) => { const pid = st.busy.get(`T${X}|${w}|${d}|${m}`); return pid !== undefined && pid !== ignorePid; })) out.push(`${nm} (séance commune) a déjà cours à ce moment-là.`);
    const dx = ctx.drafts.get(X) || {};
    const wkx = ctx.cfg.weeks.find((x) => x.week === w);
    const datex = wkx && dateOf(wkx.monday, ctx.cfg.days.findIndex((x) => x.key === d));
    if (availability(ctx.cfg, dx, d, start, end, datex, w) === 'unavailable') add('unavailable', `${nm} (séance commune) n’est pas disponible sur ce créneau.`);
    if (datex && absenceAt(dx.exceptions, datex, start, end)) add('absent', `${nm} (séance commune) est absent(e) ce jour-là.`);
  }
  // « À placer après N séances de … » (fiche) : les séances visées, des mêmes étudiants, doivent avoir eu lieu avant
  const aft = !isEval && afterTargets(ctx, st, a);
  if (aft) {
    const t0 = timeKey(ctx, w, d, start);
    const before = Math.min(...aft.targets.map((b) => (st.sessionsOf.get(b.id) || []).filter((x) => x.pid !== ignorePid && timeKey(ctx, x.w, x.d, x.end) <= t0).length));
    if (before < aft.need) add('after', `La fiche demande de commencer après ${aft.need} séance(s) de ${aft.label} (${before} avant ce créneau).`);
  }
  // au-delà du maximum par semaine : à revoir (orange), pas interdit — on peut ajouter une 2e séance à la main ;
  // le calcul automatique, lui, ne le fait pas (code non assoupli par les scénarios)
  if (planned && !planned.length) { /* déjà signalé */ } else if (!isEval && already >= maxPW) add('maxPerWeek', `Déjà ${already} séance(s) de cet enseignement cette semaine (maximum ${maxPW}).`);
  else if (!isEval && !planned && already >= plan.perWeek) add('perWeek', plan.perWeek === 1 ? 'Déjà une séance de cet enseignement cette semaine (norme : une par semaine).' : `Déjà ${already} séances de cet enseignement cette semaine (maximum ${plan.perWeek}).`);
  // Dates
  const wk = cfg.weeks.find((x) => x.week === w);
  const di = cfg.days.findIndex((x) => x.key === d);
  if (wk && di >= 0) {
    const date = dateOf(wk.monday, di);
    const level = ctx.levels.find((l) => l.key === course?.semester);
    // jour férié, ou période sans cours « du … au … » (h.to)
    const off = (cfg.publicHolidays || []).find((h) => date >= h.date && date <= (h.to || h.date) && (!h.levels?.length || h.levels.includes(level?.level)));
    if (off) add('holiday', off.levels?.length ? `Journée sans cours${off.label ? ` (${off.label})` : ''}.` : 'Jour férié.');
    if (level?.start && date < level.start) add('calendar', `Avant le début du semestre ${level.key}.`);
    else {
      const why = weekOutside(wk.monday, level, { forEval: isEval });
      if (why) add('calendar', `${why[0].toUpperCase()}${why.slice(1)}.`);
    }
    if (wk.kind !== 'teaching' && !(isEval && wk.kind === 'exam')) add('calendar', isEval ? 'Ni une semaine de cours ni une semaine d’évaluations.' : 'Ce n’est pas une semaine de cours.');
    const ab = absenceAt(draft.exceptions, date, start, end);
    if (ab) add('absent', (ab.period || 'day') === 'day' ? 'L’enseignant est absent ce jour-là.' : `L’enseignant est absent ce jour-là ${absenceLabel(ab)}.`);
  }
  const res = [...new Set(out)];
  res.soft = [...new Set(soft)];
  res.teacher = [...new Set(teacherSide)];
  return res;
}

/** TP d'un TD : les atomes des autres TP du même TD (vide pour un CM, un TD ou un groupe sans voisin). */
function siblingAtoms(ctx, st, a) {
  ctx.sibCache ??= new Map();
  if (ctx.sibCache.has(a.id)) return ctx.sibCache.get(a.id);
  let out = [];
  const course = ctx.courses.get(a.courseId);
  const name = String(a.groupName || '').split('#')[0];
  const g = a.type !== 'CM' && course && ctx.groups.find((x) => x.semester === course.semester && x.name === name);
  const parent = g && !g.kind && g.type === 'TP' ? g.parentName : g?.kind === 'sub' ? g.parentName : null;
  if (parent) {
    const mine = new Set(st.atomsOf(a));
    const pg = ctx.groups.find((x) => x.semester === course.semester && x.name === parent);
    if (pg) out = audienceAtoms({ type: pg.type, groupName: pg.name }, course, ctx.groups).filter((x) => !mine.has(x) && !x.endsWith(':*'));
  }
  ctx.sibCache.set(a.id, out);
  return out;
}

/** Salles possibles (capacité, équipements), salles retenues dans la fiche d'abord, puis la plus juste. */
/** Cours en ligne (fiche) : pas de salle. */
export function isOnline(ctx, a) {
  return (wishFor(ctx.drafts.get(a.teacherId), a).wish?.rooms || []).includes('online');
}
/** Pas de salle à chercher : cours en ligne, ou réglage « ne pas tenir compte des salles ». */
const noRoomNeeded = (ctx, a) => {
  const mode = timetableRules(ctx.cfg).roomMode;
  if (mode === 'none' || isOnline(ctx, a)) return true;
  if (mode === 'essential') return !(a.type === 'CM' || (wishFor(ctx.drafts.get(a.teacherId), a).wish?.rooms || []).includes('computer'));
  return false;
};

function roomCandidates(ctx, a) {
  const course = ctx.courses.get(a.courseId);
  const { wish } = wishFor(ctx.drafts.get(a.teacherId), a);
  if (noRoomNeeded(ctx, a)) return { size: audienceSizeOf(a, course, ctx.groups), list: [], none: true };
  // « CM en amphi et informatique » : un CM ne demande que la capacité (donc un amphi), les autres seulement l'informatique
  const essential = timetableRules(ctx.cfg).roomMode === 'essential';
  const needs = (wish?.rooms || []).filter((r) => !essential || (a.type !== 'CM' && r === 'computer')).map((r) => NEED_FEATURE[r]).filter(Boolean);
  const size = audienceSizeOf(a, course, ctx.groups);
  return {
    size,
    list: ctx.rooms
      .filter((r) => needs.every((f) => r.features.includes(f)) && (!size || !r.capacity || r.capacity >= size))
      .map((r) => ({ r, pref: (wish?.preferredRooms || []).includes(r.name) ? 0 : 1, fit: r.capacity ? r.capacity - size : 999 }))
      .sort((x, y) => x.pref - y.pref || x.fit - y.fit)
      .map((x) => x.r),
  };
}
const roomBlocked = (ctx, name, w, d, start, end) => (ctx.blocks || []).some((b) => b.scope === 'room' && b.ref === name && b.day === d
  && (!b.weeks.length || b.weeks.includes(w)) && toMin(b.start) < end && toMin(b.end) > start);
function freeRoom(ctx, st, rooms, w, d, start, end) {
  return rooms.find((r) => !cfgRoomBusy(ctx.cfg, r, d, start, end) && !roomBlocked(ctx, r.name, w, d, start, end)
    && units(start, end).every((m) => !st.busy.has(`R${r.name}|${w}|${d}|${m}`)))?.name ?? null;
}
const cfgRoomBusy = (cfg, r, d, start, end) => cfg.slots.some((s) => r.busy?.[slotKey(d, s)] && toMin(slotStart(s)) < end && toMin(slotEnd(s)) > start);

/**
 * Meilleurs créneaux pour une séance de `minutes` d'une affectation, semaine w. Renvoie [{ day, start, end, room, score }].
 * strict : seulement ceux qui respectent toutes les règles.
 */
function candidates(ctx, st, a, w, minutes, { usual = new Map(), limit = 0, kind = null, co = [] } = {}) {
  const { cfg } = ctx;
  const draft = ctx.drafts.get(a.teacherId) || {};
  const org = draft.organisation || {};
  const { first, last } = dayWindow(cfg);
  const rooms = roomCandidates(ctx, a);
  const online = isOnline(ctx, a);
  const sibs = siblingAtoms(ctx, st, a);
  const out = [];
  const wkC = cfg.weeks.find((x) => x.week === w);
  for (const [diC, dd] of cfg.days.entries()) {
    const d = dd.key;
    const dateC = wkC ? dateOf(wkC.monday, diC) : null;
    const daysSet = st.days.get(`${a.teacherId}|${w}`) || new Set();
    const from = draft.early8h || ctx.relax?.has('early') ? Math.min(8 * 60, first) : first;
    for (let start = Math.ceil(from / STEP) * STEP; start + minutes <= last; start += STEP) {
      const end = start + minutes;
      if (check(ctx, st, a, w, d, start, end, null, { kind, co }).length) continue;
      const room = freeRoom(ctx, st, rooms.list, w, d, start, end);
      if (rooms.list.length && !room && !ctx.relax?.has('noRoom')) continue;
      const lvl = availability(cfg, draft, d, start, end, dateC, w);
      let score = lvl === 'preferred' ? 3 : lvl === 'avoid' ? -4 : 0;
      score += 5 * (usual.get(`${d}|${start}`) || 0); // même créneau d'une semaine à l'autre
      if (!daysSet.has(d)) score -= 1;
      const today = st.plans.get(`T${a.teacherId}|${w}|${d}`) || [];
      if (org.sameHalfDay && today.some((x) => (x.start < 13 * 60) === (start < 13 * 60))) score += 2;
      // journées équilibrées pour les étudiants, horaires extrêmes évités
      const load = Math.max(0, ...st.atomsOf(a).map((x) => (st.plans.get(`G${x}|${w}|${d}`) || []).reduce((s, y) => s + (y.end - y.start), 0)));
      score -= load / 60;
      // TP d'un TD (ou moitié d'un TP) : en même temps que le TP voisin, pour que l'autre moitié du groupe ne reste
      // pas sans cours pendant ce temps (et que la suite de la journée reste libre pour tout le groupe)
      if (sibs.length) {
        let ov = 0;
        for (const x of sibs) for (const y of st.plans.get(`G${x}|${w}|${d}`) || []) ov = Math.max(ov, Math.min(end, y.end) - Math.max(start, y.start));
        if (ov > 0) score += 3 * (ov / minutes); // aligné sur le TP voisin : bonus plein
      }
      // groupe de langue : en même temps que les autres groupes de la même langue (débutants et intermédiaires
      // ensemble), pour n'occuper ces promotions qu'une fois
      if (langKey(ctx, a)) {
        let ov = 0;
        for (const x of st.atomsOf(a)) for (const y of st.plans.get(`G${x}|${w}|${d}`) || []) {
          if (langParallel(ctx, a, st.byId.get(y.aid))) ov = Math.max(ov, Math.min(end, y.end) - Math.max(start, y.start));
        }
        if (ov > 0) score += 4 * (ov / minutes);
      }
      if (online) {
        // en ligne : tôt le matin (les étudiants viennent ensuite à l'IUT) ou tard le soir (ils sont rentrés)
        if (start < 10 * 60) score += 4;
        else if (end >= 17 * 60) score += 4;
        else score -= 2;
      } else {
        // Les fins de journée restent possibles (légère préférence pour la journée, plus de forte pénalité après 17h30)
        if (start < 8 * 60 + 30) score -= 0.5;
        if (end > 18 * 60 + 30) score -= 0.5;
      }
      // Aucun horaire imposé : une séance peut commencer à n'importe quel quart d'heure (9h00, 9h15, 10h15…).
      if (!room && ctx.rooms.length && !rooms.none) score -= 2;
      // À égalité, l'ordre de parcours favorisait toujours le matin : petit départage qui varie d'un enseignement
      // à l'autre (déterministe) pour répartir aussi les séances l'après-midi et en fin de journée
      score += (((start / STEP) * 7 + a.id * 13) % 17) / 170;
      out.push({ day: d, start, end, room, score: Math.round(score * 100) / 100 });
    }
  }
  out.sort((x, y) => y.score - x.score);
  return limit ? out.slice(0, limit) : out;
}

/**
 * Départs échelonnés : un cours commencé a lieu TOUTES les semaines qui suivent (semaines consécutives, sans trou),
 * mais tous les cours ne commencent pas la 1re semaine. Pour chaque cours (dans l'ordre de placement), la semaine de
 * départ est celle, parmi les semaines possibles de l'enseignant, où ses groupes sont le moins chargés sur la durée du cours
 * — à charge égale, la plus tôt. Les autres semaines restent en secours (d'abord celles d'après, puis celles d'avant).
 * Les groupes d'un même enseignant pour une même matière partent ensemble.
 */
export function staggerStarts(jobs, atomsOf) {
  const load = new Map(); // `${atome}|${semaine}` → heures prévues
  const get = (k) => load.get(k) || 0;
  const perH = (job) => Math.max(1, job.plan.perWeek) * (job.plan.minutes / 60);
  const addLoad = (job, ws) => { for (const w of ws) for (const x of atomsOf(job)) load.set(`${x}|${w}`, get(`${x}|${w}`) + perH(job)); };
  const need = (job) => Math.min(job.needWeeks || 0, job.wk.length);
  // Bloc de semaines consécutives (dans les semaines possibles de l'enseignant) commençant à la semaine W ou après.
  const blockFrom = (job, W) => { const i = job.wk.findIndex((w) => w >= W); return i < 0 || i + need(job) > job.wk.length ? null : i; };
  const cost = (job, i) => {
    const per = job.wk.slice(i, i + need(job)).map((w) => Math.max(0, ...atomsOf(job).map((x) => get(`${x}|${w}`))));
    return Math.max(...per) * 2 + per.reduce((t, v) => t + v, 0) / per.length;
  };
  // Tous les groupes (TD, TP) d'un même enseignant pour une même matière démarrent la même semaine : la progression
  // reste commune d'un groupe à l'autre.
  const bundles = new Map();
  for (const job of jobs) {
    // groupes de langue d'une même ressource (débutants, intermédiaires…) : mêmes semaines, pour être en même temps
    const k = job.lang ? `L${job.lang}` : job.a ? `${job.a.courseId}|${job.a.teacherId}` : `#${job.id}`;
    if (!bundles.has(k)) bundles.set(k, []);
    bundles.get(k).push(job);
  }
  for (const list of bundles.values()) {
    const fixed = list.filter((j) => j.plan.custom || j.plan.seq || j.plan.rhythm === 'biweekly' || j.plan.rhythm === 'block' || need(j) <= 0 || need(j) >= j.wk.length);
    for (const j of fixed) if (need(j) > 0) addLoad(j, j.order.slice(0, need(j)));
    const free = list.filter((j) => !fixed.includes(j));
    if (!free.length) continue;
    const starts = [...new Set(free.flatMap((j) => j.wk))].sort((x, y) => x - y);
    let best = null;
    for (const W of starts) {
      const idx = free.map((j) => blockFrom(j, W));
      if (idx.some((i) => i === null)) continue;
      const score = free.reduce((t, j, n) => t + cost(j, idx[n]), 0);
      if (!best || score < best.score - 1e-9) best = { score, idx };
    }
    // aucune semaine de départ commune possible (semaines trop différentes) : chacun la sienne
    const idx = best ? best.idx : free.map((j) => {
      let bi = 0; let bs = Infinity;
      for (let i = 0; i + need(j) <= j.wk.length; i++) { const c = cost(j, i); if (c < bs - 1e-9) { bs = c; bi = i; } }
      return bi;
    });
    free.forEach((j, n) => {
      const i = idx[n];
      j.order = [...j.wk.slice(i), ...j.wk.slice(0, i)];
      addLoad(j, j.wk.slice(i, i + need(j)));
    });
  }
}

/**
 * Génère la proposition pour un niveau.
 * @returns {{ placed, placedHours, unplaced: [{...describe, missingHours, reason}], warnings: string[] }}
 */
export function generate(campaignId, levelKey, scenario = null) {
  const ctx = loadContext(campaignId);
  const sc = SCENARIOS.find((x) => x.id === scenario) || null;
  if (sc) { ctx.relax = new Set(sc.relax); ctx.extraPerWeek = sc.extraPerWeek; }
  const broken = new Map(); // code → { count, items:Set }
  const { cfg, courses, rooms } = ctx;
  const level = ctx.levels.find((l) => l.level === levelKey);
  if (!level) throw new Error('Niveau inconnu.');
  const weeks = levelWeeks(cfg, level);
  const calIdx = new Map(cfg.weeks.map((w, i) => [w.week, i]));

  const ofLevel = ctx.assignments.filter((a) => courses.get(a.courseId)?.semester === level.key);
  coLinks(ctx);
  // affectations couvertes par les séances communes d'un coordinateur (rythme « par séance ») : pas placées à part
  // Les co-intervenants couverts par les séances communes d'un coordinateur gardent leurs séances seuls (heures
  // restantes), placées après celles du coordinateur.
  const mine = ofLevel.filter((a) => a.hours > 0);
  const levelIds = new Set(ofLevel.map((a) => a.id));

  // Repartir de zéro pour ce niveau, en gardant les séances verrouillées.
  const all = db.prepare('SELECT * FROM placements WHERE campaign_id = ?').all(campaignId);
  const drop = all.filter((p) => levelIds.has(p.assignment_id) && !p.locked);
  const del = db.prepare('DELETE FROM placements WHERE id = ?');
  db.transaction(() => drop.forEach((p) => del.run(p.id)))();
  const kept = all.filter((p) => !drop.includes(p));
  const st = buildState(ctx, kept);
  st.pidAssignment = new Map(kept.map((p) => [p.id, p.assignment_id]));
  let evals = 0;

  const ins = db.prepare('INSERT INTO placements (campaign_id, assignment_id, week, day, slot, room, kind) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insCo = db.prepare('INSERT INTO placements (campaign_id, assignment_id, week, day, slot, room, co) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const unplaced = [];
  const warnings = [];
  let placed = 0;
  let placedH = 0;
  const recs = new Map(); // séances posées par cette génération (déplaçables par la passe d'amélioration)
  let improved = 0;

  const jobs = mine.map((a) => {
    const course = courses.get(a.courseId);
    const draft = ctx.drafts.get(a.teacherId) || {};
    const { iv } = wishFor(draft, a);
    let plan = sessionPlan(ctx, a);
    const coordinator = ctx.coFollowers.get(a.id) || null;
    if (coordinator && plan.seq) {
      // son propre déroulé : seulement ses séances seul (les communes sont placées par le coordinateur)
      const solo = plan.seq.filter((q) => !q.with.length && !q.without);
      plan = solo.length ? { ...plan, seq: solo } : { ...plan, seq: null, rhythm: 'weekly', perWeek: 1 };
    }
    let wk = weeks.map((w) => w.week);
    let wkFree = wk;
    const customWeeks = plan.custom ? [...plan.custom.keys()] : null;
    if (customWeeks) { wk = wk.filter((w) => customWeeks.includes(w)); wkFree = wk; }
    else if (iv && !iv.anyWeeks && iv.weeks?.length) {
      const chosen = wk.filter((w) => iv.weeks.includes(w));
      // Scénario (2e passage seulement) : semaines choisies d'abord, puis les autres si elles ne suffisent pas
      if (chosen.length) { wkFree = sc?.freeWeeks ? [...chosen, ...wk.filter((w) => !chosen.includes(w))] : chosen; wk = chosen; }
      else warnings.push(`${course.code} ${a.type} ${describe(ctx, a).group} : aucune des semaines choisies n’est une semaine de cours du niveau, toutes les semaines ont été utilisées.`);
    }
    if (draft.availableFromWeek && calIdx.has(draft.availableFromWeek)) {
      wk = wk.filter((w) => calIdx.get(w) >= calIdx.get(draft.availableFromWeek));
      wkFree = wkFree.filter((w) => calIdx.get(w) >= calIdx.get(draft.availableFromWeek));
    }
    const remaining = Math.max(0, plan.hours - (st.hours.get(a.id) || 0));
    // Une semaine sur deux : semaines paires d'abord. Sinon dans l'ordre ; la semaine de départ est choisie plus bas
    // (départs échelonnés), une fois l'ordre de placement connu.
    const order = plan.rhythm === 'biweekly' ? [...wk.filter((_, i) => i % 2 === 0), ...wk.filter((_, i) => i % 2 === 1)] : wk;
    const needWeeks = Math.ceil(Math.ceil((remaining - TOL) / (plan.minutes / 60)) / Math.max(1, plan.perWeek));
    const { list, size } = roomCandidates(ctx, a);
    const chosenWeeks = !plan.custom && sc?.freeWeeks && iv && !iv.anyWeeks && iv.weeks?.length ? iv.weeks : null;
    return { a, course, plan, wk, wkFree, order, needWeeks, remaining, roomsOk: list.length > 0, size, slots: 0, chosenWeeks, coordinator, lang: langKey(ctx, a) ? course.id : null };
  });
  // Groupes en parallèle (Répartition) : le « meneur » (le plus gros volume) place ses séances, ses partenaires
  // sont placés au même moment, chacun dans sa salle. Impossible si deux d'entre eux partagent un enseignant ou un groupe.
  const followers = new Set();
  const bundles = new Map();
  for (const job of jobs) if (job.a.syncGroup) {
    if (!bundles.has(job.a.syncGroup)) bundles.set(job.a.syncGroup, []);
    bundles.get(job.a.syncGroup).push(job);
  }
  for (const list of bundles.values()) {
    if (list.length < 2) continue;
    const label = list.map((j) => `${j.course.code} ${j.a.type} ${describe(ctx, j.a).group}`).join(' + ');
    const clash = list.some((x, i) => list.slice(i + 1).some((y) => x.a.teacherId === y.a.teacherId
      || st.atomsOf(x.a).some((u) => st.atomsOf(y.a).includes(u))));
    if (clash) { warnings.push(`${label} : groupes en parallèle impossibles (même enseignant ou groupes qui se recoupent) — placés séparément.`); continue; }
    list.sort((x, y) => y.remaining - x.remaining);
    const [lead, ...rest] = list;
    lead.partners = rest.map((j) => ({ job: j, done: 0 }));
    for (const j of rest) followers.add(j);
  }
  const priority = placementPriority(ctx, jobs, level.level);
  jobs.sort((x, y) => priority.compare(x, y));
  // co-intervenant : juste après son coordinateur (ses heures communes sont alors connues)
  for (const f of jobs.filter((j) => j.coordinator)) {
    const lead = jobs.findIndex((j) => j.a.id === f.coordinator);
    if (lead < 0) continue;
    jobs.splice(jobs.indexOf(f), 1);
    jobs.splice(jobs.findIndex((j) => j.a.id === f.coordinator) + 1, 0, f);
  }
  if (timetableRules(cfg).spread !== 'early') staggerStarts(jobs.filter((j) => !followers.has(j)), (j) => st.atomsOf(j.a));

  /**
   * Place un enseignement. 1er passage : toutes les règles et tous les souhaits. 2e passage (scénarios) : seulement ce
   * qui reste à placer, avec les règles assouplies — les entorses restent ainsi le moins nombreuses possible.
   */
  const runJob = (job, relaxed) => {
      const { a, plan } = job;
      const partners = job.partners || [];
      if (!job.st && job.coordinator) {
        // heures restantes une fois comptées ses séances communes (et « juste lui ») posées par le coordinateur
        job.remaining = Math.max(0, plan.hours - (st.hours.get(a.id) || 0));
      }
      if (!job.st) job.st = { usual: new Map(), used: new Set(), doneH: 0, withoutRoom: 0 };
      const S = job.st;
      const usual = S.usual;
      const used = S.used;
      const idx = new Map(job.wkFree.map((w, i) => [w, i]));
      const place = (w, spec = null) => {
        const doneH = S.doneH;
        const left = job.remaining - doneH;
        if (left <= TOL) return false;
        // dernière séance raccourcie au reliquat (au quart d'heure supérieur) ; rythme personnalisé : durée prévue
        const minutes = Math.min(spec?.minutes || plan.minutes, Math.max(STEP, Math.ceil((left * 60) / STEP) * STEP));
        const active = partners.filter((p) => p.job.remaining - p.done > TOL);
        let best = null;
        let partnerRooms = [];
        const co = spec?.co || [];
        // rythme « par séance » : après la séance précédente
        const onDay = (list) => list.filter((c) => (!spec?.day || c.day === spec.day) && (spec?.after == null || timeKey(ctx, w, c.day, c.start) >= spec.after));
        if (!active.length) [best] = spec?.day || spec?.after != null ? onDay(candidates(ctx, st, a, w, minutes, { usual, co })) : candidates(ctx, st, a, w, minutes, { usual, limit: 1, co });
        else {
          // Premier créneau où le meneur ET tous ses partenaires sont libres, chacun avec sa salle.
          for (const c of onDay(candidates(ctx, st, a, w, minutes, { usual }))) {
            const taken = new Set(c.room ? [c.room] : []);
            const roomsFor = [];
            const ok = active.every((p) => {
              if (check(ctx, st, p.job.a, w, c.day, c.start, c.end, null).length) return false;
              const list = roomCandidates(ctx, p.job.a).list.filter((x) => !taken.has(x.name));
              const room = freeRoom(ctx, st, list, w, c.day, c.start, c.end);
              if (list.length && !room) return false;
              if (room) taken.add(room);
              roomsFor.push(room);
              return true;
            });
            if (ok) { best = c; partnerRooms = roomsFor; break; }
          }
        }
        if (!best) return false;
        const slot = spanOf(best.start, minutes);
        if (relaxed) {
          // entorses de ce placement (règles assouplies par le scénario)
          const label = `${job.course.code} ${a.type} ${describe(ctx, a).group}`;
          check(ctx, st, a, w, best.day, best.start, best.end, null, { co });
          const codes = new Set(ctx.lastRelaxed.map((x) => x.code));
          if (job.chosenWeeks && !job.chosenWeeks.includes(w)) codes.add('weeks');
          if (plan.rhythm === 'biweekly' && [...used].some((u) => Math.abs(idx.get(u) - idx.get(w)) === 1)) codes.add('rhythm');
          if (!best.room && roomCandidates(ctx, a).list.length) codes.add('noRoom');
          for (const code of codes) {
            if (!broken.has(code)) broken.set(code, { count: 0, items: new Set() });
            broken.get(code).count += 1;
            broken.get(code).items.add(label);
          }
        }
        const r = co.length ? insCo.run(campaignId, a.id, w, best.day, slot, best.room, JSON.stringify(co)) : ins.run(campaignId, a.id, w, best.day, slot, best.room, null);
        st.add(a, w, best.day, slot, best.room, Number(r.lastInsertRowid), null, co);
        recs.set(Number(r.lastInsertRowid), { aid: a.id, w, d: best.day, slot, room: best.room, movable: !partners.length && !co.length });
        S.lastKey = timeKey(ctx, w, best.day, best.end);
        active.forEach((p, i) => {
          const rr = ins.run(campaignId, p.job.a.id, w, best.day, slot, partnerRooms[i], null);
          st.add(p.job.a, w, best.day, slot, partnerRooms[i], Number(rr.lastInsertRowid));
          p.done += minutes / 60;
          placed += 1;
        });
        usual.set(`${best.day}|${best.start}`, (usual.get(`${best.day}|${best.start}`) || 0) + 1);
        used.add(w);
        if (!best.room && ctx.rooms.length && !noRoomNeeded(ctx, a)) S.withoutRoom += 1;
        S.doneH += minutes / 60;
        placed += 1;
        return true;
      };
      const left = () => job.remaining - S.doneH;
      if (plan.seq) {
        // Rythme « par séance » : dans l'ordre, une séance par semaine en principe, chacune après la précédente ;
        // « 1re semaine » / « dernière semaine » sans numéro. Une séance impossible arrête la suite (l'ordre compte).
        S.seqDone ??= 0;
        S.seqWeek ??= -1;
        S.lastKey ??= null;
        const wk = job.wk;
        S.seqWarned ??= new Set();
        for (let i = S.seqDone; i < plan.seq.length; i++) {
          const sp = plan.seq[i];
          if (!sp.without && left() <= TOL) { S.seqDone = i + 1; continue; }
          const rest = plan.seq.length - i; // séances restantes : laisser assez de semaines aux suivantes
          const tail = Math.max(S.seqWeek + 1, 0);
          const idxs = sp.at === 'first' ? [0] : sp.at === 'last' ? [wk.length - 1]
            : [...Array.from({ length: Math.max(0, wk.length - tail) }, (_, k) => tail + k).filter((k) => k <= wk.length - rest || k === wk.length - 1),
              ...(S.seqWeek >= 0 ? [S.seqWeek] : [])];
          let ok = false;
          if (sp.without) {
            // « sans moi » : séance du co-intervenant (sa ligne de Répartition sur ce groupe), les autres éventuels avec lui
            const bx = coLinks(ctx).get(`${a.id}|${sp.with[0]}`);
            const bA = bx && st.byId.get(bx);
            if (!bA) {
              if (!S.seqWarned.has(i)) { S.seqWarned.add(i); warnings.push(`${job.course.code} ${a.type} ${describe(ctx, a).group} : séance ${i + 1} « juste ${teacherName(ctx, sp.with[0])} » — ${teacherName(ctx, sp.with[0])} n’a pas d’heures dans Répartition pour ce groupe (ajoutez-le avec « + ») ; séance non placée.`); }
              S.seqDone = i + 1;
              continue;
            }
            const rest = sp.with.slice(1);
            for (const wi of [...new Set(idxs)]) {
              if (wi < 0 || wi >= wk.length) continue;
              const c = candidates(ctx, st, bA, wk[wi], sp.minutes, { co: rest }).find((x) => S.lastKey == null || timeKey(ctx, wk[wi], x.day, x.start) >= S.lastKey);
              if (!c) continue;
              const slot = spanOf(c.start, sp.minutes);
              const r = rest.length ? insCo.run(campaignId, bA.id, wk[wi], c.day, slot, c.room, JSON.stringify(rest)) : ins.run(campaignId, bA.id, wk[wi], c.day, slot, c.room, null);
              st.add(bA, wk[wi], c.day, slot, c.room, Number(r.lastInsertRowid), null, rest);
              S.lastKey = timeKey(ctx, wk[wi], c.day, c.end);
              S.seqWeek = Math.max(S.seqWeek, wi);
              placed += 1;
              placedH += sp.minutes / 60;
              ok = true;
              break;
            }
          } else {
            for (const wi of [...new Set(idxs)]) {
              if (wi < 0 || wi >= wk.length) continue;
              if (place(wk[wi], { minutes: sp.minutes, co: sp.with, after: S.lastKey })) { S.seqWeek = Math.max(S.seqWeek, wi); ok = true; break; }
            }
          }
          if (!ok) break;
          S.seqDone = i + 1;
        }
        return;
      }
      if (plan.custom) {
        // Rythme personnalisé : exactement les séances prévues, semaine par semaine (dates précises comprises).
        // 2e passage (scénario) : seulement celles qui n'ont pas pu être placées, avec les règles assouplies.
        S.specDone ??= new Set();
        for (const w of job.wk) {
          (plan.custom.get(w)?.sessions || []).forEach((spec, i) => {
            const k = `${w}|${i}`;
            if (S.specDone.has(k) || left() <= TOL) return;
            if (place(w, spec)) S.specDone.add(k);
          });
        }
        return;
      }
      const nextToUsed = (w) => !(relaxed && sc?.freeRhythm) && plan.rhythm === 'biweekly' && [...used].some((u) => Math.abs(idx.get(u) - idx.get(w)) === 1);
      if (!relaxed) {
        // 1er passage : une séance par semaine (ou plus si la norme le permet), dans l'ordre du rythme
        for (const w of job.order) {
          if (left() <= TOL) break;
          if (nextToUsed(w)) continue;
          for (let k = 0; k < plan.perWeek && left() > TOL; k += 1) if (!place(w)) break;
        }
        // Rattrapage : semaines encore libres (le rythme alterné reste respecté)
        for (const w of job.wk) {
          if (left() <= TOL) break;
          if (used.has(w) || nextToUsed(w)) continue;
          place(w);
        }
        return;
      }
      // 2e passage (scénario) : autres semaines (si autorisé), puis séances supplémentaires dans les semaines utilisées
      for (const w of job.wkFree) {
        if (left() <= TOL) break;
        if (used.has(w) || nextToUsed(w)) continue;
        place(w);
      }
      for (let round = 0; round < (sc.extraPerWeek || 0); round += 1) {
        for (const w of job.wkFree) {
          if (left() <= TOL) break;
          place(w);
        }
      }
  };

  const updPl = db.prepare('UPDATE placements SET day = ?, slot = ?, room = ? WHERE id = ?');
  const improveJob = (job) => {
    const { a, plan } = job;
    if (!job.st) job.st = { usual: new Map(), used: new Set(), doneH: 0, withoutRoom: 0 };
    const roomsA = roomCandidates(ctx, a);
    const { first, last } = dayWindow(ctx.cfg);
    const ownKeys = [`T${a.teacherId}`, ...st.atomsOf(a).map((x) => `G${x}`)];
    const order = new Map(job.wk.map((w, i) => [w, i]));
    let n = 0;
    for (const w of job.wk) {
      if (plan.rhythm === 'biweekly' && [...job.st.used].some((u) => u !== w && Math.abs(order.get(u) - order.get(w)) === 1)) continue;
      while (job.remaining - job.st.doneH > TOL && (st.perWeek.get(`${a.id}|${w}`) || 0) < plan.perWeek) {
        const left = job.remaining - job.st.doneH;
        const mins = Math.min(plan.minutes, Math.max(STEP, Math.ceil((left * 60) / STEP) * STEP));
        let done = false;
        search: for (const dd of ctx.cfg.days) {
          for (let start = Math.ceil(first / STEP) * STEP; start + mins <= last; start += 2 * STEP) {
            const end = start + mins;
            const blockers = new Set();
            for (const k of ownKeys) for (const m of units(start, end)) { const p = st.busy.get(`${k}|${w}|${dd.key}|${m}`); if (p !== undefined) blockers.add(p); }
            if (blockers.size !== 1) continue; // libre (déjà essayé) ou plusieurs séances à déplacer
            const pid = [...blockers][0];
            const r = recs.get(pid);
            const b = r?.movable ? st.byId.get(r.aid) : null;
            if (!b || b.syncGroup || st.kinds.get(pid) === 'eval') continue;
            st.remove(b, r.w, r.d, r.slot, r.room, pid);
            let ok = false;
            if (!check(ctx, st, a, w, dd.key, start, end, null).length) {
              const room = freeRoom(ctx, st, roomsA.list, w, dd.key, start, end);
              if (!roomsA.list.length || room) {
                const slotA = spanOf(start, mins);
                st.add(a, w, dd.key, slotA, room, -1); // réservé le temps de chercher une autre place à la séance déplacée
                const bMin = toMin(slotEnd(r.slot)) - toMin(slotStart(r.slot));
                const alt = candidates(ctx, st, b, r.w, bMin, { limit: 1 })[0];
                st.remove(a, w, dd.key, slotA, room, -1);
                if (alt) {
                  const slotB = spanOf(alt.start, bMin);
                  updPl.run(alt.day, slotB, alt.room, pid);
                  st.add(b, r.w, alt.day, slotB, alt.room, pid);
                  recs.set(pid, { ...r, d: alt.day, slot: slotB, room: alt.room });
                  const id = Number(ins.run(campaignId, a.id, w, dd.key, slotA, room, null).lastInsertRowid);
                  st.add(a, w, dd.key, slotA, room, id);
                  recs.set(id, { aid: a.id, w, d: dd.key, slot: slotA, room, movable: true });
                  job.st.doneH += mins / 60;
                  job.st.used.add(w);
                  placed += 1;
                  n += 1;
                  ok = true;
                }
              }
            }
            if (!ok) st.add(b, r.w, r.d, r.slot, r.room, pid);
            else { done = true; break search; }
          }
        }
        if (!done) break;
      }
    }
    return n;
  };

  db.transaction(() => {
    const active = jobs.filter((j) => !followers.has(j)); // les partenaires sont placés avec leur meneur
    // 1er passage : tout respecter
    const saved = { relax: ctx.relax, extra: ctx.extraPerWeek };
    ctx.relax = null; ctx.extraPerWeek = 0;
    // « À placer après » : un enseignement attend que ceux qu'il doit suivre soient placés (sinon l'ordre de priorité)
    const ordered = [];
    const waiting = [...active];
    const deps = (job) => { const t = afterTargets(ctx, st, job.a); return t ? waiting.filter((j) => j !== job && t.targets.some((b) => b.id === j.a.id)) : []; };
    while (waiting.length) {
      const i = Math.max(0, waiting.findIndex((j) => !deps(j).length)); // cycle : on prend le premier
      ordered.push(...waiting.splice(i, 1));
    }
    for (const job of ordered) runJob(job, false);
    // Passe d'amélioration (toujours dans les règles) : pour un enseignement incomplet, on déplace une séance déjà posée
    // qui occupe le seul créneau possible, si elle peut aller ailleurs la même semaine.
    for (const job of active) if (job.remaining - job.st.doneH > TOL && !(job.partners || []).length && !job.plan.custom && !job.plan.seq) improved += improveJob(job);
    // 2e passage : seulement le reste, règles du scénario assouplies
    if (sc) {
      ctx.relax = saved.relax; ctx.extraPerWeek = saved.extra;
      for (const job of active) if (job.remaining - job.st.doneH > TOL) runJob(job, true);
    }
    for (const job of active) {
      const { a, plan } = job;
      const partners = job.partners || [];
      const { doneH, withoutRoom } = job.st;
      placedH += doneH;
      const label = `${job.course.code} ${a.type} ${describe(ctx, a).group}`;
      for (const p of partners) {
        placedH += p.done;
        const miss = Math.round((p.job.remaining - p.done) * 100) / 100;
        if (miss > TOL) unplaced.push({ ...describe(ctx, p.job.a), missingHours: miss, reason: `En parallèle avec ${label} : pas assez de créneaux communs (enseignants, groupes ou salles déjà pris).` });
      }
      const wishP = wishFor(ctx.drafts.get(a.teacherId), a).wish;
      if ((wishP?.parallel || wishP?.parallelWith) && !a.syncGroup) {
        const pw = wishP.parallelWith;
        const what = [pw ? `${ctx.courses.get(pw.courseId)?.code || '?'} ${pw.type}${pw.group ? ` ${pw.group}` : ''}` : '', wishP.parallel].filter(Boolean).join(' — ');
        warnings.push(`${label} : l’enseignant souhaite intervenir en même temps que « ${what} » — reliez les groupes dans Répartition (« en même temps que »).`);
      }
      const { wish } = wishFor(ctx.drafts.get(a.teacherId), a);
      if (wish && wish.interventions?.[0]?.type === a.type) {
        if (wish.coTeachers) warnings.push(`${label} : co-intervention « ${wish.coTeachers} » — à coordonner.`);
        if (wish.coAny) warnings.push(`${label} : co-intervenant indifférent (à définir) — choisissez le collègue et ajoutez-le dans Répartition.`);
        if (wish.roomNote) warnings.push(`${label} : besoin de salle particulier « ${wish.roomNote} » — à vérifier.`);
        if (wish.afterCourseId && !afterTargets(ctx, st, a) && !(wish.afterCourseId === a.courseId && (!wish.afterType || wish.afterType === a.type))) warnings.push(`${label} : doit commencer après ${ctx.courses.get(wish.afterCourseId)?.code || 'une autre ressource'}${wish.afterType ? ` ${wish.afterType}` : ''}, qui n’est pas encore affecté(e) pour ces étudiants — ordre à vérifier.`);
      }
      if (withoutRoom) warnings.push(`${label} : ${withoutRoom} séance(s) sans salle (aucune salle ne convient : effectif ${job.size}, équipements demandés).`);
      const missing = Math.round((job.remaining - doneH) * 100) / 100;
      if (missing > TOL) {
        let reason = 'Plus de créneau possible : enseignant, groupe ou salle déjà pris, ou règles (une séance par semaine, pauses, jours de présence) sur les semaines restantes.';
        if (!job.wk.length) reason = 'Aucune semaine de cours disponible (calendrier, semaines choisies, date de début).';
        else if (rooms.length && !job.roomsOk && !noRoomNeeded(ctx, a)) reason = `Aucune salle ne convient (effectif ${job.size}, équipements demandés).`;
        else if (job.wk.length * plan.perWeek * plan.minutes / 60 < job.remaining - TOL) reason = `Pas assez de semaines : ${job.wk.length} semaine(s) × ${plan.perWeek} séance(s) de ${plan.minutes / 60} h. Autorisez plus d’une séance par semaine (Répartition) ou allongez les séances.`;
        const empty = emptyWeeksWhy(ctx, st, a, weeks, plan.minutes, new Set(job.wk));
        unplaced.push({ ...describe(ctx, a), missingHours: missing, reason: empty ? `${reason} ${empty}` : reason });
      }
    }
    // Séances d'évaluation, une fois les cours placés
    evals = placeEvaluations(ctx, st, level, ofLevel, (a, w, day, slot, room) => Number(ins.run(campaignId, a.id, w, day, slot, room, 'eval').lastInsertRowid), warnings);
  })();
  const notRespected = [...broken].map(([code, v]) => ({ code, label: RULE_LABELS[code] || code, count: v.count, items: [...v.items].sort() }))
    .sort((x, y) => y.count - x.count);
  if (improved) warnings.unshift(`Passe d’amélioration : ${improved} séance(s) de plus placée(s) en déplaçant d’autres séances, sans assouplir les règles.`);
  return { placed, placedHours: Math.round(placedH * 100) / 100, unplaced, warnings: [...new Set(warnings)], evals, notRespected, improved };
}

/* ---------- ordre de placement ---------- */

/** Statuts : titulaires (service statutaire à faire dans le département) avant contractuels, puis vacataires. */
const STATUS_RANK = { vacataire: 0, doctorant: 0, ater: 1, contractuel: 1, ec: 2, second_degre: 2 };
const RARE_ROOMS = ['computer', 'hybrid', 'large'];
export const PRIORITY_CRITERIA = [
  'Contraintes fixes : les CM d’abord (toute la promotion), puis les enseignements limités à quelques semaines (semaines choisies, absences, « disponible à partir de »)',
  'Taux de contrainte de l’enseignant : heures à placer ÷ heures disponibles (disponibilité rapportée à la charge)',
  'Nombre de groupes par intervenant sur la ressource : un enseignant seul sur beaucoup de groupes d’abord',
  'Type d’enseignement : ressources du tronc commun, puis de parcours, puis SAÉ (après les ressources)',
  'Salle rare (informatique, hybride, grande salle) ou peu de salles adaptées',
  'Catégorie : vacataires et doctorants (créneaux imposés par un autre employeur), puis contractuels et ATER, puis titulaires',
  'Charge : volume total de l’enseignant dans la répartition',
];
/** Niveaux générés d'abord : par ordre de départ en stage (BUT3, puis BUT2, puis BUT1). */
export const levelGenerationOrder = (levels) => [...levels].sort((x, y) => Number(String(y.level).replace(/\D/g, '')) - Number(String(x.level).replace(/\D/g, '')));

/**
 * Ordre dans lequel les enseignements sont placés (le premier choisit ses créneaux en premier).
 * Critères, dans l'ordre : contraintes fixes, taux de contrainte, salle rare, charge, statut.
 */
function placementPriority(ctx, jobs, levelName = null) {
  const slotH = (() => {
    const sl = ctx.cfg.slots || [];
    if (!sl.length) return 1.5;
    const toM = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    return sl.reduce((h, x) => h + (toM(x.slice(6)) - toM(x.slice(0, 5))), 0) / sl.length / 60;
  })();
  const charge = new Map(); // heures de l'enseignant dans toute la répartition
  for (const a of ctx.assignments) charge.set(a.teacherId, (charge.get(a.teacherId) || 0) + (Number(a.hours) || 0));
  const toPlace = new Map(); // heures restant à placer pour l'enseignant (ce niveau)
  const weeksOf = new Map(); // semaines utilisables par l'enseignant
  for (const j of jobs) {
    toPlace.set(j.a.teacherId, (toPlace.get(j.a.teacherId) || 0) + j.remaining);
    if (!weeksOf.has(j.a.teacherId)) weeksOf.set(j.a.teacherId, new Set());
    for (const w of j.wk) weeksOf.get(j.a.teacherId).add(w);
  }
  const allWeeks = Math.max(1, ...jobs.map((j) => j.order.length || 0));
  // groupes du même enseignant sur la même ressource (et le même type)
  const groupsOn = new Map();
  for (const a of ctx.assignments) {
    if (a.type === 'CM') continue;
    const k = `${a.teacherId}|${a.courseId}|${a.type}`;
    groupsOn.set(k, (groupsOn.get(k) || 0) + 1);
  }
  const info = new Map();
  for (const j of jobs) {
    const t = j.a.teacherId;
    const draft = ctx.drafts.get(t) || {};
    const av = Object.values(draft.availability || {});
    const free = av.length ? av.filter((v) => v === 'possible' || v === 'preferred').length + av.filter((v) => v === 'avoid').length * 0.5 : 99;
    const nWeeks = Math.max(1, weeksOf.get(t)?.size || 1);
    const tension = (toPlace.get(t) || 0) / Math.max(0.5, free * slotH * nWeeks);
    const limitedWeeks = j.wk.length < allWeeks * 0.6 || (draft.exceptions || []).some((e) => e.from) || !!draft.availableFromWeek;
    const wish = wishFor(draft, j.a).wish;
    const rare = !noRoomNeeded(ctx, j.a) && ((wish?.rooms || []).some((r) => RARE_ROOMS.includes(r)) || (j.roomsOk && roomCandidates(ctx, j.a).list.length <= 2));
    const status = draft.teacherStatus || ctx.teachers.get(t)?.status;
    info.set(j, {
      fixed: j.a.type === 'CM' ? 0 : limitedWeeks ? 1 : 2,
      tension,
      groups: j.a.type === 'CM' ? 0 : groupsOn.get(`${t}|${j.a.courseId}|${j.a.type}`) || 1,
      kind: /^SA[EÉ]/i.test(ctx.courses.get(j.a.courseId)?.code || '') ? 2 : ctx.courses.get(j.a.courseId)?.parcours ? 1 : 0,
      rare: rare ? 0 : 1,
      charge: charge.get(t) || 0,
      status: STATUS_RANK[status] ?? 1,
    });
  }
  // Ordre manuel : il prime sur les critères automatiques (les CM restent placés d'abord, dans cet ordre)
  const list = (levelName && ctx.manualOrders?.[levelName]) || ctx.manualOrder;
  const manual = list?.length ? new Map(list.map((id, i) => [Number(id), i])) : null;
  const manualRank = (j) => (manual?.has(j.a.teacherId) ? manual.get(j.a.teacherId) : 1e6);
  const compare = (x, y) => {
    const a = info.get(x); const b = info.get(y);
    if (manual) {
      const cm = (x.a.type === 'CM' ? 0 : 1) - (y.a.type === 'CM' ? 0 : 1);
      if (cm) return cm;
      const r = manualRank(x) - manualRank(y);
      if (r) return r;
    }
    return a.fixed - b.fixed
      || (Math.abs(a.tension - b.tension) > 0.02 ? b.tension - a.tension : 0)
      || b.groups - a.groups
      || a.kind - b.kind
      || a.rare - b.rare
      || a.status - b.status
      || b.charge - a.charge
      || b.remaining - a.remaining;
  };
  return { compare, info };
}

/**
 * Ordre de placement par enseignant, tous niveaux confondus : l'ordre automatique (critères) et, s'il existe,
 * l'ordre fixé à la main. Renvoie { manual, rows: [{ teacherId, rank, autoRank, tension, … }] } trié par rang.
 */
export function teacherPlacementOrder(campaignId, levelName = null) {
  const ctx = loadContext(campaignId);
  const jobs = [];
  for (const level of ctx.levels.filter((l) => !levelName || l.level === levelName)) {
    const weeks = levelWeeks(ctx.cfg, level).map((w) => w.week);
    for (const a of ctx.assignments.filter((x) => ctx.courses.get(x.courseId)?.semester === level.key)) {
      const { iv } = wishFor(ctx.drafts.get(a.teacherId) || {}, a);
      let wk = weeks;
      if (iv && !iv.anyWeeks && iv.weeks?.length) { const ch = wk.filter((w) => iv.weeks.includes(w)); if (ch.length) wk = ch; }
      jobs.push({ a, wk, order: weeks, remaining: Number(a.hours) || 0, roomsOk: roomCandidates(ctx, a).list.length > 0 });
    }
  }
  const manualSaved = (levelName && ctx.manualOrders?.[levelName]) || ctx.manualOrder;
  ctx.manualOrder = null; // d'abord l'ordre automatique
  ctx.manualOrders = {};
  const pr = placementPriority(ctx, jobs, levelName);
  const auto = [...jobs].sort((x, y) => pr.compare(x, y));
  const autoIds = [];
  const best = new Map();
  for (const j of auto) {
    if (!best.has(j.a.teacherId)) { best.set(j.a.teacherId, pr.info.get(j)); autoIds.push(j.a.teacherId); }
  }
  // enseignants sans affectation : après, par ordre alphabétique
  const rest = [...ctx.teachers.values()].filter((t) => !best.has(t.id))
    .sort((x, y) => `${x.last_name} ${x.first_name}`.localeCompare(`${y.last_name} ${y.first_name}`)).map((t) => t.id);
  const autoAll = [...autoIds, ...rest];
  const final = manualSaved?.length
    ? [...manualSaved.map(Number).filter((id) => ctx.teachers.has(id)), ...autoAll.filter((id) => !manualSaved.map(Number).includes(id))]
    : autoAll;
  const autoRank = new Map(autoAll.map((id, i) => [id, i + 1]));
  return {
    manual: Boolean(manualSaved?.length),
    criteria: PRIORITY_CRITERIA,
    rows: final.map((id, i) => {
      const inf = best.get(id);
      return { teacherId: id, rank: i + 1, autoRank: autoRank.get(id), hasAssignments: Boolean(inf),
        tension: inf ? Math.round(inf.tension * 100) : null, cm: inf ? inf.fixed === 0 : false };
    }),
  };
}

/** Ordre de placement d'un niveau, pour l'afficher : un enseignant par ligne avec ses indicateurs. */
export function placementOrder(campaignId, levelKey) {
  const ctx = loadContext(campaignId);
  const level = ctx.levels.find((l) => l.level === levelKey || l.key === levelKey);
  if (!level) throw new Error(`Niveau inconnu : ${levelKey}`);
  const weeks = levelWeeks(ctx.cfg, level).map((w) => w.week);
  const jobs = ctx.assignments.filter((a) => ctx.courses.get(a.courseId)?.semester === level.key).map((a) => {
    const draft = ctx.drafts.get(a.teacherId) || {};
    const { iv } = wishFor(draft, a);
    let wk = weeks;
    if (iv && !iv.anyWeeks && iv.weeks?.length) { const ch = wk.filter((w) => iv.weeks.includes(w)); if (ch.length) wk = ch; }
    return { a, wk, order: weeks, remaining: Number(a.hours) || 0, roomsOk: roomCandidates(ctx, a).list.length > 0 };
  });
  const pr = placementPriority(ctx, jobs, level.level);
  jobs.sort((x, y) => pr.compare(x, y));
  const seen = new Set();
  const rows = [];
  for (const j of jobs) {
    const t = j.a.teacherId;
    if (seen.has(t)) continue;
    seen.add(t);
    const i = pr.info.get(j);
    const tt = ctx.teachers.get(t);
    rows.push({ rank: rows.length + 1, teacher: tt ? `${tt.last_name} ${tt.first_name}` : '?', first: `${ctx.courses.get(j.a.courseId)?.code} ${j.a.type}`,
      fixed: ['CM', 'Semaines limitées', ''][i.fixed], tension: Math.round(i.tension * 100), groups: i.groups, kind: ['Tronc commun', 'Parcours', 'SAÉ'][i.kind],
      rare: !i.rare, charge: i.charge, status: i.status });
  }
  return { criteria: PRIORITY_CRITERIA, rows, manual: Boolean(ctx.manualOrders?.[level.level]?.length || ctx.manualOrder?.length),
    levelOrder: levelGenerationOrder(ctx.levels).map((l) => l.level) };
}

/* ---------- scénarios ---------- */

/** Règles que les scénarios peuvent assouplir (jamais : chevauchements, créneaux impossibles, blocages, fériés, absences, calendrier). */
export const RULE_LABELS = {
  perWeek: 'Plus d’une séance par semaine pour un même enseignement',
  weeks: 'Séances hors des semaines choisies dans la fiche',
  rhythm: 'Rythme « une semaine sur deux » non tenu (semaines consécutives)',
  maxDays: 'Nombre maximum de jours de présence de l’enseignant dépassé',
  quarterBreak: 'Pas de pause entre deux cours alors que l’enseignant en demandait une',
  teacherLunch: 'Pause déjeuner de l’enseignant plus courte que demandée',
  maxSameGroup: 'Trop d’heures d’affilée avec le même groupe',
  earliest: 'Cours avant l’heure de début demandée par l’enseignant',
  latest: 'Cours après l’heure de fin demandée par l’enseignant',
  early: 'Cours à 8h00 sans accord de l’enseignant',
  studentLunch: 'Pause déjeuner des étudiants raccourcie',
  noRoom: 'Séances sans salle (toutes les salles adaptées sont prises)',
  spacing: 'Même matière deux fois dans la semaine sans 2 jours d’écart (ex. lundi et jeudi)',
  maxHoursDay: 'Plus d’heures dans la journée que le maximum demandé par l’enseignant',
  after: 'Séances placées avant celles qu’elles devaient suivre (« à placer après » de la fiche)',
};
export const SCENARIOS = [
  { id: 'fiches', title: 'Scénario 1 — Fiches respectées', text: 'Toutes les règles et tous les souhaits des fiches sont respectés ; ce qui ne rentre pas reste à placer.', relax: [], extraPerWeek: 0 },
  { id: 'rythme', title: 'Scénario 2 — Rythme assoupli', text: 'Tout est d’abord placé en respectant les fiches ; seulement pour ce qui ne rentre pas : jusqu’à 2 séances par semaine, semaines choisies et « une semaine sur deux » assouplis. Les horaires et préférences des enseignants restent respectés : le moins d’entorses possible.', relax: ['perWeek'], extraPerWeek: 1, freeWeeks: true, freeRhythm: true },
  { id: 'maximum', title: 'Scénario 3 — Placement maximal', text: 'Tout est d’abord placé en respectant les fiches ; seulement pour ce qui reste : jusqu’à 3 séances par semaine, et les préférences d’organisation des enseignants (jours de présence, heures par jour, pauses demandées en plus) deviennent souples. Les horaires des enseignants (arrivée au plus tôt, fin au plus tard, 8h00, indisponibilités à l’heure près), la pause déjeuner minimale et le maximum d’heures par jour (règles de l’emploi du temps), les créneaux « impossible », les blocages, les jours fériés et les absences restent toujours respectés.', relax: ['perWeek', 'maxDays', 'quarterBreak', 'teacherLunch', 'maxSameGroup', 'noRoom', 'spacing', 'maxHoursDay', 'after'], extraPerWeek: 2, freeWeeks: true, freeRhythm: true },
];

const WHY_LABELS = {
  busy: 'l’enseignant ou le groupe a déjà cours', unavailable: 'créneaux indiqués « impossible » par l’enseignant',
  block: 'créneaux bloqués', holiday: 'jours fériés / période sans cours', calendar: 'pas une semaine de cours du niveau (vacances, stage, évaluations)',
  absent: 'enseignant absent (dates d’indisponibilité de la fiche)', weeks: 'hors des semaines choisies dans la fiche ou avant sa date de disponibilité', maxDays: 'nombre maximum de jours de présence atteint',
  earliest: 'heure de début demandée', latest: 'heure de fin demandée', early: '8h00 non accepté', late: 'fin de journée',
  quarterBreak: 'pause entre deux cours', teacherLunch: 'pause déjeuner de l’enseignant', maxSameGroup: 'heures d’affilée avec le même groupe',
  studentLunch: 'pause déjeuner des étudiants', lunchRule: 'pause déjeuner de l’enseignant (réglage)', spacing: 'même matière sans 2 jours d’écart dans la semaine', maxDaily: 'heures de cours maximum par jour (réglage)', maxHoursDay: 'heures par jour demandées par l’enseignant', customDay: 'dates précises du rythme personnalisé', after: 'doit commencer après d’autres séances (fiche)', perWeek: 'déjà une séance cette semaine', roomPlanning: 'salle occupée', roomSize: 'salle trop petite',
};
/**
 * Explique pourquoi une affectation non placée n'a pas pu aller dans les semaines de cours où elle n'a aucune séance :
 * pour chaque semaine, la règle qui bloque le plus de créneaux. « Semaines 12, 13 : créneaux indiqués impossible… »
 */
function emptyWeeksWhy(ctx, st, a, weeks, minutes, allowed) {
  const saved = { relax: ctx.relax, extra: ctx.extraPerWeek };
  ctx.relax = new Set(Object.keys(WHY_LABELS)); // on veut connaître toutes les raisons
  ctx.extraPerWeek = 0;
  const { first, last } = dayWindow(ctx.cfg);
  const byReason = new Map();
  try {
    for (const w of weeks) {
      if (st.perWeek.get(`${a.id}|${w.week}`)) continue; // semaine déjà utilisée par cet enseignement
      if (allowed && !allowed.has(w.week)) {
        if (!byReason.has('weeks')) byReason.set('weeks', []);
        byReason.get('weeks').push(w.week);
        continue;
      }
      const count = new Map();
      let total = 0;
      for (const dd of ctx.cfg.days) {
        for (let start = Math.ceil(first / STEP) * STEP; start + minutes <= last; start += STEP * 2) {
          const hard = check(ctx, st, a, w.week, dd.key, start, start + minutes, null);
          const codes = new Set(ctx.lastRelaxed.map((x) => x.code));
          if (hard.length) codes.add('calendar');
          total += 1;
          for (const c of codes) count.set(c, (count.get(c) || 0) + 1);
        }
      }
      const top = [...count].sort((x, y) => y[1] - x[1])[0];
      if (!top) continue;
      const key = top[1] === total ? top[0] : `${top[0]}*`;
      if (!byReason.has(key)) byReason.set(key, []);
      byReason.get(key).push(w.week);
    }
  } finally { ctx.relax = saved.relax; ctx.extraPerWeek = saved.extra; }
  if (!byReason.size) return '';
  return `Semaines sans séance : ${[...byReason].map(([k, ws]) => `S${ws.join(', S')} (${k.endsWith('*') ? 'surtout : ' : ''}${WHY_LABELS[k.replace('*', '')] || k.replace('*', '')})`).join(' ; ')}.`;
}

/**
 * Trois propositions pour un niveau (ou 'all'), calculées sans rien enregistrer : heures placées, enseignements
 * incomplets et, pour chacune, ce qui n'est pas respecté. generate(…, scenarioId) applique ensuite celle choisie.
 */
export function scenarios(campaignId, levelKey, runAll) {
  const ROLLBACK = new Error('rollback');
  return SCENARIOS.map((sc) => {
    let res = null;
    try {
      db.transaction(() => { res = runAll ? runAll(sc.id) : generate(campaignId, levelKey, sc.id); throw ROLLBACK; })();
    } catch (e) { if (e !== ROLLBACK) throw e; }
    return { id: sc.id, title: sc.title, text: sc.text, placedHours: res.placedHours, placed: res.placed, evals: res.evals || 0,
      unplaced: res.unplaced, missingHours: Math.round(res.unplaced.reduce((h, u) => h + u.missingHours, 0) * 100) / 100,
      notRespected: res.notRespected || [], warnings: res.warnings };
  });
}

/**
 * Évaluations demandées dans les fiches :
 *  - « Contrôle commun (promotion) » : une séance pour toute la promotion, sur le CM (si l'enseignant le tient),
 *    sinon une par groupe ;
 *  - « Soutenances / oraux » : une séance par groupe de l'enseignant ;
 *  - « Contrôle continu, pendant les séances » : rien à placer.
 * Durée : celle de la fiche (2 h par défaut). Semaines : celles de la fiche, sinon les semaines d'évaluations du
 * calendrier, sinon les deux dernières semaines de cours. Elles ne comptent pas dans les heures du service.
 */
export function evaluationJobs(ctx, level, ofLevel) {
  const jobs = [];
  const seenCommon = new Set();
  const byTeacherCourse = new Map();
  for (const a of ofLevel) {
    const k = `${a.teacherId}|${a.courseId}`;
    if (!byTeacherCourse.has(k)) byTeacherCourse.set(k, []);
    byTeacherCourse.get(k).push(a);
  }
  // CM d'abord : le contrôle commun va de préférence à celui qui tient le CM.
  const entries = [...byTeacherCourse.values()].sort((x, y) => (x.some((a) => a.type === 'CM') ? 0 : 1) - (y.some((a) => a.type === 'CM') ? 0 : 1));
  for (const list of entries) {
    const { teacherId, courseId } = list[0];
    const ev = ctx.drafts.get(teacherId)?.wishes?.find((w) => w.courseId === courseId)?.evaluation;
    if (!ev || (ev.kind !== 'common' && ev.kind !== 'oral')) continue;
    const minutes = Math.max(STEP, Math.ceil(((ev.duration || 2) * 60) / STEP) * STEP);
    const cm = list.find((a) => a.type === 'CM');
    let targets;
    if (ev.kind === 'common') {
      if (seenCommon.has(courseId)) continue; // un seul contrôle commun par ressource
      seenCommon.add(courseId);
      targets = cm ? [cm] : list;
    } else {
      const groups = list.filter((a) => a.type !== 'CM');
      targets = groups.length ? groups : list;
    }
    for (const a of targets) jobs.push({ a, minutes, ev });
  }
  return jobs;
}

function evaluationWeeks(cfg, level, ev) {
  const ok = (w) => !weekOutside(w.monday, level, { forEval: true });
  if (ev.weeks?.length) {
    const chosen = cfg.weeks.filter((w) => ev.weeks.includes(w.week) && (w.kind === 'teaching' || w.kind === 'exam') && ok(w));
    if (chosen.length) return chosen.map((w) => w.week);
  }
  const exam = cfg.weeks.filter((w) => w.kind === 'exam' && ok(w));
  if (exam.length) return exam.map((w) => w.week);
  return levelWeeks(cfg, level).slice(-2).reverse().map((w) => w.week);
}

function placeEvaluations(ctx, st, level, ofLevel, insert, warnings) {
  let count = 0;
  const have = new Set([...st.kinds.keys()].map((pid) => st.pidAssignment?.get(pid)).filter(Boolean));
  for (const { a, minutes, ev } of evaluationJobs(ctx, level, ofLevel)) {
    const d = describe(ctx, a);
    const label = `${d.code} ${a.type === 'CM' ? 'promotion' : `${a.type} ${d.group}`}`;
    if (have.has(a.id)) continue; // évaluation verrouillée déjà en place
    let done = false;
    for (const w of evaluationWeeks(ctx.cfg, level, ev)) {
      const [best] = candidates(ctx, st, a, w, minutes, { limit: 1, kind: 'eval' });
      if (!best) continue;
      const slot = spanOf(best.start, minutes);
      const pid = insert(a, w, best.day, slot, best.room);
      st.add(a, w, best.day, slot, best.room, pid, 'eval');
      count += 1;
      done = true;
      break;
    }
    if (!done) warnings.push(`${label} : évaluation (${minutes / 60} h) non placée — aucun créneau libre sur les semaines prévues ; placez-la à la main.`);
  }
  return count;
}

/** Écarts par affectation pour un niveau : heures affectées / heures placées. */
export function coverage(ctx, levelKey) {
  const level = ctx.levels.find((l) => l.level === levelKey);
  const hours = new Map();
  const links = coLinks(ctx);
  for (const p of db.prepare("SELECT assignment_id AS id, slot, co FROM placements WHERE campaign_id = ? AND (kind IS NULL OR kind <> 'eval')").all(ctx.campaign.id)) {
    hours.set(p.id, (hours.get(p.id) || 0) + slotHours(p.slot));
    for (const X of coOf(p)) { const bx = links.get(`${p.id}|${X}`); if (bx) hours.set(bx, (hours.get(bx) || 0) + slotHours(p.slot)); }
  }
  return ctx.assignments
    .filter((a) => ctx.courses.get(a.courseId)?.semester === level?.key && a.hours > 0)
    .map((a) => ({ ...describe(ctx, a), planned: a.hours, placed: Math.round((hours.get(a.id) || 0) * 100) / 100, perWeek: sessionPlan(ctx, a).perWeek, minutes: sessionPlan(ctx, a).minutes }))
    .filter((x) => x.placed < x.planned - TOL);
}

/** État complet (toutes les séances) avec une description courte de chaque séance, pour les messages. */
function fullState(ctx) {
  const all = db.prepare('SELECT * FROM placements WHERE campaign_id = ?').all(ctx.campaign.id);
  const st = buildState(ctx, all);
  st.pidInfo = new Map(all.map((p) => {
    const a = st.byId.get(p.assignment_id);
    const d = a ? describe(ctx, a) : null;
    return [p.id, d ? `${d.code} ${d.type} ${d.group} · ${d.teacher}` : ''];
  }));
  st.pidWeek = new Map(all.map((p) => [p.id, p.week]));
  return st;
}

/** Nombre de séances déjà placées sur un créneau bloqué donné. */
export function blockOverlaps(ctx, blockId) {
  const st = fullState(ctx);
  const b = ctx.blocks.find((x) => x.id === blockId);
  if (!b) return 0;
  const only = { ...ctx, blocks: [b] };
  return db.prepare('SELECT * FROM placements WHERE campaign_id = ?').all(ctx.campaign.id).filter((p) => {
    const a = st.byId.get(p.assignment_id);
    return a && blockHits(only, st, a, p.week, p.day, toMin(slotStart(p.slot)), toMin(slotEnd(p.slot)), p.room).length > 0;
  }).length;
}

/** Règles enfreintes si la séance placementId (0 = nouvelle) était à (w, d, slot, room). Vide = possible. */
export function conflictsFor(ctx, placementId, a, w, d, slot, room, kind, coOverride = null, extraOverride = null) {
  const st = fullState(ctx);
  const row = placementId ? db.prepare('SELECT co, extra FROM placements WHERE id = ?').get(placementId) : null;
  const co = coOverride || coOf(row);
  const extra = extraOverride || extraOf(row);
  return check(ctx, st, a, w, d, toMin(slotStart(slot)), toMin(slotEnd(slot)), room, { ignorePid: placementId || 0, kind, co, extra });
}

/** Règles enfreintes par chacune des séances données (un seul calcul d'occupation pour toutes). */
export function conflictsMany(ctx, placements) {
  const st = fullState(ctx);
  const out = new Map();
  for (const p of placements) {
    const a = st.byId.get(p.assignment_id);
    if (!a) continue;
    out.set(p.id, check(ctx, st, a, p.week, p.day, toMin(slotStart(p.slot)), toMin(slotEnd(p.slot)), p.room, { ignorePid: p.id, co: coOf(p), extra: extraOf(p) }));
  }
  return out;
}

/**
 * Souhaits de la fiche de l'enseignant, que l'on peut choisir d'ignorer dans les suggestions (placement à la main) :
 * créneaux « impossible », horaires de début et de fin, 8h00, jours de présence, heures par jour, pauses demandées.
 * Les règles de l'emploi du temps (occupation, blocages, jours fériés, absences, pause déjeuner minimale…) restent.
 */
export const WISH_CODES = ['after', 'customDay', 'unavailable', 'earliest', 'latest', 'early', 'maxDays', 'maxHoursDay', 'quarterBreak', 'teacherLunch', 'maxSameGroup'];

/** Suggestions de créneaux pour une séance d'un enseignement incomplet, sur une semaine. */
export function suggest(ctx, assignmentId, week, limit = 6, { ignoreWishes = false } = {}) {
  const a = ctx.assignments.find((x) => x.id === assignmentId);
  if (!a) return [];
  const st = fullState(ctx);
  const plan = sessionPlan(ctx, a);
  const left = Math.max(0, a.hours - (st.hours.get(a.id) || 0));
  const minutes = Math.min(plan.minutes, Math.max(STEP, Math.ceil((left * 60) / STEP) * STEP));
  ctx.relax = ignoreWishes ? new Set(WISH_CODES) : null;
  try {
    return candidates(ctx, st, a, week, minutes, { limit }).map((c) => ({ ...c, slot: spanOf(c.start, minutes) }));
  } finally { ctx.relax = null; }
}

/**
 * Autres créneaux possibles pour une séance déjà placée, sur sa semaine (toutes les demi-heures) : pour chaque départ,
 * ce qu'en disent l'enseignant (libre, déjà en cours, « impossible » ou absent), les étudiants (libres ou déjà en cours),
 * la fiche (souhaité, possible, à éviter, impossible) et les autres règles. ignoreWishes : les souhaits de la fiche
 * ne bloquent pas (la couleur « souhaité » reste affichée).
 */
export function slotOptions(ctx, placementId, { ignoreWishes = false } = {}) {
  const p = db.prepare('SELECT * FROM placements WHERE id = ?').get(placementId);
  if (!p) return null;
  const st = fullState(ctx);
  const a = st.byId.get(p.assignment_id);
  if (!a) return null;
  const { cfg } = ctx;
  const draft = ctx.drafts.get(a.teacherId) || {};
  const minutes = toMin(slotEnd(p.slot)) - toMin(slotStart(p.slot));
  const { first, last } = dayWindow(cfg);
  const rooms = roomCandidates(ctx, a);
  const wk = cfg.weeks.find((x) => x.week === p.week);
  const busyKey = (key, d, start, end) => units(start, end).some((m) => {
    const pid = st.busy.get(`${key}|${p.week}|${d}|${m}`);
    return pid !== undefined && pid !== p.id;
  });
  const out = [];
  ctx.relax = ignoreWishes ? new Set(WISH_CODES) : null;
  try {
    for (const [di, dd] of cfg.days.entries()) {
      const d = dd.key;
      const date = wk ? dateOf(wk.monday, di) : null;
      for (let start = Math.ceil(Math.min(first, 8 * 60) / 30) * 30; start + minutes <= last; start += 30) {
        const end = start + minutes;
        if (d === p.day && start === toMin(slotStart(p.slot))) continue; // la place actuelle
        const wish = availability(cfg, draft, d, start, end, date, p.week);
        const absent = date && absenceAt(draft.exceptions, date, start, end);
        const teacher = busyKey(`T${a.teacherId}`, d, start, end) ? 'busy' : absent || wish === 'unavailable' ? 'unavailable' : 'free';
        const students = st.atomsOf(a).some((x) => (st.plans.get(`G${x}|${p.week}|${d}`) || []).some((y) => y.pid !== p.id && y.start < end && y.end > start && !langParallel(ctx, a, st.byId.get(y.aid)))) ? 'busy' : 'free';
        let room = p.room && !rooms.none ? p.room : null;
        if (room && units(start, end).some((m) => { const pid = st.busy.get(`R${room}|${p.week}|${d}|${m}`); return pid !== undefined && pid !== p.id; })) room = null;
        if (!room && rooms.list.length) room = freeRoom(ctx, st, rooms.list, p.week, d, start, end);
        const problems = check(ctx, st, a, p.week, d, start, end, room, { ignorePid: p.id, co: coOf(p), extra: extraOf(p) });
        // interdit : enseignant « impossible » ou absent, créneau bloqué, jour sans cours, hors calendrier
        const forbidden = teacher === 'unavailable' || problems.some((m) => !problems.soft?.includes(m) && !/a déjà cours|est prise|séance commune/.test(m));
        out.push({ day: d, start, end, slot: spanOf(start, minutes), teacher, students, wish, room, ok: problems.length === 0, problems, forbidden });
      }
    }
  } finally { ctx.relax = null; }
  return { week: p.week, minutes, options: out };
}

/** Décompte : heures placées par enseignant et par enseignement, pour un niveau (ou tous). */
export function tally(ctx, levelKey) {
  const level = ctx.levels.find((l) => l.level === levelKey);
  const st = fullState(ctx);
  const rows = ctx.assignments
    .filter((a) => !level || ctx.courses.get(a.courseId)?.semester === level.key)
    .map((a) => ({ ...describe(ctx, a), planned: a.hours, placed: Math.round((st.hours.get(a.id) || 0) * 100) / 100 }));
  const byTeacher = new Map();
  for (const r of rows) {
    const t = byTeacher.get(r.teacherId) || { teacherId: r.teacherId, teacher: r.teacher, planned: 0, placed: 0 };
    t.planned += r.planned;
    t.placed += r.placed;
    byTeacher.set(r.teacherId, t);
  }
  return { assignments: rows, teachers: [...byTeacher.values()].sort((x, y) => x.teacher.localeCompare(y.teacher)) };
}

/* ======================= Export Hyperplanning ======================= */

const DAY_FR = { MON: 'Lundi', TUE: 'Mardi', WED: 'Mercredi', THU: 'Jeudi', FRI: 'Vendredi', SAT: 'Samedi' };
const hpTime = (hhmm) => hhmm.replace(':', 'h');
const hpDuration = (s) => {
  const m = toMin(slotEnd(s)) - toMin(slotStart(s));
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
};
const frDate = (iso) => iso.split('-').reverse().join('/');

/**
 * Ce qui accompagne une ligne d'import Hyperplanning : codes des enseignants (co-intervenants compris) et le Mémo —
 * agent à créer (enseignant sans code Hyperplanning), demande de salle (amphi, salle informatique, grande salle,
 * n° demandés par l'enseignant), contrôle commun.
 */
function hpNotes(ctx, hp, a, p) {
  const ids = [a.teacherId, ...coOf(p)];
  const notes = [];
  const missing = ids.filter((id) => !hp.teacherCode(id));
  for (const id of missing) {
    const t = ctx.teachers.get(id);
    notes.push(`Agent à créer dans Hyperplanning : ${teacherHpName(ctx, id)}${t?.email ? ` (${t.email})` : ''}`);
  }
  const { wish } = wishFor(ctx.drafts.get(a.teacherId), a);
  const course = ctx.courses.get(a.courseId);
  const wantedRooms = (wish?.preferredRooms || []).filter(Boolean);
  const needs = (wish?.rooms || []).filter((r) => r !== 'online' && r !== 'projector');
  if ((wish?.rooms || []).includes('online')) notes.push('Cours en ligne : pas de salle');
  else {
    const kinds = [...(a.type === 'CM' ? ['Amphi'] : []), ...needs.map((r) => ROOM_NEEDS[r])];
    // un CM déjà placé dans une salle, sans demande particulière de la fiche : rien à signaler
    if ((kinds.length || wantedRooms.length || wish?.roomNote) && !(p.room && !needs.length && !wantedRooms.length && !wish?.roomNote)) {
      notes.push(`Salle demandée : ${[kinds.join(', '), wantedRooms.length ? `n° ${wantedRooms.join(', ')}` : '', wish?.roomNote].filter(Boolean).join(' — ')}${p.room ? ` (placée : ${p.room})` : ''}`);
    }
  }
  const ev = wish?.evaluation;
  if (ev && (ev.kind === 'common' || ev.kind === 'oral')) {
    const what = `${EVALUATION_KINDS[ev.kind]}${ev.duration ? `, ${fmtH(ev.duration)}` : ''}${ev.weeks?.length ? `, S${ev.weeks.join(', S')}` : ''}${ev.note ? ` — ${ev.note}` : ''}`;
    notes.push(p.kind === 'eval' ? `${what}` : `${ev.kind === 'common' ? 'Contrôle commun prévu' : 'Soutenances prévues'} : ${what.replace(/^[^,]*,?\s*/, '')}`);
  } else if (p.kind === 'eval') notes.push('Évaluation');
  if (course?.kind === 'SAE' && coOf(p).length) notes.push(`Co-enseignement : ${coOf(p).map((id) => teacherHpName(ctx, id)).join(', ')}`);
  return { allCodes: ids.map((id) => hp.teacherCode(id)).filter(Boolean).join(','), wantedRooms, memo: notes.join(' | ') };
}

/** label : ce que voit l'équipe ; header : l'en-tête écrit dans le fichier. */
/**
 * Colonnes de l'export Hyperplanning. hp : la rubrique à choisir dans la fenêtre d'import d'Hyperplanning, dans le même
 * ordre que les colonnes (guide affiché à l'écran) ; null : colonne d'information, à ne pas importer.
 */
export const HP_COLUMNS = {
  matiere: { label: 'Matière : code Apogée (VGER101…)', header: 'Matière', hp: 'Matière › UID-Identifiant', get: (r) => r.apogee || r.code },
  libelle: { label: 'Libellé de la matière', header: 'Libellé', hp: 'Matière › Libellé', get: (r) => r.title },
  type: { label: 'Type (CM, TD, TP)', header: 'Type', hp: 'Type', get: (r) => r.type },
  enseignant: { label: 'Enseignant : code Hyperplanning (co-intervenants compris) ; sans code → Mémo', header: 'Enseignant', hp: 'Enseignant › UID-Identifiant', get: (r) => r.allCodes },
  enseignantNom: { label: 'Enseignant : NOM Prénom', header: 'Enseignant (nom)', hp: 'Enseignant › Nom', get: (r) => r.teacherHp },
  promotion: { label: 'Promotion / groupe au format Hyperplanning (<PROMOTION><PARTITION>GROUPE)', header: 'Promotion', hp: 'Promotion › Nom', get: (r) => r.hpAudience },
  codePromotion: { label: 'Code de la promotion (code étape : V1GA, V3GAP…)', header: 'Code promotion', hp: 'Promotion › Code', get: (r) => r.promoCode },
  salle: { label: 'Salle : placée, sinon n° demandé par l’enseignant', header: 'Salle', hp: 'Salle › Nom', get: (r) => r.room || r.wantedRooms[0] || '' },
  jour: { label: 'Jour', header: 'Jour', hp: 'Jour', get: (r) => DAY_FR[r.day] || r.day },
  debut: { label: 'Heure de début (08h30)', header: 'Heure de début', hp: 'Heure début', get: (r) => hpTime(slotStart(r.slot)) },
  duree: { label: 'Durée (1h30)', header: 'Durée', hp: 'Durée', get: (r) => hpDuration(r.slot) },
  semaines: { label: 'Semaines, numérotées comme dans Hyperplanning (1 = 1re semaine du calendrier)', header: 'Semaines', hp: 'Période › Semaines', get: (r) => r.hpWeeks.join(',') },
  nb: { label: 'Nombre de séances', header: 'Nombre de séances', hp: 'Nombre de séances du cours', get: (r) => r.weeks.length },
  memo: { label: 'Mémo : agent à créer, salle demandée (amphi, salle info, grande salle, n°), contrôle commun', header: 'Mémo', hp: 'Mémo', get: (r) => r.memo },
  // informations (ne pas importer)
  fin: { label: 'Heure de fin (information)', header: 'Heure de fin', hp: null, get: (r) => hpTime(slotEnd(r.slot)) },
  semainesCal: { label: 'Semaines du calendrier civil : 37, 38… (information)', header: 'Semaines (calendrier)', hp: null, get: (r) => r.weeks.join(',') },
  premiere: { label: 'Date de la 1re séance (information)', header: 'Première séance', hp: null, get: (r) => frDate(r.firstDate) },
  derniere: { label: 'Date de la dernière séance (information)', header: 'Dernière séance', hp: null, get: (r) => frDate(r.lastDate) },
  nature: { label: 'Nature : Cours / Évaluation (information)', header: 'Nature', hp: null, get: (r) => (r.kind === 'eval' ? 'Évaluation' : 'Cours') },
  email: { label: 'E-mail de l’enseignant (information)', header: 'E-mail', hp: null, get: (r) => r.email },
};
/** Le format d'import de l'IUT : enseignant par son code, Mémo pour ce qui reste à créer ou à réserver. */
export const HP_FORMAT = ['matiere', 'libelle', 'type', 'enseignant', 'promotion', 'codePromotion', 'salle', 'jour', 'debut', 'duree', 'semaines', 'nb', 'memo'];
export const HP_DEFAULT = { v: 2, columns: HP_FORMAT, separator: ';', perSession: false, week1: null };
/** Formats enregistrés avant la 2.6.23 : anciennes colonnes → nouvelles (null : retirée, doublon ou inutile). */
const HP_OLD = {
  enseignant: 'enseignantNom', enseignantUid: 'enseignant', enseignantCode: 'enseignant', enseignants: 'enseignant', hpPromotion: 'promotion',
  codeEtape: 'codePromotion', salleDemandee: 'salle', semainesHp: 'semaines', code: null, codeGroupe: null, promotion: null, semestre: null, partition: null, groupe: null,
};
export function hpMigrate(cfg) {
  if (!cfg?.columns?.length) return HP_DEFAULT;
  const cols = cfg.v >= 2 ? cfg.columns : cfg.columns.map((k) => (k in HP_OLD ? HP_OLD[k] : k));
  const kept = [...new Set(cols.filter((k) => k && HP_COLUMNS[k]))];
  return { ...HP_DEFAULT, ...cfg, v: 2, columns: kept.length ? kept : HP_FORMAT };
}

/**
 * Contrôle avant l'import dans Hyperplanning : ce qui sera créé à tort ou mal rangé si on importe tel quel.
 * Rouge (error) : à corriger avant d'importer ; orange (warn) : à vérifier ; bleu (info) : pour mémoire.
 */
export function hpCheck(campaignId, levelKey, { teacherId = null, week1 = null } = {}) {
  const ctx = loadContext(campaignId);
  const rows = exportRows(campaignId, levelKey, { teacherId, week1 });
  const items = [];
  const count = (list, f) => { const m = new Map(); for (const r of list) { const k = f(r); m.set(k, (m.get(k) || 0) + 1); } return [...m].map(([k, n]) => ({ label: k, rows: n })); };
  const noCode = rows.filter((r) => r.memo.includes('Agent à créer'));
  if (noCode.length) {
    const names = count(noCode.flatMap((r) => r.memo.split(' | ').filter((m) => m.startsWith('Agent à créer')).map((m) => ({ n: m.replace('Agent à créer dans Hyperplanning : ', '') }))), (x) => x.n);
    items.push({ tone: 'warn', key: 'teachers', title: `${names.length} enseignant(s) sans code Hyperplanning`, text: 'Leurs lignes sont importées sans enseignant ; le Mémo demande la création de l’agent. Saisissez leur code ci-dessous si l’agent existe déjà.', list: names });
  }
  const noApogee = rows.filter((r) => !r.apogee);
  if (noApogee.length) items.push({ tone: 'error', key: 'courses', title: `${new Set(noApogee.map((r) => r.code)).size} matière(s) sans code Apogée`, text: 'Hyperplanning créerait une nouvelle matière avec le code du programme (R1.01…), en double de la vraie. Renseignez le code Apogée dans Répartition › catalogue.', list: count(noApogee, (r) => `${r.code} — ${r.title}`) });
  // TD / TP sans groupe Hyperplanning : sans gravité si c'est le seul groupe de la promotion (un parcours = un TD),
  // mais deux groupes envoyés sur la même promotion se chevaucheraient dans Hyperplanning
  const sansGroupe = rows.filter((r) => r.type !== 'CM' && !String(r.hpAudience).includes('<'));
  const groupsByPromo = new Map();
  for (const r of sansGroupe) { if (!groupsByPromo.has(r.hpAudience)) groupsByPromo.set(r.hpAudience, new Set()); groupsByPromo.get(r.hpAudience).add(r.group); }
  const noGroup = sansGroupe.filter((r) => groupsByPromo.get(r.hpAudience).size > 1);
  if (noGroup.length) items.push({ tone: 'warn', key: 'groups', title: `${noGroup.length} ligne(s) de TD / TP sans groupe Hyperplanning`, text: 'Le groupe n’a pas de correspondance : la ligne part sur toute la promotion du parcours, et deux groupes au même moment seraient en conflit dans Hyperplanning. Écrivez le nom du groupe dans la correspondance ci-dessous.', list: count(noGroup, (r) => `${r.group} → ${r.hpAudience}`) });
  const noRoom = rows.filter((r) => !r.room && !r.wantedRooms.length && !r.memo.includes('en ligne'));
  if (noRoom.length) items.push({ tone: 'info', key: 'rooms', title: `${noRoom.length} ligne(s) sans salle`, text: 'Importées sans salle (le Mémo indique l’amphi, la salle info ou la grande salle demandée quand la fiche le précise).' });
  const w1 = week1 || hpWeek1Default(ctx.cfg);
  const firstTeach = ctx.cfg.weeks.find((w) => w.kind === 'teaching');
  if (firstTeach) {
    const n = Math.round((Date.parse(`${firstTeach.monday}T00:00:00Z`) - Date.parse(`${w1}T00:00:00Z`)) / 6048e5) + 1;
    const bad = rows.some((r) => r.hpWeeks.some((x) => x < 1 || x > 53));
    items.push({ tone: bad ? 'error' : 'info', key: 'weeks', title: bad ? 'Semaines hors du calendrier Hyperplanning' : `La semaine du ${frDate(firstTeach.monday)} sera la semaine ${n} dans Hyperplanning`, text: `La semaine 1 est celle du lundi ${frDate(w1)}. Vérifiez dans Hyperplanning que la semaine du ${frDate(firstTeach.monday)} porte bien le n° ${n} ; sinon changez la semaine 1 ci-dessous.` });
  }
  const missing = (levelKey === 'all' ? ctx.levels.map((l) => l.level) : [levelKey]).flatMap((l) => coverage(ctx, l));
  const mine = teacherId > 0 ? missing.filter((m) => m.teacherId === teacherId) : teacherId < 0 ? missing.filter((m) => m.teacherId !== -teacherId) : missing;
  if (mine.length) items.push({ tone: 'warn', key: 'missing', title: `${Math.round(mine.reduce((h, m) => h + m.planned - m.placed, 0) * 10) / 10} h pas encore placées`, text: 'Elles ne sont pas dans le fichier : placez-les dans l’emploi du temps avant d’importer, ou ajoutez-les ensuite dans Hyperplanning.', list: count(mine, (m) => `${m.code} ${m.type} ${m.group} · ${m.teacher}`) });
  const evals = rows.filter((r) => r.kind === 'eval').length;
  const common = rows.filter((r) => r.allCodes.includes(',') || r.memo.includes('Agent à créer') && r.memo.split('Agent à créer').length > 2).length;
  return { rows: rows.length, evals, common, items };
}

/** Lundi de la semaine 1 du calendrier Hyperplanning, par défaut : la semaine du 1er septembre de l'année universitaire. */
export function hpWeek1Default(cfg) {
  const first = cfg.weeks[0]?.monday;
  if (!first) return null;
  const y = Number(first.slice(0, 4)) - (Number(first.slice(5, 7)) < 8 ? 1 : 0);
  const d = new Date(Date.UTC(y, 8, 1));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/**
 * Lignes d'export : une ligne par cours régulier (même affectation, jour, heure, salle) avec la liste
 * des semaines — c'est ce qu'attend l'import « cours » d'Hyperplanning. perSession : une ligne par séance.
 */
export function exportRows(campaignId, levelKey, { perSession = false, week1 = null, teacherId = null } = {}) {
  const ctx = loadContext(campaignId);
  const w1 = Date.parse(`${week1 || hpWeek1Default(ctx.cfg)}T00:00:00Z`);
  const hpWeek = (w) => { const m = ctx.cfg.weeks.find((x) => x.week === w)?.monday; return m && Number.isFinite(w1) ? Math.round((Date.parse(`${m}T00:00:00Z`) - w1) / 6048e5) + 1 : w; };
  const levelOfSem = new Map(ctx.levels.map((l) => [l.key, l.level]));
  const byId = new Map(ctx.assignments.map((a) => [a.id, a]));
  const weekBy = new Map(ctx.cfg.weeks.map((w, i) => [w.week, { ...w, i }]));
  const dayIdx = new Map(ctx.cfg.days.map((d, i) => [d.key, i]));
  // Créneaux consécutifs d'une même séance (bloc de 3 h, 4 h…) → une seule séance, de la 1re heure à la dernière.
  const sessions = new Map();
  for (const p of db.prepare('SELECT * FROM placements WHERE campaign_id = ?').all(campaignId)) {
    const k = `${p.assignment_id}|${p.week}|${p.day}|${p.room || ''}|${p.kind || ''}|${p.co || ''}|${p.extra || ''}`;
    if (!sessions.has(k)) sessions.set(k, []);
    sessions.get(k).push(p);
  }
  const blocks = [];
  for (const list of sessions.values()) {
    list.sort((x, y) => toMin(slotStart(x.slot)) - toMin(slotStart(y.slot)));

    // Fusion seulement pour une séance longue demandée (3 h, 4 h…) ; deux séances de 1h30 restent distinctes.
    const long = false; // depuis la grille au quart d'heure, une séance = une ligne
    let cur = null;
    for (const p of list) {
      if (long && cur && toMin(slotStart(p.slot)) - toMin(slotEnd(cur.slot)) <= 15) cur.slot = `${slotStart(cur.slot)}-${slotEnd(p.slot)}`;
      else blocks.push((cur = { ...p }));
    }
  }
  const hp = hpResolver(ctx);
  const rows = new Map();
  for (const p of blocks) {
    const a = byId.get(p.assignment_id);
    if (!a) continue;
    const d = describeSession(ctx, a, p);
    const lvl = levelOfSem.get(d.semester);
    if (levelKey && levelKey !== 'all' && lvl !== levelKey) continue;
    // un seul enseignant (essai d'import avant de tout envoyer) : ses séances et ses séances communes
    // teacherId négatif : tout le monde sauf lui (import complet après l'essai, sans doublons)
    const mineP = (id) => a.teacherId === id || coOf(p).includes(id);
    if (teacherId > 0 && !mineP(teacherId)) continue;
    if (teacherId < 0 && mineP(-teacherId)) continue;
    const key = perSession ? `${p.id}` : `${a.id}|${p.day}|${p.slot}|${p.room || ''}|${p.kind || ''}|${p.co || ''}|${p.extra || ''}`;
    const groupCode = [hp.groupCode(a), ...extraOf(p).map((g) => hp.groupCode({ ...a, groupName: g }))].filter(Boolean).join(',');
    if (!rows.has(key)) rows.set(key, { ...d, level: lvl, email: ctx.teachers.get(a.teacherId)?.email || '', hpAudience: hp.audience(a), teacherCode: hp.teacherCode(a.teacherId), promoCode: hp.promoCode(a), groupCode, day: p.day, slot: p.slot, room: p.room, kind: p.kind || null, weeks: [], ...hpNotes(ctx, hp, a, p) });
    rows.get(key).weeks.push(p.week);
  }
  const out = [...rows.values()];
  for (const r of out) {
    r.weeks.sort((x, y) => (weekBy.get(x)?.i ?? 0) - (weekBy.get(y)?.i ?? 0));
    const date = (w) => (weekBy.get(w) ? dateOf(weekBy.get(w).monday, dayIdx.get(r.day) || 0) : '');
    r.hpWeeks = r.weeks.map(hpWeek);
    r.firstDate = date(r.weeks[0]);
    r.lastDate = date(r.weeks.at(-1));
  }
  const dayRank = (r) => dayIdx.get(r.day) ?? 0;
  return out.sort((x, y) => (x.level || '').localeCompare(y.level || '') || x.code.localeCompare(y.code) || x.type.localeCompare(y.type) || x.group.localeCompare(y.group)
    || (weekBy.get(x.weeks[0])?.i ?? 0) - (weekBy.get(y.weeks[0])?.i ?? 0) || dayRank(x) - dayRank(y) || x.slot.localeCompare(y.slot));
}
