import mongoose from 'mongoose';
import { connectDB } from './db.js';
import Article from './models/Article.js';
import { buildArticles } from './data/articles.js';

export async function seedIfEmpty({ force = false } = {}) {
  const count = await Article.countDocuments();
  if (count > 0 && !force) {
    console.log(`[seed] database already has ${count} articles, skipping`);
    return count;
  }
  if (force) await Article.deleteMany({});
  const docs = await Article.insertMany(buildArticles());
  console.log(`[seed] inserted ${docs.length} articles`);
  return docs.length;
}

if (process.argv[1] && process.argv[1].endsWith('seed.js')) {
  await connectDB();
  await seedIfEmpty({ force: process.argv.includes('--force') });
  await mongoose.disconnect();
  if (global.__mongoServer) await global.__mongoServer.stop();
}
