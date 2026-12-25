begin;

drop policy if exists emap_all on public.evidence_maps;
drop policy if exists emap_select on public.evidence_maps;

create policy emap_select on public.evidence_maps
  for select
  using (
    exists (
      select 1 from public.research_sessions s
      where s.id = evidence_maps.session_id
        and s.user_id = auth.uid()
    )
  );

revoke insert, update, delete on public.evidence_maps from anon, authenticated;
grant select on public.evidence_maps to anon, authenticated;
grant select, insert, update, delete on public.evidence_maps to service_role;

commit;
