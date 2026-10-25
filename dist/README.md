# Weather Anomaly Detector — JavaScript edition

A dependency-free browser dashboard for automatic weather station quality control. All processing runs on your device. The default network is simulated telemetry, clearly labeled in the interface.

## Run in VS Code

Keep `index.html`, `styles.css`, `detector.js`, and `app.js` together. Open the folder in VS Code, then use Live Server or run:

```bash
python3 -m http.server 8000
```

Open http://localhost:8000. You can also open `index.html` directly; device storage behavior depends on your browser.

## Files

- `index.html`: dashboard structure and native dialogs.
- `styles.css`: responsive light/dark theme.
- `detector.js`: data generation, statistical checks, CSV parsing, and exports; also supports Node.js for testing.
- `app.js`: interface state and interactions. Original function names `makeSeries`, `drawChart`, `renderAlerts`, `renderStations`, and `showToast` are retained.
- `CHANGELOG.md`: summary of this upgrade.

## Detection

Each station and metric is analyzed independently. A centered 12-neighbor rolling median and median absolute deviation (MAD) detect signal deviations. Metric-specific scale floors handle zero-MAD data. Other checks identify physical range breaches, rapid changes normalized by elapsed time, hour-long flatlines, and missing samples. Contiguous flags with the same rule become findings.

The expected band is retrospective, not a forecast. Deviation scores are not calibrated probabilities. Flatlines and out-of-range values require operator review. There is no trained machine-learning model, automated maintenance action, or live station connection.

Data quality measures the proportion of readings without quality flags. Acknowledging or resolving a finding updates the workflow, not the source measurements or quality score.

## Import your readings

Download a sample inside Import CSV, or supply these columns:

```csv
timestamp,station_id,station_name,temperature,humidity,wind
2026-10-25T09:00:00+05:30,AWS-001,Hill Station,24.1,65.3,4.2
```

Use temperature in °C, relative humidity in %, wind speed in m/s. Timestamps must include a timezone. Blank sensor cells represent missing readings. Optional `station_name` defaults to the station ID. Duplicate station/timestamp pairs are rejected. Maximum 2 MB, 10,000 rows, 50 stations, and 31 days, with at least 12 readings per station.

Missing timestamps are inferred only when at least 75% of intervals match the median sampling cadence. Expanded datasets are capped at 20,000 packets. Sensor magnitudes above ±1,000,000 are rejected as encoding errors; ordinary physically implausible readings are retained and flagged.

Imported datasets stay in memory for the session. Review statuses, sensitivity, and theme use localStorage when available; review IDs include the dataset fingerprint. CSV export includes all findings in the selected time window, with review statuses and analysis settings.

## Verification

From the parent source project, run `node --test tests/detector.test.cjs`. No packages or build step are required.
