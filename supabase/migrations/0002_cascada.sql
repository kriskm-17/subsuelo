-- Subsuelo, mise à jour 2 : la cascade de moteurs.
-- Le serveur note maintenant quel moteur a servi chaque fouille (groq, gemini…).
-- À coller une fois dans Supabase → SQL Editor → New query → Run.
-- (Inutile si tu installes Subsuelo de zéro : 0001 l'inclut déjà.)
grant update (model) on public.excavations to authenticated;
