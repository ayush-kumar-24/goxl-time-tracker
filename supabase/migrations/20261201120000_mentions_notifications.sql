-- =====================================================================
-- @mentions in chat, a notification bell, and unread-message tracking.
-- Apply AFTER the earlier migrations. Additive: nothing is removed.
--
-- messages.mentions  ids of people tagged in the message (sent by the page)
-- notifications      one row per person per mention; private to that person
-- chat_reads         when each person last read each channel (for unread badges)
--
-- A mention only notifies someone who is active and can see the channel, and
-- never the author. Everything else in the mentions list is ignored.
-- =====================================================================
begin;

alter table public.messages add column if not exists mentions uuid[] not null default '{}';
alter table public.messages drop constraint if exists messages_mentions_max;
alter table public.messages add constraint messages_mentions_max check (cardinality(mentions) <= 20);

create table if not exists public.notifications (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  kind       text not null default 'mention' check (kind in ('mention')),
  actor_id   uuid references public.profiles(id) on delete set null,
  channel    text not null,
  message_id bigint references public.messages(id) on delete cascade,
  excerpt    text not null default '',
  created_at timestamptz not null default now(),
  read_at    timestamptz
);
create index if not exists notifications_user_idx on public.notifications(user_id, created_at desc);
alter table public.notifications enable row level security;
revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
drop policy if exists notifications_read on public.notifications;
create policy notifications_read on public.notifications for select to authenticated
  using (user_id = auth.uid());
drop policy if exists notifications_mark_read on public.notifications;
create policy notifications_mark_read on public.notifications for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
-- No insert or delete from the app: rows are created by the trigger below.

create table if not exists public.chat_reads (
  user_id      uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  channel      text not null,
  last_read_at timestamptz not null default now(),
  primary key (user_id, channel)
);
alter table public.chat_reads enable row level security;
revoke all on public.chat_reads from anon, authenticated;
grant select, insert, update on public.chat_reads to authenticated;
drop policy if exists chat_reads_own on public.chat_reads;
create policy chat_reads_own on public.chat_reads for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.can_see_channel(channel));

-- Can a given person see a channel? (can_see_channel only answers for the caller.)
create or replace function public.user_can_see_channel(p_user uuid, p_channel text) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from public.profiles where id = p_user and status = 'active') then return false; end if;
  if p_channel = 'general' then return true; end if;
  begin
    return public.user_can_see_project(p_user, p_channel::uuid);
  exception when others then
    return false;
  end;
end $$;
revoke all on function public.user_can_see_channel(uuid, text) from public, anon, authenticated;

create or replace function public.messages_notify_mentions() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.notifications(user_id, actor_id, channel, message_id, excerpt)
  select distinct m, new.user_id, new.channel, new.id, left(new.body, 160)
    from unnest(new.mentions) as m
   where m is distinct from new.user_id
     and public.user_can_see_channel(m, new.channel);
  return new;
end $$;
drop trigger if exists messages_notify_mentions_trg on public.messages;
create trigger messages_notify_mentions_trg after insert on public.messages
  for each row when (cardinality(new.mentions) > 0)
  execute function public.messages_notify_mentions();
revoke all on function public.messages_notify_mentions() from public, anon, authenticated;

-- Live updates for the bell.
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;

commit;
