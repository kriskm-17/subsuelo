"use client";
import { useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Dict } from "@/lib/i18n/dict";
import { keyOf, type Track } from "@/lib/tracks";
import { Cover } from "./Cover";

export interface Viewer {
  id: string;
  isAnonymous: boolean;
  email: string | null;
}

interface Props {
  t: Dict;
  open: boolean;
  onClose: () => void;
  pile: Track[];
  dislikes: number;
  onRemove: (t: Track) => void;
  onDig: () => void;
  onReset: () => void;
  busy: boolean;
  sb: SupabaseClient | null;
  viewer: Viewer | null;
}

// Le tiroir « Ma pile » : les disques gardés, et le compte.
export function Bag({ t, open, onClose, pile, dislikes, onRemove, onDig, onReset, busy, sb, viewer }: Props) {
  const ref = useRef<HTMLElement>(null);
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (e.key !== "Tab" || !ref.current) return;
      const f = [...ref.current.querySelectorAll<HTMLElement>("button:not([disabled]),input,a[href]")];
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      } else if (!ref.current.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!armed) return;
    const id = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(id);
  }, [armed]);

  if (!open) return null;
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="bag" ref={ref} aria-label={t.bag} role="dialog" aria-modal="true">
        <header>
          <h2>{t.bag}</h2>
          <button className="closebtn" type="button" aria-label={t.close} onClick={onClose}>
            ×
          </button>
        </header>
        <div className="bag-scroll">
          <ul>
            {!pile.length && (
              <li className="empty" style={{ display: "block" }}>
                {t.bagEmpty}
              </li>
            )}
            {pile.map((r) => (
              <li key={keyOf(r)}>
                <Cover track={r} size={120} />
                <div style={{ minWidth: 0 }}>
                  <b>{r.title}</b>
                  <span>
                    {r.artist}
                    {r.year ? ` · ${r.year}` : ""}
                  </span>
                </div>
                <button type="button" aria-label={`${t.bagRemove}: ${keyOf(r)}`} onClick={() => onRemove(r)}>
                  ×
                </button>
              </li>
            ))}
          </ul>
          <Account t={t} sb={sb} viewer={viewer} />
        </div>
        <footer>
          {dislikes > 0 && <p className="dislikes">{t.bagDislikes(dislikes)}</p>}
          <button className="dig" type="button" disabled={!pile.length || busy} onClick={onDig}>
            {t.bagDig}
          </button>
          <button
            className="textbtn"
            type="button"
            onClick={() => {
              if (!armed) return setArmed(true);
              setArmed(false);
              onReset();
            }}
          >
            {armed ? t.bagResetConfirm : t.bagReset}
          </button>
        </footer>
      </aside>
    </>
  );
}

// Compte : un visiteur anonyme peut garder sa pile avec son courriel, ou se connecter.
function Account({ t, sb, viewer }: { t: Dict; sb: SupabaseClient | null; viewer: Viewer | null }) {
  const [email, setEmail] = useState("");
  const [mode, setMode] = useState<"save" | "signin">("save");
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  if (!sb || !viewer) return null;
  const redirect = typeof window !== "undefined" ? `${window.location.origin}/auth/callback` : undefined;

  if (!viewer.isAnonymous) {
    return (
      <section className="account">
        <p>{t.accSignedAs(viewer.email ?? "")}</p>
        <div>
          <button
            className="textbtn"
            type="button"
            onClick={async () => {
              await sb.auth.signOut();
              window.location.reload();
            }}
          >
            {t.accSignOut}
          </button>
        </div>
      </section>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const v = email.trim();
    if (!v) return;
    setStatus("sending");
    const { error } =
      mode === "save"
        ? await sb.auth.updateUser({ email: v }, { emailRedirectTo: redirect })
        : await sb.auth.signInWithOtp({ email: v, options: { emailRedirectTo: redirect, shouldCreateUser: false } });
    setStatus(error ? "error" : "sent");
  };

  return (
    <section className="account">
      <h3>{mode === "save" ? t.accSaveTitle : t.accHave}</h3>
      <p>{mode === "save" ? t.accSaveText : t.accSignInText}</p>
      {status === "sent" ? (
        <p className="ok" role="status">
          {mode === "save" ? t.accSentSave : t.accSentSignIn}
        </p>
      ) : (
        <form onSubmit={submit}>
          <input
            id="acc-email"
            type="email"
            required
            autoComplete="email"
            placeholder={t.accEmail}
            aria-label={t.accEmail}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <button className="dig small" type="submit" disabled={status === "sending"}>
            {mode === "save" ? t.accSave : t.accSignIn}
          </button>
        </form>
      )}
      {status === "error" && (
        <p className="err" role="alert">
          {t.accFail}
        </p>
      )}
      <div>
        <button
          className="textbtn"
          type="button"
          onClick={() => {
            setMode(mode === "save" ? "signin" : "save");
            setStatus("idle");
          }}
        >
          {mode === "save" ? t.accHave : t.accSaveTitle}
        </button>
      </div>
    </section>
  );
}
