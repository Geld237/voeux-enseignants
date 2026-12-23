/** Groupes TD / TP (onglet Groupes). */
import { safeJson } from '../../lib/safe.js';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/connection.js';
import * as R from '../../lib/responses.js';
import { campaignOf, conflict, isUnique, parse, str } from './common.js';

const router = Router();

/* ---------- groupes ---------- */

const groupSchema = z.object({
  semester: str(10).min(1),
  name: str(40).min(1, 'Nom obligatoire'),
  type: z.enum(['TD', 'TP']),
  parcours: str(20).nullable().optional(),
  parentId: z.number().int().positive().nullable().optional(),
  size: z.number().int().min(0).max(1000).nullable().optional(),
  sort: z.number().int().min(0).max(10000).optional(),
  // 'sub' : sous-groupe d'un TP (parentId = le TP) ; 'lang' : groupe de langue (members, courses)
  kind: z.enum(['sub', 'lang']).nullable().optional(),
  members: z.array(str(40)).max(60).optional(),
  courses: z.array(str(40)).max(40).optional(),
});
/** Colonnes communes à l'ajout et à la modification ; un sous-groupe et un groupe de langue sont des TP. */
const groupCols = (g) => {
  const kind = g.kind || null;
  const type = kind ? 'TP' : g.type;
  return {
    type, kind,
    parent: type === 'TP' && kind !== 'lang' ? g.parentId ?? null : null,
    members: kind === 'lang' ? JSON.stringify([...new Set(g.members || [])]) : null,
    courses: kind === 'lang' ? JSON.stringify([...new Set(g.courses || [])]) : null,
  };
};

router.get('/groups', (_req, res) => {
  const c = campaignOf();
  res.json({
    groups: R.getGroups(c.id), semesters: c.config.allSemesters, parcours: c.config.parcours,
    // pour rattacher un groupe de langue à ses ressources (LV2, anglais…)
    courses: R.getCourses(c.id).map((x) => ({ code: x.code, title: x.title, semester: x.semester, pnTp: x.pnTp ?? null })),
  });
});

router.post('/groups', (req, res) => {
  const c = campaignOf();
  const g = parse(groupSchema, req.body, res);
  if (!g) return;
  const sort = g.sort ?? (db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM groups WHERE campaign_id = ?').get(c.id).n);
  try {
    const k = groupCols(g);
    db.prepare('INSERT INTO groups (campaign_id, semester, name, type, parcours, parent_id, size, sort, kind, members, courses) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      c.id, g.semester, g.name, k.type, g.parcours || null, k.parent, g.size ?? null, sort, k.kind, k.members, k.courses
    );
  } catch (e) {
    if (isUnique(e)) return conflict(res, `Le groupe ${g.name} existe déjà en ${g.semester}.`);
    throw e;
  }
  res.json({ groups: R.getGroups(c.id) });
});

router.put('/groups/:id', (req, res) => {
  const c = campaignOf();
  const g = parse(groupSchema, req.body, res);
  if (!g) return;
  const old = db.prepare('SELECT * FROM groups WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  if (!old) return res.status(404).json({ error: 'not_found' });
  try {
    db.transaction(() => {
      const k = groupCols({ ...g, kind: g.kind === undefined ? old.kind : g.kind,
        members: g.members ?? safeJson(old.members, [], 'groupe'), courses: g.courses ?? safeJson(old.courses, [], 'groupe') });
      db.prepare('UPDATE groups SET semester = ?, name = ?, type = ?, parcours = ?, parent_id = ?, size = ?, sort = ?, kind = ?, members = ?, courses = ? WHERE id = ?').run(
        g.semester, g.name, k.type, g.parcours || null, k.parent, g.size ?? null, g.sort ?? old.sort, k.kind, k.members, k.courses, old.id
      );
      // Un renommage suit dans les affectations et les fiches, uniquement pour les ressources du même semestre.
      if (old.name !== g.name) renameGroupEverywhere(c.id, old.semester, old.name, g.name);
      // Le parcours d'un TD s'applique à ses TP.
      if (g.type === 'TD' && (old.parcours || null) !== (g.parcours || null)) {
        db.prepare('UPDATE groups SET parcours = ? WHERE parent_id = ?').run(g.parcours || null, old.id);
      }
    })();
  } catch (e) {
    if (isUnique(e)) return conflict(res, `Le groupe ${g.name} existe déjà en ${g.semester}.`);
    throw e;
  }
  res.json({ groups: R.getGroups(c.id) });
});

router.delete('/groups/:id', (req, res) => {
  const c = campaignOf();
  const g = db.prepare('SELECT * FROM groups WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  if (!g) return res.status(404).json({ error: 'not_found' });
  let removed = 0;
  db.transaction(() => {
    removed = db.prepare(
      `DELETE FROM assignments WHERE campaign_id = ? AND (group_name = ? OR group_name GLOB ?)
         AND course_id IN (SELECT id FROM courses WHERE campaign_id = ? AND semester = ?)`
    ).run(c.id, g.name, `${globSafe(g.name)}#[0-9]*`, c.id, g.semester).changes; // avec ses autres enseignants (« TD1#2 »)
    // sous-groupes d'un TP supprimé : supprimés aussi (avant le TP) ; ils disparaissent des groupes de langue
    const gone = [g.name];
    if (g.type === 'TP' && !g.kind) {
      for (const sub of db.prepare("SELECT id, name FROM groups WHERE parent_id = ? AND kind = 'sub'").all(g.id)) {
        gone.push(sub.name);
        db.prepare('DELETE FROM groups WHERE id = ?').run(sub.id);
      }
    }
    db.prepare('DELETE FROM groups WHERE id = ?').run(g.id);
    for (const l of db.prepare("SELECT id, members FROM groups WHERE campaign_id = ? AND semester = ? AND kind = 'lang'").all(c.id, g.semester)) {
      const m = safeJson(l.members, [], 'groupe de langue') || [];
      if (m.some((x) => gone.includes(x))) db.prepare('UPDATE groups SET members = ? WHERE id = ?').run(JSON.stringify(m.filter((x) => !gone.includes(x))), l.id);
    }
  })();
  res.json({ groups: R.getGroups(c.id), removedAssignments: removed });
});

/** Groupes (et TP) touchés par la suppression d'un groupe : pour la confirmation. */
router.get('/groups/:id/impact', (req, res) => {
  const c = campaignOf();
  const g = db.prepare('SELECT * FROM groups WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  if (!g) return res.status(404).json({ error: 'not_found' });
  const assignments = db.prepare(
    `SELECT COUNT(*) n FROM assignments WHERE campaign_id = ? AND (group_name = ? OR group_name GLOB ?)
       AND course_id IN (SELECT id FROM courses WHERE campaign_id = ? AND semester = ?)`
  ).get(c.id, g.name, `${globSafe(g.name)}#[0-9]*`, c.id, g.semester).n;
  const tps = db.prepare('SELECT COUNT(*) n FROM groups WHERE parent_id = ?').get(g.id).n;
  res.json({ assignments, tps });
});

/** Coupe un TP en deux sous-groupes (TP1A → TP1A-1 et TP1A-2), chacun la moitié de l'effectif. */
router.post('/groups/:id/split', (req, res) => {
  const c = campaignOf();
  const tp = db.prepare('SELECT * FROM groups WHERE id = ? AND campaign_id = ?').get(Number(req.params.id), c.id);
  if (!tp || tp.type !== 'TP' || tp.kind) return res.status(404).json({ error: 'not_found', message: 'TP introuvable.' });
  const n = Math.min(4, Math.max(2, Number(req.body?.parts) || 2));
  const created = [];
  db.transaction(() => {
    for (let i = 1; i <= n; i += 1) {
      const name = `${tp.name}-${i}`;
      if (db.prepare('SELECT 1 FROM groups WHERE campaign_id = ? AND semester = ? AND name = ?').get(c.id, tp.semester, name)) continue;
      const size = tp.size ? Math.floor(tp.size / n) + (i <= tp.size % n ? 1 : 0) : null;
      db.prepare("INSERT INTO groups (campaign_id, semester, name, type, parcours, parent_id, size, sort, kind) VALUES (?, ?, ?, 'TP', ?, ?, ?, ?, 'sub')")
        .run(c.id, tp.semester, name, tp.parcours, tp.id, size, tp.sort);
      created.push(name);
    }
  })();
  res.json({ created, groups: R.getGroups(c.id) });
});

/** Création d'une série de TD (et de leurs TP) en une seule opération ; les noms existants sont ignorés. */
router.post('/groups/generate', (req, res) => {
  const c = campaignOf();
  const p = parse(z.object({
    semester: str(10).min(1), prefix: str(20).min(1), count: z.number().int().min(1).max(30),
    tpPerTd: z.number().int().min(0).max(5), size: z.number().int().min(0).max(1000).nullable().optional(), parcours: str(20).nullable().optional(),
  }), req.body, res);
  if (!p) return;
  const created = [];
  const skipped = [];
  const exists = (name) => db.prepare('SELECT id FROM groups WHERE campaign_id = ? AND semester = ? AND name = ?').get(c.id, p.semester, name);
  let sort = db.prepare('SELECT COALESCE(MAX(sort), 0) AS n FROM groups WHERE campaign_id = ?').get(c.id).n;
  const ins = db.prepare('INSERT INTO groups (campaign_id, semester, name, type, parcours, parent_id, size, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  db.transaction(() => {
    for (let i = 1; i <= p.count; i += 1) {
      const name = `${p.prefix}${i}`;
      let td = exists(name);
      if (td) skipped.push(name);
      else {
        td = { id: ins.run(c.id, p.semester, name, 'TD', p.parcours || null, null, p.size || null, (sort += 1)).lastInsertRowid };
        created.push(name);
      }
      for (let k = 0; k < p.tpPerTd; k += 1) {
        const base = p.prefix.replace(/^TD/i, 'TP');
        const tpName = base === p.prefix ? `${name}-${'ABCDE'[k]}` : `${base}${i}${'ABCDE'[k]}`;
        if (exists(tpName)) skipped.push(tpName);
        else {
          ins.run(c.id, p.semester, tpName, 'TP', p.parcours || null, td.id, p.size ? Math.ceil(p.size / p.tpPerTd) : null, (sort += 1));
          created.push(tpName);
        }
      }
    }
  })();
  res.json({ created, skipped, groups: R.getGroups(c.id) });
});

/** Nom de groupe utilisable dans un motif GLOB (les caractères spéciaux sont échappés entre crochets). */
const globSafe = (s) => String(s).replace(/[*?[\]]/g, (ch) => `[${ch}]`);

function renameGroupEverywhere(campaignId, semester, oldName, newName) {
  // CM sur une partie des groupes (« TD1,TD2 ») et membres des groupes de langue
  // (« TD1,TD2#2 » : 2e enseignant du même CM, suffixe gardé)
  const swap = (list) => { const m = list.match(/#\d+$/)?.[0] || ''; return list.replace(/#\d+$/, '').split(',').map((x) => (x.trim() === oldName ? newName : x.trim())).join(',') + m; };
  for (const a of db.prepare(`SELECT id, group_name FROM assignments WHERE campaign_id = ? AND type = 'CM' AND group_name LIKE '%,%'
                                 AND course_id IN (SELECT id FROM courses WHERE campaign_id = ? AND semester = ?)`).all(campaignId, campaignId, semester)) {
    db.prepare('UPDATE assignments SET group_name = ? WHERE id = ?').run(swap(a.group_name), a.id);
  }
  for (const l of db.prepare("SELECT id, members FROM groups WHERE campaign_id = ? AND semester = ? AND kind = 'lang'").all(campaignId, semester)) {
    const m = (safeJson(l.members, [], 'groupe de langue') || []).map((x) => (x === oldName ? newName : x));
    db.prepare('UPDATE groups SET members = ? WHERE id = ?').run(JSON.stringify(m), l.id);
  }
  db.prepare(
    `UPDATE assignments SET group_name = ? WHERE campaign_id = ? AND group_name = ?
       AND course_id IN (SELECT id FROM courses WHERE campaign_id = ? AND semester = ?)`
  ).run(newName, campaignId, oldName, campaignId, semester);
  // autres enseignants du même groupe (« TD1#2 » → « TDX#2 »), et CM sur ce seul groupe
  for (const a of db.prepare(`SELECT id, group_name FROM assignments WHERE campaign_id = ? AND group_name GLOB ?
                                 AND course_id IN (SELECT id FROM courses WHERE campaign_id = ? AND semester = ?)`).all(campaignId, `${globSafe(oldName)}#[0-9]*`, campaignId, semester)) {
    db.prepare('UPDATE assignments SET group_name = ? WHERE id = ?').run(newName + a.group_name.slice(oldName.length), a.id);
  }
  const courseIds = new Set(db.prepare('SELECT id FROM courses WHERE campaign_id = ? AND semester = ?').all(campaignId, semester).map((x) => x.id));
  for (const r of db.prepare('SELECT id, data FROM responses WHERE campaign_id = ?').all(campaignId)) {
    const d = safeJson(r.data, {}, 'fiche enseignant') || {};
    let changed = false;
    for (const w of d.wishes || []) {
      if (!courseIds.has(w.courseId)) continue;
      for (const iv of w.interventions || []) {
        if (iv.groups?.includes(oldName)) {
          iv.groups = iv.groups.map((x) => (x === oldName ? newName : x));
          changed = true;
        }
      }
    }
    if (changed) db.prepare('UPDATE responses SET data = ? WHERE id = ?').run(JSON.stringify(d), r.id);
    // la vue « à plat » suit
    if (changed) {
      for (const w of db.prepare('SELECT id, groups FROM wishes WHERE response_id = ? AND course_id IN (' + [...courseIds].join(',') + ')').all(r.id)) {
        const gs = (safeJson(w.groups, [], 'groupes d’un vœu') || []).map((x) => (x === oldName ? newName : x));
        db.prepare('UPDATE wishes SET groups = ? WHERE id = ?').run(JSON.stringify(gs), w.id);
      }
    }
  }
}

export default router;
