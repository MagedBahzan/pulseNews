import {
  startLocalMongo,
  isLocalMongoRunning,
  LOCAL_URI,
  DB_PATH,
} from './src/localMongo.js';

if (await isLocalMongoRunning()) {
  console.log(`[mongo] MongoDB is already running at ${LOCAL_URI}`);
  process.exit(0);
}

console.log(`[mongo] starting local MongoDB v7 at ${LOCAL_URI}`);
console.log(`[mongo] data directory: ${DB_PATH}`);

let child;
try {
  child = await startLocalMongo();
} catch (err) {
  console.error(`[mongo] failed to start: ${err.message}`);
  process.exit(1);
}

console.log(`[mongo] ready at ${LOCAL_URI}  (press Ctrl+C to stop)`);

if (child) {
  const shutdown = () => {
    console.log('\n[mongo] stopping...');
    child.kill();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  child.on('exit', () => process.exit(0));
  setInterval(() => {}, 1 << 30);
}
