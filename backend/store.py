"""SQLite persistence for normalized IMD AWS readings and feed status."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any, Iterable


class ReadingStore:
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=30)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 5000")
        return connection

    def _initialize(self) -> None:
        with self._connect() as connection:
            connection.execute("PRAGMA journal_mode = WAL")
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS stations (
                    station_id TEXT PRIMARY KEY,
                    call_sign TEXT NOT NULL,
                    name TEXT NOT NULL,
                    imd_code TEXT,
                    district TEXT,
                    state TEXT,
                    status TEXT NOT NULL DEFAULT 'pending',
                    last_error TEXT,
                    last_attempt_at INTEGER,
                    last_success_at INTEGER,
                    last_observed_at INTEGER,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS readings (
                    station_id TEXT NOT NULL,
                    station_name TEXT NOT NULL,
                    observed_ms INTEGER NOT NULL,
                    temperature REAL,
                    humidity REAL,
                    wind REAL,
                    pressure REAL,
                    rainfall REAL,
                    raw_json TEXT,
                    ingested_at INTEGER NOT NULL,
                    PRIMARY KEY (station_id, observed_ms),
                    FOREIGN KEY (station_id) REFERENCES stations(station_id)
                );

                CREATE INDEX IF NOT EXISTS idx_readings_station_time
                    ON readings(station_id, observed_ms DESC);

                CREATE TABLE IF NOT EXISTS meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                """
            )

    def save_observations(self, observations: Iterable[dict[str, Any]], fetched_at_ms: int) -> int:
        saved = 0
        with self._connect() as connection:
            for observation in observations:
                station_id = str(observation["station_id"])
                station_name = str(observation.get("station_name") or station_id)
                observed_ms = int(observation["timestamp"])
                connection.execute(
                    """
                    INSERT INTO stations (
                        station_id, call_sign, name, imd_code, district, state,
                        created_at, updated_at, last_observed_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(station_id) DO UPDATE SET
                        call_sign = excluded.call_sign,
                        name = excluded.name,
                        imd_code = COALESCE(excluded.imd_code, stations.imd_code),
                        district = COALESCE(excluded.district, stations.district),
                        state = COALESCE(excluded.state, stations.state),
                        last_observed_at = CASE
                            WHEN stations.last_observed_at IS NULL OR excluded.last_observed_at > stations.last_observed_at
                            THEN excluded.last_observed_at ELSE stations.last_observed_at END,
                        updated_at = excluded.updated_at
                    """,
                    (
                        station_id,
                        station_id,
                        station_name,
                        observation.get("imd_code"),
                        observation.get("district"),
                        observation.get("state"),
                        fetched_at_ms,
                        fetched_at_ms,
                        observed_ms,
                    ),
                )
                raw_json = json.dumps(observation.get("raw", {}), separators=(",", ":"), sort_keys=True, default=str)
                connection.execute(
                    """
                    INSERT INTO readings (
                        station_id, station_name, observed_ms, temperature, humidity,
                        wind, pressure, rainfall, raw_json, ingested_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(station_id, observed_ms) DO UPDATE SET
                        station_name = excluded.station_name,
                        temperature = excluded.temperature,
                        humidity = excluded.humidity,
                        wind = excluded.wind,
                        pressure = excluded.pressure,
                        rainfall = excluded.rainfall,
                        raw_json = excluded.raw_json,
                        ingested_at = excluded.ingested_at
                    """,
                    (
                        station_id,
                        station_name,
                        observed_ms,
                        observation.get("temperature"),
                        observation.get("humidity"),
                        observation.get("wind"),
                        observation.get("pressure"),
                        observation.get("rainfall"),
                        raw_json,
                        fetched_at_ms,
                    ),
                )
                saved += 1
        return saved

    def record_station_success(
        self,
        call_sign: str,
        *,
        name: str,
        observed_at: int,
        attempted_at: int,
        imd_code: str | None = None,
        district: str | None = None,
        state: str | None = None,
    ) -> None:
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO stations (
                    station_id, call_sign, name, imd_code, district, state, status,
                    last_error, last_attempt_at, last_success_at, last_observed_at,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'ok', NULL, ?, ?, ?, ?, ?)
                ON CONFLICT(station_id) DO UPDATE SET
                    name = excluded.name,
                    imd_code = COALESCE(excluded.imd_code, stations.imd_code),
                    district = COALESCE(excluded.district, stations.district),
                    state = COALESCE(excluded.state, stations.state),
                    status = 'ok',
                    last_error = NULL,
                    last_attempt_at = excluded.last_attempt_at,
                    last_success_at = excluded.last_success_at,
                    last_observed_at = CASE
                        WHEN stations.last_observed_at IS NULL OR excluded.last_observed_at > stations.last_observed_at
                        THEN excluded.last_observed_at ELSE stations.last_observed_at END,
                    updated_at = excluded.updated_at
                """,
                (
                    call_sign,
                    call_sign,
                    name,
                    imd_code,
                    district,
                    state,
                    attempted_at,
                    attempted_at,
                    observed_at,
                    attempted_at,
                    attempted_at,
                ),
            )

    def record_station_error(self, call_sign: str, attempted_at: int, message: str) -> None:
        safe_message = str(message).replace("\n", " ").strip()[:400]
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO stations (
                    station_id, call_sign, name, status, last_error,
                    last_attempt_at, created_at, updated_at
                ) VALUES (?, ?, ?, 'error', ?, ?, ?, ?)
                ON CONFLICT(station_id) DO UPDATE SET
                    status = 'error',
                    last_error = excluded.last_error,
                    last_attempt_at = excluded.last_attempt_at,
                    updated_at = excluded.updated_at
                """,
                (call_sign, call_sign, call_sign, safe_message, attempted_at, attempted_at, attempted_at),
            )

    def set_meta(self, key: str, value: str) -> None:
        with self._connect() as connection:
            connection.execute(
                "INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, value),
            )

    def get_meta(self, key: str, default: str | None = None) -> str | None:
        with self._connect() as connection:
            row = connection.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
            return default if row is None else str(row["value"])

    def list_stations(self) -> list[dict[str, Any]]:
        with self._connect() as connection:
            rows = connection.execute(
                """
                SELECT s.*, COUNT(r.observed_ms) AS reading_count,
                       MAX(r.observed_ms) AS latest_observed_ms
                FROM stations s
                LEFT JOIN readings r ON r.station_id = s.station_id
                GROUP BY s.station_id
                ORDER BY s.created_at ASC, s.rowid ASC
                """
            ).fetchall()
        return [dict(row) for row in rows]

    def get_readings(self, station_id: str, limit: int | None = None) -> list[dict[str, Any]]:
        columns = "observed_ms, temperature, humidity, wind"
        with self._connect() as connection:
            if limit is None:
                rows = connection.execute(
                    f"SELECT {columns} FROM readings WHERE station_id = ? ORDER BY observed_ms ASC",
                    (station_id,),
                ).fetchall()
            else:
                rows = connection.execute(
                    f"""
                    SELECT {columns} FROM (
                        SELECT {columns} FROM readings
                        WHERE station_id = ? ORDER BY observed_ms DESC LIMIT ?
                    ) ORDER BY observed_ms ASC
                    """,
                    (station_id, int(limit)),
                ).fetchall()
        return [
            {
                "timestamp": int(row["observed_ms"]),
                "temperature": row["temperature"],
                "humidity": row["humidity"],
                "wind": row["wind"],
            }
            for row in rows
        ]

    def count_readings(self) -> int:
        with self._connect() as connection:
            row = connection.execute("SELECT COUNT(*) AS count FROM readings").fetchone()
            return int(row["count"])
