import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';

// Keep in sync with tank::Action and tank::Error in firmware/include/control.h.
const STOP = 0, RELEASE = 7;
const errors = [
  '', 'Недопустимые параметры', 'Проверьте заполнение и давление', 'Регулятор занят',
  'Нет связи с контроллером', 'Сначала устраните аварию', 'Сбой датчика давления',
  'Превышено предельное давление', 'Сбой привода', 'Положение клапана не подтверждено',
  'Истекло время регулирования', 'Давление не реагирует на клапан',
  'Давление ниже рабочего минимума', 'Установка не настроена', 'Истекло время ручного открытия',
];
const scenarios = {
  normal: 'Норма', low: 'Низкое давление', high: 'Высокое давление',
  empty: 'Пустая ёмкость', sensor: 'Сбой датчика', restore: 'Восстановление датчика',
};
const assets = new Map([
  ['/plant.js', 'text/javascript; charset=utf-8'], ['/chart.js', 'text/javascript; charset=utf-8'],
  ['/index.html', 'text/html; charset=utf-8'], ['/style.css', 'text/css; charset=utf-8'],
  ['/app.js', 'text/javascript; charset=utf-8'], ['/icons.svg', 'image/svg+xml'],
]);

const integer = (x, min, max) => Number.isInteger(x) && x >= min && x <= max;
const percent = x => integer(x, 0, 100);
const validKey = key => typeof key === 'string' && /^[A-Za-z0-9._~-]{32,128}$/.test(key);
const matches = (x, y) => typeof x === 'string' && Buffer.byteLength(x) === Buffer.byteLength(y)
  && timingSafeEqual(Buffer.from(x), Buffer.from(y));

function validCommand({ action, a, b }) {
  switch (action) {
    case 1: return integer(a, 1, 2147483647) && integer(b, 5, 10);
    case 2: case 5: return integer(a, 0, 1) && b === 0;
    case 3: return integer(a, 0, 1) && percent(b);
    case STOP: case 4: case 6: return a === 0 && b === 0;
    default: return false; // Release can only be issued by the gateway.
  }
}

function validState(s) {
  return s?.type === 'state' && (s.pa === null || integer(s.pa, -2147483648, 2147483647))
    && percent(s.inlet) && percent(s.outlet)
    && (s.actualInlet === null || percent(s.actualInlet))
    && (s.actualOutlet === null || percent(s.actualOutlet))
    && integer(s.targetPa, 1, 2147483647) && integer(s.tolerance, 5, 10)
    && integer(s.tripPa, 0, 2147483647) && integer(s.minPa, 0, 2147483647)
    && typeof s.ready === 'boolean' && typeof s.commissioned === 'boolean'
    && (s.manualOnly === undefined || typeof s.manualOnly === 'boolean')
    && integer(s.mode, 0, 1) && integer(s.phase, 0, 4) && integer(s.fault, 0, errors.length - 1);
}

function commandText(action, a, b) {
  switch (action) {
    case STOP: return 'Остановить регулирование и закрыть клапаны';
    case 1: return 'Уставка ' + (a / 101325).toFixed(3).replace('.', ',') + ' атм, допуск ±' + b + '%';
    case 2: return a ? 'Автоматическое регулирование' : 'Только уведомления';
    case 3: return (a ? 'Слив' : 'Впуск') + ' · ' + b + '%';
    case 4: return 'Разовая регулировка';
    case 5: return a ? 'Заполнение подтверждено' : 'Подтверждение заполнения снято';
    case 6: return 'Сброс аварии';
    case RELEASE: return 'Управление освобождено';
  }
}

function accessPolicy(env, host, sim) {
  const { SCADA_ORIGIN: origin, PROXY_SECRET: secret, DEVICE_TOKEN: token } = env;
  const proxy = !sim || secret !== undefined;
  // The image listens on its bridge interface. Compose publishes it only to
  // 127.0.0.1 on the host. The same browser and device permissions apply.
  const container = env.BOCHKA_CONTAINER === '1' && host === '0.0.0.0';
  const local = container || ['127.0.0.1', '::1', 'localhost'].includes(host);
  if (proxy && (!local || !validKey(secret) || !origin?.startsWith('https://'))) {
    throw new Error('Для SCADA нужны локальный HOST, PROXY_SECRET и SCADA_ORIGIN с HTTPS');
  }
  if (!sim && (!validKey(token) || token === secret)) throw new Error('Задайте отдельный DEVICE_TOKEN');
  if ((!local && !origin) || (origin !== undefined &&
      (!/^https?:\/\//.test(origin) || new URL(origin).origin !== origin))) {
    throw new Error('Задайте SCADA_ORIGIN в виде http(s)://имя[:порт] без пути');
  }
  const publicHost = origin && new URL(origin).host;
  return {
    proxy,
    wsOrigin: origin?.replace(/^http/, 'ws'),
    device: req => !sim && !req.headers.origin && matches(req.headers.authorization, 'Bearer ' + token),
    browser(req, upgrade) {
      const headers = req.headers;
      const hostName = headers.host;
      if (!hostName) return;
      // For a direct local demo reject arbitrary Host values (including DNS rebinding).
      if (hostName !== publicHost && !/^(?:localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?$/.test(hostName)) return;
      const expected = origin || 'http://' + hostName;
      if (upgrade && headers.origin !== expected) return;
      if (!proxy) return { role: 'operator' };
      const user = headers['x-scada-user'], role = headers['x-scada-role'];
      if (!matches(headers['x-proxy-secret'], secret) || !['viewer', 'operator'].includes(role)
        || !user || !/^[a-zA-Z0-9_.@-]{1,64}$/.test(user)) return;
      return { user, role };
    },
  };
}

async function serve(req, res, policy) {
  if (!policy.browser(req, false)) return res.writeHead(403).end();
  if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
  let name = req.url.split('?')[0];
  if (name === '/') name = '/index.html';
  const font = name.match(/^\/fonts\/[\w.-]+\.(woff2?|otf|ttf)$/);
  const mime = assets.get(name) || (font && 'font/' + font[1]);
  if (!mime) return res.writeHead(404).end();
  try {
    const data = await readFile(new URL('../public' + name, import.meta.url));
    const wsOrigin = policy.wsOrigin ?? 'ws://' + req.headers.host;
    res.writeHead(200, {
      'Content-Type': mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'; object-src 'none'; base-uri 'none'; connect-src 'self' " + wsOrigin,
    }).end(data);
  } catch {
    res.writeHead(404).end();
  }
}

function send(ws, data) {
  if (ws?.readyState !== WebSocket.OPEN) return;
  if (ws.bufferedAmount > 256 * 1024) return ws.terminate();
  ws.send(JSON.stringify(data));
}

export async function startGateway({ env = process.env, port = Number(env.PORT ?? 7000),
  host = env.HOST ?? '127.0.0.1' } = {}) {
  const mode = env.MODE ?? 'sim';
  if (!['sim', 'real'].includes(mode)) throw new Error('MODE должен быть sim или real');
  const sim = mode === 'sim';
  const policy = accessPolicy(env, host, sim);
  const model = sim && (await import('./simulator.mjs')).createSimulator();
  const server = createServer((req, res) => serve(req, res, policy));
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  const clients = new Set(), pending = new Map(), events = [], history = [];
  let device, state = null, owner = null, nextClient = 0, nextCommand = 0;
  let lastState = 0, closing = false;

  function audit(ws, data) {
    if (policy.proxy) console.log(JSON.stringify({ time: Date.now(), user: ws.user, ...data }));
  }

  function note(text, level = 'info') {
    const event = { time: Date.now(), level, text };
    events.push(event);
    if (events.length > 100) events.shift();
    if (policy.proxy) console.log(JSON.stringify(event));
    for (const ws of clients) send(ws, { type: 'event', ...event });
  }

  function report(ws) {
    send(ws, { type: 'state', time: Date.now(), online: !!state,
      owner: owner?.user ?? null, mine: ws === owner && !ws.releasing, state });
  }
  const publish = () => clients.forEach(report);
  const result = (ws, id, ok, message) => {
    if (id !== undefined) send(ws, { type: 'result', id, ok, message });
  };

  function band(s) {
    if (!s || s.pa === null) return;
    const delta = 100 * (s.pa - s.targetPa);
    return Math.abs(delta) > s.targetPa * s.tolerance ? Math.sign(delta) : 0;
  }

  function observe(s) {
    const prev = state;
    state = s;
    lastState = performance.now();
    if (!prev) note(sim ? 'Симулятор запущен' : 'Контроллер на связи');
    if (s.fault !== prev?.fault && s.fault) note(errors[s.fault], 'error');
    if (prev?.fault && !s.fault) note('Авария снята');
    const zone = band(s);
    if (zone !== undefined && zone !== band(prev)) {
      if (zone) note(zone > 0 ? 'Давление выше допуска' : 'Давление ниже допуска', 'warn');
      else if (prev) note('Давление в допуске');
    }
    if (prev && s.mode !== prev.mode) note(s.mode ? 'Автоматический режим включён' : 'Режим уведомлений включён');
    if (s.phase === 2 && prev?.phase !== 2) note('Регулятор подал команду на ' + (s.inlet ? 'впуск' : 'слив'));
    if (prev?.phase === 3 && s.phase === 0) note('Регулирование завершено');
  }

  function offline(reason) {
    if (!device) return;
    const old = device;
    device = null;
    state = owner = null;
    for (const { ws, id } of pending.values()) result(ws, id, false, 'Нет подтверждения от контроллера');
    pending.clear();
    if (!closing) note(reason, 'error');
    old.terminate();
    publish();
  }

  function complete({ ws, id, action, a, b }, error) {
    const label = commandText(action, a, b);
    if (error) {
      result(ws, id, false, errors[error]);
      note(ws.user + ' · ' + label + ' · отказ · ' + errors[error], 'warn');
      if (action === RELEASE) offline('Контроллер не подтвердил освобождение управления');
      return;
    }
    if (action === RELEASE) owner = null;
    note(ws.user + ' · ' + label);
    result(ws, id, true, label);
    // On the ESP, the matching state frame follows the acknowledgement.
    if (sim || action === RELEASE) publish();
  }

  function dispatch(ws, id, action, a = 0, b = 0) {
    const item = { ws, id, action, a, b, started: performance.now() };
    audit(ws, { type: 'dispatch', id, action, a, b });
    if (sim) {
      const time = Date.now();
      const error = model.command(time, action, a, b);
      observe(model.tick(time));
      complete(item, error);
    } else {
      const serial = ++nextCommand;
      pending.set(serial, item);
      send(device, { type: 'command', id: serial, action, a, b });
    }
  }

  // Keep the lock until the device confirms release. Commands are never retried or
  // replayed after reconnect. Release cancels manual control and preserves auto.
  function release(ws, id) {
    if (ws !== owner || ws.releasing || closing) return;
    ws.releasing = true;
    dispatch(ws, id, RELEASE);
    publish();
  }

  function request(ws, msg) {
    if (!integer(msg?.id, 0, Number.MAX_SAFE_INTEGER) || msg.id <= ws.lastId) return ws.terminate();
    const { type, id, action, a, b, scenario } = msg;
    ws.lastId = id;
    const deny = text => {
      audit(ws, { type: 'denied', id, text });
      result(ws, id, false, text);
    };
    if (ws.role !== 'operator') return deny('Доступен только просмотр');
    if (device && performance.now() - lastState > 3000) offline('Нет данных от контроллера');
    if (!state) return deny(errors[4]);
    if (type === 'claim') {
      if (owner) return deny('Управление уже занято');
      if (!state.commissioned) return deny(errors[13]);
      owner = ws;
      ws.releasing = false;
      note(ws.user + ' занял управление');
      result(ws, id, true, 'Управление у вас');
      return publish();
    }
    if (ws !== owner || ws.releasing) return deny('Сначала займите управление');
    if (type === 'release') return release(ws, id);
    if (type === 'scenario' && sim && typeof scenario === 'string' && Object.hasOwn(scenarios, scenario)) {
      const time = Date.now();
      model.scenario(time, scenario);
      note('Симуляция · ' + scenarios[scenario]);
      observe(model.tick(time));
      result(ws, id, true, scenarios[scenario]);
      return publish();
    }
    if (type !== 'command' || !validCommand(msg)) return deny(errors[1]);
    if (state.manualOnly && (action === 4 || (action === 2 && a))) return deny('Доступно только ручное управление');
    if (pending.size && (action !== STOP || pending.size > 1)) return deny(errors[3]);
    dispatch(ws, id, action, a, b);
  }

  function browserConnected(ws, identity) {
    clients.add(ws);
    ws.user = identity.user || 'Оператор ' + ++nextClient;
    ws.role = identity.role;
    ws.lastId = -1;
    ws.received = 0;
    ws.created = ws.lastPong = performance.now();
    ws.on('pong', () => { ws.lastPong = performance.now(); });
    ws.on('close', () => { clients.delete(ws); release(ws); });
    ws.on('error', () => ws.terminate());
    ws.on('message', (data, binary) => {
      if (closing || ws.readyState !== WebSocket.OPEN) return;
      if (binary || ++ws.received > 30) return ws.terminate();
      let msg;
      try { msg = JSON.parse(data); } catch { return ws.terminate(); }
      request(ws, msg);
    });
    send(ws, { type: 'hello', sim, user: ws.user, role: ws.role, history, events });
    report(ws);
  }

  function deviceConnected(ws) {
    device = ws;
    lastState = performance.now();
    let update = true;
    ws.on('error', () => ws.terminate());
    ws.on('close', () => { if (ws === device) offline('Связь с контроллером потеряна'); });
    ws.on('message', (data, binary) => {
      if (ws !== device) return;
      let msg;
      try { if (!binary) msg = JSON.parse(data); } catch { /* fail closed below */ }
      if (validState(msg)) {
        observe(msg);
        if (!msg.commissioned && owner) release(owner);
        if (update) publish();
        update = false;
      } else if (msg?.type === 'ack' && pending.size && pending.keys().next().value === msg.id
        && integer(msg.error, 0, errors.length - 1)) {
        const item = pending.get(msg.id);
        pending.delete(msg.id);
        complete(item, msg.error);
        update = true;
      } else {
        offline('Некорректный ответ контроллера');
      }
    });
    send(ws, { type: 'heartbeat' });
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const deny = () => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    if (closing) return deny();
    if (req.url === '/device' && !device && policy.device(req)) {
      return wss.handleUpgrade(req, socket, head, deviceConnected);
    }
    const identity = req.url === '/ws' && policy.browser(req, true);
    if (!identity || clients.size >= 64) return deny();
    wss.handleUpgrade(req, socket, head, ws => browserConnected(ws, identity));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  if (sim) {
    const now = Date.now();
    history.push(...model.history(now).slice(-3600));
    observe(model.tick(now));
  }
  const timers = [
    setInterval(() => {
      const now = performance.now();
      if (sim) observe(model.tick(Date.now()));
      if (device && now - lastState > 3000) offline('Нет данных от контроллера');
      for (const item of pending.values()) {
        if (now - item.started > 2000) offline('Нет подтверждения команды');
      }
    }, 50),
    setInterval(publish, 250),
    setInterval(() => {
      history.push([Date.now(), state?.pa ?? null]);
      if (history.length > 3600) history.shift();
      if (device) send(device, { type: 'heartbeat' });
      for (const ws of clients) {
        const now = performance.now();
        ws.received = 0;
        if (now - ws.lastPong > 6000 || (policy.proxy && now - ws.created > 1800000)) {
          release(ws);
          ws.terminate();
        } else if (ws.readyState === WebSocket.OPEN) ws.ping();
      }
    }, 1000),
  ];
  return {
    server,
    async close() {
      closing = true;
      timers.forEach(clearInterval);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const gateway = await startGateway();
  const { address, port } = gateway.server.address();
  console.log('Дашборд · ' + (process.env.MODE ?? 'sim') + ' · http://' + address + ':' + port);
  process.once('SIGINT', () => gateway.close());
  process.once('SIGTERM', () => gateway.close());
}
