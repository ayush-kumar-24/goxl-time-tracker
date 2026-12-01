-- =====================================================================
-- The morning briefing: suggestions a lead can accept for other people.
--
-- Until now a suggestion was always for the person it belonged to. A lead
-- planning the day needs to propose work for the team, so a suggestion can
-- now name who it is for, and accepting it creates that person's task —
-- but only if the lead could have created it by hand, which means the
-- 'addTask' permission and a project they can both see.
-- =====================================================================
begin;

alter table public.ai_suggestions add column if not exists for_user uuid references public.profiles(id) on delete cascade;
alter table public.ai_suggestions add column if not exists batch uuid;
create index if not exists ai_suggestions_batch_idx on public.ai_suggestions(user_id, batch);

-- What the briefing said, kept so the morning's reading is not lost when the
-- cards are accepted. Private to the person who asked for it.
create table if not exists public.ai_briefings (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  for_day    date not null default current_date,
  summary    text not null default '',
  people     jsonb not null default '[]'::jsonb,
  batch      uuid,
  created_at timestamptz not null default now()
);
create index if not exists ai_briefings_user_idx on public.ai_briefings(user_id, for_day desc);
alter table public.ai_briefings enable row level security;
drop policy if exists ai_briefings_own on public.ai_briefings;
create policy ai_briefings_own on public.ai_briefings for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, delete on public.ai_briefings to authenticated;

-- Accepting: for yourself as before, or for someone else when you may create
-- their tasks. The assignee must be active and able to see the project; the
-- tasks_assignee_guard trigger refuses anything else.
create or replace function public.ai_accept_suggestion(p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare s public.ai_suggestions; v_project uuid; v_task uuid; v_for uuid; v_due date; v_est numeric; v_prio text;
begin
  if not public.is_active() then raise exception 'Your account is not active.'; end if;
  select * into s from public.ai_suggestions where id = p_id and user_id = auth.uid();
  if not found then raise exception 'That suggestion is not yours.'; end if;
  if s.status <> 'open' then raise exception 'That suggestion was already handled.'; end if;

  v_for := coalesce(s.for_user, auth.uid());
  if v_for <> auth.uid() and not public.has_perm('addTask') then
    raise exception 'Your role cannot create tasks for other people.';
  end if;

  if s.kind = 'task' then
    v_project := nullif(s.payload->>'project_id','')::uuid;
    if v_project is null or not public.can_see_project(v_project) then raise exception 'That project is not one you can see.'; end if;
    v_due  := nullif(s.payload->>'due_date','')::date;
    v_est  := coalesce(nullif(s.payload->>'est_hours','')::numeric, 1);
    v_prio := coalesce(nullif(s.payload->>'priority',''), 'medium');
    if v_prio not in ('urgent','high','medium','low') then v_prio := 'medium'; end if;
    if v_est <= 0 then v_est := 1; end if;
    insert into public.tasks(project_id, title, description, assignee_id, priority, est_hours, due_date, created_by)
      values (v_project, s.title, s.body, v_for, v_prio, v_est, v_due, auth.uid())
      returning id into v_task;
  elsif s.kind = 'recurrence' then
    v_project := nullif(s.payload->>'project_id','')::uuid;
    if v_project is null or not public.can_see_project(v_project) then raise exception 'That project is not one you can see.'; end if;
    insert into public.task_recurrences(project_id, title, assignee_id, priority, est_hours, pattern, days_of_week, starts_on, created_by)
      values (v_project, s.title, v_for,
              coalesce(nullif(s.payload->>'priority',''), 'medium'),
              greatest(coalesce(nullif(s.payload->>'est_hours','')::numeric, 1), 0.25),
              coalesce(nullif(s.payload->>'pattern',''), 'weekdays'),
              coalesce((select array_agg(x::smallint) from jsonb_array_elements_text(coalesce(s.payload->'days_of_week','[]'::jsonb)) x), '{}'),
              current_date, auth.uid());
    perform public.materialise_recurring_tasks(current_date);
  elsif s.kind = 'log_time' then
    if v_for <> auth.uid() then raise exception 'Time can only be logged for yourself.'; end if;
    perform public.log_time(nullif(s.payload->>'task_id','')::uuid,
                            coalesce(s.payload->>'note', s.title),
                            coalesce(nullif(s.payload->>'start','')::timestamptz, now() - interval '1 hour'),
                            coalesce(nullif(s.payload->>'minutes','')::int, 30));
  end if;   -- 'advice' creates nothing; accepting it just files it away

  update public.ai_suggestions set status = 'accepted', acted_at = now(), created_task_id = v_task where id = p_id;
  return v_task;
end $$;

-- "Add them all" in the morning: every open suggestion of one batch, in one go.
-- One that cannot be created stops nothing; it stays open with the rest handled.
create or replace function public.ai_accept_batch(p_batch uuid) returns table(suggestion uuid, task uuid, error text)
language plpgsql security definer set search_path = public as $$
declare r record; t uuid;
begin
  if not public.is_active() then raise exception 'Your account is not active.'; end if;
  for r in select id from public.ai_suggestions
            where user_id = auth.uid() and batch = p_batch and status = 'open' and kind in ('task','recurrence')
            order by created_at
  loop
    begin
      t := public.ai_accept_suggestion(r.id);
      suggestion := r.id; task := t; error := null; return next;
    exception when others then
      suggestion := r.id; task := null; error := sqlerrm; return next;
    end;
  end loop;
end $$;

revoke all on function public.ai_accept_batch(uuid) from public, anon;
grant execute on function public.ai_accept_batch(uuid) to authenticated;

commit;
