import os
import sys
import uuid
from pathlib import Path

URL = os.getenv("ANALYTICS_TEST_DATABASE_URL", "").strip()
if not URL:
    print("SKIP: ANALYTICS_TEST_DATABASE_URL is not set")
    sys.exit(0)

import psycopg
from psycopg.conninfo import make_conninfo, conninfo_to_dict

MIGRATIONS = Path(__file__).resolve().parents[2] / "supabase" / "migrations"
DB_NAME = f"evidence_map_sql_{uuid.uuid4().hex[:8]}"

failures = []


def check(label, cond, detail=""):
    print(f"  {'PASS' if cond else 'FAIL'}  {label}{'  ' + str(detail) if detail and not cond else ''}")
    if not cond:
        failures.append(label)


BOOTSTRAP = """
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable
  as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
"""

with psycopg.connect(URL, autocommit=True) as admin:
    admin.execute(f'create database "{DB_NAME}"')

params = conninfo_to_dict(URL)
params["dbname"] = DB_NAME
DSN = make_conninfo(**params)

try:
    db = psycopg.connect(DSN, autocommit=True)
    db.execute(BOOTSTRAP)
    for path in sorted(MIGRATIONS.glob("*.sql")):
        if path.name.startswith("0002"):
            continue
        db.execute(path.read_text())

    def new_user():
        user = str(uuid.uuid4())
        db.execute("insert into auth.users (id) values (%s)", (user,))
        return user

    def seed(user):
        session = str(uuid.uuid4())
        message = str(uuid.uuid4())
        db.execute("insert into public.research_sessions (id, query, report, user_id) values (%s, 'q', 'r', %s)", (session, user))
        db.execute("""insert into public.messages (id, session_id, role, content)
                      values (%s, %s, 'assistant', 'answer')""", (message, session))
        db.execute("""insert into public.message_sources (message_id, session_id, position, url, title, excerpt)
                      values (%s, %s, 0, 'https://example.org', 't', 'excerpt')""", (message, session))
        db.execute("""insert into public.evidence_maps (message_id, session_id, status, map)
                      values (%s, %s, 'ready', '{"steps": []}')""", (message, session))
        return session, message

    def as_user(user):
        conn = psycopg.connect(DSN, autocommit=True)
        conn.execute("set role authenticated")
        conn.execute("select set_config('test.uid', %s, false)", (user,))
        return conn

    def count(table, where="true", args=()):
        return db.execute(f"select count(*) from public.{table} where {where}", args).fetchone()[0]

    def fails(conn, sql, args=()):
        try:
            conn.execute(sql, args)
            return False
        except psycopg.Error:
            return True

    alice, bob = new_user(), new_user()
    a_session, a_message = seed(alice)
    b_session, b_message = seed(bob)

    print("\n[1] Each user sees only their own sources and maps")
    with as_user(alice) as conn:
        for table in ("message_sources", "evidence_maps"):
            rows = conn.execute(f"select session_id::text from public.{table}").fetchall()
            check(f"{table}: Alice sees only her row", rows == [(a_session,)], rows)
        check("Alice can't update Bob's map", fails(conn,
              "update public.evidence_maps set status = 'failed' where message_id = %s", (b_message,)))
        deleted = conn.execute("delete from public.message_sources where message_id = %s", (b_message,)).rowcount
        check("Alice can't delete Bob's sources", deleted == 0)
        check("Alice can't add sources to Bob's message", fails(conn,
              """insert into public.message_sources (message_id, session_id, position, url)
                 values (%s, %s, 1, 'https://evil.example')""", (b_message, b_session)))
        check("Alice can't attach Bob's message to her session", fails(conn,
              """insert into public.message_sources (message_id, session_id, position, url)
                 values (%s, %s, 1, 'https://evil.example')""", (b_message, a_session)))
        b_unmapped = str(uuid.uuid4())
        db.execute("""insert into public.messages (id, session_id, role, content)
                      values (%s, %s, 'assistant', 'answer')""", (b_unmapped, b_session))
        check("Alice can't create a map for Bob's message", fails(conn,
              """insert into public.evidence_maps (message_id, session_id, status)
                 values (%s, %s, 'building')""", (b_unmapped, b_session)))
        check("Alice can add sources to her own message", not fails(conn,
              """insert into public.message_sources (message_id, session_id, position, url)
                 values (%s, %s, 1, 'https://example.org/2')""", (a_message, a_session)))
        check("Alice can't reset her own map's attempts", fails(conn,
              "update public.evidence_maps set attempts = 0 where message_id = %s", (a_message,)))
        check("Alice can't delete her own map", fails(conn,
              "delete from public.evidence_maps where message_id = %s", (a_message,)))
        a_unmapped = str(uuid.uuid4())
        db.execute("""insert into public.messages (id, session_id, role, content)
                      values (%s, %s, 'assistant', 'answer')""", (a_unmapped, a_session))
        check("Alice can't create a map row for her own message", fails(conn,
              """insert into public.evidence_maps (message_id, session_id, status)
                 values (%s, %s, 'building')""", (a_unmapped, a_session)))
    check("Alice's map is untouched", count("evidence_maps", "message_id = %s and status = 'ready'", (a_message,)) == 1)
    with psycopg.connect(DSN, autocommit=True) as server:
        server.execute("set role service_role")
        check("the server can save a map as no_map", server.execute(
              "update public.evidence_maps set status = 'no_map' where message_id = %s", (a_message,)).rowcount == 1)
        check("an unknown status is refused", fails(server,
              "update public.evidence_maps set status = 'done' where message_id = %s", (a_message,)))
        check("the server can create a map row", server.execute(
              """insert into public.evidence_maps (message_id, session_id, status)
                 values (%s, %s, 'building')""", (a_unmapped, a_session)).rowcount == 1)
        check("the server can delete a map row", server.execute(
              "delete from public.evidence_maps where message_id = %s", (a_unmapped,)).rowcount == 1)
    with as_user(alice) as conn:
        check("Alice can still read her maps", fails(conn, "select 1 from public.evidence_maps") is False)
    check("Bob's rows are untouched", count("evidence_maps", "message_id = %s and status = 'ready'", (b_message,)) == 1
          and count("message_sources", "message_id = %s", (b_message,)) == 1)

    with psycopg.connect(DSN, autocommit=True) as anon:
        anon.execute("set role anon")
        check("a signed-out caller sees nothing", anon.execute(
              "select count(*) from public.evidence_maps").fetchone()[0] == 0)

    print("\n[2] Deleting a chat or an account removes them")
    db.execute("delete from public.research_sessions where id = %s", (a_session,))
    check("deleting Alice's chat removes her sources", count("message_sources", "session_id = %s", (a_session,)) == 0)
    check("  ...and her map", count("evidence_maps", "session_id = %s", (a_session,)) == 0)
    check("  ...and leaves Bob's", count("evidence_maps", "session_id = %s", (b_session,)) == 1)

    c_session, c_message = seed(alice)
    db.execute("delete from public.messages where id = %s", (c_message,))
    check("deleting the message removes its sources and map",
          count("message_sources", "message_id = %s", (c_message,)) == 0
          and count("evidence_maps", "message_id = %s", (c_message,)) == 0)

    db.execute("select public.delete_account_content(%s)", (bob,))
    check("delete_account_content removes Bob's sources", count("message_sources", "session_id = %s", (b_session,)) == 0)
    check("  ...and his map", count("evidence_maps", "session_id = %s", (b_session,)) == 0)

    d_session, d_message = seed(alice)
    db.execute("delete from auth.users where id = %s", (alice,))
    check("deleting the auth user removes everything of theirs",
          count("message_sources", "session_id = %s", (d_session,)) == 0
          and count("evidence_maps", "session_id = %s", (d_session,)) == 0)

    print("\n[3] The migration can run twice")
    check("0014 is idempotent", not fails(db, (MIGRATIONS / "0014_evidence_map.sql").read_text()))
    check("0015 is idempotent", not fails(db, (MIGRATIONS / "0015_evidence_map_server_writes.sql").read_text())
          and not fails(db, (MIGRATIONS / "0015_evidence_map_server_writes.sql").read_text()))
    e_session, e_message = seed(new_user())
    with as_user(db.execute("select user_id::text from public.research_sessions where id = %s",
                            (e_session,)).fetchone()[0]) as conn:
        check("after 0014 and 0015 run again, users still can't write maps", fails(conn,
              "update public.evidence_maps set attempts = 0 where message_id = %s", (e_message,)))
    db.close()
finally:
    with psycopg.connect(URL, autocommit=True) as admin:
        admin.execute(f'drop database if exists "{DB_NAME}" with (force)')

print()
if failures:
    print(f"FAILED: {len(failures)}")
    for f in failures:
        print(f"  - {f}")
    sys.exit(1)
print("All evidence map SQL checks passed.")
