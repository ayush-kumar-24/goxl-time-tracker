"""Document details: description, size, type. Run on a scratch Postgres with stubs.sql + schema.sql + all migrations.
Usage: python3 run_docs_tests.py "host=127.0.0.1 port=5499 user=postgres dbname=t" """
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

boss = signup('boss@x.test', 'Boss'); up = signup('up@x.test', 'Uploader'); mate = signup('mate@x.test', 'Mate'); out = signup('out@x.test', 'Outsider')
as_user(boss)
for u, r in [(up, 'pm'), (mate, 'member'), (out, 'member')]:
    q("select admin_set_status(%s,'active')", (str(u),)); q("select admin_set_role(%s,%s)", (str(u), r))
as_user(up); p = q("insert into projects(name,created_by) values ('Alpha',%s) returning id", (str(up),))[0][0]
as_user(boss); q("select admin_set_project_access(%s,%s,true)", (str(p), str(mate)))
as_user(up)
d = q("insert into docs(project_id,name,file_type,owner_id,storage_path,size_bytes,mime_type) values (%s,'deck.pptx','pptx',%s,'x/deck.pptx',2048,'application/vnd.openxmlformats-officedocument.presentationml.presentation') returning id", (str(p), str(up)))[0][0]
eq("a new document starts with no description", q("select description, size_bytes from docs where id=%s", (str(d),)), [('', 2048)])
eq("the uploader adds a description", q("update docs set description='Launch plan for Ally' where id=%s returning description", (str(d),)), [('Launch plan for Ally',)])
as_user(mate)
eq("a teammate reads it", q("select description from docs where id=%s", (str(d),)), [('Launch plan for Ally',)])
eq("a teammate cannot change it (no rows match)", q("update docs set description='changed' where id=%s returning id", (str(d),)), [])
as_user(out)
eq("someone outside the project cannot see the document", q("select count(*) from docs where id=%s", (str(d),)), [(0,)])
as_user(up)
refused("the uploader cannot move the document to another path", lambda: q("update docs set storage_path='y/z' where id=%s", (str(d),)), "permission denied")
refused("the uploader cannot change the project", lambda: q("update docs set project_id=%s where id=%s", (str(p), str(d))), "permission denied")
refused("a description over 1000 characters is refused", lambda: q("update docs set description=%s where id=%s", ('x' * 1001, str(d))), "docs_description_length")
as_user(boss)
eq("a Super Admin can edit any description", q("update docs set description='Edited by admin' where id=%s returning description", (str(d),)), [('Edited by admin',)])
print("\nFAILED: %d" % fails); sys.exit(1 if fails else 0)
