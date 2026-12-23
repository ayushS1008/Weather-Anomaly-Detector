/* IMD AWS live-feed controller. Loaded before app.js; uses its shared dashboard state. */
'use strict';
function liveRefreshInterval() {
  const seconds = Number(liveStatus?.autoRefreshSeconds);
  return Number.isFinite(seconds) && seconds >= 60 ? seconds * 1000 : LIVE_DEFAULT_REFRESH_MS;
}
function formatLiveMoment(timestamp) {
  return Number.isFinite(timestamp) ? formatDate(timestamp) + ' ' + formatTime(timestamp) : '';
}
function scanActionLabel() {
  if (dataset.source === 'imd') return 'Refresh IMD';
  if (dataset.source === 'open-meteo') return 'Refresh Open-Meteo';
  return 'Run analysis';
}
function setScanBusy(busy, label = '') {
  const button = $('#scanButton');
  const liveButton = $('#liveButton');
  const openMeteoButton = $('#openMeteoButton');
  button.disabled = busy;
  liveButton.disabled = busy;
  if (openMeteoButton) openMeteoButton.disabled = busy;
  if (busy) {
    button.setAttribute('aria-busy', 'true');
    button.querySelector('span').textContent = label;
  } else {
    button.removeAttribute('aria-busy');
    button.querySelector('span').textContent = scanActionLabel();
  }
}
function renderLiveSourceState() {
  const button = $('#liveButton');
  if (!button) return;
  const configured = Boolean(liveBackendAvailable && liveStatus?.configured);
  const active = dataset.source === 'imd';
  button.classList.toggle('connected', Boolean(configured && active));
  button.classList.toggle('ready', Boolean(configured && !active));
  button.classList.toggle('needs-setup', Boolean(liveBackendAvailable && !liveStatus?.configured));
  button.classList.toggle('offline', !liveBackendAvailable);
  const label = button.querySelector('span');
  if (active) label.textContent = 'IMD Live On';
  else if (configured) label.textContent = 'Use IMD Live';
  else if (liveBackendAvailable && !liveStatus?.configured) label.textContent = 'IMD setup needed';
  else label.textContent = 'IMD Live';
  const scanButton = $('#scanButton');
  if (!liveLoading && scanButton && !scanButton.disabled) scanButton.querySelector('span').textContent = scanActionLabel();
  if (!liveBackendAvailable) button.title = 'Start the Flask backend to enable IMD AWS live mode.';
  else if (!liveStatus?.configured) button.title = 'Backend is missing: ' + ((liveStatus?.missing || []).join(', ') || 'IMD credentials');
  else button.title = active ? 'Fetch the latest IMD AWS observations now.' : 'Fetch IMD AWS observations from the secure backend.';
}
function nextRefreshText() {
  if (!liveNextRefreshAt) return liveStatus?.schedulerEnabled ? 'Backend auto-refresh active' : 'Auto-refresh idle';
  const minutes = Math.max(1, Math.ceil((liveNextRefreshAt - Date.now()) / 60000));
  return 'Next sync in ' + minutes + ' min';
}
function renderLiveUi() {
  renderLiveSourceState();
  if (typeof renderOpenMeteoUi === 'function') {
    renderOpenMeteoUi();
    if (dataset.source === 'open-meteo') return;
  }
  const banner = $('#liveBanner');
  if (!banner) return;
  if (dataset.source !== 'imd') {
    const openMeteoNotice = typeof getOpenMeteoNotice === 'function' ? getOpenMeteoNotice() : null;
    const notice = openMeteoNotice || liveNotice;
    if (!notice) { banner.hidden = true; return; }
    banner.hidden = false;
    banner.className = 'live-banner ' + (notice.kind || 'info');
    $('#liveBannerLabel').textContent = notice.label || 'Live weather';
    $('#liveBannerMessage').textContent = notice.message || '';
    $('#liveBannerMeta').textContent = notice.meta || '';
    return;
  }
  const status = liveStatus || {};
  const feedStations = Array.isArray(status.stations) ? status.stations : [];
  const issues = feedStations.filter(station => station.status === 'error');
  const successTimes = feedStations.map(station => station.lastSuccessAt || station.lastObservedAt).filter(Number.isFinite);
  const updated = successTimes.length ? Math.max(...successTimes) : null;
  let kind = 'live';
  let label = 'IMD AWS live';
  let message = 'Connected · ' + formatNumber(status.readings ?? analysis.total) + ' stored readings · ' + stations.length + ' station' + (stations.length === 1 ? '' : 's');
  let meta = (updated ? 'Updated ' + formatLiveMoment(updated) + ' · ' : '') + nextRefreshText();
  if (liveNotice) {
    kind = liveNotice.kind || 'warning';
    label = liveNotice.label || label;
    message = liveNotice.message || message;
    meta = liveNotice.meta || meta;
  } else if (issues.length) {
    kind = issues.length >= stations.length ? 'error' : 'warning';
    label = issues.length + ' IMD station' + (issues.length === 1 ? '' : 's') + ' need' + (issues.length === 1 ? 's' : '') + ' attention';
    message = issues.map(station => station.id + ': ' + (station.lastError || 'last sync failed')).join(' · ');
    meta = (updated ? 'Last success ' + formatLiveMoment(updated) + ' · ' : '') + nextRefreshText();
  }
  banner.hidden = false;
  banner.className = 'live-banner ' + kind;
  $('#liveBannerLabel').textContent = label;
  $('#liveBannerMessage').textContent = message;
  $('#liveBannerMeta').textContent = meta;
}
function leaveLiveMode() {
  liveRequestId++;
  liveLoading = false;
  liveMl = null;
  liveNotice = null;
  liveNextRefreshAt = null;
  clearTimeout(liveRefreshTimer);
  liveRefreshTimer = null;
  setScanBusy(false);
}
function scheduleLiveRefresh() {
  clearTimeout(liveRefreshTimer);
  const interval = liveRefreshInterval();
  liveNextRefreshAt = Date.now() + interval;
  liveRefreshTimer = setTimeout(() => { refreshLive({ automatic: true }); }, interval);
  renderLiveUi();
}
async function refreshLive({ automatic = false } = {}) {
  if (liveLoading) return;
  const requestId = ++liveRequestId;
  const wasLive = dataset.source === 'imd';
  const previousFindingIds = new Set(anomalies.map(event => event.id));
  liveLoading = true;
  liveNextRefreshAt = null;
  clearTimeout(liveRefreshTimer);
  setScanBusy(true, 'Syncing IMD…');
  renderLiveUi();
  try {
    const payload = await apiRequest('/api/live/refresh', { method: 'POST', timeoutMs: 30000 });
    if (requestId !== liveRequestId) return;
    liveBackendAvailable = true;
    if (payload.status) liveStatus = payload.status;
    if (payload.ml) liveMl = payload.ml;
    const incoming = payload.dataset;
    const adopted = incoming && Array.isArray(incoming.stations) && incoming.stations.length > 0;
    if (adopted) {
      if (typeof leaveOpenMeteoMode === 'function') leaveOpenMeteoMode();
      dataset = { ...incoming, id: incoming.id || 'imd-live', source: 'imd', label: incoming.label || 'IMD AWS observations' };
      stations = dataset.stations;
      if (!stations.some(station => station.id === selectedStation)) selectedStation = stations[0].id;
      fillStations();
      liveNotice = null;
      runAnalysis();
      const fresh = (automatic || wasLive) ? anomalies.filter(event => !previousFindingIds.has(event.id) && reviewStatus(event) === 'open') : [];
      if (automatic || wasLive) {
        const high = fresh.filter(event => event.severity === 'high');
        if (high.length) showToast('New high-priority finding · ' + high[0].type + ' at ' + high[0].stationId + (high.length > 1 ? ' (+' + (high.length - 1) + ' more)' : ''), 6500);
        else if (fresh.length) showToast('New finding · ' + fresh[0].type + ' at ' + fresh[0].stationId + (fresh.length > 1 ? ' (+' + (fresh.length - 1) + ' more)' : ''), 5400);
        else if (automatic) showToast('IMD live data updated · ' + formatTime(Date.now()));
      }
      if (payload.partial) {
        liveNotice = { kind: 'warning', label: 'Partial IMD sync', message: payload.failed + ' station' + (payload.failed === 1 ? '' : 's') + ' failed: ' + (Object.values(payload.errors || {})[0] || 'check station status'), meta: payload.refreshed + ' updated · showing stored observations' };
      }
      scheduleLiveRefresh();
      if (!automatic && !payload.partial && fresh.length === 0) {
        const count = stations.reduce((sum, station) => sum + station.readings.length, 0);
        showToast('IMD AWS refreshed · ' + payload.refreshed + ' station' + (payload.refreshed === 1 ? '' : 's') + ' updated · ' + formatNumber(count) + ' readings available');
      }
    } else {
      liveNotice = { kind: 'warning', label: 'No IMD observation yet', message: 'The backend is connected, but no station observation is stored. Check station call signs and the backend errors.', meta: Object.values(payload.errors || {})[0] || '' };
      if (!automatic) showToast('IMD refresh completed without an observation', 5600);
    }
  } catch (error) {
    if (requestId !== liveRequestId) return;
    const payload = error.payload;
    liveBackendAvailable = error.status > 0;
    if (payload?.status) liveStatus = payload.status;
    let adopted = false;
    if (payload?.dataset?.stations?.length) {
      liveMl = payload.ml || liveMl;
      adopted = true;
      dataset = { ...payload.dataset, id: payload.dataset.id || 'imd-live', source: 'imd', label: payload.dataset.label || 'IMD AWS observations' };
      stations = dataset.stations;
      if (!stations.some(station => station.id === selectedStation)) selectedStation = stations[0].id;
      fillStations();
      runAnalysis();
    }
    if (error.status === 503) {
      liveNotice = { kind: 'error', label: 'IMD setup needed', message: error.message, meta: 'Demo and CSV modes still work' };
    } else if (error.status === 0) {
      liveNotice = { kind: 'offline', label: 'IMD backend offline', message: error.message, meta: 'Demo and CSV modes still work' };
    } else {
      const detail = Object.values(payload?.errors || {})[0] || payload?.error?.message || error.message;
      liveNotice = { kind: 'error', label: 'IMD sync failed', message: detail, meta: adopted ? 'Showing the last stored IMD observations' : 'Review the backend status and try again' };
    }
    if (adopted || dataset.source === 'imd') scheduleLiveRefresh();
    if (!automatic) showToast(error.message, 6200);
  } finally {
    if (requestId === liveRequestId) {
      liveLoading = false;
      setScanBusy(false);
      renderLiveUi();
    }
  }
}
async function initLive() {
  try {
    const status = await apiRequest('/api/status', { timeoutMs: 4500 });
    liveBackendAvailable = true;
    liveStatus = status;
    if (!status.configured) {
      liveNotice = { kind: 'error', label: 'IMD setup needed', message: 'Set ' + ((status.missing || []).join(', ') || 'the IMD credentials') + ' in the backend environment.', meta: 'Demo and CSV modes remain available' };
      renderLiveUi();
      return;
    }
    if (status.hasData) {
      const payload = await apiRequest('/api/live/dataset', { timeoutMs: 15000 });
      liveStatus = payload.status || status;
      liveMl = payload.ml || null;
      const incoming = payload.dataset;
      if (incoming && Array.isArray(incoming.stations) && incoming.stations.length) {
        dataset = { ...incoming, id: incoming.id || 'imd-live', source: 'imd', label: incoming.label || 'IMD AWS observations' };
        stations = dataset.stations;
        selectedStation = stations[0].id;
        fillStations();
        liveNotice = null;
        runAnalysis();
        scheduleLiveRefresh();
        return;
      }
    }
    liveNotice = { kind: 'info', label: 'IMD Live ready', message: 'Credentials are configured. Select IMD Live to fetch the first observations.', meta: status.schedulerEnabled ? 'Backend collector is starting' : 'Manual refresh is available' };
    renderLiveUi();
  } catch (error) {
    liveBackendAvailable = false;
    liveStatus = null;
    liveNotice = { kind: 'offline', label: 'IMD backend offline', message: error.message, meta: 'Demo and CSV modes still work' };
    renderLiveUi();
  }
}
