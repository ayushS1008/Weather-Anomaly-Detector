const metrics = {
  temp: { label: "Air temperature", unit: "°C", base: 27, variance: 3.1, color: "#5ed3d1", anomaly: 4.8 },
  humidity: { label: "Relative humidity", unit: "%", base: 66, variance: 8, color: "#b9f34b", anomaly: -15 },
  wind: { label: "Wind speed", unit: "m/s", base: 5.2, variance: 2.5, color: "#ffbd58", anomaly: 8.5 }
};

const events = [
  { id: 1, level: "critical", symbol: "!", title: "Temperature step change", station: "AWS-042 · Pune East", time: "09:31 IST", score: 98, detail: "+4.8°C in 8 minutes", recommendation: "Inspect radiation shield airflow and compare the probe with a calibrated reference.", evidence: [["Temporal deviation", 98], ["Neighbour disagreement", 91], ["Rate-of-change breach", 96]] },
  { id: 2, level: "warning", symbol: "~", title: "Humidity sensor drift", station: "AWS-017 · Nashik Ridge", time: "08:54 IST", score: 86, detail: "−6.2% against cohort", recommendation: "Check the humidity element for contamination and review its last field calibration.", evidence: [["Trend divergence", 88], ["Cross-sensor mismatch", 79], ["Persistence", 92]] },
  { id: 3, level: "warning", symbol: "↯", title: "Wind data intermittency", station: "AWS-108 · Satara Valley", time: "08:17 IST", score: 77, detail: "11 packets missing", recommendation: "Inspect the anemometer cable and confirm logger power stability during gusts.", evidence: [["Missingness burst", 93], ["Packet timing", 81], ["Physical consistency", 58]] }
];

const stations = [
  ["AWS-042", "Pune East", "Review", "review", 82, "12 sec"],
  ["AWS-017", "Nashik Ridge", "Review", "review", 88, "21 sec"],
  ["AWS-063", "Mumbai Coast", "Healthy", "", 99, "8 sec"],
  ["AWS-108", "Satara Valley", "Review", "review", 91, "34 sec"],
  ["AWS-025", "Kolhapur North", "Healthy", "", 98, "11 sec"]
];

let activeMetric = "temp";
let selectedEvent = 1;
let acknowledged = new Set();

function seededNoise(i, salt = 0) {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return (x - Math.floor(x)) - 0.5;
}

function makeSeries(metric, count = 48) {
  const m = metrics[metric];
  return Array.from({ length: count }, (_, i) => {
    const dayWave = Math.sin((i / count) * Math.PI * 2 - 1.7);
    const secondary = Math.sin((i / count) * Math.PI * 6) * 0.22;
    let value = m.base + (dayWave + secondary) * m.variance + seededNoise(i, metric.length) * m.variance * 0.3;
    if (i === 31 || i === 32) value += m.anomaly;
    if (metric === "wind" && i === 20) value += m.anomaly * .65;
    return value;
  });
}

function drawChart(metric = activeMetric) {
  const svg = document.getElementById("signalChart");
  const m = metrics[metric];
  const data = makeSeries(metric);
  const pad = { x: 46, y: 24, right: 20, bottom: 30 };
  const W = 900, H = 300, innerW = W - pad.x - pad.right, innerH = H - pad.y - pad.bottom;
  const min = Math.min(...data) - m.variance * .7, max = Math.max(...data) + m.variance * .6;
  const x = i => pad.x + (i / (data.length - 1)) * innerW;
  const y = v => pad.y + ((max - v) / (max - min)) * innerH;
  const expected = data.map((_, i) => m.base + Math.sin((i / data.length) * Math.PI * 2 - 1.7) * m.variance);
  const upper = expected.map(v => v + m.variance * .62), lower = expected.map(v => v - m.variance * .62);
  const line = arr => arr.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${line(upper)} ${lower.map((v, i) => `L${x(lower.length - 1 - i).toFixed(1)},${y(lower[lower.length - 1 - i]).toFixed(1)}`).join(" ")} Z`;
  const grid = Array.from({ length: 5 }, (_, i) => {
    const gy = pad.y + (i / 4) * innerH;
    const val = max - (i / 4) * (max - min);
    return `<line x1="${pad.x}" y1="${gy}" x2="${W-pad.right}" y2="${gy}" stroke="rgba(135,153,167,.13)" stroke-width="1"/><text x="${pad.x-9}" y="${gy+4}" fill="#738693" text-anchor="end" font-size="10" font-family="DM Mono">${val.toFixed(metric==='temp'?0:1)}</text>`;
  }).join("");
  const ticks = [0, 8, 16, 24, 32, 40, 47].map((i, idx) => `<text x="${x(i)}" y="${H-7}" fill="#738693" text-anchor="middle" font-size="10" font-family="DM Mono">${["10:00","14:00","18:00","22:00","02:00","06:00","NOW"][idx]}</text>`).join("");
  const anomalies = [31, 32].map(i => `<g class="point" data-i="${i}" tabindex="0"><circle cx="${x(i)}" cy="${y(data[i])}" r="10" fill="rgba(255,107,95,.14)" stroke="none"/><circle cx="${x(i)}" cy="${y(data[i])}" r="4.5" fill="#ff6b5f" stroke="#101e2c" stroke-width="2"/></g>`).join("");
  svg.innerHTML = `<defs><linearGradient id="signalFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${m.color}" stop-opacity=".17"/><stop offset="1" stop-color="${m.color}" stop-opacity="0"/></linearGradient></defs>${grid}<path d="${area}" fill="url(#signalFill)" stroke="none"/><path d="${line(upper)}" stroke="${m.color}" opacity=".2" stroke-dasharray="3 5"/><path d="${line(lower)}" stroke="${m.color}" opacity=".2" stroke-dasharray="3 5"/><path d="${line(data)}" stroke="${m.color}" stroke-width="2.2" fill="none"/>${anomalies}${ticks}`;
  const latest = data[data.length - 1];
  document.getElementById("metricLabel").textContent = m.label;
  document.getElementById("metricValue").textContent = `${latest.toFixed(1)}${m.unit}`;
  svg.setAttribute("aria-label", `${m.label} chart showing an anomaly around 02:00`);
  svg.querySelectorAll(".point").forEach(point => {
    const show = e => showTooltip(e, data[Number(point.dataset.i)], m.unit, point);
    point.addEventListener("mouseenter", show); point.addEventListener("focus", show);
    point.addEventListener("mouseleave", hideTooltip); point.addEventListener("blur", hideTooltip);
  });
}

function showTooltip(event, value, unit, point) {
  const tip = document.getElementById("chartTooltip");
  const svgRect = document.getElementById("signalChart").getBoundingClientRect();
  const circle = point.querySelector("circle:last-child").getBoundingClientRect();
  tip.innerHTML = `<b style="color:#ff6b5f">ANOMALY</b><br>${value.toFixed(1)}${unit} · score 98`;
  tip.hidden = false; tip.style.left = `${circle.left - svgRect.left + 12}px`; tip.style.top = `${circle.top - svgRect.top - 24}px`;
}
function hideTooltip() { document.getElementById("chartTooltip").hidden = true; }

function renderEvents() {
  const list = document.getElementById("eventList");
  list.innerHTML = events.map(e => `<button class="event-card ${selectedEvent===e.id?'active':''}" data-id="${e.id}"><span class="event-level ${e.level}">${e.symbol}</span><span><strong>${e.title}</strong><small>${e.station}<br>${e.time} · ${e.detail}</small></span><span class="event-score">SCORE<b>${e.score}</b></span></button>`).join("") + `<div class="event-actions"><span>${acknowledged.size ? `${acknowledged.size} acknowledged` : "3 unresolved events"}</span><button class="ack-button" id="ackButton">Acknowledge selected</button></div>`;
  list.querySelectorAll(".event-card").forEach(card => card.addEventListener("click", () => { selectedEvent = Number(card.dataset.id); renderEvents(); renderExplanation(); }));
  document.getElementById("ackButton").addEventListener("click", acknowledgeEvent);
}

function renderExplanation() {
  const e = events.find(item => item.id === selectedEvent);
  document.getElementById("explainTitle").textContent = e.title;
  document.getElementById("explainStation").textContent = e.station;
  document.getElementById("recommendationText").textContent = e.recommendation;
  document.getElementById("evidenceList").innerHTML = e.evidence.map(([label, score]) => `<div class="evidence-item"><span>${label}</span><b>${score}%</b><div><i style="width:${score}%"></i></div></div>`).join("");
}

function renderStations(filter = "all") {
  const visible = stations.filter(s => filter === "all" || (filter === "review" ? s[2] === "Review" : s[2] === "Healthy"));
  document.getElementById("stationRows").innerHTML = visible.map(s => `<div class="table-row" role="row"><span class="station-name"><i class="${s[3]}"></i><span><strong>${s[0]}</strong><small>${s[1]}</small></span></span><span class="status-text ${s[3] === 'review' ? 'warning' : ''}">${s[2]}</span><span class="quality-bar"><div><i style="width:${s[4]}%"></i></div><small>${s[4]}%</small></span><span class="last-packet">${s[5]}</span><button class="row-more" aria-label="More actions for ${s[0]}">···</button></div>`).join("");
}

function acknowledgeEvent() {
  acknowledged.add(selectedEvent);
  const remaining = Math.max(0, events.length - acknowledged.size);
  document.getElementById("activeCount").textContent = String(remaining).padStart(2, "0");
  document.querySelector(".alert-count").textContent = remaining;
  renderEvents(); showToast("Event acknowledged and queued for field review");
}

function showToast(message) {
  const toast = document.getElementById("toast"); toast.textContent = message; toast.classList.add("show"); clearTimeout(window.toastTimer); window.toastTimer = setTimeout(() => toast.classList.remove("show"), 2400);
}

document.getElementById("metricToggle").addEventListener("click", e => { if (!e.target.dataset.metric) return; activeMetric = e.target.dataset.metric; document.querySelectorAll("#metricToggle button").forEach(b => b.classList.toggle("active", b === e.target)); drawChart(); });
document.getElementById("runScan").addEventListener("click", e => { const button = e.currentTarget; button.disabled = true; button.innerHTML = "Analyzing 864k readings…"; setTimeout(() => { button.disabled = false; button.innerHTML = '<svg viewBox="0 0 24 24"><path d="m5 3 14 9-14 9V3Z"/></svg>Run detection'; drawChart(); showToast("Detection complete · 3 anomalies confirmed"); }, 1200); });
document.getElementById("themeButton").addEventListener("click", () => document.body.classList.toggle("light"));
document.getElementById("timeRange").addEventListener("change", e => { document.getElementById("readingCount").textContent = e.target.value === "24" ? "864k" : e.target.value === "48" ? "1.72m" : "6.04m"; drawChart(); showToast(`Analysis window updated to ${e.target.options[e.target.selectedIndex].text.toLowerCase()}`); });
document.getElementById("stationSelect").addEventListener("change", e => { drawChart(); showToast(`Loaded ${e.target.value} sensor stream`); });
document.getElementById("sensitivity").addEventListener("input", e => { document.getElementById("sensitivityValue").textContent = ["Conservative", "Balanced", "Sensitive"][e.target.value - 1]; });
document.getElementById("reviewAll").addEventListener("click", () => { selectedEvent = 1; renderEvents(); renderExplanation(); document.querySelector(".event-panel").scrollIntoView({ behavior: "smooth", block: "center" }); showToast("Showing all unresolved events"); });
document.getElementById("stationFilter").addEventListener("click", e => { const states = ["All stations", "Needs review", "Healthy only"]; const next = states[(states.indexOf(e.currentTarget.firstChild.textContent.trim()) + 1) % states.length]; e.currentTarget.firstChild.textContent = next + " "; renderStations(next === "Needs review" ? "review" : next === "Healthy only" ? "healthy" : "all"); });
document.querySelectorAll(".nav-item").forEach(item => item.addEventListener("click", () => { document.querySelectorAll(".nav-item").forEach(i => i.classList.remove("active")); item.classList.add("active"); const target = item.dataset.view === "stations" ? ".station-panel" : item.dataset.view === "events" ? ".event-panel" : item.dataset.view === "model" ? ".explainer-panel" : ".heading-row"; document.querySelector(target).scrollIntoView({ behavior: "smooth", block: "start" }); }));

drawChart(); renderEvents(); renderExplanation(); renderStations();
