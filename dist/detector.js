/* Statistical quality-control engine. Works in the browser and in Node.js. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WeatherEngine = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const METRICS = {
    temperature: { label: 'Temperature', unit: '°C', color: '#087f73', min: -60, max: 60, scale: 0.3, rate: 0.4, tolerance: 0.015 },
    humidity: { label: 'Humidity', unit: '%', color: '#4279b9', min: 0, max: 100, scale: 1, rate: 1.5, tolerance: 0.025 },
    wind: { label: 'Wind speed', unit: 'm/s', color: '#9465bd', min: 0, max: 75, scale: 0.3, rate: 0.7, tolerance: 0.015 }
  };
  const THRESHOLDS = { conservative: 5, balanced: 3.5, sensitive: 2.5 };
  const median = values => {
    const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length ? (sorted.length % 2 ? sorted[mid] : sorted[mid - 1] / 2 + sorted[mid] / 2) : null;
  };
  function fingerprint(value) {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(36);
  }
  function makeDemo(end = Math.floor(Date.now() / 600000) * 600000) {
    const sites = [
      ['AWS-042', 'Pune East', 0], ['AWS-017', 'Nashik Ridge', -2.4],
      ['AWS-063', 'Mumbai Coast', 2.1], ['AWS-108', 'Satara Valley', -1.2],
      ['AWS-025', 'Kolhapur North', 0.7], ['AWS-091', 'Mahabaleshwar', -4.7]
    ];
    const stations = sites.map(([id, name, offset], stationIndex) => ({ id, name,
      readings: Array.from({ length: 288 }, (_, i) => {
        const timestamp = end - (287 - i) * 600000;
        const hour = new Date(timestamp).getUTCHours() + new Date(timestamp).getUTCMinutes() / 60 + 5.5;
        const cycle = Math.sin((hour - 8) / 24 * Math.PI * 2);
        const noise = Math.sin(i * 1.73 + stationIndex * 2.7);
        let temperature = 26 + offset + cycle * 3.8 + noise * 0.21;
        let humidity = 66 - offset * 1.6 - cycle * 10 + noise * 0.55;
        let wind = 4.8 + Math.sin(i * 0.13 + stationIndex) * 1.7 + noise * 0.24;
        if (stationIndex === 0 && i >= 244 && i <= 246) temperature += [5.8, 7.5, 5.9][i - 244];
        if (stationIndex === 1 && i >= 215 && i <= 228) humidity = 63.2;
        if (stationIndex === 3 && i >= 252 && i <= 256) wind = null;
        if (stationIndex === 5 && i === 270) temperature = 68;
        return { timestamp, temperature: Number(temperature.toFixed(2)), humidity: Number(humidity.toFixed(2)), wind: wind === null ? null : Number(wind.toFixed(2)) };
      })
    }));
    return { id: `demo-${end}`, source: 'demo', label: 'Demo network', stations };
  }

  function cadenceFor(readings) {
    const deltas = readings.slice(1).map((r, i) => r.timestamp - readings[i].timestamp).filter(d => d > 0);
    return median(deltas) || 600000;
  }
  function expandGaps(readings, cadence) {
    const output = [];
    const deltas = readings.slice(1).map((r, i) => r.timestamp - readings[i].timestamp);
    const reliable = deltas.length >= 4 && deltas.filter(d => Math.abs(d - cadence) < cadence * 0.1).length / deltas.length >= 0.75;
    readings.forEach((row, index) => {
      if (index) {
        const previous = readings[index - 1];
        const slots = Math.round((row.timestamp - previous.timestamp) / cadence) - 1;
        // Infer missing packets only for a stable cadence and bounded gaps.
        const expected = (slots + 1) * cadence;
        if (reliable && slots > 0 && slots < 2000 && Math.abs(expected - (row.timestamp - previous.timestamp)) < cadence * 0.1) {
          if (output.length + slots > 20000) throw new Error('Too many inferred missing packets. Use a smaller period or a consistent sampling cadence.');
          for (let j = 1; j <= slots; j++) output.push({ timestamp: previous.timestamp + j * cadence, temperature: null, humidity: null, wind: null, inferred: true });
        }
      }
      output.push(row);
    });
    return output;
  }
  function analyzeSeries(input, metric, sensitivity = 'balanced') {
    const config = METRICS[metric];
    if (!config) throw new Error('Unknown weather metric.');
    const cadence = cadenceFor(input);
    const raw = expandGaps(input, cadence);
    const threshold = THRESHOLDS[sensitivity] || THRESHOLDS.balanced;
    const points = raw.map((row, index) => {
      const value = Number.isFinite(row[metric]) ? row[metric] : null;
      const neighbors = raw.slice(Math.max(0, index - 6), index + 7).filter((_, j) => Math.max(0, index - 6) + j !== index).map(r => r[metric]).filter(Number.isFinite);
      const baseline = median(neighbors);
      const mad = baseline === null ? 0 : median(neighbors.map(v => Math.abs(v - baseline)));
      const spread = Math.max(config.scale, (mad || 0) * 1.4826);
      const score = value === null || baseline === null || neighbors.length < 7 ? 0 : Math.abs(value - baseline) / spread;
      let type = null;
      let severity = 'medium';
      if (value === null) type = 'Missing data';
      else if (value < config.min || value > config.max) { type = 'Range breach'; severity = 'high'; }
      else if (score > threshold) { type = 'Signal spike'; severity = score >= 7 ? 'high' : 'medium'; }
      return { timestamp: row.timestamp, value, baseline, low: baseline === null ? null : baseline - spread * threshold, high: baseline === null ? null : baseline + spread * threshold, score, type, severity };
    });
    points.forEach((point, index) => {
      const previous = points[index - 1];
      // A return from a suspect spike is not a second incident.
      if (!previous || point.type || previous.type || point.value === null || previous.value === null) return;
      const minutes = (point.timestamp - previous.timestamp) / 60000;
      if (minutes > 0 && minutes <= cadence / 60000 * 1.5 && Math.abs(point.value - previous.value) / minutes > config.rate) point.type = 'Rapid change';
    });
    // A steady signal is a review hint only after at least one hour of repeated values.
    let start = 0;
    for (let i = 1; i <= points.length; i++) {
      const same = i < points.length && points[start].value !== null && points[i].value !== null && Math.abs(points[i].value - points[start].value) <= config.tolerance && points[i].timestamp - points[i - 1].timestamp <= cadence * 1.5;
      if (same) continue;
      if (i - start >= 7 && points[i - 1].timestamp - points[start].timestamp >= 3600000) {
        for (let j = start; j < i; j++) if (!points[j].type) points[j].type = 'Flatline';
      }
      start = i;
    }
    return { points, cadence };
  }
  function analyzeDataset(dataset, options = {}) {
    const end = Math.max(...dataset.stations.map(s => s.readings.at(-1)?.timestamp || 0));
    const start = end - (Number(options.hours) || 24) * 3600000;
    const series = Object.create(null);
    const events = [];
    const summary = [];
    let total = 0, valid = 0, flagged = 0, expandedCount = 0;
    dataset.stations.forEach(station => {
      let stationTotal = 0, stationValid = 0, stationFlagged = 0;
      series[station.id] = Object.create(null);
      expandedCount += expandGaps(station.readings, cadenceFor(station.readings)).length;
      if (expandedCount > 20000) throw new Error('Too many inferred packets across the network. Import a smaller period.');
      Object.keys(METRICS).forEach(metric => {
        const analyzed = analyzeSeries(station.readings, metric, options.sensitivity);
        const points = analyzed.points.filter(p => p.timestamp > start && p.timestamp <= end);
        series[station.id][metric] = points;
        stationTotal += points.length;
        stationValid += points.filter(p => p.value !== null).length;
        stationFlagged += points.filter(p => p.type).length;
        let event = null;
        const allEvents = [];
        analyzed.points.forEach(point => {
          if (!point.type) { event = null; return; }
          if (!event || event.type !== point.type || point.timestamp - event.end > analyzed.cadence * 1.5) {
            event = { id: `${dataset.id}:${station.id}:${metric}:${point.type}:${point.timestamp}`, stationId: station.id, stationName: station.name, metric, type: point.type, severity: point.severity, start: point.timestamp, end: point.timestamp, count: 0, score: 0, deviation: 0, windowPoints: [] };
            allEvents.push(event);
          }
          event.end = point.timestamp; event.count++;
          event.score = Math.max(event.score, point.score);
          if (point.severity === 'high') event.severity = 'high';
          if (point.timestamp > start && point.timestamp <= end) event.windowPoints.push(point);
          if (point.value !== null && point.baseline !== null) event.deviation = Math.max(event.deviation, Math.abs(point.value - point.baseline));
        });
        allEvents.forEach(({ windowPoints: visiblePoints, ...finding }) => {
          if (visiblePoints.length) events.push({ ...finding, start: visiblePoints[0].timestamp, end: visiblePoints.at(-1).timestamp, count: visiblePoints.length, score: Math.max(...visiblePoints.map(p => p.score)), severity: visiblePoints.some(p => p.severity === 'high') ? 'high' : 'medium' });
        });
      });
      total += stationTotal; valid += stationValid; flagged += stationFlagged;
      summary.push({ id: station.id, name: station.name, total: stationTotal, valid: stationValid, flagged: stationFlagged, quality: stationTotal ? (stationTotal - stationFlagged) / stationTotal * 100 : 0, lastPacket: station.readings.at(-1)?.timestamp || null });
    });
    events.sort((a, b) => (a.severity === 'high' ? 0 : 1) - (b.severity === 'high' ? 0 : 1) || b.end - a.end);
    return { series, events, stations: summary, total, valid, flagged, start, end };
  }

  function parseCSV(text) {
    if (typeof text !== 'string' || text.length > 2000000) throw new Error('Choose a CSV file smaller than 2 MB.');
    const rows = []; let row = [], field = '', quoted = false, closedQuote = false;
    text = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') {
        if (quoted && text[i + 1] === '"') { field += '"'; i++; }
        else if (quoted) { quoted = false; closedQuote = true; }
        else if (field === '' && !closedQuote) quoted = true;
        else throw new Error('Unexpected quote in the CSV.');
      } else if (ch === ',' && !quoted) { row.push(field); field = ''; closedQuote = false; }
      else if ((ch === '\n' || ch === '\r') && !quoted) {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(field); if (row.some(v => v.trim())) rows.push(row); row = []; field = ''; closedQuote = false;
      } else if (closedQuote) { if (ch !== ' ' && ch !== '\t') throw new Error('Unexpected text after a quoted CSV field.'); }
      else field += ch;
    }
    if (quoted) throw new Error('The CSV contains an unclosed quoted field.');
    row.push(field); if (row.some(v => v.trim())) rows.push(row);
    if (rows.length < 2) throw new Error('The CSV needs a header and at least one data row.');
    const headers = rows.shift().map(h => h.trim().toLowerCase());
    const required = ['timestamp', 'station_id', 'temperature', 'humidity', 'wind'];
    if (new Set(headers).size !== headers.length) throw new Error('CSV headers must be unique.');
    if (required.some(h => !headers.includes(h))) throw new Error(`Required columns: ${required.join(', ')}. Optional: station_name.`);
    if (rows.length > 10000) throw new Error('Import up to 10,000 rows at a time.');
    const stations = new Map(); const seen = new Set();
    rows.forEach((cells, index) => {
      const line = index + 2;
      if (cells.length !== headers.length) throw new Error(`Row ${line}: number of columns does not match the header.`);
      const obj = Object.fromEntries(headers.map((h, i) => [h, cells[i].trim()]));
      const timestamp = Date.parse(obj.timestamp);
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(obj.timestamp) || !Number.isFinite(timestamp)) throw new Error(`Row ${line}: use an ISO timestamp with timezone, such as 2026-10-25T10:00:00+05:30.`);
      const [year, month, day] = obj.timestamp.slice(0, 10).split('-').map(Number);
      const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
      if (month < 1 || month > 12 || day < 1 || day > daysInMonth || Number(obj.timestamp.slice(11, 13)) > 23 || Number(obj.timestamp.slice(14, 16)) > 59) throw new Error(`Row ${line}: invalid calendar date or time.`);
      if (!obj.station_id || obj.station_id.length > 60 || (obj.station_name || '').length > 80) throw new Error(`Row ${line}: supply a station ID (up to 60 characters). Station names allow up to 80 characters.`);
      const key = `${obj.station_id}:${timestamp}`;
      if (seen.has(key)) throw new Error(`Row ${line}: duplicate timestamp for station ${obj.station_id}.`);
      seen.add(key);
      const reading = { timestamp };
      Object.keys(METRICS).forEach(metric => {
        const raw = obj[metric]; const value = raw === '' ? null : Number(raw);
        if (value !== null && (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(value))) throw new Error(`Row ${line}: ${metric} must be a finite number or a blank cell.`);
        if (value !== null && Math.abs(value) > 1000000) throw new Error(`Row ${line}: ${metric} magnitude exceeds the supported numeric range (±1,000,000). Check units or encoding.`);
        reading[metric] = value;
      });
      if (!stations.has(obj.station_id)) stations.set(obj.station_id, { id: obj.station_id, name: obj.station_name || obj.station_id, readings: [] });
      stations.get(obj.station_id).readings.push(reading);
    });
    if (stations.size > 50) throw new Error('Import up to 50 stations at a time.');
    let expandedCount = 0;
    for (const station of stations.values()) {
      station.readings.sort((a, b) => a.timestamp - b.timestamp);
      if (station.readings.length < 12) throw new Error(`${station.id}: include at least 12 readings for statistical checks.`);
      if (station.readings.at(-1).timestamp - station.readings[0].timestamp > 31 * 86400000) throw new Error('Import a period of up to 31 days at a time.');
      expandedCount += expandGaps(station.readings, cadenceFor(station.readings)).length;
      if (expandedCount > 20000) throw new Error('Too many inferred missing packets. Import a smaller period.');
    }
    return { id: `csv-${fingerprint(text)}`, source: 'csv', label: 'Imported telemetry', stations: [...stations.values()] };
  }
  const csvCell = value => {
    // Prevent imported station labels from becoming spreadsheet formulas.
    const text = typeof value === 'string' && /^[=+@-]/.test(value) ? `'${value}` : String(value ?? '');
    return `"${text.replace(/"/g, '""')}"`;
  };
  function toCSV(rows) { return rows.map(row => row.map(csvCell).join(',')).join('\r\n'); }
  function datasetCSV(dataset) {
    return toCSV([['timestamp', 'station_id', 'station_name', 'temperature', 'humidity', 'wind'], ...dataset.stations.flatMap(s => s.readings.map(r => [new Date(r.timestamp).toISOString(), s.id, s.name, r.temperature, r.humidity, r.wind]))]);
  }

  // Overlay the server's Isolation Forest flags on the deterministic analysis.
  // ML findings use the same event shape so review status, filters, dialogs, and
  // report export work without a separate workflow.
  function mergeMl(analysis, ml) {
    const flags = new Map();
    const flagList = Array.isArray(ml?.flags) ? ml.flags : [];
    flagList.forEach(flag => {
      if (flag && typeof flag.stationId === 'string' && Number.isFinite(flag.timestamp)) flags.set(`${flag.stationId}:${flag.timestamp}`, flag);
    });
    let flaggedTotal = 0;
    analysis.stations.forEach(station => {
      let stationFlagged = 0;
      const stationSeries = analysis.series[station.id] || {};
      Object.keys(METRICS).forEach(metric => {
        (stationSeries[metric] || []).forEach(point => {
          const flag = flags.get(`${station.id}:${point.timestamp}`);
          if (flag && Array.isArray(flag.metrics) && flag.metrics.includes(metric)) {
            point.ml = true;
            point.mlScore = Number.isFinite(flag.score) ? flag.score : null;
          }
          if (point.type || point.ml) stationFlagged++;
        });
      });
      station.flagged = stationFlagged;
      station.quality = station.total ? (station.total - stationFlagged) / station.total * 100 : 0;
      flaggedTotal += stationFlagged;
    });
    analysis.flagged = flaggedTotal;
    const mlFindings = ml && ml.available && Array.isArray(ml.findings)
      ? ml.findings.filter(item => item && item.end > analysis.start && item.start <= analysis.end).map(item => ({ ...item, source: 'ml' }))
      : [];
    if (mlFindings.length) {
      analysis.events = [...analysis.events, ...mlFindings].sort((a, b) => (a.severity === 'high' ? 0 : 1) - (b.severity === 'high' ? 0 : 1) || b.end - a.end);
    }
    analysis.ml = {
      available: Boolean(ml?.available),
      trained: Boolean(ml?.trained),
      model: ml?.model || null,
      samples: Number.isFinite(ml?.samples) ? ml.samples : 0,
      minSamples: Number.isFinite(ml?.minSamples) ? ml.minSamples : null,
      reason: ml?.reason || null,
      stations: ml?.stations || {}
    };
    return analysis;
  }
  return { METRICS, THRESHOLDS, median, fingerprint, makeDemo, analyzeSeries, analyzeDataset, parseCSV, toCSV, datasetCSV, mergeMl };
});
