"""Authenticated IMD AWS client and observation normalizer.

The official portal uses two credentials on every data request:

* ``X-API-KEY`` — a development or production key bound to the calling server's
  registered static public IP address.
* ``Authorization: Bearer <JWT>`` — a short-lived token generated from the
  registered account's email and password.

Only this server-side module ever sees those values.
"""

from __future__ import annotations

import math
import re
import time
from datetime import datetime, timezone as dt_timezone
from typing import Any, Callable, Mapping
from urllib.parse import urljoin
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import requests

from .config import IMDSettings


class IMDError(RuntimeError):
    """Base class for errors safe to show in the dashboard."""

    code = "imd_error"


class IMDConfigError(IMDError):
    code = "imd_not_configured"

    def __init__(self, missing: list[str]):
        self.missing = missing
        super().__init__("IMD configuration is incomplete or invalid: " + ", ".join(missing))


class IMDAuthError(IMDError):
    code = "imd_auth_failed"


class IMDAPIError(IMDError):
    code = "imd_api_error"


class IMDDataError(IMDError):
    code = "imd_invalid_data"


_MISSING_TEXT = {"", "NULL", "NONE", "NAN", "NA", "N/A", "-", "--", "MISSING"}
_SENTINEL_NUMBERS = {-9999.0, -999.0, -99.9, 999.0, 999.9, 9999.0}
_WIND_FACTORS = {"kmph": 1 / 3.6, "mps": 1.0, "mph": 0.44704}


def _normalized_keys(record: Mapping[str, Any]) -> dict[str, Any]:
    return {re.sub(r"[\s-]+", "_", str(key).strip().upper()): value for key, value in record.items()}


def _first(record: Mapping[str, Any], *aliases: str) -> Any:
    for alias in aliases:
        value = record.get(alias)
        if value is not None and not (isinstance(value, str) and not value.strip()):
            return value
    return None


def _number(raw: Any) -> float | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        value = float(raw)
    else:
        text = str(raw).strip().replace(",", "")
        if text.upper() in _MISSING_TEXT:
            return None
        if text.endswith("%"):
            text = text[:-1].strip()
        try:
            value = float(text)
        except ValueError:
            return None
    if not math.isfinite(value) or value in _SENTINEL_NUMBERS:
        return None
    return value


def _prettify_name(value: Any) -> str:
    text = re.sub(r"_+", " ", str(value or "")).strip()
    return " ".join(part.capitalize() for part in text.split())


def _extract_records(payload: Any, depth: int = 0) -> list[dict[str, Any]]:
    if depth > 5:
        return []
    if isinstance(payload, list):
        records: list[dict[str, Any]] = []
        for item in payload:
            records.extend(_extract_records(item, depth + 1))
        return records
    if not isinstance(payload, dict):
        return []

    keys = _normalized_keys(payload)
    identity_or_value = {
        "CALL_SIGN",
        "CALLSIGN",
        "STATION",
        "STATION_ID",
        "DATE",
        "TIME",
        "TEMP",
        "TEMPERATURE",
        "RH",
        "HUMIDITY",
        "WIND_SPEED",
        "WINDSPEED",
        "MSLP",
    }
    if len(identity_or_value.intersection(keys)) >= 2:
        return [payload]
    if isinstance(keys.get("FEATURES"), list):
        return _extract_records(keys["FEATURES"], depth + 1)
    for wrapper in ("DATA", "RECORDS", "RESULT", "RESULTS", "AWS_DATA", "OBSERVATIONS"):
        if wrapper in keys:
            records = _extract_records(keys[wrapper], depth + 1)
            if records:
                return records
    return []


def _parse_datetime_text(value: Any, tz: ZoneInfo) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        seconds = float(value)
        if not math.isfinite(seconds) or seconds <= 0:
            return None
        if seconds > 10_000_000_000:  # Epoch milliseconds.
            seconds /= 1000
        return datetime.fromtimestamp(seconds, tz=dt_timezone.utc)
    text = str(value).strip()
    if not text:
        return None
    # Z is accepted by fromisoformat on recent Python versions, but normalize it
    # explicitly so the supported behaviour is clear.
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        parsed = None
        for fmt in (
            "%Y-%m-%d %H:%M:%S",
            "%Y-%m-%d %H:%M",
            "%d-%m-%Y %H:%M:%S",
            "%d/%m/%Y %H:%M:%S",
            "%Y/%m/%d %H:%M:%S",
        ):
            try:
                parsed = datetime.strptime(text, fmt)
                break
            except ValueError:
                continue
    if parsed is None:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=tz)
    return parsed.astimezone(dt_timezone.utc)


def _parse_date_and_time(date_value: Any, time_value: Any, tz: ZoneInfo) -> datetime | None:
    date_text = "" if date_value is None else str(date_value).strip()
    time_text = "" if time_value is None else str(time_value).strip()
    if not date_text and not time_text:
        return None

    # A full ISO timestamp in the date field takes precedence.
    if date_text and ("T" in date_text or " " in date_text or ":" in date_text):
        parsed = _parse_datetime_text(date_text, tz)
        if parsed is not None:
            return parsed

    if date_text:
        date_text = date_text.rstrip("Zz")
        parsed_date = None
        for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%Y/%m/%d"):
            try:
                parsed_date = datetime.strptime(date_text[:10], fmt).date()
                break
            except ValueError:
                continue
        if parsed_date is None:
            # Some feeds label the date field DAT rather than DATE.
            parsed = _parse_datetime_text(date_text, tz)
            if parsed is not None:
                return parsed
            return None
    else:
        parsed = _parse_datetime_text(time_text, tz)
        return parsed

    if not time_text:
        time_text = "00:00:00"
    # The public AWS layer exposes a time-only value with a placeholder epoch
    # date. Keep only its clock portion when a real observation date is present.
    clock = time_text.split("T", 1)[1] if "T" in time_text else time_text
    clock = clock.rstrip("Zz")
    for fmt in ("%H:%M:%S.%f", "%H:%M:%S", "%H:%M"):
        try:
            parsed_time = datetime.strptime(clock, fmt).time()
            break
        except ValueError:
            parsed_time = None
    if parsed_time is None:
        return None
    return datetime.combine(parsed_date, parsed_time, tzinfo=tz).astimezone(dt_timezone.utc)


def _parse_observation_time(record: Mapping[str, Any], tz: ZoneInfo) -> datetime:
    for alias in ("TIMESTAMP", "OBSERVED_AT", "OBSERVATION_TIMESTAMP", "DATETIME", "DATE_TIME"):
        parsed = _parse_datetime_text(record.get(alias), tz)
        if parsed is not None:
            return parsed
    date_value = _first(record, "DATE", "OBSERVATION_DATE", "DAT")
    time_value = _first(record, "TIME", "OBSERVATION_TIME", "OBS_TIME")
    parsed = _parse_date_and_time(date_value, time_value, tz)
    if parsed is None:
        raise IMDDataError("IMD observation has no valid DATE/TIME timestamp.")
    return parsed


def normalize_aws_payload(
    payload: Any,
    requested_call_sign: str = "",
    *,
    wind_unit: str = "kmph",
    timezone_name: str = "UTC",
) -> list[dict[str, Any]]:
    """Convert official AWS records into the dashboard's canonical readings."""
    if wind_unit not in _WIND_FACTORS:
        raise IMDConfigError([f"IMD_WIND_UNIT must be one of {', '.join(_WIND_FACTORS)}"])
    try:
        tz = ZoneInfo(timezone_name)
    except ZoneInfoNotFoundError as exc:
        raise IMDConfigError([f"IMD_TIMEZONE is not a known timezone: {timezone_name}"]) from exc

    records = _extract_records(payload)
    if not records:
        raise IMDDataError("IMD response did not contain an AWS observation record.")

    normalized: list[dict[str, Any]] = []
    last_error: IMDDataError | None = None
    for original in records:
        record = _normalized_keys(original)
        try:
            observed = _parse_observation_time(record, tz)
        except IMDDataError as exc:
            last_error = exc
            continue

        call_sign = str(_first(record, "CALL_SIGN", "CALLSIGN", "STATION_CODE") or requested_call_sign).strip().upper()
        imd_code = _first(record, "ID", "STATION_ID", "AWS_ID")
        if not call_sign:
            call_sign = str(imd_code or "IMD-AWS").strip().upper()
        station_name = _prettify_name(_first(record, "STATION", "STATION_NAME", "NAME")) or call_sign

        temperature = _number(_first(record, "TEMP", "TEMPERATURE", "TEMPERATURE_C", "AIR_TEMPERATURE"))
        humidity = _number(_first(record, "RH", "HUMIDITY", "RELATIVE_HUMIDITY"))
        raw_wind = _number(_first(record, "WIND_SPEED", "WINDSPEED", "WIND_SPEED_KMPH", "WS"))
        wind = None if raw_wind is None else raw_wind * _WIND_FACTORS[wind_unit]

        normalized.append(
            {
                "station_id": call_sign,
                "station_name": station_name,
                "timestamp": int(observed.timestamp() * 1000),
                "temperature": None if temperature is None else round(temperature, 3),
                "humidity": None if humidity is None else round(humidity, 3),
                "wind": None if wind is None else round(wind, 3),
                "pressure": _number(_first(record, "MSLP", "PRESSURE", "SLP")),
                "rainfall": _number(_first(record, "RAINFALL", "RAIN", "RAIN_24", "RAINFALL_24")),
                "imd_code": None if imd_code is None else str(imd_code).strip(),
                "district": _prettify_name(_first(record, "DISTRICT")) or None,
                "state": _prettify_name(_first(record, "STATE")) or None,
                "raw": original,
            }
        )

    if not normalized:
        raise last_error or IMDDataError("No readable AWS observations were returned by IMD.")
    return sorted(normalized, key=lambda item: item["timestamp"])


class IMDClient:
    """Small stateful client; only the short-lived JWT is cached in memory."""

    TOKEN_PATH = "/api/oauth/token.php"
    AWS_PATH = "/api/v1/aws_data"

    def __init__(
        self,
        settings: IMDSettings,
        *,
        session: requests.Session | None = None,
        clock: Callable[[], float] = time.time,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        missing = settings.missing_fields()
        if missing:
            raise IMDConfigError(missing)
        if settings.wind_unit not in _WIND_FACTORS:
            raise IMDConfigError([f"IMD_WIND_UNIT must be one of {', '.join(_WIND_FACTORS)}"])
        try:
            ZoneInfo(settings.timezone)
        except ZoneInfoNotFoundError as exc:
            raise IMDConfigError([f"IMD_TIMEZONE is not a known timezone: {settings.timezone}"]) from exc
        self.settings = settings
        self.session = session or requests.Session()
        self._clock = clock
        self._sleep = sleep
        self._token: str | None = None
        self._token_valid_until = 0.0

    def _url(self, path: str) -> str:
        return urljoin(self.settings.api_base_url.rstrip("/") + "/", path.lstrip("/"))

    @staticmethod
    def _json(response: Any) -> dict[str, Any]:
        try:
            data = response.json()
        except (ValueError, TypeError) as exc:
            raise IMDAPIError("IMD returned a response that was not valid JSON.") from exc
        if not isinstance(data, dict):
            raise IMDAPIError("IMD returned an unexpected response format.")
        return data

    def _refresh_token(self) -> None:
        try:
            response = self.session.post(
                self._url(self.TOKEN_PATH),
                json={"email": self.settings.email, "password": self.settings.password},
                headers={"Accept": "application/json"},
                timeout=self.settings.request_timeout,
            )
        except requests.RequestException as exc:
            raise IMDAuthError("Could not reach the IMD authentication endpoint.") from exc
        if response.status_code != 200:
            raise IMDAuthError(f"IMD authentication failed (HTTP {response.status_code}).")
        data = self._json(response)
        token = data.get("access_token") or data.get("accessToken") or data.get("token")
        if not isinstance(token, str) or not token.strip():
            raise IMDAuthError("IMD authentication did not return an access token.")
        try:
            expires_in = float(data.get("expires_in", data.get("expiresIn", 3600)))
        except (TypeError, ValueError):
            expires_in = 3600.0
        # Refresh one minute early. Very short-lived test tokens still remain usable.
        margin = min(60.0, max(0.0, expires_in * 0.1))
        self._token = token.strip()
        self._token_valid_until = self._clock() + max(0.0, expires_in - margin)

    def _access_token(self) -> str:
        if not self._token or self._clock() >= self._token_valid_until:
            self._refresh_token()
        assert self._token is not None
        return self._token

    def _request_json(self, path: str, params: Mapping[str, str] | None = None) -> Any:
        transient_attempts = 0
        refreshed_for_auth = False
        while True:
            headers = {
                "X-API-KEY": self.settings.api_key,
                "Authorization": f"Bearer {self._access_token()}",
                "Accept": "application/json",
            }
            try:
                response = self.session.get(
                    self._url(path), params=dict(params or {}), headers=headers, timeout=self.settings.request_timeout
                )
            except requests.RequestException as exc:
                if transient_attempts < 2:
                    transient_attempts += 1
                    self._sleep(0.5 * transient_attempts)
                    continue
                raise IMDAPIError("Could not reach the IMD AWS API. Check server networking and firewalls.") from exc

            status = response.status_code
            if status == 401 and not refreshed_for_auth:
                refreshed_for_auth = True
                self._token = None
                self._token_valid_until = 0.0
                self._refresh_token()
                continue
            if status in (429, 500, 502, 503, 504) and transient_attempts < 2:
                transient_attempts += 1
                self._sleep(0.5 * transient_attempts)
                continue
            if status == 401:
                raise IMDAuthError("IMD rejected the JWT after it was refreshed (HTTP 401).")
            if status == 403:
                raise IMDAPIError("IMD denied access (HTTP 403). Check the API key, static IP registration, and endpoint permission.")
            if status >= 400:
                raise IMDAPIError(f"IMD AWS API returned HTTP {status}.")
            try:
                return response.json()
            except (ValueError, TypeError) as exc:
                raise IMDAPIError("IMD returned an AWS response that was not valid JSON.") from exc

    def fetch_aws(self, call_sign: str) -> list[dict[str, Any]]:
        """Fetch and normalize observations for one IMD AWS call sign."""
        clean = call_sign.strip().upper()
        if not clean:
            raise IMDConfigError(["IMD_STATIONS must contain at least one call sign"])
        payload = self._request_json(self.AWS_PATH, {"id": clean})
        return normalize_aws_payload(
            payload,
            clean,
            wind_unit=self.settings.wind_unit,
            timezone_name=self.settings.timezone,
        )
