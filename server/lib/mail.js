/**
 * Envoi d'e-mails : seulement pour « Mot de passe oublié » (code de réinitialisation) et le message de test.
 * Serveur d'envoi (SMTP) de l'université ou de la messagerie, renseigné dans Réglages ; réglages propres à
 * l'ordinateur (jamais transmis avec « Passer la main »).
 */
import nodemailer from 'nodemailer';
import { getSetting } from './settings.js';

/** Adresse qui reçoit le code « Mot de passe oublié » du responsable (compte principal de l'ordinateur-serveur). */
export const OWNER_RECOVERY = 'eloundou29@gmail.com';

export const MAIL_KEYS = ['smtpHost', 'smtpPort', 'smtpSecurity', 'smtpUser', 'smtpPass', 'mailFrom', 'recoveryEmail'];

export const mailConfigured = () => Boolean(getSetting('smtpHost') && (getSetting('mailFrom') || getSetting('smtpUser')));

/** Réglages affichés (sans le mot de passe du serveur). */
export function mailView() {
  return {
    configured: mailConfigured(),
    smtpHost: getSetting('smtpHost') || '',
    smtpPort: getSetting('smtpPort') || '',
    smtpSecurity: getSetting('smtpSecurity') || 'starttls',
    smtpUser: getSetting('smtpUser') || '',
    hasSmtpPass: Boolean(getSetting('smtpPass')),
    mailFrom: getSetting('mailFrom') || '',
    recoveryEmail: getSetting('recoveryEmail') || '',
  };
}

// Transport recréé à chaque envoi : les réglages peuvent changer pendant que le logiciel tourne.
function transport() {
  const security = getSetting('smtpSecurity') || 'starttls';
  const port = Number(getSetting('smtpPort') || (security === 'ssl' ? 465 : 587));
  const user = getSetting('smtpUser');
  return nodemailer.createTransport({
    host: getSetting('smtpHost'),
    port,
    secure: security === 'ssl',
    requireTLS: security === 'starttls',
    auth: user ? { user, pass: getSetting('smtpPass') || '' } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
  });
}

/** Message d'erreur lisible pour l'équipe (sans détail technique inutile). */
function readable(err) {
  const m = String(err?.message || err);
  if (err?.code === 'EAUTH' || /auth/i.test(m)) return 'Le serveur d’envoi refuse l’identifiant ou le mot de passe.';
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS'].includes(err?.code) || /ENOTFOUND|ECONNREFUSED|timeout/i.test(m)) return `Serveur d’envoi injoignable (${getSetting('smtpHost')}:${getSetting('smtpPort') || 'port par défaut'}) : vérifiez l’adresse, le port, la sécurité et la connexion (réseau de l’université ou VPN).`;
  return `Envoi impossible : ${m}`;
}

export async function sendMail({ to, subject, text }) {
  if (!mailConfigured()) throw new Error('Envoi des e-mails non configuré (Réglages › Envoi des e-mails).');
  try {
    await transport().sendMail({ from: getSetting('mailFrom') || getSetting('smtpUser'), to, subject, text });
  } catch (e) {
    throw new Error(readable(e));
  }
}

export const resetEmail = (code) => ({
  subject: 'Vœux enseignants — code pour changer votre mot de passe',
  text: `Bonjour,

Quelqu’un (vous, sans doute) a demandé à changer le mot de passe de l’espace équipe du logiciel « Vœux enseignants ».

Code à saisir dans le logiciel : ${code}

Ce code est valable 15 minutes et ne sert qu’une fois. Si vous n’avez rien demandé, ignorez ce message : votre mot de passe actuel reste valable.

Pour votre sécurité, le logiciel ne connaît pas votre mot de passe (il n’en garde qu’une empreinte) et ne peut donc pas vous l’envoyer : ce code vous permet d’en choisir un nouveau.`,
});
