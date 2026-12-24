/* Dependency-free browser Isolation Forest for Open-Meteo readings. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MeteoML = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const METRICS = ['temperature', 'humidity', 'wind'];
  const SCALE_FLOORS = [0.3, 1.0, 0.3];
  const DEFAULTS = Object.freeze({
    trees: 100,
    minSamples: 32,
    warmupSkip: 4,
    scoreThreshold: 0.64,
    highScoreThreshold: 0.72,
    seed: 0x51a7c0de
  });

  function finite(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function median(values) {
    const sorted = values.filter(finite).slice().sort((a, b) => a - b);
    if (!sorted.length) return null;
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function averagePathLength(count) {
    if (!Number.isFinite(count) || count <= 1) return 0;
    let harmonic = 0;
    for (let i = 1; i < count; i++) harmonic += 1 / i;
    return 2 * harmonic - (2 * (count - 1)) / count;
  }

  function mulberry32(seed) {
    let state = seed >>> 0;
    return function () {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(value) {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
    return hash >>> 0;
  }

  function buildFeatures(readings) {
    const count = readings.length;
    const values = readings.map(reading => METRICS.map(metric => finite(reading[metric]) ? reading[metric] : null));
    const observed = values.map(row => row.map(finite));
    const imputed = values.map(row => row.slice());
    for (let column = 0; column < METRICS.length; column++) {
      const valid = values.map(row => row[column]).filter(finite);
      const replacement = valid.length ? median(valid) : 0;
      for (let row = 0; row < count; row++) if (imputed[row][column] === null) imputed[row][column] = replacement;
    }

    const residuals = Array.from({ length: count }, () => [0, 0, 0]);
    for (let row = 0; row < count; row++) {
      for (let column = 0; column < METRICS.length; column++) {
        if (!observed[row][column]) continue;
        const neighbours = [];
        for (let index = Math.max(0, row - 6); index <= Math.min(count - 1, row + 6); index++) {
          if (index !== row && observed[index][column]) neighbours.push(values[index][column]);
        }
        if (neighbours.length < 3) continue;
        const baseline = median(neighbours);
        const mad = median(neighbours.map(value => Math.abs(value - baseline)));
        const spread = Math.max(SCALE_FLOORS[column], mad * 1.4826);
        residuals[row][column] = (values[row][column] - baseline) / spread;
      }
    }

    const rates = Array.from({ length: count }, () => [0, 0, 0]);
    for (let row = 1; row < count; row++) {
      const minutes = (readings[row].timestamp - readings[row - 1].timestamp) / 60000;
      if (!(minutes > 0)) continue;
      for (let column = 0; column < METRICS.length; column++) {
        if (observed[row][column] && observed[row - 1][column]) rates[row][column] = (values[row][column] - values[row - 1][column]) / minutes;
      }
    }

    const matrix = [];
    for (let row = 0; row < count; row++) {
      const hours = ((readings[row].timestamp / 1000) % 86400) / 3600;
      const angle = (hours / 24) * 2 * Math.PI;
      matrix.push([
        ...imputed[row],
        ...residuals[row],
        ...rates[row],
        ...observed[row].map(isPresent => (isPresent ? 0 : 1)),
        Math.sin(angle),
        Math.cos(angle)
      ]);
    }
    return { matrix, values, residuals, observed };
  }

  function standardize(matrix) {
    if (!matrix.length) return [];
    const columns = matrix[0].length;
    const means = Array(columns).fill(0);
    const deviations = Array(columns).fill(1);
    for (let column = 0; column < columns; column++) {
      let mean = 0;
      for (const row of matrix) mean += row[column];
      mean /= matrix.length;
      let variance = 0;
      for (const row of matrix) variance += (row[column] - mean) ** 2;
      variance /= matrix.length;
      means[column] = mean;
      deviations[column] = Math.sqrt(variance) || 1;
    }
    return matrix.map(row => row.map((value, column) => (value - means[column]) / deviations[column]));
  }

  function chooseFeature(rows, features, rng) {
    const varying = [];
    for (let column = 0; column < features; column++) {
      let minimum = Infinity;
      let maximum = -Infinity;
      for (const row of rows) {
        const value = row[column];
        if (value < minimum) minimum = value;
        if (value > maximum) maximum = value;
      }
      if (maximum > minimum) varying.push([column, minimum, maximum]);
    }
    if (!varying.length) return null;
    return varying[Math.floor(rng() * varying.length)];
  }

  function buildTree(rows, depth, maxDepth, rng, features) {
    if (rows.length <= 1 || depth >= maxDepth) return { leaf: true, size: rows.length };
    const choice = chooseFeature(rows, features, rng);
    if (!choice) return { leaf: true, size: rows.length };
    const [feature, minimum, maximum] = choice;
    const split = minimum + rng() * (maximum - minimum);
    const left = [];
    const right = [];
    for (const row of rows) (row[feature] <= split ? left : right).push(row);
    if (!left.length || !right.length) return { leaf: true, size: rows.length };
    return {
      leaf: false,
      feature,
      split,
      left: buildTree(left, depth + 1, maxDepth, rng, features),
      right: buildTree(right, depth + 1, maxDepth, rng, features)
    };
  }

  function pathLength(tree, point) {
    let node = tree;
    let depth = 0;
    while (!node.leaf) {
      node = point[node.feature] <= node.split ? node.left : node.right;
      depth++;
    }
    return depth + averagePathLength(node.size);
  }

  function trainForest(matrix, options, seed) {
    const count = matrix.length;
    const sampleSize = Math.min(256, count);
    const maxDepth = Math.ceil(Math.log2(Math.max(2, sampleSize)));
    const rng = mulberry32(seed);
    const trees = [];
    for (let treeIndex = 0; treeIndex < options.trees; treeIndex++) {
      const indices = Array.from({ length: count }, (_, index) => index);
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [indices[i], indices[j]] = [indices[j], indices[i]];
      }
      const sample = indices.slice(0, sampleSize).map(index => matrix[index]);
      trees.push(buildTree(sample, 0, maxDepth, rng, matrix[0].length));
    }
    return { trees, sampleSize };
  }

  function anomalyScores(forest, matrix) {
    const normalizer = averagePathLength(forest.sampleSize) || 1;
    return matrix.map(point => {
      let total = 0;
      for (const tree of forest.trees) total += pathLength(tree, point);
      return 2 ** (-(total / forest.trees.length) / normalizer);
    });
  }

  function affectedMetrics(valuesRow, residualRow, observedRow) {
    const available = [];
    for (let column = 0; column < METRICS.length; column++) if (observedRow[column]) available.push(column);
    if (!available.length) return [];
    const magnitudes = available.map(column => Math.abs(residualRow[column]));
    const strongest = Math.max(...magnitudes);
    if (strongest < 1.5) {
      let best = available[0];
      for (const column of available) if (Math.abs(residualRow[column]) > Math.abs(residualRow[best])) best = column;
      return [METRICS[best]];
    }
    return available.filter(column => Math.abs(residualRow[column]) >= Math.max(1.5, strongest * 0.35)).map(column => METRICS[column]);
  }

  function detectStation(datasetId, station, options, seed) {
    const stationId = String(station.id || station.station_id || '');
    const stationName = String(station.name || stationId);
    const readings = (station.readings || []).slice().sort((a, b) => a.timestamp - b.timestamp);
    const observedRows = readings.filter(reading => METRICS.some(metric => finite(reading[metric]))).length;
    if (readings.length < options.minSamples || observedRows < options.minSamples) {
      return { flags: [], findings: [], status: { status: 'warming_up', samples: readings.length, flagged: 0 } };
    }

    const prepared = buildFeatures(readings);
    const scaled = standardize(prepared.matrix);
    const forest = trainForest(scaled, options, seed);
    const scores = anomalyScores(forest, scaled);
    const deltas = readings.slice(1).map((reading, index) => reading.timestamp - readings[index].timestamp).filter(delta => delta > 0);
    const cadence = median(deltas) || 3600000;
    const flags = [];
    const internal = [];
    for (let index = Math.min(options.warmupSkip, readings.length); index < readings.length; index++) {
      const score = Math.round(scores[index] * 10000) / 10000;
      if (score < options.scoreThreshold) continue;
      const metrics = affectedMetrics(prepared.values[index], prepared.residuals[index], prepared.observed[index]);
      if (!metrics.length) continue;
      const timestamp = readings[index].timestamp;
      flags.push({ stationId, timestamp, metrics, score });
      internal.push({ index, score, metrics });
    }

    const findings = [];
    let group = [];
    const flush = rows => {
      if (!rows.length) return;
      const counts = { temperature: 0, humidity: 0, wind: 0 };
      const strengths = { temperature: 0, humidity: 0, wind: 0 };
      for (const row of rows) {
        for (const metric of row.metrics) {
          counts[metric]++;
          strengths[metric] += Math.abs(prepared.residuals[row.index][METRICS.indexOf(metric)]);
        }
      }
      const primary = METRICS.slice().sort((a, b) => counts[b] - counts[a] || strengths[b] - strengths[a])[0];
      const start = readings[rows[0].index].timestamp;
      const end = readings[rows[rows.length - 1].index].timestamp;
      const score = Math.max(...rows.map(row => row.score));
      findings.push({
        id: datasetId + ':' + stationId + ':' + primary + ':ML outlier:' + start,
        stationId,
        stationName,
        metric: primary,
        type: 'ML outlier',
        source: 'ml',
        severity: score >= options.highScoreThreshold ? 'high' : 'medium',
        start,
        end,
        count: rows.length,
        score
      });
    };
    for (const row of internal) {
      if (group.length && readings[row.index].timestamp - readings[group[group.length - 1].index].timestamp > cadence * 1.5) {
        flush(group);
        group = [];
      }
      group.push(row);
    }
    flush(group);
    return { flags, findings, status: { status: 'trained', samples: readings.length, flagged: flags.length } };
  }

  function detect(stations, options = {}) {
    const settings = { ...DEFAULTS, ...options };
    const datasetId = options.datasetId || 'open-meteo-live';
    const flags = [];
    const findings = [];
    const statuses = {};
    let samples = 0;
    let trained = false;
    (stations || []).forEach((station, index) => {
      const stationId = String(station.id || station.station_id || '');
      const seed = (settings.seed ^ hashString(stationId) ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;
      const result = detectStation(datasetId, station, settings, seed);
      flags.push(...result.flags);
      findings.push(...result.findings);
      statuses[stationId] = result.status;
      samples += result.status.samples || 0;
      if (result.status.status === 'trained') trained = true;
    });
    findings.sort((a, b) => a.start - b.start || a.stationId.localeCompare(b.stationId));
    return {
      model: 'IsolationForest',
      available: true,
      trained,
      generatedAt: Date.now(),
      minSamples: settings.minSamples,
      samples,
      flags,
      findings,
      stations: statuses
    };
  }

  return { DEFAULTS, detect, averagePathLength };
});
