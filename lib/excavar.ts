// Cœur de POST /api/excavar, séparé de la route pour pouvoir le tester sans base ni moteurs réels.
//
// Étapes : identifier la personne → vérifier son quota → lire son profil dans la base →
// demander les chansons à la cascade de moteurs → vérifier chacune (catalogue maison, puis
// Deezer, Apple, MusicBrainz, Discogs) → mesurer sa profondeur → écarter celles que la
// communauté rejette → les renvoyer une par une → compléter si la caisse est maigre.
import { buildPrompt, cleanRequest, makeLineParser, TRACKS_KEPT } from "./motor.ts";
import { lookupTrack, measureDepth, thresholdsFromEnv, type Lookup } from "./catalog.ts";
import { EngineError, enginesFromEnv, streamEngine } from "./engines.ts";
import { type DigEvent, type Track, keyOf, norm, trackKey } from "./tracks.ts";
import { rowToHit, type Store } from "./store.ts";

const MIN_KEPT = 6; // en dessous, une deuxième tournée complète la caisse
const FOUND_TTL = 60 * 86400_000; // une chanson trouvée reste valable 60 jours
const MISSING_TTL = 14 * 86400_000; // une chanson introuvable n'est pas recherchée pendant 14 jours

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface Deps {
  user: { id: string; isAnonymous: boolean } | null;
  store: Store;
  env: Record<string, string | undefined>;
  fetch?: FetchLike;
}

const json = (status: number, code: string, message: string) =>
  new Response(JSON.stringify({ code, message }), { status, headers: { "content-type": "application/json; charset=utf-8" } });

// Limite simultanée pour ne pas saturer Deezer
function limiter(n: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>((r) => queue.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

export async function excavar(request: Request, deps: Deps): Promise<Response> {
  const { user, store, env } = deps;
  const fetchImpl = deps.fetch ?? (fetch as FetchLike);

  const engines = enginesFromEnv(env);
  if (!engines.length) return json(500, "config", "aucun moteur configuré");
  if (!user) return json(401, "auth", "");

  let input;
  try {
    input = cleanRequest(await request.json());
  } catch {
    return json(400, "bad", "");
  }

  // Quota : par heure et par jour, plus serré pour les visiteurs anonymes.
  const perHour = Number(user.isAnonymous ? env.SUBSUELO_ANONYME_HEURE : env.SUBSUELO_COMPTE_HEURE) || (user.isAnonymous ? 6 : 30);
  const perDay = Number(user.isAnonymous ? env.SUBSUELO_ANONYME_JOUR : env.SUBSUELO_COMPTE_JOUR) || (user.isAnonymous ? 12 : 120);
  try {
    const now = Date.now();
    const [hour, day] = await Promise.all([
      store.countSince(user.id, new Date(now - 3600_000).toISOString()),
      store.countSince(user.id, new Date(now - 86400_000).toISOString()),
    ]);
    if (day >= perDay) return json(429, user.isAnonymous ? "quota-anon" : "quota-day", "");
    if (hour >= perHour) return json(429, user.isAnonymous ? "quota-anon" : "quota-hour", "");
  } catch {
    return json(503, "db", "");
  }

  const profile = await store.loadProfile(user.id).catch(() => null);
  if (!profile) return json(503, "db", "");
  if (input.mode !== "more-like" && !input.request && !profile.seeds.length && !profile.liked.length) {
    return json(400, "empty", "");
  }

  const logId = await store
    .logStart({ user_id: user.id, mode: input.mode, depth: input.depth, locale: input.locale, model: "cascade" })
    .catch(() => null);
  if (logId === null) return json(503, "db", "");

  // Tout ce qui est déjà vu ou voté est écarté ici, même si le modèle insiste.
  const exclude = new Set<string>(profile.shown);
  [...profile.liked, ...profile.disliked].forEach((k) => {
    const [artist, ...rest] = k.split(" – ");
    exclude.add(trackKey({ artist, title: rest.join(" – ") }));
  });
  if (input.anchor) exclude.add(trackKey(input.anchor));
  const strict = env.SUBSUELO_VERIFICATION !== "souple";
  const thresholds = thresholdsFromEnv(env);
  const enc = new TextEncoder();

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (e: DigEvent) => {
        try {
          controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
        } catch {}
      };
      const stats = { kept: 0, dropped: 0, repeated: 0, disliked: 0, shallow: 0, rounds: 0 };
      const usage = { input_tokens: 0, output_tokens: 0 };
      const seen = new Set<string>(); // chansons déjà traitées dans cette caisse
      const proposed: string[] = []; // pour la deuxième tournée : « ne repropose pas ça »
      const artists = new Set<string>(); // un seul disque par artiste
      const emitted: string[] = [];
      const tasks: Promise<void>[] = [];
      const limit = limiter(4);

      // Trouve la chanson : d'abord dans notre catalogue vérifié, sinon dans la cascade de catalogues.
      const lookup = async (track: Track, k: string): Promise<Lookup> => {
        const cached = await store.catalogGet(k).catch(() => null);
        if (cached) {
          const age = Date.now() - new Date(cached.checked_at ?? 0).getTime();
          if (cached.found && age < FOUND_TTL) return { status: "found", hit: rowToHit(cached) };
          if (!cached.found && age < MISSING_TTL) return { status: "missing" };
        }
        const res = await lookupTrack(track, { fetchImpl, signal: request.signal, env });
        if (res.status === "found") {
          const d = measureDepth(res.hit, track.depth, thresholds);
          await store
            .catalogPut({
              track_key: k, found: true, title: track.title, artist: track.artist, album: res.hit.album,
              year: res.hit.year || track.year, source: res.hit.source, preview: res.hit.preview, link: res.hit.link,
              popularity: res.hit.popularity, depth: d.depth, depth_measured: d.measured,
            })
            .catch(() => {});
        } else if (res.status === "missing") {
          await store.catalogPut({ track_key: k, found: false, title: track.title, artist: track.artist }).catch(() => {});
        }
        return res;
      };

      const handle = (track: Track) => {
        const k = trackKey(track);
        const a = norm(track.artist);
        if (exclude.has(k) || seen.has(k) || artists.has(a)) {
          stats.repeated++;
          return;
        }
        seen.add(k);
        artists.add(a);
        proposed.push(keyOf(track));
        const release = () => {
          artists.delete(a); // l'artiste redevient disponible si ce disque tombe
        };
        tasks.push(
          limit(async () => {
            if (stats.kept >= TRACKS_KEPT) return release();
            let res: Lookup;
            try {
              res = await lookup(track, k);
            } catch {
              res = { status: "unknown" };
            }
            let out: Track;
            if (res.status === "found") {
              const d = measureDepth(res.hit, track.depth, thresholds);
              // Trop connu pour la caisse demandée : la promesse de profondeur, c'est du sérieux
              if (d.measured && d.depth < input.depth - 1) {
                stats.shallow++;
                return release();
              }
              out = {
                ...track,
                year: track.year || res.hit.year,
                depth: d.depth,
                depthMeasured: d.measured,
                verified: true,
                source: res.hit.source,
                preview: res.hit.preview,
                link: res.hit.link,
                album: res.hit.album,
              };
            } else if (res.status === "unknown" && !strict) {
              out = { ...track, verified: false, depthMeasured: false };
            } else {
              stats.dropped++;
              return release();
            }
            // La communauté a tranché : un disque largement rendu ne ressort plus.
            const c = (await store.community([k]).catch(() => new Map())).get(k);
            if (c && c.dislikes >= 4 && c.dislikes > 3 * c.likes) {
              stats.disliked++;
              return release();
            }
            if (stats.kept >= TRACKS_KEPT) return release();
            stats.kept++;
            emitted.push(k);
            send({ type: "track", track: { ...out, listeners: c?.listeners ?? 0 } });
          })
        );
      };

      // Une tournée = la cascade de moteurs. On passe au suivant si un moteur refuse (quota,
      // clé, panne) ou ne propose rien de lisible. Dès qu'un moteur livre des chansons, on reste
      // avec lui pour ne pas mélanger deux listes.
      const round = async (prompt: string) => {
        stats.rounds++;
        let allExhausted = true;
        for (const engine of engines) {
          let parsed = 0;
          const u = { input_tokens: 0, output_tokens: 0 };
          const parser = makeLineParser((t) => {
            parsed++;
            handle(t);
          });
          try {
            for await (const chunk of streamEngine(engine, prompt, u, { fetchImpl, signal: request.signal })) parser.push(chunk);
            parser.end();
          } catch (err) {
            if (request.signal?.aborted) throw err;
            if (!(err instanceof EngineError) || err.kind !== "exhausted") allExhausted = false;
            parser.end();
            if (parsed > 0) return { served: engine.label, partial: true, allExhausted };
            continue;
          } finally {
            usage.input_tokens += u.input_tokens;
            usage.output_tokens += u.output_tokens;
          }
          if (parsed > 0) return { served: engine.label, partial: false, allExhausted };
          allExhausted = false;
        }
        return { served: "", partial: false, allExhausted };
      };

      let served = "";
      try {
        const first = await round(buildPrompt(input, profile));
        served = first.served;
        await Promise.all(tasks);
        // Caisse trop maigre (doublons, inventions, trop connus) : une seule deuxième tournée.
        if (served && stats.kept < MIN_KEPT && !request.signal?.aborted) {
          const second = await round(buildPrompt(input, profile, proposed.slice(-40)));
          if (second.served && second.served !== served) served = `${served}+${second.served}`;
          await Promise.all(tasks);
        }
        if (!served) send({ type: "error", code: first.allExhausted ? "exhausted" : "engine", message: "" });
        else if (first.partial && !stats.kept) send({ type: "error", code: "engine", message: "partial" });
        send({ type: "done", ...stats });
      } catch {
        if (!request.signal?.aborted) send({ type: "error", code: "network", message: "" });
      } finally {
        await Promise.all([
          store.markShown(user.id, emitted).catch(() => {}),
          store.logEnd(logId, { model: served || "aucun", ...usage, kept: stats.kept, dropped: stats.dropped }).catch(() => {}),
        ]);
        try {
          controller.close();
        } catch {}
      }
    },
  });

  return new Response(body, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" },
  });
}
