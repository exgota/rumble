#!/usr/bin/env node
// Local stand-in for `wrangler dev`: serves the real worker entry, MatchmakerDO and RumbleRoomDO
// from worker/src/index.ts over plain HTTP and WebSockets, with in-memory Durable Object state.
// No Cloudflare login, no dependencies beyond Node and the repo's esbuild.
//
//   node worker/local_server.mjs [--port=8787] [--host=127.0.0.1]
//   then open the game with ?server=ws://127.0.0.1:8787
//
// Import `startLocalMatchServer` to run it inside a test.
import './register_typescript.mjs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const worker = await import(new URL('./src/index.ts', import.meta.url).href);

// ------------------------------------------------------------------ Durable Object runtime
class MemoryStorage {
  map = new Map();
  alarm = null;
  async get(key) {
    return structuredClone(this.map.get(key));
  }
  async put(key, value) {
    this.map.set(key, structuredClone(value));
  }
  async delete(key) {
    return this.map.delete(key);
  }
  async setAlarm(time) {
    this.alarm = time;
  }
  async getAlarm() {
    return this.alarm;
  }
  async deleteAlarm() {
    this.alarm = null;
  }
}

class ObjectState {
  storage = new MemoryStorage();
  sockets = new Set();
  object = null;
  acceptWebSocket(socket) {
    socket.owner = this;
    this.sockets.add(socket);
  }
  getWebSockets() {
    return [...this.sockets].filter((socket) => !socket.closed);
  }
  async blockConcurrencyWhile(callback) {
    return callback();
  }
}

/** The room's end of a socket; frames go to the bridged TCP connection. */
class ServerEndSocket {
  attachment = null;
  closed = false;
  owner = null;
  connection = null;
  send(data) {
    if (this.closed) throw new Error('socket closed');
    this.connection?.sendText(data);
  }
  close(code = 1000, reason = '') {
    if (this.closed) return;
    this.closed = true;
    this.owner?.sockets.delete(this);
    this.connection?.closeFromServer(code, reason);
  }
  serializeAttachment(value) {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return structuredClone(this.attachment);
  }
}

globalThis.WebSocketPair = class {
  constructor() {
    const server = new ServerEndSocket();
    this[0] = { server };
    this[1] = server;
  }
};
const NativeResponse = globalThis.Response;
globalThis.Response = class extends NativeResponse {
  constructor(body, init = {}) {
    super(body, { ...init, status: init.status === 101 ? 200 : init.status });
    this.webSocket = init.webSocket ?? null;
    this.upgraded = init.status === 101;
  }
  static json(data, init) {
    return NativeResponse.json(data, init);
  }
};

class Namespace {
  objects = new Map();
  constructor(create) {
    this.create = create;
  }
  idFromName(name) {
    return name;
  }
  get(name) {
    let entry = this.objects.get(name);
    if (!entry) {
      const state = new ObjectState();
      state.object = this.create(state);
      entry = { state, object: state.object };
      this.objects.set(name, entry);
    }
    return { fetch: (request) => entry.object.fetch(request) };
  }
}

// ------------------------------------------------------------------ minimal RFC 6455 server side
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function frame(opcode, payload) {
  const length = payload.length;
  const header = length < 126 ? Buffer.from([0x80 | opcode, length]) : length < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  if (length >= 126 && length < 65536) {
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else if (length >= 65536) {
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

class BridgedConnection {
  buffer = Buffer.alloc(0);
  fragments = [];
  open = true;
  constructor(tcp, server) {
    this.tcp = tcp;
    this.server = server;
    server.connection = this;
    tcp.on('data', (chunk) => this.receive(chunk));
    tcp.on('close', () => this.lost());
    tcp.on('error', () => this.lost());
  }
  sendText(text) {
    if (this.open) this.tcp.write(frame(1, Buffer.from(text)));
  }
  closeFromServer(code, reason) {
    if (!this.open) return;
    this.open = false;
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
    payload.writeUInt16BE(code, 0);
    payload.write(reason, 2);
    this.tcp.end(frame(8, payload));
  }
  lost() {
    if (this.server.closed) return;
    this.open = false;
    this.server.closed = true;
    const state = this.server.owner;
    state?.sockets.delete(this.server);
    void state?.object.webSocketClose(this.server, 1006, 'connection lost', false);
  }
  receive(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 2) return;
      const fin = (this.buffer[0] & 0x80) !== 0;
      const opcode = this.buffer[0] & 0x0f;
      let length = this.buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const masked = (this.buffer[1] & 0x80) !== 0;
      const maskOffset = offset;
      if (masked) offset += 4;
      if (this.buffer.length < offset + length) return;
      const payload = Buffer.from(this.buffer.subarray(offset, offset + length));
      if (masked) for (let index = 0; index < payload.length; index++) payload[index] ^= this.buffer[maskOffset + (index % 4)];
      this.buffer = this.buffer.subarray(offset + length);
      if (opcode === 8) {
        if (this.open) this.tcp.end(frame(8, payload.subarray(0, 2)));
        this.open = false;
        this.lost();
        return;
      }
      if (opcode === 9) {
        this.tcp.write(frame(10, payload));
        continue;
      }
      if (opcode === 10) continue;
      this.fragments.push(payload);
      if (!fin) continue;
      const message = Buffer.concat(this.fragments).toString('utf8');
      this.fragments = [];
      const state = this.server.owner;
      if (state && !this.server.closed) void state.object.webSocketMessage(this.server, message);
    }
  }
}

// ------------------------------------------------------------------ server
export async function startLocalMatchServer({ port = 8787, host = '127.0.0.1', allowedOrigins = '' } = {}) {
  const env = { ALLOWED_ORIGINS: allowedOrigins };
  env.RUMBLE_ROOM = new Namespace((state) => new worker.RumbleRoomDO(state, env));
  env.MATCHMAKER = new Namespace((state) => new worker.MatchmakerDO(state, env));

  const toRequest = (incoming, body) => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) if (typeof value === 'string') headers.set(name, value);
    const init = { method: incoming.method, headers };
    if (body && body.length && incoming.method !== 'GET' && incoming.method !== 'HEAD') init.body = body;
    return new Request(`http://${incoming.headers.host ?? `${host}:${port}`}${incoming.url}`, init);
  };

  const server = createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    try {
      const response = await worker.default.fetch(toRequest(incoming, Buffer.concat(chunks)), env);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      outgoing.writeHead(500, { 'content-type': 'text/plain' });
      outgoing.end(String(error?.stack ?? error));
    }
  });

  server.on('upgrade', async (incoming, tcp) => {
    try {
      const response = await worker.default.fetch(toRequest(incoming), env);
      if (!response.upgraded || !response.webSocket) {
        const text = await response.text();
        tcp.end(`HTTP/1.1 ${response.status} Refused\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
        return;
      }
      const accept = createHash('sha1').update(`${incoming.headers['sec-websocket-key']}${GUID}`).digest('base64');
      tcp.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      tcp.setNoDelay(true);
      new BridgedConnection(tcp, response.webSocket.server);
    } catch (error) {
      tcp.destroy(error);
    }
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  const address = server.address();
  const url = `http://${host}:${address.port}`;
  return {
    url,
    env,
    /** Room objects by room id, for tests. */
    rooms: () => [...env.RUMBLE_ROOM.objects.entries()].map(([room, entry]) => ({ room, object: entry.object })),
    matchmakers: () => [...env.MATCHMAKER.objects.entries()].map(([name, entry]) => ({ name, object: entry.object })),
    close: () =>
      new Promise((resolve) => {
        for (const namespace of [env.RUMBLE_ROOM, env.MATCHMAKER])
          for (const { state } of namespace.objects.values()) for (const socket of state.sockets) socket.close(1001, 'server stopping');
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = Object.fromEntries(process.argv.slice(2).map((arg) => arg.replace(/^--/, '').split('=')));
  const running = await startLocalMatchServer({ port: Number(args.port ?? 8787), host: args.host ?? '127.0.0.1' });
  console.log(`Rumble match server (local) on ${running.url}/api/match  ·  open the game with ?server=${running.url.replace('http', 'ws')}`);
}
