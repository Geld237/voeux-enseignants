/** Calendrier 2026-2027 : semaines des semestres pairs, proposées quand on passe la campagne en semestres pairs. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { geaWeeks, weeksLookLike } from '../../shared/calendarGea.js';

test('semaines des semestres pairs : S6 dès le 7/12, S2-S4 dès le 11/01, vacances d’hiver et de printemps, soutenances', () => {
  const even = geaWeeks('even');
  const kind = Object.fromEntries(even.map((w) => [`${w.year}-${w.week}`, w.kind]));
  assert.equal(even[0].monday, '2026-12-07');
  assert.equal(kind['2027-2'], 'teaching');
  assert.equal(kind['2027-6'], 'holiday');
  assert.equal(kind['2027-15'], 'holiday');
  assert.equal(kind['2027-23'], 'exam');
  assert.equal(even.find((w) => w.year === 2027 && w.week === 2).monday, '2027-01-11');
  for (const w of even) assert.ok(w.label.length <= 60, w.label);
  assert.equal(weeksLookLike(geaWeeks('odd'), 'odd'), true);
  assert.equal(weeksLookLike(geaWeeks('odd'), 'even'), false);
  assert.equal(weeksLookLike(even, 'even'), true);
});
