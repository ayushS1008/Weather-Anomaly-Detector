const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../dist/detector.js');
const OM = require('../dist/openmeteo.js');
const ML = require('../dist/ml-model.js');
const baseTime = Date.UTC(2026, 9, 25);
const rows = (values, interval = 600000) => values.map((value, i) => ({ timestamp: baseTime + i * interval, temperature: value, humidity: 60 + Math.sin(i), wind: 4 + Math.sin(i) }));

test('isolated spike is flagged without flagging the recovery reading', () => {
  const values = Array.from({ length: 36 }, (_, i) => 24 + Math.sin(i) * 0.1);
  values[18] = 36;
  const result = E.analyzeSeries(rows(values), 'temperature');
  assert.equal(result.points.filter(p => p.type === 'Signal spike').length, 1);
  assert.equal(result.points[19].type, null);
});
test('steady values have finite scores and become a flatline review hint', () => {
  const result = E.analyzeSeries(rows(Array(30).fill(24)), 'temperature');
  assert.ok(result.points.every(p => Number.isFinite(p.score)));
  assert.ok(result.points.every(p => p.type === 'Flatline'));
});
test('missing values and absent timestamps create chart gaps without rate flags', () => {
  const input = rows(Array.from({ length: 30 }, (_, i) => 24 + Math.sin(i) * 0.1));
  input[12].temperature = null; input.splice(16, 2);
  const result = E.analyzeSeries(input, 'temperature');
  assert.equal(result.points.filter(p => p.type === 'Missing data').length, 3);
  assert.equal(result.points.filter(p => p.type === 'Rapid change').length, 0);
});
test('physical range breaches are flagged at every sensitivity', () => {
  const input = rows(Array.from({ length: 30 }, (_, i) => 24 + Math.sin(i) * 0.1)); input[12].temperature = 75;
  for (const sensitivity of Object.keys(E.THRESHOLDS)) assert.equal(E.analyzeSeries(input, 'temperature', sensitivity).points[12].type, 'Range breach');
});
test('higher sensitivity cannot reduce flagged reading count', () => {
  const demo = E.makeDemo(baseTime);
  const counts = Object.keys(E.THRESHOLDS).map(sensitivity => E.analyzeDataset(demo, { sensitivity }).flagged);
  assert.ok(counts[0] <= counts[1] && counts[1] <= counts[2]);
});
test('window changes preserve baseline scores for overlapping readings', () => {
  const demo = E.makeDemo(baseTime);
  const full = E.analyzeDataset(demo, { hours: 48 }).series['AWS-042'].temperature;
  const short = E.analyzeDataset(demo, { hours: 6 }).series['AWS-042'].temperature;
  const reference = new Map(full.map(p => [p.timestamp, p.score]));
  assert.ok(short.every(p => reference.get(p.timestamp) === p.score));
});
test('CSV supports BOM, quoted station names, CRLF and blank numeric cells', () => {
  const csv = '\uFEFFtimestamp,station_id,station_name,temperature,humidity,wind\r\n' + Array.from({ length: 12 }, (_, i) => `${new Date(baseTime + i * 600000).toISOString()},A,"Hill, East",${i === 3 ? '' : 24 + i / 10},60,4`).join('\r\n');
  const data = E.parseCSV(csv);
  assert.equal(data.stations[0].name, 'Hill, East');
  assert.equal(data.stations[0].readings[3].temperature, null);
});
test('CSV rejects duplicates, invalid values, missing timezone, and wrong headers', () => {
  const csv = E.datasetCSV({ stations: [E.makeDemo(baseTime).stations[0]] });
  assert.throws(() => E.parseCSV(csv + '\r\n' + csv.split('\r\n')[1]), /duplicate/);
  assert.throws(() => E.parseCSV(csv.replace('"temperature"', '"temp"')), /Required columns/);
  assert.throws(() => E.parseCSV(csv.replace(/Z"/, '"')), /ISO timestamp/);
  assert.throws(() => E.parseCSV(csv.replace(/,"[\d.]+","[\d.]+","[\d.]+"/, ',"NaN","60","4"')), /finite number/);
});
test('dataset fingerprint isolates imported incident review IDs', () => {
  const demo = E.makeDemo(baseTime);
  const imported = E.parseCSV(E.datasetCSV(demo));
  const demoIds = new Set(E.analyzeDataset(demo).events.map(e => e.id));
  assert.ok(E.analyzeDataset(imported).events.every(e => !demoIds.has(e.id)));
});
test('all-null and single-point series remain finite and export labels are safe', () => {
  assert.ok(E.analyzeSeries(rows([null]), 'temperature').points.every(p => p.type === 'Missing data' && Number.isFinite(p.score)));
  assert.equal(E.analyzeSeries(rows([24]), 'temperature').points[0].type, null);
  assert.ok(E.toCSV([['=1+1', -4]]).includes("'=1+1"));
});
test('incident IDs survive a window change during an ongoing flatline', () => {
  const dataset = { id: 'test', stations: [{ id: 'A', name: 'A', readings: rows(Array(288).fill(24)) }] };
  const full = E.analyzeDataset(dataset, { hours: 24 }).events.find(e => e.metric === 'temperature');
  const short = E.analyzeDataset(dataset, { hours: 6 }).events.find(e => e.metric === 'temperature');
  assert.equal(full.id, short.id);
});
test('CSV rejects calendar normalization, malformed quoted fields and extreme magnitudes', () => {
  const csv = E.datasetCSV({ stations: [E.makeDemo(baseTime).stations[0]] });
  assert.throws(() => E.parseCSV(csv.replace(/2026-10-\d{2}T/, '2026-02-30T')), /calendar/);
  assert.throws(() => E.parseCSV(csv.replace('"AWS-042"', '"AWS-042"oops')), /Unexpected text/);
  assert.throws(() => E.parseCSV(csv.replace(/,"[\d.]+","[\d.]+","[\d.]+"/, ',"1e308","60","4"')), /numeric range/);
});
test('station IDs matching object property names are analyzed safely', () => {
  const dataset = E.makeDemo(baseTime); dataset.stations[0].id = '__proto__';
  const result = E.analyzeDataset(dataset);
  assert.equal(result.series.__proto__.temperature.length, 144);
});
test('Isolation Forest flags overlay chart points, findings, and quality counts', () => {
  const dataset = E.makeDemo(baseTime);
  const analysis = E.analyzeDataset(dataset, { hours: 24 });
  const points = analysis.series['AWS-063'].temperature;
  const target = points.at(-3);
  const beforeQuality = analysis.stations.find(s => s.id === 'AWS-063').quality;
  E.mergeMl(analysis, {
    available: true, trained: true, model: 'IsolationForest', samples: 288,
    flags: [{ stationId: 'AWS-063', timestamp: target.timestamp, metrics: ['temperature'], score: 0.42 }],
    findings: [{ id: 'open-meteo-live:AWS-063:temperature:ML outlier:' + target.timestamp, stationId: 'AWS-063', stationName: 'Mumbai Coast', metric: 'temperature', type: 'ML outlier', severity: 'high', start: target.timestamp, end: target.timestamp, count: 1, score: 0.42 }]
  });
  assert.equal(target.ml, true);
  assert.equal(target.mlScore, 0.42);
  assert.ok(analysis.events.some(e => e.source === 'ml' && e.id.endsWith(String(target.timestamp))));
  assert.ok(analysis.stations.find(s => s.id === 'AWS-063').quality < beforeQuality);
  assert.equal(analysis.ml.trained, true);
});
test('ML findings outside the selected window are excluded and unavailable ML is harmless', () => {
  const analysis = E.analyzeDataset(E.makeDemo(baseTime), { hours: 6 });
  const before = analysis.events.length;
  E.mergeMl(analysis, {
    available: true, trained: true,
    flags: [],
    findings: [{ id: 'old', stationId: 'AWS-042', stationName: 'Pune East', metric: 'temperature', type: 'ML outlier', severity: 'high', start: analysis.start - 1000, end: analysis.start - 500, count: 1, score: 0.4 }]
  });
  assert.equal(analysis.events.length, before);
  const unavailable = E.mergeMl(E.analyzeDataset(E.makeDemo(baseTime)), { available: false, trained: false, reason: 'not installed' });
  assert.equal(unavailable.ml.available, false);
  assert.match(unavailable.ml.reason, /not installed/);
});
test('Open-Meteo request uses public model endpoint, m/s wind, UTC epoch time, and prior history', () => {
  const location = OM.OPEN_METEO_LOCATIONS[0];
  const url = new URL(OM.buildOpenMeteoUrl(location));
  assert.equal(url.origin + url.pathname, 'https://api.open-meteo.com/v1/forecast');
  assert.equal(url.searchParams.get('latitude'), '28.6139');
  assert.equal(url.searchParams.get('longitude'), '77.209');
  assert.equal(url.searchParams.get('hourly'), 'temperature_2m,relative_humidity_2m,wind_speed_10m');
  assert.equal(url.searchParams.get('current'), 'temperature_2m,relative_humidity_2m,wind_speed_10m');
  assert.equal(url.searchParams.get('wind_speed_unit'), 'ms');
  assert.equal(url.searchParams.get('past_days'), '2');
  assert.equal(url.searchParams.get('forecast_days'), '1');
  assert.equal(url.searchParams.get('timezone'), 'GMT');
  assert.equal(url.searchParams.get('timeformat'), 'unixtime');
});
test('Open-Meteo normalization maps readings, preserves nulls, filters future forecasts, and appends current conditions', () => {
  const location = OM.OPEN_METEO_LOCATIONS[0];
  const base = 1798000000;
  const nowMs = (base + 1200) * 1000;
  const payload = {
    hourly: {
      time: [base - 7200, base - 3600, base, base + 3600],
      temperature_2m: [20.1, 21.2, 22.3, 99],
      relative_humidity_2m: [60, 61, 62, 99],
      wind_speed_10m: [3.1, null, 4.2, 99]
    },
    current: { time: base + 900, temperature_2m: 23.4, relative_humidity_2m: 63.2, wind_speed_10m: 5.5 }
  };
  const station = OM.normalizeOpenMeteoPayload(payload, location, nowMs);
  assert.equal(station.id, 'OM-DEL');
  assert.equal(station.name, 'New Delhi');
  assert.deepEqual(station.readings.map(reading => reading.timestamp), [base - 7200, base - 3600, base, base + 900].map(value => value * 1000));
  assert.deepEqual(station.readings[0], { timestamp: (base - 7200) * 1000, temperature: 20.1, humidity: 60, wind: 3.1 });
  assert.equal(station.readings[1].wind, null);
  assert.deepEqual(station.readings.at(-1), { timestamp: (base + 900) * 1000, temperature: 23.4, humidity: 63.2, wind: 5.5 });
  assert.ok(station.readings.every(reading => reading.temperature !== 99));
});
test('Open-Meteo normalization rejects a response without usable history', () => {
  const location = OM.OPEN_METEO_LOCATIONS[0];
  assert.throws(() => OM.normalizeOpenMeteoPayload({ hourly: { time: [1798000000], temperature_2m: [24], relative_humidity_2m: [60], wind_speed_10m: [3] } }, location, 1798000000000), /too few readings/);
});
const mlSeries = (inject = false, count = 96) => Array.from({ length: count }, (_, index) => {
  const hour = (index / 4) % 24;
  const cycle = Math.sin((hour - 8) / 24 * 2 * Math.PI);
  let temperature = 24 + 4 * cycle + 0.25 * Math.sin(index * 1.7);
  let humidity = 65 - 10 * cycle + 0.8 * Math.sin(index * 1.3);
  let wind = Math.max(0, 4 + 1.5 * Math.sin(index * 0.27) + 0.25 * Math.sin(index * 0.9));
  if (inject && index === 72) { temperature += 16; humidity -= 35; wind += 14; }
  return { timestamp: baseTime + index * 900000, temperature: +temperature.toFixed(2), humidity: +humidity.toFixed(2), wind: +wind.toFixed(2) };
});
test('browser Isolation Forest stays in warmup without enough Open-Meteo history', () => {
  const result = ML.detect([{ id: 'OM-DEL', name: 'New Delhi', readings: mlSeries(false, 12) }]);
  assert.equal(result.available, true);
  assert.equal(result.trained, false);
  assert.deepEqual(result.flags, []);
  assert.equal(result.stations['OM-DEL'].status, 'warming_up');
});
test('browser Isolation Forest ignores clean seasonal data and catches an injected multivariate spike', () => {
  const clean = ML.detect([{ id: 'OM-DEL', name: 'New Delhi', readings: mlSeries() }]);
  assert.equal(clean.trained, true);
  assert.deepEqual(clean.flags, []);
  assert.deepEqual(clean.findings, []);
  const readings = mlSeries(true);
  const target = baseTime + 72 * 900000;
  const result = ML.detect([{ id: 'OM-DEL', name: 'New Delhi', readings }]);
  const flag = result.flags.find(item => item.timestamp === target);
  assert.ok(flag);
  assert.deepEqual(flag.metrics, ['temperature', 'humidity', 'wind']);
  assert.ok(flag.score >= ML.DEFAULTS.scoreThreshold);
  const finding = result.findings.find(item => item.start <= target && item.end >= target);
  assert.equal(finding.type, 'ML outlier');
  assert.equal(finding.source, 'ml');
  assert.equal(finding.severity, 'high');
  assert.equal(finding.stationId, 'OM-DEL');
  assert.match(finding.id, /^open-meteo-live:OM-DEL:temperature:ML outlier:/);
});
