const ATM = 101325;
const HOUR = 3600000;
const BLUE = '#2467eb';
const decimal = (n, digits) => n.toFixed(digits).replace('.', ',');
const timeLabel = ms => new Date(ms).toTimeString().slice(0, 8);

// Keep a steady scale around the setpoint, expanding it when the visible
// measurements require more room. Always include excursions, including zero.
function verticalScale(target, tolerance, points) {
  const radius = target * tolerance / 100;
  const center = Math.round(target * 1000) / 1000;
  const unit = radius >= 0.04 ? 0.01 : 0.001;
  let step = Math.max(unit, Math.ceil(radius * 0.75 / unit - 1e-8) * unit);
  let base = center - 2 * step;
  let low = target - radius, high = target + radius;
  for (const [, pa] of points) {
    if (pa === null) continue;
    low = Math.min(low, pa / ATM);
    high = Math.max(high, pa / ATM);
  }
  if (low < base + step * 0.15 || high > base + step * 3.85) {
    const pad = (high - low) * 0.08;
    const unit = 10 ** Math.floor(Math.log10((high - low) / 4));
    base = Math.floor((low - pad) / unit) * unit;
    if (low >= 0) base = Math.max(0, base);
    step = Math.ceil((high + pad - base) / (4 * unit)) * unit;
  }
  const ticks = Array.from({ length: 5 }, (_, i) => base + i * step);
  const digits = ticks.some(v => Math.abs(v * 100 - Math.round(v * 100)) > 1e-6) ? 3 : 2;
  return { ticks, radius, labels: ticks.map(v => decimal(v, digits)) };
}

export function createChart() {
  const canvas = document.querySelector('#graph');
  const ctx = canvas.getContext('2d');
  const tooltip = document.querySelector('#tooltip');
  const buttons = document.querySelectorAll('.periods [data-seconds]');
  let windowMs = 300000, history = [], now = 0, current = null, pointer = null, frame;
  let target = 1, tolerance = 5;
  tooltip.style.pointerEvents = 'none';

  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function draw() {
    frame = null;
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const dpi = window.devicePixelRatio || 1;
    const w = Math.round(width * dpi), h = Math.round(height * dpi);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!now) return;
    ctx.font = '500 11.5px Inter, sans-serif';
    ctx.textBaseline = 'middle';
    const since = now - windowMs;
    const points = history.filter(([ms]) => ms >= since && ms < now);
    points.push([now, current?.pa ?? null]);
    const { ticks, labels, radius } = verticalScale(target, tolerance, points);
    const left = Math.ceil(Math.max(...labels.map(s => ctx.measureText(s).width))) + 12;
    const right = width - 8, top = 10, bottom = height - 27;
    const x = t => left + (t - since) / windowMs * (right - left);
    const y = v => bottom - (v - ticks[0]) / (ticks[4] - ticks[0]) * (bottom - top);
    const line = (x1, y1, x2, y2, color, dash = []) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };
    const marker = (px, py) => {
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(px, py, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = BLUE;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
    };

    ctx.fillStyle = '#718198';
    ctx.textAlign = 'right';
    ticks.forEach((v, i) => {
      line(left, y(v), right, y(v), '#e6ecf3');
      ctx.fillText(labels[i], left - 12, y(v));
    });
    ctx.textAlign = 'center';
    const divisions = width < 360 ? 3 : windowMs === HOUR ? 6 : 5;
    const interval = Math.ceil(windowMs / divisions / 60000) * 60000;
    for (let t = Math.ceil(since / interval) * interval; t <= now; t += interval) {
      const label = timeLabel(t).slice(0, 5);
      const half = ctx.measureText(label).width / 2;
      ctx.fillText(label, Math.min(x(t), width - half - 1), bottom + 19);
    }
    if (current) {
      const upper = y(target + radius), lower = y(target - radius);
      ctx.fillStyle = 'rgba(16, 168, 135, 0.075)';
      ctx.fillRect(left, upper, right - left, lower - upper);
      for (const pos of [upper, lower]) line(left, pos, right, pos, '#98d8c6', [4, 4]);
      line(left, y(target), right, y(target), '#10a887', [7, 5]);
    }

    const fill = ctx.createLinearGradient(0, top, 0, bottom);
    fill.addColorStop(0, 'rgba(36, 103, 235, .23)');
    fill.addColorStop(1, 'rgba(36, 103, 235, .01)');
    ctx.save();
    ctx.setLineDash([]);
    ctx.strokeStyle = BLUE;
    ctx.fillStyle = fill;
    ctx.lineWidth = 2.4;
    ctx.lineCap = ctx.lineJoin = 'round';
    // Break the trace at invalid samples and network outages.
    let first, last;
    function finish() {
      if (!first) return;
      ctx.stroke();
      ctx.lineTo(x(last[0]), bottom);
      ctx.lineTo(x(first[0]), bottom);
      ctx.closePath();
      ctx.fill();
      first = last = null;
    }
    for (const p of points) {
      if (p[1] === null || (last && p[0] - last[0] > 2500)) finish();
      if (p[1] === null) continue;
      if (!first) {
        first = p;
        ctx.beginPath();
        ctx.moveTo(x(p[0]), y(p[1] / ATM));
      }
      ctx.lineTo(x(p[0]), y(p[1] / ATM));
      last = p;
    }
    finish();
    ctx.restore();
    if (current?.pa != null) marker(right, y(current.pa / ATM));

    tooltip.hidden = pointer === null || pointer < left || pointer > right + 6;
    if (tooltip.hidden) return;
    const time = Math.min(now, since + windowMs * (pointer - left) / (right - left));
    const [ts, pa] = points.reduce((a, b) => Math.abs(b[0] - time) < Math.abs(a[0] - time) ? b : a);
    const missing = Math.abs(ts - time) > 1500 || pa === null;
    const px = x(missing ? time : ts), py = missing ? (top + bottom) / 2 : y(pa / ATM);
    line(px, top, px, bottom, '#99a9c2', [3, 3]);
    if (!missing) marker(px, py);
    tooltip.textContent = timeLabel(missing ? time : ts) + ' · ' + (missing ? 'Нет данных' : decimal(pa / ATM, 3) + ' атм');
    const tw = tooltip.offsetWidth, th = tooltip.offsetHeight;
    tooltip.style.left = Math.max(0, px + tw + 12 < width ? px + 12 : px - tw - 12) + 'px';
    tooltip.style.top = (py > th + 12 ? py - th - 10 : py + 10) + 'px';
  }

  buttons.forEach(button => button.addEventListener('click', () => {
    windowMs = Number(button.dataset.seconds) * 1000;
    buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    pointer = null;
    schedule();
  }));
  canvas.addEventListener('pointermove', e => { pointer = e.offsetX; schedule(); });
  canvas.addEventListener('pointerleave', () => { pointer = null; schedule(); });
  new ResizeObserver(schedule).observe(canvas);
  window.addEventListener('resize', schedule);
  document.fonts.ready.then(schedule);

  return {
    reset(rows) {
      history = rows.slice(-3600);
      now = history.at(-1)?.[0] ?? 0;
      current = pointer = null;
      tooltip.hidden = true;
      schedule();
    },
    update(serverTime, state) {
      if (serverTime < now) history = [];
      now = serverTime;
      current = state;
      if (state) {
        target = state.targetPa / ATM;
        tolerance = state.tolerance;
      }
      const last = history.at(-1), pa = state?.pa ?? null;
      if (!last || now - last[0] >= 1000 || (last[1] === null) !== (pa === null)) {
        history.push([now, pa]);
        while (history[0][0] < now - HOUR) history.shift();
      }
      schedule();
    },
  };
}
