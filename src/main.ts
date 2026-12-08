import './style.css';
import * as echarts from 'echarts';
import {
  collectSensors,
  fetchLhmData,
  pickDefaultSensorId,
  type FlatSensor,
} from './lhm';

type MetricKey = 'cpuPower' | 'cpuTemp' | 'gpuPower' | 'gpuTemp';

interface MetricConfig {
  key: MetricKey;
  label: string;
  unit: '°C' | 'W';
  yAxisIndex: 0 | 1;
  color: string;
  areaColor: string;
  defaultIdPattern: RegExp;
  defaultNamePatterns: RegExp[];
}

interface Sample {
  ts: number;
  values: Record<MetricKey, number | null>;
}

const METRICS: MetricConfig[] = [
  {
    key: 'cpuPower',
    label: 'CPU Power',
    unit: 'W',
    yAxisIndex: 1,
    color: '#0969da',
    areaColor: 'rgba(9, 105, 218, 0.08)',
    defaultIdPattern: /\/amdcpu\/.*\/power\//i,
    defaultNamePatterns: [/package/i],
  },
  {
    key: 'cpuTemp',
    label: 'CPU Temp',
    unit: '°C',
    yAxisIndex: 0,
    color: '#cf222e',
    areaColor: 'rgba(207, 34, 46, 0.08)',
    defaultIdPattern: /\/amdcpu\/.*\/temperature\//i,
    defaultNamePatterns: [/tctl|tdie|package|core/i],
  },
  {
    key: 'gpuPower',
    label: 'GPU Power',
    unit: 'W',
    yAxisIndex: 1,
    color: '#1a7f37',
    areaColor: 'rgba(26, 127, 55, 0.08)',
    defaultIdPattern: /\/gpu-amd\/.*\/power\//i,
    defaultNamePatterns: [/total|package|core/i],
  },
  {
    key: 'gpuTemp',
    label: 'GPU Temp',
    unit: '°C',
    yAxisIndex: 0,
    color: '#8250df',
    areaColor: 'rgba(130, 80, 223, 0.08)',
    defaultIdPattern: /\/gpu-amd\/.*\/temperature\//i,
    defaultNamePatterns: [/core|edge|hotspot/i],
  },
];

const STORAGE_URL_KEY = 'hw-graph.lhmUrl';
const STORAGE_MAP_KEY = 'hw-graph.sensorMap';
const MAX_HISTORY_MS = 15 * 60 * 1000;

let lhmUrl = localStorage.getItem(STORAGE_URL_KEY) || 'http://localhost:8085/data.json';
let pollMs = 1000;
let windowSeconds = 120;
let paused = false;
let pausedAtMs = 0;
let showSensors = false;
let showJson = false;

const selectedSensorIds: Partial<Record<MetricKey, string>> = (() => {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_MAP_KEY) || '{}') as Partial<Record<MetricKey, string>>;
  } catch {
    return {};
  }
})();

const visibleSeries: Record<MetricKey, boolean> = {
  cpuPower: true,
  cpuTemp: true,
  gpuPower: true,
  gpuTemp: true,
};

const history: Sample[] = [];

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <h1>HW Graph</h1>
        <span id="status" class="status-pill">
          <span class="status-dot"></span>
          <span id="status-text">Connecting...</span>
        </span>
      </div>
      <div class="controls">
        <label class="control-group">
          Interval
          <select id="poll-select">
            <option value="500">500 ms</option>
            <option value="1000" selected>1 s</option>
            <option value="2000">2 s</option>
          </select>
        </label>
        <label class="control-group">
          Window
          <select id="window-select">
            <option value="60">1 min</option>
            <option value="120" selected>2 min</option>
            <option value="300">5 min</option>
            <option value="600">10 min</option>
          </select>
        </label>
        <button id="toggle-poll" type="button">Pause</button>
        <button id="clear-btn" type="button">Clear</button>
        <button id="sensors-btn" type="button">Sensors</button>
        <button id="json-btn" type="button">JSON</button>
      </div>
    </header>

    <section class="cards-grid" id="cards-grid">
      ${METRICS.map(
        (m) => `
        <div class="stat-card" data-metric="${m.key}" style="--accent: ${m.color}" title="Click to toggle line">
          <div class="stat-header">
            <span class="stat-label">${m.label}</span>
            <span id="sensor-name-${m.key}">Auto</span>
          </div>
          <div class="stat-value">
            <span id="val-${m.key}">--</span><span class="stat-unit">${m.unit}</span>
          </div>
          <div class="stat-minmax">
            <span id="min-${m.key}">Min --</span>
            <span id="avg-${m.key}">Avg --</span>
            <span id="max-${m.key}">Max --</span>
          </div>
        </div>
      `
      ).join('')}
    </section>

    <section class="panel">
      <div id="chart"></div>
    </section>

    <section id="sensors-panel" class="panel hidden">
      <div class="url-row">
        <span>LHM Endpoint:</span>
        <input id="lhm-url-input" type="text" value="${lhmUrl}" />
        <button id="save-url-btn" type="button">Apply</button>
      </div>
      <div class="drawer-body">
        <div class="mapping-grid">
          ${METRICS.map(
            (m) => `
            <label class="mapping-item">
              <span>${m.label} (${m.unit})</span>
              <select id="map-${m.key}"></select>
            </label>
          `
          ).join('')}
        </div>
      </div>
    </section>

    <section id="json-panel" class="panel hidden">
      <pre id="json-output">Waiting for response...</pre>
    </section>
  </div>
`;

const statusEl = document.querySelector<HTMLSpanElement>('#status')!;
const statusTextEl = document.querySelector<HTMLSpanElement>('#status-text')!;
const pollSelect = document.querySelector<HTMLSelectElement>('#poll-select')!;
const windowSelect = document.querySelector<HTMLSelectElement>('#window-select')!;
const toggleBtn = document.querySelector<HTMLButtonElement>('#toggle-poll')!;
const clearBtn = document.querySelector<HTMLButtonElement>('#clear-btn')!;
const sensorsBtn = document.querySelector<HTMLButtonElement>('#sensors-btn')!;
const jsonBtn = document.querySelector<HTMLButtonElement>('#json-btn')!;
const sensorsPanel = document.querySelector<HTMLElement>('#sensors-panel')!;
const jsonPanel = document.querySelector<HTMLElement>('#json-panel')!;
const lhmUrlInput = document.querySelector<HTMLInputElement>('#lhm-url-input')!;
const saveUrlBtn = document.querySelector<HTMLButtonElement>('#save-url-btn')!;
const jsonOutputEl = document.querySelector<HTMLPreElement>('#json-output')!;
const chartEl = document.querySelector<HTMLDivElement>('#chart')!;

const chart = echarts.init(chartEl);
window.addEventListener('resize', () => chart.resize());

chart.setOption({
  backgroundColor: 'transparent',
  animation: false,
  tooltip: {
    trigger: 'axis',
    backgroundColor: 'rgba(255, 255, 255, 0.96)',
    borderColor: '#d0d7de',
    textStyle: { color: '#1f2328', fontSize: 12 },
  },
  legend: { show: false },
  grid: { left: 48, right: 52, top: 24, bottom: 28 },
  xAxis: {
    type: 'time',
    axisLine: { lineStyle: { color: '#d0d7de' } },
    axisLabel: {
      color: '#57606a',
      fontSize: 11,
      formatter: (value: number) =>
        new Date(value).toLocaleTimeString([], { hour12: false }),
    },
    splitLine: { show: false },
  },
  yAxis: [
    {
      type: 'value',
      name: '°C',
      min: 20,
      max: 105,
      nameTextStyle: { color: '#57606a', fontSize: 11 },
      axisLabel: { color: '#57606a', fontSize: 11 },
      splitLine: { lineStyle: { color: '#eaeef2' } },
    },
    {
      type: 'value',
      name: 'W',
      min: 20,
      nameTextStyle: { color: '#57606a', fontSize: 11 },
      axisLabel: { color: '#57606a', fontSize: 11 },
      splitLine: { show: false },
    },
  ],
  series: METRICS.map((m) => ({
    name: `${m.label} (${m.unit})`,
    type: 'line',
    yAxisIndex: m.yAxisIndex,
    showSymbol: false,
    smooth: 0.15,
    clip: true,
    lineStyle: { width: 2, color: m.color },
    itemStyle: { color: m.color },
    areaStyle: { color: m.areaColor },
    data: [],
  })),
});

function getViewRightEdge(now: number): number {
  if (history.length < 2) return now;
  const latestTs = history[history.length - 1].ts;
  // Trailing by one poll interval lets the newest segment reveal smoothly from the right edge.
  return Math.min(now - pollMs, latestTs);
}

function getVisibleSamples(rightEdge: number): Sample[] {
  const minTs = rightEdge - windowSeconds * 1000;
  // Include one extra point just before minTs so lines don't clip abruptly at the left edge.
  let startIdx = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].ts < minTs) {
      startIdx = i;
      break;
    }
  }
  return history.slice(startIdx);
}

function updateChartSeries(rightEdge: number): void {
  const minTs = rightEdge - windowSeconds * 1000;
  const visible = getVisibleSamples(rightEdge);

  chart.setOption({
    xAxis: { min: minTs, max: rightEdge },
    series: METRICS.map((m) => ({
      data: visibleSeries[m.key]
        ? visible.map((s) => [s.ts, s.values[m.key]])
        : [],
    })),
  });
}

function updateChartWindowOnly(rightEdge: number): void {
  chart.setOption({
    xAxis: {
      min: rightEdge - windowSeconds * 1000,
      max: rightEdge,
    },
  });
}

function updateStatCards(rightEdge: number): void {
  const minTs = rightEdge - windowSeconds * 1000;
  const windowSamples = history.filter((s) => s.ts >= minTs && s.ts <= rightEdge + pollMs);

  for (const m of METRICS) {
    const values = windowSamples
      .map((s) => s.values[m.key])
      .filter((v): v is number => v !== null);
    const latest = values.at(-1);
    const valEl = document.querySelector<HTMLSpanElement>(`#val-${m.key}`)!;
    const minEl = document.querySelector<HTMLSpanElement>(`#min-${m.key}`)!;
    const avgEl = document.querySelector<HTMLSpanElement>(`#avg-${m.key}`)!;
    const maxEl = document.querySelector<HTMLSpanElement>(`#max-${m.key}`)!;

    if (latest === undefined) {
      valEl.textContent = '--';
      minEl.textContent = 'Min --';
      avgEl.textContent = 'Avg --';
      maxEl.textContent = 'Max --';
      continue;
    }

    let min = values[0];
    let max = values[0];
    let sum = 0;
    for (const v of values) {
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
    }
    const avg = sum / values.length;

    valEl.textContent = latest.toFixed(1);
    minEl.textContent = `Min ${min.toFixed(0)}`;
    avgEl.textContent = `Avg ${avg.toFixed(0)}`;
    maxEl.textContent = `Max ${max.toFixed(0)}`;
  }
}

let lastSensorListKey = '';

function syncSensorDropdowns(sensors: FlatSensor[]): void {
  const key = sensors.map((s) => s.sensorId).join('|');
  if (key === lastSensorListKey) return;
  lastSensorListKey = key;

  for (const m of METRICS) {
    const select = document.querySelector<HTMLSelectElement>(`#map-${m.key}`)!;
    const relevant = sensors.filter((s) =>
      m.unit === '°C'
        ? /\/temperature\//i.test(s.sensorId)
        : /\/power\//i.test(s.sensorId)
    );
    const list = relevant.length > 0 ? relevant : sensors;

    select.innerHTML =
      `<option value="">Auto</option>` +
      list
        .map(
          (s) =>
            `<option value="${s.sensorId}">${s.hardware} — ${s.name} (${s.rawValue})</option>`
        )
        .join('');

    select.value = selectedSensorIds[m.key] ?? '';
  }
}

async function poll(): Promise<void> {
  const now = Date.now();
  try {
    const data = await fetchLhmData(lhmUrl);
    const sensors = collectSensors(data);
    syncSensorDropdowns(sensors);

    const sampleValues: Record<MetricKey, number | null> = {
      cpuPower: null,
      cpuTemp: null,
      gpuPower: null,
      gpuTemp: null,
    };

    for (const m of METRICS) {
      const chosenId =
        selectedSensorIds[m.key] ||
        pickDefaultSensorId(sensors, m.defaultIdPattern, m.defaultNamePatterns);
      const sensor = chosenId ? sensors.find((s) => s.sensorId === chosenId) : undefined;
      sampleValues[m.key] = sensor ? sensor.value : null;

      const nameEl = document.querySelector<HTMLSpanElement>(`#sensor-name-${m.key}`)!;
      nameEl.textContent = sensor ? sensor.name : 'Not found';
    }

    history.push({ ts: now, values: sampleValues });
    const cutoff = now - MAX_HISTORY_MS;
    while (history.length > 0 && history[0].ts < cutoff) {
      history.shift();
    }

    const rightEdge = getViewRightEdge(now);
    updateChartSeries(rightEdge);
    updateStatCards(rightEdge);

    statusEl.className = 'status-pill ok';
    statusTextEl.textContent = `Connected · ${sensors.length} sensors`;
    if (showJson) {
      jsonOutputEl.textContent = JSON.stringify(data, null, 2);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    statusEl.className = 'status-pill err';
    statusTextEl.textContent = 'Disconnected';
    jsonOutputEl.textContent = `Failed to fetch ${lhmUrl}: ${msg}`;
  }
}

let lastFrameMs = 0;
function tickAnimation(frameMs: number): void {
  if (!paused && !document.hidden && history.length >= 2 && frameMs - lastFrameMs >= 33) {
    lastFrameMs = frameMs;
    updateChartWindowOnly(getViewRightEdge(Date.now()));
  }
  window.requestAnimationFrame(tickAnimation);
}
window.requestAnimationFrame(tickAnimation);

let timerId = window.setInterval(poll, pollMs);

function resetTimer(): void {
  window.clearInterval(timerId);
  if (!paused) {
    timerId = window.setInterval(poll, pollMs);
  }
}

pollSelect.addEventListener('change', () => {
  pollMs = Number(pollSelect.value);
  const rightEdge = getViewRightEdge(paused ? pausedAtMs : Date.now());
  updateChartSeries(rightEdge);
  resetTimer();
});

windowSelect.addEventListener('change', () => {
  windowSeconds = Number(windowSelect.value);
  const rightEdge = getViewRightEdge(paused ? pausedAtMs : Date.now());
  updateChartSeries(rightEdge);
  updateStatCards(rightEdge);
});

toggleBtn.addEventListener('click', () => {
  paused = !paused;
  toggleBtn.textContent = paused ? 'Resume' : 'Pause';
  if (paused) {
    pausedAtMs = Date.now();
    window.clearInterval(timerId);
  } else {
    void poll();
    resetTimer();
  }
});

clearBtn.addEventListener('click', () => {
  history.length = 0;
  const now = Date.now();
  updateChartSeries(now);
  updateStatCards(now);
});

sensorsBtn.addEventListener('click', () => {
  showSensors = !showSensors;
  sensorsBtn.classList.toggle('active', showSensors);
  sensorsPanel.classList.toggle('hidden', !showSensors);
});

jsonBtn.addEventListener('click', () => {
  showJson = !showJson;
  jsonBtn.classList.toggle('active', showJson);
  jsonPanel.classList.toggle('hidden', !showJson);
  if (showJson && !paused) {
    void poll();
  }
});

saveUrlBtn.addEventListener('click', () => {
  const next = lhmUrlInput.value.trim();
  if (!next) return;
  lhmUrl = next;
  localStorage.setItem(STORAGE_URL_KEY, lhmUrl);
  lastSensorListKey = '';
  void poll();
});

for (const m of METRICS) {
  const card = document.querySelector<HTMLDivElement>(`.stat-card[data-metric="${m.key}"]`)!;
  card.addEventListener('click', () => {
    visibleSeries[m.key] = !visibleSeries[m.key];
    card.classList.toggle('hidden-series', !visibleSeries[m.key]);
    const rightEdge = getViewRightEdge(paused ? pausedAtMs : Date.now());
    updateChartSeries(rightEdge);
  });

  const select = document.querySelector<HTMLSelectElement>(`#map-${m.key}`)!;
  select.addEventListener('change', () => {
    if (select.value) {
      selectedSensorIds[m.key] = select.value;
    } else {
      delete selectedSensorIds[m.key];
    }
    localStorage.setItem(STORAGE_MAP_KEY, JSON.stringify(selectedSensorIds));
    void poll();
  });
}

void poll();
