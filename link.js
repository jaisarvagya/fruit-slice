/* link.js - the wire between the laptop (host) and the phone (controller).

   Two channels run at the same time, and both sides send on every channel that is open:
     1. WebRTC data channel through the public PeerJS broker. Direct phone <-> laptop, ~10-30 ms.
     2. Public MQTT-over-WebSocket broker. Slower, but gets through networks that kill WebRTC.
   Duplicate packets are harmless: input is a live value and state is a snapshot, so last one wins.
*/

const NS = 'srgtilt1';
const TOPIC = 'srgtilt1';
const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ICE = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:global.stun.twilio.com:3478' }
  ]
};

export function makeCode(n = 5) {
  const buf = new Uint32Array(n);
  (self.crypto || self.msCrypto).getRandomValues(buf);
  let s = '';
  for (let i = 0; i < n; i++) s += CODE_ALPHABET[buf[i] % CODE_ALPHABET.length];
  return s;
}

function rand(n) {
  return Math.random().toString(16).slice(2, 2 + n);
}

function safeJson(txt) {
  try {
    return JSON.parse(txt);
  } catch (e) {
    return null;
  }
}

class Emitter {
  constructor() {
    this._h = {};
  }
  on(ev, fn) {
    (this._h[ev] = this._h[ev] || []).push(fn);
    return this;
  }
  emit(ev, data) {
    const list = this._h[ev];
    if (!list) return;
    for (const fn of list) {
      try {
        fn(data);
      } catch (e) {
        console.error('[link] handler', ev, e);
      }
    }
  }
}

/* ------------------------------------------------------------------ host */

export class HostLink extends Emitter {
  constructor(code) {
    super();
    this.code = code;
    this.conns = new Set();
    this.p2p = null;
    this.mq = null;
    this.lastState = null;
    this.dead = false;
  }

  start() {
    this._peer();
    this._mqtt(0);
    return this;
  }

  _peer() {
    if (typeof Peer === 'undefined') {
      this.emit('hosterror', 'no-peerjs');
      return;
    }
    let p;
    try {
      p = new Peer(NS + '-' + this.code, { debug: 0, config: ICE });
    } catch (e) {
      this.emit('hosterror', 'peer-init');
      return;
    }
    this.peer = p;
    p.on('open', () => this.emit('hostready', { via: 'p2p' }));
    p.on('error', (err) => {
      const t = (err && err.type) || 'peer';
      if (t === 'peer-unavailable') return;
      this.emit('hosterror', t);
    });
    p.on('connection', (conn) => {
      this.conns.add(conn);
      conn.on('open', () => {
        this.p2p = conn;
        this.emit('phone', { via: 'p2p' });
        this._push(conn, { t: 'hi' });
        if (this.lastState) this._push(conn, this.lastState);
      });
      conn.on('data', (d) => this._recv(d, 'p2p'));
      const drop = () => {
        this.conns.delete(conn);
        if (this.p2p === conn) {
          this.p2p = null;
          this.emit('phonedrop', { via: 'p2p' });
        }
      };
      conn.on('close', drop);
      conn.on('error', drop);
    });
  }

  _mqtt(i) {
    if (this.dead) return;
    if (typeof mqtt === 'undefined' || i >= BROKERS.length) {
      this.emit('hosterror', 'mqtt');
      return;
    }
    const url = BROKERS[i];
    let c;
    try {
      c = mqtt.connect(url, {
        clientId: 'sh' + this.code + rand(6),
        clean: true,
        connectTimeout: 8000,
        reconnectPeriod: 0,
        keepalive: 30
      });
    } catch (e) {
      this._mqtt(i + 1);
      return;
    }
    let up = false;
    const retry = () => {
      if (this.dead) return;
      try {
        c.end(true);
      } catch (e) {}
      if (this.mq === c) this.mq = null;
      setTimeout(() => this._mqtt(up ? 0 : i + 1), up ? 3000 : 0);
    };
    c.on('connect', () => {
      up = true;
      this.mq = c;
      c.subscribe(TOPIC + '/' + this.code + '/up', { qos: 0 });
      this.emit('hostready', { via: 'mqtt' });
    });
    c.on('message', (topic, payload) => this._recv(safeJson(payload.toString()), 'mqtt'));
    c.on('error', () => {});
    c.on('close', retry);
  }

  _push(conn, o) {
    try {
      if (conn.open) conn.send(o);
    } catch (e) {}
  }

  _recv(d, via) {
    if (!d || typeof d !== 'object') return;
    if (d.t === 'in') {
      if (!this._seen) {
        this._seen = true;
        this.emit('phone', { via });
      }
      this.emit('input', d);
    } else if (d.t === 'ev') {
      if (!this._seen) {
        this._seen = true;
        this.emit('phone', { via });
      }
      this.emit('event', d);
    } else if (d.t === 'hello') {
      if (!this._seen) {
        this._seen = true;
        this.emit('phone', { via });
      }
      if (this.lastState) this.send(this.lastState);
    }
  }

  send(o) {
    if (o && o.t === 'st') this.lastState = o;
    if (this.p2p) this._push(this.p2p, o);
    if (this.mq && this.mq.connected) {
      try {
        this.mq.publish(TOPIC + '/' + this.code + '/down', JSON.stringify(o), { qos: 0 });
      } catch (e) {}
    }
  }

  destroy() {
    this.dead = true;
    try {
      if (this.peer) this.peer.destroy();
    } catch (e) {}
    try {
      if (this.mq) this.mq.end(true);
    } catch (e) {}
    this.conns.clear();
    this.p2p = null;
    this.mq = null;
  }
}

/* ----------------------------------------------------------------- phone */

export class PhoneLink extends Emitter {
  constructor(code) {
    super();
    this.code = code;
    this.conn = null;
    this.mq = null;
    this.dead = false;
    this.ready = false;
  }

  start() {
    this._peer();
    this._mqtt(0);
    return this;
  }

  _peer() {
    if (typeof Peer === 'undefined') {
      this.emit('status', { p2p: 'unavailable', mqtt: 'connecting' });
      return;
    }
    let p;
    try {
      p = new Peer({ debug: 0, config: ICE });
    } catch (e) {
      return;
    }
    this.peer = p;
    p.on('open', () => {
      let conn;
      try {
        conn = p.connect(NS + '-' + this.code, { reliable: true });
      } catch (e) {
        return;
      }
      this.conn = conn;
      conn.on('open', () => {
        this.p2pOpen = true;
        this.emit('status', { p2p: 'open' });
        this._send1(conn, { t: 'hello' });
      });
      conn.on('data', (d) => this._recv(d, 'p2p'));
      conn.on('close', () => {
        this.p2pOpen = false;
        this.conn = null;
        this.emit('status', { p2p: 'closed' });
      });
      conn.on('error', () => {
        this.p2pOpen = false;
        this.emit('status', { p2p: 'error' });
      });
    });
    p.on('error', (err) => {
      const t = (err && err.type) || 'peer';
      if (t === 'peer-unavailable') this.emit('status', { p2p: 'nohost' });
      else this.emit('status', { p2p: 'error' });
    });
    p.on('disconnected', () => this.emit('status', { p2p: 'offline' }));
  }

  _mqtt(i) {
    if (this.dead) return;
    if (typeof mqtt === 'undefined' || i >= BROKERS.length) {
      this.emit('status', { mqtt: 'failed' });
      return;
    }
    const url = BROKERS[i];
    let c;
    try {
      c = mqtt.connect(url, {
        clientId: 'sp' + this.code + rand(6),
        clean: true,
        connectTimeout: 8000,
        reconnectPeriod: 0,
        keepalive: 30
      });
    } catch (e) {
      this._mqtt(i + 1);
      return;
    }
    let up = false;
    c.on('connect', () => {
      up = true;
      this.mq = c;
      c.subscribe(TOPIC + '/' + this.code + '/down', { qos: 0 });
      this.emit('status', { mqtt: 'open' });
      this.send({ t: 'hello' });
    });
    c.on('message', (topic, payload) => this._recv(safeJson(payload.toString()), 'mqtt'));
    c.on('error', () => {});
    c.on('close', () => {
      if (this.mq === c) this.mq = null;
      this.emit('status', { mqtt: 'closed' });
      if (this.dead) return;
      try {
        c.end(true);
      } catch (e) {}
      setTimeout(() => this._mqtt(up ? 0 : i + 1), 1500);
    });
  }

  _send1(conn, o) {
    try {
      if (conn.open) conn.send(o);
    } catch (e) {}
  }

  _recv(d, via) {
    if (!d || typeof d !== 'object') return;
    if (d.t === 'st') this.emit('state', d);
    else if (d.t === 'ev') this.emit('event', d);
    else if (d.t === 'hi') this.emit('hosthi', { via });
  }

  send(o) {
    if (this.conn) this._send1(this.conn, o);
    if (this.mq && this.mq.connected) {
      try {
        this.mq.publish(TOPIC + '/' + this.code + '/up', JSON.stringify(o), { qos: 0 });
      } catch (e) {}
    }
  }

  destroy() {
    this.dead = true;
    try {
      if (this.peer) this.peer.destroy();
    } catch (e) {}
    try {
      if (this.mq) this.mq.end(true);
    } catch (e) {}
  }
}
