/**
 * Numéro de version des données, pour le travail à plusieurs sur la même instance :
 * chaque écriture l'augmente, chaque réponse l'indique (en-tête X-Data-Version) et les écrans
 * ouverts chez un collègue se rechargent quand il change.
 */
let version = 1;
export const dataVersion = () => version;
export function bump() {
  version += 1;
  return version;
}
