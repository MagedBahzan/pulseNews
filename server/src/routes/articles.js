import { Router } from 'express';
import Article from '../models/Article.js';
import { CATEGORIES } from '../data/articles.js';

const router = Router();
// Explicit whitelist: moderation fields (review notes, draft revisions, authors' ids) never leave the server.
const LIST_FIELDS = '_id title slug summary category author image tags views featured publishedAt';
const DETAIL_FIELDS = `${LIST_FIELDS} content gallery createdAt updatedAt`;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,159}$/i;
// Only explicitly published articles are public. Legacy documents are migrated to "published" at startup.
const PUBLIC_FILTER = Object.freeze({ status: 'published' });
const MAX_PAGE = 500;
const QUERY_TIME_MS = 3000;

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Express can hand arrays/objects for repeated or nested query params; only accept plain strings.
function pickString(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

router.get('/articles', async (req, res, next) => {
  try {
    const category = pickString(req.query.category, 40);
    const q = pickString(req.query.q, 80);
    const sort = pickString(req.query.sort, 20) || 'latest';
    const page = pickString(req.query.page, 10);
    const limit = pickString(req.query.limit, 10);
    const filter = { ...PUBLIC_FILTER };

    if (category && category !== 'All') filter.category = category;
    if (q) {
      const terms = q
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 6)
        .map((term) => term.slice(0, 40));
      filter.$and = terms.map((term) => {
        const rx = new RegExp(`\\b${escapeRegex(term)}`, 'i');
        return { $or: [{ title: rx }, { summary: rx }, { tags: rx }, { author: rx }] };
      });
    }

    const pageNum = Math.min(MAX_PAGE, Math.max(1, parseInt(page, 10) || 1));
    const limitNum = Math.min(24, Math.max(1, parseInt(limit, 10) || 9));
    const sortMap = {
      latest: { publishedAt: -1 },
      oldest: { publishedAt: 1 },
      popular: { views: -1 },
    };
    const sortObj = sortMap[sort] || sortMap.latest;

    const [articles, total] = await Promise.all([
      Article.find(filter, LIST_FIELDS)
        .sort(sortObj)
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum)
        .maxTimeMS(QUERY_TIME_MS)
        .lean(),
      Article.countDocuments(filter).maxTimeMS(QUERY_TIME_MS),
    ]);

    res.json({
      articles,
      total,
      page: pageNum,
      pages: Math.max(1, Math.ceil(total / limitNum)),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/articles/featured', async (req, res, next) => {
  try {
    const limit = Math.min(6, Math.max(1, parseInt(pickString(req.query.limit, 10), 10) || 4));
    const articles = await Article.find({ ...PUBLIC_FILTER, featured: true }, LIST_FIELDS)
      .sort({ publishedAt: -1 })
      .limit(limit)
      .maxTimeMS(QUERY_TIME_MS)
      .lean();
    res.json({ articles });
  } catch (err) {
    next(err);
  }
});

router.get('/articles/trending', async (req, res, next) => {
  try {
    const limit = Math.min(10, Math.max(1, parseInt(pickString(req.query.limit, 10), 10) || 5));
    const articles = await Article.find(PUBLIC_FILTER, LIST_FIELDS)
      .sort({ views: -1 })
      .limit(limit)
      .maxTimeMS(QUERY_TIME_MS)
      .lean();
    res.json({ articles });
  } catch (err) {
    next(err);
  }
});

router.get('/articles/:slug', async (req, res, next) => {
  try {
    const slug = req.params.slug;
    if (typeof slug !== 'string' || !SLUG_PATTERN.test(slug)) {
      return res.status(404).json({ message: 'Article not found' });
    }
    const article = await Article.findOneAndUpdate(
      { ...PUBLIC_FILTER, slug },
      { $inc: { views: 1 } },
      { new: true, projection: DETAIL_FIELDS, maxTimeMS: QUERY_TIME_MS }
    ).lean();
    if (!article) {
      return res.status(404).json({ message: 'Article not found' });
    }

    const related = await Article.find(
      { ...PUBLIC_FILTER, category: article.category, _id: { $ne: article._id } },
      LIST_FIELDS
    )
      .sort({ publishedAt: -1 })
      .limit(3)
      .maxTimeMS(QUERY_TIME_MS)
      .lean();

    res.json({ article, related });
  } catch (err) {
    next(err);
  }
});

router.get('/categories', async (req, res, next) => {
  try {
    const counts = await Article.aggregate([
      { $match: PUBLIC_FILTER },
      { $group: { _id: '$category', count: { $sum: 1 } } },
    ]).option({ maxTimeMS: QUERY_TIME_MS });
    const countMap = Object.fromEntries(counts.map((c) => [c._id, c.count]));
    const categories = CATEGORIES.map((name) => ({ name, count: countMap[name] || 0 }));
    res.json({ categories, total: Object.values(countMap).reduce((a, b) => a + b, 0) });
  } catch (err) {
    next(err);
  }
});

export default router;
