'use strict';

// Minimal WebSocket client for local Chrome DevTools Protocol (CDP) connections.
// Node's built-in http module does not provide a WebSocket client, so we
// implement the small RFC 6455 subset CDP needs (text frames, ping/pong, close).

const http = require('http');
const crypto = require('crypto');
const { URL } = require('url');

function encodeFrame(payload, opcode) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = data.length;
  const mask = crypto.randomBytes(4);
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 0x80 | 127;
    header.writeUInt32BE(Math.floor(len / 0x100000000), 2);
    header.writeUInt32BE(len >>> 0, 6);
  }
  header[0] = 0x80 | (opcode || 0x1);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

function connectCdp(wsUrl, opts) {
  opts = opts || {};
  const u = new URL(wsUrl);
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = err => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const req = http.request({
      host: u.hostname,
      port: u.port || 80,
      path: u.pathname + u.search,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13'
      }
    });

    req.setTimeout(opts.timeout || 15000, () => {
      req.destroy(new Error('CDP WebSocket handshake timed out'));
    });
    req.on('error', fail);

    req.on('upgrade', (res, socket, head) => {
      socket.setTimeout(0);
      let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
      let fragments = [];
      const pending = new Map();
      let nextId = 0;
      let closed = false;

      function sendFrame(payload, opcode) {
        if (closed) return;
        socket.write(encodeFrame(payload, opcode));
      }

      function send(method, params) {
        return new Promise((res, rej) => {
          const id = ++nextId;
          pending.set(id, { resolve: res, reject: rej });
          sendFrame(JSON.stringify({ id, method, params: params || {} }), 0x1);
        });
      }

      function handleMessage(msg) {
        if (!msg || typeof msg !== 'object') return;
        if (msg.id && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else p.resolve(msg.result || {});
        } else if (msg.method && typeof opts.onEvent === 'function') {
          try { opts.onEvent(msg.method, msg.params || {}); } catch (e) { /* ignore */ }
        }
      }

      function drain() {
        while (buf.length >= 2) {
          const b0 = buf[0];
          const b1 = buf[1];
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let len = b1 & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            offset = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            len = buf.readUInt32BE(2) * 0x100000000 + buf.readUInt32BE(6);
            offset = 10;
          }
          let maskKey = null;
          if (masked) {
            if (buf.length < offset + 4) return;
            maskKey = buf.slice(offset, offset + 4);
            offset += 4;
          }
          if (buf.length < offset + len) return;
          let payload = Buffer.from(buf.slice(offset, offset + len));
          if (maskKey) for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3];
          buf = buf.slice(offset + len);

          if (opcode === 0x9) { // ping
            sendFrame(payload, 0xa);
          } else if (opcode === 0x8) { // close
            cleanup(new Error('CDP WebSocket closed'));
            return;
          } else if (opcode === 0x1 || opcode === 0x0) {
            fragments.push(payload);
            if (fin) {
              const text = Buffer.concat(fragments).toString('utf8');
              fragments = [];
              let msg;
              try { msg = JSON.parse(text); } catch (e) { msg = null; }
              if (msg) handleMessage(msg);
            }
          }
        }
      }

      function cleanup(err) {
        if (closed) return;
        closed = true;
        for (const p of pending.values()) p.reject(err || new Error('CDP WebSocket closed'));
        pending.clear();
        try { socket.end(); } catch (e) {}
      }

      socket.on('data', chunk => {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        drain();
      });
      socket.on('close', () => cleanup(new Error('CDP WebSocket closed')));
      socket.on('error', err => cleanup(err));

      settled = true;
      resolve({
        send,
        close() {
          try { sendFrame('', 0x8); } catch (e) {}
          setTimeout(() => cleanup(new Error('closed')), 50);
        },
        get closed() { return closed; }
      });
      if (head && head.length) drain();
    });

    req.end();
  });
}

module.exports = { connectCdp };
