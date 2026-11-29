export const HOUR = 3600;
const hoursCache = new Map();

export function hourKey(epoch) {
  const iso = new Date(epoch * 1000).toISOString();
  return './telemetry/hours/' + iso.slice(0, 10).replaceAll('-', '/') + '/' + iso.slice(11, 13) + '.json';
}

async function getJSON(url, signal) {
  const response = await fetch(url, {signal});
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

export async function getStatus(signal) {
  const status = await getJSON('./telemetry/status.json', signal);
  if (status && (status.version !== 1 || !Number.isSafeInteger(status.publishedAt)
    || !Number.isSafeInteger(status.lastSeen) || status.lastSeen > status.publishedAt)) {
    throw new Error('Invalid status document');
  }
  return status;
}

async function getHour(at, now, signal) {
  const cached = hoursCache.get(at);
  if (cached && now - cached.fetched < (now - at < 2 * HOUR ? 15 : 300)) return cached.hour;
  const hour = await getJSON(hourKey(at), signal);
  if (hour && (hour.version !== 1 || hour.at !== at || !Array.isArray(hour.minutes) || hour.minutes.length > 60)) {
    throw new Error('Invalid hour document');
  }
  hoursCache.set(at, {fetched: now, hour});
  return hour;
}

export async function loadHistory(start, end, signal) {
  const samples = new Int32Array(end - start);
  const now = Date.now() / 1000;
  let next = Math.floor(start / HOUR) * HOUR;
  let errors = 0;
  async function readHours() {
    while (next < end && !signal.aborted) {
      const at = next;
      next += HOUR;
      try {
        const hour = await getHour(at, now, signal);
        for (const minute of hour?.minutes || []) {
          if (!Number.isSafeInteger(minute.at) || minute.at % 60 || minute.at < at || minute.at >= at + HOUR ||
            !Array.isArray(minute.samples) || minute.samples.length !== 60) {
            throw new Error('Invalid minute document');
          }
          for (const [second, sample] of minute.samples.entries()) {
            const index = minute.at + second - start;
            if (index >= 0 && index < samples.length && Number.isSafeInteger(sample) && sample >= -1 && sample <= 1_000_000) {
              samples[index] = sample;
            }
          }
        }
      } catch (error) {
        if (signal.aborted) throw error;
        errors++;
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(8, Math.ceil((end - next) / HOUR))}, readHours));
  return {samples, errors};
}

export function demoHistory(start, end) {
  return Int32Array.from({length: end - start}, (_, i) => {
    const at = start + i;
    const within = at % 3600;
    if (within >= 2035 && within < 2121 || at % 1817 === 0) return -1;
    if (at % 11971 < 29) return 0;
    const noise = Math.abs(Math.sin(at * 12.9898) * 43758.5453) % 1;
    const baseline = 37 + 16 * (1 + Math.sin(at / 912)) + 10 * (1 + Math.sin(at / 219));
    const peak = within > 2160 && within < 2370 ? 120 - (within - 2160) / 2 : 0;
    return Math.round((baseline + noise * 21 + peak + (noise > .985 ? 140 * noise : 0)) * 1000);
  });
}

function percentile(sorted, fraction) {
  return sorted.length ? sorted[Math.ceil(sorted.length * fraction) - 1] / 1000 : null;
}

export function summarize(samples, start, binSeconds) {
  const all = [];
  const bins = [];
  const interruptions = [];
  let failed = 0;
  let interruptedAt = null;
  for (let i = 0; i <= samples.length; i++) {
    if (i < samples.length && samples[i] === -1) {
      failed++;
      interruptedAt ??= start + i;
    } else if (interruptedAt !== null) {
      interruptions.push({start: interruptedAt, end: start + i});
      interruptedAt = null;
    }
  }
  for (let offset = 0; offset < samples.length; offset += binSeconds) {
    const successes = [];
    let lost = 0;
    const limit = Math.min(offset + binSeconds, samples.length);
    for (let i = offset; i < limit; i++) {
      const sample = samples[i];
      if (sample > 0) {
        successes.push(sample);
        all.push(sample);
      } else if (sample === -1) {
        lost++;
      }
    }
    successes.sort((a, b) => a - b);
    bins.push({
      at: start + offset, size: limit - offset, lost, missing: limit - offset - successes.length - lost,
      median: percentile(successes, .5), p95: percentile(successes, .95),
    });
  }
  all.sort((a, b) => a - b);
  return {
    bins, interruptions, observed: all.length + failed, successful: all.length,
    median: percentile(all, .5), p95: percentile(all, .95),
  };
}
