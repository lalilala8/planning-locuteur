// Passage immédiat du veilleur, appelé par le site dès qu'un créneau change.
// Adresse : https://<site>.netlify.app/veilleur
// Sans danger si on l'appelle « pour rien » : il ne prévient que des créneaux vraiment libérés, et jamais deux fois.
import { veiller } from "../../veilleur/coeur.mjs";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };

export default async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  try {
    const r = await veiller({ source: "Netlify" });
    r.cle = process.env.VAPID_PRIVATE_KEY ? "clé secrète présente" : "clé secrète MANQUANTE (VAPID_PRIVATE_KEY)";
    return new Response(JSON.stringify(r), { headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ ok: false, message: String(e.message || e) }), { status: 500, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
  }
};

export const config = { path: "/veilleur" };
