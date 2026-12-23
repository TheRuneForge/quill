import sqlite3
from pathlib import Path

import mirror

MIGRATIONS = Path(__file__).resolve().parents[2] / "infra" / "migrations"


def migrated_db() -> sqlite3.Connection:
    db = sqlite3.connect(":memory:")
    for path in sorted(MIGRATIONS.glob("*.sql")):
        db.executescript(path.read_text(encoding="utf-8"))
    db.execute("PRAGMA foreign_keys = ON")
    return db


class Client:
    def __init__(self, db):
        self.db = db

    def run(self, sql, params=()):
        self.db.execute(sql, params)

    def query(self, sql, params=()):
        cursor = self.db.execute(sql, params)
        names = [c[0] for c in cursor.description]
        return [dict(zip(names, row)) for row in cursor.fetchall()]


def filled(emails):
    db = migrated_db()
    for i, email in enumerate(emails):
        db.execute(
            "INSERT INTO public_contacts (id, name, email, area_name, area_type, last_scraped_at) "
            "VALUES (?, 'N', ?, 'X kommun', 'kommun', 1)",
            [str(i), email],
        )
    db.execute(
        "INSERT INTO public_contact_assignments (contact_id, area_name, body, last_scraped_at) "
        "VALUES ('0', 'X kommun', 'Socialnämnden', 1)"
    )
    return db


def emails_in(db):
    return sorted(r[0] for r in db.execute("SELECT email FROM public_contacts"))


def removed(db, fetched):
    client = Client(db)
    before = mirror.current_emails(client, "kommun", "X kommun")
    return lambda: mirror.remove_departed(client, "kommun", "X kommun", fetched, before)


def test_those_who_left_are_removed_with_their_assignments():
    db = filled(["a@x.example", "b@x.example", "c@x.example"])
    done = removed(db, ["b@x.example", "c@x.example"])()
    assert done
    assert emails_in(db) == ["b@x.example", "c@x.example"]
    assert db.execute("SELECT COUNT(*) FROM public_contact_assignments").fetchone() == (0,)


def test_a_broken_fetch_removes_nothing_even_when_it_adds_new_rows():
    everyone = ["a@x.example", "b@x.example", "c@x.example", "d@x.example"]
    for fetched in ([], ["a@x.example"], ["a@x.example", "n1@x.example", "n2@x.example", "n3@x.example"]):
        db = filled(everyone)
        remove = removed(db, fetched)
        done = remove()
        assert not done
        assert emails_in(db) == everyone


def test_the_same_broken_fetch_twice_still_removes_nothing_old():
    everyone = ["a@x.example", "b@x.example", "c@x.example", "d@x.example"]
    broken = ["a@x.example", "n1@x.example", "n2@x.example", "n3@x.example"]
    db = filled(everyone)
    for _ in range(2):
        remove = removed(db, broken)
        for i, email in enumerate(broken[1:]):
            db.execute(
                "INSERT INTO public_contacts (id, name, email, area_name, area_type, last_scraped_at) "
                "VALUES (?, 'N', ?, 'X kommun', 'kommun', 2)",
                [f"n{i}", email],
            )
        done = remove()
        assert not done
        assert emails_in(db) == everyone


def test_a_single_address_can_be_replaced():
    db = filled(["gammal@x.example"])
    done = removed(db, ["ny@x.example"])()
    assert done
    assert emails_in(db) == []
