/*
 * CONFIGURATION DU PARTAGE
 *
 * Pour que toute l'équipe voie et remplisse le MÊME planning, collez ici
 * l'adresse de votre base Firebase Realtime Database (voir le README, ~10 min).
 *
 * Tant que firebaseUrl est vide, le site fonctionne en « mode local » :
 * les modifications restent uniquement dans le navigateur de la personne.
 */
window.PLANNING_CONFIG = {
  // Exemple : "https://planning-locuteur-default-rtdb.europe-west1.firebasedatabase.app"
  firebaseUrl: "https://planning-locuteur-default-rtdb.europe-west1.firebasedatabase.app",

  // Nom de l'espace dans la base (changez-le pour repartir d'un planning vierge, ex. l'an prochain)
  espace: "planning-locuteur-2027",

  // Clé publique des notifications (la clé privée correspondante est un secret GitHub : VAPID_PRIVATE_KEY)
  // Adresse de la fonction Netlify qui envoie les notifications tout de suite (sinon : toutes les 10 min via GitHub)
  veilleurUrl: "https://planning-locuteur.netlify.app/veilleur",

  vapidPublicKey: "BPhzvJBHx8son_mmxPVhd70XVjzMUFoEQU7tKJcyRk9aqbhpFWZWWt3r7Zgi0kji8R2B62RKvccAYhypNM4TMdM",
};
