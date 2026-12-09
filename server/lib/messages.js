/**
 * Messages préparés : l'application n'envoie aucun e-mail. Elle rédige, pour chaque situation, un message complet
 * (destinataires, objet, texte personnalisé, lien) que l'équipe copie et envoie depuis sa propre messagerie.
 *
 * Chaque situation a un modèle court (objet + texte) avec des variables entre accolades, par ex. {prénom}, {lien},
 * {situation}. L'équipe peut le corriger et l'enregistrer (réglage « modele:<clé> ») ; « Rétablir » revient au texte d'origine.
 * Une ligne qui ne contient qu'une variable vide disparaît (ex. {évaluations} quand il n'y en a pas).
 *
 * Situations :
 *   invitation  Invitation à remplir la fiche (lien personnel)
 *   relance     Fiche pas encore envoyée (lien personnel ; ou message groupé en Cci, sans lien)
 *   recu        Accusé de réception de la fiche, avec son résumé
 *   service     Service prévisionnel issu de la répartition
 *   edt         Emploi du temps de l'enseignant (ou message groupé : « les emplois du temps sont prêts »)
 */
import { db } from '../db/connection.js';
import { issueToken } from './tokens.js';
import { getSetting, localOnly } from './settings.js';
import * as R from './responses.js';
import * as P from './planner.js';
import { equivalentTD } from '../../shared/schemas.js';

export const MESSAGE_KINDS = {
  invitation: { label: 'Invitation à remplir la fiche', short: 'Invitation', link: true, grouped: false,
    help: 'Premier envoi du lien personnel. Proposé aux enseignants jamais invités.' },
  relance: { label: 'Relance : fiche pas encore envoyée', short: 'Relance', link: true, grouped: true,
    help: 'Pour ceux qui n’ont pas commencé ou pas terminé leur fiche. Le message tient compte de la situation de chacun et de la date limite.' },
  recu: { label: 'Accusé de réception de la fiche', short: 'Fiche reçue', link: true, grouped: false,
    help: 'Confirme la réception et récapitule les vœux et disponibilités déclarés.' },
  service: { label: 'Service prévisionnel (répartition)', short: 'Service', link: false, grouped: false,
    help: 'Enseignements, groupes et heures attribués, total en équivalent TD comparé au service du statut.' },
  edt: { label: 'Emploi du temps', short: 'Emploi du temps', link: false, grouped: true,
    help: 'Créneaux de chaque enseignement (jour, heure, salle, semaines) et évaluations.' },
};

const premier = (s) => s.replace(/(^|\s)1 (?=\p{L})/u, '$11er '); // « 1er décembre »
const fmtDate = (iso) => (iso ? premier(new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' })) : '');
const fmtShort = (ymd) => premier(new Date(`${ymd}T12:00:00Z`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }));
const fmtH = (h) => `${Math.round(h * 100) / 100} h`.replace('.', ',');
const hhmm = (s) => s.replace(':', 'h');
const slotText = (slot) => `${hhmm(slot.slice(0, 5))}–${hhmm(slot.slice(6))}`;
const TYPE_TEXT = { CM: 'CM', TD: 'TD', TP: 'TP' };

export const signature = () => getSetting('signature') || 'L’équipe programme';

/** « 36 à 41, 44, 46 à 48 » */
export function weekRanges(weeks) {
  const w = [...new Set(weeks)].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < w.length; i++) {
    let j = i;
    while (j + 1 < w.length && w[j + 1] === w[j] + 1) j++;
    out.push(j > i ? `${w[i]} à ${w[j]}` : `${w[i]}`);
    i = j;
  }
  return out.join(', ');
}

function teacherList(c) {
  return db.prepare(
    `SELECT t.id, t.last_name AS lastName, t.first_name AS firstName, t.email, t.contact_email AS contactEmail,
            COALESCE(r.state, 'not_started') AS state, r.updated_at AS updatedAt, r.submitted_at AS submittedAt, r.data,
            (SELECT MAX(sent_at) FROM email_log e WHERE e.teacher_id = t.id AND e.kind = 'invitation' AND e.status IN ('sent','queued')) AS invitedAt
       FROM teachers t LEFT JOIN responses r ON r.teacher_id = t.id AND r.campaign_id = ?
      ORDER BY t.last_name, t.first_name`
  ).all(c.id);
}

const addressOf = (t) => t.contactEmail || t.email;

/** Qui est concerné par chaque situation (cases cochées d'office). */
export function audience(c) {
  const teachers = teacherList(c);
  const withAssign = new Set(db.prepare('SELECT DISTINCT teacher_id AS id FROM assignments WHERE campaign_id = ?').all(c.id).map((r) => r.id));
  const withSessions = new Set(db.prepare('SELECT DISTINCT a.teacher_id AS id FROM placements p JOIN assignments a ON a.id = p.assignment_id WHERE p.campaign_id = ?').all(c.id).map((r) => r.id));
  const notSubmitted = (t) => t.state !== 'submitted';
  const suggested = {
    invitation: teachers.filter((t) => notSubmitted(t) && !t.invitedAt),
    relance: teachers.filter(notSubmitted),
    recu: teachers.filter((t) => t.state === 'submitted'),
    service: teachers.filter((t) => withAssign.has(t.id)),
    edt: teachers.filter((t) => withSessions.has(t.id)),
  };
  // Invitation : si tout le monde a déjà été invité, on propose les non-répondants.
  if (!suggested.invitation.length) suggested.invitation = suggested.relance;
  const eligible = {
    invitation: teachers, relance: teachers.filter(notSubmitted), recu: teachers.filter((t) => t.state === 'submitted'),
    service: teachers.filter((t) => withAssign.has(t.id)), edt: teachers.filter((t) => withSessions.has(t.id)),
  };
  return {
    teachers: teachers.map(({ data, ...t }) => ({ ...t, email: addressOf(t), hasAssignments: withAssign.has(t.id), hasSessions: withSessions.has(t.id) })),
    kinds: Object.fromEntries(Object.entries(MESSAGE_KINDS).map(([k, v]) => [k, {
      ...v, suggested: suggested[k].map((t) => t.id), eligible: eligible[k].map((t) => t.id),
    }])),
  };
}

/* ---------- modèles ---------- */

const SIGN = '{signature}';
export const DEFAULT_TEMPLATES = {
  invitation: {
    subject: 'Vos vœux d’enseignement — {campagne}',
    body: `Bonjour {prénom},

Merci de remplir votre fiche de vœux et de disponibilités avant le {date_limite} :
{lien}

Ce lien est personnel. Vos réponses sont enregistrées au fur et à mesure ; pensez à cliquer sur « Envoyer ma fiche » à la fin.

${SIGN}`,
  },
  relance: {
    subject: 'Rappel : vos vœux d’enseignement — {campagne}',
    body: `Bonjour {prénom},

{situation} {échéance}

Votre lien personnel : {lien}

${SIGN}`,
  },
  relance_groupe: {
    subject: 'Rappel : vos vœux d’enseignement — {campagne}',
    body: `Bonjour à toutes et à tous,

Certaines fiches de vœux ne nous sont pas encore parvenues. {échéance}

Utilisez le lien personnel reçu par e-mail ; si vous ne le retrouvez plus, répondez simplement à ce message.

${SIGN}`,
  },
  recu: {
    subject: 'Fiche de vœux reçue — {campagne}',
    body: `Bonjour {prénom},

Nous avons bien reçu votre fiche de vœux, merci.
{récapitulatif}

Vous pouvez encore la modifier jusqu’au {date_limite} : {lien}

${SIGN}`,
  },
  service: {
    subject: 'Votre service prévisionnel — {campagne}',
    body: `Bonjour {prénom},

Voici les enseignements qui vous sont attribués :
{enseignements}

Total : {total}. {écart}

Merci de nous signaler rapidement tout désaccord.

${SIGN}`,
  },
  edt: {
    subject: 'Votre emploi du temps — {campagne}',
    body: `Bonjour {prénom},

Voici votre emploi du temps :
{créneaux}
{évaluations}

Total : {total}.

Merci de nous signaler au plus vite toute impossibilité.

${SIGN}`,
  },
  edt_groupe: {
    subject: 'Emplois du temps — {campagne}',
    body: `Bonjour à toutes et à tous,

Les emplois du temps de « {campagne} » sont prêts ; chacun recevra le détail de ses séances.

Merci de nous signaler au plus vite toute impossibilité.

${SIGN}`,
  },
};

const COMMON_VARS = [['campagne', 'Nom de la campagne'], ['date_limite', 'Date limite de la campagne'], ['signature', 'Signature de l’équipe']];
const PERSON_VARS = [['prénom', 'Prénom de l’enseignant'], ['nom', 'Nom de l’enseignant']];
export const TEMPLATE_VARS = {
  invitation: [...PERSON_VARS, ['lien', 'Lien personnel vers la fiche'], ...COMMON_VARS],
  relance: [...PERSON_VARS, ['situation', 'Fiche pas commencée ou commencée mais pas envoyée'], ['échéance', 'Date limite, jours restants ou dépassement'], ['lien', 'Lien personnel'], ...COMMON_VARS],
  relance_groupe: [['échéance', 'Date limite, jours restants ou dépassement'], ...COMMON_VARS],
  recu: [...PERSON_VARS, ['récapitulatif', 'Vœux reçus et total en éq. TD'], ['lien', 'Lien pour modifier la fiche'], ...COMMON_VARS],
  service: [...PERSON_VARS, ['enseignements', 'Liste des enseignements attribués'], ['total', 'Heures de face-à-face et éq. TD'], ['écart', 'Comparaison au service du statut'], ...COMMON_VARS],
  edt: [...PERSON_VARS, ['créneaux', 'Séances : jour, heure, salle, semaines, dates'], ['évaluations', 'Séances d’évaluation (vide s’il n’y en a pas)'], ['total', 'Nombre de séances et heures'], ...COMMON_VARS],
  edt_groupe: [...COMMON_VARS],
};

/**
 * Logiciel installé, données sur cet ordinateur : pas de lien personnel (personne d'autre ne peut ouvrir l'application),
 * les enseignants remplissent la fiche Excel jointe au message et la renvoient.
 */
export const LOCAL_TEMPLATES = {
  invitation: {
    subject: DEFAULT_TEMPLATES.invitation.subject,
    body: `Bonjour {prénom},

Merci de remplir la fiche de vœux et de disponibilités jointe à ce message (fichier Excel) et de nous la renvoyer avant le {date_limite}.

Les listes déroulantes de la fiche vous guident ; la grille des disponibilités se remplit en choisissant une couleur par créneau.

${SIGN}`,
  },
  relance: {
    subject: DEFAULT_TEMPLATES.relance.subject,
    body: `Bonjour {prénom},

{situation} {échéance}

Vous trouverez à nouveau la fiche Excel en pièce jointe : merci de nous la renvoyer remplie.

${SIGN}`,
  },
  relance_groupe: {
    subject: DEFAULT_TEMPLATES.relance_groupe.subject,
    body: `Bonjour à toutes et à tous,

Certaines fiches de vœux ne nous sont pas encore parvenues. {échéance}

Si vous ne retrouvez plus la fiche Excel, répondez simplement à ce message : nous vous la renverrons.

${SIGN}`,
  },
  recu: {
    subject: DEFAULT_TEMPLATES.recu.subject,
    body: `Bonjour {prénom},

Nous avons bien reçu votre fiche de vœux, merci.
{récapitulatif}

Pour la modifier, renvoyez-nous la fiche corrigée avant le {date_limite}.

${SIGN}`,
  },
};
const defaultTemplate = (key) => (localOnly() && LOCAL_TEMPLATES[key]) || DEFAULT_TEMPLATES[key];

export function getTemplate(key) {
  const saved = getSetting(`modele:${key}`);
  if (saved) {
    try {
      const t = JSON.parse(saved);
      if (t?.subject !== undefined && t?.body !== undefined) return { ...t, custom: true };
    } catch { /* modèle illisible : texte d'origine */ }
  }
  return { ...defaultTemplate(key), custom: false };
}

export function templatesView() {
  return Object.fromEntries(Object.keys(DEFAULT_TEMPLATES).map((k) => [k, {
    ...getTemplate(k), default: defaultTemplate(k), vars: TEMPLATE_VARS[k].map(([name, help]) => ({ name, help })),
  }]));
}

/** Remplace les {variables} ; une ligne réduite à une variable vide disparaît. */
export function render(text, vars) {
  const known = (name) => Object.prototype.hasOwnProperty.call(vars, name);
  return text
    .split('\n')
    .filter((line) => {
      const only = line.trim().match(/^\{([\p{L}_]+)\}$/u);
      return !(only && known(only[1]) && !String(vars[only[1]] ?? '').trim());
    })
    .join('\n')
    .replace(/\{([\p{L}_]+)\}/gu, (m, name) => (known(name) ? String(vars[name] ?? '') : m))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/* ---------- variables selon la situation ---------- */

function deadlineSentence(c) {
  if (!c.closesAt) return '';
  const days = Math.ceil((new Date(c.closesAt) - Date.now()) / 86400000);
  if (days < 0) return `La date limite (${fmtDate(c.closesAt)}) est passée : merci de le faire au plus vite.`;
  if (days === 0) return 'Date limite : aujourd’hui.';
  return `Date limite : ${fmtDate(c.closesAt)}${days <= 14 ? ` (dans ${days} jour${days > 1 ? 's' : ''})` : ''}.`;
}

function personalLink(t, c, kind) {
  if (localOnly()) {
    // pas de lien : la fiche Excel part en pièce jointe ; on garde la trace « préparé le »
    if (kind === 'invitation' || kind === 'relance') {
      db.prepare("INSERT INTO email_log (teacher_id, kind, recipient, subject, status) VALUES (?, 'invitation', ?, ?, 'sent')")
        .run(t.id, addressOf(t), kind === 'invitation' ? 'Invitation préparée, fiche Excel jointe' : 'Relance préparée, fiche Excel jointe');
    }
    return '';
  }
  const { url } = issueToken({ teacherId: t.id, campaignId: c.id, revokePrevious: false });
  // Trace « lien transmis le » dans le suivi des réponses.
  if (kind === 'invitation' || kind === 'relance') {
    db.prepare("INSERT INTO email_log (teacher_id, kind, recipient, subject, status) VALUES (?, 'invitation', ?, ?, 'sent')")
      .run(t.id, addressOf(t), kind === 'invitation' ? 'Invitation préparée (copiée par l’équipe)' : 'Relance préparée (copiée par l’équipe)');
  }
  return url;
}

const commonVars = (c) => ({ campagne: c.label, date_limite: c.closesAt ? fmtDate(c.closesAt) : 'la date indiquée', signature: signature() });
const personVars = (t) => ({ prénom: t.firstName, nom: t.lastName });

function recapOf(t, c) {
  const r = R.getResponse(t.id, c.id);
  const wishes = r.draft?.wishes || [];
  if (!wishes.length) return '';
  const byId = new Map(R.getCourses(c.id).map((x) => [x.id, x]));
  const codes = wishes.map((w) => byId.get(w.courseId)?.code).filter(Boolean);
  return `Vœux : ${codes.join(', ')} (${fmtH(equivalentTD(wishes, c.config.coefficients))} éq. TD).`;
}

function serviceVars(t, c, ctx) {
  const mine = ctx.assignments.filter((a) => a.teacherId === t.id);
  const coef = (type) => c.config.coefficients[type.toLowerCase()] ?? 1;
  const lines = mine
    .map((a) => ({ a, d: P.describe(ctx, a) }))
    .sort((x, y) => `${x.d.semester}${x.d.code}${x.a.type}${x.d.group}`.localeCompare(`${y.d.semester}${y.d.code}${y.a.type}${y.d.group}`, 'fr'))
    .map(({ a, d }) => `- ${d.code} ${d.title} — ${TYPE_TEXT[a.type]} ${a.type === 'CM' ? d.group : `groupe ${d.group}`} : ${fmtH(a.hours)}`);
  const eqTD = mine.reduce((h, a) => h + a.hours * coef(a.type), 0);
  const raw = mine.reduce((h, a) => h + a.hours, 0);
  const st = c.config.statuses.find((x) => x.value === ctx.drafts.get(t.id)?.teacherStatus || ctx.teachers.get(t.id)?.status);
  let ecart = '';
  if (st?.serviceHours) {
    ecart = `Service de référence (${st.label}) : ${st.serviceHours} h éq. TD`
      + (eqTD > st.serviceHours ? `, soit ${fmtH(eqTD - st.serviceHours)} au-delà.` : eqTD < st.serviceHours ? `, il reste ${fmtH(st.serviceHours - eqTD)}.` : ', atteint.');
  }
  if (st?.maxHours && eqTD > st.maxHours) ecart += ` Attention : plafond de ${st.maxHours} h dépassé.`;
  return { enseignements: lines.join('\n'), total: `${fmtH(raw)} de face-à-face, soit ${fmtH(eqTD)} éq. TD`, écart: ecart.trim() };
}

function edtVars(t, c, ctx) {
  const mineIds = new Set(ctx.assignments.filter((a) => a.teacherId === t.id).map((a) => a.id));
  const byId = new Map(ctx.assignments.map((a) => [a.id, a]));
  const rows = db.prepare('SELECT * FROM placements WHERE campaign_id = ? ORDER BY week, day, slot').all(c.id).filter((p) => mineIds.has(p.assignment_id));
  const dayIdx = new Map(c.config.days.map((d, i) => [d.key, i]));
  const dayLabel = new Map(c.config.days.map((d) => [d.key, (d.label || d.key).toLowerCase()]));
  const monday = new Map(c.config.weeks.map((w) => [w.week, w.monday]));
  const dateText = (w, day) => (monday.get(w) ? fmtShort(P.dateOf(monday.get(w), dayIdx.get(day) ?? 0)).replace(/^\p{L}+ /u, '') : null);
  const datesOf = (weeks, day) => {
    const sorted = [...weeks].sort((a, b) => a - b);
    const first = dateText(sorted[0], day);
    if (!first) return '';
    return sorted.length > 1 ? `, du ${first} au ${dateText(sorted[sorted.length - 1], day)}` : `, le ${first}`;
  };
  const courses = rows.filter((p) => p.kind !== 'eval');
  const evals = rows.filter((p) => p.kind === 'eval');
  // Séances identiques (même enseignement, jour, heure, salle) regroupées sur plusieurs semaines.
  const patterns = new Map();
  for (const p of courses) {
    const k = `${p.assignment_id}|${p.day}|${p.slot}|${p.room || ''}`;
    if (!patterns.has(k)) patterns.set(k, { p, weeks: [] });
    patterns.get(k).weeks.push(p.week);
  }
  const byCourse = new Map();
  for (const { p, weeks } of patterns.values()) {
    const d = P.describe(ctx, byId.get(p.assignment_id));
    const head = `${d.code} ${d.title} — ${d.type} ${d.type === 'CM' ? d.group : `groupe ${d.group}`}`;
    if (!byCourse.has(head)) byCourse.set(head, []);
    byCourse.get(head).push({ order: (dayIdx.get(p.day) ?? 0) * 10000 + Number(p.slot.slice(0, 2)) * 60 + Number(p.slot.slice(3, 5)),
      text: `  ${dayLabel.get(p.day)} ${slotText(p.slot)}${p.room ? `, salle ${p.room}` : ''} — semaine${weeks.length > 1 ? 's' : ''} ${weekRanges(weeks)} (${weeks.length} séance${weeks.length > 1 ? 's' : ''}${datesOf(weeks, p.day)})` });
  }
  const blocks = [...byCourse.entries()].sort(([a], [b]) => a.localeCompare(b, 'fr'))
    .map(([head, list]) => `${head}\n${list.sort((x, y) => x.order - y.order).map((l) => l.text).join('\n')}`);
  const evalLines = evals.map((p) => {
    const d = P.describe(ctx, byId.get(p.assignment_id));
    const date = monday.get(p.week) ? fmtShort(P.dateOf(monday.get(p.week), dayIdx.get(p.day) ?? 0)) : `semaine ${p.week}`;
    return `- ${d.code} ${d.title} — ${d.type === 'CM' ? d.group : `groupe ${d.group}`} : ${date}, ${slotText(p.slot)}${p.room ? `, salle ${p.room}` : ''}`;
  });
  const hours = courses.reduce((h, p) => h + P.slotHours(p.slot), 0);
  return {
    créneaux: blocks.join('\n\n'),
    évaluations: evalLines.length ? `\nÉvaluations :\n${evalLines.join('\n')}` : '',
    total: `${courses.length} séance${courses.length > 1 ? 's' : ''}, ${fmtH(hours)}`,
  };
}

function varsFor(kind, t, c, ctx) {
  const base = { ...commonVars(c), ...personVars(t) };
  if (kind === 'invitation') return { ...base, lien: personalLink(t, c, kind) };
  if (kind === 'relance') {
    return { ...base, lien: personalLink(t, c, kind), échéance: deadlineSentence(c),
      situation: t.state === 'draft'
        ? 'Votre fiche de vœux est commencée mais pas encore envoyée : il reste à cliquer sur « Envoyer ma fiche ».'
        : 'Nous n’avons pas encore reçu votre fiche de vœux et de disponibilités.' };
  }
  if (kind === 'recu') return { ...base, récapitulatif: recapOf(t, c), lien: personalLink(t, c, kind) };
  if (kind === 'service') return { ...base, ...serviceVars(t, c, ctx) };
  return { ...base, ...edtVars(t, c, ctx) };
}

/**
 * Prépare les messages d'une situation.
 * @param {'invitation'|'relance'|'recu'|'service'|'edt'} kind
 * @param {number[]} ids enseignants destinataires
 * @param {boolean} grouped un seul message, adresses en copie cachée (situations qui le permettent)
 */
export function prepareMessages(c, kind, ids, grouped = false) {
  if (!MESSAGE_KINDS[kind]) throw Object.assign(new Error('Situation inconnue.'), { status: 422 });
  const wanted = new Set(ids.map(Number));
  const list = teacherList(c).filter((t) => wanted.has(t.id));
  if (grouped && MESSAGE_KINDS[kind].grouped) {
    const tpl = getTemplate(`${kind}_groupe`);
    const vars = { ...commonVars(c), échéance: deadlineSentence(c) };
    return [{ grouped: true, teacherIds: list.map((t) => t.id), name: `${list.length} enseignant(s)`, to: [], bcc: list.map(addressOf),
      subject: render(tpl.subject, vars), body: render(tpl.body, vars), link: null }];
  }
  const tpl = getTemplate(kind);
  const ctx = kind === 'service' || kind === 'edt' ? P.loadContext(c.id) : null;
  return db.transaction(() => list.map((t) => {
    const vars = varsFor(kind, t, c, ctx);
    return { grouped: false, teacherIds: [t.id], name: `${t.firstName} ${t.lastName}`, to: [addressOf(t)], bcc: [],
      subject: render(tpl.subject, vars), body: render(tpl.body, vars), link: vars.lien || null };
  }))();
}
