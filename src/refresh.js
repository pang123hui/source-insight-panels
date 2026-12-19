'use strict';

const MAX_BUSY_RETRIES = 2;

function hasBusyContext(context) {
  if (!context) return false;
  if (Object.values(context.providers || {}).includes('busy')) return true;
  return Array.isArray(context.items) && context.items.some(item => item.previewState === 'busy');
}

function hasBusyRelations(relations) {
  if (!relations?.groups) return false;
  return Object.values(relations.groups).some(group => group?.state === 'busy');
}

// Each new cursor invalidates pending publication immediately, not when the
// debounce timer eventually starts. Provider promises cannot be canceled via
// the executeProvider APIs, so the language-service layer bounds them.
function createRefresh({ queryContext, queryRelations, queryFastContext, queryFastRelations, publish, delay = 40 }) {
  let revision = 0;
  let timer;
  let retryTimer;
  let key;
  let disposed = false;
  let lastRequest;
  let lastSnapshot;
  let retryCount = 0;
  let retrying = false;

  function stop() {
    clearTimeout(timer);
    clearTimeout(retryTimer);
    timer = undefined;
    retryTimer = undefined;
    key = undefined;
    lastRequest = undefined;
    lastSnapshot = undefined;
    retryCount = 0;
    retrying = false;
    revision += 1;
  }

  function commitFor(token, snapshot, field, value, markReady) {
    if (disposed || revision !== token) return;
    snapshot[field] = value;
    snapshot.status = (snapshot.context && snapshot.relations) || markReady ? 'ready' : 'loading';
    lastSnapshot = snapshot;
    publish({ ...snapshot });
  }

  function update(request, force = false) {
    if (disposed || (!force && key === request?.key)) return;
    stop();
    key = request?.key;
    const token = revision;
    if (!request) {
      publish({ revision: token, status: 'idle', symbol: '', symbolId: '' });
      return;
    }
    lastRequest = request;
    const valid = () => !disposed && revision === token;
    const snapshot = { revision: token, status: 'loading', symbol: request.symbol, symbolId: request.symbolId || '' };
    lastSnapshot = snapshot;

    let ctxCached = false;
    let relCached = false;

    const runFullQueries = () => {
      if (!valid()) return;
      if (!ctxCached) {
        Promise.resolve().then(() => valid() ? queryContext(request, valid) : undefined)
          .then(value => commitFor(token, snapshot, 'context', value),
            () => commitFor(token, snapshot, 'context', { state: 'unavailable' }));
      }
      if (!relCached) {
        Promise.resolve().then(() => valid() ? queryRelations(request, valid) : undefined)
          .then(value => commitFor(token, snapshot, 'relations', value),
            () => commitFor(token, snapshot, 'relations', { state: 'unavailable' }));
      }
    };

    const hasFast = typeof queryFastContext === 'function' || typeof queryFastRelations === 'function';
    if (!hasFast) {
      publish({ ...snapshot });
      timer = setTimeout(runFullQueries, delay);
      return;
    }

    // Phase 1: check LRU cache & workspace index before waiting on debounce/LSP.
    Promise.all([
      typeof queryFastContext === 'function' ? Promise.resolve().then(() => valid() ? queryFastContext(request, valid) : null).catch(() => null) : null,
      typeof queryFastRelations === 'function' ? Promise.resolve().then(() => valid() ? queryFastRelations(request, valid) : null).catch(() => null) : null
    ]).then(([fastCtx, fastRel]) => {
      if (!valid()) return;
      if (fastCtx) {
        snapshot.context = fastCtx;
        ctxCached = Boolean(fastCtx.cached && !force);
      }
      if (fastRel) {
        snapshot.relations = fastRel;
        relCached = Boolean(fastRel.cached && !force);
      }
      snapshot.status = snapshot.context && snapshot.relations ? 'ready' : 'loading';
      lastSnapshot = snapshot;
      publish({ ...snapshot });
      if (ctxCached && relCached) return;
      timer = setTimeout(runFullQueries, delay);
    });
  }

  function retryIfBusy() {
    if (disposed || !lastRequest || !lastSnapshot || lastSnapshot.status !== 'ready') return;
    if (retrying || retryCount >= MAX_BUSY_RETRIES || retryTimer) return;
    const needContext = hasBusyContext(lastSnapshot.context);
    const needRelations = hasBusyRelations(lastSnapshot.relations);
    if (!needContext && !needRelations) return;
    const token = revision;
    const req = lastRequest;
    const snap = lastSnapshot;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (disposed || revision !== token || retrying || retryCount >= MAX_BUSY_RETRIES) return;
      retryCount += 1;
      retrying = true;
      const valid = () => !disposed && revision === token;
      const tasks = [];
      if (needContext) {
        tasks.push(Promise.resolve().then(() => valid() ? queryContext(req, valid) : undefined)
          .then(value => { if (value) commitFor(token, snap, 'context', value); }, () => {}));
      }
      if (needRelations) {
        tasks.push(Promise.resolve().then(() => valid() ? queryRelations(req, valid) : undefined)
          .then(value => { if (value) commitFor(token, snap, 'relations', value); }, () => {}));
      }
      void Promise.all(tasks).finally(() => {
        if (revision === token) retrying = false;
      });
    }, 60);
  }

  return { update, stop, retryIfBusy, dispose() { disposed = true; stop(); } };
}

module.exports = { createRefresh };
