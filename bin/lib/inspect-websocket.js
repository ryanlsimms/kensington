// A frame header is made of bit fields, read and written with bitwise operators.
/* eslint-disable no-bitwise */
import { createHash } from 'node:crypto';

// The smallest WebSocket server side the bridge needs, on node:http's upgrade event, so the bridge
// keeps no dependencies. A browser page holds one socket open to hear requests. Playwright does not
// count a WebSocket as network activity, so a page with inspect on still reaches 'networkidle',
// which an open EventSource stream never lets it do. The page sends its answers in POSTs, so this
// side only sends text frames and reads the control frames a browser sends, ping and close.

const ACCEPT_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
// A browser sends only control frames here, whose payload is at most 125 bytes, so anything
// larger ends the connection.
const MAX_FRAME_BYTES = 125;
const OPCODE_TEXT = 0x1;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;

function frame(opcode, payload = Buffer.alloc(0)) {
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

// Opcodes RFC 6455 defines. Any other is a protocol error.
const KNOWN_OPCODES = [0x0, OPCODE_TEXT, 0x2, OPCODE_CLOSE, OPCODE_PING, OPCODE_PONG];
// Status codes for a close frame.
const CLOSE_NORMAL = 1000;
// The header of every frame the reader accepts, a 7-bit length and a mask key.
const HEADER_BYTES = 6;

// The code to answer a peer's close frame with. Its own, unless that is one a frame must not carry.
function replyCode(code) {
  const valid = code >= 1000 && code <= 4999 && ![1004, 1005, 1006, 1015].includes(code);
  return valid ? code : CLOSE_NORMAL;
}

function closePayload(code) {
  const payload = Buffer.alloc(2);
  payload.writeUInt16BE(code, 0);
  return payload;
}

// Collects the bytes a client sends until a whole frame is in. Every frame the reader accepts is
// at most a 6-byte header and MAX_FRAME_BYTES, so the bytes waiting are joined on each chunk.
function createFrameReader() {
  let pending = Buffer.alloc(0);

  // The header of the frame at the front, undefined while more bytes are needed, or null when
  // the frame breaks the protocol or is too large.
  function header() {
    if (pending.length < 2) {
      return undefined;
    }
    const fin = (pending[0] & 0x80) !== 0;
    const reserved = pending[0] & 0x70;
    const opcode = pending[0] & 0x0f;
    const masked = (pending[1] & 0x80) !== 0;
    const length = pending[1] & 0x7f;
    // A client masks every frame, sets no reserved bit, and sends each control frame whole. The
    // length codes 126 and 127 announce a longer frame, which is refused like any other too large.
    if (!masked || reserved !== 0 || !KNOWN_OPCODES.includes(opcode)) {
      return null;
    }
    if ((opcode >= OPCODE_CLOSE && !fin) || length > MAX_FRAME_BYTES) {
      return null;
    }
    return { opcode, length, offset: HEADER_BYTES };
  }

  // Adds a chunk and returns the whole frames now in, or null on a protocol error.
  function push(chunk) {
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    const frames = [];
    for (;;) {
      const next = header();
      if (next === null) {
        return null;
      }
      if (next === undefined || pending.length < next.offset + next.length) {
        return frames;
      }
      const mask = pending.subarray(next.offset - 4, next.offset);
      const payload = Buffer.from(pending.subarray(next.offset, next.offset + next.length));
      for (let i = 0; i < payload.length; i++) {
        payload[i] ^= mask[i % 4];
      }
      frames.push({ opcode: next.opcode, payload });
      pending = pending.subarray(next.offset + next.length);
    }
  }

  return { push };
}

/**
 * Refuses an upgrade request with the HTTP status given, such as '400 Bad Request', and ends the
 * socket.
 * @param {import('node:net').Socket} socket
 * @param {string} status
 * @returns {void}
 */
export function refuseUpgrade(socket, status) {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/**
 * Completes a WebSocket handshake on an upgraded socket. Returns a channel with send(text),
 * ping(), and close(), or undefined after answering 400 when the request is no WebSocket
 * handshake. `onClose` runs once when the connection ends, from either side.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:net').Socket} socket
 * @param {() => void} onClose
 * @returns {{ send: (text: string) => void, ping: () => void, close: () => void } | undefined}
 */
export function acceptWebSocket(req, socket, onClose) {
  const key = req.headers['sec-websocket-key'];
  const upgrade = String(req.headers.upgrade ?? '').toLowerCase();
  if (typeof key !== 'string' || upgrade !== 'websocket' || req.headers['sec-websocket-version'] !== '13') {
    refuseUpgrade(socket, '400 Bad Request');
    return undefined;
  }
  const accept = createHash('sha1').update(`${key}${ACCEPT_GUID}`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  let closed = false;
  const reader = createFrameReader();
  function finish() {
    if (!closed) {
      closed = true;
      onClose();
    }
  }
  // Sends a close frame with the status code given and ends the connection. Nothing the peer
  // sends after it is read.
  function close(code = CLOSE_NORMAL) {
    if (closed || socket.destroyed) {
      finish();
      return;
    }
    socket.end(frame(OPCODE_CLOSE, closePayload(code)));
    // A peer that never answers the close frame is let go after a moment.
    setTimeout(() => { socket.destroy(); }, 1000).unref();
    finish();
  }
  function read(chunk) {
    if (closed) {
      return;
    }
    const frames = reader.push(chunk);
    if (frames === null) {
      socket.destroy();
      finish();
      return;
    }
    for (const { opcode, payload } of frames) {
      if (opcode === OPCODE_CLOSE) {
        // The reply carries the peer's own status code, or 1000 when it sent none.
        close(payload.length >= 2 ? replyCode(payload.readUInt16BE(0)) : CLOSE_NORMAL);
        return;
      }
      if (opcode === OPCODE_PING) {
        socket.write(frame(OPCODE_PONG, payload));
      }
    }
  }
  socket.on('data', chunk => {
    try {
      read(chunk);
    } catch {
      socket.destroy();
      finish();
    }
  });
  // An upgraded socket stays half open. A peer that ends its side without a close frame is gone,
  // so the tab goes at once instead of at the next keepalive.
  socket.on('end', () => {
    socket.destroy();
    finish();
  });
  socket.on('error', finish);
  socket.on('close', finish);
  return {
    send(text) {
      if (!closed && !socket.destroyed) {
        socket.write(frame(OPCODE_TEXT, Buffer.from(text, 'utf8')));
      }
    },
    ping() {
      if (!closed && !socket.destroyed) {
        socket.write(frame(OPCODE_PING));
      }
    },
    close() {
      close(CLOSE_NORMAL);
    },
  };
}
