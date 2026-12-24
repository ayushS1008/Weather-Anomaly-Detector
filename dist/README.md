# Weather Anomaly Detector — Open-Meteo edition

A browser dashboard for weather monitoring and anomaly review. Demo, CSV, and **Open-Meteo Live** run entirely in the browser with no backend. Open-Meteo mode combines deterministic statistical checks with a dependency-free JavaScript **Isolation Forest** trained locally on recent model history. The earlier IMD AWS backend remains in the repository as optional server-side code, but it is no longer loaded or shown by the dashboard UI.

## Minimal Open-Meteo live mode — no backend

From the project root:

~~~bash
python3 -m http.server 8000 --directory dist
~~~

Open http://localhost:8000 and select **Open-Meteo Live**. The browser calls the public Open-Meteo Forecast API directly; no API key, account, Flask server, SQLite file, or environment file is needed.

- Live retrieval and UI state live in **dist/openmeteo.js**. The browser ML model lives in one additional runtime file, **dist/ml-model.js**; there is no Python dependency, model server, or model binary.
- Default locations are New Delhi, Mumbai, and Pune. Edit **OPEN_METEO_LOCATIONS** near the top of **dist/openmeteo.js** to change their coordinates, names, or IDs, or add more locations.
- Each request asks for two prior days of hourly model history plus the latest current conditions, with wind already in m/s and timestamps in UTC epoch time. Future forecast hours are filtered out before analysis.
- The existing statistical detector runs in the browser. Each refresh also trains a local Isolation Forest per location once at least 32 readings are available. Open-Meteo mode does not use the Python backend, its scikit-learn model, or SQLite history.
- Readings stay in browser memory. While the page remains open, the dashboard refreshes every 15 minutes and shows a countdown. Closing or reloading the page ends collection and clears the fetched history.
- The interface labels this source **Open-Meteo modelled weather**. These are model estimates for coordinates, not measurements from an automatic weather station, so this mode is intended for a live demonstration rather than real sensor-fault claims.

The same static command also serves demo and CSV modes. Demo telemetry is simulated and clearly labelled. CSV files stay in the browser session. Review status, sensitivity, and theme use localStorage when available.

## Optional IMD backend — not shown in the dashboard

The server-side IMD implementation is retained for direct API use and testing. The current dashboard does not request `/api/status` or `/api/live/*`, has no IMD button or banner, and does not merge server ML findings into its charts or queue.

IMD's API portal requires an account, an API key bound to the calling server's **static public IP**, and a short-lived JWT generated from your registered email and password.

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

The backend still serves the dashboard at http://127.0.0.1:8000, where only Demo, CSV, and Open-Meteo modes are visible. Use the backend endpoints directly if you need the IMD feed.

The backend binds to 127.0.0.1 by default. Use **IMD_HOST** and **IMD_PORT** to change that. It is a development server suitable for a college project; put Flask behind a production WSGI server if you expose it more widely.

### Refreshing and storage

- The backend collector refreshes every **15 minutes** by default while it is running. Change this with **IMD_COLLECT_INTERVAL_SECONDS** (minimum 60).
- Observations are deduplicated by station and observation timestamp and saved in **weather.db**. Override the path with **IMD_DB_PATH**.
- A failed station poll never deletes good history. Partial or total failures are reported in the API response and station status fields.
- Backend ML findings remain in the `/api/live/refresh` and `/api/live/dataset` responses; they are not displayed by the current UI.

### Unit and timestamp assumptions

IMD's Current Weather API documentation reports wind in km/h and observation times in UTC. The normalizer therefore converts **WIND_SPEED** from km/h to the dashboard's m/s and treats naive IMD timestamps as UTC by default. If your assigned AWS response is verified to use different units, set **IMD_WIND_UNIT** to **kmph**, **mps**, or **mph**, and **IMD_TIMEZONE** to the appropriate IANA zone such as **Asia/Kolkata**. These settings are deliberately explicit because IMD's station feeds should be checked against your account's live response.

### Backend API

- **GET /api/status** — setup state, missing variable names, station connection status, stored-reading count, and refresh metadata. Secrets are never returned.
- **POST /api/live/refresh** — refresh every configured station, store observations, run Isolation Forest, and return the normalized dataset plus findings and status. Returns 503 when credentials are missing and 502 when every station fails.
- **GET /api/live/dataset** — return the latest stored normalized readings and ML result without contacting IMD.

The browser receives only normalized readings: timestamp in milliseconds, temperature in °C, relative humidity in %, and wind in m/s. Authentication headers, account credentials, and raw IMD responses stay on the server.

## Files

- **index.html**, **styles.css** — responsive dashboard and live-feed status UI.
- **detector.js** — data generation, statistical checks, CSV validation, exports, and merging of browser ML findings into the chart/review event model.
- **ml-model.js** — dependency-free browser Isolation Forest, feature engineering, anomaly scoring, and ML finding generation for Open-Meteo locations.
- **app.js** — interface state, charting, review workflow, statistical + ML union, ML finding dialogs, reports, and the small shared live-mode UI helpers. Original function names makeSeries, drawChart, renderAlerts, renderStations, and showToast are retained.
- **openmeteo.js** — browser-only Open-Meteo fetch, normalization, 15-minute refresh, live status, and invocation of the browser ML model.
- **backend/** — optional server-only IMD client, SQLite store, Isolation Forest, scheduler, and Flask routes. These files are not required to run the Open-Meteo dashboard.
- **.env.example** — documented environment variables with empty secret values.
- **CHANGELOG.md** — summary of this upgrade.

## Detection

Each station and metric is analyzed by the browser's deterministic checks. A centered 12-neighbour rolling median and median absolute deviation (MAD) detect signal deviations. Metric-specific scale floors handle zero-MAD data. Other checks identify physical range breaches, rapid changes normalized by elapsed time, hour-long flatlines, and missing samples. Contiguous flags with the same rule become findings.

For Open-Meteo, **dist/ml-model.js** trains 100 isolation trees per location using sensor levels, local robust deviations, rates of change, missing-channel indicators, and UTC time-of-day features. It requires at least 32 observations. The first four readings contribute to the forest and rolling context but are not reported as ML findings. The model is deterministic for a given location and history, runs entirely in the browser, and is rebuilt from the latest fetched history on every refresh.

An observation is reported when its Isolation Forest score reaches 0.64; scores of 0.72 or above are high priority. Scores are relative anomaly indices, not probabilities or confirmed sensor failures. ML-flagged points use purple markers, carry an **Isolation Forest** tag in the review queue, open an ML-specific explanation dialog, and appear with `isolation_forest` in exported reports. Statistical and ML findings share the same review workflow. The optional Python backend retains its separate scikit-learn model for direct API responses, but the dashboard does not call it.

Any anomaly, whether statistical or ML-derived, requires operator review because genuine unusual weather can look anomalous. Open-Meteo is modelled weather, so the browser ML model should be presented as anomaly-pattern detection on model data rather than proof of a physical AWS sensor fault.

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

The JavaScript suite covers statistical checks, Open-Meteo normalization, browser Isolation Forest warm-up/clean-data/injected-fault behavior, and ML-result merging. The Python suite covers the optional backend using contract-shaped responses and fake clients; it requires no embedded credentials.
