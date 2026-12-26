import mongoose from 'mongoose';
import { config } from './config.js';

// Never print credentials embedded in a connection string.
function redactUri(uri) {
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
