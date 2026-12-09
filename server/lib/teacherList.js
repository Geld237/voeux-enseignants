/**
 * Import de la liste des enseignants collée depuis Excel ou un CSV.
 *
 * Colonnes reconnues par leur en-tête (NOM, Prénom, Mail / Mail universitaire, Tél. / Tél. portable, Statut), dans
 * n'importe quel ordre ; sans en-tête : l'e-mail, le téléphone et le statut sont reconnus à leur forme, puis nom et prénom.
 * Une case vide (téléphone, statut…) est sautée : ce qui est déjà connu est gardé.
 */
import { db, nowIso } from '../db/connection.js';
import { matchStatus } from './excelFiche.js';

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[\d][\d\s.\-/()]{7,}$/;

/** 06.50.18.66.18 / 0650186618 → « 06 50 18 66 18 » ; +33 6… → « +33 6 50 18 66 18 » ; sinon tel quel. */
export function formatPhone(v) {
  const raw = String(v ?? '').trim();
  const d = raw.replace(/\D/g, '');
  if (/^0\d{9}$/.test(d)) return d.replace(/(\d{2})(?=\d)/g, '$1 ').trim();
  if (/^33\d{9}$/.test(d) && raw.startsWith('+')) return `+33 ${d.slice(2, 3)} ${d.slice(3).replace(/(\d{2})(?=\d)/g, '$1 ')}`.trim();
  return raw.slice(0, 30);
}

const HEADERS = {
  lastName: (t) => /^nom\b/.test(t) && !/prenom/.test(t),
  firstName: (t) => /^prenom/.test(t),
  email: (t) => /(e-?)?mail|courriel|adresse/.test(t),
  phone: (t) => /^(tel|telephone|portable|mobile|gsm)\b|tel\.|telephone/.test(t),
  status: (t) => /^(statut|status|corps|grade|qualite)/.test(t),
};

/** En-tête → { champ: index de colonne }, ou null si la ligne n'est pas un en-tête. */
function headerMap(cols) {
  const map = {};
  cols.forEach((c, i) => {
    const t = norm(c).replace(/[:.]+$/, '');
    for (const [k, test] of Object.entries(HEADERS)) if (map[k] === undefined && test(t)) { map[k] = i; break; }
  });
  return map.lastName !== undefined && (map.email !== undefined || map.firstName !== undefined) ? map : null;
}

/** Une ligne sans en-tête : e-mail, téléphone, statut reconnus à leur forme ; les deux premières autres cases = nom, prénom. */
function guess(cols, statuses) {
  const out = { lastName: '', firstName: '', email: '', phone: '', status: '' };
  const rest = [];
  for (const c of cols) {
    if (!out.email && EMAIL.test(c)) out.email = c;
    else if (!out.phone && PHONE.test(c)) out.phone = c;
    else if (!out.status && c && matchStatus(c, statuses)) out.status = c;
    else if (c) rest.push(c);
  }
  [out.lastName = '', out.firstName = ''] = rest;
  return out;
}

export function importTeacherList(rows, statuses) {
  const result = { added: 0, updated: 0, errors: [], warnings: [] };
  if (!rows.length) return result;
  const head = headerMap(rows[0]);
  const body = head ? rows.slice(1) : rows;
  const at = (cols, k) => (head?.[k] === undefined ? '' : String(cols[head[k]] ?? '').trim());
  const byEmail = db.prepare('SELECT * FROM teachers WHERE lower(email) = lower(?) OR lower(contact_email) = lower(?)');
  const all = () => db.prepare('SELECT * FROM teachers').all();

  db.transaction(() => {
    body.forEach((cols, i) => {
      const line = i + (head ? 2 : 1);
      if (!cols.some((c) => String(c).trim())) return;
      const f = head
        ? { lastName: at(cols, 'lastName'), firstName: at(cols, 'firstName'), email: at(cols, 'email'), phone: at(cols, 'phone'), status: at(cols, 'status') }
        : guess(cols.map((c) => String(c).trim()), statuses);
      if (!head && i === 0 && !f.email) return; // ligne d'en-tête non reconnue
      const who = `${f.lastName} ${f.firstName}`.trim() || `ligne ${line}`;
      f.email = f.email.trim().toLowerCase().replace(/^mailto:/, '');
      if (f.email && !EMAIL.test(f.email)) {
        result.warnings.push(`${who} : adresse « ${f.email} » invalide, ignorée.`);
        f.email = '';
      }
      if (!f.lastName) { result.errors.push(`Ligne ${line} : nom manquant.`); return; }
      const status = f.status ? matchStatus(f.status, statuses) : null;
      const warnStatus = () => { if (f.status && !status) result.warnings.push(`${who} : statut « ${f.status} » non reconnu, à choisir dans sa fiche.`); };
      const phone = f.phone ? formatPhone(f.phone) : '';

      // Qui ? l'e-mail d'abord, sinon le nom et le prénom (s'il n'y a qu'un seul enseignant de ce nom).
      let t = f.email ? byEmail.get(f.email, f.email) : null;
      if (!t) {
        const same = all().filter((x) => norm(x.last_name) === norm(f.lastName) && (!f.firstName || norm(x.first_name) === norm(f.firstName)));
        if (same.length === 1) [t] = same;
      }
      if (t) {
        const emailFree = f.email && !all().some((x) => x.id !== t.id && x.email.toLowerCase() === f.email);
        db.prepare(`UPDATE teachers SET last_name = ?, first_name = ?, email = COALESCE(?, email), phone = COALESCE(?, phone),
                    status = COALESCE(?, status), updated_at = ? WHERE id = ?`)
          .run(f.lastName, f.firstName || t.first_name, emailFree ? f.email : null, phone || null, status, nowIso(), t.id);
        result.updated += 1;
        warnStatus();
        return;
      }
      if (!f.email) { result.errors.push(`${who} : pas d’adresse e-mail — ajoutez-la pour créer cet enseignant.`); return; }
      db.prepare('INSERT INTO teachers (last_name, first_name, email, phone, status) VALUES (?, ?, ?, ?, ?)')
        .run(f.lastName, f.firstName || '-', f.email, phone || null, status);
      result.added += 1;
      warnStatus();
    });
  })();
  return result;
}
