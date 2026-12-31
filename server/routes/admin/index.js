/**
 * Espace « Équipe programme » (session admin obligatoire), découpé par onglet :
 *   common.js          Utilitaires partagés par les routes de l’espace équipe.
 *   campaign.js        Campagne et calendrier (onglet Calendrier).
 *   teachers.js        Enseignants et liens personnels (onglet Suivi des réponses).
 *   messages.js        Messages préparés à copier dans sa messagerie (onglet Messages).
 *   fiches.js          Fiche d’un enseignant ouverte par l’équipe, et fiches de vœux Excel (modèle, import).
 *   planning.js        Emploi du temps : proposition par niveau, séances, export Hyperplanning.
 *   repartition.js     Tableau de répartition : ressources, affectations, propositions depuis les fiches.
 *   groups.js          Groupes TD / TP (onglet Groupes).
 *   rooms.js           Salles et planning des salles (onglet Salles).
 *   exports.js         Exports CSV / JSON (suivi, répartition).
 *   settings.js        Réglages, sauvegarde, version des données (travail à plusieurs).
 *   data.js            Transfert complet des données et retour en arrière (espace en ligne).
 *   accounts.js        Comptes individuels de l’équipe programme.
 * Chaque fichier déclare ses routes (/api/admin/…) ; ce fichier les assemble.
 */
import { Router } from 'express';
import { requireAdmin } from '../../middleware/requireAdmin.js';
import campaign from './campaign.js';
import teachers from './teachers.js';
import messages from './messages.js';
import fiches from './fiches.js';
import planning from './planning.js';
import repartition from './repartition.js';
import groups from './groups.js';
import rooms from './rooms.js';
import exports from './exports.js';
import settings from './settings.js';
import data from './data.js';
import network from './network.js';
import accounts from './accounts.js';
import memos from './memos.js';

const router = Router();
router.use(requireAdmin);
router.use(campaign);
router.use(teachers);
router.use(messages);
router.use(fiches);
router.use(planning);
router.use(repartition);
router.use(groups);
router.use(rooms);
router.use(exports);
router.use(settings);
router.use(data);
router.use(network);
router.use(accounts);
router.use(memos);

export default router;
