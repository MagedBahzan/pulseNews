import mongoose from 'mongoose';
import { config } from './config.js';
import { LOCAL_URI, LOCAL_PORT, DB_PATH, startLocalMongo } from './localMongo.js';

// Never print credentials embedded in a connection string.
function redactUri(uri) {
  return String(uri).replace(/^(mongodb(?:\+srv)?:\/\/)[^@/\s]+@/i, '$1***@');
}

function redactMessage(message) {
  return String(message).replace(/(mongodb(?:\+srv)?:\/\/)[^@\s]+@/gi, '$1***@');
}

async function tryConnect(uri, timeout = 2500) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: timeout });
}

async function startInMemoryMongo() {
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  // 8.x binaries fail to start on this Windows 10 host (missing DLL exports)
  const mem = await MongoMemoryServer.create({
    binary: { version: config.memoryMongoVersion },
    instance: { dbName: config.localDbName },
  });
  await mongoose.connect(mem.getUri(config.localDbName));
  global.__mongoServer = mem;
  console.log('[db] connected to in-memory MongoDB (data is lost on exit)');
}

export async function connectDB() {
  const uris = [...new Set([config.mongoUri, config.isProduction ? '' : LOCAL_URI].filter(Boolean))];

  for (const uri of uris) {
    try {
      await tryConnect(uri);
      console.log(`[db] connected to ${redactUri(uri)}`);
      return;
    } catch (err) {
      console.warn(`[db] could not connect to ${redactUri(uri)}: ${redactMessage(err.message)}`);
    }
  }

  if (config.mongoAutostart) {
    console.log(`[db] starting local MongoDB on 127.0.0.1:${LOCAL_PORT} (dbpath: ${DB_PATH})...`);
    try {
      await startLocalMongo();
      await tryConnect(LOCAL_URI);
      console.log(`[db] connected to local MongoDB at ${redactUri(LOCAL_URI)}`);
      return;
    } catch (err) {
      console.warn(`[db] local mongod unavailable: ${redactMessage(err.message)}`);
    }
  }

  if (config.isProduction) {
    throw new Error('MongoDB is unreachable. Check MONGODB_URI and network access; in-memory fallback is disabled in production.');
  }

  console.log('[db] falling back to in-memory MongoDB (mongodb-memory-server)...');
  await startInMemoryMongo();
}
