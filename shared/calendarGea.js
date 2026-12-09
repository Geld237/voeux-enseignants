/**
 * Calendrier universitaire 2026-2027 du département GEA (IUT de Villetaneuse) : semaines de chaque campagne,
 * avec l'événement de la semaine en libellé. Semestres impairs : rentrée → évaluations de janvier.
 * Semestres pairs : S6 dès le 7/12, S2 et S4 dès le 11/01 ; vacances d'hiver (S6-S7) et de printemps (S14-S15) ;
 * stages BUT3 22/02-28/05, BUT2 5/04-28/05, BUT1 18/05-14/06 ; soutenances BUT2-BUT3 début juin.
 */
import { isoWeekMonday } from './calendar.js';

const ODD = [
  [2026, 36, 'intro', 'Rentrée : BUT1 me 2/09, BUT2-BUT3 je 3/09 ; intégration BUT1'],
  [2026, 37, 'teaching', 'Début des cours des trois années'],
  [2026, 38, 'teaching', 'Période 1'],
  [2026, 39, 'teaching', 'Période 1'],
  [2026, 40, 'teaching', 'Réunion pédagogique 2 (lu 28/09)'],
  [2026, 41, 'teaching', 'Période 1'],
  [2026, 42, 'teaching', 'Élections / conseil de département (je 15/10)'],
  [2026, 43, 'teaching', 'Période 1'],
  [2026, 44, 'holiday', 'Vacances de la Toussaint'],
  [2026, 45, 'teaching', 'Quelques contrôles communs S1, S3, S5 + cours'],
  [2026, 46, 'teaching', 'Me 11/11 férié'],
  [2026, 47, 'teaching', 'Conseil de département 1 (ma 17/11)'],
  [2026, 48, 'teaching', 'Période 2'],
  [2026, 49, 'teaching', 'Dernière semaine de cours du S5'],
  [2026, 50, 'teaching', 'Début du S6 ; posters BUT1-BUT2 (ve 11/12)'],
  [2026, 51, 'teaching', 'Contrôles S1, S3, derniers S5 + cours'],
  [2026, 52, 'holiday', 'Vacances de Noël'],
  [2026, 53, 'holiday', 'Vacances de Noël'],
  [2027, 1, 'exam', 'SAÉ 1.02/1.03, contrôles S3, soutenance SAÉ 1.01'],
];

const EVEN = [
  [2026, 50, 'teaching', 'Début du S6 (BUT3) ; posters BUT1-BUT2 (ve 11/12)'],
  [2026, 51, 'teaching', 'Cours S6 ; derniers contrôles S5'],
  [2026, 52, 'holiday', 'Vacances de Noël'],
  [2026, 53, 'holiday', 'Vacances de Noël'],
  [2027, 1, 'teaching', 'Cours S6 ; contrôles S1-S3 de janvier'],
  [2027, 2, 'teaching', 'Début S2 et S4'],
  [2027, 3, 'teaching', 'Forum des métiers (lu 18/01)'],
  [2027, 4, 'teaching', 'Commissions d’admission (ma 26/01)'],
  [2027, 5, 'teaching', 'Dernière semaine de cours du S6'],
  [2027, 6, 'holiday', 'Vacances d’hiver (jury je 11/02)'],
  [2027, 7, 'holiday', 'Vacances d’hiver'],
  [2027, 8, 'teaching', 'Début stage BUT3 ; contrôles communs S2 (ma 23/02)'],
  [2027, 9, 'teaching', 'Période 2'],
  [2027, 10, 'teaching', 'Contrôles de remplacement 3 (sa 6/03)'],
  [2027, 11, 'teaching', 'Réunion péda 4, conseil de département 3 (ma 16/03)'],
  [2027, 12, 'teaching', 'Période 2'],
  [2027, 13, 'teaching', 'Lu 29/03 férié ; quelques contrôles communs S4'],
  [2027, 14, 'holiday', 'Vacances de printemps ; début stage BUT2'],
  [2027, 15, 'holiday', 'Vacances de printemps'],
  [2027, 16, 'teaching', 'Période 3'],
  [2027, 17, 'teaching', 'Période 3'],
  [2027, 18, 'teaching', 'Contrôles communs S2 (lu 3/05) ; je 6/05 férié'],
  [2027, 19, 'teaching', 'SAÉ jeu d’entreprise (lu 10/05) ; remplacement 4 (sa 15/05)'],
  [2027, 20, 'exam', 'Lu 17/05 férié ; début stage BUT1 (ma 18/05)'],
  [2027, 21, 'exam', 'Fin des stages BUT2 et BUT3 (ve 28/05)'],
  [2027, 22, 'exam', 'Soutenances BUT2 et BUT3 (ma 1/06)'],
  [2027, 23, 'exam', 'Soutenances BUT2 et BUT3 (lu 7/06)'],
];

/** Semaines du calendrier 2026-2027 pour une campagne (odd : semestres impairs ; even : semestres pairs). */
export function geaWeeks(parity = 'odd') {
  return (parity === 'even' ? EVEN : ODD).map(([year, week, kind, label]) => ({ year, week, kind, label, monday: isoWeekMonday(year, week) }));
}

/** Les semaines affichées sont-elles celles de l'autre parité (ex. semaines de septembre pour une campagne paire) ? */
export function weeksLookLike(weeks, parity) {
  const set = new Set((weeks || []).map((w) => `${w.year}-${w.week}`));
  const mine = geaWeeks(parity).filter((w) => set.has(`${w.year}-${w.week}`)).length;
  const other = geaWeeks(parity === 'odd' ? 'even' : 'odd').filter((w) => set.has(`${w.year}-${w.week}`)).length;
  return mine > other;
}
