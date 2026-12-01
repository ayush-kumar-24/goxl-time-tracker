-- =====================================================================
-- Documents the assistant can actually read.
--
-- Until now only .txt, .md and .csv files had their text stored, so a
-- roadmap in PDF, Word or PowerPoint was a file nobody could search and
-- the assistant could not use. The text is extracted in the browser, by
-- the person who can already open the file, and saved here.
--
-- preview_text itself stays closed to direct writes; it goes through
-- set_doc_text(), which checks the project and caps the length.
-- =====================================================================
begin;

alter table public.docs add column if not exists extracted_at timestamptz;
alter table public.docs drop constraint if exists docs_preview_length;
alter table public.docs add constraint docs_preview_length check (length(preview_text) <= 20000);

-- Anyone who can see the project may fill in a document's text: they can open
-- the file by hand anyway, and a document nobody has read is a document the
-- assistant cannot answer from.
create or replace function public.set_doc_text(p_doc uuid, p_text text) returns integer
language plpgsql security definer set search_path = public as $$
declare d public.docs; v_text text;
begin
  if not public.is_active() then raise exception 'Your account is not active.'; end if;
  select * into d from public.docs where id = p_doc;
  if not found or not public.can_see_project(d.project_id) then raise exception 'Document not found.'; end if;
  v_text := btrim(coalesce(p_text, ''));
  if v_text = '' then raise exception 'There was no text to save.'; end if;
  v_text := left(v_text, 20000);
  update public.docs set preview_text = v_text, extracted_at = now() where id = p_doc;
  return length(v_text);
end $$;

revoke all on function public.set_doc_text(uuid, text) from public, anon;
grant execute on function public.set_doc_text(uuid, text) to authenticated;

commit;
