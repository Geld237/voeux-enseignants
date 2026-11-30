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

/** Semestres de la parité active : [{ key, label, promotion, level, start }]. */
export function activeSemesters(config) {
  const p = parityOf(config);
  return levelsOf(config).map((l) => ({
    key: l[p],
    label: `${l[p]} · ${l.label}`,
    promotion: l.key,
    level: l.key,
    start: (p === 'odd' ? l.startOdd : l.startEven) || null,
  }));
}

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

/** Une semaine (lundi AAAA-MM-JJ) est-elle entièrement avant le début du semestre ? */
export const weekBeforeStart = (monday, start) => {
  if (!start) return false;
  const sunday = new Date(`${monday}T00:00:00Z`);
  sunday.setUTCDate(sunday.getUTCDate() + 6);
  return sunday.toISOString().slice(0, 10) < start;
};
