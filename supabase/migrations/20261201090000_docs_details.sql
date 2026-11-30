-- =====================================================================
-- Document details: a short description, file size and type.
-- Apply AFTER the earlier migrations. Additive: nothing is removed.
--
-- The uploader (or a Super Admin) can edit the description. No other
-- document column can be changed directly.
-- =====================================================================
begin;

alter table public.docs add column if not exists description text not null default '';
alter table public.docs drop constraint if exists docs_description_length;
alter table public.docs add constraint docs_description_length check (length(description) <= 1000);
alter table public.docs add column if not exists size_bytes bigint check (size_bytes is null or size_bytes >= 0);
alter table public.docs add column if not exists mime_type text not null default '';

-- Only the description can be edited, only by the uploader or a Super Admin,
-- and only while the document stays in a project they can see.
revoke update on public.docs from authenticated, anon;
grant update (description) on public.docs to authenticated;
drop policy if exists docs_update on public.docs;
create policy docs_update on public.docs for update to authenticated
  using ((owner_id = auth.uid() or public.is_super()) and public.can_see_project(project_id))
  with check ((owner_id = auth.uid() or public.is_super()) and public.can_see_project(project_id));

commit;
