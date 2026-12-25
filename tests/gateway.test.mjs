import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { startGateway } from '../server/gateway.mjs';

const real = {
  MODE: 'real', SCADA_ORIGIN: 'https://scada.example.org',
  PROXY_SECRET: 'p'.repeat(32), DEVICE_TOKEN: 'e'.repeat(32),
};
const operator = {
  Origin: real.SCADA_ORIGIN, 'X-Proxy-Secret': real.PROXY_SECRET,
  'X-Scada-Role': 'operator', 'X-Scada-User': 'test.user',
};
const bearer = { Authorization: 'Bearer ' + real.DEVICE_TOKEN };
const sample = {
  type: 'state', pa: 101325, targetPa: 101325, tolerance: 5, ready: true,
  inlet: 0, outlet: 0, actualInlet: null, actualOutlet: null, phase: 0, mode: 0,
  fault: 0, commissioned: true, minPa: 15000, tripPa: 150000,
};

async function fixture(t, env = real) {
  const gateway = await startGateway({ port: 0, env });
  t.after(() => gateway.close());
  const origin = 'http://127.0.0.1:' + gateway.server.address().port;

  async function connect(path = '/ws', headers = operator) {
    const ws = new WebSocket(origin.replace('http:', 'ws:') + path, { headers });
    const queue = [];
    ws.on('message', data => queue.push(JSON.parse(data)));
    await once(ws, 'open');
    let serial = 0;
    const send = msg => ws.send(JSON.stringify(msg));
    async function take(type, predicate = () => true) {
      const deadline = AbortSignal.timeout(2500);
      for (;;) {
        const index = queue.findIndex(msg => msg.type === type && predicate(msg));
        if (index >= 0) return queue.splice(index, 1)[0];
        await once(ws, 'message', { signal: deadline });
      }
    }
    async function request(type, payload = {}) {
      const id = ++serial;
      send({ type, id, ...payload });
      return take('result', msg => msg.id === id);
    }
    return { ws, send, take, request };
  }
  async function device() {
    const esp = await connect('/device', bearer);
    await esp.take('heartbeat');
    esp.send(sample);
    return esp;
  }
  return { origin, connect, device };
}

test('real mode refuses missing secrets, public bind, shared tokens and invalid origin', async () => {
  for (const env of [{ MODE: 'real' }, { ...real, HOST: '0.0.0.0' },
    { ...real, DEVICE_TOKEN: real.PROXY_SECRET }, { ...real, SCADA_ORIGIN: 'http://example.org' }]) {
    await assert.rejects(startGateway({ port: 0, env }));
  }
});

test('container accepts loopback browser names and still checks Host, Origin and proxy credentials', async t => {
  const docker = { HOST: '0.0.0.0', BOCHKA_CONTAINER: '1' };
  const sim = await fixture(t, docker);
  for (const host of ['127.0.0.1:7000', 'localhost:7000']) {
    const tab = await sim.connect('/ws', { Host: host, Origin: 'http://' + host });
    assert.equal((await tab.take('hello')).sim, true);
  }
  await assert.rejects(sim.connect('/ws', { Host: 'other.example', Origin: 'http://other.example' }), /403/);
  await assert.rejects(sim.connect('/ws', { Host: 'localhost:7000', Origin: 'http://other.example' }), /403/);
  const scada = await fixture(t, { ...docker, ...real });
  assert.equal((await fetch(scada.origin)).status, 403);
  const tab = await scada.connect();
  assert.equal((await tab.take('hello')).sim, false);
  assert.equal((await tab.take('state')).online, false);
});

test('device and browser authentication are separate, role and Origin are checked', async t => {
  const { connect, origin, device } = await fixture(t);
  assert.equal((await fetch(origin)).status, 403);
  const index = await fetch(origin, { headers: operator });
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-security-policy'), /wss:\/\/scada\.example\.org/);
  assert.equal((await fetch(origin + '/server/gateway.mjs', { headers: operator })).status, 404);
  await assert.rejects(connect('/device', operator), /403/);
  await assert.rejects(connect('/device', { Authorization: 'Bearer bad' }), /403/);
  await assert.rejects(connect('/ws', { ...operator, Origin: 'https://different.example.org' }), /403/);
  await assert.rejects(connect('/ws', { ...operator, 'X-Proxy-Secret': 'bad' }), /403/);
  await assert.rejects(connect('/ws', { ...operator, 'X-Scada-Role': 'admin' }), /403/);
  await device();
  await assert.rejects(connect('/device', bearer), /403/);
  const viewer = await connect('/ws', { ...operator, 'X-Scada-Role': 'viewer' });
  assert.equal((await viewer.take('hello')).role, 'viewer');
  await viewer.take('state', s => s.online);
  assert.equal((await viewer.request('claim')).ok, false);
  assert.equal((await viewer.request('command', { action: 0, a: 0, b: 0 })).ok, false);
});

test('same account in two tabs cannot bypass exclusivity or the release barrier', async t => {
  const { connect, device } = await fixture(t);
  const esp = await device();
  const a = await connect(), b = await connect();
  await a.take('state', s => s.online);
  assert.equal((await a.request('claim')).ok, true);
  assert.equal((await b.request('claim')).ok, false);
  assert.equal((await b.request('command', { action: 3, a: 0, b: 100 })).ok, false);
  assert.equal((await a.request('scenario', { scenario: 'empty' })).ok, false);
  for (const bad of [101, -5, '20', 0.1]) {
    assert.equal((await a.request('command', { action: 3, a: 0, b: bad })).ok, false);
  }
  const outcome = a.request('command', { action: 3, a: 0, b: 37 });
  const cmd = await esp.take('command');
  assert.deepEqual(cmd, { type: 'command', id: 1, action: 3, a: 0, b: 37 });
  esp.send({ type: 'ack', id: cmd.id, error: 0 });
  assert.equal((await outcome).ok, true);
  a.ws.terminate();
  const release = await esp.take('command');
  assert.equal(release.action, 7);
  assert.equal((await b.request('claim')).ok, false);
  esp.send({ type: 'ack', id: release.id, error: 0 });
  await b.take('event', e => e.text.includes('освобождено'));
  assert.equal((await b.request('claim')).ok, true);
  const failed = b.request('command', { action: 2, a: 1, b: 0 });
  esp.send({ type: 'ack', id: (await esp.take('command')).id, error: 2 });
  assert.equal((await failed).ok, false);
});

test('unacknowledged command closes the link, drops ownership and is never replayed', async t => {
  const { connect, device } = await fixture(t);
  const esp = await device();
  const tab = await connect();
  await tab.take('state', s => s.online);
  assert.equal((await tab.request('claim')).ok, true);
  const outcome = tab.request('command', { action: 3, a: 1, b: 65 });
  await esp.take('command');
  assert.equal((await outcome).ok, false);
  const down = await tab.take('state', s => !s.online && !s.owner);
  assert.equal(down.state, null);
  await device();
  await tab.take('state', s => s.online && !s.mine);
  assert.equal((await tab.request('command', { action: 3, a: 1, b: 65 })).ok, false);
});

test('a late or mismatched ACK cannot transfer a lock to the next operator', async t => {
  const { connect, device } = await fixture(t);
  const esp = await device();
  const a = await connect(), b = await connect();
  await a.take('state', s => s.online);
  assert.equal((await a.request('claim')).ok, true);
  a.send({ type: 'command', id: 2, action: 3, a: 1, b: 33 });
  assert.equal((await esp.take('command')).action, 3);
  a.ws.terminate();
  const release = await esp.take('command');
  assert.equal(release.action, 7);
  // The earlier valve command has not yet been acknowledged.
  esp.send({ type: 'ack', id: release.id, error: 0 });
  await b.take('event', e => e.level === 'error');
  assert.equal((await b.request('claim')).ok, false);
});

test('uncommissioned ESP reports data without allowing a claim', async t => {
  const { connect } = await fixture(t);
  const esp = await connect('/device', bearer);
  esp.send({ ...sample, pa: null, commissioned: false, tripPa: 0, minPa: 0, fault: 13, phase: 4 });
  const tab = await connect();
  const live = await tab.take('state', s => s.online);
  assert.equal(live.state.pa, null);
  assert.equal((await tab.request('claim')).ok, false);
  esp.send({ ...sample, pa: 'invalid' });
  const offline = await tab.take('state', s => !s.online);
  assert.equal(offline.state, null);
});

test('simulation rejects a real device and rejects commands from another browser', async t => {
  const { connect, origin } = await fixture(t, {});
  await assert.rejects(connect('/device', bearer), /403/);
  await assert.rejects(connect('/ws', operator), /403/);
  const a = await connect('/ws', { Origin: origin });
  const b = await connect('/ws', { Origin: origin });
  const hello = await a.take('hello');
  assert.equal(hello.sim, true);
  assert.ok(hello.history.length > 0);
  const claim = await Promise.all([a.request('claim'), b.request('claim')]);
  assert.equal(claim.filter(x => x.ok).length, 1);
  const [owner, other] = claim[0].ok ? [a, b] : [b, a];
  assert.equal((await other.request('scenario', { scenario: 'empty' })).ok, false);
  assert.equal((await owner.request('scenario', { scenario: 'low' })).ok, true);
  assert.equal((await owner.request('release')).ok, true);
  assert.equal((await other.request('claim')).ok, true);
});

test('release preserves automatic mode, but cancels manual openings in the simulator', async t => {
  const { connect, origin } = await fixture(t, {});
  const tab = await connect('/ws', { Origin: origin });
  await tab.take('state', s => !s.owner);
  assert.equal((await tab.request('claim')).ok, true);
  assert.equal((await tab.request('command', { action: 2, a: 1, b: 0 })).ok, true);
  assert.equal((await tab.request('release')).ok, true);
  await tab.take('state', s => !s.owner && s.state.mode === 1);
  assert.equal((await tab.request('claim')).ok, true);
  assert.equal((await tab.request('command', { action: 3, a: 0, b: 27 })).ok, true);
  await tab.take('state', s => s.mine && s.state.mode === 0 && s.state.inlet === 27);
  assert.equal((await tab.request('release')).ok, true);
  await tab.take('state', s => !s.owner && s.state.mode === 0 && s.state.inlet === 0);
});
