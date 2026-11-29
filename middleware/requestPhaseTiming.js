/**
 * Per-phase request timing for admin / credit-decision GETs.
 * Enabled in non-production, or when REQUEST_PHASE_TIMING=true.
 * Exposes Server-Timing + X-Phase-Timing (no bodies/secrets).
 */

function phaseTimingEnabled() {
  return process.env.NODE_ENV !== 'production' || process.env.REQUEST_PHASE_TIMING === 'true';
}

function initRequestPhaseTiming(req, res, next) {
  if (!phaseTimingEnabled()) return next();
  if (req.method !== 'GET') return next();

  req._phaseTiming = {
    t0: Date.now(),
    authMs: 0,
    resolveMs: 0,
    cacheMs: 0,
  };

  const originalEnd = res.end;
  res.end = function timedEnd(...args) {
    try {
      const totalMs = Date.now() - req._phaseTiming.t0;
      const authMs = req._phaseTiming.authMs || 0;
      const resolveMs = req._phaseTiming.resolveMs || 0;
      const cacheMs = req._phaseTiming.cacheMs || 0;
      const accounted = authMs + resolveMs + cacheMs;
      const handlerMs = Math.max(0, totalMs - accounted);

      const parts = [
        `auth;dur=${authMs}`,
        `resolve;dur=${resolveMs}`,
        `cache;dur=${cacheMs}`,
        `handler;dur=${handlerMs}`,
        `total;dur=${totalMs}`,
      ];
      res.setHeader('Server-Timing', parts.join(', '));
      res.setHeader(
        'X-Phase-Timing',
        `auth=${authMs};resolve=${resolveMs};cache=${cacheMs};handler=${handlerMs};total=${totalMs}`
      );
    } catch {
      /* ignore header errors after headers sent */
    }
    return originalEnd.apply(this, args);
  };

  next();
}

/**
 * Wrap an Express middleware and accumulate duration into req._phaseTiming[phaseKey].
 */
function timedMiddleware(phaseKey, middleware) {
  return (req, res, next) => {
    if (!req._phaseTiming) {
      return middleware(req, res, next);
    }

    const t0 = Date.now();
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      req._phaseTiming[phaseKey] = (req._phaseTiming[phaseKey] || 0) + (Date.now() - t0);
      next(err);
    };

    try {
      middleware(req, res, finish);
    } catch (err) {
      finish(err);
    }
  };
}

function markResolveMs(req, startedAt) {
  if (!req._phaseTiming || startedAt == null) return;
  req._phaseTiming.resolveMs = (req._phaseTiming.resolveMs || 0) + (Date.now() - startedAt);
}

function markCacheMs(req, startedAt) {
  if (!req._phaseTiming || startedAt == null) return;
  req._phaseTiming.cacheMs = (req._phaseTiming.cacheMs || 0) + (Date.now() - startedAt);
}

module.exports = {
  phaseTimingEnabled,
  initRequestPhaseTiming,
  timedMiddleware,
  markResolveMs,
  markCacheMs,
};
