// Pochettes génératives : chaque chanson a sa propre pochette, toujours la même,
// tirée de son artiste et de son titre. Aucune image externe, aucun droit d'auteur.
import { keyOf, type Track } from "./tracks.ts";

const PALS = [
  ["#e9dcc3", "#d2462a", "#1f3a5f", "#e8a33d", "#1b1b1b"],
  ["#1e2a24", "#d9c27a", "#b5462f", "#6e8f74", "#f2ead8"],
  ["#f1e4d0", "#2c6e6a", "#e07b39", "#3a2e4f", "#201a1a"],
  ["#2b2140", "#f2b134", "#e2574c", "#4fb0a5", "#f6efe3"],
  ["#d8e0d2", "#c0392b", "#22223a", "#e6b31e", "#111111"],
  ["#3b1f1a", "#e8c39e", "#c4573a", "#7aa095", "#f4ead9"],
  ["#f4efe6", "#0f6b5b", "#f05d23", "#f5c518", "#1a1a1a"],
  ["#13294b", "#f4d35e", "#ee964b", "#f95738", "#faf0ca"],
  ["#efe3e0", "#8e2c48", "#2f5d8a", "#e9a03b", "#1c1418"],
  ["#22302f", "#e4572e", "#f3a712", "#a8c686", "#f1ece2"],
];

function hash(s: string) {
  let x = 2166136261;
  for (let i = 0; i < s.length; i++) {
    x ^= s.charCodeAt(i);
    x = Math.imul(x, 16777619);
  }
  return x >>> 0;
}

function rng(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type T = Pick<Track, "title" | "artist">;
export const palOf = (r: T) => PALS[hash(keyOf(r)) % PALS.length];
export const catOf = (r: T) => "SUB-" + ((hash(keyOf(r)) % 9000) + 1000);
export const ghostBg = (r: T) => {
  const P = palOf(r);
  return `linear-gradient(135deg,${P[1]} 0 40%,${P[2]} 40% 70%,${P[0]} 70%)`;
};

export function drawCover(cv: HTMLCanvasElement, r: T, size = 600) {
  const W = size;
  cv.width = cv.height = W;
  const c = cv.getContext("2d");
  if (!c) return;
  const seed = hash(keyOf(r));
  const R = rng(seed);
  const P = palOf(r);
  const k = W / 600;
  const pick = () => P[1 + Math.floor(R() * 3)];
  c.fillStyle = P[0];
  c.fillRect(0, 0, W, W);
  const style = (seed >>> 4) % 5;
  if (style === 0) {
    // Cercles
    for (let i = 0; i < 7; i++) {
      c.beginPath();
      c.arc(R() * W, R() * W * 0.85, (40 + R() * 200) * k, 0, Math.PI * 2);
      if (R() < 0.35) {
        c.lineWidth = (6 + R() * 14) * k;
        c.strokeStyle = pick();
        c.stroke();
      } else {
        c.fillStyle = pick();
        c.globalAlpha = 0.92;
        c.fill();
        c.globalAlpha = 1;
      }
    }
  } else if (style === 1) {
    // Bandes inclinées
    c.save();
    c.translate(W / 2, W / 2);
    c.rotate((R() - 0.5) * 1.4);
    let y = -W;
    while (y < W) {
      const h = (14 + R() * 90) * k;
      c.fillStyle = R() < 0.3 ? P[0] : pick();
      c.fillRect(-W, y, W * 2, h);
      y += h;
    }
    c.restore();
  } else if (style === 2) {
    // Grille
    const n = 3 + Math.floor(R() * 3);
    const s = W / n;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        if (R() < 0.3) continue;
        c.fillStyle = pick();
        const p = R() < 0.5 ? 0 : 6 * k;
        c.fillRect(i * s + p, j * s + p, s - 2 * p, s - 2 * p);
      }
  } else if (style === 3) {
    // Rayons
    const cx = W * (0.3 + R() * 0.4);
    const cy = W * (0.3 + R() * 0.4);
    const n = 12 + Math.floor(R() * 14);
    for (let i = 0; i < n; i++) {
      c.beginPath();
      c.moveTo(cx, cy);
      c.arc(cx, cy, W * 1.5, (i / n) * Math.PI * 2, ((i + 0.5) / n) * Math.PI * 2);
      c.fillStyle = i % 2 ? P[1] : P[2];
      c.fill();
    }
    c.beginPath();
    c.arc(cx, cy, (50 + R() * 70) * k, 0, Math.PI * 2);
    c.fillStyle = P[3];
    c.fill();
  } else {
    // Initiale géante
    c.fillStyle = P[1];
    c.font = `${Math.round(W * 1.05)}px Anton, Impact, sans-serif`;
    c.textBaseline = "alphabetic";
    const ch = (r.title || "?").trim().charAt(0).toUpperCase();
    c.fillText(ch, W * (-0.05 + R() * 0.2), W * 0.98);
    c.fillStyle = P[2];
    c.fillRect(0, W * (0.12 + R() * 0.3), W, (16 + R() * 30) * k);
    c.beginPath();
    c.arc(W * 0.78, W * 0.28, 70 * k, 0, Math.PI * 2);
    c.fillStyle = P[3];
    c.fill();
  }
  // Bande de la pochette : artiste et numéro de catalogue
  const band = 66 * k;
  c.fillStyle = P[0];
  c.fillRect(0, W - band, W, band);
  c.fillStyle = P[4];
  c.font = `600 ${Math.round(22 * k)}px "Instrument Sans", system-ui, sans-serif`;
  c.textBaseline = "middle";
  let a = (r.artist || "").toUpperCase();
  while (c.measureText(a).width > W * 0.62 && a.length > 3) a = a.slice(0, -2) + "…";
  c.fillText(a, 24 * k, W - band / 2);
  c.font = `${Math.round(15 * k)}px "JetBrains Mono", monospace`;
  c.textAlign = "right";
  c.fillText(catOf(r), W - 22 * k, W - band / 2);
  c.textAlign = "left";
}
