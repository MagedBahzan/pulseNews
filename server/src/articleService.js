import mongoose from 'mongoose';
import { config } from './config.js';
import { requireDb, displayHost } from './db.js';
import { CATEGORIES } from './data/articles.js';

export const ARTICLE_COLUMNS = 'articles';
export const MAX_GALLERY = 12;
const REVIEW_STATUSES = ['pending', 'rejected'];
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,159}$/i;

const iso = (d) => (d instanceof Date ? d.toISOString() : d ? new Date(d).toISOString() : null);
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const slugify = (text) =>
  String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export function articleStatus(doc) {
  return REVIEW_STATUSES.includes(doc?.status) ? doc.status : 'published';
}

// ---------- URL safety ----------

function isPrivateIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const parts = m.slice(1).map(Number);
  if (parts.some((n) => n > 255)) return true;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateIpv6(host) {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (!h.includes(':')) return false;
  if (h === '::' || h === '::1') return true;
  if (h.startsWith('::ffff:')) {
    const tail = h.slice(7);
    if (tail.includes('.')) return isPrivateIpv4(tail);
    const m = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (m) {
      const hi = parseInt(m[1], 16);
      const lo = parseInt(m[2], 16);
      return isPrivateIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return true;
  }
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(h);
}

// Only public http(s) image URLs are accepted so article content cannot make browsers probe local services.
export function isPublicHttpUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > 2048 || /[\s"'<>\\]/.test(raw)) return false;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (isPrivateIpv4(host) || isPrivateIpv6(host)) return false;
  return true;
}

// ---------- mapping ----------

export function toGallery(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && typeof item.url === 'string')
    .map((item) => ({ url: item.url, caption: typeof item.caption === 'string' ? item.caption : '' }));
}

export function toListItem(doc) {
  return {
    id: String(doc._id),
    title: doc.title,
    slug: doc.slug,
    summary: doc.summary,
    category: doc.category,
    author: doc.author,
    image: doc.image || '',
    tags: doc.tags || [],
    views: doc.views || 0,
    featured: Boolean(doc.featured),
    publishedAt: iso(doc.publishedAt),
    updatedAt: iso(doc.updatedAt),
    status: articleStatus(doc),
    submittedBy: doc.submittedByName || null,
    submittedAt: iso(doc.submittedAt),
    reviewedBy: doc.reviewedBy || null,
    reviewedAt: iso(doc.reviewedAt),
    rejectionReason: doc.rejectionReason || '',
    createdBy: doc.createdBy || null,
    createdByName: doc.createdByName || null,
    pendingRevision: doc.pendingRevision
      ? {
          submittedBy: doc.pendingRevision.submittedByName || null,
          submittedAt: iso(doc.pendingRevision.submittedAt),
        }
      : null,
  };
}

export function toRevision(doc) {
  const rev = doc.pendingRevision;
  if (!rev) return null;
  return {
    title: rev.title,
    slug: rev.slug,
    summary: rev.summary,
    content: rev.content || '',
    category: rev.category,
    author: rev.author,
    image: rev.image || '',
    gallery: toGallery(rev.gallery),
    tags: rev.tags || [],
    submittedBy: rev.submittedByName || null,
    submittedAt: iso(rev.submittedAt),
  };
}

export function toFullArticle(doc) {
  return {
    ...toListItem(doc),
    content: doc.content || '',
    gallery: toGallery(doc.gallery),
    createdAt: iso(doc.createdAt),
    pendingRevision: toRevision(doc),
  };
}

// ---------- validation ----------

function cleanContentVersion(raw) {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function validateArticle(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const errors = [];
  const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));

  const title = str(raw.title).replace(/\s+/g, ' ').trim();
  const summary = str(raw.summary).replace(/\s+/g, ' ').trim();
  const content = cleanContentVersion(raw.content);
  const category = str(raw.category).trim();
  const author = str(raw.author).replace(/\s+/g, ' ').trim();
  const image = str(raw.image).trim();
  const slugInput = str(raw.slug).trim().slice(0, 160);
  const tags = (Array.isArray(raw.tags) ? raw.tags : [])
    .map((t) => str(t).trim().replace(/^#+/, ''))
    .filter(Boolean);

  const gallery = [];
  for (const item of (Array.isArray(raw.gallery) ? raw.gallery : []).slice(0, MAX_GALLERY)) {
    const url = str(item?.url).trim();
    if (!url) continue;
    if (!isPublicHttpUrl(url)) {
      errors.push('Every gallery image needs a public image URL starting with http:// or https:// (local and private addresses are not allowed).');
      continue;
    }
    gallery.push({ url, caption: str(item?.caption).replace(/\s+/g, ' ').trim().slice(0, 160) });
  }

  if (!title) errors.push('Title is required.');
  else if (title.length > 160) errors.push('Title must be 160 characters or fewer.');
  if (!category) errors.push('Please choose a category.');
  else if (category.length > 40) errors.push('Category must be 40 characters or fewer.');
  if (!author) errors.push('Author is required.');
  else if (author.length > 80) errors.push('Author must be 80 characters or fewer.');
  if (!summary) errors.push('Summary is required.');
  else if (summary.length > 400) errors.push('Summary must be 400 characters or fewer.');
  if (content.length < 40) errors.push('Content must be at least 40 characters.');
  else if (content.length > 60000) errors.push('Content is too long (60,000 characters max).');
  if (image && !isPublicHttpUrl(image)) {
    errors.push('Cover image URL must be a public address starting with http:// or https:// (local and private addresses are not allowed).');
  }

  const imageBlock = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;
  for (const chunk of content.split(/\n\s*\n/)) {
    const match = chunk.trim().match(imageBlock);
    if (match && !isPublicHttpUrl(match[2])) {
      errors.push('Article content contains an image URL that is not a public http(s) address.');
      break;
    }
  }

  const publishedAt = raw.publishedAt ? new Date(raw.publishedAt) : new Date();
  if (Number.isNaN(publishedAt.getTime())) errors.push('Published date is invalid.');

  if (errors.length) throw Object.assign(new Error(errors.join(' ')), { status: 400 });

  return {
    title,
    summary,
    content,
    category,
    author,
    image,
    gallery,
    tags: [...new Set(tags.map((t) => t.toLowerCase()))].slice(0, 12),
    featured: Boolean(raw.featured),
    publishedAt,
    slugInput,
  };
}

// ---------- data access ----------

const articles = () => requireDb().collection(ARTICLE_COLUMNS);

async function uniqueSlug(col, base, excludeId) {
  let slug = base || 'article';
  let n = 2;
  for (;;) {
    const query = { slug };
    if (excludeId) query._id = { $ne: excludeId };
    const existing = await col.findOne(query, { projection: { _id: 1 } });
    if (!existing) return slug;
    slug = `${base}-${n++}`.slice(0, 160);
  }
}

export async function listCategories() {
  const docs = await articles()
    .aggregate([{ $group: { _id: '$category', count: { $sum: 1 } } }, { $sort: { count: -1 } }], { maxTimeMS: 3000 })
    .toArray();
  const counts = new Map(docs.map((d) => [d._id, d.count]));
  const ordered = [...CATEGORIES];
  for (const d of docs) if (d._id && !ordered.includes(d._id)) ordered.push(d._id);
  return ordered.map((name) => ({ name, count: counts.get(name) || 0 }));
}

function canReview(ctx) {
  return ctx.role === 'owner' || ctx.role === 'moderator';
}

function reviewFilter(scope = {}) {
  return { ...scope, $or: [{ status: 'pending' }, { pendingRevision: { $ne: null } }] };
}

export async function studioStatus(ctx) {
  const db = requireDb();
  const col = articles();
  const scope = canReview(ctx) ? {} : { createdBy: ctx.id };
  const [articleCount, categories, featured, pending, colls] = await Promise.all([
    col.countDocuments(scope),
    col.distinct('category', scope),
    col.countDocuments({ ...scope, featured: true }),
    col.countDocuments(reviewFilter(scope)),
    db.listCollections({}, { nameOnly: true }).toArray().catch(() => []),
  ]);
  const dbName = db.databaseName;
  return {
    connected: true,
    database: dbName,
    uri: displayHost(config.mongoUri),
    host: displayHost(config.mongoUri),
    articles: articleCount,
    categories: categories.filter(Boolean).length,
    featured,
    pending,
    collections: colls.length,
  };
}

export async function studioBootstrap(ctx) {
  const status = await studioStatus(ctx).catch((err) => ({
    connected: false,
    database: '',
    uri: '',
    articles: 0,
    categories: 0,
    featured: 0,
    pending: 0,
    error: err.message || 'Database is unavailable.',
  }));
  const categories = status.connected ? await listCategories() : CATEGORIES.map((name) => ({ name, count: 0 }));
  return { status, categories, user: ctx };
}

function assertCanAccess(ctx, doc) {
  if (!canReview(ctx) && doc.createdBy !== ctx.id) {
    throw Object.assign(new Error('You do not have permission to access this article.'), { status: 403 });
  }
}

function parseArticleId(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id)) {
    throw Object.assign(new Error('Invalid article id.'), { status: 400 });
  }
  return new mongoose.Types.ObjectId(id);
}

export async function listArticles(ctx, params = {}) {
  const { q = '', category = '', sort = 'latest', page = 1, limit = 8, status: statusFilter = '' } = params || {};
  const col = articles();
  const clauses = [];
  if (!canReview(ctx)) clauses.push({ createdBy: ctx.id });
  if (category) clauses.push({ category: String(category).slice(0, 40) });

  const st = String(statusFilter || '');
  if (st === 'pending') clauses.push({ status: 'pending' });
  else if (st === 'rejected') clauses.push({ status: 'rejected' });
  else if (st === 'published') clauses.push({ status: { $nin: REVIEW_STATUSES } });
  else if (st === 'needs_review') clauses.push({ $or: [{ status: 'pending' }, { pendingRevision: { $ne: null } }] });

  const term = String(q).trim().slice(0, 80);
  if (term) {
    const rx = new RegExp(escapeRegex(term), 'i');
    clauses.push({ $or: [{ title: rx }, { summary: rx }, { author: rx }, { tags: rx }, { slug: rx }] });
  }
  const filter = clauses.length ? { $and: clauses } : {};

  const sortMap = {
    latest: { publishedAt: -1 },
    oldest: { publishedAt: 1 },
    updated: { updatedAt: -1 },
    popular: { views: -1 },
    title: { title: 1 },
  };
  const perPage = Math.min(Math.max(Number(limit) || 8, 1), 50);
  const total = await col.countDocuments(filter);
  const pages = Math.max(Math.ceil(total / perPage), 1);
  const current = Math.min(Math.max(Number(page) || 1, 1), pages);
  const docs = await col
    .find(filter, { projection: { content: 0, 'pendingRevision.content': 0, 'pendingRevision.gallery': 0 } })
    .sort(sortMap[sort] || sortMap.latest)
    .skip((current - 1) * perPage)
    .limit(perPage)
    .toArray();
  return { items: docs.map(toListItem), total, page: current, pages, perPage };
}

export async function getArticle(ctx, id) {
  const doc = await articles().findOne({ _id: parseArticleId(id) });
  if (!doc) throw Object.assign(new Error('Article not found.'), { status: 404 });
  assertCanAccess(ctx, doc);
  return toFullArticle(doc);
}

export async function saveArticle(ctx, payload = {}) {
  const col = articles();
  const id = payload?.id ? parseArticleId(payload.id) : null;
  const v = validateArticle(payload?.article);
  const now = new Date();
  const reviewer = canReview(ctx);

  if (id) {
    const existing = await col.findOne({ _id: id });
    if (!existing) throw Object.assign(new Error('Article not found.'), { status: 404 });
    assertCanAccess(ctx, existing);

    let slug = existing.slug;
    if (v.slugInput) {
      const desired = slugify(v.slugInput);
      if (desired && desired !== existing.slug) slug = await uniqueSlug(col, desired, id);
    }

    if (reviewer) {
      const fields = {
        title: v.title,
        slug,
        summary: v.summary,
        content: v.content,
        category: v.category,
        author: v.author,
        image: v.image,
        gallery: v.gallery,
        tags: v.tags,
        featured: v.featured,
        publishedAt: v.publishedAt,
        updatedAt: now,
        updatedBy: ctx.id,
        updatedByName: ctx.username,
        status: 'published',
      };
      if (!REVIEW_STATUSES.includes(existing.status)) fields.rejectionReason = '';
      const update = { $set: fields };
      if (existing.pendingRevision) update.$unset = { pendingRevision: '' };
      await col.updateOne({ _id: id }, update);
      return toFullArticle(await col.findOne({ _id: id }));
    }

    const baseFields = {
      title: v.title,
      slug,
      summary: v.summary,
      content: v.content,
      category: v.category,
      author: v.author,
      image: v.image,
      gallery: v.gallery,
      tags: v.tags,
    };

    if (articleStatus(existing) === 'published') {
      await col.updateOne(
        { _id: id },
        {
          $set: {
            pendingRevision: {
              ...baseFields,
              submittedBy: ctx.id,
              submittedByName: ctx.username,
              submittedAt: now,
            },
            rejectionReason: '',
            reviewedBy: null,
            reviewedAt: null,
          },
        }
      );
      return toFullArticle(await col.findOne({ _id: id }));
    }

    await col.updateOne(
      { _id: id },
      {
        $set: {
          ...baseFields,
          status: 'pending',
          submittedBy: ctx.id,
          submittedByName: ctx.username,
          submittedAt: now,
          reviewedBy: null,
          reviewedAt: null,
          rejectionReason: '',
          updatedAt: now,
          updatedBy: ctx.id,
          updatedByName: ctx.username,
        },
      }
    );
    return toFullArticle(await col.findOne({ _id: id }));
  }

  const base = slugify(v.slugInput || v.title) || `article-${now.getTime().toString(36)}`;
  const slug = await uniqueSlug(col, base, null);
  const doc = {
    title: v.title,
    slug,
    summary: v.summary,
    content: v.content,
    category: v.category,
    author: v.author,
    image: v.image,
    gallery: v.gallery,
    tags: v.tags,
    views: 0,
    featured: reviewer ? v.featured : false,
    publishedAt: reviewer ? v.publishedAt : now,
    status: reviewer ? 'published' : 'pending',
    submittedBy: ctx.id,
    submittedByName: ctx.username,
    submittedAt: now,
    createdAt: now,
    updatedAt: now,
    createdBy: ctx.id,
    createdByName: ctx.username,
    updatedBy: ctx.id,
    updatedByName: ctx.username,
    __v: 0,
  };
  const res = await col.insertOne(doc);
  return toFullArticle({ ...doc, _id: res.insertedId });
}

export async function approveArticle(ctx, id) {
  if (!canReview(ctx)) throw Object.assign(new Error('Only the owner or a moderator can approve articles.'), { status: 403 });
  const col = articles();
  const _id = parseArticleId(id);
  const doc = await col.findOne({ _id });
  if (!doc) throw Object.assign(new Error('Article not found.'), { status: 404 });
  const now = new Date();
  const reviewFields = { reviewedBy: ctx.username, reviewedAt: now, rejectionReason: '', updatedAt: now };

  if (REVIEW_STATUSES.includes(doc.status)) {
    await col.updateOne({ _id }, { $set: { ...reviewFields, status: 'published' } });
  } else if (doc.pendingRevision) {
    const rev = doc.pendingRevision;
    let slug = doc.slug;
    if (rev.slug && rev.slug !== doc.slug) slug = await uniqueSlug(col, rev.slug, _id);
    await col.updateOne(
      { _id },
      {
        $set: {
          title: rev.title,
          slug,
          summary: rev.summary,
          content: rev.content,
          category: rev.category,
          author: rev.author,
          image: rev.image || '',
          gallery: toGallery(rev.gallery),
          tags: rev.tags || [],
          ...reviewFields,
          status: 'published',
          updatedBy: rev.submittedBy || ctx.id,
          updatedByName: rev.submittedByName || ctx.username,
        },
        $unset: { pendingRevision: '' },
      }
    );
  } else {
    throw Object.assign(new Error('This article has no pending changes to approve.'), { status: 400 });
  }
  return toFullArticle(await col.findOne({ _id }));
}

export async function rejectArticle(ctx, payload = {}) {
  if (!canReview(ctx)) throw Object.assign(new Error('Only the owner or a moderator can reject articles.'), { status: 403 });
  const col = articles();
  const _id = parseArticleId(payload?.id);
  const reason =
    (typeof payload?.reason === 'string' ? payload.reason.replace(/\s+/g, ' ').trim().slice(0, 300) : '') ||
    'Rejected by reviewer.';
  const doc = await col.findOne({ _id });
  if (!doc) throw Object.assign(new Error('Article not found.'), { status: 404 });
  const now = new Date();
  const reviewFields = { reviewedBy: ctx.username, reviewedAt: now, rejectionReason: reason, updatedAt: now };

  if (REVIEW_STATUSES.includes(doc.status)) {
    await col.updateOne({ _id }, { $set: { ...reviewFields, status: 'rejected' } });
  } else if (doc.pendingRevision) {
    await col.updateOne({ _id }, { $set: reviewFields, $unset: { pendingRevision: '' } });
  } else {
    throw Object.assign(new Error('This article has no pending changes to reject.'), { status: 400 });
  }
  return toFullArticle(await col.findOne({ _id }));
}

export async function deleteArticle(ctx, id) {
  if (ctx.role !== 'owner') {
    throw Object.assign(new Error('Only the owner can delete articles.'), { status: 403 });
  }
  const _id = parseArticleId(id);
  const res = await articles().deleteOne({ _id });
  if (!res.deletedCount) throw Object.assign(new Error('Article not found.'), { status: 404 });
  return { id };
}

export async function migrateLegacyArticleStatus() {
  await articles().updateMany({ status: { $exists: false } }, { $set: { status: 'published' } });
}

export async function databaseOverview() {
  const db = requireDb();
  const [stats, colls, categories, featured] = await Promise.all([
    db.command({ dbStats: 1 }).catch(() => null),
    db.listCollections({}, { nameOnly: true }).toArray().catch(() => []),
    listCategories(),
    articles().countDocuments({ featured: true }),
  ]);
  let dbList = [];
  try {
    const r = await db.admin().listDatabases();
    dbList = r.databases
      .filter((d) => !['admin', 'local', 'config'].includes(d.name))
      .map((d) => ({ name: d.name, sizeOnDisk: d.sizeOnDisk || 0, empty: Boolean(d.empty) }))
      .sort((a, b) => b.sizeOnDisk - a.sizeOnDisk);
  } catch {
    dbList = [];
  }
  if (!dbList.some((d) => d.name === db.databaseName)) {
    dbList.unshift({ name: db.databaseName, sizeOnDisk: 0, empty: true });
  }
  const documents = (
    await Promise.all(
      colls
        .filter((entry) => entry.type !== 'view')
        .map((entry) => db.collection(entry.name).estimatedDocumentCount().catch(() => 0))
    )
  ).reduce((sum, n) => sum + n, 0);
  return {
    currentDatabase: db.databaseName,
    serverHost: displayHost(config.mongoUri),
    stats: stats
      ? {
          collections: stats.collections || 0,
          objects: documents,
          dataSize: stats.dataSize || 0,
          storageSize: stats.storageSize || 0,
          indexes: stats.indexes || 0,
          indexSize: stats.indexSize || 0,
        }
      : null,
    databases: dbList,
    categories,
    featured,
  };
}
