import { LOCALES, type Locale } from "../tracks.ts";

// Choisit la langue : d'abord celle que la personne a choisie (cookie),
// sinon la première que son navigateur préfère parmi es / fr / en, sinon l'espagnol.
export function pickLocale(cookie: string | undefined, acceptLanguage: string | null): Locale {
  if (cookie && LOCALES.includes(cookie as Locale)) return cookie as Locale;
  const prefs = (acceptLanguage ?? "")
    .split(",")
    .map((p) => {
      const [tag, q] = p.trim().split(";q=");
      return { lang: tag.slice(0, 2).toLowerCase(), q: q ? Number(q) : 1 };
    })
    .sort((a, b) => b.q - a.q);
  for (const p of prefs) if (LOCALES.includes(p.lang as Locale)) return p.lang as Locale;
  return "es";
}
