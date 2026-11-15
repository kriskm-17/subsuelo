import { excavar } from "@/lib/excavar";
import { supabaseStore } from "@/lib/store";
import { supabaseServer } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(request: Request) {
  const db = await supabaseServer();
  const { data } = await db.auth.getUser();
  const user = data.user ? { id: data.user.id, isAnonymous: Boolean(data.user.is_anonymous) } : null;
  return excavar(request, { user, store: supabaseStore(db), env: process.env });
}
