// Vérification contre le catalogue de Deezer : confirme que la chanson existe avec cet
// artiste, et récupère l'extrait de 30 secondes et le lien officiel. Aucune clé requise.
import { norm, type Track } from "./tracks.ts";

const API = "https://api.deezer.com/search";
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

interface DeezerItem {
  id: number;
  title: string;
  preview?: string;
  link?: string;
  artist?: { name?: string };
  album?: { title?: string };
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function search(q: string, fetchImpl: FetchLike, signal?: AbortSignal): Promise<DeezerItem[]> {
  const res = await fetchImpl(`${API}?q=${encodeURIComponent(q)}&limit=10`, { signal });
  if (!res.ok) throw new Error(`Deezer ${res.status}`);
  const data = (await res.json()) as { data?: DeezerItem[]; error?: { message?: string; type?: string } };
  // Deezer renvoie ses erreurs (quota, etc.) avec un statut 200 et un objet « error »
  if (data?.error) throw new Error(`Deezer: ${data.error.message || data.error.type || "error"}`);
  return Array.isArray(data?.data) ? data.data : [];
}

export interface Verified {
  verified: true;
  preview: string;
  link: string;
  album: string;
}

/**
 * - renvoie les infos si la chanson existe avec cet artiste,
 * - renvoie null si Deezer a bien répondu mais que la chanson n'y est pas,
 * - lance une erreur si Deezer n'a pas pu être consulté.
 */
export async function verifyTrack(
  track: Pick<Track, "title" | "artist">,
  { fetchImpl = fetch as FetchLike, signal }: { fetchImpl?: FetchLike; signal?: AbortSignal } = {}
): Promise<Verified | null> {
  const queries = [`artist:"${track.artist}" track:"${track.title}"`, `${track.artist} ${track.title}`];
  for (const q of queries) {
    const items = await search(q, fetchImpl, signal);
    const hit = items.find((it) => titleMatches(track.title, it.title) && artistMatches(track.artist, it.artist?.name ?? ""));
    if (hit) {
      return {
        verified: true,
        preview: typeof hit.preview === "string" && /^https:\/\/[a-z0-9.-]+\.dzcdn\.net\//.test(hit.preview) ? hit.preview : "",
        link: typeof hit.link === "string" && /^https:\/\/www\.deezer\.com\//.test(hit.link) ? hit.link : "",
        album: hit.album?.title ?? "",
      };
    }
  }
  return null;
}
