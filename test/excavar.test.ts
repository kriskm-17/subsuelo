// Tests du moteur sans dépenser un centime : Claude, Deezer et la base sont simulés.
// Lancer avec : npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { excavar, type Deps } from "../lib/excavar.ts";
import { makeLineParser, parseTrack, buildPrompt, cleanRequest } from "../lib/motor.ts";
import { artistMatches, titleMatches } from "../lib/deezer.ts";
import { trackKey } from "../lib/tracks.ts";
import type { Store } from "../lib/store.ts";

const T = (title: string, artist: string) => ({ title, artist, year: "1973", country: "Perú", genre: "g", depth: 4, why: "w", bridge: "b" });
const proposals = [
  T("Colibria", "Nicola Cruz"),
  T("Canción Inventada", "Banda Fantasma"),
  T("Sonido Amazónico", "Los Mirlos"),
  T("Amanecé", "Herencia de Timbiquí"),
  T("Ya Vista", "Alguien"),
  T("Colibria", "Nicola Cruz"),
  T("Odiada", "Todos La Devuelven"),
];

function sse(lines: string[], format: "openai" | "anthropic" = "openai") {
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

// Comportement de chaque moteur simulé : "ok", "quota" (429), "down" (500), "garbage" (texte illisible)
type Behaviour = "ok" | "quota" | "down" | "garbage";
const ENGINE_HOSTS: Record<string, string> = {
  "api.groq.com": "groq",
  "generativelanguage.googleapis.com": "gemini",
  "openrouter.ai": "openrouter",
  "api.mistral.ai": "mistral",
  "api.anthropic.com": "claude",
};

const catalog = [
  { id: 1, title: "Colibria", artist: { name: "Nicola Cruz" }, preview: "https://cdnt-preview.dzcdn.net/1.mp3", link: "https://www.deezer.com/track/1", album: { title: "Colibria" } },
  { id: 2, title: "Sonido Amazonico (Remastered)", artist: { name: "Los Mirlos" }, preview: "https://cdnt-preview.dzcdn.net/2.mp3", link: "https://www.deezer.com/track/2", album: { title: "Cumbia Amazónica" } },
  { id: 3, title: "Amanecé", artist: { name: "Herencia De Timbiqui" }, preview: "https://evil.example/3.mp3", link: "https://www.deezer.com/track/3", album: { title: "Amanecé" } },
  { id: 4, title: "Odiada", artist: { name: "Todos La Devuelven" }, preview: "", link: "", album: { title: "" } },
];

function setup(over: Partial<Deps> = {}, opts: { deezerDown?: boolean; lines?: string[]; engines?: Record<string, Behaviour> } = {}) {
  const log = { prompt: "", started: 0, ended: null as any, shown: [] as string[], called: [] as string[], body: null as any };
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
    logStart: async () => (log.started++, 7),
    logEnd: async (_id, p) => { log.ended = p; },
    community: async (keys) => new Map(keys.filter((k) => k.includes("odiada")).map((k) => [k, { likes: 1, dislikes: 9 }])),
    markShown: async (_u, keys) => { log.shown.push(...keys); },
  };
  const fakeFetch = async (url: string, init?: RequestInit) => {
    const engine = ENGINE_HOSTS[new URL(url).host];
    if (engine) {
      log.called.push(engine);
      log.body = JSON.parse(String(init?.body));
      log.prompt = log.body.messages[0].content;
      const b = opts.engines?.[engine] ?? "ok";
      if (b === "quota") return new Response("{}", { status: 429 });
      if (b === "down") return new Response("{}", { status: 500 });
      if (b === "garbage") return sse(["Lo siento, no puedo ayudar con eso."], engine === "claude" ? "anthropic" : "openai");
      return sse(opts.lines ?? proposals.map((p) => JSON.stringify(p)), engine === "claude" ? "anthropic" : "openai");
    }
    if (url.startsWith("https://api.deezer.com/")) {
      if (opts.deezerDown) return new Response(JSON.stringify({ error: { type: "Exception", message: "Quota limit exceeded" } }));
      const q = decodeURIComponent(url.split("q=")[1].split("&")[0]).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
      return new Response(JSON.stringify({ data: catalog.filter((c) => q.includes(c.artist.name.toLowerCase().split(" ").pop()!)) }));
    }
    throw new Error("URL inattendue " + url);
  };
  const deps: Deps = { user: { id: "u1", isAnonymous: false }, store, env: { GROQ_API_KEY: "g", GEMINI_API_KEY: "m", OPENROUTER_API_KEY: "o" }, fetch: fakeFetch, ...over };
  return { deps, log };
}

const req = (body: object) => new Request("http://x/api/excavar", { method: "POST", body: JSON.stringify(body) });
async function lines(res: Response) {
  return (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
}

test("flux normal : vérifie, filtre, écarte et note le bilan", async () => {
  const { deps, log } = setup();
  const res = await excavar(req({ mode: "new", depth: 4, request: "algo andino", locale: "fr" }), deps);
  assert.equal(res.status, 200);
  const out = await lines(res);
  const tracks = out.filter((l) => l.type === "track").map((l) => l.track);
  const done = out.find((l) => l.type === "done");
  assert.deepEqual(tracks.map((t) => t.title).sort(), ["Amanecé", "Colibria", "Sonido Amazónico"]);
  assert.ok(tracks.every((t) => t.verified === true));
  assert.equal(tracks.find((t) => t.title === "Amanecé").preview, "", "un audio hors du CDN Deezer est refusé");
  assert.equal(done.dropped, 1, "la chanson inventée est écartée");
  assert.equal(done.repeated, 2, "la déjà vue et le doublon sont filtrés");
  assert.equal(done.disliked, 1, "le disque rejeté par la communauté ne sort pas");
  assert.equal(log.shown.length, 3, "les disques montrés sont notés comme vus");
  assert.deepEqual(log.ended, { model: "groq:openai/gpt-oss-120b", input_tokens: 2100, output_tokens: 1180, kept: 3, dropped: 1 });
  assert.deepEqual(log.called, ["groq"], "le premier moteur suffit");
  assert.equal(log.body.reasoning_effort, "low", "gpt-oss réfléchit peu pour économiser le quota");
  assert.match(log.prompt, /algo andino/);
  assert.match(log.prompt, /Los Destellos – Chicha \(3\)/, "le filtrage collaboratif arrive au modèle");
  assert.match(log.prompt, /francés/, "la langue demandée arrive au modèle");
});

test("Deezer en panne : en mode strict rien d'invérifié ne sort", async () => {
  const { deps } = setup({}, { deezerDown: true });
  const out = await lines(await excavar(req({ mode: "new", request: "x", locale: "es" }), deps));
  assert.equal(out.filter((l) => l.type === "track").length, 0);
  assert.equal(out.find((l) => l.type === "done").dropped, 5, "5 propositions uniques, toutes écartées");
});

test("Deezer en panne : en mode souple ça sort marqué « non vérifié »", async () => {
  const { deps } = setup({ env: { GROQ_API_KEY: "g", SUBSUELO_VERIFICATION: "souple" } }, { deezerDown: true });
  const out = await lines(await excavar(req({ mode: "new", request: "x" }), deps));
  const t = out.filter((l) => l.type === "track").map((l) => l.track);
  assert.ok(t.length >= 4 && t.every((x) => x.verified === false));
});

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

test("pedido vide sans semilles ni pile : 400", async () => {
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

test("cascade : Groq à court de quota → Gemini prend le relais", async () => {
  const { deps, log } = setup({}, { engines: { groq: "quota" } });
  const out = await lines(await excavar(req({ request: "x" }), deps));
  assert.equal(out.filter((l) => l.type === "track").length, 3);
  assert.deepEqual(log.called, ["groq", "gemini"]);
  assert.equal(log.ended.model, "gemini:gemini-flash-lite-latest");
  assert.equal(log.body.model, "gemini-flash-lite-latest", "chaque moteur reçoit son propre modèle");
});

test("cascade : réponse illisible ou panne → moteur suivant", async () => {
  const { deps, log } = setup({}, { engines: { groq: "garbage", gemini: "down" } });
  const out = await lines(await excavar(req({ request: "x" }), deps));
  assert.equal(out.filter((l) => l.type === "track").length, 3);
  assert.deepEqual(log.called, ["groq", "gemini", "openrouter"]);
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
  assert.deepEqual(log.called, ["mistral", "groq"], "openrouter n'a pas de clé ; claude n'est pas dans la liste");
  const c = setup({ env: { ANTHROPIC_API_KEY: "a", SUBSUELO_MOTEURS: "claude" } });
  const out = await lines(await excavar(req({ request: "x" }), c.deps));
  assert.equal(out.filter((l) => l.type === "track").length, 3, "Claude reste utilisable plus tard");
  assert.equal(c.log.ended.model, "claude:claude-haiku-5-5");
});
