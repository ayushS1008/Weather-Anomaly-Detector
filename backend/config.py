"""Environment-backed configuration for the IMD live service."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping


ROOT_DIR = Path(__file__).resolve().parent.parent


def _positive_int(value: str | None, default: int, minimum: int = 1) -> int:
    try:
        return max(minimum, int(value)) if value not in (None, "") else default
    except (TypeError, ValueError):
        return default


def _positive_float(value: str | None, default: float) -> float:
    try:
        parsed = float(value) if value not in (None, "") else default
        return parsed if parsed > 0 else default
    except (TypeError, ValueError):
        return default


@dataclass(frozen=True)
class IMDSettings:
    """Settings are kept immutable so request handlers cannot mutate credentials."""

    api_base_url: str = "https://api.imd.gov.in"
    api_key: str = ""
    email: str = ""
    password: str = ""
    station_ids: tuple[str, ...] = ("NDL",)
    db_path: Path = ROOT_DIR / "weather.db"
    static_dir: Path = ROOT_DIR / "dist"
    collect_interval_seconds: int = 900
    request_timeout: float = 15.0
    timezone: str = "UTC"
    wind_unit: str = "kmph"
    max_readings_per_station: int = 1344

    @property
    def configured(self) -> bool:
        return not self.missing_fields()

    def missing_fields(self) -> list[str]:
        """Return names only; credential values never leave the server."""
        return [
            name
            for name, value in (
                ("IMD_API_KEY", self.api_key),
                ("IMD_API_EMAIL", self.email),
                ("IMD_API_PASSWORD", self.password),
            )
            if not value
        ]

    @classmethod
    def from_env(cls, environ: Mapping[str, str] | None = None) -> "IMDSettings":
        env = os.environ if environ is None else environ
        raw_stations = env.get("IMD_STATIONS", "NDL")
        station_ids = tuple(
            dict.fromkeys(
                part.strip().upper()
                for part in raw_stations.replace(" ", ",").split(",")
                if part.strip()
            )
        ) or ("NDL",)

        raw_db = env.get("IMD_DB_PATH", "weather.db")
        db_path = Path(raw_db).expanduser()
        if not db_path.is_absolute():
            db_path = ROOT_DIR / db_path

        raw_static = env.get("IMD_STATIC_DIR")
        static_dir = Path(raw_static).expanduser() if raw_static else ROOT_DIR / "dist"
        if not static_dir.is_absolute():
            static_dir = ROOT_DIR / static_dir

        return cls(
            api_base_url=env.get("IMD_API_BASE_URL", "https://api.imd.gov.in").rstrip("/"),
            api_key=env.get("IMD_API_KEY", "").strip(),
            email=env.get("IMD_API_EMAIL", "").strip(),
            password=env.get("IMD_API_PASSWORD", ""),
            station_ids=station_ids,
            db_path=db_path,
            static_dir=static_dir,
            collect_interval_seconds=_positive_int(
                env.get("IMD_COLLECT_INTERVAL_SECONDS"), 900, minimum=60
            ),
            request_timeout=_positive_float(env.get("IMD_REQUEST_TIMEOUT_SECONDS"), 15.0),
            timezone=env.get("IMD_TIMEZONE", "UTC").strip() or "UTC",
            wind_unit=env.get("IMD_WIND_UNIT", "kmph").strip().lower() or "kmph",
            max_readings_per_station=_positive_int(
                env.get("IMD_MAX_READINGS_PER_STATION"), 1344, minimum=12
            ),
        )
