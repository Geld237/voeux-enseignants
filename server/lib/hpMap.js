/**
 * Correspondance avec la base Hyperplanning du département : nom des promotions, des groupes
 * (syntaxe d'import « <PROMOTION><PARTITION>GROUPE ») et code des enseignants.
 *
 * Valeurs par défaut tirées de la base Hyperplanning de l'IUT (promotions « BUT1 GEA », « BUT2 GEA pa. GCFF »…,
 * partitions TD / TP, groupes « TD1 », « TP 1A », « GC2F 1 », « GEMA- A »…). L'équipe peut tout corriger ;
 * ce qu'elle saisit est gardé dans le réglage « hpMap ».
 */
import { getSetting, setSetting } from './settings.js';
import { safeJson } from './safe.js';

/** Parcours de l'application → suffixe du nom de promotion dans Hyperplanning. */
const HP_PARCOURS = { GC2F: 'GCFF', CG2P: 'CGPP', GPRH: 'GPRH', GEMA: 'GEMA' };

export function promoDefault(level, parcours) {
  if (!parcours) return `${level} GEA`;
  return `${level} GEA pa. ${HP_PARCOURS[parcours] || parcours}`;
}

/** Nom Hyperplanning par défaut d'un groupe de l'application (null : toute la promotion). */
export function groupDefault(level, g) {
  const promo = promoDefault(level, g.parcours);
  const grp = (partition, name) => `<${promo}><${partition}>${name}`;
  let m;
  if (level === 'BUT1') {
    if ((m = g.name.match(/^TD(\d+)$/))) return grp('TD', `TD${m[1]}`);
    if ((m = g.name.match(/^TP(\d+)([A-Z])$/))) return grp('TP', `TP ${m[1]}${m[2]}`);
  }
  if ((m = g.name.match(/^GC2F(\d)$/))) return grp('TD', `GC2F ${m[1]}`);
  if ((m = g.name.match(/^GC2F(\d)-([A-Z])$/))) return grp('TP', `GC2F ${m[1]}${m[2]}`);
  if ((m = g.name.match(/^GEMA-([A-Z])$/))) return grp('TP', level === 'BUT2' && m[1] === 'A' ? 'GEMA -A' : `GEMA- ${m[1]}`);
  if ((m = g.name.match(/^GPRH-([A-Z])$/))) {
    const n = String(m[1].charCodeAt(0) - 64).padStart(2, '0');
    return level === 'BUT2' ? grp('GPRH', `BUT2 GEA p TD ${n}`) : grp('TP', `GPRH- ${m[1]}`);
  }
  if ((m = g.name.match(/^CG2P-([A-Z])$/)) && level === 'BUT2') {
    const n = String(m[1].charCodeAt(0) - 64).padStart(2, '0');
    return grp('TD BUT2 CG2P', `BUT2 GEA p ${n}`);
  }
  // TD d'un parcours sans groupe dans Hyperplanning (CG2P, GPRH, GEMA) : toute la promotion du parcours
  return promo;
}

function saved() {
  const v = safeJson(getSetting('hpMap'), {}, 'correspondance Hyperplanning') || {};
  return { promos: v.promos || {}, groups: v.groups || {}, teachers: v.teachers || {} };
}

/** Tableau complet (valeur, valeur par défaut) pour l'écran, à partir du contexte du planificateur. */
export function hpMapView(ctx) {
  const s = saved();
  const promos = [];
  const groups = [];
  for (const l of ctx.levels) {
    const sem = ctx.groups.filter((g) => g.semester === l.key);
    const parcours = [...new Set(sem.map((g) => g.parcours || null))];
    for (const p of parcours) {
      const key = `${l.level}|${p || ''}`;
      const def = promoDefault(l.level, p);
      promos.push({ key, level: l.level, parcours: p, default: def, value: s.promos[key] || def });
    }
    for (const g of sem) {
      const key = `${l.key}|${g.name}`;
      const def = groupDefault(l.level, g);
      groups.push({ key, level: l.level, semester: l.key, name: g.name, type: g.type, parcours: g.parcours || null, default: def, value: s.groups[key] || def });
    }
  }
  const teachers = [...ctx.teachers.values()]
    .filter((t) => ctx.assignments.some((a) => a.teacherId === t.id))
    .sort((a, b) => a.last_name.localeCompare(b.last_name, 'fr'))
    .map((t) => ({ id: t.id, name: `${t.last_name.toLocaleUpperCase('fr-FR')} ${t.first_name}`, value: s.teachers[t.id] || '' }));
  return { promos, groups, teachers };
}

export function saveHpMap({ promos = {}, groups = {}, teachers = {} }, ctx) {
  const view = hpMapView(ctx);
  const keep = (list, given) => Object.fromEntries(list.filter((x) => given[x.key] !== undefined && given[x.key].trim() && given[x.key].trim() !== x.default)
    .map((x) => [x.key, given[x.key].trim()]));
  const t = Object.fromEntries(Object.entries(teachers).filter(([, v]) => String(v || '').trim()).map(([k, v]) => [k, String(v).trim()]));
  setSetting('hpMap', JSON.stringify({ promos: keep(view.promos, promos), groups: keep(view.groups, groups), teachers: t }));
}

/** Fonctions de résolution pour l'export : promotion / groupe d'une séance, code d'un enseignant. */
export function hpResolver(ctx) {
  const view = hpMapView(ctx);
  const promo = new Map(view.promos.map((p) => [p.key, p.value]));
  const group = new Map(view.groups.map((g) => [g.key, g.value]));
  const teacher = new Map(view.teachers.map((t) => [t.id, t.value]));
  const levelOf = new Map(ctx.levels.map((l) => [l.key, l.level]));
  return {
    audience(a) {
      const c = ctx.courses.get(a.courseId);
      if (!c) return '';
      const level = levelOf.get(c.semester) || '';
      if (a.groupName && a.type !== 'CM') return group.get(`${c.semester}|${a.groupName}`) || a.groupName;
      if (c.parcours) return promo.get(`${level}|${c.parcours}`) || promoDefault(level, c.parcours);
      // CM commun : toutes les promotions du niveau (une par parcours), séparées par une virgule
      const all = view.promos.filter((p) => p.level === level).map((p) => p.value);
      return [...new Set(all)].join(',') || promoDefault(level, null);
    },
    teacherCode: (id) => teacher.get(id) || '',
  };
}
