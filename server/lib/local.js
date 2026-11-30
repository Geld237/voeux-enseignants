const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
/** Requête émise depuis le poste lui-même : socket local, IP locale, et aucun proxy intermédiaire. */
export const isLocal = (req) =>
  LOOPBACK.includes(req.socket?.remoteAddress) && LOOPBACK.includes(req.ip) && !req.headers['x-forwarded-for'] && !req.headers.forwarded;
