-- Subsuelo : schéma de la base de données.
-- À coller une seule fois dans Supabase → SQL Editor → New query → Run.
--
-- Principe de sécurité : chaque personne ne voit et ne modifie que ses propres données
-- (Row Level Security). Les seules informations partagées entre utilisateurs passent par
-- deux fonctions qui ne renvoient que des totaux anonymes, jamais qui a voté quoi.

-- ─────────────────────────────── Profils ───────────────────────────────
create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  locale       text not null default 'es' check (locale in ('es', 'fr', 'en')),
  depth        smallint not null default 4 check (depth between 1 and 5),
  seeds        text[] not null default '{}' check (cardinality(seeds) <= 8),
  last_request text not null default '' check (char_length(last_request) <= 500),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- Un profil se crée tout seul à chaque nouvel utilisateur, anonyme ou non.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ─────────────────────────────── Votes ───────────────────────────────
-- value : 1 = me lo llevo, -1 = devuelto, 0 = pasado sin votar (señal débil)
create table public.votes (
  user_id    uuid not null references auth.users (id) on delete cascade,
  track_key  text not null check (char_length(track_key) <= 420),
  title      text not null check (char_length(title) <= 200),
  artist     text not null check (char_length(artist) <= 200),
  value      smallint not null check (value in (-1, 0, 1)),
  track      jsonb not null default '{}'::jsonb check (pg_column_size(track) <= 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, track_key)
);
create index votes_track_key_idx on public.votes (track_key) where value <> 0;

-- ─────────────────────────── Disques déjà vus ───────────────────────────
create table public.shown (
  user_id   uuid not null references auth.users (id) on delete cascade,
  track_key text not null check (char_length(track_key) <= 420),
  shown_at  timestamptz not null default now(),
  primary key (user_id, track_key)
);
create index shown_recent_idx on public.shown (user_id, shown_at desc);

-- ─────────────────────── Journal des fouilles (quota et coûts) ───────────────────────
create table public.excavations (
  id            bigint generated always as identity primary key,
  user_id       uuid not null references auth.users (id) on delete cascade,
  created_at    timestamptz not null default now(),
  mode          text not null,
  depth         smallint not null,
  locale        text not null,
  model         text not null,
  input_tokens  integer not null default 0,
  output_tokens integer not null default 0,
  kept          smallint not null default 0,
  dropped       smallint not null default 0
);
create index excavations_user_recent_idx on public.excavations (user_id, created_at desc);

-- ─────────────────────────── Row Level Security ───────────────────────────
alter table public.profiles    enable row level security;
alter table public.votes       enable row level security;
alter table public.shown       enable row level security;
alter table public.excavations enable row level security;

create policy "profil : lecture du sien"       on public.profiles for select using (id = auth.uid());
create policy "profil : modification du sien"  on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());

create policy "votes : lecture des siens"      on public.votes for select using (user_id = auth.uid());
create policy "votes : ajout des siens"        on public.votes for insert with check (user_id = auth.uid());
create policy "votes : modification des siens" on public.votes for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "votes : suppression des siens"  on public.votes for delete using (user_id = auth.uid());

create policy "vus : lecture des siens"        on public.shown for select using (user_id = auth.uid());
create policy "vus : ajout des siens"          on public.shown for insert with check (user_id = auth.uid());
create policy "vus : suppression des siens"    on public.shown for delete using (user_id = auth.uid());

-- Le journal se lit et s'écrit, mais ne s'efface pas : impossible de remettre son quota à zéro.
-- (La mise à jour sert seulement au serveur pour noter les jetons consommés en fin de fouille.)
create policy "fouilles : lecture des siennes" on public.excavations for select using (user_id = auth.uid());
create policy "fouilles : ajout des siennes"   on public.excavations for insert with check (user_id = auth.uid());
create policy "fouilles : bilan des siennes"   on public.excavations for update using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Les colonnes qu'une personne ne doit jamais pouvoir changer d'elle-même.
revoke update on public.excavations from authenticated;
grant update (model, input_tokens, output_tokens, kept, dropped) on public.excavations to authenticated;
revoke update on public.profiles from authenticated;
grant update (locale, depth, seeds, last_request, updated_at) on public.profiles to authenticated;

-- ─────────────────────────── Intelligence collective ───────────────────────────
-- 1. Signal communautaire : combien de gens ont gardé ou rendu chacun de ces disques.
create function public.community_signal(keys text[])
returns table (track_key text, likes integer, dislikes integer)
language sql stable security definer set search_path = '' as $$
  select v.track_key,
         count(*) filter (where v.value = 1)::integer,
         count(*) filter (where v.value = -1)::integer
  from public.votes v
  where v.track_key = any (keys[1:60]) and v.value <> 0
  group by v.track_key;
$$;

-- 2. Filtrage collaboratif : ce que gardent les gens qui ont gardé les mêmes disques que toi.
--    Seuls les disques gardés par au moins 2 de ces personnes sortent, pour que personne
--    ne puisse deviner les goûts d'un utilisateur précis.
create function public.kindred_likes(max_rows integer default 15)
returns table (title text, artist text, listeners integer)
language sql stable security definer set search_path = '' as $$
  with mine as (
    select track_key from public.votes where user_id = auth.uid() and value = 1
  ),
  seen as (
    select track_key from public.votes where user_id = auth.uid()
    union select track_key from public.shown where user_id = auth.uid()
  ),
  kin as (
    select v.user_id, count(*) as shared
    from public.votes v join mine m using (track_key)
    where v.value = 1 and v.user_id <> auth.uid()
    group by v.user_id
    order by shared desc
    limit 200
  )
  select max(v.title), max(v.artist), count(distinct v.user_id)::integer as listeners
  from public.votes v join kin k using (user_id)
  where v.value = 1 and v.track_key not in (select track_key from seen)
  group by v.track_key
  having count(distinct v.user_id) >= 2
  order by sum(k.shared) desc, listeners desc
  limit least(greatest(max_rows, 1), 30);
$$;

revoke all on function public.community_signal(text[]) from public, anon;
revoke all on function public.kindred_likes(integer) from public, anon;
grant execute on function public.community_signal(text[]) to authenticated;
grant execute on function public.kindred_likes(integer) to authenticated;

-- Garde la table « shown » à une taille raisonnable : 300 derniers disques par personne.
create function public.trim_shown() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.shown s
  where s.user_id = new.user_id
    and s.track_key not in (
      select track_key from public.shown where user_id = new.user_id order by shown_at desc limit 300
    );
  return null;
end $$;

create trigger shown_trim after insert on public.shown
  for each row execute function public.trim_shown();
