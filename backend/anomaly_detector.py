"""Isolation Forest scoring for normalized AWS observations.

The tree model looks for readings that are unusual both in level and in how
the three sensor channels move together. It supplements, rather than replaces,
the browser's deterministic range, spike, flatline, rate, and gap checks.
"""

from __future__ import annotations

import math
import time
from typing import Any, Sequence

import numpy as np


METRICS = ("temperature", "humidity", "wind")
SCALE_FLOORS = np.array([0.3, 1.0, 0.3], dtype=float)

try:  # Keep the live feed available even if optional ML dependencies are absent.
    from sklearn.ensemble import IsolationForest
    from sklearn.preprocessing import StandardScaler

    _SKLEARN_ERROR: str | None = None
except Exception as exc:  # pragma: no cover - exercised only in minimal installs
    IsolationForest = None  # type: ignore[assignment]
    StandardScaler = None  # type: ignore[assignment]
    _SKLEARN_ERROR = str(exc)


class IsolationForestDetector:
    def __init__(
        self,
        *,
        min_samples: int = 32,
        n_estimators: int = 128,
        random_state: int = 42,
        contamination: str | float = "auto",
        min_score_threshold: float = 0.10,
        high_score_threshold: float = 0.12,
    ) -> None:
        self.min_samples = int(min_samples)
        self.n_estimators = int(n_estimators)
        self.random_state = int(random_state)
        self.contamination = contamination
        self.min_score_threshold = float(min_score_threshold)
        self.high_score_threshold = float(high_score_threshold)

    @property
    def available(self) -> bool:
        return IsolationForest is not None and StandardScaler is not None

    @staticmethod
    def _features(readings: Sequence[dict[str, Any]]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        values = np.array(
            [
                [np.nan if reading.get(metric) is None else float(reading[metric]) for metric in METRICS]
                for reading in readings
            ],
            dtype=float,
        )
        count = len(readings)
        finite = np.isfinite(values)
        imputed = values.copy()
        for column in range(len(METRICS)):
            valid = values[finite[:, column], column]
            replacement = float(np.median(valid)) if valid.size else 0.0
            imputed[~finite[:, column], column] = replacement

        residuals = np.zeros((count, len(METRICS)), dtype=float)
        for index in range(count):
            for column in range(len(METRICS)):
                if not finite[index, column]:
                    continue
                neighbours = np.concatenate(
                    (
                        values[max(0, index - 6) : index, column],
                        values[index + 1 : min(count, index + 7), column],
                    )
                )
                neighbours = neighbours[np.isfinite(neighbours)]
                if neighbours.size < 3:
                    continue
                baseline = float(np.median(neighbours))
                mad = float(np.median(np.abs(neighbours - baseline)))
                spread = max(SCALE_FLOORS[column], mad * 1.4826)
                residuals[index, column] = (values[index, column] - baseline) / spread

        rates = np.zeros((count, len(METRICS)), dtype=float)
        for index in range(1, count):
            minutes = (readings[index]["timestamp"] - readings[index - 1]["timestamp"]) / 60000
            if minutes <= 0:
                continue
            for column in range(len(METRICS)):
                if finite[index, column] and finite[index - 1, column]:
                    rates[index, column] = (values[index, column] - values[index - 1, column]) / minutes

        missing = (~finite).astype(float)
        hours = np.array([(float(reading["timestamp"]) / 1000) % 86400 / 3600 for reading in readings])
        angles = hours / 24 * 2 * math.pi
        time_features = np.column_stack((np.sin(angles), np.cos(angles)))
        matrix = np.hstack((imputed, residuals, rates, missing, time_features))
        matrix = np.nan_to_num(matrix, nan=0.0, posinf=0.0, neginf=0.0)
        return matrix, values, residuals

    @staticmethod
    def _affected_metrics(values_row: np.ndarray, residual_row: np.ndarray) -> list[str]:
        available = [column for column, value in enumerate(values_row) if np.isfinite(value)]
        if not available:
            return []
        magnitudes = np.abs(residual_row)
        strongest = max(float(magnitudes[column]) for column in available)
        if strongest < 1.5:
            strongest_column = max(available, key=lambda column: float(magnitudes[column]))
            return [METRICS[strongest_column]]
        affected = [
            METRICS[column]
            for column in available
            if magnitudes[column] >= max(1.5, strongest * 0.35)
        ]
        return affected or [METRICS[max(available, key=lambda column: float(magnitudes[column]))]]

    def _detect_station(
        self, dataset_id: str, station: dict[str, Any]
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]:
        station_id = str(station.get("id") or station.get("station_id") or "")
        station_name = str(station.get("name") or station_id)
        readings = sorted(station.get("readings") or [], key=lambda item: int(item["timestamp"]))
        count = len(readings)
        observed_rows = sum(
            any(reading.get(metric) is not None for metric in METRICS) for reading in readings
        )
        if count < self.min_samples or observed_rows < self.min_samples:
            return [], [], {"status": "warming_up", "samples": count, "flagged": 0}

        matrix, values, residuals = self._features(readings)
        scaler = StandardScaler()
        scaled = scaler.fit_transform(matrix)
        model = IsolationForest(
            n_estimators=self.n_estimators,
            contamination=self.contamination,
            random_state=self.random_state,
            n_jobs=1,
        )
        predictions = model.fit_predict(scaled)
        decision = model.decision_function(scaled)

        flags: list[dict[str, Any]] = []
        internal: list[tuple[int, float, list[str]]] = []
        # The first few samples only have one-sided context and are poor
        # evidence of a sensor fault, so leave them as warm-up observations.
        for index in range(min(4, count), count):
            if predictions[index] != -1:
                continue
            score = round(max(0.0, float(-decision[index])), 4)
            # With contamination='auto', sklearn can still mark a long tail of
            # very mild points as -1. Requiring a positive anomaly index keeps
            # dashboard findings focused on material outliers.
            if score < self.min_score_threshold:
                continue
            affected = self._affected_metrics(values[index], residuals[index])
            if not affected:
                continue  # Missing-only rows are handled by the statistical detector.
            timestamp = int(readings[index]["timestamp"])
            flags.append(
                {
                    "stationId": station_id,
                    "timestamp": timestamp,
                    "metrics": affected,
                    "score": score,
                }
            )
            internal.append((index, score, affected))

        deltas = [
            readings[index]["timestamp"] - readings[index - 1]["timestamp"] for index in range(1, count)
        ]
        positive = [delta for delta in deltas if delta > 0]
        cadence = float(np.median(positive)) if positive else 900000.0

        findings: list[dict[str, Any]] = []
        group: list[tuple[int, float, list[str]]] = []

        def flush(rows: list[tuple[int, float, list[str]]]) -> None:
            if not rows:
                return
            metric_counts = {metric: 0 for metric in METRICS}
            metric_strength = {metric: 0.0 for metric in METRICS}
            for index, _score, affected in rows:
                for metric in affected:
                    metric_counts[metric] += 1
                    metric_strength[metric] += abs(float(residuals[index, METRICS.index(metric)]))
            primary = max(METRICS, key=lambda metric: (metric_counts[metric], metric_strength[metric]))
            start = int(readings[rows[0][0]]["timestamp"])
            end = int(readings[rows[-1][0]]["timestamp"])
            score = max(row[1] for row in rows)
            findings.append(
                {
                    "id": f"{dataset_id}:{station_id}:{primary}:ML outlier:{start}",
                    "stationId": station_id,
                    "stationName": station_name,
                    "metric": primary,
                    "type": "ML outlier",
                    "source": "ml",
                    "severity": "high" if score >= self.high_score_threshold else "medium",
                    "start": start,
                    "end": end,
                    "count": len(rows),
                    "score": score,
                }
            )

        for row in internal:
            if group and readings[row[0]]["timestamp"] - readings[group[-1][0]]["timestamp"] > cadence * 1.5:
                flush(group)
                group = []
            group.append(row)
        flush(group)
        return flags, findings, {"status": "trained", "samples": count, "flagged": len(flags)}

    def detect(
        self, stations: Sequence[dict[str, Any]], *, generated_at_ms: int | None = None
    ) -> dict[str, Any]:
        generated = int(time.time() * 1000) if generated_at_ms is None else int(generated_at_ms)
        if not self.available:
            return {
                "model": "IsolationForest",
                "available": False,
                "trained": False,
                "reason": _SKLEARN_ERROR or "scikit-learn is not installed",
                "generatedAt": generated,
                "minSamples": self.min_samples,
                "samples": 0,
                "flags": [],
                "findings": [],
                "stations": {},
            }

        dataset_id = "imd-live"
        all_flags: list[dict[str, Any]] = []
        all_findings: list[dict[str, Any]] = []
        statuses: dict[str, dict[str, Any]] = {}
        samples = 0
        for station in stations:
            station_id = str(station.get("id") or station.get("station_id") or "")
            flags, findings, status = self._detect_station(dataset_id, station)
            all_flags.extend(flags)
            all_findings.extend(findings)
            statuses[station_id] = status
            samples += int(status.get("samples", 0))

        all_findings.sort(key=lambda item: (item["start"], item["stationId"]))
        return {
            "model": "IsolationForest",
            "available": True,
            "trained": bool(all_findings) or any(status["status"] == "trained" for status in statuses.values()),
            "generatedAt": generated,
            "minSamples": self.min_samples,
            "contamination": self.contamination,
            "samples": samples,
            "flags": all_flags,
            "findings": all_findings,
            "stations": statuses,
        }
