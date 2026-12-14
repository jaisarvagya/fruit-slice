import { PhoneLink } from './link.js';

const el = (id) => document.getElementById(id);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const D2R = Math.PI / 180;
const code = (new URLSearchParams(location.search).get('c') || '').toUpperCase();

let link = null, lastState = 0, lastMode = 'menu';
let motion = false, baseQ = null, haveQ = false;
let dragging = false;
let lastSend = 0, lastDir = null;

// ---------------------------------------------------------- quaternion bits
// [x, y, z, w]
const qMul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
];
const qAxis = (x, y, z, ang) => {
  const s = Math.sin(ang / 2);
  return [x * s, y * s, z * s, Math.cos(ang / 2)];
};
const qInv = (q) => [-q[0], -q[1], -q[2], q[3]];
const qNorm = (q) => {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
};
// rotate a vector by a quaternion
function qRot(q, v) {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [
    ix * w + iw * -x + iy * -z - iz * -y,
    iy * w + iw * -y + iz * -x - ix * -z,
    iz * w + iw * -z + ix * -y - iy * -x
  ];
}

function screenAngle() {
  if (screen.orientation && typeof screen.orientation.angle === 'number') return screen.orientation.angle * D2R;
  if (typeof window.orientation === 'number') return window.orientation * D2R;
  return 0;
}

// deviceorientation -> quaternion in the room frame, exactly as the
// browser's own sensor fusion reports it
function orientationQuat(alpha, beta, gamma) {
  // Ry(alpha) * Rx(beta) * Rz(-gamma)
  let q = qMul(qMul(qAxis(0, 1, 0, alpha * D2R), qAxis(1, 0, 0, beta * D2R)), qAxis(0, 0, 1, -gamma * D2R));
  q = qMul(q, qAxis(1, 0, 0, -Math.PI / 2));      // screen-up correction
  q = qMul(q, qAxis(0, 0, 1, -screenAngle()));     // portrait / landscape
  return qNorm(q);
}

// --------------------------------------------------------------- phone I/O
function send(o) { if (link) link.send(o); }

function paintSword(dir) {
  const s = el('sword');
  if (!s) return;
  // screen-space angle of the blade: 0 = straight up
  const ang = Math.atan2(dir[0], dir[1]) * -1;
  s.style.transform = `rotate(${ang}rad)`;
}

function onOrient(e) {
  if (e.gamma === null && e.beta === null && e.alpha === null) return;
  motion = true;
  const q = orientationQuat(e.alpha || 0, e.beta || 0, e.gamma || 0);
  if (!baseQ) { baseQ = q; haveQ = true; return; }
  haveQ = true;
  const rel = qNorm(qMul(q, qInv(baseQ)));
  const dir = qRot(rel, [0, 1, 0]);
  lastDir = dir;
  paintSword(dir);

  const now = performance.now();
  if (now - lastSend < 16) return;
  lastSend = now;
  send({ t: 'in', q: [+rel[3].toFixed(4), +rel[0].toFixed(4), +rel[1].toFixed(4), +rel[2].toFixed(4)], d: 1 });
}

function enableMotion() {
  if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
    DeviceOrientationEvent.requestPermission()
      .then((r) => { if (r === 'granted') window.addEventListener('deviceorientation', onOrient, true); })
      .catch(() => {});
  } else {
    window.addEventListener('deviceorientation', onOrient, true);
  }
}

// ------------------------------------------------------- finger fallback
let aim = { x: 0.5, y: 0.5 };
const arena = el('arena');
function paintAim() {
  const a = el('aim');
  const r = arena.getBoundingClientRect();
  a.style.opacity = '1';
  a.style.transform = `translate(${(aim.x - 0.5) * r.width}px, ${(aim.y - 0.5) * r.height}px)`;
}
function dragTo(e) {
  const r = arena.getBoundingClientRect();
  aim.x = clamp((e.clientX - r.left) / r.width, 0, 1);
  aim.y = clamp((e.clientY - r.top) / r.height, 0, 1);
  paintAim();
  send({ t: 'in', x: +aim.x.toFixed(3), y: +aim.y.toFixed(3), d: 1 });
}
arena.addEventListener('pointerdown', (e) => { dragging = true; dragTo(e); });
arena.addEventListener('pointermove', (e) => { if (dragging) dragTo(e); });
const endDrag = () => { dragging = false; };
arena.addEventListener('pointerup', endDrag);
arena.addEventListener('pointercancel', endDrag);
arena.addEventListener('pointerleave', endDrag);

// ------------------------------------------------------------------- UI
function setText(id, v) { const n = el(id); if (n && n.textContent !== String(v)) n.textContent = String(v); }

let startTimer = null, startTries = 0;
function requestStart() {
  enableMotion();
  if (!baseQ) setText('hint', 'Move the phone a little so it can sense its angle.');
  send({ t: 'ev', e: 'start' });
  setText('hint', 'Starting...');
  startTries = 0;
  if (startTimer) clearInterval(startTimer);
  startTimer = setInterval(() => {
    if (lastMode === 'playing') { clearInterval(startTimer); startTimer = null; return; }
    if (++startTries > 5) { clearInterval(startTimer); startTimer = null; setText('hint', 'Laptop did not answer. Check the laptop screen.'); return; }
    send({ t: 'ev', e: 'start' });
  }, 1200);
}
el('start').addEventListener('click', requestStart);
el('ovBtn').addEventListener('click', requestStart);
el('calib').addEventListener('click', () => {
  baseQ = null;
  haveQ = false;
  enableMotion();
  setText('hint', 'Centred. Hold it however is comfortable and swing from here.');
});

function onState(s) {
  lastState = performance.now();
  el('pill').classList.add('on');
  setText('pillText', 'Connected to laptop');
  setText('score', s.sc || 0);
  setText('lives', s.lv == null ? 3 : s.lv);
  setText('best', s.best || 0);
  if (s.m !== lastMode) {
    lastMode = s.m;
    if (s.m === 'menu') {
      el('start').classList.remove('hidden');
      el('overlay').classList.add('hidden');
    } else if (s.m === 'over') {
      el('start').classList.add('hidden');
      el('ovScore').textContent = String(s.sc || 0);
      el('overlay').classList.remove('hidden');
    } else {
      el('start').classList.add('hidden');
      el('overlay').classList.add('hidden');
      if (startTimer) { clearInterval(startTimer); startTimer = null; }
      setText('hint', motion ? 'Swing the phone. The blade turns with it.' : 'No motion sensor? Drag on this box instead.');
    }
  }
}

function onEvent(m) {
  lastState = performance.now();
  if (m.e === 'cut' && navigator.vibrate) navigator.vibrate(m.n > 2 ? 26 : 14);
  if (m.e === 'over') {
    el('ovScore').textContent = String(m.sc || 0);
    el('overlay').classList.remove('hidden');
    el('start').classList.add('hidden');
    if (navigator.vibrate) navigator.vibrate([60, 50, 120]);
  }
  if (m.e === 'go') { el('overlay').classList.add('hidden'); el('start').classList.add('hidden'); }
}

function boot() {
  if (!code) { setText('pillText', 'No code in the link'); return; }
  link = new PhoneLink(code);
  link.on('state', onState);
  link.on('event', onEvent);
  link.on('hosthi', () => { lastState = performance.now(); el('pill').classList.add('on'); setText('pillText', 'Connected to laptop'); });
  link.start();

  if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) enableMotion();
  // iOS needs a user gesture before it will hand over the sensors
  document.addEventListener('touchend', () => enableMotion(), { once: true });
  document.addEventListener('click', () => enableMotion(), { once: true });

  // keepalive: tells the laptop the phone is still live without moving the blade
  setInterval(() => { send({ t: 'in', k: 1 }); }, 250);

  setInterval(() => {
    const alive = performance.now() - lastState < 4000;
    el('pill').classList.toggle('on', alive);
    setText('pillText', alive ? 'Connected to laptop' : 'Reconnecting...');
  }, 1200);
}

window.addEventListener('orientationchange', () => { baseQ = null; });
window.addEventListener('resize', paintAim);
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
document.addEventListener('pointerdown', () => { try { if ('wakeLock' in navigator) navigator.wakeLock.request('screen'); } catch (e) {} }, { once: true });
boot();
