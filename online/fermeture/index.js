// Dernière version de l'espace en ligne, le temps de supprimer la base (migration « deleted_classes ») : aucune donnée.
export default { fetch: () => new Response('Espace en ligne fermé : les données sont désormais sur les ordinateurs de l’équipe.', { status: 410 }) };
