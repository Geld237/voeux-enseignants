/**
 * Campagne de démonstration : BUT GEA, semestres impairs 2026-2027.
 *
 *   npm run seed         → remplit la base si elle est vide
 *   npm run seed:reset   → vide toutes les tables puis remplit
 *
 * Le serveur appelle aussi seedIfEmpty() au démarrage en mode démo.
 */
import { db, previousVersion } from './connection.js';
import { catalogue } from './catalogue-gea.js';
import { fileURLToPath } from 'node:url';
import { isoWeekMonday } from '../../shared/calendar.js';
import { DEFAULT_SLOTS, remapAvailability } from '../../shared/schemas.js';

/* ---------- Calendrier ---------- */

/**
 * Semaines du semestre impair 2026-2027 (S36 2026 → S2 2027).
 * kind : intro (rentrée), teaching, holiday (non sélectionnable), exam (évaluations, soutenances).
 * À ajuster selon le calendrier universitaire officiel.
 */
function buildWeeks() {
  // Calendrier universitaire 2026-2027 du département (semestres impairs) ; libellés : événements de la semaine.
  const spec = [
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
  return spec.map(([year, week, kind, label]) => ({ year, week, kind, label, monday: isoWeekMonday(year, week) }));
}

/**
 * Dates de chaque niveau d'après le calendrier universitaire 2026-2027 (cours, évaluations, stages).
 * Semestres impairs : cours du 7/09 ; S5 jusqu'au 4/12 (S6 commence le 7/12) ; S1 et S3 jusqu'au 18/12,
 * évaluations jusqu'au 16/01 (contrôles de remplacement 2). Semestres pairs : S2 et S4 à partir du 11/01.
 * Stages : BUT3 du 22/02 au 28/05, BUT2 du 5/04 au 28/05, BUT1 du 18/05 au 14/06 ; soutenances BUT2-BUT3 en juin.
 */
export const calendarLevels = [
  { key: 'BUT1', label: 'BUT 1', odd: 'S1', even: 'S2',
    startOdd: '2026-09-07', endOdd: '2026-12-18', evalEndOdd: '2027-01-16', stageStartOdd: null, stageEndOdd: null,
    startEven: '2027-01-11', endEven: '2027-05-14', evalEndEven: '2027-05-15', stageStartEven: '2027-05-18', stageEndEven: '2027-06-14' },
  { key: 'BUT2', label: 'BUT 2', odd: 'S3', even: 'S4',
    startOdd: '2026-09-07', endOdd: '2026-12-18', evalEndOdd: '2027-01-16', stageStartOdd: null, stageEndOdd: null,
    startEven: '2027-01-11', endEven: '2027-04-02', evalEndEven: '2027-06-11', stageStartEven: '2027-04-05', stageEndEven: '2027-05-28' },
  { key: 'BUT3', label: 'BUT 3', odd: 'S5', even: 'S6',
    startOdd: '2026-09-07', endOdd: '2026-12-04', evalEndOdd: '2026-12-18', stageStartOdd: null, stageEndOdd: null,
    startEven: '2026-12-07', endEven: '2027-02-05', evalEndEven: '2027-06-11', stageStartEven: '2027-02-22', stageEndEven: '2027-05-28' },
];

/** Jours fériés et journées sans cours (levels : niveaux concernés ; absent = tous). */
export const calendarDaysOff = [
  { date: '2026-11-11', label: 'Armistice (férié)' },
  { date: '2026-12-11', label: 'Journée des posters BUT1 et BUT2', levels: ['BUT1', 'BUT2'] },
  { date: '2026-12-25', label: 'Noël (férié)' },
  { date: '2027-01-01', label: 'Jour de l’an (férié)' },
  { date: '2027-03-29', label: 'Lundi de Pâques (férié)' },
  { date: '2027-05-06', label: 'Ascension (férié)' },
  { date: '2027-05-17', label: 'Lundi de Pentecôte (férié)' },
];

/**
 * Groupes de démonstration (constitués ensuite manuellement dans l'onglet « Groupes »).
 * [semestre, nom, type, parcours, TD parent, effectif]
 */
const BUT23 = [['GC2F1', 'GC2F'], ['GC2F2', 'GC2F'], ['CG2P', 'CG2P'], ['GPRH', 'GPRH'], ['GEMA', 'GEMA']];
export const defaultGroups = [
  ...['S1', 'S2'].flatMap((sem) => [1, 2, 3, 4, 5].flatMap((n) => [
    [sem, `TD${n}`, 'TD', null, null, 28],
    [sem, `TP${n}A`, 'TP', null, `TD${n}`, 14],
    [sem, `TP${n}B`, 'TP', null, `TD${n}`, 14],
  ])),
  ...['S3', 'S4', 'S5', 'S6'].flatMap((sem) =>
    BUT23.flatMap(([g, p]) => [
      [sem, g, 'TD', p, null, 26],
      [sem, `${g}-A`, 'TP', p, g, 13],
      [sem, `${g}-B`, 'TP', p, g, 13],
    ])
  ),
];

/** Salles de démonstration : [nom, type, capacité, équipements] — le planning est généré. */
/**
 * Salles du département GEA, IUT de Villetaneuse (source : « SALLES IUT », document de l'IUT).
 * [nom, type, capacité réelle, équipements, remarque]. Les grandes salles et amphis sont partagés par l'IUT (badge).
 * Pas de vidéoprojecteur indiqué quand le document le signale cassé.
 */
export const defaultRooms = [
  ['Amphi 1', 'amphi', 200, ['projector'], 'Amphi de l’IUT, partagé (badge IUT)'],
  ['Amphi 2', 'amphi', 200, ['projector'], 'Amphi de l’IUT, partagé (badge IUT)'],
  ['M100', 'amphi', 82, ['projector'], 'Grande salle de l’IUT, partagée (badge IUT)'],
  ['N107', 'amphi', 65, ['projector'], 'Grande salle de l’IUT, partagée (badge IUT)'],
  ['N100', 'td', 44, ['projector'], 'Salle de l’IUT, partagée (badge IUT)'],
  ['O102', 'td', 32, ['projector'], 'GEA — réservée à l’apprentissage (FA)'],
  ['O104', 'td', 38, ['projector'], 'Formation continue GEA + CJ'],
  ['O105', 'td', 10, [], 'Formation continue GEA + CJ — vidéoprojecteur cassé'],
  ['O113', 'td', 20, ['projector'], 'GEA'],
  ['P300', 'td', 38, ['projector'], 'GEA'],
  ['P301', 'td', 38, ['projector'], 'GEA'],
  ['P302', 'hybride', 31, ['projector', 'hybrid'], 'GEA — salle hybride'],
  ['P303', 'td', 46, ['projector'], 'GEA'],
  ['Q300', 'td', 58, [], 'GEA — vidéoprojecteur cassé'],
  ['Q302', 'td', 36, ['projector'], 'GEA'],
  ['Q303', 'td', 38, ['projector'], 'GEA'],
  ['Q305', 'td', 34, ['projector'], 'GEA'],
  ['Q307', 'td', 34, ['projector'], 'GEA'],
  ['Q309', 'td', 38, ['projector'], 'GEA'],
  ['R300', 'info', 26, ['computer'], 'Informatique GEA / CJ (badge)'],
  ['R302', 'info', 26, ['computer'], 'Informatique GEA / CJ (badge)'],
  ['R305', 'info', 26, ['computer'], 'Informatique GEA / CJ / INFO (badge)'],
  ['S306', 'info', 24, ['computer'], 'Informatique GEA (badge)'],
  ['S307', 'td', 7, [], 'GEA — petite salle'],
  ['T206', 'hybride', 31, ['projector', 'hybrid'], 'Salle hybride STID / GEA / RT (badge, visio)'],
];

/** Occupation fictive des salles (démonstration seulement) : environ un créneau sur trois. */
const demoBusy = (config, r) => {
  const busy = {};
  config.days.forEach((d, i) => config.slots.forEach((s, j) => {
    if ((i * 7 + j * 3 + r * 5) % 3 === 0) busy[`${d.key}|${s}`] = true;
  }));
  return busy;
};

export function seedGroups(campaignId, groups = defaultGroups) {
  const ins = db.prepare('INSERT INTO groups (campaign_id, semester, name, type, parcours, size, sort) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const ids = new Map();
  groups.forEach(([sem, name, type, parcours, , size], i) => {
    ids.set(`${sem}/${name}`, ins.run(campaignId, sem, name, type, parcours, size, i).lastInsertRowid);
  });
  const setParent = db.prepare('UPDATE groups SET parent_id = ? WHERE id = ?');
  for (const [sem, name, , , parent] of groups) if (parent) setParent.run(ids.get(`${sem}/${parent}`), ids.get(`${sem}/${name}`));
}

export function seedRooms(campaignId, config, { demo = false } = {}) {
  const ins = db.prepare('INSERT INTO rooms (campaign_id, name, kind, capacity, features, busy, note) VALUES (?, ?, ?, ?, ?, ?, ?)');
  defaultRooms.forEach(([name, kind, capacity, features, note], r) => {
    ins.run(campaignId, name, kind, capacity, JSON.stringify(features), JSON.stringify(demo ? demoBusy(config, r) : {}), note);
  });
}

/**
 * Mises à jour ponctuelles des données (une seule fois chacune, notées dans les réglages) :
 *  - salles-gea-2026 : remplace les salles de démonstration par les salles réelles du département GEA ;
 *    une salle de l'ancienne liste déjà utilisée dans un emploi du temps est gardée (avec une remarque) ;
 *    les occupations fictives de la démonstration sont effacées, celles saisies par l'équipe sont gardées.
 *  - impair-2026 : campagne en cours sur les semestres impairs (S1, S3, S5).
 *  - calendrier-2026-2027 : semaines, dates des niveaux (cours, évaluations, stages) et jours sans cours
 *    d'après le calendrier universitaire du département.
 */
const OLD_DEMO_ROOMS = ['Amphi A', 'Amphi B', 'R300', 'R302', 'R305', 'P302', 'Q309', 'S101', 'S102', 'S103', 'S104'];
export function applyDataMigrations() {
  const done = (key) => db.prepare('SELECT 1 FROM settings WHERE key = ?').get(key);
  const mark = (key) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, new Date().toISOString());
  const camp = db.prepare('SELECT id, config FROM campaigns ORDER BY opens_at DESC, id DESC LIMIT 1').get();
  if (!camp) return;
  let config;
  try { config = { ...defaultCampaignConfig, ...JSON.parse(camp.config) }; } catch { config = { ...defaultCampaignConfig }; }

  if (!done('migration:salles-gea-2026')) {
    db.transaction(() => {
      const existing = new Map(db.prepare('SELECT * FROM rooms WHERE campaign_id = ?').all(camp.id).map((r) => [r.name, r]));
      const used = new Set(db.prepare('SELECT DISTINCT room FROM placements WHERE campaign_id = ? AND room IS NOT NULL').all(camp.id).map((r) => r.room));
      const wanted = new Set(defaultRooms.map(([n]) => n));
      const demoIndex = new Map(OLD_DEMO_ROOMS.map((n, i) => [n, i]));
      defaultRooms.forEach(([name, kind, capacity, features, note]) => {
        const old = existing.get(name);
        if (!old) {
          db.prepare('INSERT INTO rooms (campaign_id, name, kind, capacity, features, busy, note) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(camp.id, name, kind, capacity, JSON.stringify(features), '{}', note);
          return;
        }
        // Occupation identique à celle, fictive, de la démonstration : effacée. Sinon (saisie par l'équipe) : gardée.
        const fake = demoIndex.has(name) && old.busy === JSON.stringify(demoBusy(config, demoIndex.get(name)));
        db.prepare('UPDATE rooms SET kind = ?, capacity = ?, features = ?, note = ?, busy = ? WHERE id = ?')
          .run(kind, capacity, JSON.stringify(features), note, fake ? '{}' : old.busy, old.id);
      });
      for (const [name, r] of existing) {
        if (wanted.has(name)) continue;
        if (used.has(name)) db.prepare('UPDATE rooms SET note = ? WHERE id = ?').run('Ancienne liste : utilisée dans l’emploi du temps, à remplacer puis supprimer', r.id);
        else if (OLD_DEMO_ROOMS.includes(name)) db.prepare('DELETE FROM rooms WHERE id = ?').run(r.id);
      }
      mark('migration:salles-gea-2026');
    })();
  }

  // Catalogue officiel S1 à S6 (tableau de charge du département) : ressources manquantes ajoutées, codes Apogée et
  // volumes du programme complétés là où ils manquaient ; ce que l'équipe a déjà saisi n'est pas écrasé.
  // Groupes des semestres pairs (S2, S4, S6) créés sur le modèle des impairs s'il n'y en a pas.
  if (!done('migration:catalogue-gea-s1-s6')) {
    db.transaction(() => {
      const norm = (c) => String(c).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, '').replace(/\.0+(\d)/g, '.$1');
      const existing = new Map(db.prepare('SELECT * FROM courses WHERE campaign_id = ?').all(camp.id).map((c) => [norm(c.code), c]));
      const ins = db.prepare(`INSERT INTO courses (campaign_id, code, apogee_code, title, semester, parcours, kind, pn_cm, pn_td, pn_tp, to_confirm)
                              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`);
      for (const c of catalogue) {
        const old = existing.get(norm(c.code));
        if (!old) { ins.run(camp.id, c.code, c.apogee, c.title, c.semester, c.parcours, c.kind, c.pnCm, c.pnTd, c.pnTp); continue; }
        db.prepare(`UPDATE courses SET apogee_code = COALESCE(apogee_code, ?), pn_cm = COALESCE(pn_cm, ?), pn_td = COALESCE(pn_td, ?), pn_tp = COALESCE(pn_tp, ?),
                      title = CASE WHEN to_confirm = 1 THEN ? ELSE title END, to_confirm = 0 WHERE id = ?`)
          .run(c.apogee, c.pnCm, c.pnTd, c.pnTp, c.title, old.id);
      }
      const have = new Set(db.prepare('SELECT DISTINCT semester FROM groups WHERE campaign_id = ?').all(camp.id).map((g) => g.semester));
      const missing = defaultGroups.filter(([sem]) => !have.has(sem));
      if (missing.length) seedGroups(camp.id, missing);
      mark('migration:catalogue-gea-s1-s6');
    })();
  }

  if (!done('migration:impair-2026')) {
    if (config.parity !== 'odd') {
      const saved = JSON.parse(camp.config);
      saved.parity = 'odd';
      delete saved.semesters; // déduits des niveaux et de la parité
      db.prepare('UPDATE campaigns SET config = ?, label = REPLACE(label, \'Semestres pairs\', \'Semestres impairs\') WHERE id = ?').run(JSON.stringify(saved), camp.id);
    }
    mark('migration:impair-2026');
  }

  if (!done('migration:calendrier-2026-2027')) {
    const saved = safeParse(db.prepare('SELECT config FROM campaigns WHERE id = ?').get(camp.id).config);
    // Semaines déjà utilisées par l'emploi du temps : conservées même si le nouveau calendrier ne les a plus.
    const used = new Set(db.prepare('SELECT DISTINCT week FROM placements WHERE campaign_id = ?').all(camp.id).map((r) => r.week));
    const weeks = buildWeeks();
    for (const w of saved.weeks || []) if (used.has(w.week) && !weeks.some((x) => x.week === w.week)) weeks.push(w);
    weeks.sort((a, b) => a.monday.localeCompare(b.monday));
    const levels = calendarLevels.map((l) => {
      const old = (saved.levels || []).find((x) => x.key === l.key) || {};
      return { ...old, ...l, label: old.label || l.label };
    });
    const extra = (saved.publicHolidays || []).filter((h) => !calendarDaysOff.some((d) => d.date === h.date));
    const publicHolidays = [...calendarDaysOff, ...extra].sort((a, b) => a.date.localeCompare(b.date));
    db.prepare('UPDATE campaigns SET config = ? WHERE id = ?').run(JSON.stringify({ ...saved, weeks, levels, publicHolidays, saeFromWeek: saved.saeFromWeek ?? 45 }), camp.id);
    mark('migration:calendrier-2026-2027');
  }

  // Priorité des enseignants en trois niveaux : 1-2 → élevée (1), 3 → moyenne (vide), 4-5 → faible (5).
  if (!done('migration:priorite-3-niveaux')) {
    db.prepare('UPDATE teachers SET priority = CASE WHEN priority <= 2 THEN 1 WHEN priority >= 4 THEN 5 ELSE NULL END WHERE priority IS NOT NULL').run();
    mark('migration:priorite-3-niveaux');
  }

  // Créneaux de 1h30 sans pause entre deux (8h30-10h, 10h-11h30… 17h30-19h) ; grilles déjà remplies reprises.
  if (!done('migration:creneaux-1h30')) {
    const saved = safeParse(db.prepare('SELECT config FROM campaigns WHERE id = ?').get(camp.id).config);
    db.transaction(() => {
      db.prepare('UPDATE campaigns SET config = ? WHERE id = ?').run(JSON.stringify({ ...saved, slots: DEFAULT_SLOTS }), camp.id);
      remapResponsesTo(camp.id, DEFAULT_SLOTS);
    })();
    mark('migration:creneaux-1h30');
  }
}
/** Grilles de disponibilités déjà remplies ramenées sur de nouveaux créneaux (fiches et table à plat). */
export function remapResponsesTo(campaignId, slots) {
  const ins = db.prepare('INSERT INTO availabilities (response_id, day, slot, level) VALUES (?, ?, ?, ?)');
  for (const r of db.prepare('SELECT id, data FROM responses WHERE campaign_id = ?').all(campaignId)) {
    const data = safeParse(r.data);
    if (!data.availability || !Object.keys(data.availability).length) continue;
    const availability = remapAvailability(data.availability, slots);
    db.prepare('UPDATE responses SET data = ? WHERE id = ?').run(JSON.stringify({ ...data, availability }), r.id);
    db.prepare('DELETE FROM availabilities WHERE response_id = ?').run(r.id);
    for (const [key, level] of Object.entries(availability)) ins.run(r.id, ...key.split('|'), level);
  }
}
const safeParse = (s) => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };

export const defaultCampaignConfig = {
  version: 2,
  program: 'BUT GEA — formation initiale',
  parity: 'odd',
  // Date de début de chaque niveau (impair / pair) — modifiable dans l'onglet Calendrier.
  levels: calendarLevels,
  semesters: [
    { key: 'S1', label: 'S1 · BUT1', promotion: 'BUT1' },
    { key: 'S3', label: 'S3 · BUT2', promotion: 'BUT2' },
    { key: 'S5', label: 'S5 · BUT3', promotion: 'BUT3' },
  ],
  parcours: { GC2F: 'Gestion comptable, fiscale et financière', CG2P: 'Contrôle de gestion et pilotage de la performance', GPRH: 'Gestion et pilotage des ressources humaines', GEMA: 'Gestion, entrepreneuriat et management d’activités' },
  weeks: buildWeeks(),
  publicHolidays: calendarDaysOff,
  saeFromWeek: 45,
  days: [
    { key: 'MON', label: 'Lundi', short: 'Lun' },
    { key: 'TUE', label: 'Mardi', short: 'Mar' },
    { key: 'WED', label: 'Mercredi', short: 'Mer' },
    { key: 'THU', label: 'Jeudi', short: 'Jeu' },
    { key: 'FRI', label: 'Vendredi', short: 'Ven' },
  ],
  // Créneaux de la fiche de vœux actuelle du département
  slots: DEFAULT_SLOTS,
  sessionLengths: [1, 1.5, 2, 2.5, 3, 3.5, 4],
  coefficients: { cm: 1.5, td: 1, tp: 1 },
  statuses: [
    { value: 'ec', label: 'Enseignant-chercheur titulaire (MCF, PR)', serviceHours: 192 },
    { value: 'second_degre', label: 'Enseignant du second degré (PRAG, PRCE)', serviceHours: 384 },
    { value: 'contractuel', label: 'Enseignant contractuel (CDD, ESAS…)' },
    { value: 'ater', label: 'ATER', serviceHours: 192 },
    { value: 'doctorant', label: 'Doctorant contractuel avec mission d’enseignement', serviceHours: 64, maxHours: 64 },
    {
      value: 'vacataire',
      label: 'Chargé d’enseignement vacataire',
      requiresEmployer: true,
      employerHelp: 'Les vacataires doivent justifier d’une activité principale (employeur, statut d’indépendant…).',
    },
  ],
  minAvailableSlots: 4,
  justifyAboveRatio: 0.5,
};

// Enseignants fictifs (les vrais seront importés par l'équipe programme, module 3)
const teachers = [
  ['Martin', 'Claire', 'claire.martin@univ-demo.fr'],
  ['Bernard', 'Hugo', 'hugo.bernard@univ-demo.fr'],
  ['Diallo', 'Aminata', 'aminata.diallo@univ-demo.fr'],
  ['Nguyen', 'Thomas', 'thomas.nguyen@univ-demo.fr'],
  ['Moreau', 'Sophie', 'sophie.moreau@univ-demo.fr'],
  ['Lefèvre', 'Julien', 'julien.lefevre@univ-demo.fr'],
];

export function seed({ withTeachers = true } = {}) {
  const now = new Date();
  const opensAt = new Date(now.getTime() - 86_400_000).toISOString();
  const closesAt = new Date(now.getTime() + 21 * 86_400_000).toISOString();

  db.transaction(() => {
    const { lastInsertRowid: campaignId } = db
      .prepare('INSERT INTO campaigns (label, opens_at, closes_at, config) VALUES (?, ?, ?, ?)')
      .run('BUT GEA — Semestres impairs 2026-2027', opensAt, closesAt, JSON.stringify(defaultCampaignConfig));

    const insCourse = db.prepare(
      `INSERT INTO courses (campaign_id, code, apogee_code, title, semester, parcours, kind, pn_cm, pn_td, pn_tp, to_confirm)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const c of catalogue) {
      insCourse.run(campaignId, c.code, c.apogee, c.title, c.semester, c.parcours, c.kind, c.pnCm, c.pnTd, c.pnTp, c.toConfirm ? 1 : 0);
    }

    seedGroups(campaignId);
    seedRooms(campaignId, defaultCampaignConfig, { demo: withTeachers });

    if (withTeachers) {
      const insTeacher = db.prepare('INSERT INTO teachers (last_name, first_name, email) VALUES (?, ?, ?)');
      for (const t of teachers) insTeacher.run(...t);
    }
  })();
}

/**
 * Migration v2 → v3, une seule fois : une base v2 n'a ni groupes ni salles ; on lui ajoute ceux de
 * démonstration. Ensuite, si l'équipe supprime toutes les salles, elles ne reviennent pas.
 */
export function ensureSetup() {
  if (previousVersion !== 2) return;
  for (const { id, config } of db.prepare('SELECT id, config FROM campaigns').all()) {
    const c = { ...defaultCampaignConfig, ...JSON.parse(config) };
    if (!db.prepare('SELECT COUNT(*) n FROM groups WHERE campaign_id = ?').get(id).n) seedGroups(id);
    if (!db.prepare('SELECT COUNT(*) n FROM rooms WHERE campaign_id = ?').get(id).n) seedRooms(id, c);
  }
}

export function isEmpty() {
  return db.prepare('SELECT COUNT(*) AS n FROM campaigns').get().n === 0;
}

export function seedIfEmpty(options) {
  if (!isEmpty()) return false;
  seed(options);
  return true;
}

export function reset() {
  db.transaction(() => {
    for (const t of [
      'email_log', 'assignments', 'planning_entries', 'availabilities', 'wishes', 'responses',
      'sessions', 'access_tokens', 'rooms', 'groups', 'courses', 'teachers', 'campaigns',
    ]) {
      db.prepare(`DELETE FROM ${t}`).run();
    }
  })();
}

// Exécution directe : node server/db/seed.js [--reset]
if (process.argv?.[1] && import.meta.url?.startsWith('file:') && process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--reset')) {
    reset();
    console.log('Base vidée.');
  }
  console.log(seedIfEmpty() ? 'Données de démonstration créées.' : 'La base contient déjà des données (utilisez --reset).');
  ensureSetup();
}
