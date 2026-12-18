# Planning du locuteur d'anglais 2027

Site web pour remplir à plusieurs le planning hebdomadaire du locuteur d'anglais, période par période.
Il reprend le fichier Excel *Planning locuteur d'anglais 2027* :

- **Planning** : les 5 périodes (P1 à P5), la grille horaire de 8 h à 15 h 30 avec récréations, pause déjeuner et mercredi après-midi sans classe. On clique sur un créneau (ou on cliquer-glisse sur plusieurs) puis on choisit la classe. Le récapitulatif de la période (par semaine, sur la période, reste à l'année, créneaux encore libres) se met à jour tout seul.
- **Ma journée** (pensé pour l'iPad de Teva) : les classes du jour dans l'ordre, avec la séance prévue pour chacune. Teva coche « Séance faite » et peut laisser une note à l'enseignant·e. Les flèches passent au jour de classe précédent ou suivant.
- **Cahier journal** : dans « Ma journée », les boutons « 🖨️ Imprimer la journée » et « 🖨️ Imprimer la semaine » produisent un cahier journal prêt à l'emploi (A4 portrait, une page par jour). Pour chaque créneau, on y trouve l'horaire, la classe, la séance renseignée (thème, vocabulaire, déroulé, matériel, liens) ou « Séance non renseignée » avec des lignes vides, la case « Séance faite » et des lignes pour les observations.
- **Séances** : chaque enseignant·e choisit sa classe et la période, colle le lien de sa programmation PDF (Google Drive, ENT…) et remplit une fiche par semaine (domaine d'enseignement en menu déroulant selon le cycle de la classe — programmes NC 2021 de la DENC, sans le français —, thème, modalités d'intervention à cocher — plusieurs possibles —, vocabulaire ou structures, déroulé, matériel, liens). Les modalités cochées apparaissent dans « Ma journée » et dans le cahier journal de Teva. Plusieurs séances dans la même semaine (ex. lundi anglais, jeudi questionner le monde) : bouton « ＋ Ajouter une autre séance cette semaine », puis, dans chaque séance, toucher ses créneaux (« Lun. 14:35 – 15:30 »…) ; les créneaux non choisis ailleurs reviennent à la séance 1, et Teva voit la bonne séance à chaque créneau (planning, Ma journée, cahier journal). Tout est enregistré automatiquement. Boutons « Dupliquer la séance » (vers la semaine suivante), « Reprendre la semaine précédente » et « Effacer la séance » (annulable 30 secondes). Dans le planning, un clic sur une classe ouvre la séance de la semaine choisie.
- **Changements ponctuels** : en modifiant un créneau, on choisit « Toute la période » ou « Cette semaine seulement » (sortie, échange, absence…), avec un motif facultatif. La semaine concernée affiche un bandeau qui résume les changements et leur effet sur le décompte ; « Annuler » ou « Revenir au planning habituel » les retire. Règle d'équité pour les quotas : une séance annulée sans échange (« Effacer ») reste décomptée à la classe ; « Indisponible » (Teva absent) n'est décompté à personne et est retiré de la capacité de Teva : le quota est recalculé pour toutes les classes ; une autre classe à la place récupère le temps. Les jours sans élèves ne comptent pas.
- **Décompte annuel** : heures programmées par classe avec une jauge et le pourcentage du quota atteint, reste à faire par rapport au quota, état (À compléter / Complet / Dépassement), temps conseillé par semaine (jours sans classe déduits), capacité du locuteur.
- **Calendrier et paramètres** : quota annuel (calculé automatiquement : capacité du locuteur ÷ nombre de classes), dates des périodes, jours sans classe avec la case « Exclure ? ». Les nombres de lundis, mardis… sont recalculés automatiquement.
- Le prénom de la personne qui a rempli un créneau s'affiche au survol.
- Boutons **Copier la période précédente**, **Vider la période** et **Imprimer**.

La période 1 est déjà remplie avec les données du fichier Excel.

Astuce iPad : dans Safari, bouton Partager → « Sur l'écran d'accueil ». Le site s'ouvre alors comme une application, directement sur « Ma journée ».

**Notifications « créneau libre »** : la 🔔 en haut à droite permet à chacun·e d'être prévenu·e sur son téléphone quand un créneau se libère (séance effacée pour une semaine, ou case vidée dans le planning habituel ; rien quand Teva est indisponible). Toucher la notification ouvre le planning sur la bonne semaine, le créneau libre entouré en vert : un toucher sur la case permet de le prendre « cette semaine seulement ». Sur iPhone/iPad, il faut ouvrir le site depuis son icône de l'écran d'accueil (iOS 16.4 ou plus). La notification arrive en général 10 à 20 minutes après.

⚠️ Le site est accessible à toute personne qui a le lien : n'y mettez aucune information personnelle sur les élèves.

## Activer le planning partagé (à faire une seule fois, ~10 minutes)

Sans cette étape, le site fonctionne en **mode local** : chaque personne ne voit que ses propres modifications.
Pour que toute l'équipe travaille sur le même planning, il faut une petite base de données gratuite (Google Firebase) :

1. Aller sur <https://console.firebase.google.com> et se connecter avec un compte Google.
2. **Créer un projet** (nom au choix, par exemple `planning-locuteur`). Google Analytics n'est pas nécessaire.
3. Dans le menu de gauche : **Créer** → **Realtime Database** → **Créer une base de données**.
   Choisir l'emplacement **Belgique (europe-west1)**, puis **Démarrer en mode verrouillé**.
4. Onglet **Règles** de la base : remplacer tout le contenu par le texte ci-dessous, puis **Publier** :

   ```json
   {
     "rules": {
       "planning-locuteur-2027": { ".read": true, ".write": true }
     }
   }
   ```

5. Onglet **Données** : copier l'adresse affichée en haut (elle ressemble à
   `https://planning-locuteur-default-rtdb.europe-west1.firebasedatabase.app`).
6. Sur GitHub, ouvrir le fichier [`js/config.js`](js/config.js), cliquer sur le crayon ✏️ et coller l'adresse entre les guillemets de `firebaseUrl`, puis **Commit changes**.

Après une minute, rechargez le site : la pastille en haut à droite affiche **Synchronisé**.
Les modifications de chacun apparaissent alors en direct chez tout le monde.

> ⚠️ Toute personne qui a le lien du site peut modifier le planning : ne le partagez qu'avec l'équipe.

## Notifications : comment ça marche

Le « veilleur » ([`veilleur/coeur.mjs`](veilleur/coeur.mjs)) compare la base avec ce qu'il a vu la fois précédente (noté sous `notif` dans la base), puis envoie les notifications aux appareils abonnés (`abonnements`). La personne qui a libéré le créneau n'est pas prévenue. Il est lancé de deux façons :

- **tout de suite** : dès qu'un créneau change, le site appelle la fonction Netlify ([`netlify/functions/veilleur.mjs`](netlify/functions/veilleur.mjs)), dont l'adresse est `veilleurUrl` dans `js/config.js` ; la notification part en quelques secondes ;
- **en filet de sécurité** : toutes les 10 minutes environ par GitHub Actions ([`.github/workflows/notifications.yml`](.github/workflows/notifications.yml)).

Un verrou dans la base (`notif/verrou`) empêche deux passages simultanés : jamais de doublon.

À faire une seule fois : dans le dépôt GitHub, **Settings → Secrets and variables → Actions → New repository secret**, nom `VAPID_PRIVATE_KEY`, valeur = la clé privée qui va avec la clé publique `vapidPublicKey` de `js/config.js`. Pour vérifier : onglet **Actions** → « Notifications créneaux libres » → **Run workflow**.

Pour l'envoi immédiat (Netlify, gratuit) : importer ce dépôt dans Netlify (Add new site → Import an existing project → GitHub → planning-locuteur, sans rien changer aux réglages de construction), ajouter la variable d'environnement `VAPID_PRIVATE_KEY` (même valeur que le secret GitHub), relancer un déploiement, puis indiquer l'adresse `https://<nom-du-site>.netlify.app/veilleur` dans `veilleurUrl` (`js/config.js`). Le site de l'équipe reste sur GitHub Pages.

## L'année prochaine

- Changer les dates et les jours fériés dans l'onglet **Calendrier et paramètres** du site, ou
- partir d'un planning vierge en changeant `espace` dans `js/config.js` (par exemple `planning-locuteur-2028`)
  et en mettant ce même nom dans les règles Firebase (étape 4).

La liste des classes, leurs couleurs et la grille horaire se trouvent dans `js/data.js`.

## Présentation

Le site reprend la charte graphique de *La classe de maîtresse Coco* : `css/coco.css` (couleurs, polices, cadres),
et la police des titres KG Red Hands (`fonts/`).
L'avatar de Teva, notre locuteur, est dans `img/`.
La mise en page propre au planning est dans `css/style.css`.
