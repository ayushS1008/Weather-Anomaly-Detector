# JavaScript dashboard upgrade

## Browser ML for Open-Meteo

- Added **dist/ml-model.js**, a dependency-free Isolation Forest that trains in the browser for each Open-Meteo location from the latest fetched history.
- Uses sensor levels, local robust deviations, rates of change, missing-channel indicators, and time-of-day features. Training starts at 32 observations and produces deterministic anomaly scores relative to each location's history.
- Re-enabled ML overlays, **Isolation Forest** tags, ML finding dialogs, combined statistical/ML quality counts, export detector labels, and new-finding notifications for Open-Meteo mode.
- Kept Open-Meteo backend-free: no Python service, external JavaScript library, or downloaded model artifact is required. The dashboard clearly frames ML flags as unusual modelled-weather patterns for review, not confirmed station faults.

## Open-Meteo-only dashboard UI

- Removed the IMD Live button, automatic `/api/status` probe, offline/setup banners, IMD refresh routing, and all backend-dependent UI state from the dashboard.
- Removed Isolation Forest overlays, tags, finding details, and detector report column from the frontend. The optional server ML implementation remains isolated under **backend/** and is not loaded by the page.
- Deleted **dist/live.js**; the small shared busy-state and banner helpers now live in **app.js**. The browser-only dashboard exposes only Demo, CSV, and Open-Meteo Live.

## Minimal Open-Meteo live mode

- Added **dist/openmeteo.js**, the single new file required for a browser-only live weather mode with no backend, API key, or environment configuration.
- Fetches two prior days of hourly model history and current conditions from Open-Meteo for editable New Delhi, Mumbai, and Pune coordinates, converts readings into the existing timestamp/temperature/humidity/wind schema, and filters future forecast hours.
- Reuses the existing statistical anomaly detector and review workflow, with a 15-minute in-browser refresh, countdown, manual refresh, partial-location warning, and automatic notifications for new findings.
- Clearly labels Open-Meteo readings as modelled weather rather than automatic weather station observations. The optional IMD backend remained available separately.

## IMD AWS live monitoring

- Added an optional Flask backend that authenticates with IMD's registered account JWT and IP-bound API key, refreshes short-lived tokens automatically, retries transient failures, and normalizes official AWS/ARG records into the dashboard's timestamp, temperature, humidity, and wind schema.
- Added SQLite history with deduplicated station observations, per-station connection status, last-success timestamps, and failure details that never delete good readings.
- Added per-station scikit-learn Isolation Forest scoring over sensor levels, local robust deviations, rates of change, missing-channel indicators, and time-of-day context. ML flags overlay the chart and join the existing review queue as explainable findings.
- Added IMD Live mode with 15-minute foreground and background refresh, a live connection banner, countdown, manual refresh, partial/total failure handling, last-updated status, and automatic in-app notifications for new anomalies.
- Preserved demo and CSV modes, existing detector APIs, CSV export/import, local review actions, charts, filters, responsive layout, and dark theme. Reports now include a detector column.
- Documented static-public-IP deployment, environment variables, unit/timestamp assumptions, API routes, and verification commands.

## Signal-first visual upgrade

- Made the chart the focal point with a larger dark plotting surface and a data-driven anomaly annotation.
- Moved analysis actions into the page heading and simplified the filter row.
- Gave the quality summary a larger progress ring and increased the summary measurements.
- Expanded the findings queue, distinguished high-priority findings, and restored event durations in the list.
- Preserved the sidebar, teal identity, detector, CSV workflow, and review actions.
- Versioned the CSS and UI script URLs so returning browsers fetch the new design.

## Focused UI polish

- Preserved the sidebar, teal palette, overview cards, signal/review split, and existing workflows.
- Removed redundant heading labels and simplified interface copy.
- Increased control and measurement text sizes, strengthened muted-text contrast, and standardized metadata.
- Refined selected navigation, keyboard focus, button feedback, chart bands, and finding-card hover states.
- Kept the detector and application logic unchanged.

## Design refresh

- Added a dark navigation rail with section links and an active location indicator.
- Strengthened the overview hierarchy with a compact filter toolbar and a prominent data-quality card.
- Refined sensor tabs, chart gridlines, unit typography, finding cards, and station table spacing.
- Reworked tablet/mobile navigation and kept detection settings available at every size.
- Improved dark-theme chart contrast and retained all detection, import, export, and review features.

## Analysis and data

- Replaced fixed anomaly cards with findings calculated from sensor readings.
- Added robust median/MAD scoring, physical range checks, time-aware rate checks, flatlines, and missing data detection.
- Grouped consecutive flags into explainable incidents with recommended checks.
- Added six-station demo data, 6/24/48-hour windows, and three sensitivity levels.
- Calculated network counts, flagged readings, and data quality from the active dataset.
- Added local CSV import with validation, sample download, and findings report export.

## Review workflow

- Added severity and status filters, searchable station health, and station navigation.
- Added finding-detail dialogs, acknowledgement, resolution, and reopening.
- Saved review actions by dataset and incident, plus theme and sensitivity preferences.

## Interface

- Refreshed the dashboard around a compact overview, signal explorer, review queue, and station table.
- Added expected-range bands, missing-data gaps, peer median overlay, hover inspection, and keyboard chart navigation.
- Added responsive layouts, dark mode, native accessible dialogs, visible focus, and empty/error states.
- Clearly labeled demo telemetry and the limits of statistical detection.

## Source compatibility

- Retained `makeSeries()`, `drawChart()`, `renderAlerts()`, `renderStations()`, and `showToast()`.
- Kept a dependency-free HTML/CSS/JavaScript project; added `detector.js` for reusable detection logic.
- Left the separate Streamlit application unchanged.
