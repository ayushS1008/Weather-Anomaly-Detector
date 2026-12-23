/* UI controller. The original public function names are retained. */
'use strict';
const Engine = WeatherEngine;
const metricConfig = Engine.METRICS;
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const formatTime = timestamp => new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const formatDate = timestamp => new Date(timestamp).toLocaleDateString([], { day: 'numeric', month: 'short' });
const formatNumber = value => new Intl.NumberFormat().format(value);
let storageAvailable = true;
function readSaved(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { storageAvailable = false; return fallback; } }
function save(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { storageAvailable = false; } }
const stored = readSaved('wad:settings:v2', {});
const settings = { sensitivity: Object.hasOwn(Engine.THRESHOLDS, stored.sensitivity) ? stored.sensitivity : 'balanced', theme: stored.theme === 'dark' ? 'dark' : 'light' };
let dataset = Engine.makeDemo();
let analysis;
let anomalies = [];
let stations = dataset.stations;
let selectedStation = stations[0].id;
let activeMetric = 'temperature';
let selectedEventId = null;
let pendingImport = null;
let currentPoints = [];
let selectedChartIndex = null;
let liveMl = null;
let liveStatus = null;
let liveBackendAvailable = false;
let liveLoading = false;
let liveRefreshTimer = null;
let liveNextRefreshAt = null;
let liveNotice = null;
let liveRequestId = 0;
const LIVE_DEFAULT_REFRESH_MS = 15 * 60 * 1000;
let reviewState = readSaved('wad:reviews:v2', {});
if (!reviewState || typeof reviewState !== 'object' || Array.isArray(reviewState)) reviewState = {};
const reviewStatus = event => ['acknowledged', 'resolved'].includes(reviewState[event.id]?.status) ? reviewState[event.id].status : 'open';
const duration = event => {
  const minutes = Math.round((event.end - event.start) / 60000);
  return minutes ? `${minutes} min` : '1 reading';
};
class ApiRequestError extends Error {
  constructor(message, status = 0, payload = null) {
    super(message); this.name = 'ApiRequestError'; this.status = status; this.payload = payload;
  }
}
async function apiRequest(path, { method = 'GET', timeoutMs = 5000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response;
    try {
      response = await fetch(path, { method, headers: { Accept: 'application/json' }, cache: 'no-store', signal: controller.signal });
    } catch (error) {
      throw new ApiRequestError(error?.name === 'AbortError' ? 'The live backend did not respond in time.' : 'The IMD live backend is not connected. Start it on this address and try again.', 0, null);
    }
    const contentType = response.headers.get('content-type') || '';
    let payload = null;
    if (contentType.includes('application/json')) {
      try { payload = await response.json(); } catch { throw new ApiRequestError('The live backend returned malformed JSON.', response.status, null); }
    }
    if (!response.ok) {
      const message = payload?.error?.message || (response.status === 404 ? 'The IMD live backend is not connected on this address.' : `Live backend returned HTTP ${response.status}.`);
      throw new ApiRequestError(message, response.status, payload);
    }
    if (!payload) throw new ApiRequestError('The live backend returned an unexpected response.', response.status, null);
    return payload;
  } finally {
    clearTimeout(timer);
  }
}
function applyTheme() {
  document.body.classList.toggle('dark', settings.theme === 'dark');
  $('#themeButton').setAttribute('aria-label', `Switch to ${settings.theme === 'dark' ? 'light' : 'dark'} theme`);
}
function fillStations() {
  $('#stationSelect').innerHTML = stations.map(s => `<option value="${esc(s.id)}">${esc(s.id)} · ${esc(s.name)}</option>`).join('');
  $('#stationSelect').value = selectedStation;
}

function makeSeries(metric, count) {
  const readings = (analysis?.series[selectedStation]?.[metric] || []).map(p => p.value);
  return count ? readings.slice(-count) : readings;
}
function runAnalysis(notify = false) {
  analysis = Engine.analyzeDataset(dataset, { hours: Number($('#timeRange').value), sensitivity: settings.sensitivity });
  if (dataset.source === 'imd') Engine.mergeMl(analysis, liveMl);
  anomalies = analysis.events;
  renderSummary(); drawChart(activeMetric); renderAlerts(); renderStations();
  $('#lastScan').textContent = `Analyzed ${formatTime(Date.now())} · ${dataset.source === 'imd' ? 'statistical + Isolation Forest' : dataset.source === 'open-meteo' ? 'statistical · Open-Meteo model' : settings.sensitivity}`;
  if (notify) showToast(`Analysis complete · ${anomalies.length} findings across ${stations.length} stations`);
}
function renderSummary() {
  const open = anomalies.filter(e => reviewStatus(e) !== 'resolved');
  const high = open.filter(e => e.severity === 'high').length;
  const affected = new Set(open.map(e => e.stationId));
  const quality = analysis.total ? (analysis.total - analysis.flagged) / analysis.total * 100 : 0;
  $('#stationCount').textContent = String(stations.length).padStart(2, '0');
  const noData = analysis.stations.filter(s => !s.total).length;
  $('#stationSummary').textContent = `${stations.length - affected.size - noData} clear · ${affected.size} need review${noData ? ` · ${noData} no data` : ''}`;
  $('#anomalyCount').textContent = String(open.length).padStart(2, '0');
  $('#navFindingsCount').textContent = open.length;
  $('#anomalySummary').textContent = `${high} high priority · ${open.length - high} medium`;
  $('#qualityValue').textContent = `${quality.toFixed(1)}%`;
  $('#qualityTrack').style.width = `${quality}%`;
  document.documentElement.style.setProperty('--quality', quality);
  $('#sidebarNetwork').textContent = `${stations.length} stations · 3 sensor channels`;
  $('#readingCount').textContent = formatNumber(analysis.total);
  $('#readingSummary').textContent = `${formatNumber(analysis.total - analysis.valid)} missing · ${$('#timeRange').value}-hour window`;
  $('#windowContext').textContent = `${stations.length} stations in this ${$('#timeRange').value}-hour window`;
  $('#priorityTotal').textContent = `${high} high priority`;
  $('#priorityTotal').hidden = high === 0;
  const isLive = dataset.source === 'imd';
  const isOpenMeteo = dataset.source === 'open-meteo';
  const mlSummary = !analysis.ml?.available ? 'Isolation Forest unavailable' : analysis.ml.trained ? 'Statistical + Isolation Forest' : `ML warming up (${analysis.ml.samples}/${analysis.ml.minSamples || 32})`;
  $('#sourceBadge').textContent = isLive ? 'IMD AWS live' : isOpenMeteo ? 'Open-Meteo live' : dataset.source === 'demo' ? 'Demo data' : 'Imported CSV';
  $('#sourceDot').className = `source-dot${isLive ? (liveStatus?.lastRefreshOk === false ? ' warn' : ' live') : isOpenMeteo ? ' live om' : ''}`;
  $('#sidebarProcessing').textContent = isLive ? (liveStatus?.schedulerEnabled ? 'Collected by the secure backend' : 'Synced via secure backend') : isOpenMeteo ? 'Fetched in your browser' : 'Processed on your device';
  $('#dataNote').textContent = isLive
    ? `IMD AWS observations · ${mlSummary} · Unusual readings need operator review`
    : isOpenMeteo
      ? 'Open-Meteo modelled weather · Statistical quality checks · Not station observations'
      : `${dataset.source === 'demo' ? 'Simulated telemetry' : 'Imported telemetry · session only'} · Statistical quality checks · Not a trained forecast model`;
  $('#resetDemo').hidden = dataset.source === 'demo';
  $('#dateStamp').innerHTML = `<strong>${esc(new Date(analysis.end).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }))}</strong>Data through ${formatTime(analysis.end)} · local time`;
  renderLiveUi();
}
function pathSegments(points, valueFn, x, y) {
  let open = false;
  return points.map((p, i) => {
    const value = valueFn(p, i);
    if (!Number.isFinite(value)) { open = false; return ''; }
    const prefix = open ? 'L' : 'M'; open = true;
    return `${prefix}${x(p.timestamp).toFixed(2)},${y(value).toFixed(2)}`;
  }).join(' ');
}
function drawChart(metric = activeMetric) {
  activeMetric = metric;
  const config = metricConfig[metric];
  const station = stations.find(s => s.id === selectedStation);
  const points = analysis.series[selectedStation]?.[metric] || [];
  currentPoints = points;
  selectedChartIndex = null;
  $('#chartTooltip').hidden = true;
  const svg = $('#chart');
  svg.setAttribute('data-metric', metric);
  const chartWidth = Math.max(340, Math.min(900, svg.getBoundingClientRect().width || 900));
  const chartHeight = chartWidth < 620 ? 270 : 320;
  svg.setAttribute('viewBox', `0 0 ${chartWidth} ${chartHeight}`);
  const values = makeSeries(metric).filter(Number.isFinite);
  const latest = points.at(-1)?.value;
  $('#metricName').textContent = config.label;
  $('#metricValue').innerHTML = Number.isFinite(latest) ? `${latest.toFixed(1)}<span class="metric-unit">${esc(config.unit)}</span>` : 'No reading';
  $('#metricAverage').textContent = values.length ? `${(values.reduce((a, b) => a + b, 0) / values.length).toFixed(1)}${config.unit}` : '—';
  $('#flaggedReadings').textContent = points.filter(p => p.type || p.ml).length;
  $('#chartStation').textContent = `${station.id} · ${station.name}`;
  $('#intervalBadge').textContent = `${Math.round(Engine.median(station.readings.slice(1).map((p, i) => (p.timestamp - station.readings[i].timestamp) / 60000)) || 10)}-min median interval`;
  const compare = $('#compareToggle').checked;
  const peers = stations.filter(s => s.id !== selectedStation);
  $('#peerLegend').hidden = !compare;
  if (!points.length) {
    svg.innerHTML = `<text x="${chartWidth / 2}" y="${chartHeight / 2}" text-anchor="middle">No readings in this analysis window.</text>`;
    $('#chartRange').textContent = ''; return;
  }
  const peerMaps = peers.map(s => new Map(analysis.series[s.id][metric].map(p => [p.timestamp, p.value])));
  const peerValues = points.map(p => Engine.median(peerMaps.map(map => map.get(p.timestamp)).filter(Number.isFinite)));
  const extents = points.flatMap(p => [p.value, p.low, p.high]).filter(Number.isFinite).concat(compare ? peerValues.filter(Number.isFinite) : []);
  const minValue = extents.length ? Math.min(...extents) : 0;
  const maxValue = extents.length ? Math.max(...extents) : 10;
  const padding = Math.max((maxValue - minValue) * 0.1, 1);
  const min = minValue - padding, max = maxValue + padding;
  const left = 48, right = 17, top = 24, bottom = 34, width = chartWidth, height = chartHeight;
  const minTime = points[0].timestamp;
  const maxTime = Math.max(points.at(-1).timestamp, minTime + 1);
  const x = t => left + (t - minTime) / (maxTime - minTime) * (width - left - right);
  const y = value => top + (max - value) / (max - min) * (height - top - bottom);
  const grid = Array.from({ length: 5 }, (_, i) => {
    const value = max - i / 4 * (max - min); const gy = y(value);
    return `<line class="grid-line" x1="${left}" y1="${gy}" x2="${width - right}" y2="${gy}"/><text x="${left - 10}" y="${gy + 4}" text-anchor="end">${value.toFixed(metric === 'wind' ? 1 : 0)}</text>`;
  }).join('');
  const tickCount = width < 500 ? 4 : 6;
  const ticks = Array.from({ length: tickCount }, (_, i) => {
    const time = minTime + (maxTime - minTime) * i / (tickCount - 1);
    return `<text x="${x(time)}" y="${height - 8}" text-anchor="middle">${formatTime(time)}</text>`;
  }).join('');
  // Split expected-band polygons at missing values as well as observed paths.
  const segments = []; let segment = [];
  points.forEach(p => {
    if (p.value === null || p.low === null) { if (segment.length) segments.push(segment); segment = []; }
    else segment.push(p);
  }); if (segment.length) segments.push(segment);
  const band = segments.map(group => `<path class="expected-band" d="${group.map((p, i) => `${i ? 'L' : 'M'}${x(p.timestamp)},${y(p.high)}`).join(' ')} ${group.slice().reverse().map(p => `L${x(p.timestamp)},${y(p.low)}`).join(' ')} Z"/>`).join('');
  const markers = points.filter(p => (p.type || p.ml) && p.value !== null).map(p => `<circle class="${p.type ? 'stat-marker' : 'ml-marker'}" cx="${x(p.timestamp)}" cy="${y(p.value)}" r="4" fill="var(--red)" stroke="var(--panel)" stroke-width="1.7"/>`).join('');
  const missing = points.filter(p => p.value === null).map(p => `<path d="M${x(p.timestamp) - 2},${height - bottom - 4}l4,4m-4,0 4,-4" stroke="var(--red)" stroke-width="1.8"/>`).join('');
  const notable = points.filter(p => (p.type || p.ml) && p.value !== null).sort((a, b) => Number(Boolean(b.type)) - Number(Boolean(a.type)) || (b.score || b.mlScore || 0) - (a.score || a.mlScore || 0))[0];
  let annotation = '';
  if (notable) {
    const bx = Math.max(left + 4, Math.min(x(notable.timestamp) - 70, width - right - 150));
    const by = y(notable.value) < top + 65 ? y(notable.value) + 19 : y(notable.value) - 57;
    annotation = `<g class="plot-callout" aria-hidden="true"><line x1="${x(notable.timestamp)}" y1="${y(notable.value)}" x2="${bx + 70}" y2="${by + (by < y(notable.value) ? 43 : 0)}"/><rect x="${bx}" y="${by}" width="145" height="43" rx="7"/><text x="${bx + 11}" y="${by + 16}">${esc(notable.type || 'ML outlier')}</text><text class="callout-value" x="${bx + 11}" y="${by + 33}">${notable.value.toFixed(1)}${esc(config.unit)} at ${formatTime(notable.timestamp)}</text></g>`;
  }
  svg.innerHTML = `${grid}${band}${compare ? `<path class="peer-line" d="${pathSegments(points, (_, i) => peerValues[i], x, y)}"/>` : ''}<path class="observed" d="${pathSegments(points, p => p.value, x, y)}" fill="none" style="stroke:${config.color}"/>${markers}${missing}${ticks}${annotation}<line id="crosshair" x1="48" x2="48" y1="${top}" y2="${height - bottom}" stroke="var(--muted)" stroke-dasharray="3 3" visibility="hidden"/><rect class="chart-hit" x="${left}" y="${top}" width="${width - left - right}" height="${height - top - bottom}" tabindex="0" role="slider" aria-label="Explore ${esc(config.label)} readings with left and right arrows" aria-valuemin="1" aria-valuemax="${points.length}" aria-valuenow="1"/>`;
  svg.setAttribute('aria-label', `${config.label} at ${station.name}; ${points.filter(p => p.type || p.ml).length} flagged of ${points.length} readings. Use arrow keys on the chart to explore.`);
  $('#chartRange').textContent = `${formatDate(minTime)} – ${formatDate(maxTime)}`;
  const hit = svg.querySelector('.chart-hit');
  function explore(index, pointerX = null) {
    selectedChartIndex = Math.max(0, Math.min(points.length - 1, index));
    const point = points[selectedChartIndex];
    const cursor = $('#crosshair'); cursor.setAttribute('x1', x(point.timestamp)); cursor.setAttribute('x2', x(point.timestamp)); cursor.setAttribute('visibility', 'visible');
    const value = point.value === null ? 'Missing packet' : `${point.value.toFixed(2)}${config.unit}`;
    const flagLabel = [point.type, point.ml ? 'ML outlier' : null].filter(Boolean).join(' · ');
    hit.setAttribute('aria-valuenow', selectedChartIndex + 1); hit.setAttribute('aria-valuetext', `${formatTime(point.timestamp)}: ${value}${flagLabel ? `, ${flagLabel}` : ''}`);
    const tip = $('#chartTooltip'); tip.innerHTML = `${formatDate(point.timestamp)} · ${formatTime(point.timestamp)}<br><strong>${esc(value)}</strong>${flagLabel ? `<br>${esc(flagLabel)}` : ''}`;
    tip.hidden = false;
    const container = $('.chart-wrap').getBoundingClientRect();
    const px = pointerX ?? x(point.timestamp) / width * container.width;
    tip.style.left = `${Math.max(8, Math.min(px + 12, container.width - 185))}px`; tip.style.top = '8px';
  }
  hit.addEventListener('pointermove', event => {
    const rect = svg.getBoundingClientRect();
    const pointer = svg.createSVGPoint(); pointer.x = event.clientX; pointer.y = event.clientY;
    const coordinate = pointer.matrixTransform(svg.getScreenCTM().inverse()).x;
    const target = minTime + (coordinate - left) / (width - left - right) * (maxTime - minTime);
    let closest = 0; points.forEach((p, i) => { if (Math.abs(p.timestamp - target) < Math.abs(points[closest].timestamp - target)) closest = i; });
    explore(closest, event.clientX - rect.left);
  });
  hit.addEventListener('pointerleave', () => { $('#chartTooltip').hidden = true; $('#crosshair').setAttribute('visibility', 'hidden'); });
  hit.addEventListener('focus', () => explore(selectedChartIndex ?? 0));
  hit.addEventListener('blur', () => { $('#chartTooltip').hidden = true; $('#crosshair').setAttribute('visibility', 'hidden'); });
  hit.addEventListener('keydown', event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); explore(event.key === 'Home' ? 0 : event.key === 'End' ? points.length - 1 : (selectedChartIndex ?? 0) + (event.key === 'ArrowRight' ? 1 : -1)); } });
}

function renderAlerts() {
  const severity = $('#severityFilter').value, status = $('#statusFilter').value;
  const visible = anomalies.filter(e => (severity === 'all' || e.severity === severity) && (status === 'all' || (status === 'open' ? reviewStatus(e) !== 'resolved' : reviewStatus(e) === status)));
  $('#findingsCount').textContent = visible.length;
  $('#queueSummary').textContent = `${visible.length} findings · ${analysis.stations.filter(s => anomalies.some(e => e.stationId === s.id)).length} stations with flags`;
  $('#alerts').innerHTML = visible.length ? visible.map(e => `<button class="alert ${e.severity}" data-event="${esc(e.id)}" aria-label="Investigate ${esc(e.type)} at ${esc(e.stationName)}"><span class="alert-indicator">${icon(e.type === 'Missing data' ? 'wave' : 'alert')}</span><span class="alert-content"><strong>${esc(e.type)}</strong><small>${esc(e.stationId)} · ${esc(e.stationName)}</small><span class="event-tags"><span class="${e.severity}">${e.severity === 'high' ? 'High priority' : 'Medium'}</span><span>${esc(metricConfig[e.metric].label)}</span>${e.source === 'ml' ? '<span class="ml-tag">Isolation Forest</span>' : ''}${reviewStatus(e) !== 'open' ? `<span>${reviewStatus(e)}</span>` : ''}</span></span><span class="alert-meta"><time>${formatTime(e.start)}</time><span class="finding-duration">${duration(e)}</span>${icon('chevron')}</span></button>`).join('') : `<div class="empty-state">${icon('check')}<strong>No matching findings</strong><p>${anomalies.length ? 'Try another severity or review status.' : 'The selected window is clear at this sensitivity.'}</p></div>`;
}
function renderStations() {
  const search = $('#stationSearch').value.trim().toLowerCase();
  const visible = analysis.stations.filter(s => `${s.id} ${s.name}`.toLowerCase().includes(search));
  $('#stationEmpty').hidden = visible.length > 0;
  $('#stationList').innerHTML = visible.map(s => {
    const findings = anomalies.filter(e => e.stationId === s.id && reviewStatus(e) !== 'resolved').length;
    return `<tr class="${selectedStation === s.id ? 'selected-station' : ''}"><td><div class="station-id"><span class="station-symbol">${icon('pin')}</span><span><strong>${esc(s.id)}</strong><small>${esc(s.name)}</small></span></div></td><td><span class="status-pill ${findings || !s.total ? 'review' : ''}">${!s.total ? 'No data' : findings ? 'Needs review' : 'Clear'}</span></td><td><div class="quality-cell"><span><i style="width:${s.quality}%"></i></span>${s.total ? `${s.quality.toFixed(1)}%` : '—'}</div></td><td>${findings ? `<b class="orange">${findings}</b>` : '—'}</td><td>${s.lastPacket ? formatTime(s.lastPacket) : 'No packet'}<small>${s.lastPacket ? formatDate(s.lastPacket) : ''}</small></td><td><button class="station-explore" data-station="${esc(s.id)}" aria-label="Explore ${esc(s.name)}">${icon('arrow')}</button></td></tr>`;
  }).join('');
}
const explanations = {
  'Signal spike': { why: 'The reading differs from the centered rolling median by more than the configured robust deviation threshold. The scale uses median absolute deviation (MAD), with a minimum sensor scale to handle steady data.', check: 'Compare the raw logger value with a calibrated reference. Inspect shielding and nearby sources of heat or interference.' },
  'Rapid change': { why: 'The change between consecutive readings exceeds the sensor rate limit after accounting for the actual elapsed time. Rate checks skip long gaps.', check: 'Inspect the logger timestamp and wiring, then compare with nearby stations before treating this as a weather event.' },
  'Range breach': { why: 'This reading is outside the configured quality-control range. A range breach marks a suspect sensor value, not a verified weather extreme.', check: 'Check sensor units, calibration, and logger configuration. Validate the value before using it operationally.' },
  'Flatline': { why: 'At least seven nearly identical readings persist for an hour or more. This can indicate a stuck sensor, although naturally steady conditions can also trigger the check.', check: 'Confirm the sensor is updating and inspect logger sampling. Compare the signal against a reference instrument.' },
  'Missing data': { why: 'One or more values are blank, or missing timestamps fit the station’s inferred sampling cadence. The chart leaves a gap instead of inventing readings.', check: 'Check logger power, communications, and sensor cables. Confirm packet delivery before replacing the instrument.' },
  'ML outlier': { why: 'An Isolation Forest trained on this station’s recent IMD AWS history found this observation unusual across sensor levels, rates of change, local deviations, and time-of-day context together. The anomaly index is a relative score, not a probability or a confirmed sensor fault.', check: 'Inspect the raw IMD reading and nearby station reports. Check calibration and communications if the pattern persists, and treat unusual weather as a possible explanation before replacing equipment.' }
};
function openFinding(id) {
  const event = anomalies.find(e => e.id === id); if (!event) return;
  selectedEventId = id;
  selectedStation = event.stationId; activeMetric = event.metric;
  $('#stationSelect').value = selectedStation; updateMetricTabs(); drawChart(); renderStations();
  renderFindingDetail(); $('#eventDialog').showModal();
}
function renderFindingDetail() {
  const e = anomalies.find(event => event.id === selectedEventId); if (!e) return;
  const explanation = explanations[e.type]; const status = reviewStatus(e);
  const scoreDisplay = e.source === 'ml' ? `${e.score.toFixed(2)} index` : e.type === 'Missing data' || e.type === 'Flatline' ? '—' : `${e.score.toFixed(1)}σ`;
  $('#eventDetail').innerHTML = `<span class="status-pill ${e.severity === 'high' ? 'review' : ''}">${e.severity === 'high' ? 'High priority' : 'Medium priority'}</span><h2 id="eventTitle" class="detail-title">${esc(e.type)}</h2><p class="detail-subtitle">${esc(e.stationId)} · ${esc(e.stationName)} · ${esc(metricConfig[e.metric].label)}</p><div class="detail-metrics"><div><span>Flagged readings</span><strong>${e.count}</strong></div><div><span>Duration</span><strong>${duration(e)}</strong></div><div><span>${e.source === 'ml' ? 'Anomaly index' : 'Max deviation score'}</span><strong>${scoreDisplay}</strong></div></div><p class="small-note">${formatDate(e.start)} ${formatTime(e.start)} – ${formatDate(e.end)} ${formatTime(e.end)} · local time</p><h3>What triggered this</h3><p class="detail-copy">${explanation.why}</p><div class="recommendation"><b>Recommended check</b><p>${explanation.check}</p></div><div class="detail-actions"><button class="secondary-button" data-review="${status === 'acknowledged' ? 'open' : 'acknowledged'}">${status === 'acknowledged' ? 'Reopen finding' : 'Acknowledge'}</button><button class="primary-button" data-review="${status === 'resolved' ? 'open' : 'resolved'}">${icon('check')}${status === 'resolved' ? 'Reopen finding' : 'Mark resolved'}</button></div><p class="detail-status">Status: ${status} · ${storageAvailable ? 'Review actions are saved on this device.' : 'Storage unavailable; actions last for this session.'} Resolution changes the queue, not the original sensor quality score.</p>`;
}
function updateReview(status) {
  if (!['open', 'acknowledged', 'resolved'].includes(status)) return;
  reviewState[selectedEventId] = { status, updated: Date.now() };
  // Bound local review history, keyed by dataset and incident.
  const entries = Object.entries(reviewState).sort((a, b) => (b[1]?.updated || 0) - (a[1]?.updated || 0)).slice(0, 500);
  reviewState = Object.fromEntries(entries); save('wad:reviews:v2', reviewState);
  renderFindingDetail(); renderAlerts(); renderSummary(); renderStations(); showToast(`Finding ${status}`);
}
function updateMetricTabs() {
  document.querySelectorAll('.metric-tabs button').forEach(button => { const active = button.dataset.metric === activeMetric; button.classList.toggle('active', active); button.setAttribute('aria-pressed', active); });
}
function showToast(message, duration = 3200) {
  const toast = $('#toast'); toast.textContent = message; toast.classList.add('show');
  clearTimeout(window.toastTimer); window.toastTimer = setTimeout(() => toast.classList.remove('show'), duration);
}
function download(name, content, type = 'text/csv;charset=utf-8') {
  const blob = new Blob([content], { type }); const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = name; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportReport() {
  const header = ['station_id', 'station_name', 'metric', 'finding', 'severity', 'start_utc', 'end_utc', 'flagged_readings', 'score', 'detector', 'review_status', 'data_source', 'sensitivity', 'window_hours'];
  const rows = anomalies.map(e => [e.stationId, e.stationName, e.metric, e.type, e.severity, new Date(e.start).toISOString(), new Date(e.end).toISOString(), e.count, e.score.toFixed(e.source === 'ml' ? 4 : 2), e.source === 'ml' ? 'isolation_forest' : 'statistical', reviewStatus(e), dataset.source, settings.sensitivity, $('#timeRange').value]);
  download(`weather-anomaly-report-${new Date().toISOString().slice(0, 10)}.csv`, Engine.toCSV([header, ...rows]));
  showToast(`Exported ${rows.length} findings with review status`);
}
$('#scanButton').addEventListener('click', event => {
  if (dataset.source === 'imd') { refreshLive(); return; }
  if (dataset.source === 'open-meteo') { refreshOpenMeteo(); return; }
  setScanBusy(true, 'Analyzing…');
  setTimeout(() => { try { runAnalysis(true); } finally { setScanBusy(false); } }, 100);
});
$('#liveButton').addEventListener('click', () => refreshLive());
$('#openMeteoButton').addEventListener('click', () => refreshOpenMeteo());
$('.metric-tabs').addEventListener('click', event => { const button = event.target.closest('[data-metric]'); if (button) { activeMetric = button.dataset.metric; updateMetricTabs(); drawChart(); } });
$('#stationSelect').addEventListener('change', event => { selectedStation = event.target.value; drawChart(); renderStations(); });
$('#timeRange').addEventListener('change', () => runAnalysis());
$('#compareToggle').addEventListener('change', () => drawChart());
$('#severityFilter').addEventListener('change', renderAlerts);
$('#statusFilter').addEventListener('change', renderAlerts);
$('#stationSearch').addEventListener('input', renderStations);
$('#alerts').addEventListener('click', event => { const button = event.target.closest('[data-event]'); if (button) openFinding(button.dataset.event); });
$('#stationList').addEventListener('click', event => { const button = event.target.closest('[data-station]'); if (button) { selectedStation = button.dataset.station; $('#stationSelect').value = selectedStation; drawChart(); renderStations(); $('#signalPanel').scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
$('#eventDetail').addEventListener('click', event => { const button = event.target.closest('[data-review]'); if (button) updateReview(button.dataset.review); });
$('#themeButton').addEventListener('click', () => { settings.theme = settings.theme === 'dark' ? 'light' : 'dark'; save('wad:settings:v2', settings); applyTheme(); });
$('#settingsButton').addEventListener('click', () => { $('#sensitivity').value = settings.sensitivity; $('#thresholdDescription').textContent = `${Engine.THRESHOLDS[settings.sensitivity]} robust standard deviations`; $('#settingsDialog').showModal(); });
$('#sensitivity').addEventListener('change', event => { $('#thresholdDescription').textContent = `${Engine.THRESHOLDS[event.target.value]} robust standard deviations`; });
$('#applySettings').addEventListener('click', () => { settings.sensitivity = $('#sensitivity').value; save('wad:settings:v2', settings); $('#settingsDialog').close(); runAnalysis(true); });
$('#exportButton').addEventListener('click', exportReport);
$('#importButton').addEventListener('click', () => { pendingImport = null; $('#csvFile').value = ''; $('#importStatus').textContent = ''; $('#confirmImport').disabled = true; $('#importDialog').showModal(); });
let importSequence = 0;
$('#csvFile').addEventListener('change', async event => {
  const sequence = ++importSequence; pendingImport = null; $('#confirmImport').disabled = true;
  const file = event.target.files[0]; if (!file) return;
  try {
    if (file.size > 2000000) throw new Error('Choose a CSV file smaller than 2 MB.');
    const text = await file.text(); if (sequence !== importSequence) return;
    pendingImport = Engine.parseCSV(text);
    const count = pendingImport.stations.reduce((sum, station) => sum + station.readings.length, 0);
    $('#importStatus').className = 'import-status success'; $('#importStatus').textContent = `Ready: ${formatNumber(count)} rows across ${pendingImport.stations.length} stations. Dataset will replace the current session.`; $('#confirmImport').disabled = false;
  } catch (error) { if (sequence !== importSequence) return; $('#importStatus').className = 'import-status error'; $('#importStatus').textContent = error.message; }
});
$('#confirmImport').addEventListener('click', () => {
  if (!pendingImport) return;
  leaveLiveMode();
  leaveOpenMeteoMode();
  dataset = pendingImport; pendingImport = null; stations = dataset.stations; selectedStation = stations[0].id; $('#stationSearch').value = ''; $('#severityFilter').value = 'all'; $('#statusFilter').value = 'open'; fillStations(); runAnalysis(); $('#importDialog').close(); showToast('CSV loaded and analyzed in this browser session');
});
$('#sampleButton').addEventListener('click', () => {
  const sample = { ...dataset, stations: [Engine.makeDemo().stations[0]] };
  download('weather-station-sample.csv', Engine.datasetCSV(sample));
});
$('#resetDemo').addEventListener('click', () => { leaveLiveMode(); leaveOpenMeteoMode(); dataset = Engine.makeDemo(); stations = dataset.stations; selectedStation = stations[0].id; $('#stationSearch').value = ''; fillStations(); runAnalysis(); showToast('Demo network restored'); });
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => document.getElementById(button.dataset.close).close()));
document.querySelectorAll('dialog').forEach(dialog => dialog.addEventListener('click', event => { if (event.target === dialog) { const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); } }));
const sectionNames = { main: 'Overview', signalPanel: 'Signal explorer', findingsSection: 'Findings', stationSection: 'Station network' };
function highlightSection(id) {
  document.querySelectorAll('.sidebar-nav a').forEach(link => {
    const active = link.dataset.section === id;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  });
  $('#currentSectionLabel').textContent = sectionNames[id] || 'Overview';
}
window.addEventListener('hashchange', () => highlightSection(location.hash.slice(1)));
highlightSection(location.hash.slice(1) || 'main');
let chartResizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(chartResizeTimer);
  chartResizeTimer = setTimeout(() => { if (analysis) drawChart(); }, 100);
});
applyTheme(); fillStations(); runAnalysis(); initLive();
setInterval(() => { if ((dataset.source === 'imd' || dataset.source === 'open-meteo') && !liveLoading) renderLiveUi(); }, 30000);
