import { readFileSync } from 'node:fs';

const compiled = new WebAssembly.Module(readFileSync(new URL('./controller.wasm', import.meta.url)));
// Numeric fixtures for unit tests. The ESP never reads these values.
const fixtures = {
  tripPa: 150000, minPa: 15000, travelMs: 500, pulseMs: 850, settleMs: 900,
  stepPct: 18, maxCycleMs: 60000, responsePa: 150, maxIdleManualMs: 0, feedback: true, manualOnly: false
};

export function createController(overrides = {}) {
  const { init, tick, command, get } = new WebAssembly.Instance(compiled).exports;
  const settings = { ...fixtures, ...overrides };
  init(...Object.keys(fixtures).map(k => Number(settings[k])));
  return {
    tick(now, { pa = 101325, inlet = 0, outlet = 0, sensorOk = true, linkOk = true, driverOk = true } = {}) {
      tick(now, pa, inlet, outlet, sensorOk, linkOk, driverOk);
    },
    command(now, action, a = 0, b = 0) { return command(now, action, a, b); },
    state() {
      return { targetPa: get(0), tolerance: get(1), inlet: get(2), outlet: get(3),
        ready: !!get(4), mode: get(5), phase: get(6), fault: get(7) };
    }
  };
}
