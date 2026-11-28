import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Le serveur lui-même, avec la clé service_role (ou « secret key ») de Supabase.
// Elle contourne les règles de sécurité : elle ne doit JAMAIS arriver dans le navigateur,
// d'où l'absence du préfixe NEXT_PUBLIC_. Ne sert qu'au catalogue et aux disques montrés.
let admin: SupabaseClient | null = null;
export function supabaseAdmin(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  if (!admin) admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return admin;
}
