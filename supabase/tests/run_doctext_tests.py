"""Document text: who may save it, and what is refused.
Run on a scratch Postgres with stubs.sql + schema.sql + all migrations.
Usage: python3 run_doctext_tests.py "host=127.0.0.1 port=5499 user=postgres dbname=t" """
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

boss = signup('boss@x.test','Boss'); pm = signup('pm@x.test','PM'); mate = signup('mate@x.test','Mate'); out = signup('out@x.test','Outsider')
as_user(boss)
for u, r in [(pm,'pm'), (mate,'member'), (out,'member')]:
    q("select admin_set_status(%s,'active')", (str(u),)); q("select admin_set_role(%s,%s)", (str(u), r))
as_user(pm)
p = q("insert into projects(name,created_by) values ('Alpha',%s) returning id", (str(pm),))[0][0]
as_user(boss); q("select admin_set_project_access(%s,%s,true)", (str(p), str(mate)))
as_user(pm)
d = q("insert into docs(project_id,name,file_type,owner_id,storage_path) values (%s,'roadmap.pdf','pdf',%s,'x/roadmap.pdf') returning id", (str(p), str(pm)))[0][0]

print("\n--- saving a document's text ---")
eq("a new document has no text and no extracted_at",
   q("select preview_text, extracted_at from docs where id=%s", (str(d),)), [('', None)])
as_user(mate)
eq("anyone on the project can save it", q("select set_doc_text(%s,'Q1 roadmap: ship the relay, then the inbox.')", (str(d),)), [(43,)])
admin()
eq("the text and the time are stored",
   q("select preview_text, extracted_at is not null from docs where id=%s", (str(d),)),
   [('Q1 roadmap: ship the relay, then the inbox.', True)])
as_user(mate)
refused("empty text is refused", lambda: q("select set_doc_text(%s,'   ')", (str(d),)), "no text to save")
eq("a long document is cut to the cap", q("select set_doc_text(%s,%s)", (str(d), 'x' * 130000)), [(120000,)])
as_user(out)
refused("someone outside the project cannot", lambda: q("select set_doc_text(%s,'peek')", (str(d),)), "Document not found")
admin()
eq("their attempt changed nothing", q("select length(preview_text) from docs where id=%s", (str(d),)), [(120000,)])

print("\n--- the column itself stays closed ---")
as_user(mate)
refused("preview_text cannot be written directly",
        lambda: q("update docs set preview_text='hand written' where id=%s", (str(d),)), "permission denied")
as_user(pm)
refused("not even by the uploader",
        lambda: q("update docs set preview_text='hand written' where id=%s", (str(d),)), "permission denied")
refused("and the cap is a constraint, not just the function",
        lambda: q("insert into docs(project_id,name,file_type,owner_id,storage_path,preview_text) values (%s,'big.txt','txt',%s,'x/big.txt',%s)",
                  (str(p), str(pm), 'y' * 120001)), "docs_preview_length")
print("\nFAILED: %d" % fails); sys.exit(1 if fails else 0)
