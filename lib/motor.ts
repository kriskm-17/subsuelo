// Le moteur : nettoie ce qui arrive, construit l'instruction pour Claude et lit sa réponse.
// Tout ceci tourne côté serveur ; la page ne voit jamais l'instruction.
import { LOCALES, type Anchor, type DigRequest, type Locale, type Mode, type Track, keyOf } from "./tracks.ts";

const MODES = new Set<Mode>(["new", "again", "deeper", "pile", "more-like"]);

const LEVELS = [
  ["Superficie", "lo que ya suena en la radio y en las playlists editoriales"],
  ["Escena", "conocido dentro de su país o su género, poco fuera"],
  ["Culto", "venerado por los fans del género, desconocido para el resto"],
  ["Subterráneo", "artistas pequeños, sellos independientes, ediciones raras"],
  ["Hallazgo", "lo más escondido cuya existencia se pueda verificar"],
];

const LANGUAGE: Record<Locale, string> = {
  es: "español latinoamericano, con voseo cálido de disquero",
  fr: "francés, natural y cercano, como un disquero de Montreal",
  en: "inglés, natural y cercano, como un disquero de barrio",
};

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function cleanRequest(body: unknown): DigRequest {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const a = b.anchor as Record<string, unknown> | null | undefined;
  const anchor: Anchor | null =
    a && typeof a === "object" && str(a.title, 200) && str(a.artist, 200)
      ? { title: str(a.title, 200), artist: str(a.artist, 200) }
      : null;
  const mode = MODES.has(b.mode as Mode) ? (b.mode as Mode) : "new";
  return {
    mode: mode === "more-like" && !anchor ? "new" : mode,
    depth: Math.min(5, Math.max(1, Math.round(Number(b.depth)) || 4)),
    request: str(b.request, 500),
    locale: LOCALES.includes(b.locale as Locale) ? (b.locale as Locale) : "es",
    anchor,
  };
}

// Ce que le serveur a lu dans la base pour cette personne
export interface Profile {
  seeds: string[];
  liked: string[];
  disliked: string[];
  skipped: string[];
  shown: string[];
  kindred: { title: string; artist: string; listeners: number }[];
}

export const TRACKS_ASKED = 10; // on en demande 10 pour en garder ~8 après vérification
export const TRACKS_KEPT = 8;

// alsoAvoid : pour la deuxième tournée, les chansons déjà proposées dans cette même caisse.
export function buildPrompt(r: DigRequest, p: Profile, alsoAvoid: string[] = []): string {
  const lvl = LEVELS[r.depth - 1];
  const extra =
    r.mode === "deeper"
      ? "\nEl usuario bajó una caja: priorizá rarezas sin bajar la calidad."
      : r.mode === "pile"
      ? "\nEl usuario pidió MÁS COMO SU PILA: guiate sobre todo por lo que se llevó."
      : r.mode === "more-like" && r.anchor
      ? `\nEl usuario pidió MÁS COMO: ${keyOf(r.anchor)}. Esa canción manda en esta tanda; el pedido y el perfil solo afinan.`
      : "";
  const list = (xs: string[]) => xs.join("; ") || "(nada)";
  const kindred = p.kindred.length
    ? p.kindred.map((k) => `${k.artist} – ${k.title} (${k.listeners})`).join("; ")
    : "(todavía no hay datos)";
  return `Sos el disquero de Subsuelo, un recomendador musical especializado en descubrimiento de nicho.

PEDIDO DEL USUARIO: ${r.request || "(sin texto; guiate por semillas y perfil)"}
CANCIONES SEMILLA: ${list(p.seeds)}
SE LLEVÓ (le gustaron): ${list(p.liked)}
DEVOLVIÓ (no le gustaron): ${list(p.disliked)}
PASÓ DE LARGO sin votar (señal negativa débil): ${list(p.skipped)}
OYENTES CON GUSTOS PARECIDOS TAMBIÉN SE LLEVARON (cuántos, entre paréntesis): ${kindred}
YA MOSTRADAS (no repetir): ${list(p.shown.slice(0, 80))}${alsoAvoid.length ? `\nYA PROPUESTAS EN ESTA CAJA (no repetir; buscá otras distintas, que estas no se pudieron usar o ya salieron): ${alsoAvoid.join("; ")}` : ""}
PROFUNDIDAD: caja ${r.depth} de 5 (${lvl[0]}: ${lvl[1]})${extra}

Cómo razonar:
1. Inferí qué rasgos concretos comparten las semillas y lo que se llevó (instrumentación, tempo, textura, época, escena, producción, emoción), y qué rasgos explican lo que devolvió.
2. Combiná esos rasgos con el pedido. El pedido manda sobre el perfil cuando choquen.
3. Lo que se llevaron oyentes parecidos es una pista valiosa, no una orden: usalo si encaja con el pedido, y podés recomendar esas canciones directamente.
4. Elegí ${TRACKS_ASKED} canciones de ${TRACKS_ASKED} artistas distintos (nunca dos del mismo artista), cerca de la caja pedida (nada por debajo de la caja ${Math.max(1, r.depth - 1)}). Evitá los hits obvios del género. Variá países y décadas cuando tenga sentido.
5. Recomendá solo canciones reales cuya existencia y autoría conozcas con seguridad. Escribí título y artista exactamente como figuran en los lanzamientos oficiales, porque cada canción se verifica contra un catálogo. Si dudás de un título exacto, elegí otra. Nunca inventes. Si no sabés el año con certeza, dejá "year" vacío.
6. Ordená las canciones para que la primera enganche y haya contraste entre discos seguidos.

Idioma: escribí "why", "bridge", "genre" y "country" en ${LANGUAGE[r.locale]}. Título y artista van como en el lanzamiento original.

Formato: exactamente ${TRACKS_ASKED} líneas, cada una UN objeto JSON completo, sin texto antes ni después, sin array y sin bloque de código:
{"title":"…","artist":"…","year":"1973","country":"…","genre":"subgénero preciso","depth":4,"why":"1-2 frases concretas sobre cómo suena y por qué encaja, dichas como un disquero que te pasa el disco","bridge":"qué semilla, disco de la pila o parte del pedido la conecta, en minúscula y una frase corta"}`;
}

// Une ligne de texte → une chanson, ou null.
export function parseTrack(line: string): Track | null {
  const l = String(line).trim().replace(/^[\[,]+|[\],]+$/g, "").trim();
  if (!l.startsWith("{")) return null;
  try {
    const o = JSON.parse(l);
    if (!o || typeof o.title !== "string" || typeof o.artist !== "string" || !o.title.trim() || !o.artist.trim()) return null;
    return {
      title: str(o.title, 200),
      artist: str(o.artist, 200),
      year: /^\d{4}$/.test(String(o.year ?? "").trim()) ? String(o.year).trim() : "",
      country: str(o.country, 60),
      genre: str(o.genre, 80),
      depth: Math.min(5, Math.max(1, Math.round(Number(o.depth)) || 3)),
      why: str(o.why, 500),
      bridge: str(o.bridge, 200),
    };
  } catch {
    return null;
  }
}

// Reçoit le texte par morceaux et livre chaque chanson dès que sa ligne est complète.
// Si rien n'est sorti ligne par ligne, récupère à la fin les objets JSON épars.
export function makeLineParser(onTrack: (t: Track) => void) {
  let pending = "";
  let full = "";
  let count = 0;
  const emit = (t: Track | null) => {
    if (t) {
      count++;
      onTrack(t);
    }
  };
  return {
    push(chunk: string) {
      full += chunk;
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      lines.forEach((l) => emit(parseTrack(l)));
    },
    end() {
      emit(parseTrack(pending));
      if (!count) (full.match(/\{[^{}]*\}/g) || []).forEach((s) => emit(parseTrack(s)));
    },
  };
}
