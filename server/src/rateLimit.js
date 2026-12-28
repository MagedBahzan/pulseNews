// In-memory fixed-window limiter keyed per client + scope, cleaned up periodically and capped in size.
export function createLimiter({ windowMs, max, maxKeys = 10000 }) {
  const buckets = new Map();

  const prune = (now) => {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  };

  const timer = setInterval(() => prune(Date.now()), Math.max(windowMs, 30_000));
  if (typeof timer.unref === 'function') timer.unref();

  return function check(key) {
    const now = Date.now();
    if (buckets.size > maxKeys) prune(now);
    while (buckets.size >= maxKeys && !buckets.has(key)) {
      buckets.delete(buckets.keys().next().value);
    }
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    const allowed = bucket.count <= max;
    return { allowed, remaining: Math.max(0, max - bucket.count), retryAfter: Math.ceil((bucket.resetAt - now) / 1000) };
  };
}

export function clientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}
