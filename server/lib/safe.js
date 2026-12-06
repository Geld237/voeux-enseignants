/**
 * Lecture prudente des données enregistrées : une valeur abîmée ou d'un ancien format ne doit jamais
 * faire tomber une page entière. On garde ce qui est lisible, on remplace le reste par une valeur par défaut
 * et on le note dans le journal des erreurs (Réglages › Diagnostic).
 */
import { logIssue } from './errors.js';

export function safeJson(text, fallback, where = 'donnée') {
  if (text === null || text === undefined || text === '') return fallback;
  if (typeof text !== 'string') return text;
  try {
    return JSON.parse(text);
  } catch (e) {
    logIssue('donnée illisible', `${where} : ${e.message}`);
    return fallback;
  }
}
