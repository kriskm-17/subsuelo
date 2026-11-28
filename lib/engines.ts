// La cascade de moteurs : une liste ordonnée de fournisseurs de modèles.
// Si l'un a épuisé son quota, n'est pas configuré ou ne répond pas, on passe au suivant.
//
// L'ordre se règle avec la variable SUBSUELO_MOTEURS, par exemple « gemini,groq,openrouter,mistral ».
// Chaque moteur n'est utilisé que si sa clé existe. Le modèle de chacun se change avec
// SUBSUELO_MODELE_<NOM> (ex. SUBSUELO_MODELE_GROQ), sans toucher au code.

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type Env = Record<string, string | undefined>;

export interface EngineDef {
  id: string;
  keyVar: string;
  defaultModel: string;
  format: "openai" | "anthropic";
  url: string;
  // Paramètres propres à un modèle (ignorés par les autres)
  extra?: (model: string) => Record<string, unknown>;
  headers?: () => Record<string, string>;
}

export const ENGINES: Record<string, EngineDef> = {
  groq: {
    id: "groq",
    keyVar: "GROQ_API_KEY",
    defaultModel: "openai/gpt-oss-120b",
    format: "openai",
    url: "https://api.groq.com/openai/v1/chat/completions",
    // gpt-oss « réfléchit » avant de répondre : on limite cette réflexion pour économiser le quota
    extra: (m) => (m.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {}),
  },
  gemini: {
    id: "gemini",
    keyVar: "GEMINI_API_KEY",
    defaultModel: "gemini-flash-lite-latest",
    format: "openai",
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    // Les Gemini 3 réfléchissent toujours un peu : on garde cette réflexion au minimum
    extra: () => ({ reasoning_effort: "low" }),
  },
  openrouter: {
    id: "openrouter",
    keyVar: "OPENROUTER_API_KEY",
    defaultModel: "google/gemma-4-31b-it:free",
    format: "openai",
    url: "https://openrouter.ai/api/v1/chat/completions",
    headers: () => ({ "X-Title": "Subsuelo" }),
  },
  mistral: {
    id: "mistral",
    keyVar: "MISTRAL_API_KEY",
    defaultModel: "mistral-small-latest",
    format: "openai",
    url: "https://api.mistral.ai/v1/chat/completions",
  },
  claude: {
    id: "claude",
    keyVar: "ANTHROPIC_API_KEY",
    defaultModel: "claude-haiku-5-5",
    format: "anthropic",
    url: "https://api.anthropic.com/v1/messages",
  },
};

// Par défaut : qualité et capacité d'abord (Gemini), puis Groq, qui n'entraîne pas sur les données.
export const DEFAULT_ORDER = "gemini,groq,openrouter,mistral";

export interface ReadyEngine {
  def: EngineDef;
  key: string;
  model: string;
  label: string; // ce qui est noté dans le journal, ex. « groq:openai/gpt-oss-120b »
}

// Les moteurs utilisables, dans l'ordre choisi, en ignorant ceux sans clé.
export function enginesFromEnv(env: Env): ReadyEngine[] {
  const order = (env.SUBSUELO_MOTEURS || DEFAULT_ORDER)
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s, i, a) => s && a.indexOf(s) === i);
  const out: ReadyEngine[] = [];
  for (const id of order) {
    const def = ENGINES[id];
    const key = def && env[def.keyVar];
    if (!def || !key) continue;
    const model = env[`SUBSUELO_MODELE_${id.toUpperCase()}`] || def.defaultModel;
    out.push({ def, key, model, label: `${id}:${model}` });
  }
  return out;
}

// Erreur d'un moteur : « exhausted » = quota épuisé (on passe au suivant sans alarme).
export class EngineError extends Error {
  kind: "exhausted" | "failed";
  status: number;
  constructor(kind: "exhausted" | "failed", status = 0) {
    super(`${kind} ${status}`);
    this.kind = kind;
    this.status = status;
  }
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
}

/**
 * Lance un moteur en streaming et livre le texte morceau par morceau.
 * Lance EngineError si le moteur refuse (quota, clé, modèle introuvable, panne) avant de répondre.
 */
export async function* streamEngine(
  e: ReadyEngine,
  prompt: string,
  usage: Usage,
  { fetchImpl, signal, firstByteMs = 25_000 }: { fetchImpl: FetchLike; signal?: AbortSignal; firstByteMs?: number }
): AsyncGenerator<string> {
  // Un moteur qui ne répond pas à temps est abandonné pour le suivant
  const timer = new AbortController();
  const t = setTimeout(() => timer.abort(), firstByteMs);
  const sig = signal ? AbortSignal.any([signal, timer.signal]) : timer.signal;

  const isClaude = e.def.format === "anthropic";
  const headers: Record<string, string> = isClaude
    ? { "x-api-key": e.key, "anthropic-version": "2023-06-01", "content-type": "application/json" }
    : { authorization: `Bearer ${e.key}`, "content-type": "application/json", ...(e.def.headers?.() ?? {}) };
  const body = isClaude
    ? { model: e.model, max_tokens: 3000, stream: true, messages: [{ role: "user", content: prompt }] }
    : { model: e.model, max_tokens: 3000, stream: true, temperature: 0.8, messages: [{ role: "user", content: prompt }], ...(e.def.extra?.(e.model) ?? {}) };

  let res: Response;
  try {
    res = await fetchImpl(e.def.url, { method: "POST", signal: sig, headers, body: JSON.stringify(body) });
  } catch (err) {
    clearTimeout(t);
    if (signal?.aborted) throw err;
    throw new EngineError("failed");
  }
  if (!res.ok || !res.body) {
    clearTimeout(t);
    // 429 : trop de demandes ; 402 : crédit ; 529 : surchargé → quota, on passe au suivant
    const exhausted = res.status === 429 || res.status === 402 || res.status === 529;
    throw new EngineError(exhausted ? "exhausted" : "failed", res.status);
  }

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let first = true;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (first) {
        clearTimeout(t);
        first = false;
      }
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let ev: any;
        try {
          ev = JSON.parse(data);
        } catch {
          continue;
        }
        if (isClaude) {
          if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") yield ev.delta.text;
          else if (ev.type === "message_start") usage.input_tokens = ev.message?.usage?.input_tokens ?? 0;
          else if (ev.type === "message_delta") usage.output_tokens = ev.usage?.output_tokens ?? usage.output_tokens;
          else if (ev.type === "error") throw new EngineError(ev.error?.type === "overloaded_error" ? "exhausted" : "failed");
        } else {
          if (ev.error) throw new EngineError(ev.error.code === 429 ? "exhausted" : "failed", Number(ev.error.code) || 0);
          const text = ev.choices?.[0]?.delta?.content;
          if (typeof text === "string" && text) yield text;
          const u = ev.usage ?? ev.x_groq?.usage;
          if (u) {
            usage.input_tokens = u.prompt_tokens ?? usage.input_tokens;
            usage.output_tokens = u.completion_tokens ?? usage.output_tokens;
          }
        }
      }
    }
  } catch (err) {
    if (err instanceof EngineError || signal?.aborted) throw err;
    throw new EngineError("failed");
  } finally {
    clearTimeout(t);
  }
}
