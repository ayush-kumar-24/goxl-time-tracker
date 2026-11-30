-- =====================================================================
-- The assistant's own tables.
--
-- Nothing here lets anyone see or change work they could not already see
-- or change: every row belongs to one person, and the Edge Function calls
-- the database with that person's own token, so Row Level Security still
-- decides everything.
--
--   ai_conversations / ai_messages  one chat thread and its messages
--   ai_usage                        tokens per person per day, for the cap
--   ai_suggestions                  "you could do this" cards, which the
--                                   person accepts or dismisses
-- =====================================================================
begin;

create table if not exists public.ai_conversations (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  title      text not null default 'New chat',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_conversations_user_idx on public.ai_conversations(user_id, updated_at desc);

create table if not exists public.ai_messages (
  id              bigint generated always as identity primary key,
  conversation_id uuid not null references public.ai_conversations(id) on delete cascade,
  user_id         uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  role            text not null check (role in ('user','assistant')),
  -- the API content blocks, so tool calls and their results survive a reload
  content         jsonb not null default '[]'::jsonb,
  created_at      timestamptz not null default now()
);
create index if not exists ai_messages_conv_idx on public.ai_messages(conversation_id, id);

create table if not exists public.ai_usage (
  user_id       uuid not null references public.profiles(id) on delete cascade,
  day           date not null default current_date,
  requests      integer not null default 0,
  input_tokens  bigint not null default 0,
  output_tokens bigint not null default 0,
  primary key (user_id, day)
);

create table if not exists public.ai_suggestions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  -- task: create this task. recurrence: make it repeat. log_time: time you seem to have missed.
  -- advice: nothing to create, just something worth knowing.
  kind        text not null check (kind in ('task','recurrence','log_time','advice')),
  title       text not null check (length(btrim(title)) > 0),
  body        text not null default '',
  -- what Accept would create; shape depends on kind, and is re-checked when accepted
  payload     jsonb not null default '{}'::jsonb,
  status      text not null default 'open' check (status in ('open','accepted','dismissed')),
  for_day     date not null default current_date,
  created_at  timestamptz not null default now(),
  acted_at    timestamptz,
  created_task_id uuid references public.tasks(id) on delete set null
);
create index if not exists ai_suggestions_user_idx on public.ai_suggestions(user_id, for_day desc, status);

alter table public.ai_conversations enable row level security;
alter table public.ai_messages      enable row level security;
alter table public.ai_usage         enable row level security;
alter table public.ai_suggestions   enable row level security;

-- Everything is private to the person it belongs to. A Super Admin reads nobody's chat.
drop policy if exists ai_conversations_own on public.ai_conversations;
create policy ai_conversations_own on public.ai_conversations for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists ai_messages_own on public.ai_messages;
create policy ai_messages_own on public.ai_messages for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists ai_usage_own on public.ai_usage;
create policy ai_usage_own on public.ai_usage for select to authenticated
  using (user_id = auth.uid() or public.is_super());
drop policy if exists ai_suggestions_own on public.ai_suggestions;
create policy ai_suggestions_own on public.ai_suggestions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

grant select, insert, update, delete on public.ai_conversations, public.ai_messages, public.ai_suggestions to authenticated;
grant select on public.ai_usage to authenticated;
revoke insert, update, delete on public.ai_usage from authenticated, anon;

-- The daily cap. Counted in tokens, not requests, because one long answer costs
-- far more than one short one. A Super Admin can change it in app_settings.
insert into public.app_settings(key, value) values ('ai_daily_token_cap', '300000')
  on conflict (key) do nothing;
insert into public.app_settings(key, value) values ('ai_enabled', 'true')
  on conflict (key) do nothing;

create or replace function public.ai_can_run() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_active()
     and coalesce((select value from public.app_settings where key = 'ai_enabled'), 'true') = 'true'
     and coalesce((select input_tokens + output_tokens from public.ai_usage
                    where user_id = auth.uid() and day = current_date), 0)
         < coalesce((select value::bigint from public.app_settings where key = 'ai_daily_token_cap'), 300000);
$$;

-- Written by the Edge Function after each model call, as the person.
create or replace function public.ai_record_usage(p_input bigint, p_output bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_active() then raise exception 'Your account is not active.'; end if;
  insert into public.ai_usage(user_id, day, requests, input_tokens, output_tokens)
    values (auth.uid(), current_date, 1, greatest(coalesce(p_input,0),0), greatest(coalesce(p_output,0),0))
  on conflict (user_id, day) do update
    set requests = ai_usage.requests + 1,
        input_tokens = ai_usage.input_tokens + greatest(coalesce(p_input,0),0),
        output_tokens = ai_usage.output_tokens + greatest(coalesce(p_output,0),0);
end $$;

-- Accepting a suggestion. The person is acting on their own work, so this creates
-- the task even for a role that cannot create tasks for other people; the assignee
-- is always the person accepting, and the project must be one they can already see.
create or replace function public.ai_accept_suggestion(p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare s public.ai_suggestions; v_project uuid; v_task uuid; v_due date; v_est numeric; v_prio text;
begin
  if not public.is_active() then raise exception 'Your account is not active.'; end if;
  select * into s from public.ai_suggestions where id = p_id and user_id = auth.uid();
  if not found then raise exception 'That suggestion is not yours.'; end if;
  if s.status <> 'open' then raise exception 'That suggestion was already handled.'; end if;

  if s.kind = 'task' then
    v_project := nullif(s.payload->>'project_id','')::uuid;
    if v_project is null or not public.can_see_project(v_project) then raise exception 'That project is not one you can see.'; end if;
    v_due  := nullif(s.payload->>'due_date','')::date;
    v_est  := coalesce(nullif(s.payload->>'est_hours','')::numeric, 1);
    v_prio := coalesce(nullif(s.payload->>'priority',''), 'medium');
    if v_prio not in ('urgent','high','medium','low') then v_prio := 'medium'; end if;
    if v_est <= 0 then v_est := 1; end if;
    insert into public.tasks(project_id, title, description, assignee_id, priority, est_hours, due_date, created_by)
      values (v_project, s.title, s.body, auth.uid(), v_prio, v_est, v_due, auth.uid())
      returning id into v_task;
  elsif s.kind = 'recurrence' then
    v_project := nullif(s.payload->>'project_id','')::uuid;
    if v_project is null or not public.can_see_project(v_project) then raise exception 'That project is not one you can see.'; end if;
    insert into public.task_recurrences(project_id, title, assignee_id, priority, est_hours, pattern, days_of_week, starts_on, created_by)
      values (v_project, s.title, auth.uid(),
              coalesce(nullif(s.payload->>'priority',''), 'medium'),
              greatest(coalesce(nullif(s.payload->>'est_hours','')::numeric, 1), 0.25),
              coalesce(nullif(s.payload->>'pattern',''), 'weekdays'),
              coalesce((select array_agg(x::smallint) from jsonb_array_elements_text(coalesce(s.payload->'days_of_week','[]'::jsonb)) x), '{}'),
              current_date, auth.uid());
    perform public.materialise_recurring_tasks(current_date);
  elsif s.kind = 'log_time' then
    perform public.log_time(nullif(s.payload->>'task_id','')::uuid,
                            coalesce(s.payload->>'note', s.title),
                            coalesce(nullif(s.payload->>'start','')::timestamptz, now() - interval '1 hour'),
                            coalesce(nullif(s.payload->>'minutes','')::int, 30));
  end if;   -- 'advice' creates nothing; accepting it just files it away

  update public.ai_suggestions set status = 'accepted', acted_at = now(), created_task_id = v_task where id = p_id;
  return v_task;
end $$;

create or replace function public.ai_dismiss_suggestion(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.ai_suggestions set status = 'dismissed', acted_at = now()
   where id = p_id and user_id = auth.uid() and status = 'open';
  if not found then raise exception 'That suggestion is not yours, or was already handled.'; end if;
end $$;

revoke all on function public.ai_can_run(), public.ai_record_usage(bigint, bigint),
  public.ai_accept_suggestion(uuid), public.ai_dismiss_suggestion(uuid) from public, anon;
grant execute on function public.ai_can_run(), public.ai_record_usage(bigint, bigint),
  public.ai_accept_suggestion(uuid), public.ai_dismiss_suggestion(uuid) to authenticated;

commit;
