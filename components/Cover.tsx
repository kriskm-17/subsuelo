"use client";
import { useEffect, useRef } from "react";
import { drawCover } from "@/lib/cover";
import type { Track } from "@/lib/tracks";

// Une pochette dessinée sur un canvas. Se redessine quand les polices sont chargées,
// pour que le nom de l'artiste sur la bande utilise la bonne typographie.
export function Cover({ track, size = 600, label, className }: { track: Pick<Track, "title" | "artist">; size?: number; label?: string; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    drawCover(cv, track, size);
    let alive = true;
    document.fonts?.ready.then(() => alive && ref.current && drawCover(ref.current, track, size));
    return () => {
      alive = false;
    };
  }, [track.title, track.artist, size]);
  return <canvas ref={ref} className={className} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

export const ICON = {
  back: <path d="M6 6l12 12M18 6L6 18" />,
  take: <path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" />,
  skip: <path d="M9 6l6 6-6 6" />,
  play: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="2.5" />
    </>
  ),
};

export function Icon({ name }: { name: keyof typeof ICON }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {ICON[name]}
    </svg>
  );
}
