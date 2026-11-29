import {mountGlobe} from './globe.mjs';
import {mountChart} from './chart.mjs';
import {demoHistory, getStatus, HOUR, loadHistory, summarize} from './telemetry.mjs';

const element = id => document.getElementById(id);
const updateChart = mountChart(element('chart'), element('chart-detail'));
mountGlobe(element('globe'));
const mode = element('mode');
const ranges = [...document.querySelectorAll('[data-hours]')];
const refreshButton = element('refresh');
const clock = new Intl.DateTimeFormat('en-GB', {hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC'});
const timestamp = new Intl.DateTimeFormat('en-GB', {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC'});
const integer = new Intl.NumberFormat('en-US');
const durations = {1: 60, 6: 180, 24: 600, 168: 3600};
let demo = new URLSearchParams(location.search).get('demo') === '1';
let selected = 24;
let request;
let statusRequest;

function showStatus(tone, label, detail) {
  const status = element('status');
  status.dataset.tone = tone;
  status.querySelector('span').textContent = label;
  element('status-detail').textContent = detail;
}

async function refreshStatus() {
  statusRequest?.abort();
  if (demo) {
    showStatus('demo', 'Demo data', 'Simulated probe history');
    return;
  }
  const controller = new AbortController();
  statusRequest = controller;
  try {
    const status = await getStatus(controller.signal);
    if (controller.signal.aborted) return;
    const age = status ? Date.now() / 1000 - status.publishedAt : Infinity;
    if (!status || age > 65 || age < -15) {
      showStatus('unknown', 'Status unavailable', status ? 'Listener heartbeat is stale' : 'Waiting for the first listener heartbeat');
    } else if (!status.lastSeen) {
      showStatus('unknown', 'Awaiting probe', 'Listener is online');
    } else {
      const detail = 'Last probe seen ' + timestamp.format(status.lastSeen * 1000) + ' UTC';
      if (status.publishedAt - status.lastSeen > 8) showStatus('bad', 'Link silent', detail);
      else showStatus('good', 'Link active', detail);
    }
  } catch {
    if (!controller.signal.aborted) showStatus('unknown', 'Status unavailable', 'Could not load the listener heartbeat');
  }
}

function setLatency(id, latency) {
  const node = element(id);
  node.textContent = latency === null ? '—' : latency.toFixed(1);
  if (latency !== null) {
    const units = document.createElement('small');
    units.textContent = ' ms';
    node.append(units);
  }
}

function duration(seconds) {
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds % 3600 / 60), s = seconds % 60;
  return [h && h + 'h', m && m + 'm', (s || !h && !m) && s + 's'].filter(Boolean).join(' ');
}

function showInterruptions(interruptions, observed, start, end) {
  const list = element('incidents');
  list.replaceChildren();
  element('incident-count').textContent = interruptions.length ? integer.format(interruptions.length) + ' in range' : '';
  if (!interruptions.length) {
    const message = document.createElement('p');
    message.className = 'empty';
    message.textContent = observed ? 'No failed probes in the selected range.' : 'Waiting for probe history.';
    list.append(message);
    return;
  }
  for (const entry of interruptions.slice(-6).reverse()) {
    const row = document.createElement('div');
    row.className = 'incident';
    const label = document.createElement('span');
    label.textContent = entry.start === start || entry.end === end ? 'Interrupted at range boundary' : 'Probe interruption';
    const time = document.createElement('time');
    time.dateTime = new Date(entry.start * 1000).toISOString();
    time.textContent = timestamp.format(entry.start * 1000) + ' UTC';
    const length = document.createElement('span');
    length.className = 'duration';
    length.textContent = duration(entry.end - entry.start);
    row.append(label, time, length);
    list.append(row);
  }
}

async function refreshHistory() {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  const end = Math.floor(Date.now() / 60000) * 60;
  const start = end - selected * HOUR;
  refreshButton.disabled = true;
  try {
    const {samples, errors} = demo ? {samples: demoHistory(start, end), errors: 0}
      : await loadHistory(start, end, controller.signal);
    if (controller.signal.aborted) return;
    const summary = summarize(samples, start, durations[selected]);
    const {observed, successful, median, p95, interruptions} = summary;
    element('availability').textContent = observed ? (100 * successful / observed).toFixed(2) + '%' : '—';
    element('coverage').textContent = (100 * observed / samples.length).toFixed(1) + '%';
    element('coverage-detail').textContent = integer.format(observed) + ' of ' + integer.format(samples.length) + ' seconds';
    setLatency('median', median);
    setLatency('p95', p95);
    updateChart(summary);
    showInterruptions(interruptions, observed, start, end);
    const interval = duration(durations[selected]) + ' intervals';
    const hasData = observed ? interval + ' · Window ends ' + timestamp.format(end * 1000) + ' UTC' : 'No history available yet';
    element('history-detail').textContent = errors ? hasData + ' · ' + errors + ' hour files could not be loaded' : hasData;
  } catch (error) {
    if (!controller.signal.aborted) element('history-detail').textContent = 'History could not be loaded';
  } finally {
    if (!controller.signal.aborted) refreshButton.disabled = false;
  }
}

function refresh() {
  refreshStatus();
  refreshHistory();
}
function clearHistory() {
  for (const id of ['availability', 'median', 'p95', 'coverage']) element(id).textContent = '—';
  element('coverage-detail').textContent = 'Seconds observed';
  element('history-detail').textContent = 'Loading probe history…';
  updateChart({observed: 0, bins: []});
  showInterruptions([], 0);
}
mode.addEventListener('click', () => {
  demo = !demo;
  const url = new URL(location.href);
  if (demo) url.searchParams.set('demo', '1');
  else url.searchParams.delete('demo');
  history.replaceState(null, '', url);
  mode.textContent = demo ? 'Back to live' : 'View demo';
  showStatus('unknown', 'Checking link', 'Waiting for telemetry');
  clearHistory();
  refresh();
});
for (const button of ranges) {
  button.addEventListener('click', () => {
    const value = Number(button.dataset.hours);
    if (value === selected) return;
    selected = value;
    for (const range of ranges) range.setAttribute('aria-pressed', String(button === range));
    element('range-caption').textContent = 'Last ' + (value === 168 ? '7 days' : value === 1 ? 'hour' : value + ' hours') + ' · UTC';
    clearHistory();
    refreshHistory();
  });
}
refreshButton.addEventListener('click', refresh);
function updateClock() { element('clock').textContent = clock.format(Date.now()) + ' UTC'; }
updateClock();
mode.textContent = demo ? 'Back to live' : 'View demo';
refresh();
setInterval(updateClock, 1000);
setInterval(refresh, 30000);
