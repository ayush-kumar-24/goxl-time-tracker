-- ---------------------------------------------------------------------
-- Files in chat
--
-- A message may now carry one file: a PDF somebody wants the channel to read,
-- a screenshot, a sheet. The rule is the channel's own rule — anyone who can
-- see the channel can share a file in it and open what others shared. That is
-- deliberately not the docs rule: uploading to Docs needs the uploadDoc
-- permission, because a document is a lasting record of a project; a file in
-- chat is part of the conversation, and a member who cannot upload documents
-- can still answer a question with a screenshot.
--
-- The file itself lives in its own private bucket, one folder per channel, so
-- the storage policy can ask exactly the same question as the message policy.
-- ---------------------------------------------------------------------

alter table public.messages add column if not exists file_path text;
alter table public.messages add column if not exists file_name text;
alter table public.messages add column if not exists file_type text;
alter table public.messages add column if not exists file_size bigint;

-- A message used to need words. One with a file does not.
alter table public.messages drop constraint if exists messages_body_check;
alter table public.messages add constraint messages_body_check
  check (length(body) <= 4000 and (length(body) >= 1 or file_path is not null));

-- 25 MB, the same ceiling the page enforces before it starts uploading.
alter table public.messages drop constraint if exists messages_file_size_max;
alter table public.messages add constraint messages_file_size_max
  check (file_size is null or (file_size > 0 and file_size <= 26214400));

-- A file belongs to the channel it was sent in: <channel>/<uuid>-<file name>.
-- 'general' is a channel too, so this takes text, not a project id.
create or replace function public.can_see_channel_path(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare ch text;
begin
  ch := (storage.foldername(p_name))[1];
  if ch is null or ch = '' then return false; end if;
  return public.can_see_channel(ch);
end $$;
revoke all on function public.can_see_channel_path(text) from public, anon;
grant execute on function public.can_see_channel_path(text) to authenticated;

insert into storage.buckets (id, name, public) values ('chat-files', 'chat-files', false)
on conflict (id) do nothing;

drop policy if exists chat_files_read on storage.objects;
create policy chat_files_read on storage.objects for select to authenticated
  using (bucket_id = 'chat-files' and public.can_see_channel_path(name));

drop policy if exists chat_files_insert on storage.objects;
create policy chat_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-files' and public.can_see_channel_path(name));

-- Your own file, or a Super Admin clearing up. Deleting the message does not
-- delete the object by itself; the page removes it when you delete your message.
drop policy if exists chat_files_delete on storage.objects;
create policy chat_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'chat-files' and (owner = auth.uid() or public.is_super()));

-- The file fields are set once, when the message is sent. Editing a message
-- still only rewrites its words.
revoke update on public.messages from authenticated, anon;
grant update (body) on public.messages to authenticated;
