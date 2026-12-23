import copy
from datetime import datetime, timezone

import pytest
import requests

from backend.config import IMDSettings
from backend.imd import (
    IMDAPIError,
    IMDAuthError,
    IMDClient,
    IMDConfigError,
    IMDDataError,
    normalize_aws_payload,
)


OFFICIAL_RECORD = {
    "ID": "B48970CA",
    "CALL_SIGN": "NDL",
    "DISTRICT": "NEW_DELHI",
    "STATE": "DELHI",
    "STATION": "LODI ROAD",
    "DATE": "2026-12-23",
    "TIME": "07:00:00",
    "TEMP": "24.8",
    "RH": "55",
    "WIND_SPEED": "10",
    "MSLP": "1012.5",
    "RAINFALL": "0.0",
}


class FakeResponse:
    def __init__(self, status_code, payload):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        if isinstance(self._payload, Exception):
            raise self._payload
        return copy.deepcopy(self._payload)


class FakeSession:
    def __init__(self, *, token_responses=None, get_responses=None):
        self.token_responses = list(token_responses or [])
        self.get_responses = list(get_responses or [])
        self.post_calls = []
        self.get_calls = []

    def post(self, url, **kwargs):
        self.post_calls.append((url, kwargs))
        item = self.token_responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item

    def get(self, url, **kwargs):
        self.get_calls.append((url, kwargs))
        item = self.get_responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def configured(**overrides):
    values = dict(
        api_key="test-api-key",
        email="observer@example.test",
        password="test-password",
        station_ids=("NDL",),
        api_base_url="https://api.imd.test",
        request_timeout=3.0,
    )
    values.update(overrides)
    return IMDSettings(**values)


def test_normalize_official_record_maps_fields_time_and_wind_units():
    result = normalize_aws_payload(OFFICIAL_RECORD, "NDL")
    assert len(result) == 1
    observation = result[0]
    expected_ms = int(datetime(2026, 12, 23, 7, 0, tzinfo=timezone.utc).timestamp() * 1000)
    assert observation["station_id"] == "NDL"
    assert observation["station_name"] == "Lodi Road"
    assert observation["timestamp"] == expected_ms
    assert observation["temperature"] == 24.8
    assert observation["humidity"] == 55.0
    assert observation["wind"] == 2.778  # IMD km/h converted to project m/s.
    assert observation["pressure"] == 1012.5
    assert observation["rainfall"] == 0.0
    assert observation["imd_code"] == "B48970CA"
    assert observation["district"] == "New Delhi"
    assert observation["state"] == "Delhi"
    assert observation["raw"] is OFFICIAL_RECORD


def test_normalize_accepts_wrappers_missing_sentinels_and_placeholder_epoch_time():
    payload = {
        "status": "success",
        "data": [
            {
                "id": "A0AEF408",
                "call_sign": "CTP",
                "station": "CHINTAPALLI_AMFU",
                "dat": "2026-09-19Z",
                "time": "1970-01-01T21:00:00Z",
                "temp": "NULL",
                "rh": "92",
                "windspeed": "3.6",
                "mslp": "-999",
                "rainfall": "3.0",
            }
        ],
    }
    observation = normalize_aws_payload(payload, "CTP")[0]
    expected_ms = int(datetime(2026, 9, 19, 21, 0, tzinfo=timezone.utc).timestamp() * 1000)
    assert observation["timestamp"] == expected_ms
    assert observation["station_name"] == "Chintapalli Amfu"
    assert observation["temperature"] is None
    assert observation["humidity"] == 92.0
    assert observation["wind"] == 1.0
    assert observation["pressure"] is None
    assert observation["rainfall"] == 3.0


def test_normalize_respects_timezone_and_wind_unit_override():
    record = {**OFFICIAL_RECORD, "WIND_SPEED": "5"}
    observation = normalize_aws_payload(record, wind_unit="mps", timezone_name="Asia/Kolkata")[0]
    assert observation["wind"] == 5.0
    # 07:00 IST is 01:30 UTC.
    expected_ms = int(datetime(2026, 12, 23, 1, 30, tzinfo=timezone.utc).timestamp() * 1000)
    assert observation["timestamp"] == expected_ms


@pytest.mark.parametrize(
    "payload,match",
    [
        ({"message": "No data found"}, "did not contain"),
        ({**OFFICIAL_RECORD, "DATE": "not-a-date"}, "valid DATE/TIME"),
    ],
)
def test_unusable_aws_payloads_raise_data_errors(payload, match):
    with pytest.raises(IMDDataError, match=match):
        normalize_aws_payload(payload, "NDL")


def test_client_generates_jwt_sends_both_auth_headers_and_reuses_token():
    session = FakeSession(
        token_responses=[FakeResponse(200, {"access_token": "jwt-one", "expires_in": 3600})],
        get_responses=[
            FakeResponse(200, OFFICIAL_RECORD),
            FakeResponse(200, OFFICIAL_RECORD),
        ],
    )
    now = [1000.0]
    client = IMDClient(configured(), session=session, clock=lambda: now[0])

    first = client.fetch_aws("ndl")
    second = client.fetch_aws("NDL")

    assert first[0]["temperature"] == second[0]["temperature"] == 24.8
    assert len(session.post_calls) == 1
    token_url, token_kwargs = session.post_calls[0]
    assert token_url == "https://api.imd.test/api/oauth/token.php"
    assert token_kwargs["json"] == {"email": "observer@example.test", "password": "test-password"}
    assert len(session.get_calls) == 2
    for url, kwargs in session.get_calls:
        assert url == "https://api.imd.test/api/v1/aws_data"
        assert kwargs["params"] == {"id": "NDL"}
        assert kwargs["headers"]["X-API-KEY"] == "test-api-key"
        assert kwargs["headers"]["Authorization"] == "Bearer jwt-one"


def test_client_renews_token_after_401_once_and_retries_the_request():
    session = FakeSession(
        token_responses=[
            FakeResponse(200, {"access_token": "expired-token", "expires_in": 3600}),
            FakeResponse(200, {"access_token": "fresh-token", "expires_in": 3600}),
        ],
        get_responses=[FakeResponse(401, {"error": "expired"}), FakeResponse(200, OFFICIAL_RECORD)],
    )
    client = IMDClient(configured(), session=session, clock=lambda: 1000.0)

    assert client.fetch_aws("NDL")[0]["station_id"] == "NDL"
    assert len(session.post_calls) == 2
    assert session.get_calls[0][1]["headers"]["Authorization"] == "Bearer expired-token"
    assert session.get_calls[1][1]["headers"]["Authorization"] == "Bearer fresh-token"


def test_client_renews_token_proactively_when_expiry_passes():
    session = FakeSession(
        token_responses=[
            FakeResponse(200, {"access_token": "first-token", "expires_in": 60}),
            FakeResponse(200, {"access_token": "second-token", "expires_in": 60}),
        ],
        get_responses=[FakeResponse(200, OFFICIAL_RECORD), FakeResponse(200, OFFICIAL_RECORD)],
    )
    now = [1000.0]
    client = IMDClient(configured(), session=session, clock=lambda: now[0])
    client.fetch_aws("NDL")
    now[0] += 61
    client.fetch_aws("NDL")
    assert len(session.post_calls) == 2
    assert session.get_calls[1][1]["headers"]["Authorization"] == "Bearer second-token"


def test_transient_server_errors_are_retried_but_forbidden_is_not():
    sleeps = []
    session = FakeSession(
        token_responses=[FakeResponse(200, {"access_token": "jwt", "expires_in": 3600})],
        get_responses=[FakeResponse(503, {}), FakeResponse(200, OFFICIAL_RECORD)],
    )
    client = IMDClient(configured(), session=session, clock=lambda: 1000.0, sleep=sleeps.append)
    assert client.fetch_aws("NDL")[0]["station_id"] == "NDL"
    assert sleeps == [0.5]

    forbidden_session = FakeSession(
        token_responses=[FakeResponse(200, {"access_token": "jwt", "expires_in": 3600})],
        get_responses=[FakeResponse(403, {"detail": "not allowed"})],
    )
    forbidden = IMDClient(configured(), session=forbidden_session, clock=lambda: 1000.0)
    with pytest.raises(IMDAPIError, match="HTTP 403"):
        forbidden.fetch_aws("NDL")
    assert len(forbidden_session.get_calls) == 1


def test_authentication_failures_and_missing_credentials_do_not_echo_secrets():
    session = FakeSession(token_responses=[FakeResponse(401, {"error": "invalid test-password"})])
    client = IMDClient(configured(), session=session)
    with pytest.raises(IMDAuthError) as error:
        client.fetch_aws("NDL")
    assert "test-password" not in str(error.value)
    assert "test-api-key" not in str(error.value)

    settings = IMDSettings(api_key="", email="", password="hidden-password")
    with pytest.raises(IMDConfigError) as missing:
        IMDClient(settings)
    assert missing.value.missing == ["IMD_API_KEY", "IMD_API_EMAIL"]
    assert "hidden-password" not in str(missing.value)


def test_network_failure_is_converted_to_safe_api_error():
    session = FakeSession(
        token_responses=[FakeResponse(200, {"access_token": "jwt", "expires_in": 3600})],
        get_responses=[requests.ConnectionError("dns detail"), requests.ConnectionError("dns detail"), requests.ConnectionError("dns detail")],
    )
    sleeps = []
    client = IMDClient(configured(), session=session, clock=lambda: 1000.0, sleep=sleeps.append)
    with pytest.raises(IMDAPIError, match="Could not reach"):
        client.fetch_aws("NDL")
    assert sleeps == [0.5, 1.0]
