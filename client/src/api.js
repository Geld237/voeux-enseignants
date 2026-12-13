export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || body?.error || `HTTP ${status}`);
    this.status = status;
    this.body = body || {};
  }
}

export async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, { error: 'network' });
  }
  // dernier numéro vu (et non le plus grand) : reste juste même si le serveur repart d'un autre numéro
  const v = Number(res.headers.get('X-Data-Version'));
  if (v) seenVersion = v;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Session de l'équipe expirée : l'écran de connexion s'affiche (AdminLayout écoute cet évènement).
    if (res.status === 401 && url.startsWith('/api/admin')) window.dispatchEvent(new Event(SESSION_EXPIRED));
    throw new ApiError(res.status, data);
  }
  return data;
}

/** Dernière version des données vue par cet écran (travail à plusieurs : voir AdminLayout). */
let seenVersion = 0;
export const getSeenVersion = () => seenVersion;
export const REMOTE_CHANGE = 'voeux:remote-change';
export const SESSION_EXPIRED = 'voeux:session-expired';

/** Message lisible pour une erreur d'API (validation, conflit, réseau…). */
export function errorMessage(e) {
  if (e?.body?.message) return e.body.message;
  if (e?.body?.issues?.length) return e.body.issues.map((i) => i.message).join(' · ');
  if (e?.status === 0) return 'Serveur injoignable.';
  if (e?.status === 401) return 'Session expirée : reconnectez-vous.';
  if (e?.status === 429) return 'Trop d’essais d’affilée : attendez quelques minutes avant de réessayer.';
  if (e?.status >= 500) return `Le serveur a rencontré un problème : réessayez dans un instant.${e?.body?.detail ? ` (Détail technique : ${e.body.detail})` : ''}`;
  return 'Une erreur est survenue.';
}

export const formatDate = (iso, withTime = false) =>
  new Date(iso).toLocaleString('fr-FR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  });

export const formatTime = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
