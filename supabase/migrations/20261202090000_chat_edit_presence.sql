-- =====================================================================
-- Edit and delete chat messages; who is online.
-- Apply AFTER the earlier migrations. Additive: nothing is removed.
--
-- Editing: only the author, only the text. edited_at is set automatically.
-- Deleting: the author, or a Super Admin. Notifications for a deleted
-- message go with it.
-- Presence: the page calls touch_presence() about once a minute while it is
-- open; someone counts as online if they were seen in the last few minutes.
-- =====================================================================
begin;

alter table public.messages add column if not exists edited_at timestamptz;

revoke update, delete on public.messages from authenticated, anon;
grant update (body) on public.messages to authenticated;
grant delete on public.messages to authenticated;

drop policy if exists messages_update on public.messages;
create policy messages_update on public.messages for update to authenticated
  using (user_id = auth.uid() and public.is_active())
  with check (user_id = auth.uid() and public.can_see_channel(channel));

drop policy if exists messages_delete on public.messages;
create policy messages_delete on public.messages for delete to authenticated
  using ((user_id = auth.uid() and public.is_active()) or public.is_super());

create or replace function public.messages_mark_edited() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.body is distinct from old.body then new.edited_at := now(); end if;
  return new;
end $$;
drop trigger if exists messages_mark_edited_trg on public.messages;
create trigger messages_mark_edited_trg before update on public.messages
  for each row execute function public.messages_mark_edited();

alter table public.profiles add column if not exists last_seen_at timestamptz;

create or replace function public.touch_presence() returns void
language sql security definer set search_path = public as $$
  update public.profiles set last_seen_at = now() where id = auth.uid() and status = 'active';
$$;
revoke all on function public.touch_presence() from public, anon;
grant execute on function public.touch_presence() to authenticated;

commit;
