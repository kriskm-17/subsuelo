// Types et outils partagés entre le serveur et la page.

export type Locale = "es" | "fr" | "en";
export const LOCALES: Locale[] = ["es", "fr", "en"];

export type Mode = "new" | "again" | "deeper" | "pile" | "more-like";

export interface Track {
  title: string;
  artist: string;
  year: string;
  country: string;
  genre: string;
  depth: number;
  why: string;
  bridge: string;
  // Ajoutés par le serveur après vérification
  verified?: boolean;
  source?: "deezer" | "itunes" | "musicbrainz" | "discogs"; // catalogue qui l'a confirmée
  depthMeasured?: boolean; // true : profondeur calculée ; false : estimée
  preview?: string;
  link?: string;
  album?: string;
  listeners?: number; // combien de personnes l'ont gardé
}

export interface Anchor {
  title: string;
  artist: string;
}

// Ce que la page envoie à /api/excavar. Le reste (votes, semilles, déjà vus) le serveur
// le lit lui-même dans la base : il ne fait pas confiance au navigateur pour ça.
export interface DigRequest {
  mode: Mode;
  depth: number;
  request: string;
  locale: Locale;
  anchor?: Anchor | null;
}

// Lignes que le serveur renvoie, une par ligne (NDJSON)
export type DigEvent =
  | { type: "track"; track: Track }
  | { type: "error"; code: string; message: string }
  | { type: "done"; kept: number; dropped: number; repeated: number; disliked: number; shallow: number; rounds: number };

export const keyOf = (t: { artist: string; title: string }) => `${t.artist} – ${t.title}`;

// Clé normalisée : sans accents, sans majuscules, sans signes. Sert à repérer les doublons
// même quand le modèle écrit « Amanecé » une fois et « Amanece » la suivante.
export function norm(s: string): string {
  return String(s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export const trackKey = (t: { artist: string; title: string }) => norm(keyOf(t)).slice(0, 420);
