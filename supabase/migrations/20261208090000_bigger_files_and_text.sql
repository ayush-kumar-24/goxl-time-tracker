-- ---------------------------------------------------------------------
-- Room for real documents
--
-- The first caps were set when the assistant only read short notes. A roadmap
-- or a spec is tens of thousands of characters, and a PDF worth sharing in chat
-- is tens of megabytes, so each cap moves to what the platform underneath can
-- actually carry:
--
--   a document's stored text   20,000 -> 120,000 characters (~40 PDF pages)
--   a file in chat                25 -> 50 MB, Supabase Storage's own ceiling
--   a chat message             4,000 -> 10,000 characters
--
-- The limits are still limits. Storage refuses anything over 50 MB whatever we
-- write here, and text past 120,000 characters costs more to send to the model
-- on every call than the tail of a document is usually worth.
-- ---------------------------------------------------------------------

alter table public.docs drop constraint if exists docs_preview_length;
alter table public.docs add constraint docs_preview_length check (length(preview_text) <= 120000);

-- set_doc_text cuts to the same figure, so the page and the database agree.
-- Everything else about it is unchanged: you must be active, you must be able
-- to see the project, and empty text is still refused.
create or replace function public.set_doc_text(p_doc uuid, p_text text) returns integer
language plpgsql security definer set search_path = public as $$
declare d public.docs; v_text text;
begin
  if not public.is_active() then raise exception 'Your account is not active.'; end if;
  select * into d from public.docs where id = p_doc;
  if not found or not public.can_see_project(d.project_id) then raise exception 'Document not found.'; end if;
  v_text := btrim(coalesce(p_text, ''));
  if v_text = '' then raise exception 'There was no text to save.'; end if;
  v_text := left(v_text, 120000);
  update public.docs set preview_text = v_text, extracted_at = now() where id = p_doc;
  return length(v_text);
end $$;
revoke all on function public.set_doc_text(uuid, text) from public, anon;
grant execute on function public.set_doc_text(uuid, text) to authenticated;

alter table public.messages drop constraint if exists messages_file_size_max;
alter table public.messages add constraint messages_file_size_max
  check (file_size is null or (file_size > 0 and file_size <= 52428800));

alter table public.messages drop constraint if exists messages_body_check;
alter table public.messages add constraint messages_body_check
  check (length(body) <= 10000 and (length(body) >= 1 or file_path is not null));
