"""A task someone else assigns to you reaches your bell.
Run on a scratch Postgres with stubs.sql + schema.sql + all migrations.
Usage: python3 run_tasknotif_tests.py "host=127.0.0.1 port=5499 user=postgres dbname=t" """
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
def signup(email, name):
    admin(); u = uuid.uuid4()
    cur.execute("insert into auth.users(id,email,raw_user_meta_data) values (%s,%s,%s::jsonb)", (str(u), email, '{"full_name":"%s"}' % name)); return u

boss = signup('boss@x.test','Boss'); lead = signup('lead@x.test','Lead'); mate = signup('mate@x.test','Mate'); other = signup('other@x.test','Other')
as_user(boss)
for u, r in [(lead,'pm'), (mate,'member'), (other,'member')]:
    q("select admin_set_status(%s,'active')", (str(u),)); q("select admin_set_role(%s,%s)", (str(u), r))
as_user(lead); p = q("insert into projects(name,created_by) values ('Alpha',%s) returning id", (str(lead),))[0][0]
as_user(boss)
q("select admin_set_project_access(%s,%s,true)", (str(p), str(mate)))
q("select admin_set_project_access(%s,%s,true)", (str(p), str(other)))

print("\n--- a task for someone else ---")
as_user(lead)
t = q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,'Ship the relay',%s,%s) returning id", (str(p), str(mate), str(lead)))[0][0]
admin()
eq("the assignee is told, with the task and who did it",
   q("select user_id::text, kind, actor_id::text, excerpt, task_id::text from notifications where task_id=%s", (str(t),)),
   [(str(mate), 'task_assigned', str(lead), 'Ship the relay', str(t))])

print("\n--- your own task is not news ---")
as_user(lead)
t2 = q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,'My own work',%s,%s) returning id", (str(p), str(lead), str(lead)))[0][0]
admin()
eq("nothing is written", q("select count(*) from notifications where task_id=%s", (str(t2),)), [(0,)])

print("\n--- handing a task over ---")
as_user(lead)
q("update tasks set assignee_id=%s where id=%s", (str(other), str(t)))
admin()
eq("the new assignee is told too",
   q("select user_id::text from notifications where task_id=%s order by id", (str(t),)), [(str(mate),), (str(other),)])
as_user(lead)
q("update tasks set title='Ship the relay v2' where id=%s", (str(t),))
admin()
eq("editing anything else is silent", q("select count(*) from notifications where task_id=%s", (str(t),)), [(2,)])
as_user(lead)
q("update tasks set assignee_id=%s where id=%s", (str(other), str(t)))
admin()
eq("re-saving the same assignee is silent too", q("select count(*) from notifications where task_id=%s", (str(t),)), [(2,)])

print("\n--- who can read it ---")
as_user(mate)
eq("the assignee sees their own", q("select count(*) from notifications"), [(1,)])
as_user(lead)
eq("the person who assigned it sees none of it", q("select count(*) from notifications"), [(0,)])
as_user(boss)
eq("not even a Super Admin", q("select count(*) from notifications"), [(0,)])

print("\n--- the bell rows cannot be forged ---")
as_user(lead)
try:
    q("insert into notifications(user_id,kind,channel,excerpt) values (%s,'task_assigned','','Fake')", (str(mate),))
    print("FAIL a notification cannot be written by hand: it succeeded"); fails += 1
except psycopg2.Error as e:
    print("PASS a notification cannot be written by hand (refused)" if 'permission denied' in (e.pgerror or str(e)).lower()
          else "FAIL unexpected: " + (e.pgerror or str(e))[:120])

print("\n--- the briefing's own batch notifies each person ---")
as_user(lead)
import json
b = uuid.uuid4()
for who, title in [(mate, 'Morning one'), (other, 'Morning two')]:
    q("""insert into ai_suggestions(user_id,kind,title,payload,for_user,batch)
         values (%s,'task',%s,%s::jsonb,%s,%s)""",
      (str(lead), title, json.dumps({'project_id': str(p)}), str(who), str(b)))
q("select * from ai_accept_batch(%s)", (str(b),))
admin()
eq("both people were told",
   q("""select n.user_id::text from notifications n join tasks t on t.id=n.task_id
        where t.title like 'Morning %%' order by t.title"""), [(str(mate),), (str(other),)])

print("\nFAILED: %d" % fails); sys.exit(1 if fails else 0)
