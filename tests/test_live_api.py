import math

from backend.config import IMDSettings
from backend.imd import IMDAPIError
from backend.web import create_app


BASE_MS = 1_798_000_000_000
NOW_SECONDS = (BASE_MS + 200 * 900_000) / 1000


def station_readings(call_sign, *, count=64, inject_spike=False):
    name = {"NDL": "Lodi Road", "MUM": "Mumbai Colaba", "BAD": "Broken Station"}.get(call_sign, call_sign)
    observations = []
    for index in range(count):
        hour = (index / 4) % 24
        cycle = math.sin((hour - 8) / 24 * 2 * math.pi)
        offset = 0 if call_sign == "NDL" else 2
        temperature = 24 + offset + 4 * cycle + 0.25 * math.sin(index * 1.7)
        humidity = 65 - offset - 10 * cycle + 0.8 * math.sin(index * 1.3)
        wind = max(0.0, 4 + 1.5 * math.sin(index * 0.27) + 0.25 * math.sin(index * 0.9))
        if inject_spike and call_sign == "NDL" and index == 48:
            temperature += 16
            humidity -= 35
            wind += 14
        observations.append(
            {
                "station_id": call_sign,
                "station_name": name,
                "timestamp": BASE_MS + index * 900_000,
                "temperature": round(temperature, 2),
                "humidity": round(humidity, 2),
                "wind": round(wind, 2),
                "pressure": 1011.0,
                "rainfall": 0.0,
                "imd_code": f"CODE-{call_sign}",
                "district": None,
                "state": "Delhi",
                "raw": {"CALL_SIGN": call_sign},
            }
        )
    return observations


class FakeIMDClient:
    def __init__(self, *, failures=None, inject_spike=True):
        self.failures = set(failures or [])
        self.inject_spike = inject_spike
        self.calls = []

    def fetch_aws(self, call_sign):
        self.calls.append(call_sign)
        if call_sign in self.failures:
            raise IMDAPIError(f"IMD station {call_sign} is unavailable for this test.")
        return station_readings(call_sign, inject_spike=self.inject_spike)


def settings_for(tmp_path, *, station_ids=("NDL", "MUM"), configured=True):
    return IMDSettings(
        api_key="test-key" if configured else "",
        email="observer@example.test" if configured else "",
        password="test-password" if configured else "",
        station_ids=station_ids,
        db_path=tmp_path / "weather.db",
        collect_interval_seconds=900,
    )


def test_unconfigured_server_exposes_setup_status_and_keeps_demo_working(tmp_path):
    app = create_app(settings_for(tmp_path, configured=False))
    client = app.test_client()

    status = client.get("/api/status")
    assert status.status_code == 200
    assert status.headers["Cache-Control"] == "no-store"
    data = status.get_json()
    assert data["configured"] is False
    assert data["missing"] == ["IMD_API_KEY", "IMD_API_EMAIL", "IMD_API_PASSWORD"]
    assert data["hasData"] is False
    assert "test-password" not in status.get_data(as_text=True)

    refresh = client.post("/api/live/refresh")
    assert refresh.status_code == 503
    assert refresh.get_json()["error"]["code"] == "imd_not_configured"

    snapshot = client.get("/api/live/dataset")
    assert snapshot.status_code == 200
    payload = snapshot.get_json()
    assert payload["dataset"]["source"] == "imd"
    assert payload["dataset"]["stations"] == []
    assert payload["ml"]["trained"] is False

    page = client.get("/")
    assert page.status_code == 200
    assert "Weather Anomaly Detector" in page.get_data(as_text=True)


def test_refresh_stores_multiple_stations_runs_ml_and_serves_snapshot(tmp_path):
    fake = FakeIMDClient(inject_spike=True)
    app = create_app(settings_for(tmp_path), client=fake, clock=lambda: NOW_SECONDS)
    client = app.test_client()

    response = client.post("/api/live/refresh")
    assert response.status_code == 200
    payload = response.get_json()
    assert payload["ok"] is True
    assert payload["refreshed"] == 2
    assert payload["failed"] == 0
    assert fake.calls == ["NDL", "MUM"]

    dataset = payload["dataset"]
    assert dataset["id"] == "imd-live"
    assert dataset["source"] == "imd"
    assert [station["id"] for station in dataset["stations"]] == ["NDL", "MUM"]
    assert all(len(station["readings"]) == 64 for station in dataset["stations"])
    assert set(dataset["stations"][0]["readings"][0]) == {"timestamp", "temperature", "humidity", "wind"}

    ml = payload["ml"]
    assert ml["model"] == "IsolationForest"
    assert ml["available"] is True
    assert ml["trained"] is True
    target = BASE_MS + 48 * 900_000
    assert any(flag["stationId"] == "NDL" and flag["timestamp"] == target for flag in ml["flags"])
    assert any(item["source"] == "ml" and item["start"] <= target <= item["end"] for item in ml["findings"])

    status = payload["status"]
    assert status["configured"] is True
    assert status["hasData"] is True
    assert status["readings"] == 128
    assert status["autoRefreshSeconds"] == 900
    assert status["lastRefreshAt"] == int(NOW_SECONDS * 1000)
    assert status["lastRefreshOk"] is True
    assert all(station["status"] == "ok" and station["readingCount"] == 64 for station in status["stations"])

    # A browser refresh reads persisted history and does not hit IMD again.
    snapshot = client.get("/api/live/dataset")
    assert snapshot.status_code == 200
    assert snapshot.get_json()["status"]["readings"] == 128
    assert len(fake.calls) == 2


def test_partial_refresh_keeps_good_stations_and_surfaces_station_error(tmp_path):
    fake = FakeIMDClient(failures={"MUM"}, inject_spike=False)
    app = create_app(settings_for(tmp_path), client=fake, clock=lambda: NOW_SECONDS)
    payload = app.test_client().post("/api/live/refresh").get_json()

    assert payload["ok"] is False
    assert payload["partial"] is True
    assert payload["refreshed"] == 1
    assert payload["failed"] == 1
    assert "MUM" in payload["errors"]
    assert [station["id"] for station in payload["dataset"]["stations"]] == ["NDL"]
    statuses = {station["id"]: station for station in payload["status"]["stations"]}
    assert statuses["NDL"]["status"] == "ok"
    assert statuses["MUM"]["status"] == "error"
    assert "unavailable" in statuses["MUM"]["lastError"]
    assert payload["status"]["lastRefreshOk"] is False


def test_total_upstream_failure_returns_502_without_inventing_readings(tmp_path):
    fake = FakeIMDClient(failures={"NDL", "MUM"})
    app = create_app(settings_for(tmp_path), client=fake, clock=lambda: NOW_SECONDS)
    response = app.test_client().post("/api/live/refresh")

    assert response.status_code == 502
    payload = response.get_json()
    assert payload["ok"] is False
    assert payload["partial"] is False
    assert payload["refreshed"] == 0
    assert payload["failed"] == 2
    assert payload["error"]["code"] == "imd_refresh_failed"
    assert payload["dataset"]["stations"] == []
    assert payload["status"]["hasData"] is False
