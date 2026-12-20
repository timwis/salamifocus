import http from 'node:http';
import type { Socket } from 'node:net';
import { parseArgs } from 'node:util';

// A pass-through HTTP proxy that tests can switch "offline", which drops open
// connections (including sync streams) and refuses new ones until switched
// back. It stands between a client and the app server, so the client stays
// running and keeps its local data while the server becomes unreachable.
// With --only, just requests under those path prefixes are cut off, so a web
// page can still load from the dev server while the app server is away.
// POST /offline?prefix=/some/path cuts off only requests under that path.
const { values } = parseArgs({
  options: {
    listen: { type: 'string' },
    control: { type: 'string' },
    target: { type: 'string' },
    only: { type: 'string' },
  },
});
const prefixes = values.only ? values.only.split(',') : ['/'];
const switched = (url: string | undefined) => prefixes.some((prefix) => (url ?? '/').startsWith(prefix));
const listenPort = Number(values.listen);
const controlPort = Number(values.control);
const target = new URL(values.target ?? 'http://127.0.0.1:3100');

let online = true;
// While offline, the paths cut off: everything the switch covers, or just one prefix.
let cut: string | null = null;
const sockets = new Set<Socket>();

const proxy = http.createServer((req, res) => {
  if (!switched(req.url)) return forward(req, res);
  if (!online && (cut === null || (req.url ?? '/').startsWith(cut))) return req.socket.destroy();
  const socket = req.socket;
  if (!sockets.has(socket)) {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  }
  forward(req, res);
});

function forward(req: http.IncomingMessage, res: http.ServerResponse) {
  const upstream = http.request(
    { host: target.hostname, port: target.port, method: req.method, path: req.url, headers: req.headers },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );
  upstream.on('error', () => res.destroy());
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}

const control = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://control');
  if (req.method === 'POST' && url.pathname === '/offline') {
    online = false;
    cut = url.searchParams.get('prefix');
    for (const socket of sockets) socket.destroy();
  } else if (req.method === 'POST' && url.pathname === '/online') {
    online = true;
    cut = null;
  } else if (url.pathname !== '/') {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ online }));
});

proxy.listen(listenPort, '0.0.0.0');
control.listen(controlPort, '0.0.0.0', () => {
  console.log(`network switch: :${listenPort} -> ${target.origin}, control on :${controlPort}`);
});
