import http from 'node:http';
import { isIPv4 } from 'node:net';
import { readFile } from 'node:fs/promises';

const page = await readFile(new URL('./index.html', import.meta.url));
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.env.HISTORY_PATH || '/data/events.db');
db.exec('CREATE TABLE IF NOT EXISTS events(mac TEXT, boot INTEGER, id INTEGER, time INTEGER, text TEXT, bar REAL, PRIMARY KEY(mac,boot,id))');
const save = db.prepare('INSERT OR IGNORE INTO events VALUES(?,?,?,?,?,?)');
const history = db.prepare('SELECT time,text,bar FROM events WHERE mac=? ORDER BY time DESC,rowid DESC LIMIT 100');
const actions = new Set(['adjust', 'configure', 'stop', 'valve']);
function isLan(ip) {
  return isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

http.createServer(async (req, res) => {
  function send(code, body, type = 'text/plain; charset=utf-8') {
    res.writeHead(code, {'Content-Type': type, 'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff'});
    res.end(body);
  }
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/' && req.method === 'GET') return send(200, page, 'text/html; charset=utf-8');
    const status = url.pathname === '/api/status' && req.method === 'GET';
    const command = url.pathname === '/api/command' && req.method === 'POST';
    if (!status && !command) return send(404, 'Нет такого запроса');
    const ip = url.searchParams.get('ip') || '';
    if (!isLan(ip)) return send(400, 'Укажите локальный IPv4-адрес ESP32');
    const options = {signal: AbortSignal.timeout(3500), redirect: 'error'};
    let path = '/status';
    if (command) {
      if (req.headers['x-valve-command'] !== '1' ||
          (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host))
        return send(403, 'Запрос отклонён');
      const action = url.searchParams.get('action');
      if (!actions.has(action)) return send(400, 'Неизвестная команда');
      const body = new URLSearchParams({action});
      if (action === 'valve') {
        const channel = url.searchParams.get('channel');
        const percent = url.searchParams.get('percent');
        if (!['inlet', 'outlet'].includes(channel) || !/^(?:0|[1-9]\d?|100)$/.test(percent))
          return send(400, 'Выберите клапан и целое число от 0 до 100');
        body.set('channel', channel);
        body.set('percent', percent);
      }
      if (action === 'configure') {
        const mode = url.searchParams.get('mode');
        const target = Number(url.searchParams.get('target'));
        const tolerance = Number(url.searchParams.get('tolerance'));
        if (!['auto','manual'].includes(mode) || !Number.isFinite(target) || target < 0.01 ||
            !Number.isInteger(tolerance) || tolerance < 1 || tolerance > 30)
          return send(400, 'Проверьте цель и допуск');
        body.set('mode', mode);
        body.set('target', String(target));
        body.set('tolerance', String(tolerance));
      }
      path = '/command';
      Object.assign(options, {method: 'POST', headers: {'X-Valve-Command': '1'},
        body});
    }
    const upstream = await fetch('http://' + ip + path, options);
    if (upstream.status === 409) return send(409, await upstream.text());
    if (!upstream.ok) return send(502, 'ESP32 отклонила запрос');
    const state = await upstream.json();
    if (state.device !== 'bochka-pressure') return send(502, 'Проверьте адрес и версию прошивки');
    const now = Date.now();
    for (const event of state.events) {
      save.run(state.mac, state.boot, event.id, now - ((state.ms - event.ms) >>> 0), event.text, event.bar);
    }
    state.events = history.all(state.mac);
    send(200, JSON.stringify(state), 'application/json');
  } catch {
    send(502, 'Нет ответа от контроллера. Проверьте IP и доступность ESP32 с сервера.');
  }
}).listen(7000, '0.0.0.0');

