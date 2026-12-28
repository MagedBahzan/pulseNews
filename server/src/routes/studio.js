import { Router } from 'express';
import mongoose from 'mongoose';
import { config } from '../config.js';
import {
  displayHost,
  normalizeDbTarget,
  fullUriFor,
  switchDatabase,
  writeMongoUriToEnv,
  redactUri,
  redactMessage,
  requireDb,
} from '../db.js';
import { authenticate, requireOwner, requireReviewer } from '../middleware.js';
import {
  studioBootstrap,
  listArticles,
  getArticle,
  saveArticle,
  approveArticle,
  rejectArticle,
  deleteArticle,
  databaseOverview,
  migrateLegacyArticleStatus,
} from '../articleService.js';
import { listMembers, createMember, updateMember, resetMemberPassword, removeMember, ensureUserIndexes, migrateLegacyRoles } from '../users.js';

const router = Router();
router.use(authenticate);

// ---------- bootstrap / status ----------

function settingsPayload() {
  return {
    uri: `mongodb://${displayHost(config.mongoUri)}`,
    database: mongoose.connection.name || '',
    serverUrl: config.serverUrl,
    siteUrl: config.siteUrl,
    source: 'server',
    defaults: { uri: `mongodb://${displayHost(config.mongoDefaultUri)}`, database: config.defaultDbName },
  };
}

async function bootstrapPayload(user) {
  const payload = await studioBootstrap(user);
  if (user.role === 'owner') payload.settings = settingsPayload();
  return payload;
}

router.get('/bootstrap', async (req, res, next) => {
  try {
    res.json(await bootstrapPayload(req.user));
  } catch (err) {
    next(err);
  }
});

// ---------- articles (all signed-in roles; writers only see their own) ----------

router.get('/articles', async (req, res, next) => {
  try {
    res.json(await listArticles(req.user, req.query || {}));
  } catch (err) {
    next(err);
  }
});

router.get('/articles/:id', async (req, res, next) => {
  try {
    res.json(await getArticle(req.user, req.params.id));
  } catch (err) {
    next(err);
  }
});

router.post('/articles', async (req, res, next) => {
  try {
    res.status(201).json(await saveArticle(req.user, { article: req.body?.article }));
  } catch (err) {
    next(err);
  }
});

router.put('/articles/:id', async (req, res, next) => {
  try {
    res.json(await saveArticle(req.user, { id: req.params.id, article: req.body?.article }));
  } catch (err) {
    next(err);
  }
});

router.post('/articles/:id/approve', requireReviewer, async (req, res, next) => {
  try {
    res.json(await approveArticle(req.user, req.params.id));
  } catch (err) {
    next(err);
  }
});

router.post('/articles/:id/reject', requireReviewer, async (req, res, next) => {
  try {
    res.json(await rejectArticle(req.user, { id: req.params.id, reason: req.body?.reason }));
  } catch (err) {
    next(err);
  }
});

router.delete('/articles/:id', requireOwner, async (req, res, next) => {
  try {
    res.json(await deleteArticle(req.user, req.params.id));
  } catch (err) {
    next(err);
  }
});

// ---------- team members (owner only; the owner role can never be assigned) ----------

router.get('/users', requireOwner, async (req, res, next) => {
  try {
    res.json({
      items: await listMembers(),
      currentId: req.user.id,
      owner: { id: req.user.id, username: req.user.username, role: 'owner', active: true, protected: true },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/users', requireOwner, async (req, res, next) => {
  try {
    const { username, password, role } = req.body || {};
    res.status(201).json(await createMember(req.user, { username, password, role }));
  } catch (err) {
    next(err);
  }
});

router.patch('/users/:id', requireOwner, async (req, res, next) => {
  try {
    const { role, active } = req.body || {};
    res.json(await updateMember(req.user, { id: req.params.id, role, active }));
  } catch (err) {
    next(err);
  }
});

router.post('/users/:id/reset-password', requireOwner, async (req, res, next) => {
  try {
    res.json(await resetMemberPassword(req.user, { id: req.params.id, newPassword: req.body?.newPassword }));
  } catch (err) {
    next(err);
  }
});

router.delete('/users/:id', requireOwner, async (req, res, next) => {
  try {
    res.json(await removeMember(req.user.id, req.params.id));
  } catch (err) {
    next(err);
  }
});

// ---------- database management (owner only) ----------

async function testTarget(target) {
  const probe = await mongoose.createConnection(target.serverUri, { serverSelectionTimeoutMS: 4000 }).asPromise();
  try {
    const client = probe.getClient();
    const testDb = client.db(target.database);
    await testDb.command({ ping: 1 });
    const [info, articles, collections, dbList] = await Promise.all([
      testDb.admin().serverInfo().catch(() => null),
      testDb.collection('articles').countDocuments().catch(() => 0),
      testDb.listCollections({}, { nameOnly: true }).toArray().catch(() => []),
      client
        .db('admin')
        .admin()
        .listDatabases()
        .then((r) => r.databases.filter((d) => !['admin', 'local', 'config'].includes(d.name)).length)
        .catch(() => 0),
    ]);
    return {
      serverUri: redactUri(target.serverUri),
      database: target.database,
      displayHost: displayHost(target.serverUri),
      version: info?.version || null,
      articles,
      collections: collections.length,
      databases: dbList,
      isCurrent: target.serverUri === config.mongoUri || `${target.serverUri}/${target.database}` === config.mongoUri,
    };
  } finally {
    await probe.close().catch(() => {});
  }
}

router.post('/database/test', requireOwner, async (req, res, next) => {
  try {
    let target;
    try {
      target = normalizeDbTarget({ uri: req.body?.uri, database: req.body?.database });
    } catch (err) {
      return res.status(400).json({ message: err.message });
    }
    const result = await testTarget(target).catch((err) => {
      throw Object.assign(new Error(redactMessage(err.message)), { status: 400 });
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

async function applyDatabaseTarget(target, res) {
  const fullUri = fullUriFor(target);
  const result = await switchDatabase(fullUri);
  let envUpdated = false;
  let warning = '';
  try {
    writeMongoUriToEnv(fullUri);
    envUpdated = true;
  } catch (err) {
    warning = `Database switched, but server/.env could not be updated: ${err.message}`;
    console.warn('[studio-api]', warning);
  }
  await migrateLegacyRoles().catch(() => {});
  await migrateLegacyArticleStatus().catch(() => {});
  await ensureUserIndexes().catch(() => {});
  const payload = await bootstrapPayload({ id: 'owner', username: 'Owner', role: 'owner' });
  payload.settings = settingsPayload();
  payload.serverUpdated = true;
  payload.server = {
    database: result.database || target.database,
    uri: result.uri || redactUri(fullUri),
    articles: result.articles ?? 0,
    envUpdated,
    warning,
  };
  return res.json(payload);
}

router.put('/database', requireOwner, async (req, res, next) => {
  try {
    let target;
    try {
      target = normalizeDbTarget({ uri: req.body?.uri, database: req.body?.database });
    } catch (err) {
      return res.status(400).json({ message: err.message });
    }
    return await applyDatabaseTarget(target, res);
  } catch (err) {
    return next(Object.assign(err, { status: err.status || 400 }));
  }
});

router.post('/database/reset', requireOwner, async (req, res, next) => {
  try {
    const target = normalizeDbTarget({ uri: config.mongoDefaultUri, database: config.defaultDbName });
    return await applyDatabaseTarget(target, res);
  } catch (err) {
    return next(Object.assign(err, { status: err.status || 400 }));
  }
});

router.get('/database/overview', requireOwner, async (req, res, next) => {
  try {
    requireDb();
    res.json(await databaseOverview());
  } catch (err) {
    next(err);
  }
});

export default router;
