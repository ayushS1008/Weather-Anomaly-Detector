# JavaScript dashboard upgrade

## Final Open-Meteo-only cleanup

- Removed the inactive server-side backend package, its environment example, and all backend-only Python tests from the repository.
- Removed backend-specific ignore rules, setup instructions, API documentation, and historical server feature notes from the current project documentation.
- Kept the generic ML merge helper in **detector.js** because it is actively used by the browser Isolation Forest in Open-Meteo mode. The deliverable is now a browser-only application with no server or credential configuration.

## Browser ML for Open-Meteo

- Added **dist/ml-model.js**, a dependency-free Isolation Forest that trains in the browser for each Open-Meteo location from the latest fetched history.
- Uses sensor levels, local robust deviations, rates of change, missing-channel indicators, and time-of-day features. Training starts at 32 observations and produces deterministic anomaly scores relative to each location's history.
- Re-enabled ML overlays, **Isolation Forest** tags, ML finding dialogs, combined statistical/ML quality counts, export detector labels, and new-finding notifications for Open-Meteo mode.
- Kept Open-Meteo backend-free: no Python service, external JavaScript library, or downloaded model artifact is required. The dashboard clearly frames ML flags as unusual modelled-weather patterns for review, not confirmed station faults.

## Open-Meteo-only dashboard UI

- Removed the legacy server-live button, automatic `/api/status` probe, offline/setup banners, server refresh routing, and all backend-dependent UI state from the dashboard.
- Temporarily removed backend-only ML overlays while separating the frontend; browser ML was added back in the next section.
- Deleted **dist/live.js**; the small shared busy-state and banner helpers now live in **app.js**. The browser-only dashboard exposes only Demo, CSV, and Open-Meteo Live.

## Minimal Open-Meteo live mode

- Added **dist/openmeteo.js**, the single new file required for a browser-only live weather mode with no backend, API key, or environment configuration.
- Fetches two prior days of hourly model history and current conditions from Open-Meteo for editable New Delhi, Mumbai, and Pune coordinates, converts readings into the existing timestamp/temperature/humidity/wind schema, and filters future forecast hours.
- Reuses the existing statistical anomaly detector and review workflow, with a 15-minute in-browser refresh, countdown, manual refresh, partial-location warning, and automatic notifications for new findings.
- Clearly labels Open-Meteo readings as modelled weather rather than automatic weather station observations.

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
