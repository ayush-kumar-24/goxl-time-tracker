"""Everyone adds their own work: a member creates their own task and starts its timer.
Run on a scratch Postgres with stubs.sql + schema.sql + all migrations.
Usage: python3 run_owntasks_tests.py "host=127.0.0.1 port=5499 user=postgres dbname=t" """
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

boss = signup('boss@x.test','Boss'); lead = signup('lead@x.test','Lead')
mate = signup('mate@x.test','Mate'); other = signup('other@x.test','Other'); out = signup('out@x.test','Outsider')
as_user(boss)
for u, r in [(lead,'pm'), (mate,'member'), (other,'member'), (out,'member')]:
    q("select admin_set_status(%s,'active')", (str(u),)); q("select admin_set_role(%s,%s)", (str(u), r))
as_user(lead)
p = q("insert into projects(name,created_by) values ('Alpha',%s) returning id", (str(lead),))[0][0]
shut = q("insert into projects(name,created_by) values ('Closed',%s) returning id", (str(lead),))[0][0]
as_user(boss)
q("select admin_set_project_access(%s,%s,true)", (str(p), str(mate)))
q("select admin_set_project_access(%s,%s,true)", (str(p), str(other)))

print("\n--- a member writes down their own work ---")
as_user(mate)
eq("the role still cannot create tasks for others", q("select has_perm('addTask')"), [(False,)])
t = ok("but their own task goes in",
       lambda: q("""insert into tasks(project_id,title,assignee_id,created_by,est_hours,priority)
                    values (%s,'Write the migration',%s,%s,2,'high') returning id""",
                 (str(p), str(mate), str(mate))))[0][0]
admin()
eq("it is theirs, in that project",
   q("select title, assignee_id::text, created_by::text, status from tasks where id=%s", (str(t),)),
   [('Write the migration', str(mate), str(mate), 'todo')])

print("\n--- and starts working on it ---")
as_user(mate)
e = ok("the timer starts", lambda: q("select start_timer(%s)", (str(t),)))[0][0]
admin()
eq("the task moved to doing and the clock is running",
   q("""select (select status from tasks where id=%s),
               (select ended_at is null from time_entries where id=%s)""", (str(t), str(e))), [('doing', True)])
as_user(mate); q("select stop_timer()")
ok("and they can finish it", lambda: q("select complete_task(%s)", (str(t),)))

print("\n--- what a member still cannot do ---")
as_user(mate)
refused("a task for somebody else",
        lambda: q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,'Yours',%s,%s)",
                  (str(p), str(other), str(mate))), "row-level security")
refused("a task for nobody",
        lambda: q("insert into tasks(project_id,title,created_by) values (%s,'Unowned',%s)",
                  (str(p), str(mate))), "row-level security")
# The assignee guard runs before the policy and says the clearer thing: you cannot be
# the assignee of a task in a project you cannot see.
refused("a task in a project they cannot see",
        lambda: q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,'Peek',%s,%s)",
                  (str(shut), str(mate), str(mate))), "active team member")
refused("a task filed under someone else's name",
        lambda: q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,'Not mine',%s,%s)",
                  (str(p), str(mate), str(lead))), "row-level security")
refused("a task that starts out done",
        lambda: q("insert into tasks(project_id,title,assignee_id,created_by,status) values (%s,'Pre-done',%s,%s,'done')",
                  (str(p), str(mate), str(mate))), "permission denied")
as_user(out)
refused("someone with no access to the project",
        lambda: q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,'Mine',%s,%s)",
                  (str(p), str(out), str(out))), "active team member")

print("\n--- a lead still plans for the team ---")
as_user(lead)
ok("a task for a member", lambda: q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,'For Mate',%s,%s)",
                                    (str(p), str(mate), str(lead))))
ok("and an unassigned one", lambda: q("insert into tasks(project_id,title,created_by) values (%s,'Nobody yet',%s)",
                                      (str(p), str(lead))))

print("\n--- a member's own repeating task, and their own daily log ---")
as_user(mate)
ok("a repeat for themselves",
   lambda: q("""insert into task_recurrences(project_id,title,assignee_id,pattern,created_by)
                values (%s,'Stand-up',%s,'weekdays',%s)""", (str(p), str(mate), str(mate))))
ok("time they forgot", lambda: q("select log_time(null,'Reading the spec',now() - interval '2 hours',45)"))

print("\nFAILED: %d" % fails); sys.exit(1 if fails else 0)
