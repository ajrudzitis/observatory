const color = {
  grid: '#263648', text: '#9eafc6', line: '#6be7e2', fail: '#ff876d', gap: '#60758d',
};
const axisTime = new Intl.DateTimeFormat('en-GB', {hour: '2-digit', minute: '2-digit', timeZone: 'UTC'});
const axisDate = new Intl.DateTimeFormat('en-GB', {month: 'short', day: 'numeric', timeZone: 'UTC'});
const detailTime = new Intl.DateTimeFormat('en-GB', {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC'});

export function mountChart(canvas, tooltip) {
  let summary, geometry, cursor = null;
  let showingEmpty = true;
  function draw() {
    const {width, height} = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    const left = 43, right = width - 13, top = 22, bottom = height - 50;
    const strip = bottom + 8;
    const bins = summary?.bins || [];
    const values = bins.flatMap(bin => bin.median === null ? [] : [bin.median]);
    const peak = Math.max(40, ...values);
    const step = peak < 100 ? 20 : peak < 320 ? 50 : 100;
    const max = Math.ceil(peak * 1.08 / step) * step;
    const count = Math.max(1, bins.length);
    const cell = (right - left) / count;
    geometry = {left, right, cell, width};
    const y = ms => bottom - (bottom - top) * ms / max;

    ctx.font = '12px ui-monospace, monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const ms = max * i / 4;
      const py = y(ms);
      ctx.strokeStyle = color.grid;
      ctx.beginPath();
      ctx.moveTo(left, py + .5);
      ctx.lineTo(right, py + .5);
      ctx.stroke();
      ctx.fillStyle = color.text;
      ctx.fillText(String(Number(ms.toFixed(1))), left - 7, py);
    }
    ctx.fillStyle = color.text;
    ctx.fillText('ms', left - 7, top - 13);
    if (!bins.length) return;

    for (const [i, bin] of bins.entries()) {
      const x = left + i * cell;
      if (bin.missing) {
        ctx.fillStyle = color.gap;
        ctx.globalAlpha = .3 + .45 * bin.missing / bin.size;
        ctx.fillRect(x, strip, cell, 6);
      }
      if (bin.lost) {
        ctx.fillStyle = color.fail;
        ctx.globalAlpha = .25 + .75 * bin.lost / bin.size;
        ctx.fillRect(x, strip, cell, 6);
      }
    }
    ctx.globalAlpha = 1;

    ctx.lineWidth = 1.7;
    ctx.strokeStyle = color.line;
    ctx.fillStyle = color.line;
    ctx.beginPath();
    let connected = false;
    for (const [i, bin] of bins.entries()) {
      if (bin.median === null) {
        connected = false;
        continue;
      }
      const x = left + (i + .5) * cell;
      if (connected) ctx.lineTo(x, y(bin.median));
      else ctx.moveTo(x, y(bin.median));
      connected = true;
    }
    ctx.stroke();
    for (const [i, bin] of bins.entries()) {
      if (bin.median !== null && bins[i - 1]?.median == null && bins[i + 1]?.median == null) {
        ctx.fillRect(left + (i + .5) * cell - 1, y(bin.median) - 1, 3, 3);
      }
    }

    const end = bins.at(-1).at + bins.at(-1).size, duration = end - bins[0].at;
    const formatter = duration > 86400 ? axisDate : axisTime;
    const labels = width < 550 ? 3 : 6;
    for (let i = 0; i <= labels; i++) {
      ctx.textAlign = i === 0 ? 'left' : i === labels ? 'right' : 'center';
      ctx.fillStyle = color.text;
      ctx.fillText(formatter.format((bins[0].at + duration * i / labels) * 1000), left + (right - left) * i / labels, height - 13);
    }
    if (showingEmpty) {
      ctx.font = '14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No probe samples in this window', (left + right) / 2, (top + bottom) / 2);
    }
    if (cursor !== null) {
      const x = left + (cursor + .5) * cell;
      ctx.strokeStyle = '#a0b7ce';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, strip + 7);
      ctx.stroke();
    }
  }

  function clear() {
    cursor = null;
    tooltip.hidden = true;
    canvas.setAttribute('aria-label', 'Latency and probe results by time');
    draw();
  }
  function inspect(index) {
    if (!geometry || !summary?.bins.length) return;
    cursor = Math.max(0, Math.min(summary.bins.length - 1, index));
    const bin = summary.bins[cursor];
    const period = detailTime.format(bin.at * 1000) + ' UTC';
    const latency = bin.median === null ? 'No successful probes' : bin.median.toFixed(1) + ' ms median';
    const outcomes = bin.lost + ' failed · ' + bin.missing + ' missing';
    tooltip.textContent = period + '\n' + latency + '\n' + outcomes;
    tooltip.hidden = false;
    const x = geometry.left + (cursor + .5) * geometry.cell;
    const offset = Math.min(x + 12, geometry.width - tooltip.offsetWidth - 5);
    tooltip.style.left = Math.max(0, offset) + 'px';
    canvas.setAttribute('aria-label', [period, latency, outcomes].join('. '));
    draw();
  }
  function inspectPointer(event) {
    if (!geometry) return;
    const index = Math.floor((event.clientX - canvas.getBoundingClientRect().left - geometry.left) / geometry.cell);
    if (cursor !== index) inspect(index);
  }
  canvas.addEventListener('pointermove', inspectPointer);
  canvas.addEventListener('pointerdown', inspectPointer);
  canvas.addEventListener('pointerleave', clear);
  canvas.addEventListener('blur', clear);
  canvas.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Escape') return clear();
    if (event.key === 'Home') return inspect(0);
    if (event.key === 'End') return inspect((summary?.bins.length || 1) - 1);
    inspect(cursor === null ? 0 : cursor + (event.key === 'ArrowLeft' ? -1 : 1));
  });
  new ResizeObserver(draw).observe(canvas);
  return data => {
    summary = data;
    showingEmpty = data.observed === 0;
    clear();
  };
}
