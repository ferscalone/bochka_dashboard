import test from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../server/controller.mjs';

// Protocol values from firmware/include/control.h
const [Stop, Settings, SetMode, Valve, Adjust, Confirm, Reset, Release] = [0, 1, 2, 3, 4, 5, 6, 7];
const [Notify, Auto] = [0, 1];
const [Idle, Manual, Pulse, Settling, Fault] = [0, 1, 2, 3, 4];
const [Ok, Invalid, NotReady, Busy, Offline, Tripped, Sensor, Limit, Driver,
  Position, Timeout, NoResponse, Low, BadConfig, ManualTimeout] =
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

function expect(c, fields) {
  const state = c.state();
  for (const [k, v] of Object.entries(fields)) assert.equal(state[k], v, k);
}

function expectFault(c, code) {
  expect(c, { phase: Fault, mode: Notify, ready: false, inlet: 0, outlet: 0, fault: code });
}

function prepared(pa = 100000, config = {}, now = 0) {
  const c = createController(config);
  c.tick(now, { pa });
  assert.equal(c.command(now, Settings, 100000, 5), Ok);
  assert.equal(c.command(now, Confirm, 1), Ok);
  return c;
}

test('invalid installation or setpoint cannot arm regulation', () => {
  for (const config of [{ minPa: 0 }, { travelMs: 0 }, { stepPct: 101 }, { responsePa: -1 },
    { pulseMs: 2147483647 }, { maxCycleMs: 2250 }]) {
    const c = createController(config);
    expectFault(c, BadConfig);
    assert.equal(c.command(0, Reset), BadConfig);
  }
  const c = prepared(100000, { minPa: 18000, tripPa: 132000 });
  for (const [pa, pct] of [[20000, 10], [120000, 10], [2147483647, 10], [100000, 4], [100000, 11]]) {
    assert.equal(c.command(0, Settings, pa, pct), Invalid);
  }
  expect(c, { targetPa: 100000, tolerance: 5 });
  assert.equal(c.command(0, Settings, 110000, 10), Ok);
  expect(c, { targetPa: 110000, tolerance: 10 });
});

test('manual-only commissioning cannot start a cycle or run without its own deadline', () => {
  const config = { manualOnly: true, feedback: false, pulseMs: 0, stepPct: 0, maxCycleMs: 0, settleMs: 0, responsePa: 0 };
  expectFault(createController(config), BadConfig);
  const c = createController({ ...config, maxIdleManualMs: 2500 });
  c.tick(0);
  c.tick(501);
  assert.equal(c.command(501, Confirm, 1), Ok);
  assert.equal(c.command(501, SetMode, Auto), NotReady);
  assert.equal(c.command(501, Adjust), NotReady);
  assert.equal(c.command(501, Valve, 1, 25), Ok);
  c.tick(3001);
  expectFault(c, ManualTimeout);
});

test('zero pressure does not prove fill status or start unattended filling', () => {
  const c = createController();
  assert.equal(c.command(0, Valve, 0, 100), Offline);
  c.tick(0, { pa: 0 });
  assert.equal(c.command(0, Adjust), NotReady);
  assert.equal(c.command(0, Confirm, 1), Ok);
  assert.equal(c.command(0, SetMode, Auto), Low);
  assert.equal(c.command(0, Adjust), Low);
  expect(c, { mode: Notify, phase: Idle, inlet: 0, outlet: 0 });
  assert.equal(c.command(0, Valve, 0, 100), Ok);
  assert.equal(c.command(0, Valve, 1, 37), Ok);
  expect(c, { ready: false, phase: Manual, inlet: 100, outlet: 37 });
  assert.equal(c.command(0, Confirm, 1), Busy);
  assert.equal(c.command(0, Valve, 0, 101), Invalid);
  assert.equal(c.command(0, Valve, 2, 55), Invalid);
  assert.equal(c.command(0, Valve, 0, 0), Ok);
  c.tick(90000, { pa: 0, outlet: 37 });
  expect(c, { phase: Manual, inlet: 0, outlet: 37 });
  assert.equal(c.command(90000, Release), Ok);
  expect(c, { phase: Idle, inlet: 0, outlet: 0 });
});

test('notify stays passive, one-shot corrects even inside the permitted band', () => {
  const c = prepared(90000);
  c.tick(30000, { pa: 98000 });
  expect(c, { phase: Idle, mode: Notify, inlet: 0 });
  assert.equal(c.command(30000, Adjust), Ok);
  expect(c, { phase: Pulse, inlet: 18, outlet: 0 });
  assert.equal(c.command(30000, Settings, 98000, 7), Busy);
  c.tick(30300, { pa: 99000, inlet: 12 });
  expect(c, { phase: Settling, inlet: 0 });
  c.tick(31700, { pa: 100500 });
  c.tick(40000, { pa: 110000 });
  expect(c, { phase: Idle, mode: Notify, outlet: 0 });
  assert.equal(c.command(40000, Adjust), Ok);
  expect(c, { phase: Pulse, outlet: 18 });
  assert.equal(c.command(40001, Release), Ok);
  expect(c, { phase: Idle, mode: Notify, outlet: 0 });
});

test('auto starts at 80% of tolerance, waits for closure and reaches the inner band', () => {
  const c = prepared(96001);
  assert.equal(c.command(0, SetMode, Auto), Ok);
  expect(c, { phase: Idle });
  c.tick(100, { pa: 96000 });
  assert.equal(c.command(101, Release), Ok);
  expect(c, { phase: Pulse, mode: Auto, inlet: 18, outlet: 0 });
  c.tick(950, { pa: 97500, inlet: 18 });
  c.tick(2349, { pa: 98000 });
  expect(c, { phase: Settling, inlet: 0, outlet: 0 });
  c.tick(2350, { pa: 98000 });
  expect(c, { phase: Pulse, inlet: 18, outlet: 0 });
  c.tick(2800, { pa: 99000, inlet: 18 });
  c.tick(4200, { pa: 100700 });
  expect(c, { phase: Idle, mode: Auto, inlet: 0 });
  c.tick(4300, { pa: 104000 });
  expect(c, { phase: Pulse, inlet: 0, outlet: 18 });
  assert.equal(c.command(4300, Valve, 0, 27), Ok);
  expect(c, { mode: Notify, phase: Manual, inlet: 27, outlet: 0 });
});

test('unhealthy inputs close both valves and require an explicit healthy reset', () => {
  for (const [sample, code] of [[{ sensorOk: false }, Sensor], [{ pa: -1 }, Sensor],
    [{ pa: 150000 }, Limit], [{ driverOk: false }, Driver], [{ outlet: -1 }, Position],
    [{ linkOk: false }, Offline], [{ pa: 14999 }, Low]]) {
    const c = prepared(90000);
    assert.equal(c.command(0, SetMode, Auto), Ok);
    c.tick(100, sample);
    expectFault(c, code);
    assert.equal(c.command(101, Stop), Ok);
    expectFault(c, code);
    if (code !== Low) assert.notEqual(c.command(102, Reset), Ok);
    c.tick(1000, { pa: 98000 });
    assert.equal(c.command(1000, Valve, 1, 100), Tripped);
    assert.equal(c.command(1000, Reset), Ok);
    expect(c, { mode: Notify, phase: Idle, ready: false });
  }
});

test('waiting for the gateway at boot is passive, a later manual disconnect trips', () => {
  const c = createController();
  c.tick(0, { linkOk: false });
  expect(c, { phase: Idle, fault: Ok });
  c.tick(1000, {});
  assert.equal(c.command(1000, Valve, 1, 40), Ok);
  c.tick(1001, { linkOk: false });
  expectFault(c, Offline);
});

test('missing motion, stuck open and missing pressure response stop regulation', () => {
  for (const [pa, inlet, code] of [[93000, 0, Position], [89850, 18, NoResponse], [104000, 18, NoResponse]]) {
    const c = prepared(90000);
    c.command(0, Adjust);
    c.tick(500, { pa, inlet });
    expectFault(c, code);
  }
  for (const [inlet, code] of [[0, NoResponse], [4, Position]]) {
    const c = prepared(90000);
    c.command(0, Adjust);
    c.tick(850, { pa: 90100, inlet: 18 });
    c.tick(2250, { pa: 90149, inlet });
    expectFault(c, code);
  }
});

test('cycle and manual deadlines survive millis rollover and repeated commands', () => {
  const t = 0xffffffff - 999;
  const c = prepared(90000, { maxCycleMs: 3000 }, t);
  c.command(t, Adjust);
  c.tick(t + 850, { pa: 91000, inlet: 18 });
  c.tick(1250, { pa: 92000 });
  expect(c, { phase: Pulse });
  c.tick(2000, { pa: 93000, inlet: 18 });
  expectFault(c, Timeout);

  const m = prepared(100000, { maxIdleManualMs: 1000 }, t);
  m.command(t, Valve, 0, 20);
  m.command(t + 900, Valve, 0, 30);
  m.tick(0, { inlet: 30 });
  expectFault(m, ManualTimeout);
});

test('without feedback, closure is timed and cannot be inferred from absent data', () => {
  const c = createController({ feedback: false });
  c.tick(0, { inlet: -1, outlet: -1 });
  assert.equal(c.command(0, Confirm, 1), Busy);
  c.tick(500, { inlet: -1, outlet: -1 });
  assert.equal(c.command(500, Confirm, 1), Ok);
  c.command(600, Valve, 1, 50);
  c.command(700, Stop);
  assert.equal(c.command(701, SetMode, Auto), Busy);
  c.tick(1200, { inlet: -1, outlet: -1 });
  assert.equal(c.command(1200, SetMode, Auto), Ok);
  c.tick(1400, { pa: 0 });
  expectFault(c, Low);
});

test('revoking fill confirmation cancels a pulse and prevents reversal for the full travel time', () => {
  const c = createController({ feedback: false, travelMs: 3000 });
  c.tick(0, { pa: 90000 });
  c.tick(3000, { pa: 90000 });
  assert.equal(c.command(3000, Confirm, 1), Ok);
  assert.equal(c.command(3000, SetMode, Auto), Ok);
  expect(c, { phase: Pulse, inlet: 18, outlet: 0 });
  assert.equal(c.command(3300, Confirm, 0), Ok);
  expect(c, { phase: Idle, mode: Notify, ready: false, inlet: 0, outlet: 0 });
  c.tick(6299, { pa: 110000 });
  assert.equal(c.command(6299, Confirm, 1), Busy);
  assert.equal(c.command(6299, SetMode, Auto), Busy);
  c.tick(6300, { pa: 110000 });
  assert.equal(c.command(6300, Adjust), NotReady);
  assert.equal(c.command(6300, Confirm, 1), Ok);
  assert.equal(c.command(6300, Adjust), Ok);
  expect(c, { phase: Pulse, inlet: 0, outlet: 18 });
});
