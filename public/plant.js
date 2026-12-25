// The diagram is a schematic. A highlighted flow path represents a command only.
const steel = ['#8093aa','#c3d1df','#f3f8fc','#fff','#eff5fb','#dee8f3','#ccdaea','#b8c8db','#9eb1c8','#8396ac','#b6c4d6'];
const chrome = ['#485c75','#9cafc4','#eef6ff','#c0d0e1','#899cb4','#465d78','#768ba5'];
const defs = (id, colors, horizontal = false) =>
  `<linearGradient id="${id}" x2="${horizontal ? 1 : 0}" y2="${horizontal ? 0 : 1}">
    ${colors.map((c,i) => `<stop offset="${i/(colors.length-1)}" stop-color="${c}"/>`).join('')}
  </linearGradient>`;

const flange = x => `
  <g transform="translate(${x} 0)">
    <rect x="-6" y="126" width="12" height="44" rx="2" fill="url(#chrome)" stroke="#5d718c" stroke-width=".8"/>
    <path d="M-3 127v42" stroke="#fff" opacity=".55"/>
    <path d="M3 127v42" stroke="#3a4b64" opacity=".6"/>
    <path d="M-8 131h16M-8 165h16" stroke="#5c6e86" stroke-width="3"/>
  </g>`;

function line(side, x, paint) {
  return `<g transform="translate(${x},0)">
    <rect x="-133" y="135" width="266" height="26" fill="url(#pipe)" stroke="#879eb8" stroke-width=".6"/>
    <path d="M-132 139h264" stroke="#fff" opacity=".6"/>
    <g class="track" id="track-${side}">
      <path d="M-132 148h264" stroke="url(#${paint})" stroke-width="17"/>
      <path class="stream" d="M-132 148h264" stroke="#fff" stroke-dasharray="14 12" stroke-width="2.5"/>
    </g>
    <path d="m-84 143 6 5-6 5m8-10 6 5-6 5m133-10 6 5-6 5m8-10 6 5-6 5"
       fill="none" stroke="#fff" stroke-width="2" opacity=".9" stroke-linecap="round" stroke-linejoin="round"/>
    ${flange(-35)} ${flange(35)} ${flange(side === 'feed' ? 100 : -100)}
    <rect x="-28" y="132" width="56" height="32" rx="3" fill="url(#chrome)"/>
    <rect x="-8" y="99" width="16" height="32" fill="url(#rim)"/>
    <rect x="-13" y="118" width="26" height="14" rx="2" fill="url(#rim)"/>
    <path d="M-18 126h36l9 23-10 19h-34l-10-19Z" fill="url(#body)" stroke="#8598b2"/>
    <circle cy="148" r="20" fill="url(#chrome)" stroke="#586b84"/>
    <circle cy="148" r="16.5" fill="url(#body)" stroke="#f4f7fa"/>
    <path d="M-10 141v14l20-14v14Z" fill="url(#${paint})" stroke="url(#${paint})" stroke-width="1.5" stroke-linejoin="round"/>
    <rect x="-23" y="101" width="46" height="6" rx="2" fill="#435572"/>
    <rect x="-32" y="68" width="64" height="35" rx="6" fill="url(#${paint})"/>
    <path d="M-32 81h64v4h-64z" fill="#0a214a" opacity=".55"/>
    <path d="M-30 72h60" stroke="white" opacity=".44" stroke-width="2"/>
    <path d="M-22 87v12m5-12v12m5-12v12m5-12v12m5-12v12m5-12v12" stroke="#071a3a" stroke-width="2" opacity=".25"/>
    <path d="M-26 83v17m52-17v17" stroke="white" opacity=".2" stroke-width="2.5"/>
    <rect x="-12" y="63" width="24" height="6" rx="2" fill="#344967"/>
    <rect x="-6" y="60" width="12" height="4" rx="1" fill="url(#rim)"/>
    <rect x="11" y="88" width="11" height="8" rx="2" fill="#223955" opacity=".8"/>
    <circle cx="16.5" cy="92" r="2" fill="white"/>
    <rect x="-41" y="87" width="9" height="9" rx="1.5" fill="url(#chrome)"/>
  </g>`;
}

function belt(x) {
  return `<g transform="translate(${x} 0)">
    <rect x="-10" y="61" width="23" height="166" fill="#425775" opacity=".18"/>
    <rect x="-9" y="56" width="18" height="175" rx="4" fill="url(#steel-band)" stroke="#798ba4" stroke-width=".7"/>
    <path d="M-6 59v169" stroke="white" opacity=".8"/>
    <path d="M6 59v169" stroke="#435674" opacity=".45"/>
    ${[68,93,125,159,192,218].map(y => `<circle cy="${y}" r="3.1" fill="#607289"/><circle cy="${y-1}" r="2.6" fill="url(#steel)"/>`).join('')}
  </g>`;
}

function leg(x) {
  return `<g transform="translate(${x} 0)">
    <path d="M-22 212h44l5 36h-54Z" fill="url(#leg)" stroke="#7f93ac"/>
    <path d="M-13 216h25l4 30h-32z" fill="#596e86" opacity=".55"/>
    <rect x="-36" y="244" width="72" height="8" rx="2" fill="url(#chrome)"/>
    <path d="M-32 243h5m54 0h5" stroke="#536780" stroke-width="4"/>
  </g>`;
}

function gauge() {
  const ticks = Array.from({length: 21}, (_,i) => `<path d="M0 -19v${i%5 ? 2 : 5}" stroke="#3b526c" stroke-width="${i%5 ? 1 : 1.8}" transform="rotate(${i*13-130})"/>`).join('');
  return `<g transform="translate(400,31)">
    <rect x="-10" y="19" width="20" height="15" rx="2" fill="url(#rim)"/>
    <rect x="-17" y="24" width="34" height="7" rx="2" fill="url(#chrome)"/>
    <circle r="28" fill="url(#chrome)" stroke="#687e98"/>
    <circle r="24.5" fill="#344a65"/>
    <circle r="22.5" fill="#f3f9ff" stroke="#acbdd0"/>
    ${ticks}
    <path d="M13 -14Q22 -7 18 5" stroke="#e37c67" stroke-width="2.1" fill="none"/>
    <path d="M-2 2 0-17 2 2 0 6Z" fill="#1e62de" id="needle"/>
    <circle r="3" fill="#334e6b"/><path d="M-4 9h8" stroke="#7b90a6" stroke-width="2"/>
  </g>`;
}

export function paintPlant(node) {
  node.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" viewBox="0 0 800 268">
    <defs>
      ${defs('steel',steel)}${defs('chrome',chrome)}${defs('rim',chrome,true)}
      ${defs('pipe',['#7290b0','#ceddec','#eef6ff','#b1c8e0','#8ba6c4','#587796','#89a3bf'])}
      ${defs('body',['#98adc2','#d9e3ed','#f9fcff','#edf4fc','#e4ecf7','#d6e3f0','#c8d6e8','#abbed2','#879cb6','#b0bfd0'])}
      ${defs('steel-band',['#536784','#b1c2d4','#fff','#dce8f4','#c1d0e3','#98adc5','#879bb7','#617995','#526986','#9aaec3'])}
      ${defs('leg',['#40536b','#7b8fa6','#b9cbda'])}
      ${defs('blue',['#74adff','#337df3','#1361db','#1451ba','#0e377f'])}
      ${defs('teal',['#53d4ce','#16b4b1','#04929a','#057480','#065067'])}
      <radialGradient id="shadow"><stop stop-color="#455c7b" stop-opacity=".32"/><stop offset="1" stop-color="#455c7b" stop-opacity="0"/></radialGradient>
      <linearGradient id="edge"><stop stop-color="#465b77" stop-opacity=".5"/><stop offset=".09" stop-color="white" stop-opacity=".12"/><stop offset=".2" stop-color="white" stop-opacity="0"/><stop offset=".8" stop-color="white" stop-opacity="0"/><stop offset=".91" stop-color="#576c84" stop-opacity=".05"/><stop offset="1" stop-color="#465b77" stop-opacity=".55"/></linearGradient>
      <path id="vessel" d="M284 59H516C575 59 600 90 600 144S575 228 516 228H284C225 228 200 198 200 144S225 59 284 59Z"/>
    </defs>
    <ellipse cx="400" cy="250" rx="230" ry="17" fill="url(#shadow)"/>
    ${line('feed',104,'blue')}${line('drain',696,'teal')}
    ${leg(292)}${leg(508)}
    <use href="#vessel" fill="url(#body)" stroke="#8fa3b8"/>
    <use href="#vessel" fill="url(#edge)"/>
    <path d="M260 65Q172 82 219 193M540 65Q625 82 581 193" stroke="white" stroke-width="2" opacity=".55" fill="none"/>
    ${belt(261)}${belt(539)}
    <path d="M272 69H528" stroke="white" opacity=".8" stroke-width="1.7"/>
    <path d="M272 215H528" stroke="#526982" opacity=".34" stroke-width="1.2"/>
    ${gauge()}
  </svg>`;
}
