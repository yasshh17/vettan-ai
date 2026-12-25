begin;

create table if not exists public.message_sources (
  id          uuid primary key default gen_random_uuid(),
  message_id  uuid not null references public.messages(id) on delete cascade,
  session_id  uuid not null references public.research_sessions(id) on delete cascade,
  position    integer not null check (position >= 0),
  url         text not null,
  title       text not null default '',
  excerpt     text not null default '',
  created_at  timestamptz not null default now(),
  unique (message_id, position)
);

create index if not exists idx_message_sources_session_id
  on public.message_sources (session_id);

create table if not exists public.evidence_maps (
  message_id  uuid primary key references public.messages(id) on delete cascade,
  session_id  uuid not null references public.research_sessions(id) on delete cascade,
  status      text not null check (status in ('building', 'ready', 'no_map', 'failed')),
  map         jsonb,
  error       text,
  model       text,
  attempts    integer not null default 0,
  started_at  timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists idx_evidence_maps_session_id
  on public.evidence_maps (session_id);

alter table public.message_sources enable row level security;
alter table public.evidence_maps   enable row level security;

drop policy if exists msrc_all on public.message_sources;
drop policy if exists emap_all on public.evidence_maps;

create policy msrc_all on public.message_sources
  for all
  using (
    exists (
      select 1 from public.research_sessions s
      where s.id = message_sources.session_id
        and s.user_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1
      from public.research_sessions s
      join public.messages m on m.session_id = s.id
      where s.id = message_sources.session_id
        and m.id = message_sources.message_id
        and s.user_id = auth.uid()
    )
  );

create policy emap_all on public.evidence_maps
  for all
  using (
    exists (
      select 1 from public.research_sessions s
      where s.id = evidence_maps.session_id
        and s.user_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1
      from public.research_sessions s
      join public.messages m on m.session_id = s.id
      where s.id = evidence_maps.session_id
        and m.id = evidence_maps.message_id
        and s.user_id = auth.uid()
    )
  );

grant select, insert, update, delete
  on public.message_sources, public.evidence_maps
  to anon, authenticated, service_role;

commit;
