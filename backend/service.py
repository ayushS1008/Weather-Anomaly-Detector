"""Live refresh orchestration and dashboard response assembly."""

from __future__ import annotations

import threading
import time
from typing import Any, Callable

from .anomaly_detector import IsolationForestDetector
from .config import IMDSettings
from .imd import IMDClient, IMDConfigError, IMDDataError, IMDError
from .store import ReadingStore


class LiveService:
    def __init__(
        self,
        settings: IMDSettings,
        store: ReadingStore,
        client: IMDClient | Any | None = None,
        detector: IsolationForestDetector | Any | None = None,
        *,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.settings = settings
        self.store = store
        self.client = client
        self.detector = detector or IsolationForestDetector()
        self._clock = clock
        self._refresh_lock = threading.Lock()
        self.scheduler_enabled = False

    def _now_ms(self) -> int:
        return int(self._clock() * 1000)

    def _dataset(self) -> dict[str, Any]:
        stations: list[dict[str, Any]] = []
        for station in self.store.list_stations():
            if not station["reading_count"]:
                continue
            readings = self.store.get_readings(
                station["station_id"], limit=self.settings.max_readings_per_station
            )
            if readings:
                stations.append(
                    {
                        "id": station["station_id"],
                        "name": station["name"] or station["call_sign"],
                        "readings": readings,
                    }
                )
        return {
            "id": "imd-live",
            "source": "imd",
            "label": "IMD AWS observations",
            "stations": stations,
        }

    def status(self) -> dict[str, Any]:
        rows = self.store.list_stations()
        stations = [
            {
                "id": row["station_id"],
                "name": row["name"] or row["call_sign"],
                "callSign": row["call_sign"],
                "imdCode": row.get("imd_code"),
                "district": row.get("district"),
                "state": row.get("state"),
                "status": row["status"],
                "lastError": row.get("last_error"),
                "lastAttemptAt": row.get("last_attempt_at"),
                "lastSuccessAt": row.get("last_success_at"),
                "lastObservedAt": row.get("latest_observed_ms") or row.get("last_observed_at"),
                "readingCount": int(row["reading_count"] or 0),
            }
            for row in rows
        ]
        last_refresh = self.store.get_meta("last_refresh_at")
        last_ok = self.store.get_meta("last_refresh_ok")
        return {
            "service": "weather-anomaly-imd",
            "configured": self.settings.configured,
            "missing": self.settings.missing_fields(),
            "stationIds": list(self.settings.station_ids),
            "autoRefreshSeconds": self.settings.collect_interval_seconds,
            "schedulerEnabled": bool(self.scheduler_enabled),
            "lastRefreshAt": int(last_refresh) if last_refresh is not None else None,
            "lastRefreshOk": None if last_ok is None else last_ok == "1",
            "hasData": any(station["readingCount"] > 0 for station in stations),
            "readings": sum(station["readingCount"] for station in stations),
            "stations": stations,
        }

    def _response(self, *, refreshed: int, failed: int, errors: dict[str, str]) -> dict[str, Any]:
        dataset = self._dataset()
        ml = self.detector.detect(dataset["stations"], generated_at_ms=self._now_ms())
        ok = refreshed > 0 and failed == 0
        partial = refreshed > 0 and failed > 0
        return {
            "ok": ok,
            "partial": partial,
            "refreshed": refreshed,
            "failed": failed,
            "errors": errors,
            "dataset": dataset,
            "ml": ml,
            "status": self.status(),
        }

    def refresh(self) -> dict[str, Any]:
        missing = self.settings.missing_fields()
        if missing:
            raise IMDConfigError(missing)
        if self.client is None:
            raise IMDError("IMD client is not initialized in this server process.")

        with self._refresh_lock:
            attempted_at = self._now_ms()
            refreshed = 0
            failed = 0
            errors: dict[str, str] = {}
            for call_sign in self.settings.station_ids:
                try:
                    observations = self.client.fetch_aws(call_sign)
                    if not observations:
                        raise IMDDataError(f"IMD returned no AWS observation for station {call_sign}.")
                    self.store.save_observations(observations, attempted_at)
                    latest = observations[-1]
                    self.store.record_station_success(
                        call_sign,
                        name=latest.get("station_name") or call_sign,
                        observed_at=int(latest["timestamp"]),
                        attempted_at=attempted_at,
                        imd_code=latest.get("imd_code"),
                        district=latest.get("district"),
                        state=latest.get("state"),
                    )
                    refreshed += 1
                except IMDError as exc:
                    failed += 1
                    errors[call_sign] = str(exc)
                    self.store.record_station_error(call_sign, attempted_at, str(exc))

            self.store.set_meta("last_refresh_at", str(attempted_at))
            self.store.set_meta("last_refresh_ok", "1" if failed == 0 and refreshed > 0 else "0")
            return self._response(refreshed=refreshed, failed=failed, errors=errors)

    def snapshot(self) -> dict[str, Any]:
        return self._response(refreshed=0, failed=0, errors={})
