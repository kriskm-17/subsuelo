// Comparaison souple des titres et des artistes, partagée par tous les catalogues
// (Deezer, Apple, MusicBrainz, Discogs) : voir lib/catalog.ts.
import { norm } from "./tracks.ts";

const STOP = new Set(["los", "las", "the", "and", "del", "les", "des", "y", "et", "de", "la", "le", "el"]);

// Retire versions et ajouts : « (Remastered 2011) », « - Live », « [Edit] ».
const baseTitle = (t: string) => norm(String(t).replace(/\s*[\(\[].*?[\)\]]/g, "").split(" - ")[0]);

export function titleMatches(wanted: string, found: string): boolean {
  const a = baseTitle(wanted);
  const b = baseTitle(found);
  if (!a || !b) return false;
  if (a === b) return true;
  // Un titre qui commence comme l'autre ne compte que s'il en couvre l'essentiel :
  // « Amor » ne doit pas valider « Amor de mis amores ».
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return long.startsWith(short) && short.length >= 4 && short.length >= long.length * 0.6;
}

export function artistMatches(wanted: string, found: string): boolean {
  const a = norm(wanted);
  const b = norm(found);
  if (!a || !b) return false;
  if (a === b || (a.length >= 4 && b.includes(a)) || (b.length >= 4 && a.includes(b))) return true;
  // « Los Mirlos » contre « Mirlos » : toutes les mots importants en commun
  const words = (s: string) => s.split(" ").filter((w) => w.length > 2 && !STOP.has(w));
  const wa = words(a);
  const wb = new Set(words(b));
  return wa.length > 0 && wa.every((w) => wb.has(w));
}
