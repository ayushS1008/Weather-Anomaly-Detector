/* Minimal browser-only Open-Meteo live mode. No backend or API key is required. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Edit these coordinates or add more locations. IDs are used in findings/reports.
  const OPEN_METEO_LOCATIONS = Object.freeze([
    Object.freeze({ id: 'OM-DEL', name: 'New Delhi', latitude: 28.6139, longitude: 77.2090 }),
    Object.freeze({ id: 'OM-BOM', name: 'Mumbai', latitude: 19.0760, longitude: 72.8777 }),
    Object.freeze({ id: 'OM-PNQ', name: 'Pune', latitude: 18.5204, longitude: 73.8567 })
  ]);
  const OPEN_METEO_REFRESH_MS = 15 * 60 * 1000;
  let openMeteoNotice = null;
  let openMeteoLoading = false;
  let openMeteoRefreshTimer = null;
  let openMeteoNextRefreshAt = null;
  let openMeteoLastUpdated = null;
  let openMeteoRequestId = 0;

  function buildOpenMeteoUrl(location) {
    const params = new URLSearchParams({
      latitude: String(location.latitude),
      longitude: String(location.longitude),
      hourly: 'temperature_2m,relative_humidity_2m,wind_speed_10m',
      current: 'temperature_2m,relative_humidity_2m,wind_speed_10m',
      wind_speed_unit: 'ms',
      past_days: '2',
      forecast_days: '1',
      timezone: 'GMT',
      timeformat: 'unixtime'
    });
    return 'https://api.open-meteo.com/v1/forecast?' + params.toString();
  }

  function readingNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(number) ? Math.round(number * 1000) / 1000 : null;
  }

  function normalizeOpenMeteoPayload(payload, location, nowMs = Date.now()) {
    if (!payload || typeof payload !== 'object') throw new Error(location.name + ': Open-Meteo returned an invalid response.');
    const hourly = payload.hourly || {};
    const times = Array.isArray(hourly.time) ? hourly.time : [];
    if (!times.length) throw new Error(location.name + ': Open-Meteo returned no hourly history.');
    const temperatures = Array.isArray(hourly.temperature_2m) ? hourly.temperature_2m : [];
    const humidities = Array.isArray(hourly.relative_humidity_2m) ? hourly.relative_humidity_2m : [];
    const winds = Array.isArray(hourly.wind_speed_10m) ? hourly.wind_speed_10m : [];
    const readings = new Map();
    // Allow one minute of clock tolerance. Future forecast hours are never plotted as observations.
    const cutoff = nowMs + 60000;
    times.forEach((time, index) => {
      const seconds = Number(time);
      if (!Number.isFinite(seconds)) return;
      const timestamp = seconds * 1000;
      if (timestamp > cutoff) return;
      readings.set(timestamp, {
        timestamp,
        temperature: readingNumber(temperatures[index]),
        humidity: readingNumber(humidities[index]),
        wind: readingNumber(winds[index])
      });
    });
    const current = payload.current;
    if (current && typeof current === 'object') {
      const timestamp = Number(current.time) * 1000;
      if (Number.isFinite(timestamp) && timestamp <= cutoff) {
        readings.set(timestamp, {
          timestamp,
          temperature: readingNumber(current.temperature_2m),
          humidity: readingNumber(current.relative_humidity_2m),
          wind: readingNumber(current.wind_speed_10m)
        });
      }
    }
    const sorted = [...readings.values()].sort((a, b) => a.timestamp - b.timestamp);
    if (sorted.length < 2) throw new Error(location.name + ': Open-Meteo returned too few readings.');
    return {
      id: location.id,
      name: location.name,
      readings: sorted
    };
  }

  async function fetchOpenMeteoLocation(location) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      let response;
      try {
        response = await fetch(buildOpenMeteoUrl(location), { headers: { Accept: 'application/json' }, cache: 'no-store', signal: controller.signal });
      } catch (error) {
        throw new Error(location.name + ': ' + (error?.name === 'AbortError' ? 'Open-Meteo request timed out.' : 'could not reach Open-Meteo from this browser.'));
      }
      if (!response.ok) throw new Error(location.name + ': Open-Meteo returned HTTP ' + response.status + '.');
      let payload;
      try { payload = await response.json(); } catch { throw new Error(location.name + ': Open-Meteo returned malformed JSON.'); }
      return normalizeOpenMeteoPayload(payload, location);
    } finally {
      clearTimeout(timer);
    }
  }

  function getOpenMeteoNotice() {
    return openMeteoNotice;
  }

  function renderOpenMeteoSourceState() {
    const button = document.querySelector('#openMeteoButton');
    if (!button) return;
    const active = dataset.source === 'open-meteo';
    button.classList.toggle('connected', active);
    button.classList.toggle('ready', !active && !openMeteoLoading);
    button.disabled = openMeteoLoading;
    button.querySelector('span').textContent = openMeteoLoading ? 'Fetching…' : active ? 'Open-Meteo On' : 'Open-Meteo Live';
    const scanButton = document.querySelector('#scanButton');
    if (scanButton && !scanButton.disabled && !openMeteoLoading) scanButton.querySelector('span').textContent = active ? 'Refresh Open-Meteo' : 'Run analysis';
    button.title = 'Fetch Open-Meteo modelled weather directly in this browser. No backend is required.';
  }

  function nextOpenMeteoRefreshText() {
    if (!openMeteoNextRefreshAt) return 'Auto-refresh idle';
    const minutes = Math.max(1, Math.ceil((openMeteoNextRefreshAt - Date.now()) / 60000));
    return 'Next refresh in ' + minutes + ' min';
  }

  function renderOpenMeteoUi() {
    renderOpenMeteoSourceState();
    if (dataset.source !== 'open-meteo') return;
    const banner = document.querySelector('#liveBanner');
    if (!banner) return;
    const count = stations.reduce((sum, station) => sum + station.readings.length, 0);
    let kind = 'live';
    let label = 'Open-Meteo live';
    let message = stations.length + ' location' + (stations.length === 1 ? '' : 's') + ' · ' + formatNumber(count) + ' hourly model readings · Not station observations';
    let meta = (openMeteoLastUpdated ? 'Fetched ' + formatTime(openMeteoLastUpdated) + ' · ' : '') + nextOpenMeteoRefreshText();
    if (openMeteoNotice) {
      kind = openMeteoNotice.kind || 'warning';
      label = openMeteoNotice.label || label;
      message = openMeteoNotice.message || message;
      meta = openMeteoNotice.meta || meta;
    }
    banner.hidden = false;
    banner.className = 'live-banner ' + kind;
    document.querySelector('#liveBannerLabel').textContent = label;
    document.querySelector('#liveBannerMessage').textContent = message;
    document.querySelector('#liveBannerMeta').textContent = meta;
  }

  function leaveOpenMeteoMode() {
    openMeteoRequestId++;
    openMeteoLoading = false;
    openMeteoNotice = null;
    openMeteoNextRefreshAt = null;
    openMeteoLastUpdated = null;
    clearTimeout(openMeteoRefreshTimer);
    openMeteoRefreshTimer = null;
  }

  function scheduleOpenMeteoRefresh() {
    clearTimeout(openMeteoRefreshTimer);
    openMeteoNextRefreshAt = Date.now() + OPEN_METEO_REFRESH_MS;
    openMeteoRefreshTimer = setTimeout(() => { refreshOpenMeteo({ automatic: true }); }, OPEN_METEO_REFRESH_MS);
    renderLiveUi();
  }

  async function refreshOpenMeteo({ automatic = false } = {}) {
    if (openMeteoLoading) return;
    const requestId = ++openMeteoRequestId;
    const wasOpenMeteo = dataset.source === 'open-meteo';
    const previousFindingIds = new Set(anomalies.map(event => event.id));
    openMeteoLoading = true;
    openMeteoNextRefreshAt = null;
    clearTimeout(openMeteoRefreshTimer);
    setScanBusy(true, 'Fetching Open-Meteo…');
    renderLiveUi();
    try {
      const settled = await Promise.allSettled(OPEN_METEO_LOCATIONS.map(location => fetchOpenMeteoLocation(location)));
      if (requestId !== openMeteoRequestId) return;
      const normalizedStations = [];
      const failures = [];
      settled.forEach((result, index) => {
        const location = OPEN_METEO_LOCATIONS[index];
        if (result.status === 'fulfilled') normalizedStations.push(result.value);
        else failures.push({ id: location.id, error: result.reason?.message || 'Request failed' });
      });
      if (!normalizedStations.length) throw new Error(failures[0]?.error || 'Open-Meteo returned no readings.');
      dataset = { id: 'open-meteo-live', source: 'open-meteo', label: 'Open-Meteo modelled weather', stations: normalizedStations };
      stations = dataset.stations;
      if (!stations.some(station => station.id === selectedStation)) selectedStation = stations[0].id;
      fillStations();
      openMeteoLastUpdated = Date.now();
      openMeteoNotice = failures.length ? {
        kind: 'warning',
        label: 'Partial Open-Meteo fetch',
        message: failures.map(item => item.id + ': ' + item.error).join(' · '),
        meta: normalizedStations.length + ' location' + (normalizedStations.length === 1 ? '' : 's') + ' loaded · modelled data'
      } : null;
      activeMlResult = typeof MeteoML !== 'undefined' && MeteoML
        ? MeteoML.detect(normalizedStations, { datasetId: 'open-meteo-live' })
        : { available: false, trained: false, reason: 'Isolation Forest module is not loaded.', flags: [], findings: [], stations: {} };
      runAnalysis();
      const fresh = (automatic || wasOpenMeteo) ? anomalies.filter(event => !previousFindingIds.has(event.id) && reviewStatus(event) === 'open') : [];
      if (automatic || wasOpenMeteo) {
        const high = fresh.filter(event => event.severity === 'high');
        if (high.length) showToast('New high-priority finding · ' + high[0].type + ' at ' + high[0].stationId + (high.length > 1 ? ' (+' + (high.length - 1) + ' more)' : ''), 6500);
        else if (fresh.length) showToast('New finding · ' + fresh[0].type + ' at ' + fresh[0].stationId + (fresh.length > 1 ? ' (+' + (fresh.length - 1) + ' more)' : ''), 5400);
        else if (automatic && failures.length === 0) showToast('Open-Meteo data refreshed · ' + formatTime(Date.now()));
      }
      scheduleOpenMeteoRefresh();
      if (!automatic && fresh.length === 0 && failures.length === 0) {
        const count = stations.reduce((sum, station) => sum + station.readings.length, 0);
        showToast('Open-Meteo loaded · ' + stations.length + ' location' + (stations.length === 1 ? '' : 's') + ' · ' + formatNumber(count) + ' hourly readings (modelled data)');
      }
    } catch (error) {
      if (requestId !== openMeteoRequestId) return;
      openMeteoNotice = { kind: 'offline', label: 'Open-Meteo unavailable', message: error?.message || 'Could not fetch Open-Meteo data.', meta: wasOpenMeteo ? 'Showing the last readings from this session' : 'Demo and CSV modes still work' };
      if (wasOpenMeteo) scheduleOpenMeteoRefresh();
      if (!automatic) showToast(openMeteoNotice.message, 6200);
    } finally {
      if (requestId === openMeteoRequestId) {
        openMeteoLoading = false;
        setScanBusy(false);
        renderLiveUi();
      }
    }
  }

  return { OPEN_METEO_LOCATIONS, buildOpenMeteoUrl, normalizeOpenMeteoPayload, refreshOpenMeteo, renderOpenMeteoUi, leaveOpenMeteoMode, getOpenMeteoNotice };
});
