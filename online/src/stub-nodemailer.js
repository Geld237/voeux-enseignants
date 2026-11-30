// L'espace en ligne n'envoie pas d'e-mails par SMTP : les messages restent dans la boîte d'envoi
// (Réglages), et les liens se copient depuis « Suivi des réponses ».
export default {
  createTransport() {
    return { sendMail: async () => { throw new Error('Envoi d’e-mails indisponible dans l’espace en ligne.'); }, verify: async () => { throw new Error('Envoi d’e-mails indisponible dans l’espace en ligne.'); } };
  },
};
