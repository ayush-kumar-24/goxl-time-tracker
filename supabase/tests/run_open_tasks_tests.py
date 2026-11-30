"""Tasks are open to everyone on the project: rename, edit, complete, reopen, delete.
Run on a scratch Postgres with stubs.sql + schema.sql + all migrations.
Usage: python3 run_open_tasks_tests.py "host=127.0.0.1 port=5499 user=postgres dbname=t" """
import sys, uuid, psycopg2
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
mate = signup('mate@x.test', 'Mate'); other = signup('other@x.test', 'Other'); out = signup('out@x.test', 'Outsider')
as_user(boss)
for u, r in [(pm, 'pm'), (mate, 'member'), (other, 'member'), (out, 'member')]:
    q("select admin_set_status(%s,'active')", (str(u),)); q("select admin_set_role(%s,%s)", (str(u), r))
as_user(pm); p = q("insert into projects(name,created_by) values ('Alpha',%s) returning id", (str(pm),))[0][0]
as_user(boss)
q("select admin_set_project_access(%s,%s,true)", (str(p), str(mate)))
q("select admin_set_project_access(%s,%s,true)", (str(p), str(other)))
as_user(pm)
t = q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,'Outbox relay',%s,%s) returning id", (str(p), str(mate), str(pm)))[0][0]

print("\n--- anyone on the project can edit a task they are not assigned to ---")
as_user(other)
eq("rename", q("update tasks set title='Outbox relay v2' where id=%s returning title", (str(t),)), [('Outbox relay v2',)])
ok("estimate and description", lambda: q("update tasks set est_hours=6, description='notes' where id=%s", (str(t),)))
ok("priority and due date", lambda: q("update tasks set priority='urgent', due_date=current_date+3 where id=%s", (str(t),)))
ok("reassign to another member", lambda: q("update tasks set assignee_id=%s where id=%s", (str(other), str(t))))
refused("an empty title is still refused", lambda: q("update tasks set title='  ' where id=%s", (str(t),)), "tasks_title_check")
refused("the protected columns are still closed", lambda: q("update tasks set status='done' where id=%s", (str(t),)), "permission denied")
refused("a task still cannot be moved to another project", lambda: q("update tasks set project_id=%s where id=%s", (str(p), str(t))), "permission denied")

print("\n--- complete and reopen: no longer only the assignee or a manager ---")
as_user(mate); q("select start_timer(%s)", (str(t),))
as_user(other)
ok("a teammate completes it", lambda: q("select complete_task(%s)", (str(t),)))
admin()
eq("completion stopped the timer and set done_at",
   q("select status, done_at is not null, (select count(*) from time_entries where task_id=%s and ended_at is null) from tasks where id=%s", (str(t), str(t))), [('done', True, 0)])
as_user(other)
ok("a teammate reopens it", lambda: q("select reopen_task(%s)", (str(t),)))
eq("reopened task is todo", q("select status, done_at from tasks where id=%s", (str(t),)), [('todo', None)])

print("\n--- outside the project nothing changes ---")
as_user(out)
eq("an outsider cannot see the task", q("select count(*) from tasks where id=%s", (str(t),)), [(0,)])
eq("an outsider's rename matches no rows", q("update tasks set title='Hijacked' where id=%s returning id", (str(t),)), [])
refused("an outsider cannot complete it", lambda: q("select complete_task(%s)", (str(t),)), "Task not found")
eq("an outsider's delete matches no rows", q("delete from tasks where id=%s returning id", (str(t),)), [])

print("\n--- delete: anyone on the project, and the task's time goes with it ---")
as_user(mate); q("select start_timer(%s)", (str(t),)); q("select stop_timer()")
admin()
eq("the task has logged time", q("select count(*) > 0 from time_entries where task_id=%s", (str(t),)), [(True,)])
as_user(other)
eq("a teammate deletes the task", q("delete from tasks where id=%s returning id", (str(t),)), [(t,)])
admin()
eq("the task is gone", q("select count(*) from tasks where id=%s", (str(t),)), [(0,)])
eq("its time entries went with it", q("select count(*) from time_entries where task_id=%s", (str(t),)), [(0,)])

print("\nFAILED: %d" % fails); sys.exit(1 if fails else 0)
