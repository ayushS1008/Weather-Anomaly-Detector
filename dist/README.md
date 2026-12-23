# Weather Anomaly Detector — Live Weather edition

A browser dashboard for automatic weather station quality control. Demo, CSV, and the minimal **Open-Meteo Live** mode run entirely in the browser with no backend. The optional **IMD Live** mode uses a small Python backend to collect real IMD Automatic Weather Station observations, keep credentials private, store history in SQLite, and run an Isolation Forest alongside the existing statistical checks.

## Minimal Open-Meteo live mode — no backend

From the project root:

~~~bash
python3 -m http.server 8000 --directory dist
~~~

Open http://localhost:8000 and select **Open-Meteo Live**. The browser calls the public Open-Meteo Forecast API directly; no API key, account, Flask server, SQLite file, or environment file is needed.

- The minimal version is implemented in one new file: **dist/openmeteo.js**.
- Default locations are New Delhi, Mumbai, and Pune. Edit **OPEN_METEO_LOCATIONS** near the top of **dist/openmeteo.js** to change their coordinates, names, or IDs, or add more locations.
- Each request asks for two prior days of hourly model history plus the latest current conditions, with wind already in m/s and timestamps in UTC epoch time. Future forecast hours are filtered out before analysis.
- The existing statistical detector runs in the browser. Open-Meteo minimal mode does not use the Python Isolation Forest or SQLite history.
- Readings stay in browser memory. While the page remains open, the dashboard refreshes every 15 minutes and shows a countdown. Closing or reloading the page ends collection and clears the fetched history.
- The interface labels this source **Open-Meteo modelled weather**. These are model estimates for coordinates, not measurements from an automatic weather station, so this mode is intended for a live demonstration rather than real sensor-fault claims.

The same static command also serves demo and CSV modes. Demo telemetry is simulated and clearly labelled. CSV files stay in the browser session. Review status, sensitivity, and theme use localStorage when available.

## Run IMD Live

IMD's API portal requires an account, an API key bound to the calling server's **static public IP**, and a short-lived JWT generated from your registered email and password. Run the backend on that server; credentials never go to the browser.

1. Install the backend dependencies:

~~~bash
.venv/bin/python -m pip install -r backend/requirements-dev.txt
~~~

2. Create the private environment file and fill in the credentials issued by the IMD portal:

~~~bash
cp .env.example .env
~~~

At minimum set:

~~~text
IMD_API_KEY=...
IMD_API_EMAIL=...
IMD_API_PASSWORD=...
IMD_STATIONS=NDL
~~~

**IMD_STATIONS** is a comma-separated list of AWS call signs. **NDL** (Lodi Road, New Delhi) is the example used in IMD's API reference; replace or extend it with the stations available to your account.

3. Start the server:

~~~bash
.venv/bin/python -m backend
~~~

Open http://127.0.0.1:8000. When stored IMD history exists, the dashboard starts in IMD Live mode. Otherwise it stays in demo mode until you select **IMD Live**. If credentials are missing, the dashboard shows exactly which environment variables are needed while demo and CSV modes continue to work.

The backend binds to 127.0.0.1 by default. Use **IMD_HOST** and **IMD_PORT** to change that. It is a development server suitable for a college project; put Flask behind a production WSGI server if you expose it more widely.

### Refreshing and storage

- The backend collector refreshes every **15 minutes** by default while it is running. Change this with **IMD_COLLECT_INTERVAL_SECONDS** (minimum 60).
- While IMD Live is open, the dashboard also performs a 15-minute refresh and shows the next-sync countdown. **Refresh IMD** triggers an immediate refresh.
- Observations are deduplicated by station and observation timestamp and saved in **weather.db**. Override the path with **IMD_DB_PATH**.
- A failed station poll never deletes good history. Partial or total failures appear in the live connection banner; the last stored readings remain visible when available.
- After each refresh, the dashboard automatically updates its charts and findings. New open anomalies produce an in-app notification; high-priority ones stay visible longer.

### Unit and timestamp assumptions

IMD's Current Weather API documentation reports wind in km/h and observation times in UTC. The normalizer therefore converts **WIND_SPEED** from km/h to the dashboard's m/s and treats naive IMD timestamps as UTC by default. If your assigned AWS response is verified to use different units, set **IMD_WIND_UNIT** to **kmph**, **mps**, or **mph**, and **IMD_TIMEZONE** to the appropriate IANA zone such as **Asia/Kolkata**. These settings are deliberately explicit because IMD's station feeds should be checked against your account's live response.

### Backend API

- **GET /api/status** — setup state, missing variable names, station connection status, stored-reading count, and refresh metadata. Secrets are never returned.
- **POST /api/live/refresh** — refresh every configured station, store observations, run Isolation Forest, and return the normalized dataset plus findings and status. Returns 503 when credentials are missing and 502 when every station fails.
- **GET /api/live/dataset** — return the latest stored normalized readings and ML result without contacting IMD.

The browser receives only normalized readings: timestamp in milliseconds, temperature in °C, relative humidity in %, and wind in m/s. Authentication headers, account credentials, and raw IMD responses stay on the server.

## Files

- **index.html**, **styles.css** — responsive dashboard and live-feed status UI.
- **detector.js** — data generation, statistical checks, CSV validation, exports, and ML-result merging.
- **app.js** — interface state, charting, review workflow, and API client. Original function names makeSeries, drawChart, renderAlerts, renderStations, and showToast are retained.
- **openmeteo.js** — browser-only Open-Meteo fetch, normalization, 15-minute refresh, and live status. This is the only new file required by minimal Open-Meteo mode.
- **live.js** — IMD Live connection state, refresh scheduling, countdown, and in-app notifications.
- **backend/imd.py** — official IMD OAuth/JWT flow, API-key headers, retries, and AWS record normalization.
- **backend/store.py** — SQLite stations, readings, feed status, and metadata.
- **backend/anomaly_detector.py** — scikit-learn Isolation Forest scoring and ML findings.
- **backend/service.py**, **backend/scheduler.py**, **backend/web.py** — refresh orchestration, background collector, Flask routes, and static hosting.
- **.env.example** — documented environment variables with empty secret values.
- **CHANGELOG.md** — summary of this upgrade.

## Detection

Each station and metric is analyzed by the browser's deterministic checks. A centered 12-neighbour rolling median and median absolute deviation (MAD) detect signal deviations. Metric-specific scale floors handle zero-MAD data. Other checks identify physical range breaches, rapid changes normalized by elapsed time, hour-long flatlines, and missing samples. Contiguous flags with the same rule become findings.

Open-Meteo minimal mode uses these statistical checks only. For IMD Live, the Python backend also trains an **Isolation Forest** per station once at least 32 observations exist. Its features combine sensor levels, local robust deviations, rates of change, missing-channel indicators, and time of day. Flagged observations are overlaid as purple markers; ML findings appear in the same queue with an **Isolation Forest** tag. The anomaly index is a relative score, not a calibrated probability. A real extreme weather event can be unusual without being a sensor fault, so every finding requires operator review. The first few observations are treated as warm-up context.

The expected band is retrospective, not a forecast. Data quality measures the proportion of readings without quality flags. Acknowledging or resolving a finding updates the workflow, not the source measurements or quality score. Review actions are stored in the browser for this prototype; the server does not have a multi-user review database.

## CSV format

Download a sample inside Import CSV, or supply:

~~~csv
timestamp,station_id,station_name,temperature,humidity,wind
2026-10-25T09:00:00+05:30,AWS-001,Hill Station,24.1,65.3,4.2
~~~

Use temperature in °C, relative humidity in %, wind speed in m/s. Timestamps must include a timezone. Blank sensor cells represent missing readings. Optional station_name defaults to the station ID. Maximum 2 MB, 10,000 rows, 50 stations, and 31 days, with at least 12 readings per station. Duplicate station/timestamp pairs are rejected. Imported datasets are not written to the live SQLite database.

## Verification

From the project root:

~~~bash
node --test tests/detector.test.cjs
.venv/bin/python -m pytest -q tests/test_imd_client.py tests/test_store_and_detector.py tests/test_live_api.py
~~~

The Python suite uses recorded contract-shaped responses and injected fake clients. A real refresh requires the account credentials and static-IP registration described above; the test suite verifies the documented authentication and normalization contract without embedding any secrets.
