import { createController } from './controller.mjs';

// Teaching model only. These parameters are never sent to an ESP. The valve
// motion is latent: the controller sees only pressure, as on the installation.
const config = {
  tripPa: 150000, minPa: 15000, travelMs: 4500, pulseMs: 1200, settleMs: 650,
  stepPct: 20, maxCycleMs: 240000, responsePa: 180, maxIdleManualMs: 0, feedback: false
};
const clamp = (v, max) => Math.max(0, Math.min(max, v));
const approach = (v, target, dt, openMs, closeMs) => v < target
  ? Math.min(target, v + dt / openMs) : Math.max(target, v - dt / closeMs);

// A simulated pressure trace before the browser connects, in Pa. Real histories
// start empty and are never backfilled. The oscillations stand in for disturbances.
function disturbance(seconds) {
  return 960 * Math.sin(seconds / 27) + 580 * Math.sin(seconds / 11)
    + 270 * Math.sin(seconds / 5.2) + 170 * Math.sin(seconds / 2.3)
    + 61 * Math.sin(seconds * 1.65) + 40 * Math.sin(seconds * 2.8);
}

export function createSimulator() {
  const c = createController(config);
  let t, epoch, pa = 100120, volume = 1, incoming = 0, outgoing = 0, sensorOk = true;
  const sample = () => c.tick(t, { pa: Math.round(pa), sensorOk });
  function advance(now) {
    if (t == null) {
      epoch = t = now;
      c.tick(now - 5000, { pa });
      sample();
      c.command(now, 5, 1); // Demo starts filled and vented.
    }
    if (now < t || now - t > 5000) {
      c.command(t, 0);
      incoming = outgoing = 0;
      t = now;
    }
    while (t < now) {
      const dt = Math.min(now - t, 25);
      const { inlet, outlet } = c.state();
      incoming = approach(incoming, inlet / 100, dt, 1128, 2869);
      outgoing = approach(outgoing, outlet / 100, dt, 1127, 2876);
      const flux = (incoming - outgoing) * dt;
      if (volume < 1 || (pa === 0 && flux < 0)) {
        volume = clamp(volume + flux / 9000, 1);
        pa = 0;
      } else {
        const x = (t - epoch) / 1000;
        const ripple = (disturbance(x + dt / 1000) - disturbance(x)) * Math.min(pa / 50000, 1);
        pa = clamp(pa + 11 * flux + ripple - dt * 0.00032, 350000);
      }
      t += dt;
      sample();
    }
  }
  return {
    history(now) {
      return Array.from({ length: 3600 }, (_, i) =>
        [now + (i - 3600) * 1000, Math.round(100120 + disturbance(i - 3600))]);
    },
    tick(now) {
      advance(now);
      return { type: 'state', pa: sensorOk ? Math.round(pa) : null,
        actualInlet: null, actualOutlet: null, ...c.state(),
        tripPa: config.tripPa, minPa: config.minPa, commissioned: true };
    },
    command(now, action, a, b) {
      advance(now);
      return c.command(now, action, a, b);
    },
    scenario(now, name) {
      advance(now);
      if (name === 'sensor' || name === 'restore') {
        sensorOk = name === 'restore';
      } else if (name === 'empty') {
        c.command(now, 5, 0);
        incoming = outgoing = volume = pa = 0;
      } else {
        volume = 1;
        const { targetPa, tolerance } = c.state();
        const k = name === 'high' ? 1 : name === 'low' ? -1 : 0;
        pa = Math.round(targetPa * (1 + k * (tolerance + 3) / 100));
      }
      sample();
    }
  };
}
