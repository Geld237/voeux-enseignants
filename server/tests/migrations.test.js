/** Mises à jour ponctuelles des données : salles réelles du département GEA, semestres impairs. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voeux-migr-'));
process.env.DB_PATH = path.join(tmp, 'test.db');

const { db } = await import('../db/connection.js');
const { seed, applyDataMigrations, defaultRooms } = await import('../db/seed.js');
after(() => { db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('anciennes salles de démonstration remplacées par les salles GEA, sans rien casser', () => {
  seed({ withTeachers: true });
  const camp = db.prepare('SELECT id, config FROM campaigns').get();
  const cfg = JSON.parse(camp.config);
  // Base « ancienne version » : salles de démonstration avec occupation fictive, campagne en semestres pairs
  db.prepare('DELETE FROM rooms').run();
  const old = ['Amphi A', 'Amphi B', 'R300', 'R302', 'R305', 'P302', 'Q309', 'S101', 'S102', 'S103', 'S104'];
  old.forEach((name, r) => {
    const busy = {};
    cfg.days.forEach((d, i) => cfg.slots.forEach((s, j) => { if ((i * 7 + j * 3 + r * 5) % 3 === 0) busy[`${d.key}|${s}`] = true; }));
    db.prepare("INSERT INTO rooms (campaign_id, name, kind, capacity, features, busy) VALUES (?, ?, 'td', 30, '[]', ?)").run(camp.id, name, JSON.stringify(busy));
  });
  db.prepare("UPDATE rooms SET busy = '{\"MON|08:30-10:00\":true}' WHERE name = 'R300'").run(); // saisi par l'équipe
  const a = db.prepare('SELECT id FROM assignments LIMIT 1').get() || { id: db.prepare("INSERT INTO assignments (campaign_id, course_id, type, teacher_id, hours) VALUES (?, (SELECT MIN(id) FROM courses), 'CM', (SELECT MIN(id) FROM teachers), 10)").run(camp.id).lastInsertRowid };
  db.prepare("INSERT INTO placements (campaign_id, assignment_id, week, day, slot, room) VALUES (?, ?, 37, 'MON', '08:30-10:00', 'S101')").run(camp.id, a.id);
  cfg.parity = 'even';
  db.prepare("UPDATE campaigns SET config = ?, label = 'BUT GEA — Semestres pairs 2026-2027' WHERE id = ?").run(JSON.stringify(cfg), camp.id);
  db.prepare("DELETE FROM settings WHERE key LIKE 'migration:%'").run();

  applyDataMigrations();
  const rooms = new Map(db.prepare('SELECT * FROM rooms').all().map((r) => [r.name, r]));
  for (const [name] of defaultRooms) assert.ok(rooms.has(name), `salle ${name} absente`);
  assert.ok(!rooms.has('S102') && !rooms.has('Amphi A'), 'salle de démonstration inutilisée non supprimée');
  assert.match(rooms.get('S101').note, /Ancienne liste/); // utilisée dans l'emploi du temps : gardée
  assert.equal(rooms.get('R300').busy, '{"MON|08:30-10:00":true}'); // occupation saisie par l'équipe gardée
  assert.equal(rooms.get('P302').busy, '{}'); // occupation fictive effacée
  assert.equal(rooms.get('P302').kind, 'hybride');
  assert.equal(rooms.get('R305').kind, 'info');
  const c2 = db.prepare('SELECT config, label FROM campaigns').get();
  assert.equal(JSON.parse(c2.config).parity, 'odd');
  assert.match(c2.label, /impairs/);

  // Une seule fois : ce que l'équipe change ensuite n'est plus touché
  db.prepare("DELETE FROM rooms WHERE name = 'Q300'").run();
  applyDataMigrations();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM rooms WHERE name = 'Q300'").get().n, 0);
});
