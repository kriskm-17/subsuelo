"use client";
// La disquería : le comptoir (la demande), la caisse (un disque à la fois) et la pile.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { DICTS, houseRecords, type Dict } from "@/lib/i18n/dict";
import { ghostBg } from "@/lib/cover";
import { LOCALES, keyOf, trackKey, type Anchor, type DigEvent, type Locale, type Mode, type Track } from "@/lib/tracks";
import { Cover, Icon } from "./Cover";
import { Bag, type Viewer } from "./Bag";

type Exit = "take" | "back" | "skip" | null;
type Snapshot = { results: Track[]; idx: number; example: boolean };

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export default function Disqueria({ initialLocale }: { initialLocale: Locale }) {
  const sb = useMemo(() => supabaseBrowser(), []);
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const t: Dict = DICTS[locale];

  // Session et profil
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [ready, setReady] = useState(false);
  const [request, setRequest] = useState("");
  const [depth, setDepth] = useState(4);
  const [seeds, setSeeds] = useState<string[]>([]);
  const [liked, setLiked] = useState<Record<string, Track>>({});
  const [disliked, setDisliked] = useState<Set<string>>(new Set());
  const [skipped, setSkipped] = useState<Set<string>>(new Set());

  // La caisse
  const [results, setResults] = useState<Track[]>(() => houseRecords(initialLocale));
  const [idx, setIdx] = useState(0);
  const [example, setExample] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [exit, setExit] = useState<Exit>(null);
  const [deskMini, setDeskMini] = useState(false);
  const [bagOpen, setBagOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState("");
  const [announce, setAnnounce] = useState("");
  const [playingKey, setPlayingKey] = useState<string | null>(null);

  const last = useRef<{ mode: Mode; anchor: Anchor | null }>({ mode: "new", anchor: null });
  const prev = useRef<Snapshot | null>(null);
  const ctl = useRef<AbortController | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const autoplay = useRef(false);
  const refocus = useRef<string | null>(null);
  const stageRef = useRef<HTMLElement>(null);
  const askRef = useRef<HTMLTextAreaElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const toast = useCallback((m: string) => {
    setToastMsg(m);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMsg(""), 2600);
  }, []);

  // ───────────── Démarrage : session (anonyme si besoin), profil, votes ─────────────
  useEffect(() => {
    let alive = true;
    (async () => {
      const params = new URLSearchParams(window.location.search);
      const back = params.get("cuenta");
      if (back) {
        history.replaceState(null, "", window.location.pathname);
      }
      if (!sb) {
        setReady(true);
        return;
      }
      try {
        let { data } = await sb.auth.getUser();
        let user = data.user;
        if (!user) {
          const r = await sb.auth.signInAnonymously();
          user = r.data.user;
        }
        if (!alive || !user) return setReady(true);
        setViewer({ id: user.id, isAnonymous: Boolean(user.is_anonymous), email: user.email ?? null });
        const [prof, votes] = await Promise.all([
          sb.from("profiles").select("locale, depth, seeds, last_request").eq("id", user.id).maybeSingle(),
          sb.from("votes").select("track_key, value, track, title, artist").eq("user_id", user.id).neq("value", 0).order("updated_at", { ascending: false }).limit(500),
        ]);
        if (!alive) return;
        if (prof.data) {
          setDepth(prof.data.depth ?? 4);
          setSeeds(prof.data.seeds ?? []);
          setRequest(prof.data.last_request ?? "");
          // Avec un vrai compte, la langue suit la personne d'un appareil à l'autre
          if (!user.is_anonymous && LOCALES.includes(prof.data.locale) && prof.data.locale !== initialLocale) {
            setLocale(prof.data.locale);
            setResults(houseRecords(prof.data.locale));
          }
        }
        const L: Record<string, Track> = {};
        const D = new Set<string>();
        for (const v of (votes.data ?? []) as { track_key: string; value: number; track: Track; title: string; artist: string }[]) {
          if (v.value === 1) L[v.track_key] = { ...v.track, title: v.title, artist: v.artist };
          else D.add(v.track_key);
        }
        setLiked(L);
        setDisliked(D);
      } catch {
        // Sans base de données, la page reste utilisable en vitrine
      } finally {
        if (alive) setReady(true);
        if (back) toast(back === "ok" ? DICTS[initialLocale].accOk : DICTS[initialLocale].accError);
      }
    })();
    return () => {
      alive = false;
    };
  }, [sb, initialLocale, toast]);

  // ───────────── Enregistrement du profil (avec un léger délai) ─────────────
  const saveProfile = useCallback(async () => {
    if (!sb || !viewer) return;
    await sb
      .from("profiles")
      .update({ depth, seeds, last_request: request.slice(0, 500), locale, updated_at: new Date().toISOString() })
      .eq("id", viewer.id);
  }, [sb, viewer, depth, seeds, request, locale]);

  useEffect(() => {
    if (!ready || !viewer) return;
    const id = setTimeout(() => saveProfile().catch(() => {}), 700);
    return () => clearTimeout(id);
  }, [ready, viewer, saveProfile]);

  const changeLocale = (l: Locale) => {
    setLocale(l);
    document.cookie = `subsuelo_locale=${l}; path=/; max-age=31536000; samesite=lax`;
    document.documentElement.lang = l;
    if (example) setResults(houseRecords(l));
  };

  // ───────────── Votes ─────────────
  const persistVote = useCallback(
    async (r: Track, value: -1 | 0 | 1 | null) => {
      if (!sb || !viewer) return;
      const k = trackKey(r);
      const { why, bridge, preview, link, album, year, country, genre, depth: d } = r;
      const res =
        value === null
          ? await sb.from("votes").delete().eq("user_id", viewer.id).eq("track_key", k)
          : await sb.from("votes").upsert(
              {
                user_id: viewer.id,
                track_key: k,
                title: r.title,
                artist: r.artist,
                value,
                track: { why, bridge, preview, link, album, year, country, genre, depth: d },
                updated_at: new Date().toISOString(),
              },
              { onConflict: "user_id,track_key", ignoreDuplicates: value === 0 }
            );
      if (res.error) toast(t.toastSaveFail);
    },
    [sb, viewer, toast, t]
  );

  // ───────────── Audio : extraits de 30 s ─────────────
  useEffect(() => {
    const a = new Audio();
    a.preload = "none";
    a.addEventListener("ended", () => setPlayingKey(null));
    audio.current = a;
    return () => a.pause();
  }, []);
  const stopAudio = useCallback(() => {
    audio.current?.pause();
    setPlayingKey(null);
  }, []);
  const playTrack = useCallback(
    (r: Track) => {
      const a = audio.current;
      if (!a || !r.preview) return;
      if (a.src !== r.preview) a.src = r.preview;
      a.play().then(
        () => {
          setPlayingKey(keyOf(r));
          autoplay.current = true;
        },
        () => {
          setPlayingKey(null);
          toast(t.toastAudioFail);
        }
      );
    },
    [toast, t]
  );
  const togglePlay = (r: Track) => {
    if (playingKey === keyOf(r)) {
      autoplay.current = false;
      stopAudio();
    } else playTrack(r);
  };

  const current = results[idx];

  // À chaque disque : annonce pour les lecteurs d'écran, audio enchaîné, focus conservé
  useEffect(() => {
    if (!current) {
      stopAudio();
      return;
    }
    setAnnounce(`${idx + 1}${busy ? "" : "/" + results.length}: ${current.title}, ${current.artist}`);
    if (playingKey && playingKey !== keyOf(current)) stopAudio();
    if (autoplay.current && current.preview && playingKey !== keyOf(current)) playTrack(current);
    if (refocus.current) {
      const cls = refocus.current;
      refocus.current = null;
      requestAnimationFrame(() => stageRef.current?.querySelector<HTMLElement>(`.act.${cls}, .act, .dig`)?.focus());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current && keyOf(current), idx]);

  // ───────────── Décider : garder, remettre, passer ─────────────
  const decide = useCallback(
    (val: 1 | -1 | 0) => {
      const r = results[idx];
      if (!r || exit) return;
      const k = trackKey(r);
      const hadFocus = stageRef.current?.contains(document.activeElement) ?? false;
      const cls = val === 1 ? "take" : val === -1 ? "back" : "skip";
      // Re-toucher un vote déjà donné l'annule, sans changer de disque
      if (val === 1 && liked[k]) {
        setLiked(({ [k]: _, ...rest }) => rest);
        persistVote(r, null);
        return toast(t.toastRemoved);
      }
      if (val === -1 && disliked.has(k)) {
        setDisliked((s) => {
          const n = new Set(s);
          n.delete(k);
          return n;
        });
        persistVote(r, null);
        return toast(t.toastUnvote);
      }
      if (val === 1) {
        setLiked((L) => ({ ...L, [k]: r }));
        setDisliked((s) => {
          const n = new Set(s);
          n.delete(k);
          return n;
        });
        persistVote(r, 1);
        toast(t.toastTake);
      } else if (val === -1) {
        setLiked(({ [k]: _, ...rest }) => rest);
        setDisliked((s) => new Set(s).add(k));
        persistVote(r, -1);
        toast(t.toastBack);
      } else if (!liked[k] && !disliked.has(k) && !skipped.has(k) && !example) {
        setSkipped((s) => new Set(s).add(k));
        persistVote(r, 0);
      }
      if (hadFocus) refocus.current = cls;
      const advance = () => {
        setExit(null);
        setIdx((i) => i + 1);
      };
      if (reducedMotion()) advance();
      else {
        setExit(cls);
        setTimeout(advance, 380);
      }
    },
    [results, idx, exit, liked, disliked, skipped, example, persistVote, toast, t]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const inStage = el === document.body || el === document.documentElement || !!stageRef.current?.contains(el);
      if (!inStage || el.closest("textarea,input") || bagOpen) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        decide(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        decide(-1);
      } else if (e.key === "ArrowDown" && results[idx]) {
        e.preventDefault();
        decide(0);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [decide, bagOpen, results, idx]);

  // ───────────── Creuser ─────────────
  const dig = useCallback(
    async (mode: Mode, anchor: Anchor | null = null, depthOverride?: number) => {
      if (busy) return;
      const d = depthOverride ?? depth;
      if (mode !== "more-like" && !request.trim() && !seeds.length && !Object.keys(liked).length) {
        toast(t.toastNeedInput);
        setDeskMini(false);
        askRef.current?.focus();
        return;
      }
      if (!sb || !viewer) {
        prev.current = { results, idx, example };
        setResults([]);
        setIdx(0);
        setFailed(t.errors.offline);
        setDeskMini(true);
        return;
      }
      setBagOpen(false);
      stopAudio();
      last.current = { mode, anchor };
      if (results.length) prev.current = { results, idx, example };
      setResults([]);
      setIdx(0);
      setExample(false);
      setFailed(null);
      setDeskMini(true);
      setBusy(true);
      stageRef.current?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
      setAnnounce(t.waitSleeve(d));

      // Le serveur lit les graines dans le profil : on enregistre d'abord.
      await saveProfile().catch(() => {});
      const c = new AbortController();
      ctl.current = c;
      const got: Track[] = [];
      let errorCode: string | null = null;
      let stats: Extract<DigEvent, { type: "done" }> | null = null;
      try {
        const res = await fetch("/api/excavar", {
          method: "POST",
          signal: c.signal,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode, depth: d, request, locale, anchor }),
        });
        if (!res.ok || !res.body) {
          const j = await res.json().catch(() => ({}));
          errorCode = j.code ?? "engine";
        } else {
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = "";
          const handle = (line: string) => {
            if (!line.trim()) return;
            let m: DigEvent;
            try {
              m = JSON.parse(line);
            } catch {
              return;
            }
            if (m.type === "track") {
              got.push(m.track);
              setResults((rs) => (rs.some((x) => keyOf(x) === keyOf(m.track)) ? rs : [...rs, m.track]));
            } else if (m.type === "error") errorCode = m.code;
            else if (m.type === "done") stats = m;
          };
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const ls = buf.split("\n");
            buf = ls.pop() ?? "";
            ls.forEach(handle);
          }
          handle(buf);
        }
        const s = stats as Extract<DigEvent, { type: "done" }> | null;
        if (!got.length) {
          setFailed(
            errorCode
              ? t.errors[errorCode] ?? t.errors.engine
              : s && s.repeated && !s.dropped
              ? t.errors.allSeen
              : s && s.dropped
              ? t.errors.noneVerified
              : t.errors.nothing
          );
        } else if (errorCode) toast(t.toastPartial);
        else if (s?.dropped) toast(t.toastDropped(s.dropped));
      } catch (e) {
        if ((e as Error).name === "AbortError") {
          toast(got.length ? t.toastStoppedPartial : t.toastStopped);
          if (!got.length && prev.current) {
            setResults(prev.current.results);
            setIdx(prev.current.idx);
            setExample(prev.current.example);
          }
        } else if (!got.length) setFailed(t.errors.network);
        else toast(t.toastPartial);
      } finally {
        setBusy(false);
        ctl.current = null;
      }
    },
    [busy, depth, request, seeds, liked, sb, viewer, results, idx, example, locale, saveProfile, stopAudio, toast, t]
  );

  const addSeed = (s: string) => {
    const v = s.trim();
    if (!v || seeds.includes(v)) return false;
    if (seeds.length >= 8) {
      toast(t.toastMaxSeeds);
      return false;
    }
    setSeeds([...seeds, v]);
    return true;
  };

  const resetPile = async () => {
    setLiked({});
    setDisliked(new Set());
    setSkipped(new Set());
    if (sb && viewer) {
      const [a, b] = await Promise.all([sb.from("votes").delete().eq("user_id", viewer.id), sb.from("shown").delete().eq("user_id", viewer.id)]);
      if (a.error || b.error) return toast(t.toastSaveFail);
    }
    toast(t.bagResetDone);
  };

  const closeBag = useCallback(() => setBagOpen(false), []);
  const pile = Object.values(liked);
  const lvl = t.levels[depth - 1];

  // ───────────── Rendu ─────────────
  return (
    <>
      <div className="shell">
        <div className="top">
          <div className="logo">
            <b>Subsuelo</b>
            <span>{t.tagline}</span>
          </div>
          <div className="top-actions">
            <div className="lang" role="group" aria-label={t.language}>
              {LOCALES.map((l) => (
                <button key={l} type="button" aria-pressed={locale === l} title={DICTS[l].langName} onClick={() => changeLocale(l)}>
                  {l}
                </button>
              ))}
            </div>
            <button className="bagbtn" type="button" onClick={() => setBagOpen(true)}>
              {t.bag} <i>{pile.length}</i>
            </button>
          </div>
        </div>

        <section className="desk">
          {deskMini ? (
            <div className="desk-mini">
              <p>
                {last.current.mode === "more-like" && last.current.anchor ? (
                  t.miniKindred(last.current.anchor.title)
                ) : last.current.mode === "pile" ? (
                  t.miniPile
                ) : (
                  <q>{request || t.miniDefault}</q>
                )}
                {" · "}
                {[t.miniCrate(depth, lvl[0]), seeds.length ? t.miniSeeds(seeds.length) : ""].filter(Boolean).join(" · ")}
              </p>
              <button
                className="textbtn"
                type="button"
                onClick={() => {
                  setDeskMini(false);
                  setTimeout(() => askRef.current?.focus(), 0);
                }}
              >
                {t.changeRequest}
              </button>
            </div>
          ) : (
            <>
              <h2>{t.deskTitle}</h2>
              <div className="ask-row">
                <textarea
                  id="ask"
                  ref={askRef}
                  rows={1}
                  maxLength={500}
                  placeholder={t.placeholder}
                  aria-label={t.deskTitle}
                  value={request}
                  onChange={(e) => {
                    setRequest(e.target.value);
                    e.target.style.height = "auto";
                    e.target.style.height = Math.min(160, e.target.scrollHeight) + "px";
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      dig("new");
                    }
                  }}
                />
                <button className="dig" type="button" disabled={busy} onClick={() => dig("new")}>
                  {busy ? t.digging : t.dig}
                </button>
              </div>
              <div className="ideas">
                {t.ideas.map((idea) => (
                  <button
                    key={idea}
                    type="button"
                    className="idea"
                    onClick={() => {
                      setRequest(idea);
                      askRef.current?.focus();
                    }}
                  >
                    {idea}
                  </button>
                ))}
              </div>
              <div className="crates-wrap">
                <p className="eyebrow">
                  {t.chooseCrate}{" "}
                  <em>
                    {lvl[0]} · {lvl[1]}
                  </em>
                </p>
                <div className="crates" role="group" aria-label={t.chooseCrate}>
                  {t.levels.map((l, i) => (
                    <button key={i} type="button" className="crate" aria-pressed={depth === i + 1} title={`${l[0]}: ${l[1]}`} onClick={() => setDepth(i + 1)}>
                      <b>{i + 1}</b>
                      <small>{l[0]}</small>
                    </button>
                  ))}
                </div>
              </div>
              <div className="seeds-line">
                <span className="eyebrow" style={{ marginRight: 4 }}>
                  {t.seeds}
                </span>
                {seeds.map((s) => (
                  <span className="seed" key={s} title={s}>
                    <span>{s}</span>
                    <button type="button" aria-label={`${t.removeSeed}: ${s}`} onClick={() => setSeeds(seeds.filter((x) => x !== s))}>
                      ×
                    </button>
                  </span>
                ))}
                <form
                  className="seed-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const input = (e.currentTarget.elements.namedItem("seed") as HTMLInputElement) ?? null;
                    if (input && addSeed(input.value)) input.value = "";
                  }}
                >
                  <input id="seed" name="seed" type="text" maxLength={160} placeholder={t.addSeed} autoComplete="off" aria-label={t.addSeed} />
                </form>
              </div>
            </>
          )}
        </section>

        <section className="stage" ref={stageRef} aria-label={t.chooseCrate}>
          {current ? (
            <>
              <RecordZone
                key={keyOf(current)}
                track={current}
                nexts={results.slice(idx + 1, idx + 4)}
                busy={busy}
                exit={exit}
                playing={playingKey === keyOf(current)}
                t={t}
                onDecide={decide}
              />
              <Info
                t={t}
                track={current}
                pos={`${example ? t.houseDiscs : t.posCrate(depth)} · ${t.posDisc(idx + 1, busy ? "…" : String(results.length))}`}
                canPrev={idx > 0}
                onPrev={() => setIdx(idx - 1)}
                liked={!!liked[trackKey(current)]}
                disliked={disliked.has(trackKey(current))}
                playing={playingKey === keyOf(current)}
                onPlay={() => togglePlay(current)}
                onDecide={decide}
                onMoreLike={() => dig("more-like", { title: current.title, artist: current.artist })}
              />
            </>
          ) : busy ? (
            <>
              <div className="recordzone">
                <Ghosts nexts={[]} busy />
                <div className="wait-sleeve">
                  <div className="spin" />
                  <div>{t.waitSleeve(depth)}</div>
                </div>
              </div>
              <div className="info">
                <div className="pos">
                  <span>
                    {t.posCrate(depth)} · {lvl[0]}
                  </span>
                </div>
                <h2>{t.waitTitle}</h2>
                <p className="why" style={{ fontStyle: "normal", color: "var(--muted)" }}>
                  {t.waitText(pile.length > 0)}
                </p>
                <div>
                  <button className="act" type="button" onClick={() => ctl.current?.abort()}>
                    {t.stop}
                  </button>
                </div>
              </div>
            </>
          ) : failed ? (
            <div className="endcard">
              <h2>{t.failTitle}</h2>
              <p>{failed}</p>
              <div className="row">
                <button className="dig" type="button" onClick={() => dig(last.current.mode, last.current.anchor)}>
                  {t.retry}
                </button>
                {prev.current?.results.length ? (
                  <button
                    className="act"
                    type="button"
                    onClick={() => {
                      const p = prev.current!;
                      setResults(p.results);
                      setIdx(p.idx);
                      setExample(p.example);
                      setFailed(null);
                    }}
                  >
                    {t.prevCrate}
                  </button>
                ) : null}
              </div>
            </div>
          ) : (
            <EndCard
              t={t}
              example={example}
              taken={results.filter((r) => liked[trackKey(r)])}
              total={results.length}
              depth={depth}
              onDesk={() => {
                setDeskMini(false);
                setTimeout(() => askRef.current?.focus(), 0);
              }}
              onAgain={() => dig("again")}
              onDeeper={() => {
                const d = Math.min(5, depth + 1);
                setDepth(d);
                dig("deeper", null, d);
              }}
              onFirst={() => setIdx(0)}
            />
          )}
        </section>

        <footer className="credits">
          <span>
            {t.credits}{" "}
            <a href="https://www.deezer.com" target="_blank" rel="noopener">
              Deezer
            </a>
          </span>
          <span>{t.creditsEngine}</span>
        </footer>
      </div>

      <Bag
        t={t}
        open={bagOpen}
        onClose={closeBag}
        pile={pile}
        dislikes={disliked.size}
        onRemove={(r) => {
          const k = trackKey(r);
          setLiked(({ [k]: _, ...rest }) => rest);
          persistVote(r, null);
        }}
        onDig={() => dig("pile")}
        onReset={resetPile}
        busy={busy}
        sb={sb}
        viewer={viewer}
      />
      <div className="sr" aria-live="polite">
        {announce}
      </div>
      <div className="toast" data-off={toastMsg ? undefined : ""} role="status" aria-live="polite">
        {toastMsg}
      </div>
    </>
  );
}

// ───────────── Le disque, sa pochette et les disques derrière ─────────────
function Ghosts({ nexts, busy }: { nexts: Track[]; busy: boolean }) {
  const shown = nexts.slice(0, 3).reverse();
  return (
    <>
      {[0, 1, 2].map((i) => {
        const n = shown[i - (3 - shown.length)];
        const visible = n || (busy && i === 2);
        return <div key={i} className="ghost" style={{ background: n ? ghostBg(n) : "var(--paper-2)", opacity: visible ? undefined : 0 }} />;
      })}
    </>
  );
}

function RecordZone({
  track,
  nexts,
  busy,
  exit,
  playing,
  t,
  onDecide,
}: {
  track: Track;
  nexts: Track[];
  busy: boolean;
  exit: Exit;
  playing: boolean;
  t: Dict;
  onDecide: (v: 1 | -1 | 0) => void;
}) {
  const disc = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x0: number; dx: number } | null>(null);
  const [entering, setEntering] = useState(!reducedMotion());
  useEffect(() => {
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setEntering(false)));
    return () => cancelAnimationFrame(id);
  }, []);
  const d = Math.max(1, Math.min(5, Number(track.depth) || 3));
  const end = () => {
    const g = drag.current;
    drag.current = null;
    if (!g || !disc.current) return;
    disc.current.style.transition = "";
    disc.current.style.transform = "";
    if (g.dx > 90) onDecide(1);
    else if (g.dx < -90) onDecide(-1);
  };
  return (
    <div
      className="recordzone"
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        drag.current = { x0: e.clientX, dx: 0 };
        if (disc.current) disc.current.style.transition = "none";
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {}
      }}
      onPointerMove={(e) => {
        const g = drag.current;
        if (!g || !disc.current) return;
        g.dx = e.clientX - g.x0;
        disc.current.style.transform = `translateX(${g.dx}px) rotate(${g.dx / 30}deg)`;
      }}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <Ghosts nexts={nexts} busy={busy} />
      <div ref={disc} className={["disc", entering ? "enter" : "", exit ?? "", playing ? "playing" : ""].filter(Boolean).join(" ")}>
        <div className="vinyl" />
        <div className="sleeve">
          <Cover track={track} label={t.coverLabel(keyOf(track))} />
        </div>
        <div className="sticker" title={track.depthMeasured ? t.depthMeasured : t.depthEstimated}>
          <b>
            {track.depthMeasured === false ? "≈" : ""}C{d}
          </b>
          <small>{t.levels[d - 1][0]}</small>
        </div>
      </div>
    </div>
  );
}

const SOURCE_NAMES: Record<string, string> = { deezer: "Deezer", itunes: "Apple Music", musicbrainz: "MusicBrainz", discogs: "Discogs" };
const OFFICIAL: Record<string, RegExp> = {
  deezer: /^https:\/\/www\.deezer\.com\//,
  itunes: /^https:\/\/(music|itunes)\.apple\.com\//,
  musicbrainz: /^https:\/\/musicbrainz\.org\//,
  discogs: /^https:\/\/www\.discogs\.com\//,
};
function officialLink(r: Track): [string, string] | null {
  const s = r.source ?? (r.link?.includes("deezer.com") ? "deezer" : "");
  return s && r.link && OFFICIAL[s]?.test(r.link) ? [SOURCE_NAMES[s], r.link] : null;
}

function Info({
  t,
  track: r,
  pos,
  canPrev,
  onPrev,
  liked,
  disliked,
  playing,
  onPlay,
  onDecide,
  onMoreLike,
}: {
  t: Dict;
  track: Track;
  pos: string;
  canPrev: boolean;
  onPrev: () => void;
  liked: boolean;
  disliked: boolean;
  playing: boolean;
  onPlay: () => void;
  onDecide: (v: 1 | -1 | 0) => void;
  onMoreLike: () => void;
}) {
  const q = encodeURIComponent(`${r.artist} ${r.title}`);
  // Lien officiel du catalogue qui a confirmé la chanson, puis recherches sur les autres plateformes
  const links: [string, string][] = [];
  const official = officialLink(r);
  if (official && r.source !== "itunes") links.push(official);
  links.push(["YouTube", `https://www.youtube.com/results?search_query=${q}`], ["Spotify", `https://open.spotify.com/search/${q}`]);
  const apple = r.source === "itunes" && official ? official[1] : null;
  return (
    <div className="info">
      <div className="pos">
        <span>{pos}</span>
        <span className="nav">
          {canPrev && (
            <button className="textbtn" type="button" onClick={onPrev}>
              {t.prev}
            </button>
          )}
        </span>
      </div>
      <h2>{r.title}</h2>
      <p className="byline">
        {r.artist}
        <span> · {[r.year, r.country, r.genre].filter(Boolean).join(" · ")}</span>
        {r.verified === true && (
          <span className="check" title={t.verifiedTitle(SOURCE_NAMES[r.source ?? "deezer"], r.album ?? "")}>
            {t.verifiedOn(SOURCE_NAMES[r.source ?? "deezer"])}
          </span>
        )}
        {r.verified === false && (
          <span className="check no" title={t.unverifiedTitle}>
            {t.unverified}
          </span>
        )}
      </p>
      <p className="why">«{r.why}»</p>
      {r.bridge && (
        <p className="bridge">
          <b>{t.whyLabel}</b> {r.bridge}
        </p>
      )}
      {r.listeners ? <p className="listeners">{t.listeners(r.listeners)}</p> : null}
      <div className="acts">
        {r.preview && (
          <button className="act play" type="button" aria-pressed={playing} onClick={onPlay}>
            <Icon name="play" />
            {playing ? t.pause : t.listen}
          </button>
        )}
        {apple && (
          // Apple exige que ses extraits s'affichent à côté de son badge
          <a className="store-badge" href={apple} target="_blank" rel="noopener" aria-label={t.appleMusic}>
            {t.appleMusic}
          </a>
        )}
        <button className="act back" type="button" aria-pressed={disliked} onClick={() => onDecide(-1)}>
          <Icon name="back" />
          {disliked ? t.backed : t.back}
        </button>
        <button className="act skip" type="button" onClick={() => onDecide(0)}>
          <Icon name="skip" />
          {t.next}
        </button>
        <button className="act take" type="button" aria-pressed={liked} onClick={() => onDecide(1)}>
          <Icon name="take" />
          {liked ? t.inPile : t.take}
        </button>
      </div>
      <div className="subacts">
        <button className="textbtn" type="button" style={{ color: "var(--ink)" }} onClick={onMoreLike}>
          {t.moreLike}
        </button>
        {links.map(([n, u]) => (
          <a key={n} href={u} target="_blank" rel="noopener">
            {n}
          </a>
        ))}
      </div>
      <p className="kbd-hint">{t.kbdHint}</p>
    </div>
  );
}

function EndCard({
  t,
  example,
  taken,
  total,
  depth,
  onDesk,
  onAgain,
  onDeeper,
  onFirst,
}: {
  t: Dict;
  example: boolean;
  taken: Track[];
  total: number;
  depth: number;
  onDesk: () => void;
  onAgain: () => void;
  onDeeper: () => void;
  onFirst: () => void;
}) {
  return (
    <div className="endcard">
      <h2>{example ? t.endExampleTitle : t.endTitle}</h2>
      <p>{example ? t.endExampleText : taken.length ? t.endTook(taken.length, total) : t.endNone}</p>
      {taken.length > 0 && (
        <div className="mini-covers">
          {taken.map((r) => (
            <Cover key={keyOf(r)} track={r} size={120} label={keyOf(r)} />
          ))}
        </div>
      )}
      <div className="row">
        {example ? (
          <button className="dig" type="button" onClick={onDesk}>
            {t.goDesk}
          </button>
        ) : (
          <>
            <button className="dig" type="button" onClick={onAgain}>
              {t.anotherCrate}
            </button>
            {depth < 5 && (
              <button className="act" type="button" onClick={onDeeper}>
                {t.goDown(depth + 1)}
              </button>
            )}
            <button className="act" type="button" onClick={onFirst}>
              {t.firstDisc}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
