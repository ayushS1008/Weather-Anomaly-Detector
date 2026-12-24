# Weather Anomaly Detector — Open-Meteo edition

A browser dashboard for weather monitoring and anomaly review. Demo, CSV, and **Open-Meteo Live** run entirely in the browser with no backend. Open-Meteo mode combines deterministic statistical checks with a dependency-free JavaScript **Isolation Forest** trained locally on recent model history.

## Run the app

You can run it without installing packages:

~~~bash
python3 -m http.server 8000 --directory dist
~~~

Open http://localhost:8000. You can also double-click **dist/index.html** and use the dashboard directly from disk in Chrome.

## Files

- **index.html**, **styles.css** — responsive dashboard, dialogs, live status, and theme.
- **detector.js** — demo data generation, statistical checks, CSV validation, exports, and merging of ML findings into the chart/review event model.
- **ml-model.js** — dependency-free browser Isolation Forest, feature engineering, anomaly scoring, and ML finding generation.
- **openmeteo.js** — Open-Meteo fetch, normalization, 15-minute refresh, live status, and invocation of the browser ML model.
- **app.js** — interface state, charts, review workflow, ML dialogs, reports, and shared live-mode UI helpers. Original function names makeSeries, drawChart, renderAlerts, renderStations, and showToast are retained.

## Open-Meteo Live

- No API key, account, Flask server, SQLite database, or environment file is required. The browser calls the public Open-Meteo Forecast API directly.
- Default locations are New Delhi, Mumbai, and Pune. Edit **OPEN_METEO_LOCATIONS** near the top of **dist/openmeteo.js** to change their coordinates, names, or IDs, or add more locations.
- Each request asks for two prior days of hourly model history plus the latest current conditions, with wind in m/s and timestamps in UTC epoch time. Future forecast hours are filtered out before analysis.
- Readings stay in browser memory. While the page remains open, the dashboard refreshes every 15 minutes and shows a countdown. Closing or reloading clears the fetched history.
- The interface labels this source **Open-Meteo modelled weather**. These are model estimates for coordinates, not measurements from a physical automatic weather station.

The same page also serves demo telemetry and CSV imports. Demo data is simulated. CSV files stay in the browser session. Review status, sensitivity, and theme use localStorage when available.

## Detection

Each location and metric is analyzed by the browser's deterministic checks. A centered 12-neighbour rolling median and median absolute deviation (MAD) detect signal deviations. Metric-specific scale floors handle zero-MAD data. Other checks identify physical range breaches, rapid changes normalized by elapsed time, hour-long flatlines, and missing samples. Contiguous flags with the same rule become findings.

For Open-Meteo, **ml-model.js** trains 100 isolation trees per location using sensor levels, local robust deviations, rates of change, missing-channel indicators, and UTC time-of-day features. It requires at least 32 observations. The first four readings contribute to the forest and rolling context but are not reported as ML findings. The model is deterministic for a given location and history, runs entirely in the browser, and is rebuilt from the latest fetched history on every refresh.

An observation is reported when its Isolation Forest score reaches 0.64; scores of 0.72 or above are high priority. Scores are relative anomaly indices, not probabilities or confirmed sensor failures. ML-flagged points use purple markers, carry an **Isolation Forest** tag in the review queue, open an ML-specific explanation dialog, and appear with isolation_forest in exported reports. Statistical and ML findings share the same review workflow and quality counts.

The expected band is retrospective, not a forecast. Data quality measures the proportion of readings without quality flags. Acknowledging or resolving a finding changes the workflow, not the source measurements or quality score. Any anomaly requires operator review because genuine unusual weather can look anomalous.

## CSV format

Download a sample inside Import CSV, or supply:

~~~csv
timestamp,station_id,station_name,temperature,humidity,wind
2026-10-25T09:00:00+05:30,AWS-001,Hill Station,24.1,65.3,4.2
~~~

Use temperature in °C, relative humidity in %, wind speed in m/s. Timestamps must include a timezone. Blank sensor cells represent missing readings. Optional station_name defaults to the station ID. Maximum 2 MB, 10,000 rows, 50 stations, and 31 days, with at least 12 readings per station. Duplicate station/timestamp pairs are rejected.

## Verification

From the project root:

~~~bash
node --test tests/detector.test.cjs
~~~

The suite covers statistical checks, CSV validation, Open-Meteo normalization, browser Isolation Forest warm-up, clean-data behavior, injected-fault detection, and ML-result merging.
