"""Forward-only database migrations.

Schema version 1 is the clean-install baseline shipped as application v1.4.
Databases from before that baseline are intentionally not imported. Every
later schema change must add one numbered migration and leave the existing
v1+ data path intact.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping

from sqlalchemy import text
from sqlalchemy.engine import Connection


# Keep this number stable for the v1.4 data format. Future releases increment
# it and register the migration that moves the previous format forward.
CURRENT_SCHEMA_VERSION = 6
Migration = Callable[[Connection], None]


def _migrate_v2(connection: Connection) -> None:
    connection.execute(
        text(
            "ALTER TABLE categories "
            "ADD COLUMN replace_count INTEGER NOT NULL DEFAULT 1"
        )
    )


def _migrate_v3(connection: Connection) -> None:
    connection.execute(
        text(
            "ALTER TABLE settings "
            "ADD COLUMN gradebooks_json TEXT NOT NULL DEFAULT "
            "'[{\"id\":\"gradebook-1\",\"name\":\"Gradebook 1\"}]'"
        )
    )
    connection.execute(
        text("ALTER TABLE settings ADD COLUMN gradebook_members_json TEXT NOT NULL DEFAULT '{}'" )
    )
    connection.execute(
        text("ALTER TABLE settings ADD COLUMN gradebook_appearance_json TEXT NOT NULL DEFAULT '{}'" )
    )
    connection.execute(
        text("ALTER TABLE settings ADD COLUMN min_credits VARCHAR(16) NOT NULL DEFAULT '1'" )
    )


def _migrate_v4(connection: Connection) -> None:
    connection.execute(text("ALTER TABLE courses ADD COLUMN exam_total_points FLOAT"))


def _migrate_v5(connection: Connection) -> None:
    connection.execute(text("ALTER TABLE grade_snapshots ADD COLUMN term_score FLOAT"))


def _migrate_v6(connection: Connection) -> None:
    # SQLite cannot remove NOT NULL from an existing column in place. Keep
    # the table name and IDs so all course and transfer references survive.
    if connection.exec_driver_sql("PRAGMA foreign_keys").scalar():
        raise RuntimeError("Cannot migrate semesters while SQLite foreign keys are enabled")
    connection.exec_driver_sql("""CREATE TABLE semesters_yearless_migration (
        id INTEGER NOT NULL PRIMARY KEY,
        gradebook_id VARCHAR(64) NOT NULL DEFAULT 'gradebook-1',
        year INTEGER,
        season VARCHAR(64) NOT NULL,
        included BOOLEAN DEFAULT 1,
        progression_locked BOOLEAN DEFAULT 0,
        CONSTRAINT uq_semesters_gradebook_year_season UNIQUE (gradebook_id, year, season)
    )""")
    connection.exec_driver_sql("""INSERT INTO semesters_yearless_migration
        (id, gradebook_id, year, season, included, progression_locked)
        SELECT id, gradebook_id, CASE WHEN lower(season) = 'transfer' THEN NULL ELSE year END,
               season, included, progression_locked FROM semesters""")
    connection.exec_driver_sql("DROP TABLE semesters")
    connection.exec_driver_sql("ALTER TABLE semesters_yearless_migration RENAME TO semesters")
    connection.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_semesters_gradebook_id ON semesters (gradebook_id)")


MIGRATIONS: dict[int, Migration] = {2: _migrate_v2, 3: _migrate_v3, 4: _migrate_v4, 5: _migrate_v5, 6: _migrate_v6}


def apply_forward_migrations(
    conn: Connection,
    current_version: int,
    *,
    target_version: int = CURRENT_SCHEMA_VERSION,
    migrations: Mapping[int, Migration] = MIGRATIONS,
) -> int:
    """Apply each migration after ``current_version`` in order.

    A missing migration is an application error rather than a reason to guess
    how to reshape user data. Each migration and its version update run in the
    caller's transaction.
    """
    version = int(current_version)
    target = int(target_version)
    if version < 0:
        raise RuntimeError(f"Invalid database schema version: {version}")
    if version > target:
        raise RuntimeError(
            f"Database schema version {version} is newer than this application supports ({target})"
        )

    while version < target:
        next_version = version + 1
        migration = migrations.get(next_version)
        if migration is None:
            raise RuntimeError(f"Missing migration for database schema version {next_version}")
        migration(conn)
        conn.execute(
            text("UPDATE schema_version SET version = :version WHERE id = 1"),
            {"version": next_version},
        )
        version = next_version
    return version
