// La cascade de catalogues : vérifier qu'une chanson existe, et trouver son extrait.
//
//   Deezer      → extrait 30 s + popularité (sert à mesurer la profondeur)
//   Apple       → extrait 30 s (doit s'afficher à côté du badge Apple Music)
//   MusicBrainz → pas d'extrait, mais très fort sur les raretés
//   Discogs     → pas d'extrait, fort sur les vinyles (seulement si DISCOGS_TOKEN existe)
//
// Une chanson absente de Deezer et d'Apple mais présente dans MusicBrainz ou Discogs existe
// bel et bien : c'est souvent une vraie trouvaille, qui n'est simplement pas en streaming.
import { artistMatches, titleMatches } from "./deezer.ts";
import { type Track } from "./tracks.ts";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type Env = Record<string, string | undefined>;

export type Source = "deezer" | "itunes" | "musicbrainz" | "discogs";

export interface CatalogHit {
  source: Source;
  album: string;
  year: string;
  preview: string;
  link: string;
  popularity: number | null; // « rank » de Deezer
}

// found : trouvée ; missing : tous les catalogues ont répondu « non » ; unknown : au moins
// un catalogue n'a pas pu être consulté et aucun ne l'a trouvée.
export type Lookup = { status: "found"; hit: CatalogHit } | { status: "missing" } | { status: "unknown" };

const USER_AGENT = "Subsuelo/1.0 (+https://github.com/kriskm-17/subsuelo)";

// MusicBrainz exige au plus 1 requête par seconde, Apple environ 20 par minute, Discogs 60.
// On espace les appels de chaque catalogue au sein d'une même instance du serveur.
const gates = new Map<string, Promise<void>>();
let pace = 1;
/** Pour les tests : 0 supprime les pauses entre appels. */
export function setCatalogPacing(factor: number) {
  pace = factor;
}
function spaced(host: string, gapMs: number): Promise<void> {
  const prev = gates.get(host) ?? Promise.resolve();
  const next = prev.then(() => new Promise<void>((r) => setTimeout(r, gapMs * pace)));
  gates.set(host, next.catch(() => {}));
  return prev;
}

async function getJson(url: string, fetchImpl: FetchLike, signal?: AbortSignal, headers: Record<string, string> = {}) {
  const res = await fetchImpl(url, { signal, headers: { "user-agent": USER_AGENT, accept: "application/json", ...headers } });
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  return res.json() as Promise<any>;
}

const yearOf = (s: unknown) => {
  const m = String(s ?? "").match(/^(\d{4})/);
  return m ? m[1] : "";
};

// ─────────────── Deezer ───────────────
async function deezer(t: Pick<Track, "title" | "artist">, f: FetchLike, signal?: AbortSignal): Promise<CatalogHit | null> {
  for (const q of [`artist:"${t.artist}" track:"${t.title}"`, `${t.artist} ${t.title}`]) {
    const data = await getJson(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=10`, f, signal);
    // Deezer renvoie ses erreurs (quota…) avec un statut 200 et un objet « error »
    if (data?.error) throw new Error(`deezer ${data.error.type ?? "error"}`);
    const hit = (data?.data ?? []).find((it: any) => titleMatches(t.title, it.title) && artistMatches(t.artist, it.artist?.name ?? ""));
    if (hit) {
      return {
        source: "deezer",
        album: hit.album?.title ?? "",
        year: "",
        preview: /^https:\/\/[a-z0-9.-]+\.dzcdn\.net\//.test(hit.preview ?? "") ? hit.preview : "",
        link: /^https:\/\/www\.deezer\.com\//.test(hit.link ?? "") ? hit.link : "",
        popularity: Number.isFinite(Number(hit.rank)) ? Number(hit.rank) : null,
      };
    }
  }
  return null;
}

// ─────────────── Apple (iTunes Search) ───────────────
async function itunes(t: Pick<Track, "title" | "artist">, f: FetchLike, signal?: AbortSignal): Promise<CatalogHit | null> {
  await spaced("itunes", 3000);
  const term = encodeURIComponent(`${t.artist} ${t.title}`);
  const data = await getJson(`https://itunes.apple.com/search?term=${term}&media=music&entity=song&limit=10`, f, signal);
  const hit = (data?.results ?? []).find((it: any) => titleMatches(t.title, it.trackName ?? "") && artistMatches(t.artist, it.artistName ?? ""));
  if (!hit) return null;
  return {
    source: "itunes",
    album: hit.collectionName ?? "",
    year: yearOf(hit.releaseDate),
    preview: /^https:\/\/[a-z0-9.-]+\.apple\.com\//.test(hit.previewUrl ?? "") ? hit.previewUrl : "",
    link: /^https:\/\/(music|itunes)\.apple\.com\//.test(hit.trackViewUrl ?? "") ? hit.trackViewUrl : "",
    popularity: null,
  };
}

// ─────────────── MusicBrainz ───────────────
const lucene = (s: string) => s.replace(/([+\-&|!(){}\[\]^"~*?:\\/])/g, "\\$1");
async function musicbrainz(t: Pick<Track, "title" | "artist">, f: FetchLike, signal?: AbortSignal): Promise<CatalogHit | null> {
  await spaced("musicbrainz", 1100);
  const q = encodeURIComponent(`recording:"${lucene(t.title)}" AND artist:"${lucene(t.artist)}"`);
  const data = await getJson(`https://musicbrainz.org/ws/2/recording?query=${q}&fmt=json&limit=10`, f, signal);
  const hit = (data?.recordings ?? []).find((r: any) => {
    const credit = (r["artist-credit"] ?? []).map((c: any) => c.name ?? c.artist?.name ?? "").join(" ");
    return titleMatches(t.title, r.title ?? "") && artistMatches(t.artist, credit);
  });
  if (!hit) return null;
  return {
    source: "musicbrainz",
    album: hit.releases?.[0]?.title ?? "",
    year: yearOf(hit["first-release-date"]),
    preview: "",
    link: /^[0-9a-f-]{36}$/.test(hit.id ?? "") ? `https://musicbrainz.org/recording/${hit.id}` : "",
    popularity: null,
  };
}

// ─────────────── Discogs ───────────────
async function discogs(t: Pick<Track, "title" | "artist">, f: FetchLike, token: string, signal?: AbortSignal): Promise<CatalogHit | null> {
  await spaced("discogs", 1100);
  const qs = `artist=${encodeURIComponent(t.artist)}&track=${encodeURIComponent(t.title)}&type=release&per_page=10`;
  const data = await getJson(`https://api.discogs.com/database/search?${qs}`, f, signal, { authorization: `Discogs token=${token}` });
  // Discogs filtre déjà par titre de piste ; on vérifie l'artiste dans « Artiste - Album »
  const hit = (data?.results ?? []).find((r: any) => artistMatches(t.artist, String(r.title ?? "").split(" - ")[0]));
  if (!hit) return null;
  const uri = typeof hit.uri === "string" && hit.uri.startsWith("/") ? hit.uri : "";
  return {
    source: "discogs",
    album: String(hit.title ?? "").split(" - ").slice(1).join(" - "),
    year: yearOf(hit.year),
    preview: "",
    link: uri ? `https://www.discogs.com${uri}` : "",
    popularity: null,
  };
}

/** Interroge les catalogues dans l'ordre et s'arrête au premier qui trouve la chanson. */
export async function lookupTrack(
  t: Pick<Track, "title" | "artist">,
  { fetchImpl = fetch as FetchLike, signal, env = {} }: { fetchImpl?: FetchLike; signal?: AbortSignal; env?: Env } = {}
): Promise<Lookup> {
  const steps: (() => Promise<CatalogHit | null>)[] = [
    () => deezer(t, fetchImpl, signal),
    () => itunes(t, fetchImpl, signal),
    () => musicbrainz(t, fetchImpl, signal),
  ];
  if (env.DISCOGS_TOKEN) steps.push(() => discogs(t, fetchImpl, env.DISCOGS_TOKEN!, signal));
  let failed = 0;
  for (const step of steps) {
    try {
      const hit = await step();
      if (hit) return { status: "found", hit };
    } catch (e) {
      if (signal?.aborted) throw e;
      failed++;
    }
  }
  return { status: failed ? "unknown" : "missing" };
}

// ─────────────── Profondeur mesurée ───────────────
// Seuils de popularité Deezer (« rank ») pour les caisses 1 à 4 ; en dessous : caisse 5.
// Valeurs de départ, à recalibrer avec les données réelles (voir le README).
export const DEFAULT_RANK_THRESHOLDS = [750_000, 550_000, 350_000, 150_000];

export function thresholdsFromEnv(env: Env): number[] {
  const parts = (env.SUBSUELO_SEUILS_RANG ?? "").split(",").map((s) => Number(s.trim()));
  return parts.length === 4 && parts.every((n) => Number.isFinite(n) && n >= 0) ? parts : DEFAULT_RANK_THRESHOLDS;
}

/**
 * La profondeur d'un disque :
 * - mesurée quand Deezer donne sa popularité ;
 * - au moins 4 quand la chanson n'existe que dans MusicBrainz ou Discogs (pas en streaming) ;
 * - sinon, l'estimation du modèle.
 */
export function measureDepth(hit: CatalogHit, modelDepth: number, thresholds = DEFAULT_RANK_THRESHOLDS): { depth: number; measured: boolean } {
  if (hit.source === "deezer" && hit.popularity !== null) {
    const i = thresholds.findIndex((t) => hit.popularity! >= t);
    return { depth: i === -1 ? 5 : i + 1, measured: true };
  }
  if (hit.source === "musicbrainz" || hit.source === "discogs") return { depth: Math.max(4, modelDepth), measured: false };
  return { depth: modelDepth, measured: false };
}
