/**
 * Messages préparés : l'application n'envoie aucun e-mail. Elle rédige, pour chaque situation, un message complet
 * (destinataires, objet, texte personnalisé, lien) que l'équipe copie et envoie depuis sa propre messagerie.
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
import { getSetting } from './settings.js';
import * as R from './responses.js';
import * as P from './planner.js';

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

function deadlineSentence(c) {
  if (!c.closesAt) return '';
  const days = Math.ceil((new Date(c.closesAt) - Date.now()) / 86400000);
  if (days < 0) return `La date limite (${fmtDate(c.closesAt)}) est dépassée : merci de compléter votre fiche au plus vite, nous en avons besoin pour bâtir les emplois du temps.`;
  if (days === 0) return `La date limite est aujourd’hui (${fmtDate(c.closesAt)}).`;
  return `La date limite est le ${fmtDate(c.closesAt)}${days <= 14 ? ` (dans ${days} jour${days > 1 ? 's' : ''})` : ''}.`;
}

const hello = (t) => `Bonjour ${t.firstName} ${t.lastName},`;

function personalLink(t, c, kind) {
  const { url, expiresAt } = issueToken({ teacherId: t.id, campaignId: c.id, revokePrevious: false });
  // Trace « invité le » dans le suivi des réponses (l'équipe a préparé le message avec le lien).
  if (kind === 'invitation' || kind === 'relance') {
    db.prepare("INSERT INTO email_log (teacher_id, kind, recipient, subject, status) VALUES (?, 'invitation', ?, ?, 'sent')")
      .run(t.id, addressOf(t), kind === 'invitation' ? 'Invitation préparée (copiée par l’équipe)' : 'Relance préparée (copiée par l’équipe)');
  }
  return { url, expiresAt };
}

/* ---------- textes ---------- */

function invitation(t, c) {
  const { url, expiresAt } = personalLink(t, c, 'invitation');
  const subject = `Vos vœux d’enseignement — ${c.label}`;
  const body = `${hello(t)}

L’équipe programme prépare les emplois du temps de « ${c.label} ».
Merci de renseigner vos vœux d’enseignement et vos disponibilités${c.closesAt ? ` avant le ${fmtDate(c.closesAt)}` : ''}.

Votre lien personnel (ne le transférez pas) :
${url}

Il est valable jusqu’au ${fmtDate(expiresAt)} et peut être utilisé plusieurs fois : vos réponses sont enregistrées
au fur et à mesure, vous pouvez vous arrêter et reprendre plus tard. N’oubliez pas de cliquer sur « Envoyer ma fiche » à la fin.

Pour toute question, répondez simplement à ce message.

Merci,
${signature()}`;
  return { subject, body, link: url };
}

function relance(t, c) {
  const { url } = personalLink(t, c, 'relance');
  const situation = t.state === 'draft'
    ? `Vous avez commencé votre fiche de vœux${t.updatedAt ? ` (dernier enregistrement le ${fmtDate(t.updatedAt)})` : ''}, mais elle n’a pas encore été envoyée.
Il ne reste qu’à la vérifier et à cliquer sur « Envoyer ma fiche » à la dernière étape.`
    : 'Nous n’avons pas encore reçu votre fiche de vœux et de disponibilités.';
  const subject = `Rappel : vos vœux d’enseignement — ${c.label}`;
  const body = `${hello(t)}

${situation}
${deadlineSentence(c)}

Votre lien personnel :
${url}

Si vous rencontrez une difficulté, répondez à ce message.

Merci,
${signature()}`;
  return { subject, body, link: url };
}

function relanceGroup(c) {
  return {
    subject: `Rappel : vos vœux d’enseignement — ${c.label}`,
    body: `Bonjour à toutes et à tous,

Nous n’avons pas encore reçu votre fiche de vœux et de disponibilités pour « ${c.label} ».
${deadlineSentence(c)}

Utilisez le lien personnel que vous avez reçu par e-mail. Si vous ne le retrouvez plus, répondez à ce message :
nous vous en enverrons un nouveau.

Merci,
${signature()}`,
  };
}

function recu(t, c) {
  const r = R.getResponse(t.id, c.id);
  const courses = R.getCourses(c.id);
  const summary = r.draft ? R.summarize(r.draft, courses, c.config) : '';
  const { url } = personalLink(t, c, 'recu');
  const subject = `Fiche de vœux bien reçue — ${c.label}`;
  const body = `${hello(t)}

Nous avons bien reçu votre fiche de vœux et de disponibilités pour « ${c.label} »${t.submittedAt ? ` (envoyée le ${fmtDate(t.submittedAt)})` : ''}.

Récapitulatif :
${summary}

${c.closesAt ? `Vous pouvez encore la modifier jusqu’au ${fmtDate(c.closesAt)}` : 'Vous pouvez encore la modifier'} avec votre lien personnel ; pensez alors à l’envoyer de nouveau :
${url}

Merci,
${signature()}`;
  return { subject, body, link: url };
}

function service(t, c, ctx) {
  const mine = ctx.assignments.filter((a) => a.teacherId === t.id);
  const coef = (type) => c.config.coefficients[type.toLowerCase()] ?? 1;
  const lines = mine
    .map((a) => ({ a, d: P.describe(ctx, a) }))
    .sort((x, y) => `${x.d.semester}${x.d.code}${x.a.type}${x.d.group}`.localeCompare(`${y.d.semester}${y.d.code}${y.a.type}${y.d.group}`, 'fr'))
    .map(({ a, d }) => `- ${d.code} ${d.title} — ${TYPE_TEXT[a.type]} ${a.type === 'CM' ? d.group : `groupe ${d.group}`} — ${fmtH(a.hours)}`);
  const eqTD = mine.reduce((h, a) => h + a.hours * coef(a.type), 0);
  const raw = mine.reduce((h, a) => h + a.hours, 0);
  const draft = ctx.drafts.get(t.id);
  const st = c.config.statuses.find((x) => x.value === draft?.teacherStatus);
  let compare = '';
  if (st?.serviceHours) compare = `\nPour votre statut (${st.label}), le service de référence est de ${st.serviceHours} h équivalent TD`
    + (eqTD > st.serviceHours ? ` : ${fmtH(eqTD - st.serviceHours)} au-delà (heures complémentaires).` : eqTD < st.serviceHours ? ` : il reste ${fmtH(st.serviceHours - eqTD)} à compléter.` : ' : il est atteint.');
  if (st?.maxHours && eqTD > st.maxHours) compare += `\nAttention : le plafond de votre statut (${st.maxHours} h) est dépassé.`;
  const subject = `Votre service prévisionnel — ${c.label}`;
  const body = `${hello(t)}

Voici les enseignements qui vous sont attribués pour « ${c.label} », d’après vos vœux et la répartition de l’équipe :

${lines.join('\n')}

Total : ${fmtH(raw)} de face-à-face, soit ${fmtH(eqTD)} équivalent TD.${compare}

Si quelque chose ne vous convient pas, merci de nous répondre rapidement : les emplois du temps sont construits à partir de cette répartition.

Merci,
${signature()}`;
  return { subject, body };
}

function edt(t, c, ctx) {
  const mineIds = new Set(ctx.assignments.filter((a) => a.teacherId === t.id).map((a) => a.id));
  const byId = new Map(ctx.assignments.map((a) => [a.id, a]));
  const rows = db.prepare('SELECT * FROM placements WHERE campaign_id = ? ORDER BY week, day, slot').all(c.id).filter((p) => mineIds.has(p.assignment_id));
  const dayIdx = new Map(c.config.days.map((d, i) => [d.key, i]));
  const dayLabel = new Map(c.config.days.map((d) => [d.key, (d.label || d.key).toLowerCase()]));
  const monday = new Map(c.config.weeks.map((w) => [w.week, w.monday]));
  const dateText = (w, day) => (monday.get(w) ? fmtShort(P.dateOf(monday.get(w), dayIdx.get(day) ?? 0)).replace(/^\p{L}+ /u, '') : null);
  const datesOf = (weeks, day) => {
    const s = [...weeks].sort((a, b) => a - b);
    const first = dateText(s[0], day);
    const last = dateText(s[s.length - 1], day);
    if (!first) return '';
    return s.length > 1 ? `, du ${first} au ${last}` : `, le ${first}`;
  };
  const courses = rows.filter((p) => p.kind !== 'eval');
  const evals = rows.filter((p) => p.kind === 'eval');
  // Regroupe les séances identiques (même enseignement, jour, heure, salle) sur plusieurs semaines.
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
  const subject = `Votre emploi du temps — ${c.label}`;
  const body = `${hello(t)}

Voici votre emploi du temps pour « ${c.label} » (numéros de semaine du calendrier) :

${blocks.join('\n\n')}
${evalLines.length ? `\nÉvaluations :\n${evalLines.join('\n')}\n` : ''}
Total : ${courses.length} séance${courses.length > 1 ? 's' : ''}, ${fmtH(hours)}.

Merci de nous signaler au plus vite toute impossibilité.

${signature()}`;
  return { subject, body };
}

function edtGroup(c) {
  return {
    subject: `Emplois du temps — ${c.label}`,
    body: `Bonjour à toutes et à tous,

Les emplois du temps de « ${c.label} » sont prêts. Vous recevrez le détail de vos séances dans un message personnel
(ou dans Hyperplanning dès leur import).

Merci de nous signaler au plus vite toute impossibilité.

${signature()}`,
  };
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
    const m = kind === 'relance' ? relanceGroup(c) : edtGroup(c);
    return [{ grouped: true, teacherIds: list.map((t) => t.id), name: `${list.length} enseignant(s)`, to: [], bcc: list.map(addressOf), ...m }];
  }
  const ctx = kind === 'service' || kind === 'edt' ? P.loadContext(c.id) : null;
  return db.transaction(() => list.map((t) => {
    const m = kind === 'invitation' ? invitation(t, c) : kind === 'relance' ? relance(t, c) : kind === 'recu' ? recu(t, c) : kind === 'service' ? service(t, c, ctx) : edt(t, c, ctx);
    return { grouped: false, teacherIds: [t.id], name: `${t.firstName} ${t.lastName}`, to: [addressOf(t)], bcc: [], link: null, ...m };
  }))();
}
