// Tout ce que le moteur lit ou écrit dans Supabase, derrière une petite interface :
// la route réelle utilise supabaseStore, les tests utilisent une version en mémoire.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Profile } from "./motor.ts";

export interface Store {
  countSince(userId: string, sinceIso: string): Promise<number>;
  loadProfile(userId: string): Promise<Profile>;
  logStart(row: { user_id: string; mode: string; depth: number; locale: string; model: string }): Promise<number | null>;
  logEnd(id: number, patch: { model: string; input_tokens: number; output_tokens: number; kept: number; dropped: number }): Promise<void>;
  community(keys: string[]): Promise<Map<string, { likes: number; dislikes: number }>>;
  markShown(userId: string, keys: string[]): Promise<void>;
}

export function supabaseStore(db: SupabaseClient): Store {
  return {
    async countSince(userId, sinceIso) {
      const { count, error } = await db
        .from("excavations")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .gte("created_at", sinceIso);
      if (error) throw error;
      return count ?? 0;
    },

    async loadProfile(userId) {
      const [prof, votes, shown, kin] = await Promise.all([
        db.from("profiles").select("seeds").eq("id", userId).maybeSingle(),
        db.from("votes").select("title, artist, value").eq("user_id", userId).order("updated_at", { ascending: false }).limit(150),
        db.from("shown").select("track_key").eq("user_id", userId).order("shown_at", { ascending: false }).limit(300),
        db.rpc("kindred_likes", { max_rows: 15 }),
      ]);
      const v = (votes.data ?? []) as { title: string; artist: string; value: number }[];
      const k = (x: { title: string; artist: string }) => `${x.artist} – ${x.title}`;
      return {
        seeds: ((prof.data?.seeds as string[] | undefined) ?? []).slice(0, 8),
        liked: v.filter((x) => x.value === 1).slice(0, 30).map(k),
        disliked: v.filter((x) => x.value === -1).slice(0, 30).map(k),
        skipped: v.filter((x) => x.value === 0).slice(0, 20).map(k),
        // « shown » garde des clés normalisées : elles servent au filtre, et quelques-unes au modèle
        shown: ((shown.data ?? []) as { track_key: string }[]).map((s) => s.track_key),
        kindred: kin.error ? [] : ((kin.data ?? []) as Profile["kindred"]),
      };
    },

    async logStart(row) {
      const { data, error } = await db.from("excavations").insert(row).select("id").single();
      if (error) throw error;
      return (data?.id as number) ?? null;
    },

    async logEnd(id, patch) {
      await db.from("excavations").update(patch).eq("id", id);
    },

    async community(keys) {
      const out = new Map<string, { likes: number; dislikes: number }>();
      if (!keys.length) return out;
      const { data, error } = await db.rpc("community_signal", { keys });
      if (error) return out;
      for (const r of (data ?? []) as { track_key: string; likes: number; dislikes: number }[]) {
        out.set(r.track_key, { likes: r.likes, dislikes: r.dislikes });
      }
      return out;
    },

    async markShown(userId, keys) {
      if (!keys.length) return;
      await db.from("shown").upsert(
        keys.map((track_key) => ({ user_id: userId, track_key, shown_at: new Date().toISOString() })),
        { onConflict: "user_id,track_key" }
      );
    },
  };
}
