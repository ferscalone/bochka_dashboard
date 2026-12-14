import http from 'node:http';
import { isIPv4 } from 'node:net';
import { readFile } from 'node:fs/promises';

const page = await readFile(new URL('./index.html', import.meta.url));
const actions = new Set(['open', 'close', 'set', 'scan']);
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
    let scan = false;
    if (command) {
      if (req.headers['x-valve-command'] !== '1' ||
          (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host))
        return send(403, 'Запрос отклонён');
      const action = url.searchParams.get('action');
      const value = url.searchParams.get('value') || '';
      if (!actions.has(action) || (action === 'set' && !/^(?:[1-9]\d?|100)$/.test(value)))
        return send(400, 'Проверьте команду и процент открытия');
      path = '/command';
      scan = action === 'scan';
      Object.assign(options, {method: 'POST', headers: {'X-Valve-Command': '1'},
        body: new URLSearchParams({action, value})});
    }
    const upstream = await fetch('http://' + ip + path, options);
    if (!upstream.ok) return send(502, upstream.status === 503 ? 'Ошибка связи ESP32 с ЦАП' : 'ESP32 отклонила запрос');
    if (scan) return send(200, await upstream.text());
    const state = await upstream.json();
    if (state.device !== 'bochka-valve') return send(502, 'По этому адресу нет контроллера клапана');
    send(200, JSON.stringify(state), 'application/json');
  } catch {
    send(502, 'Нет ответа от контроллера. Проверьте IP и доступность ESP32 с сервера.');
  }
}).listen(7000, '0.0.0.0');
