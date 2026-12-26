import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { config, SERVER_ROOT } from './config.js';

const ENV_PATH = path.join(SERVER_ROOT, '.env');

// Never print credentials embedded in a connection string.
export function redactUri(uri) {
  return String(uri).replace(/^(mongodb(?:\+srv)?:\/\/)[^@/\s]+@/i, '$1***@');
}

function redactMessage(message) {
  return String(message).replace(/(mongodb(?:\+srv)?:\/\/)[^@\s]+@/gi, '$1***@');
}

export async function connectDB() {
  if (!config.mongoUri) {
    throw new Error('MONGODB_URI is missing. Add your local MongoDB connection string to server/.env.');
  }
  try {
    await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 });
  } catch (err) {
    throw new Error(
      `Could not connect to MongoDB at ${redactUri(config.mongoUri)}. ` +
        'Make sure your local MongoDB server is running (check it in MongoDB Compass or start the MongoDB service), ' +
        `then try again. (${redactMessage(err.message)})`
    );
  }
  console.log(`[db] connected to ${redactUri(config.mongoUri)}`);
}

// Rewrites only the MONGODB_URI line so restarts keep using the switched database.
export function writeMongoUriToEnv(uri) {
  const line = `MONGODB_URI=${uri}`;
  let content = '';
  try {
    content = fs.readFileSync(ENV_PATH, 'utf8');
  } catch {
    content = '';
  }
  if (/^MONGODB_URI=.*$/m.test(content)) {
    content = content.replace(/^MONGODB_URI=.*$/m, line);
  } else {
    content = (content ? `${content.replace(/\s*$/, '')}\n` : '') + `${line}\n`;
  }
  fs.mkdirSync(path.dirname(ENV_PATH), { recursive: true });
  fs.writeFileSync(ENV_PATH, content.endsWith('\n') ? content : `${content}\n`);
}

// Switches the live Mongoose connection (used by the website) to another database.
export async function switchDatabase(uri) {
  if (typeof uri !== 'string' || !/^mongodb(\+srv)?:\/\/[^\s]+$/i.test(uri)) {
    throw new Error('Invalid MongoDB connection URI.');
  }
  let probe;
  try {
    probe = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 5000 }).asPromise();
  } catch (err) {
    throw new Error(
      `Could not connect to the new MongoDB database at ${redactUri(uri)}. ` +
        `Make sure the server is running, then try again. (${redactMessage(err.message)})`
    );
  }
  await probe.close().catch(() => {});

  const previous = config.mongoUri;
  await mongoose.disconnect();
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  } catch (err) {
    await mongoose.connect(previous, { serverSelectionTimeoutMS: 5000 }).catch(() => {});
    throw new Error(`Could not switch to the new MongoDB database. (${redactMessage(err.message)})`);
  }
  config.mongoUri = uri;
  console.log(`[db] switched to ${redactUri(uri)}`);
  return { database: mongoose.connection.name, articles: await mongoose.connection.db.collection('articles').countDocuments().catch(() => 0) };
}
