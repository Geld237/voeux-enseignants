/**
 * Niveaux (BUT1, BUT2, BUT3), semestres pairs / impairs et date de début propre à chaque niveau.
 * La campagne a une « parité » : impairs (S1, S3, S5, rentrée de septembre) ou pairs (S2, S4, S6).
 */
export const DEFAULT_LEVELS = [
  { key: 'BUT1', label: 'BUT 1', odd: 'S1', even: 'S2', startOdd: null, startEven: null },
  { key: 'BUT2', label: 'BUT 2', odd: 'S3', even: 'S4', startOdd: null, startEven: null },
  { key: 'BUT3', label: 'BUT 3', odd: 'S5', even: 'S6', startOdd: null, startEven: null },
];

export const PARITY_LABEL = { odd: 'Semestres impairs (S1, S3, S5)', even: 'Semestres pairs (S2, S4, S6)' };

export const levelsOf = (config) => (config.levels?.length ? config.levels : DEFAULT_LEVELS);
export const parityOf = (config) => (config.parity === 'even' ? 'even' : 'odd');

/**
 * Dates d'un niveau pour une parité : début, fin des cours, fin des évaluations (soutenances comprises), stage.
 * Champs du niveau : startOdd, endOdd, evalEndOdd, stageStartOdd, stageEndOdd (et …Even).
 */
export function levelDates(l, p) {
  const s = p === 'odd' ? 'Odd' : 'Even';
  const end = l[`end${s}`] || null;
  const stageStart = l[`stageStart${s}`] || null;
  return {
    start: l[`start${s}`] || null,
    end,
    evalEnd: l[`evalEnd${s}`] || end,
    stage: stageStart ? { start: stageStart, end: l[`stageEnd${s}`] || null } : null,
  };
}

/** Semestres de la parité active : [{ key, label, promotion, level, start, end, evalEnd, stage }]. */
export function activeSemesters(config) {
  const p = parityOf(config);
  return levelsOf(config).map((l) => ({
    key: l[p],
    label: `${l[p]} · ${l.label}`,
    promotion: l.key,
    level: l.key,
    ...levelDates(l, p),
  }));
}

/** Semestre actif (objet de activeSemesters) d'une clé « S1 »…, ou null. */
export const semesterOf = (config, semesterKey) => activeSemesters(config).find((s) => s.key === semesterKey) || null;

/** Tous les semestres (pairs et impairs), avec l'indicateur « actif ». */
export function allSemesters(config) {
  const p = parityOf(config);
  return levelsOf(config).flatMap((l) =>
    ['odd', 'even'].map((q) => ({ key: l[q], label: `${l[q]} · ${l.label}`, promotion: l.key, level: l.key, active: q === p }))
  ).sort((a, b) => a.key.localeCompare(b.key, 'fr', { numeric: true }));
}

/** Date de début du semestre d'un cours (AAAA-MM-JJ) ou null. */
export function semesterStart(config, semesterKey) {
  return activeSemesters(config).find((s) => s.key === semesterKey)?.start || null;
}

const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * Pourquoi une semaine (lundi AAAA-MM-JJ) est hors du semestre d'un niveau, ou null si elle en fait partie.
 * forEval : les évaluations et soutenances peuvent aller jusqu'à la fin des évaluations (au lieu de la fin des cours).
 */
export function weekOutside(monday, sem, { forEval = false } = {}) {
  if (!sem || !monday) return null;
  const fr = (iso) => iso.split('-').reverse().join('/');
  if (weekBeforeStart(monday, sem.start)) return `avant le début du ${sem.key || 'semestre'} (${fr(sem.start)})`;
  const last = forEval ? sem.evalEnd || sem.end : sem.end;
  if (last && monday > last) return forEval ? `après la fin des évaluations du ${sem.key || 'semestre'} (${fr(last)})` : `après la fin des cours du ${sem.key || 'semestre'} (${fr(last)})`;
  const st = sem.stage;
  if (st?.start && st.start <= addDays(monday, 4) && (!st.end || st.end >= monday)) return `période de stage (${fr(st.start)}${st.end ? ` – ${fr(st.end)}` : ''})`;
  return null;
}

/** Une semaine (lundi AAAA-MM-JJ) est-elle entièrement avant le début du semestre ? */
export const weekBeforeStart = (monday, start) => {
  if (!start) return false;
  const sunday = new Date(`${monday}T00:00:00Z`);
  sunday.setUTCDate(sunday.getUTCDate() + 6);
  return sunday.toISOString().slice(0, 10) < start;
};
