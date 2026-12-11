// Exercises the real proxy entrypoint with local sockets and synthetic credentials.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return server.address().port;
}

async function startProxy(t, trustedPeers, extra = {}) {
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    env: { ...process.env, PROXY_ADDRESS: '127.0.0.1', PROXY_PORT: String(port), PROXY_DESTINATION_MODE: 'any',
      PROXY_AUTH_USERNAME: 'fixture', PROXY_AUTH_PASSWORD: 'new-fixture', PROXY_AUTH_SECONDARY_PASSWORD: 'previous-fixture',
      PROXY_PROTOCOL_TRUSTED_PEERS: trustedPeers, ALLOWED_IPS: '', LOG_LEVEL: 'info',
      AUTH_FAIL_RATE_LIMIT_MAX_ATTEMPTS: '2', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const exited = once(child, 'close');
  t.after(async () => { child.kill(); await exited; });
  await Promise.race([
    new Promise(resolve => child.stdout.setEncoding('utf8').on('data', chunk => {
      if (chunk.includes('Sami LLM Proxy Server started')) resolve();
    })),
    exited.then(() => { throw Error('Proxy exited before startup: ' + stderr); }),
  ]);
  return port;
}

function proxyHeader(address, family = 'TCP4') {
  const relayDestination = family === 'TCP4' ? '192.0.2.10' : '2001:db8::10';
  return `PROXY ${family} ${address} ${relayDestination} 12345 8080\r\n`;
}

async function send(port, ...chunks) {
  const socket = connect({ port, host: '127.0.0.1' });
  socket.setTimeout(3000, () => socket.destroy(Error('Request timed out')));
  try {
    await once(socket, 'connect');
    for (const chunk of chunks) {
      socket.write(chunk);
      if (chunks.length > 1) await setImmediate();
    }
    let response = '';
    for await (const chunk of socket) {
      response += chunk;
      if (response.includes('\r\n')) return Number(response.match(/^HTTP\/1\.1 (\d+)/)?.[1]);
    }
    return null;
  } catch (error) {
    if (error.code === 'ECONNRESET' || error.code === 'EPIPE') return null;
    throw error;
  } finally { socket.destroy(); }
}

function request(method, target, password) {
  const address = method === 'CONNECT' ? target : 'http://' + target + '/';
  const auth = Buffer.from('fixture:' + password).toString('base64');
  return `${method} ${address} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: Basic ${auth}\r\nConnection: close\r\n\r\n`;
}

async function upstream(t) {
  const port = await listen(t, createServer(socket => {
    socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 2\r\n\r\nOK'));
  }));
  return '127.0.0.1:' + port;
}

test('ordinary HTTP listener keeps working with both passwords', { timeout: 10000 }, async t => {
  const target = await upstream(t);
  const port = await startProxy(t, '');
  assert.equal(await send(port, request('GET', target, 'new-fixture')), 200);
  assert.equal(await send(port, request('CONNECT', target, 'previous-fixture')), 200);
});

test('trusted relay addresses separate failed-login limits for HTTP and CONNECT', { timeout: 10000 }, async t => {
  const target = await upstream(t);
  const port = await startProxy(t, '::ffff:7f00:1');
  const first = proxyHeader('198.51.100.10'), second = proxyHeader('198.51.100.11');
  assert.equal(await send(port, first.slice(0, 10), first.slice(10) + request('GET', target, 'wrong')), 407);
  assert.equal(await send(port, first + request('CONNECT', target, 'wrong')), 407);
  assert.equal(await send(port, first + request('GET', target, 'new-fixture')), 429);
  assert.equal(await send(port, second + request('CONNECT', target, 'new-fixture')), 200);
  assert.equal(await send(port, second + request('GET', target, 'previous-fixture')), 200);
  assert.equal(await send(port, proxyHeader('2001:0db8:0::1', 'TCP6') + request('GET', target, 'wrong')), 407);
  assert.equal(await send(port, proxyHeader('2001:db8::1', 'TCP6') + request('GET', target, 'wrong')), 407);
  assert.equal(await send(port, proxyHeader('2001:db8::1', 'TCP6') + request('GET', target, 'new-fixture')), 429);
});

test('only trusted TCP peers can use address metadata', { timeout: 10000 }, async t => {
  const target = await upstream(t);
  const port = await startProxy(t, '192.0.2.20');
  assert.equal(await send(port, proxyHeader('198.51.100.10') + request('GET', target, 'new-fixture')), null);
});

test('opt-in mode requires a valid preface and uses its client address for the allowlist', { timeout: 10000 }, async t => {
  const target = await upstream(t);
  const port = await startProxy(t, '127.0.0.1', { ALLOWED_IPS: '198.51.100.11' });
  const http = request('GET', target, 'new-fixture');
  assert.equal(await send(port, http), null);
  assert.equal(await send(port, 'PROXY UNKNOWN\r\n' + http), null);
  assert.equal(await send(port, 'PROXY TCP4 198.51.100.11 192.0.2.10 70000 8080\r\n' + http), null);
  assert.equal(await send(port, 'P'.repeat(107)), null);
  assert.equal(await send(port, proxyHeader('198.51.100.10') + http), 403);
  assert.equal(await send(port, proxyHeader('198.51.100.11') + http), 200);
});
