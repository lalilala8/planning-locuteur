// Passage du veilleur lancé par GitHub Actions (filet de sécurité, toutes les 10 minutes environ)
import { veiller } from "./coeur.mjs";

veiller({ source: "GitHub" })
  .then((r) => console.log(r.message))
  .catch((e) => { console.error(e); process.exit(1); });
