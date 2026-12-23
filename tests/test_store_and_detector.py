import math

from backend.anomaly_detector import IsolationForestDetector
from backend.store import ReadingStore


BASE_MS = 1_798_000_000_000


def observation(timestamp, temperature=24.0, humidity=60.0, wind=3.0):
    return {
        "station_id": "NDL",
        "station_name": "Lodi Road",
        "timestamp": timestamp,
        "temperature": temperature,
        "humidity": humidity,
        "wind": wind,
        "pressure": 1011.0,
        "rainfall": 0.0,
        "imd_code": "B48970CA",
        "district": "New Delhi",
        "state": "Delhi",
        "raw": {"ID": "B48970CA"},
    }


def synthetic_readings(count=160, inject_spike=False):
    readings = []
    for index in range(count):
        hour = (index / 4) % 24
        cycle = math.sin((hour - 8) / 24 * 2 * math.pi)
        temperature = 24 + 4 * cycle + 0.25 * math.sin(index * 1.7)
        humidity = 65 - 10 * cycle + 0.8 * math.sin(index * 1.3)
        wind = max(0.0, 4 + 1.5 * math.sin(index * 0.27) + 0.25 * math.sin(index * 0.9))
        if inject_spike and index == 120:
            temperature += 16
            humidity -= 35
            wind += 14
        readings.append(
            {
                "timestamp": BASE_MS + index * 900_000,
                "temperature": round(temperature, 2),
                "humidity": round(humidity, 2),
                "wind": round(wind, 2),
            }
        )
    return readings


def test_sqlite_store_deduplicates_readings_and_tracks_feed_status(tmp_path):
    store = ReadingStore(tmp_path / "weather.db")
    store.save_observations([observation(BASE_MS), observation(BASE_MS + 900_000)], 1000)
    # A repeated poll updates the same row rather than duplicating station history.
    store.save_observations([observation(BASE_MS + 900_000, temperature=25.5)], 2000)
    assert store.count_readings() == 2
    rows = store.get_readings("NDL")
    assert [row["timestamp"] for row in rows] == [BASE_MS, BASE_MS + 900_000]
    assert rows[-1]["temperature"] == 25.5

    store.record_station_success(
        "NDL",
        name="Lodi Road",
        observed_at=BASE_MS + 900_000,
        attempted_at=2000,
        imd_code="B48970CA",
    )
    status = store.list_stations()[0]
    assert status["status"] == "ok"
    assert status["last_error"] is None
    assert status["reading_count"] == 2

    store.record_station_error("NDL", 3000, "temporary outage\nwith newline")
    failed = store.list_stations()[0]
    assert failed["status"] == "error"
    assert failed["last_error"] == "temporary outage with newline"
    assert failed["last_success_at"] == 2000
    assert failed["reading_count"] == 2  # A failed poll never removes good history.


def test_reading_store_returns_only_latest_requested_window_in_time_order(tmp_path):
    store = ReadingStore(tmp_path / "weather.db")
    store.save_observations([observation(BASE_MS + i * 900_000, temperature=float(i)) for i in range(10)], 1)
    recent = store.get_readings("NDL", limit=3)
    assert [row["temperature"] for row in recent] == [7.0, 8.0, 9.0]
    assert [row["timestamp"] for row in recent] == sorted(row["timestamp"] for row in recent)


def test_isolation_forest_stays_in_warmup_until_enough_observations_exist():
    result = IsolationForestDetector().detect(
        [{"id": "NDL", "name": "Lodi Road", "readings": synthetic_readings(12)}], generated_at_ms=123
    )
    assert result["available"] is True
    assert result["trained"] is False
    assert result["flags"] == []
    assert result["findings"] == []
    assert result["stations"]["NDL"]["status"] == "warming_up"


def test_isolation_forest_ignores_clean_seasonal_data_and_detects_injected_fault():
    detector = IsolationForestDetector()
    clean = detector.detect([{"id": "NDL", "name": "Lodi Road", "readings": synthetic_readings()}])
    assert clean["trained"] is True
    assert clean["flags"] == []
    assert clean["findings"] == []

    damaged_readings = synthetic_readings(inject_spike=True)
    target = BASE_MS + 120 * 900_000
    damaged = detector.detect([{"id": "NDL", "name": "Lodi Road", "readings": damaged_readings}])
    assert damaged["trained"] is True
    target_flag = next(flag for flag in damaged["flags"] if flag["timestamp"] == target)
    assert {"temperature", "humidity", "wind"}.issubset(target_flag["metrics"])
    assert target_flag["score"] >= 0.10
    finding = next(item for item in damaged["findings"] if item["start"] <= target <= item["end"])
    assert finding["type"] == "ML outlier"
    assert finding["source"] == "ml"
    assert finding["severity"] == "high"
    assert finding["id"].startswith("imd-live:NDL:")


def test_isolation_forest_handles_missing_sensor_values_without_failing():
    readings = synthetic_readings(80)
    for index in range(35, 50):
        readings[index]["humidity"] = None
    result = IsolationForestDetector().detect(
        [{"id": "NDL", "name": "Lodi Road", "readings": readings}]
    )
    assert result["available"] is True
    assert result["trained"] is True
    assert result["stations"]["NDL"]["samples"] == 80
    assert all(math.isfinite(flag["score"]) for flag in result["flags"])
