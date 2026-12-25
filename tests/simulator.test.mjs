import test from 'node:test';
import assert from 'node:assert/strict';
import { createSimulator } from '../server/simulator.mjs';
import { paintPlant } from '../public/plant.js';
import { readFileSync } from 'node:fs';

test('panel and schematic have unique IDs, including the tolerance value', () => {
  const mock = {};
  paintPlant(mock);
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const ids = [...(html + mock.innerHTML).matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert(ids.includes('band'));
});

test('12 simulated hours at 1 atm ±5%, including the night-time loss', () => {
  const sim = createSimulator();
  const start = Date.UTC(2026, 11, 25, 18);
  sim.tick(start);
  assert.equal(sim.command(start, 2, 1, 0), 0);
  assert.equal(sim.command(start, 7), 0);
  let largestError = 0, corrections = 0;
  for (let ms = 1000; ms <= 12 * 3600000; ms += 1000) {
    const s = sim.tick(start + ms);
    assert.equal(s.fault, 0);
    assert.equal(s.mode, 1);
    assert.equal(s.actualInlet, null);
    assert.equal(s.actualOutlet, null);
    assert(!(s.inlet && s.outlet));
    if (s.inlet) corrections++;
    largestError = Math.max(largestError, Math.abs(s.pa - s.targetPa));
  }
  assert(corrections > 0);
  assert(largestError <= 0.05 * 101325);
});

test('notifications leave outputs at zero until a one-shot pressure correction', () => {
  for (const [scenario, valve] of [['low','inlet'],['high','outlet']]) {
    const sim = createSimulator();
    sim.scenario(0, scenario);
    for (let t = 0; t <= 5000; t += 250) {
      const s = sim.tick(t);
      assert.equal(s.inlet + s.outlet, 0);
    }
    assert.equal(sim.command(5000, 4), 0);
    assert(sim.tick(5000)[valve] > 0);
    for (let t = 5250; t < 60500; t += 250) assert.equal(sim.tick(t).fault, 0);
    const s = sim.tick(60500);
    assert.equal(s.phase, 0);
    assert.equal(s.mode, 0);
    assert(Math.abs(s.pa - s.targetPa) <= s.targetPa * 0.05);
  }
});

test('loss of sensor is latched, reset does not arm auto, zero is never auto-filled', () => {
  const sim = createSimulator();
  sim.scenario(0, 'low');
  assert.equal(sim.command(0, 2, 1), 0);
  sim.scenario(500, 'sensor');
  const alarm = sim.tick(500);
  assert.equal(alarm.fault, 6);
  assert.equal(alarm.pa, null);
  assert.equal(alarm.inlet + alarm.outlet, 0);
  assert.notEqual(sim.command(500, 6), 0);
  sim.scenario(1000, 'restore');
  assert.equal(sim.tick(6000).fault, 6);
  assert.equal(sim.command(6000, 6), 0);
  assert.equal(sim.tick(6000).mode, 0);
  assert.equal(sim.tick(6000).ready, false);
  sim.scenario(6000, 'empty');
  assert.notEqual(sim.command(6000, 2, 1), 0);
  assert.equal(sim.command(6000, 5, 1), 0);
  assert.notEqual(sim.command(6000, 4), 0);
  assert.equal(sim.tick(6100).inlet, 0);
  assert.equal(sim.command(6100, 3, 0, 42), 0);
  assert.equal(sim.tick(6200).inlet, 42);
});
