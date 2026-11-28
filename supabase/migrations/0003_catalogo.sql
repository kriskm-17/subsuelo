-- Subsuelo, mise à jour 3 : catalogue vérifié et votes à l'épreuve de la triche.
-- À coller une fois dans Supabase → SQL Editor → New query → Run (après 0001 et 0002).
--
-- Trois idées :
-- 1. Le serveur tient son propre catalogue de chansons vérifiées (Deezer, Apple, MusicBrainz,
--    Discogs). Seul le serveur peut y écrire : personne ne peut y glisser un faux titre.
-- 2. Seul le serveur peut noter qu'un disque a été montré à quelqu'un. Un vote ne compte pour
--    la communauté que si le disque a vraiment été montré à cette personne.
-- 3. Les votes des visiteurs anonymes pèsent moins : créer des comptes en boucle ne suffit plus
--    à faire couler ou gonfler un disque.

-- ─────────────────────────── 1. Le catalogue ───────────────────────────
create table public.catalog (
  track_key      text primary key check (char_length(track_key) <= 420),
  found          boolean not null,               -- false = cherché partout, introuvable
  title          text not null default '',
  artist         text not null default '',
  album          text not null default '',
  year           text not null default '',
  source         text not null default '' check (source in ('', 'deezer', 'itunes', 'musicbrainz', 'discogs')),
  preview        text not null default '',
  link           text not null default '',
  popularity     integer,                         -- « rank » de Deezer, quand on l'a
  depth          smallint check (depth between 1 and 5),
  depth_measured boolean not null default false,  -- true = calculée, false = estimée par le modèle
  checked_at     timestamptz not null default now()
);

alter table public.catalog enable row level security;
-- Lecture libre pour les personnes connectées ; aucune écriture : seul le serveur
-- (clé service_role, qui contourne ces règles) remplit le catalogue.
create policy "catalogue : lecture" on public.catalog for select to authenticated using (true);

-- ─────────────── 2. « Déjà vus » : écrits uniquement par le serveur ───────────────
drop policy if exists "vus : ajout des siens" on public.shown;
revoke insert, update on public.shown from authenticated;

-- ─────────────── 3. Poids d'un vote ───────────────
-- 1 pour un compte avec courriel, 0,25 pour un visiteur anonyme, 0 si le disque
-- ne lui a jamais été montré par le serveur.
create function public.vote_weight(p_user uuid, p_track text)
returns real
language sql stable security definer set search_path = '' as $$
  select case
    when not exists (select 1 from public.shown s where s.user_id = p_user and s.track_key = p_track) then 0
    when coalesce((select u.is_anonymous from auth.users u where u.id = p_user), true) then 0.25
    else 1
  end::real;
$$;
revoke all on function public.vote_weight(uuid, text) from public, anon, authenticated;

-- Signal communautaire, pondéré. listeners = personnes réelles qui l'ont gardé (après l'avoir vu).
drop function if exists public.community_signal(text[]);
create function public.community_signal(keys text[])
returns table (track_key text, likes real, dislikes real, listeners integer)
language sql stable security definer set search_path = '' as $$
  with w as (
    select v.track_key, v.value, public.vote_weight(v.user_id, v.track_key) as weight
    from public.votes v
    where v.track_key = any (keys[1:60]) and v.value <> 0
  )
  select track_key,
         coalesce(sum(weight) filter (where value = 1), 0)::real,
         coalesce(sum(weight) filter (where value = -1), 0)::real,
         (count(*) filter (where value = 1 and weight > 0))::integer
  from w
  group by track_key;
$$;

-- Filtrage collaboratif, version 2 :
-- · similarité de Jaccard (part de goûts en commun), pour qu'un gros votant ne domine pas ;
-- · les refus comptent : un voisin qui a rendu ce que tu aimes s'éloigne ;
-- · pénalité de popularité, pour ne pas ramener tout le monde vers les mêmes tubes ;
-- · titres et artistes tirés du catalogue vérifié, jamais du texte écrit par d'autres.
drop function if exists public.kindred_likes(integer);
create function public.kindred_likes(max_rows integer default 15)
returns table (title text, artist text, listeners integer)
language sql stable security definer set search_path = '' as $$
  with valid as (
    select v.user_id, v.track_key, v.value, public.vote_weight(v.user_id, v.track_key) as weight
    from public.votes v
    where v.value <> 0
  ),
  mine as (select track_key, value from valid where user_id = auth.uid() and weight > 0),
  my_likes as (select count(*) as n from mine where value = 1),
  seen as (
    select track_key from public.votes where user_id = auth.uid()
    union select track_key from public.shown where user_id = auth.uid()
  ),
  their_likes as (
    select user_id, count(*) as n from valid where value = 1 and weight > 0 and user_id <> auth.uid() group by user_id
  ),
  kin as (
    select o.user_id,
           max(o.weight) as weight,
           count(*) filter (where o.value = 1 and m.value = 1) as shared,
           count(*) filter (where o.value <> m.value) as clashes
    from valid o join mine m using (track_key)
    where o.user_id <> auth.uid() and o.weight > 0
    group by o.user_id
  ),
  scored as (
    select k.user_id,
           k.weight * (k.shared - k.clashes)::real
             / greatest((select n from my_likes) + t.n - k.shared, 1) as sim
    from kin k join their_likes t using (user_id)
    where k.shared > k.clashes
    order by sim desc
    limit 200
  ),
  popularity as (
    select track_key, count(*) as fans from valid where value = 1 and weight > 0 group by track_key
  )
  select c.title, c.artist, count(distinct v.user_id)::integer as listeners
  from valid v
  join scored s using (user_id)
  join public.catalog c on c.track_key = v.track_key and c.found
  join popularity p on p.track_key = v.track_key
  where v.value = 1 and v.weight > 0 and v.track_key not in (select track_key from seen)
  group by c.track_key, c.title, c.artist, p.fans
  having count(distinct v.user_id) >= 2
  order by sum(s.sim) / ln(2 + p.fans) desc
  limit least(greatest(max_rows, 1), 30);
$$;

revoke all on function public.community_signal(text[]) from public, anon;
revoke all on function public.kindred_likes(integer) from public, anon;
grant execute on function public.community_signal(text[]) to authenticated;
grant execute on function public.kindred_likes(integer) to authenticated;
