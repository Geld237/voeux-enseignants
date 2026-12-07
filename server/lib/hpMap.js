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

/** Code étape Apogée par défaut (codes des promotions dans Hyperplanning : V1GA, V2GAF, V3GAR…). */
const PARCOURS_LETTER = { CG2P: 'P', GC2F: 'F', GEMA: 'M', GPRH: 'R' };
export function promoCodeDefault(level, parcours) {
  const n = String(level).match(/\d/)?.[0] || '';
  return `V${n}GA${parcours ? PARCOURS_LETTER[parcours] || '' : ''}`;
}

export function promoDefault(level, parcours) {
  if (!parcours) return `${level} GEA`;
  return `${level} GEA pa. ${HP_PARCOURS[parcours] || parcours}`;
}

/** Nom Hyperplanning par défaut d'un groupe de l'application (null : toute la promotion). */
export function groupDefault(level, g) {
  const promo = promoDefault(level, g.parcours);
  const grp = (partition, name) => `<${promo}><${partition}>${name}`;
  // sous-groupe de TP et groupe de langue : partition à vérifier dans Hyperplanning
  if (g.kind === 'sub') return grp('TP', g.name);
  if (g.kind === 'lang') return grp('Langues', g.name);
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
  return { promos: v.promos || {}, groups: v.groups || {}, teachers: v.teachers || {}, promoCodes: v.promoCodes || {}, groupCodes: v.groupCodes || {} };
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
      const defCode = promoCodeDefault(l.level, p);
      promos.push({ key, level: l.level, parcours: p, default: def, value: s.promos[key] || def, codeDefault: defCode, code: s.promoCodes[key] ?? defCode });
    }
    for (const g of sem) {
      const key = `${l.key}|${g.name}`;
      const def = groupDefault(l.level, g);
      groups.push({ key, level: l.level, semester: l.key, name: g.name, type: g.type, parcours: g.parcours || null, default: def, value: s.groups[key] || def, code: s.groupCodes[key] || '' });
    }
  }
  const teachers = [...ctx.teachers.values()]
    .filter((t) => ctx.assignments.some((a) => a.teacherId === t.id))
    .sort((a, b) => a.last_name.localeCompare(b.last_name, 'fr'))
    .map((t) => ({ id: t.id, name: `${t.last_name.toLocaleUpperCase('fr-FR')} ${t.first_name}`, value: s.teachers[t.id] || '' }));
  return { promos, groups, teachers };
}

export function saveHpMap({ promos = {}, groups = {}, teachers = {}, promoCodes = {}, groupCodes = {} }, ctx) {
  const view = hpMapView(ctx);
  const keep = (list, given) => Object.fromEntries(list.filter((x) => given[x.key] !== undefined && given[x.key].trim() && given[x.key].trim() !== x.default)
    .map((x) => [x.key, given[x.key].trim()]));
  const t = Object.fromEntries(Object.entries(teachers).filter(([, v]) => String(v || '').trim()).map(([k, v]) => [k, String(v).trim()]));
  const codes = (list, given, def) => Object.fromEntries(list.filter((x) => given[x.key] !== undefined && given[x.key].trim() !== def(x))
    .map((x) => [x.key, given[x.key].trim()]));
  setSetting('hpMap', JSON.stringify({
    promos: keep(view.promos, promos), groups: keep(view.groups, groups), teachers: t,
    promoCodes: codes(view.promos, promoCodes, (x) => x.codeDefault), groupCodes: codes(view.groups, groupCodes, () => ''),
  }));
}

/** Fonctions de résolution pour l'export : promotion / groupe d'une séance, code d'un enseignant. */
export function hpResolver(ctx) {
  const view = hpMapView(ctx);
  const promo = new Map(view.promos.map((p) => [p.key, p.value]));
  const group = new Map(view.groups.map((g) => [g.key, g.value]));
  const teacher = new Map(view.teachers.map((t) => [t.id, t.value]));
  const promoCode = new Map(view.promos.map((p) => [p.key, p.code]));
  const groupCode = new Map(view.groups.map((g) => [g.key, g.code]));
  const levelOf = new Map(ctx.levels.map((l) => [l.key, l.level]));
  return {
    audience(a) {
      const c = ctx.courses.get(a.courseId);
      if (!c) return '';
      const level = levelOf.get(c.semester) || '';
      if (a.groupName && a.type !== 'CM') return group.get(`${c.semester}|${a.groupName}`) || a.groupName;
      // CM sur une partie des groupes : les groupes concernés, séparés par une virgule
      if (a.type === 'CM' && a.groupName) {
        return a.groupName.split(',').map((n) => n.trim()).filter(Boolean).map((n) => group.get(`${c.semester}|${n}`) || n).join(',');
      }
      if (c.parcours) return promo.get(`${level}|${c.parcours}`) || promoDefault(level, c.parcours);
      // CM commun : toutes les promotions du niveau (une par parcours), séparées par une virgule
      const all = view.promos.filter((p) => p.level === level).map((p) => p.value);
      return [...new Set(all)].join(',') || promoDefault(level, null);
    },
    teacherCode: (id) => teacher.get(id) || '',
    /** Code étape Apogée de la (des) promotion(s) concernée(s). */
    promoCode(a) {
      const c = ctx.courses.get(a.courseId);
      if (!c) return '';
      const level = levelOf.get(c.semester) || '';
      if (a.type === 'CM' && a.groupName) {
        const codes = a.groupName.split(',').map((n) => {
          const g = ctx.groups.find((x) => x.semester === c.semester && x.name === n.trim());
          const p = c.parcours || g?.parcours || null;
          return promoCode.get(`${level}|${p || ''}`) ?? promoCodeDefault(level, p);
        });
        return [...new Set(codes.filter(Boolean))].join(',');
      }
      const g = a.groupName ? ctx.groups.find((x) => x.semester === c.semester && x.name === a.groupName) : null;
      const parcours = c.parcours || g?.parcours || null;
      if (parcours || level === 'BUT1') return promoCode.get(`${level}|${parcours || ''}`) ?? promoCodeDefault(level, parcours);
      return [...new Set(view.promos.filter((p) => p.level === level).map((p) => p.code))].join(',');
    },
    groupCode(a) {
      const c = ctx.courses.get(a.courseId);
      return c && a.groupName && a.type !== 'CM' ? groupCode.get(`${c.semester}|${a.groupName}`) || '' : '';
    },
  };
}
