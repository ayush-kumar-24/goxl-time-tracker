-- =====================================================================
-- A task someone else puts on your plate should find you.
--
-- Notifications were for chat mentions only. Now a task assigned to you by
-- anyone else — by hand, by the assistant, or from the morning briefing —
-- also appears in the bell. Written by a trigger, not by the app, so it
-- cannot be faked and cannot be missed.
-- =====================================================================
begin;

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('mention', 'task_assigned'));
alter table public.notifications alter column channel set default '';
alter table public.notifications add column if not exists task_id uuid references public.tasks(id) on delete cascade;

-- Who did it: the person signed in, or on a row the scheduler created, whoever
-- set the task up. Never notify someone about their own doing.
create or replace function public.tasks_notify_assignee() returns trigger
language plpgsql security definer set search_path = public as $$
declare actor uuid;
begin
  if new.assignee_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.assignee_id is not distinct from old.assignee_id then return new; end if;
  actor := coalesce(auth.uid(), new.created_by);
  if new.assignee_id = actor then return new; end if;
  insert into public.notifications(user_id, kind, actor_id, channel, excerpt, task_id)
    values (new.assignee_id, 'task_assigned', actor, coalesce(new.project_id::text, ''), left(new.title, 200), new.id);
  return new;
end $$;

drop trigger if exists tasks_notify_assignee_trg on public.tasks;
create trigger tasks_notify_assignee_trg after insert or update of assignee_id on public.tasks
  for each row execute function public.tasks_notify_assignee();

commit;
