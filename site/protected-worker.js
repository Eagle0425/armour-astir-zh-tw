/* global importScripts, ARMOUR_LOCKED */
importScripts('locked-config.js');
const config = ARMOUR_LOCKED;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const sessions = new Map();
const recoveries = new Map();
const origin = self.location.origin;
const envelope = 'MBL1';
const publicFiles = new Set([
  'unlock.css', 'unlock.js', 'locked-config.js', 'protected-worker.js', 'protected-session.js', 'robots.txt',
]);
const encryptedURL = name => config.base + '_locked/' + name + '?release=' + config.release;
const shell = () => fetch(config.base + 'index.html', {cache: 'no-store'});
const inside = url => url.origin === origin && url.pathname.startsWith(config.base);

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

async function decrypt(key, name) {
  const response = await fetch(encryptedURL(name));
  if (!response.ok) throw new Error('Encrypted file unavailable');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length < 32 || decoder.decode(bytes.subarray(0, 4)) !== envelope) {
    throw new Error('Invalid encrypted file');
  }
  return crypto.subtle.decrypt({
    name: 'AES-GCM', iv: bytes.subarray(4, 16), tagLength: 128,
    additionalData: encoder.encode(config.release + ':' + name),
  }, key, bytes.subarray(16));
}

async function sessionFromKey(encoded) {
  if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(encoded)) {
    throw new Error('Invalid key');
  }
  const raw = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  raw.fill(0);
  const entries = JSON.parse(decoder.decode(await decrypt(key, 'manifest.bin')));
  return {key, entries: new Map(entries)};
}

self.addEventListener('message', event => {
  if (event.data?.type !== 'UNLOCK' || !event.source?.id || !event.ports[0]) return;
  if (!inside(new URL(event.source.url))) return;
  const port = event.ports[0];
  event.waitUntil(sessionFromKey(event.data.key).then(session => {
    sessions.set(event.source.id, session);
    port.postMessage({ok: true});
  }).catch(() => port.postMessage({ok: false})).finally(() => port.close()));
});

async function askClient(clientId) {
  const client = await self.clients.get(clientId);
  if (!client || !inside(new URL(client.url))) return null;
  const channel = new MessageChannel();
  const encoded = await new Promise(resolve => {
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, 1500);
    channel.port1.onmessage = ({data}) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(data);
    };
    client.postMessage({type: 'REQUEST_KEY', release: config.release}, [channel.port2]);
  });
  if (!encoded) return null;
  const session = await sessionFromKey(encoded).catch(() => null);
  if (session) sessions.set(clientId, session);
  return session;
}

async function currentSession(event) {
  const id = event.replacesClientId || event.clientId;
  if (!id) return null;
  if (sessions.has(id)) return sessions.get(id);
  if (!recoveries.has(id)) {
    recoveries.set(id, askClient(id).finally(() => recoveries.delete(id)));
  }
  return recoveries.get(id);
}

function rangeResponse(bytes, headers, range) {
  const size = bytes.byteLength;
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const start = match?.[1] ? Number(match[1]) : Math.max(size - Number(match?.[2]), 0);
  const end = match?.[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!match || (!match[1] && !match[2]) || start >= size || start > end) {
    headers.set('Content-Range', 'bytes */' + size);
    headers.delete('Content-Length');
    return new Response(null, {status: 416, headers});
  }
  headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
  headers.set('Content-Length', String(end - start + 1));
  return new Response(bytes.slice(start, end + 1), {status: 206, headers});
}

async function respond(event, path) {
  const navigation = event.request.mode === 'navigate';
  const session = await currentSession(event);
  if (!session) return navigation ? shell() : new Response(null, {status: 403});

  const index = path.endsWith('/') || !path ? path + 'index.html' : path + '/index.html';
  const direct = session.entries.get(path);
  const entry = direct || session.entries.get(index);
  if (navigation && entry && !direct && path && !path.endsWith('/')) {
    const canonical = new URL(event.request.url);
    canonical.pathname += '/';
    return new Response(null, {
      status: 302,
      headers: {Location: canonical.href, 'Cache-Control': 'no-store'},
    });
  }
  if (navigation && event.resultingClientId) {
    sessions.set(event.resultingClientId, session);
  }
  const file = entry || (navigation && session.entries.get('404.html'));
  if (!file) return new Response(null, {status: 404});
  const [name, mime] = file;
  const bytes = await decrypt(session.key, name);
  const headers = new Headers({
    'Content-Type': mime, 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes',
    'Content-Length': String(bytes.byteLength), 'X-Content-Type-Options': 'nosniff',
  });
  if (event.request.method === 'HEAD') return new Response(null, {status: entry ? 200 : 404, headers});
  const range = event.request.headers.get('range');
  if (range && entry) return rangeResponse(bytes, headers, range);
  return new Response(bytes, {status: entry ? 200 : 404, headers});
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (!inside(url) || !['GET', 'HEAD'].includes(event.request.method)) return;
  let path;
  try {
    path = decodeURIComponent(url.pathname.slice(config.base.length));
  } catch {
    event.respondWith(new Response(null, {status: 400}));
    return;
  }
  if (publicFiles.has(path) || path.startsWith('_locked/')) return;
  event.respondWith(respond(event, path).catch(() => new Response(null, {status: 503})));
});
