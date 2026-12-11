// Accepts original client addresses from a trusted PROXY protocol v1 relay.
import type { Server as HttpServer } from 'node:http';
import { createServer, isIP, SocketAddress, type Socket } from 'node:net';

// The v1 specification allows at most 107 bytes, including CRLF.
const MAX_V1_HEADER_BYTES = 107;
const forwardedAddresses = new WeakMap<Socket, string>();

function normalizeAddress(address: string | undefined): string | undefined {
  if (!address || address.includes('%')) return undefined;
  const family = isIP(address);
  if (family === 4) return address;
  if (family !== 6) return undefined;
  const ip = new SocketAddress({ address, family: 'ipv6' }).address;
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

function readClientAddress(header: Buffer): string | undefined {
  const match = /^PROXY (TCP[46]) ([^ ]+) ([^ ]+) ([0-9]{1,5}) ([0-9]{1,5})\r\n$/.exec(header.toString('latin1'));
  if (!match) return undefined;
  const [, protocol, source, destination, sourcePort, destinationPort] = match;
  const family = protocol === 'TCP4' ? 4 : 6;
  if (isIP(source) !== family || isIP(destination) !== family || !normalizeAddress(destination) ||
      Number(sourcePort) > 65535 || Number(destinationPort) > 65535) return undefined;
  return normalizeAddress(source);
}

export function proxyClientAddress(socket: Socket): string {
  return forwardedAddresses.get(socket) ?? (socket.remoteAddress || 'unknown');
}

export function createProxyProtocolListener(httpServer: HttpServer, configuredPeers: string) {
  const peers = configuredPeers.split(',').map(peer => normalizeAddress(peer.trim()));
  if (peers.some(peer => !peer)) throw new Error('PROXY_PROTOCOL_TRUSTED_PEERS must contain comma-separated IP addresses');
  const trustedPeers = new Set(peers);
  const pending = new Set<Socket>();
  const listener = createServer({ pauseOnConnect: true }, socket => {
    const peer = normalizeAddress(socket.remoteAddress);
    if (!peer || !trustedPeers.has(peer)) {
      socket.destroy();
      return;
    }

    pending.add(socket);
    const header = Buffer.alloc(MAX_V1_HEADER_BYTES);
    let length = 0;
    const deadline = httpServer.headersTimeout > 0
      ? setTimeout(() => socket.destroy(), httpServer.headersTimeout).unref()
      : undefined;
    const finish = () => {
      clearTimeout(deadline);
      pending.delete(socket);
    };
    const onError = () => socket.destroy();
    socket.once('close', finish);
    socket.on('error', onError);
    socket.on('data', onData);
    socket.resume();

    function onData(chunk: Buffer) {
      const remaining = MAX_V1_HEADER_BYTES - length;
      const newline = chunk.subarray(0, remaining).indexOf(0x0a);
      if (newline === -1 && chunk.length >= remaining) {
        socket.destroy();
        return;
      }
      const end = newline === -1 ? chunk.length : newline + 1;
      chunk.copy(header, length, 0, end);
      length += end;
      if (newline === -1) return;

      const address = readClientAddress(header.subarray(0, length));
      if (!address) {
        socket.destroy();
        return;
      }
      // Hand over the same socket, including any HTTP bytes received with the preface.
      socket.pause();
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', finish);
      finish();
      forwardedAddresses.set(socket, address);
      if (end < chunk.length) socket.unshift(chunk.subarray(end));
      httpServer.emit('connection', socket);
      socket.resume();
    }
  });
  listener.on('listening', () => httpServer.emit('listening'));
  return {
    listener,
    closePending() {
      for (const socket of pending) socket.destroy();
    },
  };
}
