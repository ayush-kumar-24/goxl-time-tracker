"""The assistant's own tables: private conversations, the daily cap, and suggestions
you can accept. Run on a scratch Postgres with stubs.sql + schema.sql + all migrations.
Usage: python3 run_assistant_tests.py "host=127.0.0.1 port=5499 user=postgres dbname=t" """
import sys, uuid, json, psycopg2
conn = psycopg2.connect(sys.argv[1]); conn.autocommit = True
cur = conn.cursor(); fails = 0
def as_user(uid):
    cur.execute("reset role"); cur.execute("select set_config('request.jwt.claim.sub', %s, false)", (str(uid),)); cur.execute("set role authenticated")
def admin(): cur.execute("reset role")
def q(sql, args=None):
    cur.execute(sql, args); return cur.fetchall() if cur.description else None
def eq(name, got, want):
    global fails
    if got == want: print(f"PASS {name}")
    else: print(f"FAIL {name}: got {got!r} want {want!r}"); fails += 1
def ok(name, fn):
    global fails
    try: r = fn(); print(f"PASS {name}"); return r
    except psycopg2.Error as e:
        print(f"FAIL {name}: {(e.pgerror or str(e)).strip()[:160]}"); fails += 1
def refused(name, fn, expect):
    global fails
    try: fn(); print(f"FAIL {name}: expected refusal '{expect}' but it succeeded"); fails += 1
    except psycopg2.Error as e:
        msg = e.pgerror or str(e)
        if expect.lower() in msg.lower(): print(f"PASS {name} (refused: {expect})")
        else: print(f"FAIL {name}: refused, but with: {msg.strip()[:160]}"); fails += 1
def signup(email, name):
    admin(); u = uuid.uuid4()
    cur.execute("insert into auth.users(id,email,raw_user_meta_data) values (%s,%s,%s::jsonb)", (str(u), email, '{"full_name":"%s"}' % name)); return u

boss = signup('boss@x.test', 'Boss'); pm = signup('pm@x.test', 'PM')
mate = signup('mate@x.test', 'Mate'); nosy = signup('nosy@x.test', 'Nosy'); pend = signup('pend@x.test', 'Pending')
as_user(boss)
for u, r in [(pm, 'pm'), (mate, 'member'), (nosy, 'member')]:
    q("select admin_set_status(%s,'active')", (str(u),)); q("select admin_set_role(%s,%s)", (str(u), r))
as_user(pm)
p = q("insert into projects(name,created_by) values ('Alpha',%s) returning id", (str(pm),))[0][0]
secret = q("insert into projects(name,created_by) values ('Secret',%s) returning id", (str(pm),))[0][0]
as_user(boss); q("select admin_set_project_access(%s,%s,true)", (str(p), str(mate)))

print("\n--- conversations are private ---")
as_user(mate)
conv = ok("start a chat", lambda: q("insert into ai_conversations(user_id,title) values (%s,'My day') returning id", (str(mate),)))[0][0]
ok("store a message", lambda: q("insert into ai_messages(conversation_id,user_id,role,content) values (%s,%s,'user',%s::jsonb)",
                                (str(conv), str(mate), json.dumps([{"type": "text", "text": "what is pending?"}]))))
as_user(nosy)
eq("a teammate sees no chats of theirs", q("select count(*) from ai_conversations"), [(0,)])
eq("and no messages", q("select count(*) from ai_messages"), [(0,)])
eq("their delete matches nothing", q("delete from ai_conversations where id=%s returning id", (str(conv),)), [])
as_user(boss)
eq("not even a Super Admin reads the chat", q("select count(*) from ai_messages"), [(0,)])
as_user(mate)
refused("a chat cannot be filed under someone else",
        lambda: q("insert into ai_conversations(user_id,title) values (%s,'Theirs')", (str(nosy),)), "row-level security")

print("\n--- the daily cap ---")
as_user(mate)
eq("the assistant may run", q("select ai_can_run()"), [(True,)])
ok("usage is recorded", lambda: q("select ai_record_usage(1000,500)"))
ok("and added up", lambda: q("select ai_record_usage(2000,500)"))
eq("two requests, 4000 tokens", q("select requests, input_tokens+output_tokens from ai_usage where user_id=%s and day=current_date", (str(mate),)), [(2, 4000)])
admin(); q("update app_settings set value='3500' where key='ai_daily_token_cap'")
as_user(mate)
eq("over the cap, it stops", q("select ai_can_run()"), [(False,)])
admin(); q("update app_settings set value='300000' where key='ai_daily_token_cap'")
as_user(mate)
eq("raising the cap lets it run again", q("select ai_can_run()"), [(True,)])
admin(); q("update app_settings set value='false' where key='ai_enabled'")
as_user(mate); eq("the kill switch stops everyone", q("select ai_can_run()"), [(False,)])
admin(); q("update app_settings set value='true' where key='ai_enabled'")
as_user(nosy)
eq("usage of others is not readable", q("select count(*) from ai_usage where user_id=%s", (str(mate),)), [(0,)])
refused("usage cannot be written by hand",
        lambda: q("insert into ai_usage(user_id,day) values (%s,current_date)", (str(nosy),)), "permission denied")

print("\n--- accepting a suggestion ---")
as_user(mate)
s_task = q("insert into ai_suggestions(user_id,kind,title,body,payload) values (%s,'task','Write the release notes','You closed four tasks with no notes.',%s::jsonb) returning id",
           (str(mate), json.dumps({"project_id": str(p), "priority": "high", "est_hours": 2})))[0][0]
tid = ok("Accept creates the task", lambda: q("select ai_accept_suggestion(%s)", (str(s_task),)))[0][0]
eq("it is theirs, in that project, with the priority asked for",
   q("select title, assignee_id::text, project_id::text, priority, est_hours from tasks where id=%s", (str(tid),)),
   [('Write the release notes', str(mate), str(p), 'high', 2)])
eq("the card is marked accepted",
   q("select status, created_task_id::text from ai_suggestions where id=%s", (str(s_task),)), [('accepted', str(tid))])
refused("it cannot be accepted twice", lambda: q("select ai_accept_suggestion(%s)", (str(s_task),)), "already handled")

print("\n--- a member can accept a task for themselves even without addTask ---")
as_user(mate)
refused("they still cannot create tasks by hand",
        lambda: q("insert into tasks(project_id,title,created_by) values (%s,'By hand',%s)", (str(p), str(mate))), "row-level security")

print("\n--- a suggestion cannot reach a project they cannot see ---")
as_user(mate)
s_bad = q("insert into ai_suggestions(user_id,kind,title,payload) values (%s,'task','Peek',%s::jsonb) returning id",
          (str(mate), json.dumps({"project_id": str(secret)})))[0][0]
refused("Accept refuses it", lambda: q("select ai_accept_suggestion(%s)", (str(s_bad),)), "not one you can see")
eq("and the card stays open", q("select status from ai_suggestions where id=%s", (str(s_bad),)), [('open',)])

print("\n--- the other kinds ---")
as_user(mate)
s_rec = q("insert into ai_suggestions(user_id,kind,title,payload) values (%s,'recurrence','Daily stand-up',%s::jsonb) returning id",
          (str(mate), json.dumps({"project_id": str(p), "pattern": "weekdays"})))[0][0]
ok("Accept sets up the repeat", lambda: q("select ai_accept_suggestion(%s)", (str(s_rec),)))
eq("the repeat is theirs and active",
   q("select title, pattern, active, assignee_id::text from task_recurrences where created_by=%s", (str(mate),)),
   [('Daily stand-up', 'weekdays', True, str(mate))])
s_log = q("insert into ai_suggestions(user_id,kind,title,payload) values (%s,'log_time','Two hours on the relay you never timed',%s::jsonb) returning id",
          (str(mate), json.dumps({"task_id": str(tid), "start": "2026-11-29T09:00:00Z", "minutes": 120})))[0][0]
ok("Accept logs the time", lambda: q("select ai_accept_suggestion(%s)", (str(s_log),)))
eq("it is stored as a manual entry of two hours",
   q("select source, round(extract(epoch from (ended_at-started_at))/60) from time_entries where task_id=%s and source='manual'", (str(tid),)),
   [('manual', 120)])
s_adv = q("insert into ai_suggestions(user_id,kind,title) values (%s,'advice','You log time in one big block at the end of the day') returning id", (str(mate),))[0][0]
eq("advice creates nothing", q("select ai_accept_suggestion(%s)", (str(s_adv),)), [(None,)])

print("\n--- dismissing, and other people's cards ---")
as_user(mate)
s_x = q("insert into ai_suggestions(user_id,kind,title) values (%s,'advice','Not now') returning id", (str(mate),))[0][0]
ok("dismiss works", lambda: q("select ai_dismiss_suggestion(%s)", (str(s_x),)))
eq("it is marked dismissed", q("select status from ai_suggestions where id=%s", (str(s_x),)), [('dismissed',)])
refused("dismissing twice is refused", lambda: q("select ai_dismiss_suggestion(%s)", (str(s_x),)), "already handled")
as_user(nosy)
eq("a teammate sees none of their cards", q("select count(*) from ai_suggestions"), [(0,)])
refused("and cannot accept one", lambda: q("select ai_accept_suggestion(%s)", (str(s_bad),)), "not yours")

print("\n--- an account waiting for approval gets nothing ---")
as_user(pend)
eq("the assistant will not run", q("select ai_can_run()"), [(False,)])
refused("and usage cannot be recorded", lambda: q("select ai_record_usage(1,1)"), "not active")

print("\nFAILED: %d" % fails); sys.exit(1 if fails else 0)
