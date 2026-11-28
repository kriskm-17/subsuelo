// Tests du moteur sans dépenser un centime : modèles, catalogues et base sont simulés.
// Lancer avec : npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { excavar, type Deps } from "../lib/excavar.ts";
import { makeLineParser, parseTrack, buildPrompt, cleanRequest } from "../lib/motor.ts";
import { artistMatches, titleMatches } from "../lib/deezer.ts";
import { measureDepth, setCatalogPacing } from "../lib/catalog.ts";
import { trackKey } from "../lib/tracks.ts";
import type { CatalogRow, Store } from "../lib/store.ts";

setCatalogPacing(0); // pas de pauses entre appels dans les tests

const T = (title: string, artist: string, depth = 4) => ({ title, artist, year: "", country: "Perú", genre: "g", depth, why: "w", bridge: "b" });
const proposals = [
  T("Colibria", "Nicola Cruz"),
  T("Canción Inventada", "Banda Fantasma"),
  T("Sonido Amazónico", "Los Mirlos"),
  T("Amanecé", "Herencia de Timbiquí"),
  T("Ya Vista", "Alguien"),
  T("Colibria", "Nicola Cruz"),
  T("Odiada", "Todos La Devuelven"),
];

// ─────────── Catalogues simulés ───────────
// Deezer : rank 200 000 → caisse 4 ; 400 000 → caisse 3 ; 100 000 → caisse 5 ; 900 000 → caisse 1
const DEEZER = [
  { title: "Colibria", artist: { name: "Nicola Cruz" }, rank: 200000, preview: "https://cdnt-preview.dzcdn.net/1.mp3", link: "https://www.deezer.com/track/1", album: { title: "Colibria" } },
  { title: "Sonido Amazonico (Remastered)", artist: { name: "Los Mirlos" }, rank: 400000, preview: "https://cdnt-preview.dzcdn.net/2.mp3", link: "https://www.deezer.com/track/2", album: { title: "Cumbia Amazónica" } },
  { title: "Amanecé", artist: { name: "Herencia De Timbiqui" }, rank: 100000, preview: "https://evil.example/3.mp3", link: "https://www.deezer.com/track/3", album: { title: "Amanecé" } },
  { title: "Odiada", artist: { name: "Todos La Devuelven" }, rank: 150000, preview: "", link: "", album: { title: "" } },
  { title: "Hit Enorme", artist: { name: "Estrella Pop" }, rank: 900000, preview: "", link: "", album: { title: "" } },
];
const ITUNES = [
  { trackName: "Solo En Apple", artistName: "Banda Apple", collectionName: "Álbum A", releaseDate: "1974-05-01T00:00:00Z", previewUrl: "https://audio-ssl.itunes.apple.com/a.m4a", trackViewUrl: "https://music.apple.com/us/album/a" },
];
const MB = [
  { id: "3f1c0a6e-2b9d-4c55-9d2e-7a1b2c3d4e5f", title: "Rareza En Vinilo", "artist-credit": [{ name: "Combo Perdido" }], "first-release-date": "1968", releases: [{ title: "Solo en vinilo" }] },
];
const DISCOGS = [{ title: "Sello Raro - Compilado", year: "1971", uri: "/release/123" }];

const ENGINE_HOSTS: Record<string, string> = {
  "api.groq.com": "groq",
  "generativelanguage.googleapis.com": "gemini",
  "openrouter.ai": "openrouter",
  "api.mistral.ai": "mistral",
  "api.anthropic.com": "claude",
};
type Behaviour = "ok" | "quota" | "down" | "garbage";

function sse(lines: string[], format: "openai" | "anthropic") {
  const text = lines.join("\n");
  const chunks = text.match(/[\s\S]{1,37}/g) ?? [];
  const body =
    format === "anthropic"
      ? `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 2100 } } })}\n\n` +
        chunks.map((c) => `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: c } })}\n\n`).join("") +
        `data: ${JSON.stringify({ type: "message_delta", usage: { output_tokens: 1180 } })}\n\n`
      : chunks.map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join("") +
        `data: ${JSON.stringify({ choices: [{ delta: {} }], usage: { prompt_tokens: 2100, completion_tokens: 1180 } })}\n\ndata: [DONE]\n\n`;
  const enc = new TextEncoder();
  const parts = body.match(/[\s\S]{1,90}/g) ?? [];
  return new Response(new ReadableStream({ start(c) { parts.forEach((p) => c.enqueue(enc.encode(p))); c.close(); } }));
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

interface Opts {
  engines?: Record<string, Behaviour>;
  // une liste de chansons par tournée ; la dernière se répète
  rounds?: ReturnType<typeof T>[][];
  catalogsDown?: boolean;
  cache?: Record<string, CatalogRow>;
}

function setup(over: Partial<Deps> = {}, opts: Opts = {}) {
  const log = {
    prompts: [] as string[],
    called: [] as string[],
    body: null as any,
    ended: null as any,
    shown: [] as string[],
    put: [] as CatalogRow[],
    catalogCalls: [] as string[],
  };
  const cache = new Map<string, CatalogRow>(Object.entries(opts.cache ?? {}));
  const store: Store = {
    countSince: async () => 0,
    loadProfile: async () => ({
      seeds: ["Mulatu Astatke – Yègèllé Tezeta"],
      liked: [],
      disliked: [],
      skipped: [],
      shown: [trackKey({ artist: "Alguien", title: "Ya Vista" })],
      kindred: [{ title: "Chicha", artist: "Los Destellos", listeners: 3 }],
    }),
    logStart: async () => 7,
    logEnd: async (_id, p) => {
      log.ended = p;
    },
    community: async (keys) =>
      new Map(keys.map((k) => [k, k.includes("odiada") ? { likes: 1, dislikes: 9, listeners: 1 } : { likes: 2, dislikes: 0, listeners: 2 }])),
    markShown: async (_u, keys) => {
      log.shown.push(...keys);
    },
    catalogGet: async (k) => cache.get(k) ?? null,
    catalogPut: async (row) => {
      log.put.push(row);
      cache.set(row.track_key, { ...row, checked_at: new Date().toISOString() });
    },
  };
  let roundIdx = 0;
  const fakeFetch = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const engine = ENGINE_HOSTS[u.host];
    if (engine) {
      log.called.push(engine);
      log.body = JSON.parse(String(init?.body));
      log.prompts.push(log.body.messages[0].content);
      const b = opts.engines?.[engine] ?? "ok";
      if (b === "quota") return new Response("{}", { status: 429 });
      if (b === "down") return new Response("{}", { status: 500 });
      const fmt = engine === "claude" ? "anthropic" : "openai";
      if (b === "garbage") return sse(["Lo siento, no puedo ayudar con eso."], fmt);
      const list = opts.rounds ? opts.rounds[Math.min(roundIdx++, opts.rounds.length - 1)] : proposals;
      return sse(list.map((p) => JSON.stringify(p)), fmt);
    }
    log.catalogCalls.push(u.host);
    if (opts.catalogsDown) return new Response("{}", { status: 503 });
    const q = fold(decodeURIComponent(u.search));
    const has = (name: string) => q.includes(fold(name).split(" ").pop()!);
    if (u.host === "api.deezer.com") return Response.json({ data: DEEZER.filter((c) => has(c.artist.name)) });
    if (u.host === "itunes.apple.com") return Response.json({ results: ITUNES.filter((c) => has(c.artistName)) });
    if (u.host === "musicbrainz.org") {
      assert.match(String((init?.headers as Record<string, string>)["user-agent"]), /Subsuelo/, "MusicBrainz exige un User-Agent identifiable");
      return Response.json({ recordings: MB.filter((c) => has(c["artist-credit"][0].name)) });
    }
    if (u.host === "api.discogs.com") return Response.json({ results: DISCOGS.filter((c) => has(c.title.split(" - ")[0])) });
    throw new Error("URL inattendue " + url);
  };
  const deps: Deps = {
    user: { id: "u1", isAnonymous: false },
    store,
    env: { GROQ_API_KEY: "g", GEMINI_API_KEY: "m", OPENROUTER_API_KEY: "o" },
    fetch: fakeFetch,
    ...over,
  };
  return { deps, log };
}

const req = (body: object) => new Request("http://x/api/excavar", { method: "POST", body: JSON.stringify(body) });
async function lines(res: Response) {
  return (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
}
const tracksOf = (out: any[]) => out.filter((l) => l.type === "track").map((l) => l.track);
const doneOf = (out: any[]) => out.find((l) => l.type === "done");

// ─────────── Flux complet ───────────
test("flux normal : vérifie, mesure la profondeur, filtre, complète et note le bilan", async () => {
  const { deps, log } = setup();
  const res = await excavar(req({ mode: "new", depth: 4, request: "algo andino", locale: "fr" }), deps);
  assert.equal(res.status, 200);
  const out = await lines(res);
  const t = tracksOf(out);
  const done = doneOf(out);
  assert.deepEqual(t.map((x) => x.title).sort(), ["Amanecé", "Colibria", "Sonido Amazónico"]);
  assert.ok(t.every((x) => x.verified && x.source === "deezer" && x.depthMeasured), "vérifiées par Deezer, profondeur mesurée");
  assert.deepEqual(Object.fromEntries(t.map((x) => [x.title, x.depth])), { Colibria: 4, "Sonido Amazónico": 3, Amanecé: 5 });
  assert.equal(t.find((x) => x.title === "Amanecé").preview, "", "un audio hors du CDN Deezer est refusé");
  assert.equal(t[0].listeners, 2, "« N auditeurs » vient du signal communautaire");
  assert.equal(done.dropped, 1, "la chanson inventée est écartée");
  assert.equal(done.disliked, 1, "le disque rejeté par la communauté ne sort pas");
  assert.equal(done.rounds, 2, "caisse de 3 disques : une deuxième tournée");
  assert.match(log.prompts[1], /YA PROPUESTAS EN ESTA CAJA/, "la deuxième tournée sait quoi éviter");
  assert.equal(log.shown.length, 3, "les disques montrés sont notés comme vus");
  assert.deepEqual(log.ended, { model: "gemini:gemini-flash-lite-latest", input_tokens: 4200, output_tokens: 2360, kept: 3, dropped: 1 });
  assert.ok(log.put.some((r) => !r.found && r.title === "Canción Inventada"), "l'invention est notée introuvable");
  assert.ok(log.put.some((r) => r.found && r.source === "deezer" && r.depth === 4 && r.depth_measured));
  assert.match(log.prompts[0], /Los Destellos – Chicha \(3\)/, "le filtrage collaboratif arrive au modèle");
  assert.match(log.prompts[0], /francés/, "la langue demandée arrive au modèle");
});

test("deuxième tournée : complète une caisse maigre avec de nouveaux disques", async () => {
  const more = [T("Rareza En Vinilo", "Combo Perdido"), T("Solo En Apple", "Banda Apple"), T("Odiada", "Todos La Devuelven")];
  const { deps } = setup({}, { rounds: [proposals.slice(0, 3), [...proposals, ...more]] });
  const out = await lines(await excavar(req({ request: "x", depth: 4 }), deps));
  const titles = tracksOf(out).map((x) => x.title).sort();
  assert.deepEqual(titles, ["Amanecé", "Colibria", "Rareza En Vinilo", "Solo En Apple", "Sonido Amazónico"]);
  assert.equal(doneOf(out).rounds, 2);
});

// ─────────── Cascade de catalogues ───────────
test("catalogues : Apple quand Deezer n'a pas, MusicBrainz quand personne n'a l'audio", async () => {
  const { deps } = setup({}, { rounds: [[T("Solo En Apple", "Banda Apple", 3), T("Rareza En Vinilo", "Combo Perdido", 2)]] });
  const t = tracksOf(await lines(await excavar(req({ request: "x", depth: 3 }), deps)));
  const apple = t.find((x) => x.title === "Solo En Apple");
  const mb = t.find((x) => x.title === "Rareza En Vinilo");
  assert.equal(apple.source, "itunes");
  assert.match(apple.preview, /^https:\/\/audio-ssl\.itunes\.apple\.com\//);
  assert.equal(apple.depthMeasured, false, "Apple ne donne pas de popularité : profondeur estimée");
  assert.equal(mb.source, "musicbrainz");
  assert.equal(mb.preview, "", "MusicBrainz n'a pas d'extrait");
  assert.equal(mb.year, "1968");
  assert.equal(mb.depth, 4, "absente du streaming : au moins caisse 4");
});

test("catalogues : Discogs seulement avec DISCOGS_TOKEN", async () => {
  const rounds = [[T("Tema Del Sello", "Sello Raro")]];
  const sans = setup({}, { rounds });
  assert.equal(tracksOf(await lines(await excavar(req({ request: "x" }), sans.deps))).length, 0);
  assert.ok(!sans.log.catalogCalls.includes("api.discogs.com"));
  const avec = setup({ env: { GEMINI_API_KEY: "m", DISCOGS_TOKEN: "d" } }, { rounds });
  const t = tracksOf(await lines(await excavar(req({ request: "x" }), avec.deps)));
  assert.equal(t[0]?.source, "discogs");
  assert.equal(t[0]?.link, "https://www.discogs.com/release/123");
});

test("cache : une chanson connue ou une invention déjà notée ne coûtent aucune requête", async () => {
  const now = new Date().toISOString();
  const cache: Record<string, CatalogRow> = {
    [trackKey({ artist: "Nicola Cruz", title: "Colibria" })]: { track_key: "", found: true, source: "deezer", preview: "https://cdnt-preview.dzcdn.net/1.mp3", popularity: 200000, checked_at: now },
    [trackKey({ artist: "Banda Fantasma", title: "Canción Inventada" })]: { track_key: "", found: false, checked_at: now },
  };
  const { deps, log } = setup({}, { cache, rounds: [[T("Colibria", "Nicola Cruz"), T("Canción Inventada", "Banda Fantasma")]] });
  const out = await lines(await excavar(req({ request: "x", depth: 4 }), deps));
  assert.deepEqual(tracksOf(out).map((x) => x.title), ["Colibria"]);
  assert.equal(log.catalogCalls.length, 0, "aucun catalogue consulté");
});

test("profondeur : un tube est écarté d'une caisse profonde, gardé en surface", async () => {
  const rounds = [[T("Hit Enorme", "Estrella Pop", 5)]];
  const deep = setup({}, { rounds });
  const outDeep = await lines(await excavar(req({ request: "x", depth: 5 }), deep.deps));
  assert.equal(tracksOf(outDeep).length, 0);
  assert.ok(doneOf(outDeep).shallow >= 1, "noté comme trop connu");
  const surface = setup({}, { rounds });
  const t = tracksOf(await lines(await excavar(req({ request: "x", depth: 1 }), surface.deps)));
  assert.equal(t[0]?.depth, 1, "le modèle disait 5, la mesure dit 1");
});

test("variété : un seul disque par artiste", async () => {
  const { deps } = setup({}, { rounds: [[T("Colibria", "Nicola Cruz"), T("Otra", "Nicola Cruz")]] });
  const out = await lines(await excavar(req({ request: "x" }), deps));
  assert.equal(tracksOf(out).filter((x) => x.artist === "Nicola Cruz").length, 1);
});

test("catalogues en panne : en mode strict rien d'invérifié ne sort ; en mode souple, marqué", async () => {
  const strict = setup({}, { catalogsDown: true });
  const outS = await lines(await excavar(req({ request: "x" }), strict.deps));
  assert.equal(tracksOf(outS).length, 0);
  assert.equal(strict.log.put.length, 0, "une panne n'est pas notée comme « introuvable »");
  const souple = setup({ env: { GEMINI_API_KEY: "m", SUBSUELO_VERIFICATION: "souple" } }, { catalogsDown: true });
  const t = tracksOf(await lines(await excavar(req({ request: "x" }), souple.deps)));
  assert.ok(t.length >= 4 && t.every((x) => x.verified === false));
});

test("profondeur mesurée : seuils de popularité", () => {
  const hit = (popularity: number | null, source: any = "deezer") => ({ source, album: "", year: "", preview: "", link: "", popularity });
  assert.deepEqual(measureDepth(hit(800000), 5), { depth: 1, measured: true });
  assert.deepEqual(measureDepth(hit(149999), 1), { depth: 5, measured: true });
  assert.deepEqual(measureDepth(hit(null, "itunes"), 3), { depth: 3, measured: false });
  assert.deepEqual(measureDepth(hit(null, "musicbrainz"), 2), { depth: 4, measured: false });
});

// ─────────── Cascade de moteurs ───────────
test("cascade : Gemini à court de quota → Groq prend le relais", async () => {
  const { deps, log } = setup({}, { engines: { gemini: "quota" } });
  const out = await lines(await excavar(req({ request: "x" }), deps));
  assert.equal(tracksOf(out).length, 3);
  assert.deepEqual(log.called.slice(0, 2), ["gemini", "groq"]);
  assert.match(log.ended.model, /^groq:openai\/gpt-oss-120b/);
});

test("cascade : réponse illisible ou panne → moteur suivant", async () => {
  const { deps, log } = setup({}, { engines: { gemini: "garbage", groq: "down" } });
  const out = await lines(await excavar(req({ request: "x" }), deps));
  assert.equal(tracksOf(out).length, 3);
  assert.deepEqual(log.called.slice(0, 3), ["gemini", "groq", "openrouter"]);
});

test("cascade : tous à court de quota → message « reviens demain »", async () => {
  const { deps, log } = setup({}, { engines: { groq: "quota", gemini: "quota", openrouter: "quota" } });
  const out = await lines(await excavar(req({ request: "x" }), deps));
  assert.equal(out.find((l) => l.type === "error").code, "exhausted");
  assert.equal(log.ended.model, "aucun");
});

test("cascade : ordre et modèles réglables, moteurs sans clé ignorés, Claude seulement si demandé", async () => {
  const env = { GROQ_API_KEY: "g", MISTRAL_API_KEY: "s", ANTHROPIC_API_KEY: "a", SUBSUELO_MOTEURS: "mistral, openrouter ,groq", SUBSUELO_MODELE_MISTRAL: "mistral-medium-latest" };
  const { deps, log } = setup({ env }, { engines: { mistral: "quota" } });
  await lines(await excavar(req({ request: "x" }), deps));
  assert.deepEqual([...new Set(log.called)], ["mistral", "groq"], "openrouter n'a pas de clé ; claude n'est pas dans la liste");
  const c = setup({ env: { ANTHROPIC_API_KEY: "a", SUBSUELO_MOTEURS: "claude" } });
  const out = await lines(await excavar(req({ request: "x" }), c.deps));
  assert.equal(tracksOf(out).length, 3, "Claude reste utilisable plus tard");
  assert.match(c.log.ended.model, /^claude:claude-haiku-5-5/);
});

// ─────────── Garde-fous ───────────
test("sans session : 401 ; aucun moteur configuré : 500", async () => {
  assert.equal((await excavar(req({ request: "x" }), setup({ user: null }).deps)).status, 401);
  assert.equal((await excavar(req({ request: "x" }), setup({ env: {} }).deps)).status, 500);
});

test("quota : un visiteur anonyme est limité plus vite", async () => {
  const { deps } = setup({ user: { id: "a", isAnonymous: true } });
  deps.store.countSince = async () => 6;
  const res = await excavar(req({ request: "x" }), deps);
  assert.equal(res.status, 429);
  assert.equal((await res.json()).code, "quota-anon");
  const ok = setup();
  ok.deps.store.countSince = async () => 6;
  assert.equal((await excavar(req({ request: "x" }), ok.deps)).status, 200, "un compte a plus de marge");
});

test("demande vide sans graines ni pile : 400", async () => {
  const { deps } = setup();
  deps.store.loadProfile = async () => ({ seeds: [], liked: [], disliked: [], skipped: [], shown: [], kindred: [] });
  assert.equal((await excavar(req({ mode: "new", request: "" }), deps)).status, 400);
});

test("entrées géantes recadrées et nettoyées", () => {
  const r = cleanRequest({ request: "x".repeat(9000), depth: 99, mode: "pirate", locale: "de", anchor: { title: "", artist: "a" } });
  assert.equal(r.request.length, 500);
  assert.equal(r.depth, 5);
  assert.equal(r.mode, "new");
  assert.equal(r.locale, "es");
  assert.equal(r.anchor, null);
  assert.equal(cleanRequest({ mode: "more-like" }).mode, "new", "« más como » sans disque d'ancrage retombe en normal");
  const p = buildPrompt(r, { seeds: [], liked: [], disliked: [], skipped: [], shown: [], kindred: [] });
  assert.ok(p.length < 4000);
});

test("lecture des réponses : format cassé mais récupérable, année douteuse vidée", () => {
  const got: string[] = [];
  const p = makeLineParser((t) => got.push(t.title));
  p.push('Aquí van: [{"title":"A","artist":"B"}, {"title":"C","artist":"D"}]');
  p.end();
  assert.deepEqual(got, ["A", "C"]);
  assert.equal(parseTrack("hola"), null);
  assert.equal(parseTrack('{"title":"A","artist":"B","year":"circa 70s"}')!.year, "");
});

test("correspondance des titres et artistes", () => {
  assert.ok(titleMatches("Sonido Amazónico", "Sonido Amazonico (Remastered 2011)"));
  assert.ok(titleMatches("Yègèllé Tezeta", "Yegelle Tezeta - Live"));
  assert.ok(!titleMatches("Amor", "Amor de mis amores"), "un mot court ne valide pas un titre plus long");
  assert.ok(artistMatches("Los Mirlos", "Mirlos"));
  assert.ok(artistMatches("Herencia de Timbiquí", "Herencia De Timbiqui"));
  assert.ok(!artistMatches("Los Mirlos", "Los Destellos"));
});
