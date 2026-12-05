import pytest
from sqlalchemy import create_engine, inspect, text

import backend.database as database
from backend.migrations import _migrate_v6, apply_forward_migrations
from backend.models import AcademicYear, Assignment, Category, Course, Fumble, GradeScale, GradeSnapshot, ScaleProfile, ScaleProfileRow, Semester, Settings


def test_forward_migrations_run_in_order_and_update_marker():
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE schema_version (id INTEGER PRIMARY KEY, version INTEGER NOT NULL)"))
        conn.execute(text("INSERT INTO schema_version (id, version) VALUES (1, 1)"))
        events = []

        def migrate_two(connection):
            events.append("v2")

        def migrate_three(connection):
            events.append("v3")

        final = apply_forward_migrations(
            conn,
            1,
            target_version=3,
            migrations={2: migrate_two, 3: migrate_three},
        )
        stored = conn.execute(text("SELECT version FROM schema_version WHERE id = 1")).scalar_one()

    assert final == 3
    assert stored == 3
    assert events == ["v2", "v3"]


def test_missing_future_migration_fails_loudly():
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE schema_version (id INTEGER PRIMARY KEY, version INTEGER NOT NULL)"))
        conn.execute(text("INSERT INTO schema_version (id, version) VALUES (1, 1)"))
        with pytest.raises(RuntimeError, match="Missing migration"):
            apply_forward_migrations(conn, 1, target_version=2, migrations={})


def test_unmarked_database_is_rejected_instead_of_adopted(monkeypatch):
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE semesters (id INTEGER PRIMARY KEY, year INTEGER, season TEXT)"))
    monkeypatch.setattr(database, "engine", engine)

    with pytest.raises(RuntimeError, match="pre-v1.4"):
        database.initialize_database()


def test_clean_database_gets_baseline_marker(monkeypatch):
    engine = create_engine("sqlite:///:memory:")
    monkeypatch.setattr(database, "engine", engine)
    database.initialize_database()

    with engine.connect() as conn:
        version = conn.execute(text("SELECT version FROM schema_version WHERE id = 1")).scalar_one()
    assert version == database.CURRENT_SCHEMA_VERSION
    assert "schema_version" in inspect(engine).get_table_names()


def test_yearless_transfer_migration_preserves_related_records():
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        conn.exec_driver_sql("CREATE TABLE semesters (id INTEGER PRIMARY KEY, gradebook_id TEXT NOT NULL, year INTEGER NOT NULL, season TEXT NOT NULL, included BOOLEAN, progression_locked BOOLEAN, UNIQUE (gradebook_id, year, season))")
        conn.exec_driver_sql("CREATE TABLE courses (id INTEGER PRIMARY KEY, semester_id INTEGER REFERENCES semesters(id))")
        conn.exec_driver_sql("CREATE TABLE transfer_credits (id INTEGER PRIMARY KEY, semester_id INTEGER REFERENCES semesters(id))")
        conn.exec_driver_sql("INSERT INTO semesters VALUES (1, 'book', 2026, 'fall', 1, 0), (2, 'book', 0, 'transfer', 1, 0)")
        conn.exec_driver_sql("INSERT INTO courses VALUES (1, 1)")
        conn.exec_driver_sql("INSERT INTO transfer_credits VALUES (1, 2)")
        _migrate_v6(conn)
        assert conn.exec_driver_sql("SELECT id, year FROM semesters ORDER BY id").fetchall() == [(1, 2026), (2, None)]
        assert conn.exec_driver_sql("SELECT semester_id FROM courses").scalar_one() == 1
        assert conn.exec_driver_sql("SELECT semester_id FROM transfer_credits").scalar_one() == 2
        assert conn.exec_driver_sql("PRAGMA foreign_key_check").fetchall() == []
