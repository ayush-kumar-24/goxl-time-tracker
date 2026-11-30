"""Extra parallel timers stay private until the task is done.
Run on a scratch Postgres with stubs.sql + schema.sql + all migrations applied.
Usage: python3 run_hidden_tests.py "host=127.0.0.1 port=5499 user=postgres dbname=t" """
import sys, uuid, psycopg2
conn = psycopg2.connect(sys.argv[1]); conn.autocommit = True
cur = conn.cursor(); fails = 0
def as_user(uid):
    cur.execute("reset role"); cur.execute("select set_config('request.jwt.claim.sub', %s, false)", (str(uid),)); cur.execute("set role authenticated")
def admin(): cur.execute("reset role")
def q(sql, args=None):
    cur.execute(sql, args); return cur.fetchall() if cur.description else None
def ok(name, fn):
    global fails
    try: r = fn(); print(f"PASS {name}"); return r
    except psycopg2.Error as e: print(f"FAIL {name}: {(e.pgerror or str(e)).strip()[:160]}"); fails += 1
def eq(name, got, want):
    global fails
    if got == want: print(f"PASS {name}")
    else: print(f"FAIL {name}: got {got!r} want {want!r}"); fails += 1
def signup(email, name):
    admin(); u = uuid.uuid4()
    cur.execute("insert into auth.users(id,email,raw_user_meta_data) values (%s,%s,%s::jsonb)", (str(u), email, '{"full_name":"%s"}' % name)); return u
def seen_by(viewer, owner, running_only=False):
    """What `viewer` can read of `owner`'s timers: sorted task titles or notes."""
    as_user(viewer)
    rows = q("""select coalesce(t.title, e.note) from time_entries e left join tasks t on t.id = e.task_id
                where e.user_id = %s""" + (" and e.ended_at is null" if running_only else ""), (str(owner),))
    return sorted(r[0] for r in rows)
def status(title):
    admin(); return q("select status from tasks where title=%s", (title,))[0][0]

boss = signup('boss@x.test', 'Boss'); ayush = signup('ayush@x.test', 'Ayush'); mate = signup('mate@x.test', 'Mate')
as_user(boss)
for u, r in [(ayush, 'project_lead'), (mate, 'member')]:
    q("select admin_set_status(%s,'active')", (str(u),)); q("select admin_set_role(%s,%s)", (str(u), r))
as_user(ayush)
p = q("insert into projects(name,created_by) values ('Alpha',%s) returning id", (str(ayush),))[0][0]
as_user(boss); q("select admin_set_project_access(%s,%s,true)", (str(p), str(mate)))
as_user(ayush)
for n in ('A', 'B', 'C'):
    q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,%s,%s,%s)", (str(p), n, str(ayush), str(ayush)))
mt = q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,'M',%s,%s) returning id", (str(p), str(mate), str(ayush)))[0][0]
tid = lambda n: (admin(), q("select id from tasks where title=%s", (n,))[0][0])[1]
admin(); q("update profiles set max_parallel_timers=3 where id=%s", (str(ayush),))

print("\n--- Three timers: the team sees only the first ---")
import time
as_user(ayush); q("select start_timer(%s)", (str(tid('A')),)); time.sleep(0.01)
as_user(ayush); q("select start_timer(%s)", (str(tid('B')),)); time.sleep(0.01)
as_user(ayush); q("select start_general_timer('Client call')")
eq("Ayush sees all three of his timers", seen_by(ayush, ayush, True), ['A', 'B', 'Client call'])
eq("a teammate sees only the first one", seen_by(mate, ayush, True), ['A'])
eq("a Super Admin also sees only the first one", seen_by(boss, ayush, True), ['A'])
eq("the visible task is In progress", status('A'), 'doing')
eq("the hidden task stays Ready", status('B'), 'todo')
admin()
eq("the later timers are marked hidden", q("select count(*) from time_entries where user_id=%s and hidden", (str(ayush),)), [(2,)])

print("\n--- Completing a hidden task makes it visible ---")
as_user(ayush); q("select complete_task(%s)", (str(tid('B')),))
eq("B is done", status('B'), 'done')
eq("the team now sees B's time, and still only A running", seen_by(mate, ayush), ['A', 'B'])
eq("only one ongoing for the team", seen_by(mate, ayush, True), ['A'])

print("\n--- When the visible timer stops, the next one becomes visible ---")
admin(); a_entry = q("select id from time_entries where user_id=%s and task_id=%s and ended_at is null", (str(ayush), str(tid('A'))))[0][0]
as_user(ayush); q("select stop_timer_entry(%s)", (str(a_entry),))
eq("the team now sees the general timer as the ongoing one", seen_by(mate, ayush, True), ['Client call'])
eq("A's paused time is still visible (it was the visible timer)", 'A' in seen_by(mate, ayush), True)

print("\n--- A hidden timer that becomes visible moves its task to In progress ---")
as_user(ayush); q("select start_timer(%s)", (str(tid('C')),))
eq("C starts hidden behind the general timer", (seen_by(mate, ayush, True), status('C')), (['Client call'], 'todo'))
admin(); g = q("select id from time_entries where user_id=%s and task_id is null and ended_at is null", (str(ayush),))[0][0]
as_user(ayush); q("select stop_timer_entry(%s)", (str(g),))
eq("the stopped general timer is visible to the team", 'Client call' in seen_by(mate, ayush), True)
eq("C is now the ongoing one the team sees", seen_by(mate, ayush, True), ['C'])
eq("and C moved to In progress", status('C'), 'doing')

print("\n--- A hidden task paused before it is done stays private ---")
as_user(ayush); q("select start_timer(%s)", (str(tid('A')),))   # A again, hidden behind C
admin(); a2 = q("select id from time_entries where user_id=%s and task_id=%s and ended_at is null", (str(ayush), str(tid('A'))))[0][0]
eq("the second A timer is hidden", q("select hidden from time_entries where id=%s", (str(a2),)), [(True,)])
as_user(ayush); q("select stop_timer_entry(%s)", (str(a2),))
as_user(mate)
eq("its paused time is not visible to the team", q("select count(*) from time_entries where id=%s", (str(a2),)), [(0,)])
as_user(ayush); q("select complete_task(%s)", (str(tid('A')),))
as_user(mate)
eq("after A is done, that time becomes visible", q("select count(*) from time_entries where id=%s", (str(a2),)), [(1,)])

print("\n--- People with one timer are unaffected ---")
as_user(mate); q("select start_timer(%s)", (str(mt),))
eq("Ayush sees his teammate's timer as usual", seen_by(ayush, mate, True), ['M'])
admin()
eq("their timers are never hidden", q("select count(*) from time_entries where user_id=%s and hidden", (str(mate),)), [(0,)])
as_user(mate)
q("update time_entries set hidden=true where user_id=%s", (str(mate),))   # no update policy: matches no rows
admin()
eq("a person cannot mark their own timer hidden (direct update changes nothing)", q("select count(*) from time_entries where user_id=%s and hidden", (str(mate),)), [(0,)])
print("\nFAILED: %d" % fails); sys.exit(1 if fails else 0)
