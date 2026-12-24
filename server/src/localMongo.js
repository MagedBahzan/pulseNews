import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { config, SERVER_ROOT } from './config.js';

export const LOCAL_PORT = config.mongoPort;
export const LOCAL_URI = `mongodb://127.0.0.1:${LOCAL_PORT}/${config.localDbName}`;
export const DB_PATH = path.join(SERVER_ROOT, 'data', 'db');

const LOG_PATH = path.join(SERVER_ROOT, 'data', 'mongod.log');
const BIN_PATH = path.join(SERVER_ROOT, 'bin', process.platform === 'win32' ? 'mongod.exe' : 'mongod');

function waitForPort(port, host = '127.0.0.1', timeout = 800) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
  });
}

export function isLocalMongoRunning() {
  return waitForPort(LOCAL_PORT);
}

let child = null;

export async function startLocalMongo({ timeoutMs = 20000 } = {}) {
  if (await isLocalMongoRunning()) return null;

  if (!fs.existsSync(BIN_PATH)) {
    throw new Error(`mongod binary not found at ${BIN_PATH}`);
  }
  fs.mkdirSync(DB_PATH, { recursive: true });

  child = spawn(
    BIN_PATH,
    [
      '--dbpath',
      DB_PATH,
      '--port',
      String(LOCAL_PORT),
      '--bind_ip',
      '127.0.0.1',
      '--logpath',
      LOG_PATH,
      '--logappend',
    ],
    { stdio: 'ignore', windowsHide: true }
  );
  child.on('exit', (code, signal) => {
    if (code !== 0 && code !== null) {
      console.error(`[mongo] mongod exited unexpectedly (code ${code}, signal ${signal})`);
    }
    child = null;
  });
  process.once('exit', () => {
    if (child) child.kill();
  });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await waitForPort(LOCAL_PORT, '127.0.0.1', 400)) return child;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`mongod did not start listening on 127.0.0.1:${LOCAL_PORT} within ${timeoutMs}ms`);
}
