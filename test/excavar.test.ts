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

function claudeStream(lines: string[]) {
  const text = lines.join("\n");
  const chunks = text.match(/[\s\S]{1,37}/g) ?? [];
  const sse =
    `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 2100 } } })}\n\n` +
    chunks.map((c) => `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: c } })}\n\n`).join("") +
    `data: ${JSON.stringify({ type: "message_delta", usage: { output_tokens: 1180 } })}\n\n`;
  const enc = new TextEncoder();
  const parts = sse.match(/[\s\S]{1,90}/g) ?? [];
  return new Response(new ReadableStream({ start(c) { parts.forEach((p) => c.enqueue(enc.encode(p))); c.close(); } }));
}

const catalog = [
  { id: 1, title: "Colibria", artist: { name: "Nicola Cruz" }, preview: "https://cdnt-preview.dzcdn.net/1.mp3", link: "https://www.deezer.com/track/1", album: { title: "Colibria" } },
  { id: 2, title: "Sonido Amazonico (Remastered)", artist: { name: "Los Mirlos" }, preview: "https://cdnt-preview.dzcdn.net/2.mp3", link: "https://www.deezer.com/track/2", album: { title: "Cumbia Amazónica" } },
  { id: 3, title: "Amanecé", artist: { name: "Herencia De Timbiqui" }, preview: "https://evil.example/3.mp3", link: "https://www.deezer.com/track/3", album: { title: "Amanecé" } },
  { id: 4, title: "Odiada", artist: { name: "Todos La Devuelven" }, preview: "", link: "", album: { title: "" } },
];

function setup(over: Partial<Deps> = {}, opts: { deezerDown?: boolean; lines?: string[] } = {}) {
  const log = { prompt: "", started: 0, ended: null as any, shown: [] as string[] };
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
    if (url.startsWith("https://api.anthropic.com/")) {
      log.prompt = JSON.parse(String(init?.body)).messages[0].content;
      return claudeStream(opts.lines ?? proposals.map((p) => JSON.stringify(p)));
    }
    if (url.startsWith("https://api.deezer.com/")) {
      if (opts.deezerDown) return new Response(JSON.stringify({ error: { type: "Exception", message: "Quota limit exceeded" } }));
      const q = decodeURIComponent(url.split("q=")[1].split("&")[0]).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
      return new Response(JSON.stringify({ data: catalog.filter((c) => q.includes(c.artist.name.toLowerCase().split(" ").pop()!)) }));
    }
    throw new Error("URL inattendue " + url);
  };
  const deps: Deps = { user: { id: "u1", isAnonymous: false }, store, env: { ANTHROPIC_API_KEY: "k" }, fetch: fakeFetch, ...over };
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
  assert.deepEqual(log.ended, { input_tokens: 2100, output_tokens: 1180, kept: 3, dropped: 1 });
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
  const { deps } = setup({ env: { ANTHROPIC_API_KEY: "k", SUBSUELO_VERIFICATION: "souple" } }, { deezerDown: true });
  const out = await lines(await excavar(req({ mode: "new", request: "x" }), deps));
  const t = out.filter((l) => l.type === "track").map((l) => l.track);
  assert.ok(t.length >= 4 && t.every((x) => x.verified === false));
});

test("sans session : 401 ; sans clé : 500", async () => {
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
