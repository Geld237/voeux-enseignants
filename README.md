# Vœux et disponibilités des enseignants

Outil de collecte des vœux d'enseignement et des disponibilités, utilisé en début de semestre
avant l'export vers Hyperplanning.

**État actuel : modules 1, 2 et 3 terminés** — liens uniques, fiche de vœux enseignant, espace équipe programme
(suivi des réponses, tableau de répartition, calendrier, groupes, salles, export).
La fiche de vœux est en **version 2**, refondue à partir de l'analyse des fiches reçues pour les semestres impairs 2026-2027.
À venir : tableau de bord admin (3), export Hyperplanning (4), édition du planning et alertes (5).

## Installer le logiciel (équipe programme)

1. Téléchargez la dernière version sur la page **Releases** du dépôt :
   https://github.com/Geld237/voeux-enseignants/releases/latest
   - Windows : `Voeux-enseignants-x.y.z-win-x64.exe` (installation sans droits administrateur)
   - macOS : `Voeux-enseignants-x.y.z-mac-universal.dmg`
2. **Les données sont enregistrées sur cet ordinateur uniquement** (version 2.0) : rien ne part sur Internet ni sur le
   réseau. Au premier lancement, créez le mot de passe de ce poste, puis récupérez les données :
   Réglages › **Passer la main** › « Recevoir le fichier d'un collègue » (fichier exporté de l'ancien espace en ligne,
   ou envoyé par un collègue).
3. **Travailler à deux : on se passe la main.** Une seule personne travaille à la fois. Quand vous avez fini :
   Réglages › Passer la main › « Envoyer mes données » (fichier daté, signé du nom de l'ordinateur), puis transmettez
   ce fichier par la messagerie ou le Drive de l'université. Votre collègue clique sur « Recevoir le fichier d'un collègue ».
   Le logiciel prévient s'il reste sur l'ordinateur des modifications jamais envoyées (l'import les effacerait) ou si le
   fichier est plus ancien que le dernier reçu, et fait toujours une copie de sécurité avant. En haut de l'écran :
   « Sur cet ordinateur » (tout est envoyé) ou le nombre de modifications à envoyer.
4. **Fiches des enseignants : par Excel.** Sans espace en ligne, il n'y a plus de lien personnel. L'onglet Messages
   prépare les e-mails avec la fiche Excel pré-remplie à joindre ; les fiches reçues s'importent avec
   « Importer des fiches Excel » (Suivi des réponses).
5. **Sauvegardes** : copie complète à l'ouverture, toutes les 2 heures, à la fermeture et avant chaque fichier reçu,
   dans le dossier « sauvegardes » à côté des données (ou un dossier choisi dans Réglages, par ex. un partage de l'université).
   Menu Fichier › « Ouvrir le dossier des données et sauvegardes ».

**Mises à jour.** Le logiciel vérifie au démarrage (puis toutes les 6 h) s'il existe une nouvelle version,
la télécharge en arrière-plan et l'installe au redémarrage (bandeau « Redémarrer maintenant »).
Menu *Aide → Rechercher des mises à jour…* pour vérifier à la demande.

> Les installateurs ne sont pas signés numériquement : au premier lancement, Windows SmartScreen
> (« Informations complémentaires → Exécuter quand même ») ou macOS (clic droit → Ouvrir) demandent une confirmation.
> Sur macOS, la mise à jour automatique exige une application signée par un compte développeur Apple :
> sans signature, installez les nouvelles versions à la main depuis *Releases* (Windows se met à jour seul).

## Publier une nouvelle version (développeur)

```bash
# 1. changer "version" dans package.json (ex. 1.1.0), puis :
git commit -am "Version 1.1.0"
git tag v1.1.0
git push --follow-tags
```

GitHub Actions (`.github/workflows/release.yml`) lance les tests, fabrique les installateurs Windows et
macOS et les publie dans *Releases* : les logiciels installés se mettent à jour d'eux-mêmes.
Pour essayer le logiciel de bureau sans l'installer : `npm run desktop`.

## Essayer la version web en 2 minutes (mode démo, développeurs)

Prérequis : Node.js 22.13 ou plus récent (22 LTS ou 24). La base SQLite est celle intégrée à Node : aucun outil de compilation (Visual Studio, Python) n'est nécessaire.

```bash
npm install
cp .env.example .env      # facultatif : sans .env, le mode démo est actif
npm run dev
```

Ouvrez http://localhost:5173 puis :

1. Ouvrez la **boîte de démo** : une invitation est préparée pour chacun des 6 enseignants fictifs.
2. Ouvrez un message et cliquez sur **Ouvrir le formulaire**.
3. Remplissez le formulaire comme un enseignant, puis envoyez-le et suivez-le dans l'espace équipe.

Autres commandes :

| Commande | Rôle |
|---|---|
| `npm run links` | Affiche un lien unique par enseignant dans le terminal |
| `npm run seed:reset` | Remet les données de démonstration à zéro |
| `npm test` | 27 tests de l'API : liens, sessions, fiche enseignant, espace équipe programme, sécurité, logiciel de bureau |
| `npm run build && npm start` | Version de production servie par Express sur le port 3001 |

## Espace équipe programme (`/admin`)

Mot de passe : variable `ADMIN_PASSWORD` du fichier `.env` (en mode démo, sans `.env` : **demo**).

| Onglet | Ce qu'on y fait |
|---|---|
| **Suivi des réponses** | Import de la liste des enseignants (copier-coller depuis Excel), envoi / relance des liens personnels, état des fiches (envoyée, brouillon, pas commencée), heures demandées et affectées, export CSV (Excel, `;`, UTF-8) et JSON |
| **Répartition** | Tableau de répartition construit par l'équipe : ressources et SAÉ (codes R et Apogée, semestre, parcours), volumes programme par groupe (saisie directe dans le tableau ou collage d'un tableau Excel), besoin calculé d'après les groupes, vœux reçus, **affectation d'un enseignant à chaque CM et à chaque groupe de TD / TP** (les candidats ayant demandé le module sont proposés en premier) |
| **Calendrier** | Dates d'ouverture et de clôture, semaines du semestre générées entre deux dates puis typées (cours, vacances, évaluations, rentrée, banalisée), jours fériés, créneaux horaires, semaine de début des SAÉ |
| **Groupes** | Constitution manuelle des TD et de leurs TP par semestre et parcours, effectifs, générateur de séries (TD1…TDn avec TP A/B) |
| **Salles** | Salles (type, capacité, équipements) et planning d'occupation hebdomadaire à cliquer ; vue des salles libres par créneau |

Tout ce qui est déclaré ici s'applique immédiatement aux fiches des enseignants : groupes proposés,
semaines sélectionnables, créneaux de la grille, et **salles proposées** pour chaque vœu (équipement
demandé, capacité suffisante pour les groupes choisis, créneaux libres là où l'enseignant est disponible).

## Fonctionnement des liens uniques

1. Le serveur génère un token aléatoire de 256 bits (placé dans le message préparé que l'équipe envoie) et **ne stocke que son hash**
   SHA-256 : une fuite de la base ne permet pas de se connecter.
2. L'enseignant ouvre `/acces/<token>`. Le navigateur échange le token contre un **cookie de session**
   httpOnly (12 h), puis le retire de la barre d'adresse.
3. Le lien reste valable 30 jours (`TOKEN_TTL_DAYS`) et réutilisable, pour revenir compléter un brouillon.
4. Envoyer un nouveau lien **révoque** l'ancien. Les tentatives d'échange sont limitées (30 / 15 min / IP).

## Formulaire enseignant (fiche v2)

| Étape | Contenu |
|---|---|
| 1. Profil | E-mail de contact, téléphone (obligatoires avant tout le reste) |
| 2. Statut | Statut, activité principale (vacataires), autres engagements |
| 3. Vœux | Catalogue BUT GEA S1/S3/S5 (code R, code Apogée, semestre, parcours). Par ressource : CM / TD / TP, groupes réels (TD1–TD5, TP1A…, GC2F1, GC2F2, CG2P, GPRH, GEMA) ou « indifférent », heures par groupe, durée de séance → **nombre de séances calculé**, rythme, **frise des semaines** S36 → S2, évaluation (type, durée, semaine), besoins de salle, co-intervenants, « à placer après » |
| 4. Disponibilités | Grille des 6 créneaux réels × 5 jours, **4 niveaux** (préféré, possible, à éviter, impossible), cases **non renseignées par défaut** et obligatoires, début à 8h possible, première semaine de disponibilité, **absences datées** |
| 5. Organisation | Jours de présence max, regroupement sur une demi-journée, heures d'arrivée / de départ, durée max avec un groupe, pause déjeuner, quart d'heure de pause, reprise de l'an dernier, précisions |
| 6. Validation | Récapitulatif, erreurs cliquables, **progression semaine par semaine** estimée, envoi (accusé de réception préparé dans l'onglet Messages) |

Contrôles automatiques (issus des règles de construction d'EDT de l'équipe programme) :
CM avant TD, SAÉ à partir de la S45 et après la ressource associée, séances / semaines cohérentes,
volume programme (quand il est renseigné), évaluation commune complète, plafond du statut.

- Enregistrement automatique du brouillon 1,2 s après chaque modification.
- Règles dans `shared/schemas.js`, appliquées dans le navigateur et à nouveau sur le serveur.
- Modifier une réponse déjà envoyée la repasse en brouillon : il faut l'envoyer de nouveau.

### Catalogue

`server/db/catalogue-gea.js` a été **reconstitué à partir des fiches reçues** : les entrées marquées
« à confirmer » et les volumes du programme (vides) seront remplacés par les tableaux de répartition
officiels BUT1/BUT2/BUT3. Le calendrier (semaines, vacances) est dans `server/db/seed.js`.

> Mises à jour de la base : une base du prototype (v1) est recréée automatiquement ; une base v2 est
> conservée et complétée (groupes et salles de démonstration ajoutés si elle n'en a pas).

## Adapter à votre département

Ressources, volumes, calendrier, créneaux, groupes et salles se gèrent dans l'espace équipe programme,
sans toucher au code. Restent dans la configuration de campagne (`defaultCampaignConfig` dans
`server/db/seed.js`) : les statuts, services et plafonds, les parcours et les coefficients d'équivalence TD.

## Passer en production

Définissez `ADMIN_PASSWORD` (obligatoire hors démo) dans `.env` : le mode démo se désactive et la boîte de démo disparaît. Mettez `APP_URL` à l'adresse
publique et `COOKIE_SECURE=true` derrière HTTPS.

## Structure

```
shared/
  schemas.js               règles de la fiche (zod + règles métier), calculs, proposition de salles
  calendar.js              semaines ISO, génération du calendrier
server/
  index.js                 application Express
  db/                      schéma SQLite (v3), connexion, catalogue reconstitué, données de démo
  lib/                     tokens, sessions, messages préparés, réponses, limiteur
  middleware/              contrôle des sessions enseignant et équipe programme
  routes/                  auth, teacher (fiche), admin (espace équipe programme), demo
  tests/                   tests de bout en bout de l'API
client/src/
  pages/                   accueil, atterrissage du lien, fiche enseignant, boîte de démo
  pages/admin/             onglets de l'espace équipe programme
  components/wizard/       les 6 étapes de la fiche
```

## Données personnelles

Le dépôt ne contient aucune donnée réelle : enseignants et réponses de démonstration sont fictifs.
Les fiches Excel reçues, la base (`data/`) et le fichier `.env` sont exclus par `.gitignore`.


## Sauvegarde sur Google Drive

Réglages › **Sauvegarde (Google Drive)** : choisissez un dossier synchronisé par « Google Drive pour ordinateur »
(par ex. `Mon Drive/VO-Auto`). Le logiciel y dépose une copie complète de la base à l'ouverture, toutes les 2 heures,
à la fermeture et sur demande (30 copies gardées). « Restaurer une sauvegarde » remplace les données et redémarre le logiciel
(une copie de sécurité locale est faite juste avant). Ces fichiers contiennent des données personnelles : dossier privé uniquement.

## Travailler à deux

Depuis la version 2.0, chaque ordinateur a sa propre base et l'équipe se passe la main par fichier :
Réglages › **Passer la main** (voir « Installer le logiciel » plus haut).

## Des fiches au planning

1. Répartition › **Proposer depuis les fiches** : pour chaque CM et groupe libre, qui l'a demandé dans une fiche **reçue**
   (les brouillons, y compris les imports Excel non validés, sont exclus). Cochez, arbitrez les groupes demandés par
   plusieurs enseignants, validez : les affectations déjà saisies ne sont jamais remplacées.
2. Emploi du temps › Générer. Le placement respecte la fiche « Organisation » : pause déjeuner (libre entre 11h30 et 14h),
   quart d'heure entre deux cours, nombre de jours de présence maximum, durée maximale d'affilée avec un même groupe,
   semaines choisies et rythme (une semaine sur deux strict). Le regroupement sur une demi-journée est une préférence.
   Évaluations, co-interventions, besoins de salle particuliers et ordre entre ressources sont signalés pour arbitrage.

## Espace en ligne (versions 1.3 à 1.18) — fermé

L'espace en ligne hébergé chez Cloudflare a été **arrêté et ses données supprimées le 8 décembre 2026** (base, service et
accès), pour que les données personnelles restent sur les ordinateurs de l'équipe (RGPD). Le code correspondant (`online/`)
et sa mise en ligne automatique ont été retirés du dépôt.

## Se repérer dans le code

| Dossier | Contenu |
|---|---|
| `client/src/pages/` | Écrans : `TeacherWizard.jsx` (fiche enseignant), `admin/` (un fichier par onglet de l'espace équipe) |
| `client/src/components/` | Éléments d'interface communs (style iOS) et étapes de la fiche (`wizard/`) |
| `shared/` | Règles communes au navigateur et au serveur : validation de la fiche (`schemas.js`), calendrier, niveaux |
| `server/routes/admin/` | API de l'espace équipe, **un fichier par onglet** : `teachers.js`, `repartition.js`, `planning.js`, `groups.js`, `rooms.js`, `campaign.js`, `fiches.js` (fiche ouverte par l'équipe + Excel), `exports.js`, `settings.js`, `accounts.js`, `data.js` ; `index.js` les assemble, `common.js` contient les utilitaires |
| `server/routes/teacher.js`, `auth.js` | Fiche enseignant (brouillon, envoi) et connexions (liens, comptes, invitations) |
| `server/lib/` | Logique métier : `planner.js` (placement), `excelFiche.js`, `users.js` (comptes), `responses.js` (fiches), `tokens.js` (liens) |
| `server/db/` | Schéma SQLite, données initiales (catalogue GEA), connexion (Node ou Cloudflare) |
| `electron/` | Logiciel installé (fenêtre, mises à jour) |
| `server/tests/` | Tests automatiques (`npm test`) |

## Emploi du temps (version 1.5)

- **Grille de 30 minutes** : les séances commencent à l'heure ou à la demie et durent exactement la durée demandée ;
  la dernière séance est raccourcie au reliquat, les heures placées = heures affectées.
- **Normes** : une séance par semaine pour un même enseignement (CM d'une ressource, TD d'un groupe…), sauf si la fiche
  demande deux séances par semaine ou si l'équipe le décide (Répartition, colonne « / sem. »).
  Pause déjeuner des étudiants : 30 min entre 11h30 et 14h dès que la journée chevauche midi, 1 h à partir de 6 h de cours.
- **À la main** : glisser une séance pour la déplacer, tirer son bord haut ou bas pour changer sa durée, clic droit
  (verrouiller, salle, durée, reproduire sur les autres semaines, emploi du temps de l'enseignant, supprimer), clic droit
  sur un emplacement vide pour y placer un enseignement incomplet, Ctrl+Z pour annuler. Toute règle enfreinte
  (pauses de l'enseignant ou des étudiants, une séance par semaine, disponibilités, salle…) est signalée avant d'être appliquée.
- **Enseignements incomplets** : bouton « Suggestions » (meilleurs créneaux libres de la semaine affichée).
- **Décompte des heures** par enseignant, à jour à chaque modification ; filtre par enseignant ou par groupe ;
  agenda .ics de l'enseignant (Outlook, Google Agenda) ; impression de la semaine.
- **Répartition** : en cas de concurrence, le candidat proposé est le mieux classé : d'abord la **priorité fixée par
  l'équipe** (Suivi des réponses, colonne « Priorité », 1 = servi en premier), puis les disponibilités et les heures déjà affectées.

## Nouveautés de la version 1.6

- **Priorité des enseignants** : c'est l'équipe qui la fixe (Suivi des réponses, de 1 à 5, vide = normale), pas l'enseignant.
- **Vue « salle »** : dans l'emploi du temps, menu « Afficher » → « Salle : … » montre l'occupation de la salle sur la
  semaine, tous niveaux confondus, avec les créneaux réservés du planning des salles (hachures) et le taux d'occupation.
- **Séances d'évaluation placées automatiquement** à la génération : contrôle commun (une séance pour la promotion, sur
  le CM), soutenances / oraux (une par groupe). Durée de la fiche (2 h par défaut), semaines de la fiche, sinon semaines
  « Évaluations » du calendrier, sinon les deux dernières semaines de cours. Elles apparaissent en violet, ne comptent
  pas dans les heures du service ni dans la norme « une séance par semaine », et sont marquées « Évaluation » dans la
  colonne « Nature » de l'export Hyperplanning. Clic droit sur une séance : « En faire une séance d'évaluation / de cours ».

## Version 1.7 : messages préparés (plus aucun envoi d'e-mail)

L'application n'envoie plus aucun e-mail (ni SMTP ni Brevo : tout ce code a été retiré). L'onglet **Messages** rédige
les e-mails, complets et à jour, que vous envoyez vous-même :

1. **Situation** : invitation, relance (fiche pas commencée ou pas envoyée, avec la date limite), accusé de réception
   (récapitulatif de la fiche), service prévisionnel (enseignements, heures, comparaison au service du statut),
   emploi du temps (jour, heure, salle, semaines et dates, évaluations).
2. **Destinataires** : les enseignants concernés sont cochés d'office ; modifiez la sélection si besoin.
3. **Forme** (relance, emploi du temps) : un e-mail personnel par enseignant, ou un seul e-mail groupé avec les adresses en Cci.

Chaque message affiche l'adresse, l'objet, le texte (modifiable) et le lien personnel, avec les boutons **Copier
l'adresse**, **Copier l'objet**, **Copier le texte**, **Copier le lien**, **Copier tout** et **Ouvrir dans ma
messagerie** (nouveau message déjà rempli). Cochez « Envoyé » au fur et à mesure. La signature se règle en bas de la page.
Depuis le Suivi des réponses, le bouton **E-mail** d'un enseignant ouvre directement le bon message.

## Version 1.8

- **Onglets regroupés** : Enseignants (Suivi des réponses, Messages), Répartition, Organisation (Calendrier, Groupes,
  Salles), Emploi du temps ; Réglages dans le menu du compte (en haut à droite). Sur téléphone, 5 onglets en bas.
- **Logiciel de bureau (Windows)** : la barre « Fichier, Édition, Affichage… » est masquée, elle faisait doublon avec les
  onglets. Les raccourcis restent actifs (Ctrl+C/V, Ctrl+F, Ctrl+1…8) et la touche Alt l'affiche au besoin. Le dossier des
  données, l'espace en ligne et le guide s'ouvrent depuis Réglages › À propos.
- **Messages** : modèles courts qui s'adaptent à la situation grâce à des variables ({prénom}, {lien}, {situation},
  {échéance}, {récapitulatif}, {enseignements}, {créneaux}…). L'équipe peut corriger un modèle et l'enregistrer
  (« Modifier le modèle »), puis revenir au texte d'origine. Correction : les messages préparés s'affichent bien.
- **Comptes** : l'état de chaque compte est affiché (actif et dernière connexion, invitation en attente ou expirée, avec
  « Nouveau lien »). Les comptes de l'espace en ligne et ceux du logiciel installé sont séparés ; une mise à jour ne les modifie pas.

## Version 1.9 : le logiciel ouvre l'espace en ligne

Le logiciel installé n'a plus de base de données à lui : il affiche l'espace en ligne de l'équipe, comme le navigateur.
Mêmes comptes, mêmes données, mêmes enseignants pour tout le monde. Il garde ce qui fait un logiciel : icône, fenêtre,
raccourcis, téléchargement des exports, mises à jour automatiques. Les données saisies dans une version précédente sont
proposées à l'export une fois (voir « Données de l'ancienne version » ci-dessus).

Pour les développeurs : `npm start` lance toujours le serveur Node local (tests, démonstration) ; le logiciel de bureau
n'embarque plus le serveur.

## Version 1.9.1 : liens courts

Les liens personnels des enseignants sont courts et lisibles : `…/v/k7qm-2tra-p9xe` (au lieu de 43 caractères).
Les anciens liens restent valables. Dans Messages, « Copier le texte » copie l'e-mail avec un lien cliquable
« Ouvrir ma fiche de vœux » : collé dans Outlook ou Gmail, l'adresse n'apparaît plus en entier.

## Version 1.9.4 : fiabilité

- **Données imparfaites tolérées** : une fiche enregistrée par une ancienne version, incomplète ou abîmée est réparée
  à la lecture (champ par champ) au lieu de bloquer un écran. Ce qui est illisible est noté dans le journal.
- **Réglages › Diagnostic** : état de chaque écran (✓ / ✗) et journal des erreurs récentes, à envoyer en capture en cas de souci.
- **Mise en ligne sûre** : tous les tests (dont « données abîmées » sur tous les écrans) passent avant toute mise en ligne ;
  après, chaque écran est contrôlé et, s'il fonctionnait avant et plus maintenant, la version précédente est remise
  en place automatiquement.
- **Surveillance toutes les heures** (Actions › Surveillance) : en cas de problème, e-mail de GitHub et « issue » d'alerte,
  fermée automatiquement quand tout refonctionne. `GET /api/health` : état des écrans, sans aucune donnée.

## Version 1.9.6 : correction de la panne « Le serveur a rencontré un problème »

Cause trouvée grâce au nouveau contrôle : après une période d'inactivité, Cloudflare redémarre la base de l'espace en
ligne dans le même programme, mais le code gardait la connexion à l'ancienne instance ; toutes les pages échouaient
ensuite (« Cannot perform I/O on behalf of a different Durable Object ») jusqu'à la mise à jour suivante. La connexion
est désormais relue à chaque requête, et chaque instance a son propre serveur. Un essai automatique (online/test/e2e.mjs)
redémarre trois fois la base dans le simulateur Cloudflare et vérifie session, lecture, écriture et tous les écrans,
avant chaque mise en ligne.

## Version 1.10

- **Salles réelles du département GEA** (IUT de Villetaneuse, d'après le document « SALLES IUT ») : 25 salles —
  amphis et grandes salles de l'IUT (Amphi 1 et 2, M100, N107, N100), salles TD GEA (O102 à O113, P300 à P303,
  Q300 à Q309, S307), salles informatiques (R300, R302, R305, S306) et salles hybrides (P302, T206), avec capacité
  réelle, équipements et remarques (apprentissage, formation continue, vidéoprojecteur cassé, badge). Mise à jour
  automatique, une seule fois, de l'espace en ligne : les salles de démonstration inutilisées sont retirées, les
  occupations fictives effacées, ce qui a été saisi par l'équipe est conservé.
- **Semestres impairs** (S1, S3, S5) : campagne réglée en conséquence.
- **Groupes en parallèle** : dans Répartition, le sélecteur « ∥ » d'un groupe TD/TP le relie à un autre groupe de la
  même ressource (enseignants différents). La génération les place toujours sur le même créneau, chacun dans sa salle ;
  déplacer l'une des séances à la main déplace l'autre avec elle. Dans sa fiche, l'enseignant peut le demander
  (« En même temps qu'un autre groupe ») ; la demande apparaît dans les avertissements de la génération.
- **Logiciel de bureau** : les onglets du haut répondent au clic sur toute leur hauteur.

## Version 1.11 : répartition sur l'année (semestres impairs et pairs)

- **Catalogue complet S1 à S6** d'après le tableau de charge du département (« Formation GEA FI 2026-2027 ») :
  171 ressources et SAÉ avec code Apogée, intitulé, parcours et volumes du programme (CM pour la promotion,
  TD et TP par groupe). Pas de noms d'enseignants dans le dépôt.
- **Tableau de répartition** : sélecteur « Semestres impairs / Semestres pairs / Toute l'année » (par défaut, ceux
  de la campagne), puis les semestres correspondants. Le besoin en heures est calculé dès l'ouverture.
- Groupes des semestres pairs (S2, S4, S6) créés sur le modèle de S1, S3, S5 (à ajuster dans Organisation › Groupes).
- Mise à jour automatique, une seule fois, de l'espace en ligne : ressources manquantes ajoutées, codes Apogée et
  volumes complétés là où ils manquaient ; ce que l'équipe avait saisi est conservé.

## Version 1.12 : ajouter un enseignant avec sa fiche Excel

- **Fiche de vœux du département** reconnue telle qu'elle circule : NOM, Prénom, Mail, Tél ; tableau
  « Code ressource » avec CM / TD / TP / Évaluation (heures par séance, semaines, groupes) ; grille de
  disponibilités en couleurs (rouge : indisponible, orange/jaune : à éviter, vert : possible) ; remarques libres.
- **Nouvel enseignant en un clic** : Suivi des réponses › « + Ajouter un enseignant » › « Ajoutez-le directement
  avec sa fiche » (ou « Importer des fiches Excel »). Si aucun enseignant ne correspond, le nom, le prénom et
  l'e-mail lus dans la fiche sont proposés (modifiables), puis « Créer l'enseignant et importer sa fiche ».
  La fiche est enregistrée en brouillon, à relire et valider.
- Les lignes d'un semestre hors campagne (ex. S6 pendant les semestres impairs) sont signalées et ignorées.

## Version 1.12.1 : emploi du temps au quart d'heure

- La grille de l'emploi du temps passe de 30 à **15 minutes** : séances possibles à 10h15, 17h15, durées de 1 h 45…
  Glisser, allonger ou raccourcir une séance se fait au quart d'heure.
- La génération automatique privilégie les débuts de créneaux du département (8h30, 10h15, 13h30, 15h00…),
  puis l'heure pleine. Les séances déjà placées restent valables.

## Version 1.13 : calendrier 2026-2027, horaires libres, emploi du temps de toutes les semaines

- **Calendrier universitaire 2026-2027** appliqué à la campagne (mise à jour automatique, une seule fois) :
  rentrée (S36), cours à partir du 7/09, vacances de la Toussaint (S44) et de Noël (S52-S53), évaluations S1-S3
  la semaine 1 (2027) ; S5 jusqu'au 4/12 (début du S6 le 7/12), évaluations S5 jusqu'au 18/12 ; S1 et S3 jusqu'au
  18/12, évaluations jusqu'au 16/01. Dates des semestres pairs et **stages** renseignées aussi : BUT3 du 22/02 au
  28/05, BUT2 du 5/04 au 28/05, BUT1 du 18/05 au 14/06. Libellés des semaines : réunions, conseils, élections…
- **Jours fériés et journées sans cours** : un jour peut ne concerner que certains niveaux (ex. journée des posters
  le 11/12 pour BUT1 et BUT2). Aucun cours n'y est placé pour ces niveaux.
- **Horaires libres** : une séance peut commencer à n'importe quel quart d'heure (9h00, 9h15, 10h30…), pas
  forcément à 8h30 ni sur les créneaux de la fiche.
- **Emploi du temps de toutes les semaines** (onglet Emploi du temps) : « Toutes les semaines (impression / PDF) »
  ouvre une page à imprimer ou enregistrer en PDF, une semaine par page (A4 paysage), vacances et stages indiqués ;
  « Excel (toutes les semaines) » donne la liste des séances et une feuille par semaine. La portée suit ce qui est
  affiché : niveau, groupe (ses TD/TP et les CM de la promotion), enseignant ou salle.

## Version 1.14 : travail à deux en temps réel, créneaux bloqués, frise des semaines, onglet Hyperplanning

- **Temps réel** : rien à enregistrer, chaque modification est écrite sur le serveur immédiatement. Les écrans
  ouverts chez un collègue se mettent à jour en quelques secondes (« Mis à jour par … à … »). Le numéro de version
  des données est désormais gardé en base : avant, il repartait de zéro quand l'espace en ligne redémarrait, et
  les écrans déjà ouverts ne voyaient plus les modifications de l'autre compte.
- **Créneaux bloqués** : dans l'emploi du temps, sélectionnez une plage en glissant (ou clic droit sur un espace
  vide) › « Bloquer ce créneau » › toute la promotion, un groupe, un enseignant ou une salle ; motif (réunion,
  sport, langues…), horaire et semaines (celle-ci, celle-ci et les suivantes, toutes, au choix). Aucun cours n'y
  est placé, ni par la génération ni par un déplacement ; les séances déjà dessus passent en rouge. Clic droit sur
  un créneau bloqué : modifier, débloquer cette semaine, supprimer.
- **Menus du clic droit avec sous-menus** : sur une séance, déplacer vers une autre semaine, salle, durée,
  reproduire, bloquer le créneau… ; sur un espace vide : bloquer, placer un cours.
- **Frise des semaines** sous la grille : toutes les semaines avec leur nombre de séances ; cliquer pour y aller,
  faire défiler en glissant, et **déposer une séance sur une semaine** pour l'y déplacer (même jour, même heure).
- **Onglet Hyperplanning** : « Copier pour Hyperplanning » (à coller avec Ctrl+V dans Hyperplanning), fichier
  texte (.txt) ou CSV, aperçu des lignes, colonnes et pas-à-pas d'import. La fenêtre « Import standard pour un
  partenaire (EDT) » d'Hyperplanning n'est pas la bonne : elle n'accepte que les fichiers du logiciel EDT.

## Version 1.15 : correspondance avec la base Hyperplanning

- Colonne **Promotion** au format d'import Hyperplanning : `<PROMOTION><PARTITION>GROUPE` pour un groupe
  (ex. `<BUT1 GEA><TD>TD1`, `<BUT1 GEA><TP>TP 1A`, `<BUT2 GEA pa. GCFF><TD>GC2F 1`), nom de la promotion pour un CM ;
  un CM commun à plusieurs parcours donne les promotions séparées par une virgule.
- **Correspondance modifiable** (onglet Hyperplanning) : nom de chaque promotion et de chaque groupe, pré-rempli
  d'après la base Hyperplanning de l'IUT ; codes des enseignants facultatifs (colonne « Code enseignant »).
- Bouton **Format recommandé** : Matière, Libellé, Type, Enseignant, Promotion, Salle, Jour, Heure début, Durée,
  Semaines (« Période - Semaines »), Nombre de séances.

## Version 1.16 : codes Apogée des promotions et des groupes, molette corrigée

- **Codes Apogée** dans la correspondance Hyperplanning : code étape de chaque promotion (V1GA ; V2GAF, V2GAP,
  V2GAM, V2GAR ; V3GA…), modifiable, et code de chaque groupe (facultatif). Colonnes d'export « Code promotion »
  (dans le format recommandé, à associer à Promotion › code : c'est lui qui distingue les promotions de l'IUT de
  celles d'un autre institut) et « Code groupe ». Les codes Apogée des matières (VGER101…) restent dans le
  catalogue de la Répartition et sortent dans la colonne « Matière ».
- **Emploi du temps, molette** : la molette ne ferme plus le menu du clic droit quand on fait défiler une liste
  (semaines, salles, enseignants) ; une séance déplacée ou une plage sélectionnée reste juste si la page défile
  pendant le geste ; au-dessus de la frise des semaines, la molette fait défiler la frise et non la page.

## Version 1.17 : CM sur une partie des groupes, groupes de langue, créneaux de 1h30

- **CM pour une partie des groupes** (Répartition) : cliquez sur « Promotion ▾ » d'un CM pour choisir les TD réunis
  (ex. TD1 à TD3) ; « + Un autre CM pour une partie des groupes » pour les groupes restants, avec un autre enseignant.
  Le volume CM est dû pour chaque public ; l'emploi du temps ne bloque que les groupes concernés (deux CM aux
  publics distincts peuvent avoir lieu en même temps) ; l'export Hyperplanning liste les groupes du CM.
- **Sous-groupes de TP et groupes de langue** (Organisation › Groupes) : « Couper en 2 » sur un TP crée deux
  moitiés (TP1A-1, TP1A-2) ; « + Groupe de langue » crée un groupe (Espagnol débutant, Allemand…) formé de ces
  moitiés ou de TP entiers, rattaché aux ressources de langue. Pour ces ressources, la fiche de vœux, la répartition
  et l'emploi du temps proposent les groupes de langue à la place des TP ; deux groupes de langue sans étudiant
  commun peuvent avoir cours en même temps ; un groupe de langue et le TP de ses étudiants, jamais.
- **Créneaux de la grille de disponibilités : 1h30, sans pause** (8h30-10h, 10h-11h30, 11h30-13h, 13h-14h30,
  14h30-16h, 16h-17h30, 17h30-19h). Les grilles déjà remplies sont reportées sur les nouveaux créneaux (le niveau qui
  couvre le plus de temps ; à égalité, le plus contraignant), de même à chaque changement des créneaux par l'équipe
  et à l'import d'une fiche Excel du département faite sur l'ancienne grille.
- **Fiche de vœux** : option « Reprendre l'organisation de l'an dernier » retirée ; pause déjeuner de **45 min au
  minimum** (choix 45 min ou 1 h ; une ancienne réponse « 30 min » compte pour 45 min). Les étudiants ont aussi
  45 min de pause déjeuner au minimum (1 h à partir de 6 h de cours dans la journée).

## Version 1.18 : priorité élevée / moyenne / faible

- La priorité fixée par l'équipe (Suivi des réponses) se choisit en trois niveaux : **Élevée**, **Moyenne** (par
  défaut) ou **Faible**, avec une couleur. Quand plusieurs enseignants demandent le même groupe, « Proposer depuis
  les fiches » propose d'abord la priorité élevée, puis la moyenne, puis la faible ; à priorité égale, les
  disponibilités puis les heures déjà affectées départagent. Les anciennes valeurs 1-2 deviennent « élevée »,
  3 « moyenne », 4-5 « faible ».

## Version 2.0 : données sur cet ordinateur (RGPD)

- Le logiciel de bureau n'utilise plus l'espace en ligne : il fait tourner l'application et sa base sur l'ordinateur,
  et n'écoute que ce poste (127.0.0.1). Base : `voeux-local.db` dans le dossier utilisateur du système.
- **Passer la main** (Réglages) : envoyer / recevoir la base par fichier, avec contrôle des modifications non envoyées,
  du fichier plus ancien que le dernier reçu, et copie de sécurité avant chaque réception. Indicateur en haut de l'écran.
- Sans lien personnel : messages avec la fiche Excel pré-remplie en pièce jointe ; boutons « Copier le lien » masqués.
- Sauvegardes locales par défaut (dossier « sauvegardes »), à l'ouverture, toutes les 2 heures, à la fermeture.
- L'espace en ligne Cloudflare a été arrêté et ses données supprimées le 8 décembre 2026, après récupération et
  vérification des données sur les ordinateurs de l'équipe.

## Version 2.1 : fiche du département pour les semestres pairs

- **Fiche Excel du département** (un seul onglet) : semaines écrites « S3 à S7 », « S3-S10 », « S3, S5 et S8 »
  comprises ; évaluation « Durée + n° de semaine » (« 1h30 S14 ») lue en durée et semaine, avec un signalement si la
  semaine tombe en vacances ; grille sur l'ancienne ou la nouvelle grille horaire.
- **Passage en semestres pairs** (Organisation › Calendrier) : les semaines sont remplacées par celles du calendrier
  universitaire 2026-2027 des semestres pairs (S6 dès le 7/12, S2 et S4 dès le 11/01, vacances d'hiver S6-S7 et de
  printemps S14-S15, soutenances de juin), à vérifier avant d'enregistrer.

## Version 2.5 : travail à deux en réseau (ordinateur-serveur et poste relié)

Réglages › **Travail à deux en réseau** : chaque ordinateur choisit son rôle (pris en compte au redémarrage).

- **Cet ordinateur seul** (par défaut) : comme avant, on se passe la base par fichier (« Passer la main »).
- **Cet ordinateur est le serveur** : il garde la base. Les collègues s'y connectent depuis le réseau de l'université
  (adresse affichée, port 4310) **avec leur adresse e-mail** — comptes créés et invités dans Réglages › Comptes. Les
  données restent sur cet ordinateur ; il doit être allumé, logiciel ouvert.
- **Ce poste se relie au serveur** (adresse + code de liaison créé sur le serveur pour le compte de la personne) :
  - serveur joignable : la fenêtre travaille directement sur le serveur, et la copie de ce poste est mise à jour
    toutes les 5 minutes ;
  - serveur éteint ou injoignable : la fenêtre passe sur la copie de ce poste (sauvegardée ici comme d'habitude) ;
    chaque modification est notée, puis envoyée au serveur, dans l'ordre, dès qu'il répond de nouveau ; la fenêtre
    repasse alors sur le serveur.
  - une fiche modifiée des deux côtés n'est jamais écrasée : le changement du poste apparaît sur le serveur dans
    « Changements reçus à vérifier » (« Appliquer la version du poste » ou « Garder celle du serveur »).
- Comptes : un membre de l'équipe peut donner un **nouveau mot de passe** à un collègue qui l'a oublié (bouton à côté
  de son compte) ; les sessions de ce collègue sont fermées.
- Suivi des réponses : **Valider tous les brouillons** — l'équipe passe en « reçues » toutes les fiches en brouillon,
  même campagne close (les fiches vides restent en brouillon ; les incomplètes sont listées pour être revues).
  L'équipe pouvait déjà modifier et valider fiche par fiche après la clôture.
- Réseau : connexion en HTTP sur le réseau interne (pas d'accès depuis Internet). Depuis l'extérieur, passer par le
  VPN de l'université ; sinon le poste travaille hors ligne et envoie ses changements au retour.

## Version 2.4.4 : plus de minimum de créneaux disponibles

- La fiche n'exige plus un nombre minimum de créneaux où l'enseignant peut enseigner (auparavant 4) : un vacataire
  disponible une seule demi-journée peut valider sa fiche. Les autres contrôles restent (grille complète, raison si
  plus de la moitié des créneaux sont impossibles).

## Version 2.4.3 : session prolongée, import plus tolérant

- La session de l'équipe dure 8 h **après la dernière action** (et non plus 8 h après la connexion). Si elle expire
  malgré tout, le message est clair (« Session expirée : reconnectez-vous ») et l'écran de connexion s'affiche,
  au lieu de « not_authenticated ».
- Fiche du département : couleurs « du thème » d'Excel reconnues (orange, vert…) ; semaines écrites « 3-4-5-8-9 »
  comprises.

## Version 2.4.2 : retour au modèle Excel du logiciel

- « Télécharger la fiche vierge » et les boutons « Excel » redonnent le **modèle du logiciel** (plusieurs onglets,
  listes de choix fermées). La fiche du département (un onglet) reste téléchargeable dans le volet « Fiche du
  département », et l'import lit toujours les deux formats.

## Version 2.4 : téléphone et statut des enseignants

- **Liste des enseignants** (Suivi des réponses › Importer une liste) : texte collé depuis Excel ou fichier .xlsx / .csv,
  colonnes NOM, Prénom, Mail, Tél., Statut dans n'importe quel ordre. Une case vide est sautée (ce qui est connu est
  gardé) ; un enseignant déjà connu (même e-mail, ou même nom et prénom) est mis à jour ; téléphones remis au format
  « 06 12 34 56 78 ». Les lignes sans e-mail (nouvel enseignant) et les statuts non reconnus sont signalés.
- **Statut** gardé dans la fiche de l'enseignant : affiché dans la liste, repris dans sa fiche de vœux et pour le calcul
  du service, tant que l'enseignant n'en indique pas un autre. Reconnus : MCF, PR, HDR, ESAS, PRAG, PRCE, ATER,
  doctorant(e), vacataire, contractuel, CDD, MAST, PAST…
- **Fiche Excel du département** : ligne « Statut : » (liste déroulante ou texte libre) ; l'import reprend téléphone et
  statut, et garde ceux déjà connus s'ils sont absents. L'écran d'import affiche ce qui a été lu.
- Libellés : « Enseignant du second degré (PRAG, PRCE, ESAS) », « Enseignant contractuel (CDD, MAST, PAST…) ».
- Correction : les réglages d'envoi d'e-mail (« Mot de passe oublié ») étaient effacés à chaque démarrage depuis la 2.3.
- 2.4.1 (fiches reçues) : téléphone saisi comme nombre (0 du début perdu) remis en « 06 12 34 56 78 » ; semaines
  écrites avec « puis » comprises ; remarque commençant par un jour (« Jeudis disponibles… ») reprise ; nom composé ou
  d'usage (« DUPONT » / « DUPONT-MARTIN », même prénom) rattaché avec une alerte. Nouvelles alertes : semaines en
  vacances, jour non colorié, volume différent de heures/séance × semaines, heures différentes du programme.

## Version 2.3 : mot de passe oublié, code par e-mail

- « Mot de passe oublié ? » envoie un **code à 6 chiffres** par e-mail (valable 15 minutes, usage unique, 5 essais) pour
  choisir un nouveau mot de passe. Le mot de passe lui-même n'est jamais envoyé : le logiciel n'en garde qu'une empreinte.
- Destinataire : l'adresse du compte (comptes de l'équipe) ou l'« adresse de récupération » (mot de passe unique).
- Réglages › **E-mail de récupération du mot de passe** : serveur d'envoi (SMTP) de l'université ou de la messagerie,
  port, sécurité (STARTTLS / SSL), identifiant, mot de passe, adresse d'expédition, bouton « Tester ». Ces réglages
  restent sur l'ordinateur (ils ne partent pas avec « Passer la main »). Aucun autre e-mail n'est envoyé par le logiciel.
- Mot de passe unique oublié, sans e-mail configuré : « Mot de passe oublié ? » permet d'en choisir un nouveau depuis
  l'ordinateur où le logiciel est installé, comme pour les comptes (2.3.1).

## Version 2.2.1 : la fiche Excel du logiciel est celle du département

- « Télécharger la fiche vierge » et le bouton « Excel » de chaque enseignant (Suivi des réponses, Messages) donnent
  maintenant la **fiche du département sur un seul onglet** (« FICHE VOEUX »), et non plus le modèle à plusieurs onglets.
- Réglages dans Suivi des réponses › Importer des fiches Excel : **semestres demandés** (par exemple S2 et S4 quand le S6
  a déjà été demandé : la fiche le précise) et **adresses « À renvoyer à »**. La date limite écrite sur la fiche est la
  « Date limite de réponse » de la campagne (Organisation › Calendrier).
- Liste déroulante « code — intitulé » limitée aux semestres demandés, intitulé et promotion remplis automatiquement,
  grille aux créneaux de la campagne.
- Fiche pré-remplie : nom, prénom, e-mail, téléphone, vœux (CM, TD, TP, semaines, évaluation), disponibilités coloriées
  (rouge impossible, orange à éviter, vert possible) et remarques ; relue à l'identique par l'import.
- L'ancien modèle reste disponible (« Modèle détaillé (plusieurs onglets) »).
- Plus de 8 ressources ou plus de 7 créneaux : la fiche pré-remplie ajoute les lignes nécessaires (mise en forme,
  formules et total compris), rien n'est perdu (2.2.2).
- La fiche téléchargée s'ouvre dans Excel sans message « problème dans le contenu » (2.2.3).

## Version 2.1.1 : fiche de vœux du département, import plus sûr

- Fiche du département sur **un seul onglet** : la liste déroulante « code — intitulé » de la colonne « Code ressource »
  est reconnue ; les colonnes masquées (listes) ne sont jamais lues comme des remarques ; un NOM / Prénom / Mail laissé
  vide n'est plus remplacé par l'étiquette voisine.
- Fiches enregistrées par Google Sheets, LibreOffice… avec des commentaires de cellule : lues quand même.
- Grille de la fiche en créneaux de 1h30 (8h30-10h … 17h30-19h) ; l'ancienne grille (10h15-12h…) reste acceptée.
