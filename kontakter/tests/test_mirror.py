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


def test_those_who_left_are_removed_with_their_assignments():
    db = filled(["a@x.example", "b@x.example", "c@x.example"])
    assert mirror.remove_departed(Client(db), "kommun", "X kommun", ["b@x.example", "c@x.example"])
    assert emails_in(db) == ["b@x.example", "c@x.example"]
    assert db.execute("SELECT COUNT(*) FROM public_contact_assignments").fetchone() == (0,)


def test_a_broken_fetch_removes_nothing():
    everyone = ["a@x.example", "b@x.example", "c@x.example"]
    for fetched in ([], ["a@x.example"]):
        db = filled(everyone)
        assert not mirror.remove_departed(Client(db), "kommun", "X kommun", fetched)
        assert emails_in(db) == everyone
