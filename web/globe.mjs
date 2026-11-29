// Orthographic globe and two schematic orbits.
const land = [
  [[-168, 66], [-140, 71], [-118, 73], [-98, 70], [-83, 63], [-75, 56], [-60, 54], [-72, 43], [-81, 32], [-81, 24], [-91, 28], [-96, 19], [-83, 9], [-91, 14], [-105, 22], [-118, 32], [-125, 45], [-135, 56], [-155, 59]],
  [[-81, 12], [-70, 12], [-58, 6], [-49, 0], [-35, -6], [-39, -17], [-46, -24], [-52, -31], [-59, -39], [-68, -55], [-75, -52], [-74, -35], [-72, -22], [-77, -11], [-80, -1]],
  [[-58, 61], [-50, 61], [-43, 66], [-33, 72], [-23, 82], [-45, 84], [-65, 80], [-73, 75], [-59, 69]],
  [[-10, 36], [-4, 43], [-10, 45], [0, 51], [12, 54], [8, 59], [19, 71], [34, 69], [55, 73], [81, 74], [105, 77], [135, 71], [170, 66], [179, 61], [153, 58], [143, 47], [131, 38], [122, 31], [112, 20], [105, 12], [99, 5], [98, 18], [83, 23], [77, 8], [72, 19], [64, 25], [58, 22], [50, 13], [44, 15], [37, 30], [31, 32], [29, 40], [18, 40], [12, 46], [5, 42], [-1, 37]],
  [[-17, 15], [-14, 25], [-9, 31], [0, 36], [12, 37], [22, 32], [32, 31], [38, 19], [51, 11], [42, 3], [39, -12], [31, -27], [24, -34], [17, -34], [12, -18], [9, -1], [-3, 4], [-10, 5]],
  [[-11, 50], [-6, 50], [0, 54], [-3, 59], [-7, 57]],
  [[49, -13], [51, -16], [46, -25], [43, -24], [44, -18]],
  [[113, -22], [121, -19], [125, -14], [132, -12], [137, -15], [142, -10], [146, -19], [152, -25], [153, -29], [149, -37], [141, -38], [135, -34], [130, -32], [123, -34], [115, -34]],
  [[165, -46], [168, -43], [174, -40], [173, -35], [178, -37], [177, -41], [173, -43], [169, -47]],
  [[131, 32], [135, 34], [140, 36], [141, 41], [145, 44], [142, 45], [139, 37], [132, 34]],
  [[130, -1], [139, -2], [146, -6], [151, -10], [144, -8], [140, -9], [137, -5], [132, -4]],
];
const rad = Math.PI / 180;
const tilt = 18 * rad;
const revolutionMs = 120_000;
const inside = (x, y, polygon) => polygon.reduce((within, [ax, ay], i) => {
  const [bx, by] = polygon[(i + 1) % polygon.length];
  return ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) !== within;
}, false);
const points = [];
for (let lat = -56; lat <= 83; lat += 2) {
  const step = 2 / Math.max(.24, Math.cos(lat * rad));
  for (let lon = -179; lon < 179; lon += step) {
    if (land.some(polygon => inside(lon, lat, polygon))) points.push([lon, lat]);
  }
}

const grid = [];
for (let lat = -75; lat < 90; lat += 15) {
  grid.push(Array.from({length: 181}, (_, i) => [i * 2 - 180, lat]));
}
for (let lon = -180; lon < 180; lon += 15) {
  grid.push(Array.from({length: 91}, (_, i) => [lon, i * 2 - 90]));
}

export function mountGlobe(canvas) {
  const ctx = canvas.getContext('2d');
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let w = 0, h = 0, scale = 1;
  let angle = 0, previousFrame = 0, frame = 0, visible = false;

  function resize() {
    ({width: w, height: h} = canvas.getBoundingClientRect());
    scale = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = w * scale;
    canvas.height = h * scale;
    draw();
  }

  function draw() {
    if (!w || !h) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const x = w * (w < 600 ? .79 : .745), y = h * .54, r = h * .385;
    for (let i = 1; i <= 120; i++) {
      const sx = ((i * 1327) % 997) / 997 * w;
      const sy = ((i * i * 1951) % 991) / 991 * h;
      ctx.fillStyle = i % 11 === 0 ? '#a2cbda83' : '#6396b144';
      ctx.fillRect(sx, sy, i % 11 === 0 ? 1.5 : 1, 1);
    }
    function project(lon, lat) {
      const a = (lon + 40 + angle) * rad, b = lat * rad;
      return [x + r * Math.cos(b) * Math.sin(a),
        y - r * (Math.cos(tilt) * Math.sin(b) - Math.sin(tilt) * Math.cos(b) * Math.cos(a)),
        Math.sin(tilt) * Math.sin(b) + Math.cos(tilt) * Math.cos(b) * Math.cos(a)];
    }
    function ellipse(rx, ry, rotation, from, to, color, dash = []) {
      ctx.beginPath();
      ctx.ellipse(x, y, rx * r, ry * r, rotation, from, to);
      ctx.strokeStyle = color;
      ctx.setLineDash(dash);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ellipse(1.79, .63, -.36, 0, 2 * Math.PI, '#76e3dd56');
    ellipse(1.53, .57, .48, 0, 2 * Math.PI, '#65aec45b', [4, 5]);
    const glow = ctx.createRadialGradient(x, y, r * .76, x, y, r * 1.35);
    glow.addColorStop(0, '#15b8be29');
    glow.addColorStop(.45, '#35bdc24b');
    glow.addColorStop(1, '#102a3c00');
    ctx.fillStyle = glow;
    ctx.fillRect(x - r * 1.4, y - r * 1.4, r * 2.8, r * 2.8);
    const sphere = ctx.createRadialGradient(x - r * .48, y - r * .49, r * .1, x, y, r * 1.04);
    sphere.addColorStop(0, '#163c4d');
    sphere.addColorStop(.8, '#0a1f2e');
    sphere.addColorStop(1, '#163948');
    ctx.fillStyle = sphere;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#67d5dc8f';
    ctx.stroke();
    function line(coords) {
      ctx.beginPath();
      let visible = false;
      for (const [lon, lat] of coords) {
        const [px, py, z] = project(lon, lat);
        if (z < 0) { visible = false; continue; }
        if (visible) ctx.lineTo(px, py);
        else ctx.moveTo(px, py);
        visible = true;
      }
      ctx.strokeStyle = '#59b8c528';
      ctx.stroke();
    }
    for (const coords of grid) line(coords);
    for (const [lon, lat] of points) {
      const [px, py, z] = project(lon, lat);
      if (z <= 0) continue;
      ctx.fillStyle = 'rgba(112, 235, 231, ' + (.16 + z * .49) + ')';
      ctx.fillRect(px, py, 1.35, 1.35);
    }
    ellipse(1.79, .63, -.36, .02, Math.PI + .05, '#7df9e6af');
    ellipse(1.53, .57, .48, 0, Math.PI, '#82b4e481', [4, 5]);
    const sx = x + r * 1.33, sy = y - r * .76;
    ctx.shadowColor = '#71ffe6';
    ctx.shadowBlur = 13;
    ctx.fillStyle = '#b5fff0';
    ctx.beginPath();
    ctx.arc(sx, sy, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
  }

  function animate(now) {
    const elapsed = now - previousFrame;
    if (elapsed >= 32) {
      angle = (angle + elapsed * 360 / revolutionMs) % 360;
      previousFrame = now;
      draw();
    }
    frame = requestAnimationFrame(animate);
  }

  function updateMotion() {
    cancelAnimationFrame(frame);
    if (visible && !motion.matches && !document.hidden) {
      previousFrame = performance.now();
      frame = requestAnimationFrame(animate);
    }
  }

  new ResizeObserver(resize).observe(canvas);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    updateMotion();
  }).observe(canvas);
  motion.addEventListener('change', updateMotion);
  document.addEventListener('visibilitychange', updateMotion);
}
