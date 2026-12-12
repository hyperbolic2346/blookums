// Client for the art service on a Samsung Frame TV (tested on a 2022 LS03B, art API 6.0).
// The TV only offers a self-signed certificate, so it is not verified. LAN use only.
import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (v, fallback) => { try { return typeof v === 'string' ? JSON.parse(v) : (v ?? fallback); } catch { return fallback; } };

// A plain WebSocket client: the TV never answers Node's built-in one.
function openSocket(host, port, path, onText, onEnd) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const socket = tls.connect({ host, port, rejectUnauthorized: false }, () =>
      socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\n\r\n`));
    const send = (opcode, data) => {
      const payload = Buffer.from(data), mask = crypto.randomBytes(4);
      let head;
      if (payload.length < 126) head = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
      else if (payload.length < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 0xfe; head.writeUInt16BE(payload.length, 2); }
      else throw new Error('message too long');
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      socket.write(Buffer.concat([head, mask, payload]));
    };
    const fail = (e) => { reject(e); onEnd(e); };
    socket.setTimeout(120_000, () => socket.destroy(new Error('connection went quiet')));
    socket.on('error', fail);
    socket.on('close', () => fail(new Error('connection closed')));
    let buffer = Buffer.alloc(0), upgraded = false, parts = [];
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!upgraded) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) return;
        const status = buffer.subarray(0, end).toString().split('\r\n')[0];
        if (!status.includes(' 101 ')) return socket.destroy(new Error(status));
        upgraded = true;
        buffer = buffer.subarray(end + 4);
        resolve({ send: (t) => send(1, t), close: () => { try { send(8, Buffer.from([3, 232])); } catch { /* already gone */ } socket.end(); } });
      }
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 15, last = buffer[0] & 128;
        let size = buffer[1] & 127, offset = 2;
        if (size === 126) { if (buffer.length < 4) return; size = buffer.readUInt16BE(2); offset = 4; }
        else if (size === 127) { if (buffer.length < 10) return; size = Number(buffer.readBigUInt64BE(2)); offset = 10; }
        if (buffer.length < offset + size) return;
        const data = Buffer.from(buffer.subarray(offset, offset + size));
        buffer = buffer.subarray(offset + size);
        if (opcode === 9) send(10, data);
        else if (opcode === 8) socket.end();
        else if (opcode < 3) { parts.push(data); if (last) { const text = Buffer.concat(parts).toString(); parts = []; onText(text); } }
      }
    });
  });
}

export async function connectTv(ip) {
  const listeners = new Set();
  let socket, closed = false;
  const name = encodeURIComponent(Buffer.from('FramePhotos').toString('base64'));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket?.close(); reject(new Error('the art service did not answer (the TV may need a restart)')); }, 30_000);
    openSocket(ip, 8002, `/api/v2/channels/com.samsung.art-app?name=${name}`, (text) => {
      const message = json(text, {});
      if (message.event === 'ms.channel.ready') { clearTimeout(timer); resolve(); }
      if (message.event === 'ms.channel.timeOut') { clearTimeout(timer); reject(new Error('the TV refused the connection; it only accepts them from its own network')); }
      if (message.event === 'ms.channel.unauthorized') { clearTimeout(timer); reject(new Error('the TV refused this device; allow "FramePhotos" in its device list')); }
      if (message.event === 'd2d_service_message') { const data = json(message.data); if (data) for (const listen of [...listeners]) listen(data); }
    }, (e) => {
      clearTimeout(timer); reject(e);
      if (!closed) for (const listen of [...listeners]) listen({ connectionLost: e.message });
    }).then((s) => { socket = s; }, reject);
  });

  const waitFor = (matches, ms, what) => {
    const promise = new Promise((resolve, reject) => {
      const done = (fn, value) => { clearTimeout(timer); listeners.delete(listen); fn(value); };
      const timer = setTimeout(() => done(reject, new Error(`${what}: no answer from the TV`)), ms);
      const listen = (d) => {
        if (d.connectionLost) return done(reject, new Error(`${what}: ${d.connectionLost}`));
        if (matches(d)) done(resolve, d);
      };
      listeners.add(listen);
    });
    promise.catch(() => {}); // the caller still sees the error when it awaits
    return promise;
  };

  const request = async (name, fields = {}, { id = crypto.randomUUID(), event, ms = 20_000 } = {}) => {
    const reply = waitFor((d) => (d.request_id === id || d.id === id) && (d.event === 'error' || !event || d.event === event), ms, name);
    socket.send(JSON.stringify({ method: 'ms.channel.emit', params: { event: 'art_app_request', to: 'host', data: JSON.stringify({ request: name, id, request_id: id, ...fields }) } }));
    const data = await reply;
    if (data.event === 'error') throw new Error(`${name}: the TV answered with error ${data.error_code}`);
    return data;
  };

  return {
    request,
    close: () => { closed = true; socket.close(); },
    myPhotos: async () => json((await request('get_content_list', { category: null })).content_list, []).filter((i) => i.category_id === 'MY-C0002'),
    slideshow: () => request('get_slideshow_status'),
    shuffle: (minutes) => request('set_slideshow_status', { value: String(minutes), category_id: 'MY-C0002', type: 'shuffleslideshow' }),
    remove: (ids) => request('delete_image_list', { content_id_list: ids.map((content_id) => ({ content_id })) }, { ms: 60_000 }),
    // Returns the new content id. image_date comes back in the photo list, so it doubles as our fingerprint.
    async upload(jpeg, imageDate) {
      const id = crypto.randomUUID();
      const ready = await request('send_image', {
        file_type: 'jpg', file_size: jpeg.length, image_date: imageDate, matte_id: 'none', portrait_matte_id: 'none',
        conn_info: { d2d_mode: 'socket', connection_id: crypto.randomInt(4 * 1024 ** 3), id },
      }, { id, event: 'ready_to_use' });
      const target = json(ready.conn_info, {});
      // A 2022 Frame drops the transfer, and its art service can hang until a restart, if we connect at once.
      await sleep(1200);
      const added = waitFor((d) => d.event === 'image_added' || d.event === 'error', 60_000, 'upload');
      const header = Buffer.from(JSON.stringify({ num: 0, total: 1, fileLength: jpeg.length, fileName: 'photo', fileType: 'jpg', secKey: target.key, version: '0.0.1' }));
      const length = Buffer.alloc(4);
      length.writeUInt32BE(header.length);
      await new Promise((resolve, reject) => {
        const to = { host: ip, port: Number(target.port) };
        const s = target.secured ? tls.connect({ ...to, rejectUnauthorized: false }) : net.connect(to);
        s.setTimeout(60_000, () => s.destroy(new Error('the photo transfer stalled')));
        s.on('error', reject);
        s.once(target.secured ? 'secureConnect' : 'connect', () => s.end(Buffer.concat([length, header, jpeg]), resolve));
      });
      const result = await added;
      if (result.event === 'error') throw new Error(`upload: the TV answered with error ${result.error_code}`);
      return result.content_id;
    },
  };
}
