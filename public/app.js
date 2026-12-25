import { paintPlant } from './plant.js';
import { createChart } from './chart.js';

const $ = id => document.getElementById(id);
const ATM = 101325;
const fmt = (v, places = 2) => v == null ? '—' : v.toFixed(places).replace('.', ',').replace('-', '−');
const time = (ms, date = false) => new Date(ms).toLocaleTimeString('ru-RU', date ?
  {day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit'} : {});
const faults = [
  '', 'Некорректные параметры', 'Заполнение не подтверждено', 'Регулятор занят',
  'Связь ESP с сервером была потеряна', 'Контроллер заблокирован', 'Отказ датчика давления',
  'Достигнут аварийный предел давления', 'Ошибка ЦАП. Проверьте клапаны на месте',
  'Ошибка положения клапана', 'Истекло время регулирования', 'Неожиданная реакция давления на команду',
  'Потеря рабочего давления. Проверьте заполнение', 'Установка не настроена', 'Превышено время ручной команды'
];
const setText = (node, value) => {
  if (node.textContent !== value) node.textContent = value;
};
function icon(name) {
  return `<svg class="ico" aria-hidden="true"><use href="./icons.svg#${name}"></use></svg>`;
}
const symbol = (button, name) => button.querySelector('use').setAttribute('href', './icons.svg#' + name);
const label = (id, value) => setText($(id).querySelector('span'), value);
const setPressed = (node, on) => node.setAttribute('aria-pressed', String(!!on));
const control = { stop:0, settings:1, mode:2, valve:3, adjust:4, confirm:5, reset:6 };
let state = null, mine = false, owner = null, role = null, sim = false;
let ws, lastUpdate = 0, serial = 0, backoff = 500, noticeTimer, dirty = false;
let events = [], unread = 0, filter = 'all';
const pending = new Map();

function notice(text, bad = false) {
  $('toast').className = bad ? 'fail' : '';
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => $('toast').hidden = true, bad ? 5500 : 2400);
}

function dialog(title, text, buttons = []) {
  const box = $('dialog');
  $('modalTitle').textContent = title;
  $('details').textContent = text;
  $('actions').replaceChildren();
  $('actions').className = buttons.length > 2 ? 'stack' : '';
  for (const [name, run, variant] of buttons) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = variant || '';
    button.textContent = name;
    button.onclick = () => { box.close(); run?.(); };
    $('actions').append(button);
  }
  box.showModal();
}
const ask = (title, text, yes, run) => dialog(title, text, [['Отмена'], [yes, run, 'primary']]);

function request(data, onSuccess) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !state || performance.now() - lastUpdate > 3000) {
    notice('Соединение прервано. Проверьте связь.', true);
    return;
  }
  const id = ++serial;
  pending.set(id, { onSuccess, sent:performance.now() });
  ws.send(JSON.stringify({ id, ...data }));
  render();
}
function cmd(action, a=0, b=0, onSuccess) {
  if (mine) request({ type:'command', action, a, b }, onSuccess);
}
function setValve(index, pct) {
  if (!Number.isInteger(pct) || pct < 0 || pct > 100) return notice('Введите целое число от 0 до 100 %', true);
  const channel = channels[index];
  const apply = () => cmd(control.valve, index, pct, () => { channel.editing = false; });
  if (pct > 0 && (state.mode || [2,3].includes(state.phase))) {
    ask('Перейти на ручное управление?', 'Регулирование остановится. Команда на ' +
      (index ? 'слив' : 'впуск') + ' составит ' + pct + ' %. Положение клапанов не измеряется.', 'Перейти', apply);
  } else if (pct > 0 && !sim) {
    ask(index ? 'Команда на слив' : 'Команда на впуск',
      'Задать ' + pct + ' % независимо от уставки? Следите за манометром. Положение привода не измеряется.', 'Задать', apply);
  } else apply();
}

const channels = ['Впуск', 'Слив'].map((name, index) => {
  const node = $('channel').content.firstElementChild.cloneNode(true);
  node.querySelector('i').dataset.icon = index ? 'out' : 'in';
  node.querySelector('strong').textContent = name;
  $('channels').append(node);
  const range = node.querySelector('[type=range]'), number = node.querySelector('[type=number]');
  const set = node.querySelector('.set');
  const ch = { editing:false, range, number, set, node };
  range.setAttribute('aria-label', name + ', команда в процентах');
  number.setAttribute('aria-label', name + ', процент');
  for (const input of [range, number]) {
    input.oninput = () => {
      ch.editing = true;
      if (input === range) number.value = range.value;
      else range.value = number.value || '0';
      range.style.setProperty('--pos', range.value + '%');
      render();
    };
    input.onkeydown = e => {
      if (e.key === 'Enter' && !set.disabled) set.click();
      if (e.key === 'Escape') { ch.editing = false; render(); }
    };
  }
  for (const button of node.querySelectorAll('[data-value]')) {
    button.setAttribute('aria-label', button.textContent + ' ' + name.toLowerCase());
    button.onclick = () => setValve(index, Number(button.dataset.value));
  }
  set.setAttribute('aria-label', 'Задать процент, ' + name.toLowerCase());
  set.onclick = () => setValve(index, number.valueAsNumber);
  return ch;
});
document.querySelectorAll('i[data-icon]').forEach(node => node.outerHTML = icon(node.dataset.icon));
paintPlant($('illustration'));
const chart = createChart();
function clearChanges() {
  dirty = false;
  channels.forEach(ch => { ch.editing = false; });
}
$('claim').onclick = () => {
  if (!mine) request({type:'claim'});
  else request({type:'release'});
};
$('stop').onclick = () => { clearChanges(); cmd(control.stop); };
$('reset').onclick = () => ask('Сброс аварии', 'Убедитесь, что причина устранена и оба клапана закрыты. Автоматический режим сам не запустится.', 'Сбросить', () => cmd(control.reset));
$('ready').onclick = () => {
  if (state.ready) ask('Снять подтверждение?', 'Регулирование остановится, контроллер подаст команду закрыть оба клапана.', 'Снять', () => cmd(control.confirm, 0));
  else ask('Подтвердить заполнение?', 'Проверьте на месте, что камера полностью заполнена водой, воздух удалён и оба клапана закрыты. Показание манометра само по себе этого не подтверждает.', 'Подтверждаю', () => cmd(control.confirm, 1));
};
function allowControl(action) {
  if (!state?.ready) return notice('Сначала проверьте заполнение и нажмите «Подтвердить заполнение».', true);
  if (state.pa < state.minPa) return notice('Давление ниже рабочего минимума. Автоматическое заполнение отключено.', true);
  action();
}
$('auto').onclick = () => allowControl(() => {
  const start = () => cmd(control.mode, 1);
  if (sim) start();
  else ask('Включить автоматику?', 'Контроллер сможет самостоятельно подавать команды на впуск и слив, в том числе после освобождения управления.', 'Включить', start);
});
$('notify').onclick = () => cmd(control.mode, 0);
const goal = () => Number($('setting').value.trim().replace(',', '.'));
const edit = () => { dirty = true; render(); };
for (const id of ['setting','tolerance']) {
  $(id).oninput = edit;
  $(id).onkeydown = e => {
    if (e.key === 'Enter' && dirty) $('adjust').click();
    if (e.key === 'Escape') $('discard').click();
  };
}
for (const [id, delta] of [['plus',0.01],['minus',-0.01]]) {
  $(id).onclick = () => {
    const value = Number.isFinite(goal()) ? goal() : state.targetPa/ATM;
    $('setting').value = fmt(Math.max(0, value + delta));
    edit();
  };
}
$('discard').onclick = () => { dirty = false; render(); };
$('adjust').onclick = () => {
  if (!dirty) return allowControl(() => cmd(control.adjust));
  const tolerance = Number($('tolerance').value), target = Math.round(goal() * ATM);
  if (!/^\d{1,2}([,.]\d{1,2})?$/.test($('setting').value.trim()) ||
      target*(100-tolerance) <= state.minPa*100 || target*(100+tolerance) >= state.tripPa*100) {
    return notice('Укажите уставку с точностью до 0,01 атм. Весь допуск должен быть внутри ' +
      fmt(state.minPa / ATM, 3) + ' – ' + fmt(state.tripPa / ATM, 3) + ' атм.', true);
  }
  const run = () => cmd(control.settings, target, tolerance, () => dirty = false);
  if (state.mode) ask('Изменить уставку в авторежиме?', 'Новые параметры сразу вступят в силу. Регулятор сможет подать команду на клапаны.', 'Применить', run);
  else run();
};
$('regHelp').onclick = () => dialog('Регулирование давления',
  'Используется избыточное давление. 1 атм = 0,101325 МПа.\n\nАвто начинает коррекцию при 80 % допустимого отклонения и работает без открытой вкладки, пока ESP связана с сервером.\n\nУведомления показывают отклонения на панели и в журнале. Кнопка «Отрегулировать давление» запускает одну коррекцию.\n\nЗаполните камеру и удалите воздух по регламенту установки. Подтвердите заполнение на панели. При нуле автоматический пуск запрещён.');
$('valveHelp').onclick = () => dialog('Клапаны без обратной связи',
  'Ползунок или число задают команду от 0 до 100 %. Нажмите «Задать», чтобы отправить её. «Закрыть» и «Открыть» задают 0 и 100 %. Положение и расход не измеряются.\n\nРучная команда отключает автоматику. При освобождении управления ручные команды снимаются. Аварийные блокировки действуют всегда.\n\nЭкранная кнопка закрытия отправляет команду по сети. При отказе используйте предусмотренные на установке средства останова.');
$('demo').onclick = () => {
  const actions = [['Норма','normal'],['Пустая камера','empty'],['Ниже допуска','low'],['Выше допуска','high'],['Отказ датчика','sensor'],['Вернуть датчик','restore']];
  dialog('Симулятор', 'Сценарии меняют модель для всех подключённых вкладок. Физические клапаны не подключены.' +
    (mine ? '' : '\n\nДля запуска сценария займите управление.'), mine ?
    actions.map(([name,scenario]) => [name, () => request({type:'scenario',scenario},clearChanges)]) : []);
};

function render() {
  const s = state;
  const online = !!s, can = mine && online && !pending.size;
  const editable = can && !s.fault;
  const idle = editable && s.phase === 0;
  const dev = s?.pa == null ? null : 100*(s.pa-s.targetPa)/s.targetPa;
  const outside = dev != null && Math.abs(dev) > s.tolerance;
  const error = !s ? (role ? 'Нет связи с контроллером. Положение клапанов неизвестно.' : 'Нет связи с сервером. Восстанавливаем соединение…') :
    !s.commissioned ? 'Только телеметрия. Выходы ESP заблокированы до проверки оборудования.' :
    s.fault ? faults[s.fault] : s.pa == null ? 'Нет данных от датчика' : '';
  const warning = (s?.manualOnly ? 'Наладка. Разрешено только ручное управление. ' : '') +
    (outside ? 'Давление ' + (dev < 0 ? 'ниже' : 'выше') + ' допуска. ' +
    (s.pa < s.minPa ? 'Проверьте заполнение и давление на месте.' :
      s.phase >= 2 || s.mode ? 'Идёт регулирование.' : 'Режим уведомлений.') : '');
  $('alert').hidden = !(error || warning);
  $('alert').className = error ? 'error' : '';
  label('alert', error || warning);
  $('reset').hidden = !(can && s.commissioned && s.fault);
  $('connection').classList.toggle('online', online);
  label('connection', online ? 'На связи' : 'Нет связи');
  $('claim').disabled = !s?.commissioned || !!pending.size || role !== 'operator' || !!(owner && !mine);
  $('claim').classList.toggle('held', mine);
  label('claim', mine ? 'Освободить управление' : owner ? 'Управление занято' : 'Занять управление');
  symbol($('claim'), mine ? 'unlock' : 'lock');
  symbol($('who'), mine ? 'circle' : 'eye');
  label('who', mine ? 'Вы управляете' : owner ? owner : role === 'viewer' ? 'Только просмотр' : 'Режим просмотра');
  const status = !s ? 'Нет данных' : !s.commissioned ? 'Наладка' : error ? 'Авария' : outside ?
    (dev < 0 ? 'Ниже допуска' : 'Выше допуска') : 'В допуске';
  const title = (error || outside ? '⚠ ' + status + ' · ' : '') + 'Гидроконтур · Гидробарокамера';
  if (document.title !== title) document.title = title;
  $('health').className = 'badge ' + (!s ? '' : error ? 'error' : outside ? 'warn' : 'ok');
  label('health', status);
  $('ready').classList.toggle('confirmed', !!s?.ready);
  $('ready').disabled = !editable || (!s.ready && !idle);
  label('ready', s?.ready ? 'Заполнение подтверждено' : mine ? 'Подтвердить заполнение' : 'Заполнение не подтверждено');
  symbol($('ready'), s?.ready ? 'circle' : 'info');
  $('ready').title = s?.ready ? 'Снять подтверждение заполнения' : 'Подтверждает оператор после проверки на месте';
  setText($('pressure'), s?.pa == null ? '—' : fmt(s.pa/ATM));
  setText($('megapascal'), s?.pa == null ? 'Нет данных' : fmt(s.pa/1e6,4) + ' МПа');
  $('needle').style.transform = 'rotate(' + (-130 + Math.min(1,Math.max(0,(s?.pa || 0)/250000))*260) + 'deg)';
  $('needle').style.opacity = s?.pa == null ? 0 : 1;
  setText($('target'), s ? fmt(s.targetPa/ATM) : '—');
  const edge = sign => s.targetPa/ATM * (1 + sign*s.tolerance/100);
  const boundary = value => fmt(value, Math.abs(value*100 - Math.round(value*100)) < .001 ? 2 : 3);
  setText($('band'), s ? boundary(edge(-1)) + ' – ' + boundary(edge(1)) : '—');
  setText($('deviation'), dev == null ? '—' : (dev >= 0.05 ? '+' : '') + fmt(Math.abs(dev) < .05 ? 0 : dev,1));
  for (const id of ['setting','tolerance','minus','plus']) $(id).disabled = !idle;
  if (!dirty) {
    const value = s ? fmt(s.targetPa / ATM) : '—';
    if ($('setting').value !== value) $('setting').value = value;
    $('tolerance').value = String(s?.tolerance || 5);
  }
  setPressed($('auto'), s?.mode);
  setPressed($('notify'), s && !s.mode);
  $('auto').disabled = !idle || dirty || !!s.mode || !!s.manualOnly;
  $('notify').disabled = !editable || (!s.mode && s.phase === 0);
  $('discard').hidden = !dirty;
  $('adjust').disabled = !idle || (!dirty && (s.mode || s.manualOnly));
  symbol($('adjust'), dirty ? 'check' : s?.mode ? 'auto' : 'bolt');
  label('adjust', dirty ? 'Применить параметры' : s?.phase === 2 || s?.phase === 3 ? 'Идёт регулирование' :
    s?.mode ? 'Автоматический режим' : 'Отрегулировать давление');
  channels.forEach(({node, editing, range, number, set}, i) => {
    const pct = i ? s?.outlet : s?.inlet;
    const side = i ? 'drain' : 'feed';
    setText($(side + 'Value'), s ? pct + ' %' : '—');
    $('track-' + side).classList.toggle('active', !!pct);
    if (!editing) {
      number.value = pct ?? '';
      range.value = pct ?? 0;
      range.style.setProperty('--pos', range.value + '%');
    }
    node.querySelectorAll('input, button').forEach(el => el.disabled = !editable);
    set.disabled = !editable || !editing || !Number.isInteger(number.valueAsNumber) || !number.validity.valid;
  });
  $('stop').disabled = !mine || !s;
  setText($('phase'), s ? ['Ожидание', 'Ручное управление', 'Коррекция давления', 'Стабилизация давления', 'Блокировка'][s.phase] +
    ' · ' + (s.mode ? 'Авто' : 'Уведомления') : 'Нет телеметрии');
}

function showEvents() {
  const list = $('eventList');
  list.replaceChildren();
  for (const event of events.slice().reverse()) {
    if (filter === 'warnings' && event.level === 'info') continue;
    const li = document.createElement('li');
    li.className = event.level;
    const title = {info:'Событие',warn:'Предупреждение',error:'Авария'}[event.level];
    for (const [tag, value] of [['time',time(event.time,true)],['strong',title],['span',event.text]]) {
      const field = document.createElement(tag);
      field.textContent = value;
      li.append(field);
    }
    list.append(li);
  }
  if (!list.childElementCount) list.textContent = 'Событий пока нет';
  unread = 0;
  $('unread').hidden = true;
}
function route() {
  const logs = location.hash === '#events';
  $('events').hidden = !logs;
  $('overview').hidden = logs;
  $('events-link').classList.toggle('active', logs);
  $('overview-link').classList.toggle('active', !logs);
  if (logs) showEvents();
  window.scrollTo(0,0);
}
window.addEventListener('hashchange', route);
route();
document.querySelectorAll('[data-filter]').forEach(button => button.onclick = () => {
  filter = button.dataset.filter;
  document.querySelectorAll('[data-filter]').forEach(b => setPressed(b,b===button));
  showEvents();
});

function receive({data}) {
  const msg = JSON.parse(data);
  switch (msg.type) {
    case 'hello':
      sim = msg.sim;
      role = msg.role;
      $('demo').hidden = !sim;
      events = msg.events;
      chart.reset(msg.history);
      if (!$('events').hidden) showEvents();
      break;
    case 'state':
      lastUpdate = performance.now();
      backoff = 500;
      if (mine && !msg.mine) {
        clearChanges();
        $('dialog').close();
      }
      owner = msg.owner;
      mine = msg.mine;
      state = msg.online ? msg.state : null;
      chart.update(msg.time, state);
      setText($('clock'),time(msg.time));
      render();
      break;
    case 'result': {
      const item = pending.get(msg.id);
      if (!item) break;
      pending.delete(msg.id);
      if (msg.ok) item.onSuccess?.();
      notice(msg.message,!msg.ok);
      render();
      break;
    }
    case 'event':
      events.push(msg);
      if (events.length > 100) events.shift();
      if (!$('events').hidden) showEvents();
      else if (msg.level !== 'info') {
        unread++;
        $('unread').hidden = false;
        $('unread').title = 'Новые предупреждения и аварии · ' + unread;
      }
  }
}

function connect() {
  const url = new URL('./ws', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = ws = new WebSocket(url);
  socket.onmessage = receive;
  lastUpdate = performance.now();
  function lost() {
    if (ws !== socket) return;
    ws = null;
    socket.onmessage = null;
    socket.close();
    if (pending.size) notice('Команда не подтверждена. Проверьте установку.', true);
    pending.clear();
    state = owner = role = null;
    mine = false;
    clearChanges();
    $('dialog').close();
    chart.reset([]);
    setText($('clock'),'––:––:––');
    render();
    setTimeout(connect, backoff);
    backoff = Math.min(8000, backoff * 1.5);
  }
  socket.onclose = lost;
  socket.onerror = lost;
  const watchdog = setInterval(() => {
    if (ws !== socket) return clearInterval(watchdog);
    if (performance.now() - lastUpdate > 4000 ||
      [...pending.values()].some(p => performance.now() - p.sent > 4500)) lost();
  }, 1000);
}
connect();
