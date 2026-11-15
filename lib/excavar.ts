// Cœur de POST /api/excavar, séparé de la route pour pouvoir le tester sans base ni moteurs réels.
//
// Étapes : identifier la personne → vérifier son quota → lire son profil dans la base →
// demander les chansons à la cascade de moteurs → vérifier chacune dans Deezer → écarter
// celles que la communauté rejette → les renvoyer une par une → noter le bilan.
import { buildPrompt, cleanRequest, makeLineParser, TRACKS_KEPT } from "./motor.ts";
import { verifyTrack } from "./deezer.ts";
import { EngineError, enginesFromEnv, streamEngine } from "./engines.ts";
import { type DigEvent, type Track, trackKey } from "./tracks.ts";
import type { Store } from "./store.ts";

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
  const enc = new TextEncoder();

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (e: DigEvent) => {
        try {
          controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
        } catch {}
      };
      const stats = { kept: 0, dropped: 0, repeated: 0, disliked: 0 };
      const usage = { input_tokens: 0, output_tokens: 0 };
      const seen = new Set<string>();
      const emitted: string[] = [];
      const tasks: Promise<void>[] = [];
      const limit = limiter(4);

      const handle = (track: Track) => {
        const k = trackKey(track);
        if (exclude.has(k) || seen.has(k)) {
          stats.repeated++;
          return;
        }
        seen.add(k);
        tasks.push(
          limit(async () => {
            if (stats.kept >= TRACKS_KEPT) return;
            let v;
            try {
              v = await verifyTrack(track, { fetchImpl, signal: request.signal });
            } catch {
              if (strict) {
                stats.dropped++;
                return;
              }
              v = { verified: false as const };
            }
            if (!v) {
              stats.dropped++;
              return;
            }
            // La communauté a tranché : un disque largement rendu ne ressort plus.
            const c = (await store.community([k]).catch(() => new Map())).get(k);
            if (c && c.dislikes >= 4 && c.dislikes > 3 * c.likes) {
              stats.disliked++;
              return;
            }
            if (stats.kept >= TRACKS_KEPT) return;
            stats.kept++;
            emitted.push(k);
            send({ type: "track", track: { ...track, ...v, listeners: c?.likes ?? 0 } });
          })
        );
      };

      // La cascade : on essaie chaque moteur dans l'ordre. On passe au suivant si celui-ci
      // refuse (quota, clé, panne) ou ne propose aucune chanson lisible. Une fois qu'un moteur
      // a commencé à livrer des chansons, on reste avec lui pour ne pas mélanger deux listes.
      const prompt = buildPrompt(input, profile);
      let served = "";
      let allExhausted = true;
      try {
        for (const engine of engines) {
          let parsed = 0;
          const parser = makeLineParser((t) => {
            parsed++;
            handle(t);
          });
          try {
            for await (const chunk of streamEngine(engine, prompt, usage, { fetchImpl, signal: request.signal })) parser.push(chunk);
            parser.end();
          } catch (err) {
            if (request.signal?.aborted) throw err;
            if (!(err instanceof EngineError) || err.kind !== "exhausted") allExhausted = false;
            parser.end();
            if (parsed > 0) {
              // Coupé en route : on garde ce qui est sorti
              served = engine.label;
              send({ type: "error", code: "engine", message: "partial" });
              break;
            }
            continue;
          }
          if (parsed > 0) {
            served = engine.label;
            break;
          }
          allExhausted = false; // a répondu, mais rien de lisible : on essaie le suivant
        }
        await Promise.all(tasks);
        if (!served) send({ type: "error", code: allExhausted ? "exhausted" : "engine", message: "" });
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
