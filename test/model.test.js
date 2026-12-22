'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const zlib = require('node:zlib');
const { createModel, createQueryRunner, locationOf, isSelectedSymbol, isDeclarationPreview, normalizeUriKey, computeBlockCommentState } = require('../src/model');
const { createRefresh } = require('../src/refresh');
const { activate, deactivate, caretRequest, clampFontSize, createAutoOpener, createProvider, detectLocale, normalizeGroupFilter } = require('../src/extension');
const { createWorkspaceIndexer, parseSource } = require('../src/indexer');

function uri(path, scheme = 'file') { return { scheme, path, toString: () => scheme + ':' + path }; }
const pos = (line, character = 0) => ({ line, character });
const range = (line, character = 0, end = line, endChar = character + 12) =>
  ({ start: pos(line, character), end: pos(end, endChar) });
const location = (source, line, ch) => ({ uri: source, range: range(line, ch) });
const hierarchy = (source, line, name, kind = 11) => ({ uri: source, kind, range: range(line, 0, line + 3, 1),
  selectionRange: range(line, 3), name, _providerSession: Symbol.for(name) });
const a = uri('/root/a.c');
const b = uri('/root/include/api.h');
const c = uri('/root/core.cpp');
const request = (uri, symbol = 'tick', languageId = 'cpp') => ({ key: uri.toString() + symbol,
  symbol, uri, position: pos(3, 9), languageId });
const tick = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, description) {
  const stop = Date.now() + 2000;
  while (!predicate()) { if (Date.now() > stop) assert.fail(description); await tick(5); }
}
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
function host(replies = {}, documents = [], fs = {}) {
  const calls = [];
  return {
    calls,
    SymbolKind: { Class: 4, Method: 5, Field: 7, Constructor: 8, Interface: 10, Function: 11, Variable: 12, Struct: 22, Operator: 24 },
    commands: { async executeCommand(command, ...args) {
      calls.push([command, ...args]);
      if (!(command in replies)) return [];
      return typeof replies[command] === 'function' ? replies[command](...args) : replies[command];
    } },
    workspace: {
      asRelativePath: u => u.path,
      textDocuments: documents,
      fs: { stat: async () => ({ size: 120 }), ...fs },
      openTextDocument: async uri => { throw Error('Unexpected open: ' + uri); }
    }
  };
}
function document(uri, languageId, lines, version = 1) {
  return { uri, languageId, version, lineCount: lines.length, lineAt: i => ({ text: lines[i] }),
    getWordRangeAtPosition(p, re) {
      const line = lines[p.line];
      if (!line) return;
      const global = new RegExp(re, 'g');
      for (const m of line.matchAll(global)) {
        if (p.character >= m.index && p.character < m.index + m[0].length) return range(p.line, m.index, p.line, m.index + m[0].length);
      }
    }, getText: r => lines[r.start.line].slice(r.start.character, r.end.character),
    validateRange: r => r };
}
function emitter() {
  const handlers = new Set();
  return { on: fn => { handlers.add(fn); return { dispose: () => handlers.delete(fn) }; },
    async fire(value) { await Promise.all([...handlers].map(fn => fn(value))); } };
}

test('context distinguishes cross-file definitions/declarations and previews exact live macro, code and line', async () => {
  const d = document(a, 'c', ['// q', '', 'int tick(int state) {', ' return state;', '}']);
  const h = document(b, 'c', ['#define TICK(s) ((s) + 1)', 'int tick(int state);']);
  const loc = { targetUri: a, targetRange: range(2, 0, 4, 1), targetSelectionRange: range(2, 4, 2, 8) };
  const x = host({
    'vscode.executeDefinitionProvider': [loc, loc],
    'vscode.executeDeclarationProvider': [location(b, 1, 4), loc]
  }, [d, h]);
  assert.deepEqual(locationOf(loc).range.start, pos(2, 4));
  const r = await createModel(x).context(request(a));
  assert.deepEqual(r.items.map(row => [row.path, row.kinds]), [[a.path, ['definition', 'declaration']], [b.path, ['declaration']]]);
  const lines = r.items[0].lines;
  assert.equal(lines.find(row => row.selected).line, 3);
  assert.deepEqual(lines[2].highlight, [4, 8]);
  assert(lines.some(row => row.text.includes('return state')));
  assert(!r.limited);

  const macro = host({ 'vscode.executeDefinitionProvider': [location(b, 0, 8)] }, [h]);
  const m = await createModel(macro).context(request(a, 'TICK', 'c'));
  assert.deepEqual(m.items[0].lines[0].highlight, [8, 12]);
  assert.equal(m.items[0].lines[0].text, '#define TICK(s) ((s) + 1)');
});

test('provider identity stays opaque, call and C++ inheritance directions stay distinct', async () => {
  const current = hierarchy(c, 2, 'tick'), caller = hierarchy(a, 10, 'task'), callee = hierarchy(c, 18, 'write');
  const parent = hierarchy(c, 27, 'Base', 22), child = hierarchy(c, 34, 'Derived', 22);
  const cross = uri('/root/other/a.c');
  const f = host({
    'vscode.prepareCallHierarchy': [current],
    'vscode.provideIncomingCalls': item => { assert.equal(item, current); return [{ from: caller, fromRanges: [range(12)] }]; },
    'vscode.provideOutgoingCalls': item => { assert.equal(item, current); return [{ to: callee, fromRanges: [range(4)] }]; },
    'vscode.prepareTypeHierarchy': [parent],
    'vscode.provideSupertypes': item => { assert.equal(item, parent); return [hierarchy(c, 12, 'Root')]; },
    'vscode.provideSubtypes': item => { assert.equal(item, parent); return [child]; },
    'vscode.executeReferenceProvider': [location(a, 13, 8), location(a, 13, 8), location(cross, 13, 8)]
  });
  const r = await createModel(f).relations(request(c));
  assert.equal(r.groups.incoming.items[0].name, 'task');
  assert.equal(r.groups.incoming.items[0].location.range.start.line, 10);
  assert.equal(r.groups.outgoing.items[0].name, 'write');
  assert.equal(r.groups.outgoing.items[0].location.uri, c);
  assert.equal(r.groups.outgoing.items[0].location.range.start.line, 18);
  const types = await createModel(f).relations(request(c, 'Base'));
  assert.equal(types.groups.supertypes.items[0].name, 'Root');
  assert.equal(types.groups.subtypes.items[0].name, 'Derived');
  assert.equal(r.groups.references.items.length, 2);
});

test('pure C struct member references retain exact occurrences, group in their enclosing function and never infer inheritance', async () => {
  const f = host({
    'vscode.executeReferenceProvider': [location(a, 11, 7), location(a, 12, 14), location(a, 18, 7), location(b, 3, 8)],
    'vscode.executeDocumentSymbolProvider': () => [
      { kind: 11, name: 'measure', range: range(10, 0, 15, 1), children: [{ kind: 12, name: 'state', range: range(11) }] },
      { kind: 11, name: 'publish', range: range(17, 0, 20, 1) }
    ],
    'vscode.prepareTypeHierarchy': () => assert.fail('must not ask for C inheritance')
  });
  const r = await createModel(f).relations(request(a, 'state', 'c'));
  assert.deepEqual(r.groups.references.items.map(i => i.scope), ['measure', 'measure', 'publish', undefined]);
  assert.equal(r.groups.references.items[0].scopeKey, r.groups.references.items[1].scopeKey);
  assert.equal(r.groups.supertypes.state, 'not-applicable');
  assert.equal(r.groups.subtypes.state, 'not-applicable');
  assert(!f.calls.some(([name]) => name === 'vscode.prepareTypeHierarchy'));
  assert.equal(f.calls.filter(([name]) => name === 'vscode.executeDocumentSymbolProvider').length, 1);
});

test('unreported hierarchy, provider rejection and bounded references are distinguishable', async () => {
  const x = host({
    'vscode.executeReferenceProvider': Array.from({ length: 1600 }, (_, i) => location(a, i)),
    'vscode.prepareCallHierarchy': () => { throw Error('provider offline'); }
  });
  const r = await createModel(x).relations(request(a));
  assert.equal(r.groups.incoming.state, 'unavailable');
  assert.equal(r.groups.outgoing.state, 'unavailable');
  assert.equal(r.groups.supertypes.state, 'unreported');
  assert.equal(r.groups.references.items.length, 60);
  assert(r.groups.references.limited);
});

test('oversize or unsafe provider URI cannot cause an unbounded read', async () => {
  const x = host({ 'vscode.executeDefinitionProvider': [location(uri('/blackhole', 'https'), 0),
    location(b, 0)] }, [], { stat: async () => ({ size: 8 * 1024 * 1024 }) });
  let reads = 0;
  x.workspace.openTextDocument = async () => { reads++; throw Error('must not open'); };
  const r = await createModel(x).context(request(a));
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].previewState, 'large');
  assert.equal(reads, 0);
});

test('provider timeouts do not release the slot until the actual command settles', async () => {
  const wait = deferred();
  let calls = 0;
  const query = createQueryRunner(async () => { calls++; return wait.promise; }, 15, 1);
  assert.equal((await query('vscode.test')).state, 'timeout');
  assert.equal((await query('vscode.test')).state, 'busy');
  assert.equal(calls, 1);
  wait.resolve([1]);
  await tick(2);
  assert.deepEqual(await query('vscode.test'), { state: 'ok', values: [1] });
});

test('debounce and revision suppress old results before the replacement query even starts', async () => {
  const old = deferred();
  const log = [];
  const keys = [];
  const refresh = createRefresh({ delay: 15, publish: v => log.push(v),
    queryContext: r => { keys.push(r.symbol); return r.symbol === 'old' ? old.promise : { id: r.symbol }; },
    queryRelations: r => ({ id: r.symbol }) });
  refresh.update(request(a, 'old'));
  await until(() => keys.includes('old'), 'old query not started');
  refresh.update(request(a, 'new'));
  old.resolve({ id: 'old' });
  await until(() => log.some(v => v.status === 'ready' && v.symbol === 'new'), 'replacement did not complete');
  assert.deepEqual(keys, ['old', 'new']);
  const afterNew = log.slice(log.findIndex(v => v.symbol === 'new'));
  assert(!afterNew.some(v => v.context?.id === 'old' || v.relations?.id === 'old'));
  refresh.dispose();
});

test('caret reads identifier, ignores whitespace and non-C/C++, and keys same symbol to document version', () => {
  const editor = (document, character) => ({ document, selection: { active: pos(0, character) } });
  const c1 = document(a, 'c', [' .data;']);
  const c2 = document(a, 'c', [' .data;'], 2);
  assert.equal(caretRequest(editor(c1, 3)).symbol, 'data');
  assert.deepEqual(caretRequest(editor(c1, 3)).position, pos(0, 2));
  assert.equal(caretRequest(editor(c1, 0)), undefined);
  assert.equal(caretRequest(editor(document(a, 'markdown', ['data']), 1)), undefined);
  assert.notEqual(caretRequest(editor(c1, 3)).key, caretRequest(editor(c2, 3)).key);
});

test('Webview entry point preserves current data, validates opaque clicks, and stops on Panel hide', async () => {
  const messages = [], opened = [];
  const inbound = emitter(), visible = emitter(), dispose = emitter(), active = emitter(),
    selection = emitter(), change = emitter(), close = emitter();
  const doc = document(a, 'c', ['int tick;']);
  const editor = { document: doc, viewColumn: 1, selection: { active: pos(0, 5) } };
  const vs = host({}, [doc]);
  vs.Uri = { joinPath: (base, ...segments) => uri(base.path + '/' + segments.join('/')) };
  vs.ViewColumn = { Active: -1 };
  vs.workspace.openTextDocument = async u => { opened.push(u); return doc; };
  vs.workspace.onDidChangeTextDocument = change.on;
  vs.workspace.onDidCloseTextDocument = close.on;
  vs.window = { activeTextEditor: editor, onDidChangeTextEditorSelection: selection.on, onDidChangeActiveTextEditor: active.on,
    showTextDocument: async () => {}, showWarningMessage: assert.fail };
  const view = { visible: true, onDidChangeVisibility: visible.on, onDidDispose: dispose.on,
    webview: { onDidReceiveMessage: inbound.on, asWebviewUri: u => u.path,
      cspSource: 'mock-resource', postMessage: async m => { messages.push(m); } } };
  let runs = 0;
  createProvider(vs, uri('/extension'), { context: async () => {
    runs++; return { items: [{ location: location(a, 0, 4), path: a.path, kinds: ['definition'], lines: [] }] };
  }, relations: async () => ({ groups: {} }) }).resolveWebviewView(view);
  assert.match(view.webview.html, /Content-Security-Policy.+default-src 'none'/);
  assert.match(view.webview.html, /Context Window.+Relation Window/);
  assert.equal(view.webview.options.localResourceRoots.length, 1);
  await inbound.fire({ type: 'ready' });
  await until(() => messages.some(v => v.status === 'ready'), 'initial tooltip absent');
  const last = messages.at(-1);
  assert(!('location' in last.context.items[0]));
  await inbound.fire({ type: 'open', revision: last.revision - 1, id: 'context:0' });
  await inbound.fire({ type: 'open', revision: last.revision, id: 'file:/elsewhere' });
  assert.equal(opened.length, 0);
  await inbound.fire({ type: 'open', revision: last.revision, id: 'context:0' });
  assert.deepEqual(opened, [a]);

  view.visible = false;
  await visible.fire();
  await inbound.fire({ type: 'refresh' });
  await selection.fire({ textEditor: editor });
  await tick(200);
  assert.equal(runs, 1);
  await dispose.fire();
});

test('never reads a UNC or other remote authority; same-remote source remains usable', async () => {
  const unc = { ...uri('/share/outside.h'), authority: 'other-machine' };
  const remote = { ...uri('/root/remote.c', 'vscode-remote'), authority: 'ssh-remote+Home' };
  const outside = { ...uri('/root/outside.h', 'vscode-remote'), authority: 'ssh-remote+Other' };
  const stats = [];
  const x = host({
    'vscode.executeDefinitionProvider': [location(unc, 0), location(remote, 0), location(outside, 0)]
  }, [], { stat: async u => { stats.push(u); return { size: 5 }; } });
  x.workspace.openTextDocument = async u => document(u, 'c', ['int tick;']);
  const r = await createModel(x).context(request(remote));
  assert.deepEqual(stats, [remote]);
  assert.deepEqual(r.items.map(i => [i.navigable, i.previewState]), [
    [false, 'blocked'], [true, 'ok'], [false, 'blocked']
  ]);
});

test('invalidated file stat never opens a document; timed out preview work cannot fill more slots', async () => {
  const slow = deferred();
  const locations = Array.from({ length: 8 }, (_, i) => location(uri('/root/f' + i + '.h'), 0));
  let started = 0, opened = 0, valid = true;
  const x = host({ 'vscode.executeDefinitionProvider': locations }, [],
    { stat: async () => { started++; return slow.promise; } });
  x.workspace.openTextDocument = async () => { opened++; return document(a, 'c', ['int tick;']); };
  const m = createModel(x, { previewTimeout: 40 });
  const first = m.context(request(a), () => valid);
  await until(() => started === 3, 'first three preview slots not started');
  valid = false;
  const second = await m.context(request(b));
  assert.equal(second.items.length, 8);
  assert(second.items.every(row => row.previewState === 'busy'));
  assert.equal(started, 3);
  slow.resolve({ size: 5 });
  await first;
  assert.equal(opened, 0);
});

test('clangd field, variable and enclosure hierarchy roots never become fake calls or inheritance', async () => {
  const field = hierarchy(a, 3, 'Sensor::level', 7);
  const variable = hierarchy(a, 7, 'g_scale', 12);
  const enclosed = hierarchy(a, 8, 'publish', 11);
  const record = hierarchy(c, 2, 'Device', 22);
  const x = host({
    'vscode.prepareCallHierarchy': [field, variable, enclosed],
    'vscode.prepareTypeHierarchy': [record],
    'vscode.executeReferenceProvider': [location(a, 9, 5)],
    'vscode.provideIncomingCalls': () => assert.fail('field is not callable'),
    'vscode.provideOutgoingCalls': () => assert.fail('field is not callable'),
    'vscode.provideSupertypes': () => assert.fail('record root differs from selected variable')
  });
  for (const [word, language] of [['level','c'],['g_scale','cpp'],['SCALE_RAW','c']]) {
    const r = await createModel(x).relations(request(a, word, language));
    assert.equal(r.name, word);
    for (const k of ['incoming','outgoing','supertypes','subtypes']) assert.equal(r.groups[k].items.length, 0);
    assert.equal(r.groups.references.items.length, 1);
  }
  assert(!x.calls.some(([id]) => id.startsWith('vscode.provide')));
});

test('qualified callable label matches the exact selected symbol rather than its containing type', async () => {
  const method = hierarchy(c, 8, 'Driver::tick(int)', 5);
  const callers = host({
    'vscode.prepareCallHierarchy': [hierarchy(c, 3, 'unrelated', 11), method],
    'vscode.provideIncomingCalls': v => { assert.equal(v, method); return [{from: hierarchy(a, 3, 'task')}]; }
  });
  const result = await createModel(callers).relations(request(c, 'tick'));
  assert.equal(result.groups.incoming.items[0].name, 'task');
  assert.equal(result.name, 'Driver::tick(int)');
});

test('template member symbols strip balanced template parameters without truncating across ::', async () => {
  assert(isSelectedSymbol({ name: 'Foo<T>::bar<U>(int)' }, 'bar'));
  assert(isSelectedSymbol({ name: 'ns::Map<K, V>::get(const K&)' }, 'get'));
  assert(!isSelectedSymbol({ name: 'Foo<T>::bar<U>(int)' }, 'Foo'));

  const method = hierarchy(c, 12, 'ns::Box<int, Alloc<int>>::reset()', 5);
  const callers = host({
    'vscode.prepareCallHierarchy': [method],
    'vscode.provideIncomingCalls': v => { assert.equal(v, method); return [{ from: hierarchy(a, 5, 'init'), fromRanges: [range(6), range(8)] }]; }
  });
  const result = await createModel(callers).relations(request(c, 'reset'));
  assert.equal(result.groups.incoming.items[0].name, 'init');
  assert.equal(result.groups.incoming.items[0].callCount, 2);
});

test('busy slot release triggers automatic refresh recovery up to the retry bound', async () => {
  const blocker = deferred();
  let calls = 0;
  let refresh;
  const query = createQueryRunner(async () => {
    calls += 1;
    if (calls === 1) return blocker.promise;
    return ['recovered'];
  }, 200, 1, () => refresh?.retryIfBusy());
  const snapshots = [];
  refresh = createRefresh({
    delay: 10,
    publish: v => snapshots.push(v),
    queryContext: async () => {
      const res = await query('ctx');
      return { items: [], providers: { definition: res.state }, recovered: res.values };
    },
    queryRelations: async () => ({ groups: {} })
  });
  const inflight = query('ctx');
  await tick(5);
  refresh.update(request(a, 'tick'));
  await until(() => snapshots.some(s => s.status === 'ready' && s.context?.providers?.definition === 'busy'),
    'expected initial busy snapshot');
  blocker.resolve(['old']);
  await inflight;
  await until(() => snapshots.some(s => s.status === 'ready' && s.context?.providers?.definition === 'ok'),
    'expected automatic recovery after slot release');
  assert.equal(snapshots.at(-1).context.recovered[0], 'recovered');
  refresh.dispose();
});

test('caret ignores C/C++ keywords; provider preserves last context on whitespace and supports pin, history, line jump and expand', async () => {
  const messages = [];
  const openedSelections = [];
  const inbound = emitter(), visible = emitter(), dispose = emitter(), active = emitter(),
    selection = emitter(), change = emitter(), close = emitter();
  const lines = Array.from({ length: 40 }, (_, i) => i === 2 ? 'int tick(int x) {' : i === 3 ? '  return x + 1;' : '// line ' + (i + 1));
  const doc = document(a, 'c', lines);
  const docB = document(b, 'c', ['int other();', 'void use() { other(); }']);
  const editor = { document: doc, viewColumn: 1, selection: { active: pos(2, 5) } };
  const vs = host({
    'vscode.executeDefinitionProvider': (_u, p) => p.line === 2 ? [location(a, 2, 4)] : [location(b, 0, 4)],
    'vscode.executeDeclarationProvider': [],
    'vscode.executeReferenceProvider': [location(a, 3, 2)],
    'vscode.prepareCallHierarchy': [],
    'vscode.prepareTypeHierarchy': []
  }, [doc, docB]);
  vs.Uri = { joinPath: (base, ...segments) => uri(base.path + '/' + segments.join('/')) };
  vs.ViewColumn = { Active: -1 };
  vs.workspace.openTextDocument = async () => doc;
  vs.workspace.onDidChangeTextDocument = change.on;
  vs.workspace.onDidCloseTextDocument = close.on;
  vs.window = {
    activeTextEditor: editor,
    onDidChangeTextEditorSelection: selection.on,
    onDidChangeActiveTextEditor: active.on,
    showTextDocument: async (_d, opts) => { openedSelections.push(opts.selection); },
    showWarningMessage: assert.fail
  };
  const view = {
    visible: true,
    onDidChangeVisibility: visible.on,
    onDidDispose: dispose.on,
    webview: {
      onDidReceiveMessage: inbound.on,
      asWebviewUri: u => u.path,
      cspSource: 'mock-resource',
      postMessage: async m => { messages.push(m); }
    }
  };
  assert.equal(caretRequest({ document: doc, selection: { active: pos(3, 3) } }), undefined);

  createProvider(vs, uri('/extension')).resolveWebviewView(view);
  await inbound.fire({ type: 'ready' });
  await until(() => messages.some(m => m.status === 'ready' && m.symbol === 'tick'), 'initial tick did not load');

  // Moving to keyword/whitespace keeps last snapshot rather than flashing idle.
  const prevCount = messages.length;
  editor.selection = { active: pos(3, 3) };
  await selection.fire({ textEditor: editor });
  await tick(210);
  assert.equal(messages.length, prevCount);

  // Pin ignores navigation to another symbol until unpinned.
  await inbound.fire({ type: 'togglePin' });
  assert.equal(messages.at(-1).pinned, true);
  vs.window.activeTextEditor = { document: docB, viewColumn: 1, selection: { active: pos(1, 14) } };
  await active.fire(vs.window.activeTextEditor);
  await tick(210);
  assert.equal(messages.at(-1).symbol, 'tick');

  // Unpin resumes tracking, records history, and allows back/forward.
  await inbound.fire({ type: 'togglePin' });
  await until(() => messages.some(m => m.status === 'ready' && m.symbol === 'other'), 'unpinned did not switch to other');
  assert.equal(messages.at(-1).canBack, true);
  await inbound.fire({ type: 'history', direction: 'back' });
  await until(() => messages.at(-1)?.symbol === 'tick' && messages.at(-1)?.status === 'ready', 'history back failed');
  assert.equal(messages.at(-1).canForward, true);

  // Expand context and openLine validates bounds.
  const rev = messages.at(-1).revision;
  const beforeLen = messages.at(-1).context.items[0].lines.length;
  await inbound.fire({ type: 'expandContext', revision: rev, id: 'context:0', direction: 'after' });
  assert(messages.at(-1).context.items[0].lines.length > beforeLen);
  await inbound.fire({ type: 'openLine', revision: rev, id: 'context:0', line: 9999 });
  assert.equal(openedSelections.length, 0);
  await inbound.fire({ type: 'openLine', revision: rev, id: 'context:0', line: 4 });
  assert.deepEqual(openedSelections[0].start, pos(3, 0));

  // Switching to non-C/C++ editor returns to idle.
  vs.window.activeTextEditor = { document: document(uri('/readme.md'), 'markdown', ['hello']), selection: { active: pos(0, 1) } };
  await active.fire(vs.window.activeTextEditor);
  await until(() => messages.at(-1)?.status === 'idle', 'expected idle for non-C/C++');
  await dispose.fire();
});

test('reference snippets read open documents and safe fs.readFile without calling openTextDocument', async () => {
  const openDoc = document(a, 'c', ['int a;', '  sensor->level = 1;']);
  const fsFile = uri('/root/other.c');
  const blocked = uri('/share/outside.c');
  const x = host({
    'vscode.executeReferenceProvider': [location(a, 1, 10), location(fsFile, 1, 4), location(blocked, 0, 1)]
  }, [openDoc], {
    stat: async () => ({ size: 64 }),
    readFile: async u => {
      assert.equal(u.path, fsFile.path);
      return Buffer.from('int x;\n  return sensor->level;\n', 'utf8');
    }
  });
  const r = await createModel(x).relations(request(a, 'level', 'c'));
  assert.equal(r.groups.references.items[0].snippet, 'sensor->level = 1;');
  assert.equal(r.groups.references.items[1].snippet, 'return sensor->level;');
  assert.equal(r.groups.references.items[2].snippet, undefined);
});

test('autoOpener opens panel once for supported C/C++ editor, restores editor focus, and respects autoOpen setting', async () => {
  const docC = document(a, 'c', ['int tick;']);
  const docMd = document(uri('/root/readme.md'), 'markdown', ['# hi']);
  const cEditor = { document: docC, viewColumn: 1, selection: { active: pos(0, 4) } };
  const mdEditor = { document: docMd, viewColumn: 1, selection: { active: pos(0, 1) } };
  const executed = [];
  const shown = [];
  let setting = true;
  const mockVscode = {
    commands: { executeCommand: async cmd => { executed.push(cmd); } },
    workspace: { getConfiguration: () => ({ get: (_k, def) => (setting === undefined ? def : setting) }) },
    window: { showTextDocument: async (doc, opts) => { shown.push([doc, opts]); } }
  };

  // Non-C/C++ editor does not trigger auto-open.
  const opener = createAutoOpener(mockVscode);
  await opener.maybeOpen(mdEditor);
  assert.equal(executed.length, 0);

  // Disabled configuration does not trigger auto-open.
  setting = false;
  await opener.maybeOpen(cEditor);
  assert.equal(executed.length, 0);

  // Enabled configuration opens once and restores focus to source editor.
  setting = true;
  await opener.maybeOpen(cEditor);
  await opener.maybeOpen(cEditor);
  assert.deepEqual(executed, ['sourceInsightPanels.view.focus']);
  assert.equal(shown.length, 1);
  assert.equal(shown[0][0], docC);
  assert.equal(shown[0][1].preserveFocus, false);

  // Pre-resolved view skips auto-open.
  const opener2 = createAutoOpener(mockVscode);
  opener2.markOpened();
  await opener2.maybeOpen(cEditor);
  assert.equal(executed.length, 1);
});

test('parseSource extracts C functions, macros, structs, calls while ignoring comments and strings', () => {
  const code = [
    '/* fake_fn(); */',
    '#define WAIT_INIT_TIMER 10U',
    'typedef struct { int level; } SensorCfg;',
    'extern uint8 sensor_get_check_flag(void);',
    'static void helper(void) {',
    '  const char *msg = "sensor_get_check_flag();";',
    '  helper_inner();',
    '}',
    'void sensor_get_check_flag(void) {',
    '  helper();',
    '  helper();',
    '}'
  ].join('\n');
  const parsed = parseSource(code, 'check.c');
  assert(parsed.defs.some(d => d.name === 'WAIT_INIT_TIMER' && !d.isFunction));
  assert(parsed.defs.some(d => d.name === 'SensorCfg' && !d.isFunction));
  assert(parsed.defs.some(d => d.name === 'sensor_get_check_flag' && d.kind === 'declaration' && d.isFunction));
  assert(parsed.defs.some(d => d.name === 'sensor_get_check_flag' && d.kind === 'definition' && d.isFunction));
  assert(!parsed.calls.some(c => c.callee === 'fake_fn'));
  assert(!parsed.calls.some(c => c.callee === 'sensor_get_check_flag'));
  const callsToHelper = parsed.calls.filter(c => c.callee === 'helper');
  assert.equal(callsToHelper.length, 2);
});

test('computeBlockCommentState detects whether preview snippet starts inside a multi-line comment', () => {
  const lines = [
    '/******************************************************************************',
    ' * Function Name: sensor_get_check_flag',
    ' * Return: none',
    ' * Author: 2026/11/25, demo_author create this function',
    ' ******************************************************************************/',
    'void sensor_get_check_flag(void) {',
    '  return;',
    '}'
  ];
  const doc = document(a, 'c', lines);
  assert.equal(computeBlockCommentState(doc, 0), false);
  assert.equal(computeBlockCommentState(doc, 2), true);
  assert.equal(computeBlockCommentState(doc, 5), false);
});

test('workspace indexer provides instant phase-1 context/relations and LRU cache serves repeat lookups without LSP delay', async () => {
  const fileA = uri('/root/check.c');
  const fileB = uri('/root/app.c');
  const docA = document(fileA, 'c', [
    'static int helper(void) { return 1; }',
    'void run_task(void) {',
    '  helper();',
    '}'
  ]);
  const docB = document(fileB, 'c', [
    'extern void run_task(void);',
    'void main_loop(void) {',
    '  run_task();',
    '  run_task();',
    '}'
  ]);
  const textByUri = new Map([[fileA.toString(), docA], [fileB.toString(), docB]]);
  const vs = host({}, [docA, docB], {
    stat: async () => ({ mtime: 1, size: 100 }),
    readFile: async u => Buffer.from(Array.from({ length: textByUri.get(u.toString()).lineCount }, (_, i) => textByUri.get(u.toString()).lineAt(i).text).join('\n'), 'utf8')
  });
  vs.workspace.findFiles = async () => [fileA, fileB];
  docA.getText = () => Array.from({ length: docA.lineCount }, (_, i) => docA.lineAt(i).text).join('\n');
  docB.getText = () => Array.from({ length: docB.lineCount }, (_, i) => docB.lineAt(i).text).join('\n');

  const indexer = createWorkspaceIndexer(vs);
  await indexer.rebuild();

  let lspCalls = 0;
  vs.commands.executeCommand = async cmd => {
    lspCalls += 1;
    if (cmd === 'vscode.executeDefinitionProvider') return [location(fileA, 1, 5)];
    return [];
  };
  const model = createModel(vs, { indexer });
  const req = request(fileB, 'run_task', 'c');

  // Phase 1 fast lookup hits pre-built index immediately with 0 LSP calls
  const fastCtx = await model.fastContext(req);
  const fastRel = await model.fastRelations(req);
  assert.equal(fastCtx.source, 'index');
  assert(fastCtx.items.some(i => i.kinds.includes('definition') && i.path.includes('check.c')));
  assert.equal(fastRel.source, 'index');
  assert.equal(fastRel.groups.incoming.items[0].name, 'main_loop');
  assert.equal(fastRel.groups.incoming.items[0].callCount, 2);
  assert.equal(lspCalls, 0);

  // Full query runs LSP & caches result; subsequent fastContext hits LRU cache
  await model.context(req);
  const callsAfterFull = lspCalls;
  const cachedCtx = await model.fastContext(req);
  assert.equal(cachedCtx.cached, true);
  assert.equal(lspCalls, callsAfterFull);
  indexer.dispose();
});

test('LSP and indexer preserve exact sorted call occurrences and expand 2-level hierarchy without cycles', async () => {
  const rootFn = hierarchy(c, 5, 'frame_get_packet');
  const l1A = hierarchy(a, 10, 'bus_frame_handler');
  const l1B = hierarchy(a, 30, 'rx_hook_primary');
  const l2A = hierarchy(b, 8, 'sensor_handler_10ms');
  const x = host({
    'vscode.prepareCallHierarchy': [rootFn],
    'vscode.provideIncomingCalls': item => {
      if (item === rootFn) {
        return [
          { from: l1A, fromRanges: [range(224, 4), range(196, 4), range(210, 4)] },
          { from: l1B, fromRanges: [range(35, 2)] }
        ];
      }
      if (item === l1A) {
        return [
          { from: l2A, fromRanges: [range(15, 2)] },
          { from: rootFn, fromRanges: [range(7, 2)] } // cycle back to root must be filtered
        ];
      }
      return [];
    },
    'vscode.provideOutgoingCalls': () => []
  });
  const rel = await createModel(x).relations({ ...request(c, 'frame_get_packet', 'c'), depth: 2 });
  assert.equal(rel.depth, 2);
  const firstCaller = rel.groups.incoming.items[0];
  assert.deepEqual(firstCaller.occurrences.map(o => o.line), [197, 211, 225]);
  assert.equal(firstCaller.children.length, 1);
  assert.equal(firstCaller.children[0].name, 'sensor_handler_10ms');
  assert.equal(firstCaller.children[0].occurrences[0].line, 16);
});

test('provider registers opaque IDs for occurrences and children, handles setDepth, and suppresses sync after relation jump', async () => {
  const messages = [];
  const openedSelections = [];
  const inbound = emitter(), visible = emitter(), dispose = emitter(), active = emitter(),
    selection = emitter(), change = emitter(), close = emitter();
  const docC = document(c, 'c', Array.from({ length: 30 }, (_, i) => i === 5 ? 'void frame_get_packet(void) {}' : '// ' + i));
  const docA = document(a, 'c', Array.from({ length: 240 }, (_, i) => i === 196 ? '  frame_get_packet();' : i === 210 ? '  frame_get_packet();' : '// ' + i));
  const editorC = { document: docC, viewColumn: 1, selection: { active: pos(5, 6) } };
  const vs = host({}, [docC, docA]);
  vs.Uri = { joinPath: (base, ...segments) => uri(base.path + '/' + segments.join('/')) };
  vs.ViewColumn = { Active: -1 };
  vs.workspace.openTextDocument = async u => (u.toString() === docA.uri.toString() ? docA : docC);
  vs.workspace.onDidChangeTextDocument = change.on;
  vs.workspace.onDidCloseTextDocument = close.on;
  vs.window = {
    activeTextEditor: editorC,
    onDidChangeTextEditorSelection: selection.on,
    onDidChangeActiveTextEditor: active.on,
    showTextDocument: async (_d, opts) => { openedSelections.push(opts.selection); },
    showWarningMessage: assert.fail
  };
  const view = {
    visible: true,
    onDidChangeVisibility: visible.on,
    onDidDispose: dispose.on,
    webview: {
      onDidReceiveMessage: inbound.on,
      asWebviewUri: u => u.path,
      cspSource: 'mock-resource',
      postMessage: async m => { messages.push(m); }
    }
  };
  const queriedDepths = [];
  const mockModel = {
    context: async () => ({ items: [] }),
    relations: async req => {
      queriedDepths.push(req.depth || 1);
      return {
        name: 'frame_get_packet',
        depth: req.depth || 1,
        groups: {
          incoming: {
            state: 'ok',
            limited: false,
            items: [{
              location: location(a, 10, 0),
              name: 'bus_frame_handler',
              navigable: true,
              path: a.path,
              occurrences: [
                { location: location(a, 196, 2), line: 197 },
                { location: location(a, 210, 2), line: 211 }
              ],
              ...(req.depth === 2 ? {
                children: [{ location: location(b, 4, 0), name: 'sensor_handler_10ms', navigable: true, path: b.path }]
              } : {})
            }]
          }
        }
      };
    }
  };
  createProvider(vs, uri('/extension'), mockModel).resolveWebviewView(view);
  await inbound.fire({ type: 'ready', depth: 1 });
  await until(() => messages.some(m => m.status === 'ready' && m.relations?.groups?.incoming?.items?.length), 'initial relation ready');

  // Switch depth to 2
  await inbound.fire({ type: 'setDepth', depth: 2 });
  await until(() => queriedDepths.includes(2) && messages.at(-1)?.relations?.groups?.incoming?.items[0]?.children?.length === 1,
    'expected depth 2 children');
  const snap = messages.at(-1);
  const occId = snap.relations.groups.incoming.items[0].occurrences[1].id;
  assert.equal(occId, 'incoming:0:o1');

  // Click line occurrence inside function card and ensure immediate selection event does not overwrite symbol
  await inbound.fire({ type: 'open', revision: snap.revision, id: occId });
  assert.deepEqual(openedSelections[0].start, pos(210, 2));
  const msgCountAfterJump = messages.length;
  vs.window.activeTextEditor = { document: docA, viewColumn: 1, selection: { active: pos(196, 3) } };
  await selection.fire({ textEditor: vs.window.activeTextEditor });
  await tick(100);
  assert.equal(messages.length, msgCountAfterJump);
  await dispose.fire();
});

test('clampFontSize bounds values and provider syncs setFontSize and configuration changes', async () => {
  assert.equal(clampFontSize(undefined), 14);
  assert.equal(clampFontSize(5), 10);
  assert.equal(clampFontSize(99), 26);
  assert.equal(clampFontSize(17.6), 18);

  const messages = [];
  const updates = [];
  const inbound = emitter(), visible = emitter(), dispose = emitter(), active = emitter(),
    selection = emitter(), change = emitter(), close = emitter(), configChange = emitter();
  let configuredSize = 16;
  const vs = host({}, []);
  vs.Uri = { joinPath: (base, ...segments) => uri(base.path + '/' + segments.join('/')) };
  vs.ViewColumn = { Active: -1 };
  vs.ConfigurationTarget = { Global: 1 };
  vs.workspace.onDidChangeTextDocument = change.on;
  vs.workspace.onDidCloseTextDocument = close.on;
  vs.workspace.onDidChangeConfiguration = configChange.on;
  vs.workspace.getConfiguration = () => ({
    get: (_k, def) => configuredSize ?? def,
    update: async (key, val, target) => { configuredSize = val; updates.push([key, val, target]); }
  });
  vs.window = { activeTextEditor: undefined, onDidChangeTextEditorSelection: selection.on, onDidChangeActiveTextEditor: active.on };
  const view = {
    visible: true,
    onDidChangeVisibility: visible.on,
    onDidDispose: dispose.on,
    webview: { onDidReceiveMessage: inbound.on, asWebviewUri: u => u.path, cspSource: 'mock-resource',
      postMessage: async m => { messages.push(m); } }
  };

  createProvider(vs, uri('/extension'), { context: async () => ({ items: [] }), relations: async () => ({ groups: {} }) }).resolveWebviewView(view);
  await inbound.fire({ type: 'ready' });
  assert(messages.some(m => m.type === 'fontSize' && m.fontSize === 16));

  await inbound.fire({ type: 'setFontSize', fontSize: 32 });
  assert.equal(messages.at(-1).type, 'fontSize');
  assert.equal(messages.at(-1).fontSize, 26);
  assert.deepEqual(updates.at(-1), ['fontSize', 26, 1]);

  configuredSize = 18;
  await configChange.fire({ affectsConfiguration: key => key === 'sourceInsightPanels.fontSize' });
  assert.equal(messages.at(-1).fontSize, 18);
  await dispose.fire();
});

test('jumpToTarget converts plain index/openLine ranges into real vscode.Range before validateRange', async () => {
  const messages = [];
  const opened = [];
  const inbound = emitter(), visible = emitter(), dispose = emitter(), active = emitter(),
    selection = emitter(), change = emitter(), close = emitter();
  class StrictRange {
    constructor(sl, sc, el, ec) {
      this.start = { line: sl, character: sc };
      this.end = { line: el, character: ec };
    }
  }
  const docC = {
    ...document(c, 'c', ['void root(void) {}']),
    validateRange: r => {
      if (!(r instanceof StrictRange)) throw new TypeError('Illegal argument: range');
      return r;
    }
  };
  const docA = {
    ...document(a, 'c', ['// 0', 'void bus_disable_standby(void) {}', 'void call_site(void) { root(); }']),
    validateRange: r => {
      if (!(r instanceof StrictRange)) throw new TypeError('Illegal argument: range');
      return r;
    }
  };
  const vs = host({}, [docC, docA]);
  vs.Range = StrictRange;
  vs.Uri = { joinPath: (base, ...segments) => uri(base.path + '/' + segments.join('/')) };
  vs.ViewColumn = { Active: -1 };
  vs.workspace.openTextDocument = async u => (u.toString() === docA.uri.toString() ? docA : docC);
  vs.workspace.onDidChangeTextDocument = change.on;
  vs.workspace.onDidCloseTextDocument = close.on;
  vs.window = {
    activeTextEditor: { document: docC, viewColumn: 1, selection: { active: pos(0, 6) } },
    onDidChangeTextEditorSelection: selection.on,
    onDidChangeActiveTextEditor: active.on,
    showTextDocument: async (d, opts) => { opened.push([d.uri.path, opts.selection]); },
    showWarningMessage: msg => assert.fail('Unexpected warning: ' + msg)
  };
  const view = {
    visible: true,
    onDidChangeVisibility: visible.on,
    onDidDispose: dispose.on,
    webview: {
      onDidReceiveMessage: inbound.on,
      asWebviewUri: u => u.path,
      cspSource: 'mock-resource',
      postMessage: async m => { messages.push(m); }
    }
  };
  const plainIndexModel = {
    context: async () => ({ items: [{ location: location(a, 1, 5), path: a.path, kinds: ['definition'],
      lines: [{ line: 2, text: 'void bus_disable_standby(void) {}' }], fromLine: 1, throughLine: 3 }] }),
    relations: async () => ({
      name: 'root',
      groups: {
        incoming: {
          state: 'ok',
          limited: false,
          items: [{
            location: location(a, 1, 5),
            name: 'bus_disable_standby',
            navigable: true,
            path: a.path,
            occurrences: [{ location: location(a, 2, 23), line: 3 }]
          }]
        }
      }
    })
  };
  createProvider(vs, uri('/extension'), plainIndexModel).resolveWebviewView(view);
  await inbound.fire({ type: 'ready' });
  await until(() => messages.some(m => m.status === 'ready' && m.relations?.groups?.incoming?.items?.length), 'ready');
  const rev = messages.at(-1).revision;

  await inbound.fire({ type: 'open', revision: rev, id: 'incoming:0' });
  await inbound.fire({ type: 'open', revision: rev, id: 'incoming:0:o0' });
  await inbound.fire({ type: 'openLine', revision: rev, id: 'context:0', line: 2 });
  assert.equal(opened.length, 3);
  assert(opened.every(([, sel]) => sel instanceof StrictRange));
  assert.deepEqual(opened[0][1].start, pos(1, 5));
  assert.deepEqual(opened[1][1].start, pos(2, 23));
  assert.deepEqual(opened[2][1].start, pos(1, 0));
  await dispose.fire();
});

test('clicking relation item keeps Relation Window intact across editor sync, autoSave index updates, and resumes on user move', async () => {
  const messages = [];
  const inbound = emitter(), visible = emitter(), dispose = emitter(), active = emitter(),
    selection = emitter(), change = emitter(), close = emitter(), indexUpdated = emitter();
  const docC = document(c, 'c', ['void root(void) {}']);
  const docA = document(a, 'c', ['// 0', 'void caller_fn(void) {}', 'void call_site(void) { caller_fn(); }']);
  const editorC = { document: docC, viewColumn: 1, selection: { active: pos(0, 6) } };
  const vs = host({}, [docC, docA]);
  vs.Uri = { joinPath: (base, ...segments) => uri(base.path + '/' + segments.join('/')) };
  vs.ViewColumn = { Active: -1 };
  vs.TextEditorSelectionChangeKind = { Keyboard: 1, Mouse: 2, Command: 3 };
  vs.workspace.openTextDocument = async u => (u.toString() === docA.uri.toString() ? docA : docC);
  vs.workspace.onDidChangeTextDocument = change.on;
  vs.workspace.onDidCloseTextDocument = close.on;
  vs.window = {
    activeTextEditor: editorC,
    onDidChangeTextEditorSelection: selection.on,
    onDidChangeActiveTextEditor: active.on,
    showTextDocument: async () => {},
    showWarningMessage: assert.fail
  };
  const view = {
    visible: true,
    onDidChangeVisibility: visible.on,
    onDidDispose: dispose.on,
    webview: {
      onDidReceiveMessage: inbound.on,
      asWebviewUri: u => u.path,
      cspSource: 'mock-resource',
      postMessage: async m => { messages.push(m); }
    }
  };
  const queried = [];
  const fakeModel = {
    context: async req => { queried.push('ctx:' + req.symbol); return { items: [{ location: location(c, 0, 5), path: c.path, kinds: ['definition'], lines: [] }] }; },
    relations: async req => {
      queried.push('rel:' + req.symbol);
      return {
        name: req.symbol,
        groups: {
          incoming: { state: 'ok', limited: false, items: [{ location: location(a, 1, 5), name: 'caller_fn', navigable: true, path: a.path }] }
        }
      };
    },
    invalidateCache: () => {}
  };
  const indexerController = { onDidUpdate: indexUpdated.on };
  createProvider(vs, uri('/extension'), fakeModel, undefined, indexerController).resolveWebviewView(view);
  await inbound.fire({ type: 'ready' });
  await until(() => messages.some(m => m.status === 'ready' && m.symbol === 'root'), 'initial root ready');
  const initialCount = messages.length;

  // Jump via Relation item to docA line 1
  const rev = messages.at(-1).revision;
  await inbound.fire({ type: 'open', revision: rev, id: 'incoming:0' });
  const editorA = { document: docA, viewColumn: 1, selection: { active: pos(1, 6) } };
  vs.window.activeTextEditor = editorA;

  // Programmatic active-editor / Command selection / autoSave index updates must NOT refresh Relation Window
  await active.fire(editorA);
  await selection.fire({ textEditor: editorA, kind: vs.TextEditorSelectionChangeKind.Command });
  await indexUpdated.fire();
  await tick(100);
  assert.equal(messages.length, initialCount);
  assert.equal(messages.at(-1).symbol, 'root');

  // Explicit user mouse move to another symbol in docA resumes tracking
  editorA.selection = { active: pos(2, 24) };
  await selection.fire({ textEditor: editorA, kind: vs.TextEditorSelectionChangeKind.Mouse });
  await until(() => messages.some(m => m.symbol === 'caller_fn' && m.status === 'ready'), 'user mouse move should resume tracking');
  await dispose.fire();
});

test('detectLocale maps VS Code language codes to en, zh, or ja and webview renders matching locale', () => {
  assert.equal(detectLocale({ env: { language: 'en' } }), 'en');
  assert.equal(detectLocale({ env: { language: 'en-US' } }), 'en');
  assert.equal(detectLocale({ env: { language: 'zh-cn' } }), 'zh');
  assert.equal(detectLocale({ env: { language: 'zh-tw' } }), 'zh');
  assert.equal(detectLocale({ env: { language: 'ja' } }), 'ja');
  assert.equal(detectLocale({ env: { language: 'fr' } }), 'en');

  const checkHtml = lang => {
    const view = {
      visible: false,
      onDidChangeVisibility: () => ({ dispose() {} }),
      onDidDispose: () => ({ dispose() {} }),
      webview: { onDidReceiveMessage: () => ({ dispose() {} }), asWebviewUri: u => u.path, cspSource: 'csp', postMessage: async () => {} }
    };
    const vs = host({});
    vs.env = { language: lang };
    vs.Uri = { joinPath: (base, ...s) => uri(base.path + '/' + s.join('/')) };
    vs.workspace.onDidChangeTextDocument = () => ({ dispose() {} });
    vs.workspace.onDidCloseTextDocument = () => ({ dispose() {} });
    vs.window = {
      activeTextEditor: undefined,
      onDidChangeTextEditorSelection: () => ({ dispose() {} }),
      onDidChangeActiveTextEditor: () => ({ dispose() {} })
    };
    createProvider(vs, uri('/ext'), { context: async () => ({ items: [] }), relations: async () => ({ groups: {} }) }).resolveWebviewView(view);
    return view.webview.html;
  };

  assert.match(checkHtml('en'), /<html lang="en" data-locale="en">/);
  assert.match(checkHtml('en'), /Waiting for symbol\./);
  assert.match(checkHtml('zh-cn'), /<html lang="zh-CN" data-locale="zh">/);
  assert.match(checkHtml('ja'), /<html lang="ja" data-locale="ja">/);
});

test('Context Window double-click jumps to exact line or definition while ignoring non-navigable items and controls', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');

  function makeClassList(el) {
    return {
      _set() {
        return new Set(String(el._className || '').split(/\s+/).filter(Boolean));
      },
      _save(set) {
        el._className = [...set].join(' ');
      },
      add(...names) {
        const set = this._set();
        for (const n of names) if (n) set.add(n);
        this._save(set);
      },
      remove(...names) {
        const set = this._set();
        for (const n of names) set.delete(n);
        this._save(set);
      },
      toggle(name, force) {
        const set = this._set();
        if (force === true) set.add(name);
        else if (force === false) set.delete(name);
        else if (set.has(name)) set.delete(name);
        else set.add(name);
        this._save(set);
      },
      contains(name) {
        return this._set().has(name);
      }
    };
  }

  function matchesSelector(el, selector) {
    if (!el || el.nodeType !== 1) return false;
    return selector.split(',').some(part => {
      const token = part.trim();
      if (!token) return false;
      if (token.startsWith('.')) return el.classList.contains(token.slice(1));
      return el.tagName === token.toLowerCase();
    });
  }

  function makeElement(tagName, id = '') {
    const listeners = new Map();
    const attrs = new Map();
    const el = {
      nodeType: 1,
      tagName: String(tagName).toLowerCase(),
      id,
      _className: '',
      children: [],
      parentElement: null,
      style: { setProperty() {} },
      textContent: '',
      title: '',
      disabled: false,
      open: false,
      clientWidth: 400,
      clientHeight: 300,
      scrollTop: 0,
      scrollLeft: 0,
      value: '',
      get className() { return this._className; },
      set className(val) { this._className = String(val || ''); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...nodes) {
        for (const child of nodes) {
          if (child && typeof child === 'object') {
            child.parentElement = this;
            this.children.push(child);
          }
        }
      },
      replaceChildren(...nodes) {
        this.children = [];
        this.append(...nodes);
      },
      closest(selector) {
        let cur = this;
        while (cur) {
          if (matchesSelector(cur, selector)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll() { return []; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(rawEvent) {
        let stopped = false;
        const event = {
          button: 0,
          ...rawEvent,
          target: rawEvent.target || this,
          preventDefault() {},
          stopPropagation() { stopped = true; }
        };
        let cur = this;
        while (cur) {
          const list = cur._listeners.get(event.type) || [];
          for (const fn of list) fn.call(cur, event);
          if (stopped) break;
          cur = cur.parentElement;
        }
      },
      _listeners: listeners
    };
    el.classList = makeClassList(el);
    return el;
  }

  const ids = [
    'splitter', 'context', 'relation', 'index-status', 'back', 'forward', 'pin',
    'depth-1', 'depth-2', 'font-dec', 'font-reset', 'font-inc', 'rel-filter', 'refresh'
  ];
  const byId = new Map(ids.map(id => [id, makeElement(id === 'rel-filter' ? 'input' : 'div', id)]));
  const panesEl = makeElement('main');
  const windowListeners = new Map();
  let state = {};
  const posted = [];
  let selectionCleared = 0;

  const docMock = {
    documentElement: { dataset: { locale: 'en' }, style: { setProperty() {} } },
    querySelector: sel => (sel === '.panes' ? panesEl : null),
    getElementById: id => byId.get(id) || null,
    createElement: tag => makeElement(tag),
    createElementNS: (_ns, tag) => makeElement(tag),
    createTextNode: text => ({ nodeType: 3, textContent: String(text), parentElement: null })
  };

  const windowMock = {
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    getSelection() {
      return { removeAllRanges() { selectionCleared += 1; } };
    }
  };

  const sandbox = {
    document: docMock,
    window: windowMock,
    acquireVsCodeApi: () => ({
      getState: () => state,
      setState: next => { state = next; },
      postMessage: msg => { posted.push(JSON.parse(JSON.stringify(msg))); }
    }),
    requestAnimationFrame: () => 0,
    ResizeObserver: undefined,
    setTimeout,
    clearTimeout,
    console
  };

  const panelPath = path.join(__dirname, '..', 'media', 'panel.js');
  vm.runInNewContext(fs.readFileSync(panelPath, 'utf8'), sandbox, { filename: 'media/panel.js' });

  const messageHandlers = windowListeners.get('message') || [];
  assert.equal(messageHandlers.length, 1);

  messageHandlers[0]({
    data: {
      type: 'snapshot',
      revision: 3,
      status: 'ready',
      symbol: 'tick',
      context: {
        items: [
          {
            id: 'context:0',
            path: 'a.c',
            line: 10,
            kinds: ['definition'],
            navigable: true,
            lines: [
              { line: 10, text: 'void tick(void) {', selected: true, highlight: [5, 9] },
              { line: 12, text: '  return;', selected: false }
            ]
          },
          {
            id: 'context:1',
            path: '//outside/b.c',
            line: 5,
            kinds: ['declaration'],
            navigable: false,
            lines: [
              { line: 5, text: 'void tick(void);', selected: true, highlight: [5, 9] }
            ]
          }
        ]
      },
      relations: { groups: {} }
    }
  });

  posted.length = 0;
  const ctxEl = byId.get('context');
  const [navDetails, blockedDetails] = ctxEl.children;
  const navSummary = navDetails.children.find(c => c.tagName === 'summary');
  const navActions = navDetails.children.find(c => c.classList.contains('preview-actions'));
  const navJumpBtn = navActions.children.find(c => c.tagName === 'button');
  const navPre = navDetails.children.find(c => c.tagName === 'pre');
  const [hitRow, otherRow] = navPre.children;
  const hitSource = hitRow.children.find(c => c.classList.contains('source'));
  const otherLineNo = otherRow.children.find(c => c.classList.contains('line-no'));
  const otherSource = otherRow.children.find(c => c.classList.contains('source'));

  // 1. Left double-click on non-selected code line jumps to that exact line and clears selection.
  otherSource.dispatchEvent({ type: 'dblclick', button: 0 });
  assert.deepEqual(posted.at(-1), { type: 'openLine', id: 'context:0', revision: 3, line: 12 });
  assert.equal(selectionCleared, 1);

  // 2. Left double-click on selected hit line jumps to definition/declaration column via open.
  hitSource.dispatchEvent({ type: 'dblclick', button: 0 });
  assert.deepEqual(posted.at(-1), { type: 'open', id: 'context:0', revision: 3 });
  assert.equal(selectionCleared, 2);

  // 3. Double-clicking line number does not trigger row dblclick handler; single click handles it.
  const countBeforeLineDbl = posted.length;
  otherLineNo.dispatchEvent({ type: 'dblclick', button: 0 });
  assert.equal(posted.length, countBeforeLineDbl);

  // 4. Right-button double-click or single click on code text must not jump.
  otherSource.dispatchEvent({ type: 'dblclick', button: 2 });
  otherSource.dispatchEvent({ type: 'click', button: 0 });
  assert.equal(posted.length, countBeforeLineDbl);

  // 5. Double-clicking blank area inside <pre> jumps to item; double-clicking summary/button does not.
  navPre.dispatchEvent({ type: 'dblclick', button: 0 });
  assert.deepEqual(posted.at(-1), { type: 'open', id: 'context:0', revision: 3 });
  const countAfterPre = posted.length;
  navSummary.dispatchEvent({ type: 'dblclick', button: 0 });
  navJumpBtn.dispatchEvent({ type: 'dblclick', button: 0 });
  assert.equal(posted.length, countAfterPre);

  // 6. Double-clicking #context blank area jumps to first navigable item.
  ctxEl.dispatchEvent({ type: 'dblclick', button: 0 });
  assert.deepEqual(posted.at(-1), { type: 'open', id: 'context:0', revision: 3 });

  // 7. Non-navigable item ignores double-click on code row and preview container.
  const blockedPre = blockedDetails.children.find(c => c.tagName === 'pre');
  const blockedSource = blockedPre.children[0].children.find(c => c.classList.contains('source'));
  const countBeforeBlocked = posted.length;
  blockedSource.dispatchEvent({ type: 'dblclick', button: 0 });
  blockedDetails.dispatchEvent({ type: 'dblclick', button: 0 });
  assert.equal(posted.length, countBeforeBlocked);
});

test('incremental indexer updates maps per file, deduplicates lineSnippets, and syncs fs.stat mtime/size', async () => {
  const fullDoc = (u, lines) => ({
    ...document(u, 'c', lines),
    getText: () => lines.join('\n')
  });
  let linesA = [
    'static void helper_old(void) {}',
    'void worker_fn(void) {',
    '  helper_old();',
    '} // 中文注释'
  ];
  const linesB = [
    'void keep_fn(void) {',
    '  target_sym();',
    '}'
  ];
  const docA = fullDoc(a, linesA);
  const docB = fullDoc(c, linesB);
  let writtenCache = null;
  const vs = {
    workspace: {
      textDocuments: [docA, docB],
      findFiles: async () => [a, c],
      asRelativePath: u => u.path.replace(/^\/root\//, ''),
      fs: {
        stat: async u => (u.toString() === a.toString()
          ? { mtime: 777777, size: Buffer.byteLength(linesA.join('\n'), 'utf8') }
          : { mtime: 1000, size: linesB.join('\n').length }),
        readFile: async u => {
          if (u.toString() === a.toString()) return Buffer.from(linesA.join('\n'), 'utf8');
          if (u.toString() === c.toString()) return Buffer.from(linesB.join('\n'), 'utf8');
          throw new Error('cache miss');
        },
        createDirectory: async () => {},
        writeFile: async (u, data) => {
          const buf = Buffer.from(data);
          const isGz = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
          writtenCache = {
            path: u.path,
            isGz,
            data: JSON.parse((isGz ? zlib.gunzipSync(buf) : buf).toString('utf8'))
          };
        }
      }
    },
    Uri: { joinPath: (base, ...s) => uri(base.path + '/' + s.join('/')) }
  };
  const indexer = createWorkspaceIndexer(vs, { storageUri: uri('/cache') });
  indexer.start();
  await until(() => indexer.getStatus().state === 'ready', 'initial index ready');
  assert.ok(indexer.lookupRelations(request(a, 'helper_old', 'c')));

  // Update docA with UTF-8 multi-byte comment and single-line caller function
  linesA = [
    'static void helper_new(void) {}',
    'void worker_fn(void) { helper_new(); } // 更新中文长度'
  ];
  const editedDocA = fullDoc(a, linesA);
  docA.getText = editedDocA.getText;
  docA.lineAt = editedDocA.lineAt;
  docA.lineCount = editedDocA.lineCount;
  indexer.updateDocument(docA);

  assert.equal(indexer.lookupRelations(request(a, 'helper_old', 'c')), null);
  const newRel = indexer.lookupRelations(request(a, 'helper_new', 'c'));
  assert.equal(newRel.groups.incoming.items[0].name, 'worker_fn');
  assert.equal(newRel.groups.incoming.items[0].occurrences[0].snippet, 'void worker_fn(void) { helper_new(); } // 更新中文长度');
  assert.ok(indexer.lookupRelations(request(c, 'target_sym', 'c')), 'unrelated file must remain indexed');

  // parseSource omits redundant snippet field on refs/calls and keeps lineSnippets table
  const parsed = parseSource(linesA.join('\n'), 'a.c');
  assert.equal(parsed.calls[0].snippet, undefined);
  assert.equal(parsed.refs[0].snippet, undefined);
  assert.equal(parsed.lineSnippets[1], 'void worker_fn(void) { helper_new(); } // 更新中文长度');

  // Remove docB and dispose after async fs.stat resolves to flush pending cache save
  await tick(10);
  indexer.removeUri(c);
  assert.equal(indexer.lookupRelations(request(c, 'target_sym', 'c')), null);
  await indexer.dispose();
  assert.ok(writtenCache && writtenCache.isGz && writtenCache.path.endsWith('/symbol-index-v3.json.gz'));
  assert.equal(writtenCache.data.version, 3);
  assert.equal(writtenCache.data.files[a.toString()].mtime, 777777);
  assert.equal(writtenCache.data.files[a.toString()].size, Buffer.byteLength(linesA.join('\n'), 'utf8'));
});

test('non-C/C++ edits do not invalidate model cache and same-named static functions stay isolated by path', async () => {
  const inbound = emitter(), visible = emitter(), dispose = emitter(), active = emitter(),
    selection = emitter(), change = emitter(), close = emitter();
  const docC = document(c, 'c', ['void tick(void) {}']);
  const docMd = document(uri('/root/notes.md'), 'markdown', ['# Notes']);
  let invalidations = 0;
  const vs = host({}, [docC, docMd]);
  vs.Uri = { joinPath: (base, ...s) => uri(base.path + '/' + s.join('/')) };
  vs.ViewColumn = { Active: -1 };
  vs.workspace.onDidChangeTextDocument = change.on;
  vs.workspace.onDidCloseTextDocument = close.on;
  vs.window = {
    activeTextEditor: { document: docC, viewColumn: 1, selection: { active: pos(0, 6) } },
    onDidChangeTextEditorSelection: selection.on,
    onDidChangeActiveTextEditor: active.on
  };
  const view = {
    visible: true,
    onDidChangeVisibility: visible.on,
    onDidDispose: dispose.on,
    webview: { onDidReceiveMessage: inbound.on, asWebviewUri: u => u.path, cspSource: 'csp', postMessage: async () => {} }
  };
  createProvider(vs, uri('/ext'), {
    context: async () => ({ items: [] }),
    relations: async () => ({ groups: {} }),
    invalidateCache: () => { invalidations += 1; }
  }).resolveWebviewView(view);
  await inbound.fire({ type: 'ready' });
  await change.fire({ document: docMd, contentChanges: [{ text: 'x' }] });
  assert.equal(invalidations, 0);
  await change.fire({ document: docC, contentChanges: [{ text: ' ' }] });
  assert.equal(invalidations, 1);
  await dispose.fire();

  // Same-named static function in two different files must not merge or overwrite scopeChildren
  const sameA = uri('/root/same_a.c');
  const sameB = uri('/root/same_b.c');
  const docSameA = document(sameA, 'c', ['static void init(void) { g_flag = 1; }', 'void caller_a(void) { init(); }']);
  const docSameB = document(sameB, 'c', ['static void init(void) { g_flag = 2; }', 'void caller_b(void) { init(); }']);
  const idx = {
    getVersion: () => 1,
    lookupRelations: () => ({
      groups: {
        incoming: { state: 'ok', items: [] },
        outgoing: { state: 'ok', items: [] },
        references: {
          state: 'ok',
          items: [
            { location: location(sameA, 0, 26), path: '/root/same_a.c', scope: 'init', scopeKey: 'a',
              scopeChildren: [{ location: location(sameA, 1, 5), name: 'caller_a', path: '/root/same_a.c', navigable: true }] },
            { location: location(sameB, 0, 26), path: '/root/same_b.c', scope: 'init', scopeKey: 'b',
              scopeChildren: [{ location: location(sameB, 1, 5), name: 'caller_b', path: '/root/same_b.c', navigable: true }] }
          ]
        },
        supertypes: { state: 'ok', items: [] },
        subtypes: { state: 'ok', items: [] }
      }
    })
  };
  const x = host({
    'vscode.executeReferenceProvider': [location(sameA, 0, 26), location(sameB, 0, 26),
      location(sameA, 0, 28), location(sameB, 0, 28)],
    'vscode.executeDocumentSymbolProvider': u => u.toString() === sameA.toString()
      ? [{ name: 'init', kind: 11, range: range(0, 0, 0, 38) }]
      : [{ name: 'init', kind: 11, range: range(0, 0, 0, 38) }]
  }, [docSameA, docSameB]);
  // Give each file >= 2 refs so referenceGroups inspects both files
  x.workspace.textDocuments = [docSameA, docSameB];
  const rel = await createModel(x, { indexer: idx }).relations({ ...request(sameA, 'g_flag', 'c'), depth: 2 });
  const refA = rel.groups.references.items.find(r => r.path === '/root/same_a.c');
  const refB = rel.groups.references.items.find(r => r.path === '/root/same_b.c');
  assert.equal(refA.scopeChildren[0].name, 'caller_a');
  assert.equal(refB.scopeChildren[0].name, 'caller_b');
});

test('provider drillDown validates opaque ID, re-roots panels, clears jump guard, and pushes history', async () => {
  const messages = [];
  const opened = [];
  const inbound = emitter(), visible = emitter(), dispose = emitter(), active = emitter(),
    selection = emitter(), change = emitter(), close = emitter();
  const docC = document(c, 'c', ['void root(void) {}']);
  const docA = document(a, 'c', ['// 0', 'void caller_fn(void) { root(); }']);
  const vs = host({}, [docC, docA]);
  vs.Uri = { joinPath: (base, ...s) => uri(base.path + '/' + s.join('/')) };
  vs.ViewColumn = { Active: -1 };
  vs.workspace.openTextDocument = async u => (u.toString() === docA.uri.toString() ? docA : docC);
  vs.workspace.onDidChangeTextDocument = change.on;
  vs.workspace.onDidCloseTextDocument = close.on;
  vs.window = {
    activeTextEditor: { document: docC, viewColumn: 1, selection: { active: pos(0, 6) } },
    onDidChangeTextEditorSelection: selection.on,
    onDidChangeActiveTextEditor: active.on,
    showTextDocument: async (d, opts) => { opened.push([d.uri.path, opts.selection]); },
    showWarningMessage: msg => assert.fail('Unexpected warning: ' + msg)
  };
  const view = {
    visible: true,
    onDidChangeVisibility: visible.on,
    onDidDispose: dispose.on,
    webview: { onDidReceiveMessage: inbound.on, asWebviewUri: u => u.path, cspSource: 'csp', postMessage: async m => messages.push(m) }
  };
  const mockModel = {
    context: async req => ({ items: [{ location: location(req.uri, req.position.line, req.position.character), path: req.uri.path, kinds: ['definition'], navigable: true }] }),
    relations: async req => ({
      name: req.symbol,
      groups: req.symbol === 'root' ? {
        incoming: { state: 'ok', limited: false, items: [{ location: location(a, 1, 5), name: 'caller_fn', navigable: true, path: a.path }] }
      } : { incoming: { state: 'ok', limited: false, items: [] } }
    })
  };
  createProvider(vs, uri('/ext'), mockModel).resolveWebviewView(view);
  await inbound.fire({ type: 'ready' });
  await until(() => messages.some(m => m.status === 'ready' && m.symbol === 'root'), 'initial root ready');
  const rev = messages.at(-1).revision;

  // Reject stale revision or unknown ID
  await inbound.fire({ type: 'drillDown', revision: rev - 1, id: 'incoming:0' });
  await inbound.fire({ type: 'drillDown', revision: rev, id: '../evil' });
  await tick(60);
  assert.equal(messages.at(-1).symbol, 'root');

  // First click open sets relationJumpGuard; then drillDown overrides guard and re-roots to caller_fn
  await inbound.fire({ type: 'open', revision: rev, id: 'incoming:0' });
  await inbound.fire({ type: 'drillDown', revision: rev, id: 'incoming:0' });
  await until(() => messages.some(m => m.status === 'ready' && m.symbol === 'caller_fn'), 'drilled down to caller_fn');
  const drilled = messages.at(-1);
  assert.equal(drilled.symbol, 'caller_fn');
  assert.equal(drilled.canBack, true);

  // History back returns cleanly to root
  await inbound.fire({ type: 'history', direction: 'back' });
  await until(() => messages.filter(m => m.symbol === 'root' && m.status === 'ready').length >= 2, 'history back to root');
  await dispose.fire();
});

test('Relation Window renders group filter chips, filters 2-level children, and posts drillDown only on call/type headers', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');

  function makeClassList(el) {
    return {
      _set: () => new Set(String(el._className || '').split(/\s+/).filter(Boolean)),
      _save: set => { el._className = [...set].join(' '); },
      add(...names) { const s = this._set(); names.forEach(n => n && s.add(n)); this._save(s); },
      remove(...names) { const s = this._set(); names.forEach(n => s.delete(n)); this._save(s); },
      toggle(n, f) { const s = this._set(); if (f === true) s.add(n); else if (f === false) s.delete(n); else s.has(n) ? s.delete(n) : s.add(n); this._save(s); },
      contains(n) { return this._set().has(n); }
    };
  }
  function makeElement(tagName, id = '') {
    const listeners = new Map(), attrs = new Map();
    const el = {
      nodeType: 1, tagName: String(tagName).toLowerCase(), id, _className: '', children: [], parentElement: null,
      style: { setProperty() {} }, textContent: '', title: '', disabled: false, clientWidth: 640, clientHeight: 400,
      scrollTop: 0, scrollLeft: 0, value: '', _listeners: listeners,
      get className() { return this._className; }, set className(v) { this._className = String(v || ''); },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'class') el._className = String(v || '');
      },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...nodes) { for (const ch of nodes) if (ch && typeof ch === 'object') { ch.parentElement = this; this.children.push(ch); } },
      replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
      closest: () => null,
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const walk = node => {
          for (const ch of node.children) {
            if ((sel.startsWith('.') && ch.classList?.contains(sel.slice(1))) ||
                (sel === '[data-jump-id]' && ch.getAttribute('data-jump-id') != null)) {
              out.push(ch);
            }
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
      removeEventListener() {},
      dispatchEvent(raw) {
        let stopped = false;
        const ev = { button: 0, ...raw, target: raw.target || this, preventDefault() {}, stopPropagation() { stopped = true; } };
        let cur = this;
        while (cur) {
          for (const fn of (cur._listeners.get(ev.type) || [])) fn.call(cur, ev);
          if (stopped) break;
          cur = cur.parentElement;
        }
      }
    };
    el.classList = makeClassList(el);
    return el;
  }

  const ids = ['splitter', 'context', 'relation', 'index-status', 'back', 'forward', 'pin',
    'depth-1', 'depth-2', 'font-dec', 'font-reset', 'font-inc', 'rel-filter', 'refresh'];
  const byId = new Map(ids.map(id => [id, makeElement(id === 'rel-filter' ? 'input' : 'div', id)]));
  const panesEl = makeElement('main');
  const windowListeners = new Map();
  const posted = [];
  let state = { depth: 2 };
  const docMock = {
    documentElement: { dataset: { locale: 'en' }, style: { setProperty() {} } },
    querySelector: sel => (sel === '.panes' ? panesEl : null),
    getElementById: id => byId.get(id) || null,
    createElement: tag => makeElement(tag),
    createElementNS: (_ns, tag) => makeElement(tag),
    createTextNode: text => ({ nodeType: 3, textContent: String(text), parentElement: null })
  };
  const sandbox = {
    document: docMock,
    window: {
      addEventListener: (t, fn) => { if (!windowListeners.has(t)) windowListeners.set(t, []); windowListeners.get(t).push(fn); },
      getSelection: () => ({ removeAllRanges() {} })
    },
    acquireVsCodeApi: () => ({
      getState: () => state,
      setState: next => { state = next; },
      postMessage: msg => posted.push(JSON.parse(JSON.stringify(msg)))
    }),
    requestAnimationFrame: () => 0, ResizeObserver: undefined, setTimeout, clearTimeout, console
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'media', 'panel.js'), 'utf8'), sandbox, { filename: 'media/panel.js' });

  windowListeners.get('message')[0]({
    data: {
      type: 'snapshot', revision: 5, status: 'ready', symbol: 'root', depth: 2,
      context: { items: [] },
      relations: {
        name: 'root', depth: 2,
        groups: {
          incoming: {
            state: 'ok', items: [{
              id: 'incoming:0', name: 'caller_fn', path: 'a.c', line: 10, navigable: true,
              occurrences: [{ id: 'incoming:0:o0', line: 10 }, { id: 'incoming:0:o1', line: 15 }],
              children: [
                { id: 'incoming:0>c0', name: 'level2_match', path: 'b.c', line: 20, navigable: true },
                { id: 'incoming:0>c1', name: 'level2_other', path: 'b.c', line: 30, navigable: true }
              ]
            }]
          },
          outgoing: { state: 'ok', items: [{ id: 'outgoing:0', name: 'callee_fn', path: 'a.c', line: 40, navigable: true }] },
          references: { state: 'ok', items: [{ id: 'references:0', name: '', path: 'c.c', line: 50, snippet: 'root = 1;', navigable: true }] },
          supertypes: { state: 'not-applicable', items: [] },
          subtypes: { state: 'not-applicable', items: [] }
        }
      }
    }
  });

  const relEl = byId.get('relation');
  const chips = relEl.querySelectorAll('.group-chip');
  assert.deepEqual(chips.map(c => c.textContent), ['All 3', 'Called By 1', 'Calls 1', 'References 1']);

  // Click "Calls 1" chip -> only callee_fn + root remain in SVG
  chips[2].dispatchEvent({ type: 'click', button: 0 });
  assert.equal(relEl.querySelectorAll('.graph-card').length, 1);

  // Switch back to All and filter for 2-level child "level2_match"
  relEl.querySelectorAll('.group-chip')[0].dispatchEvent({ type: 'click', button: 0 });
  const filterBox = byId.get('rel-filter');
  filterBox.value = 'level2_match';
  filterBox.dispatchEvent({ type: 'input' });
  const titlesAfterFilter = relEl.querySelectorAll('.title').map(t => t.textContent);
  assert(titlesAfterFilter.includes('caller_fn'));
  assert(titlesAfterFilter.includes('level2_match'));
  assert(!titlesAfterFilter.includes('level2_other'));

  // Clear filter and double-click caller_fn header -> posts drillDown; double-clicking .card-line or references card does NOT
  filterBox.value = '';
  filterBox.dispatchEvent({ type: 'input' });
  posted.length = 0;
  const callerHdr = relEl.querySelectorAll('[data-jump-id]').find(n => n.getAttribute('data-jump-id') === 'incoming:0');
  callerHdr.dispatchEvent({ type: 'dblclick', button: 0 });
  assert.deepEqual(posted.at(-1), { type: 'drillDown', id: 'incoming:0', revision: 5 });

  const lineRow = relEl.querySelectorAll('.card-line')[0];
  const refCard = relEl.querySelectorAll('[data-jump-id]').find(n => n.getAttribute('data-jump-id') === 'references:0');
  const countBefore = posted.length;
  lineRow.dispatchEvent({ type: 'dblclick', button: 0 });
  refCard.dispatchEvent({ type: 'dblclick', button: 0 });
  assert.equal(posted.length, countBefore);
});

test('parseSource extracts C/C++ enum constants, namespace functions, and class/struct member methods without field false positives', () => {
  const code = [
    'typedef enum {',
    '  STATE_IDLE = 0,',
    '  STATE_RUN = calc_flag(1, 2),',
    '  STATE_FAULT',
    '} SystemState;',
    'enum class BusMode : uint8_t { MODE_OFF = 0, MODE_ACTIVE = 1 };',
    'namespace ctrl {',
    '  struct Engine { int rpm; void stop_all(void); };',
    '  class Driver {',
    '  public:',
    '    void start_loop(void) { stop_all(); }',
    '  private:',
    '    int field_member;',
    '  };',
    '  void ns_init(void) { start_loop(); }',
    '}'
  ].join('\n');
  const parsed = parseSource(code, 'driver.cpp');
  for (const sym of ['STATE_IDLE', 'STATE_RUN', 'STATE_FAULT', 'SystemState', 'BusMode', 'MODE_OFF', 'MODE_ACTIVE', 'Engine', 'Driver']) {
    assert(parsed.defs.some(d => d.name === sym && !d.isFunction), 'Missing non-fn def: ' + sym);
  }
  assert(parsed.defs.some(d => d.name === 'stop_all' && d.kind === 'declaration' && d.isFunction));
  assert(parsed.defs.some(d => d.name === 'start_loop' && d.kind === 'definition' && d.isFunction));
  assert(parsed.defs.some(d => d.name === 'ns_init' && d.kind === 'definition' && d.isFunction));
  assert(!parsed.defs.some(d => d.name === 'rpm'), 'Struct fields must not become global variable defs');
  assert(!parsed.defs.some(d => d.name === 'field_member'), 'Class fields must not become global variable defs');
  assert(parsed.calls.some(c => c.callee === 'stop_all' && parsed.scopes[c.callerIdx]?.name === 'start_loop'));
  assert(parsed.calls.some(c => c.callee === 'start_loop' && parsed.scopes[c.callerIdx]?.name === 'ns_init'));
});

test('activate hot-toggles workspace indexer when sourceInsightPanels.preIndex configuration changes', async () => {
  let preIndexVal = false;
  let capturedProvider;
  const cfgChange = emitter();
  const inbound = emitter(), visible = emitter(), dispose = emitter(), active = emitter(),
    selection = emitter(), change = emitter(), close = emitter();
  const vs = host({}, []);
  vs.Uri = { joinPath: (base, ...s) => uri(base.path + '/' + s.join('/')) };
  vs.workspace.findFiles = async () => [];
  vs.workspace.getConfiguration = () => ({ get: (k, d) => (k === 'preIndex' ? preIndexVal : d) });
  vs.workspace.onDidChangeConfiguration = cfgChange.on;
  vs.workspace.onDidSaveTextDocument = () => ({ dispose() {} });
  vs.workspace.onDidChangeTextDocument = change.on;
  vs.workspace.onDidCloseTextDocument = close.on;
  vs.commands.registerCommand = () => ({ dispose() {} });
  vs.window = {
    activeTextEditor: undefined,
    registerWebviewViewProvider: (_id, p) => { capturedProvider = p; return { dispose() {} }; },
    onDidChangeTextEditorSelection: selection.on,
    onDidChangeActiveTextEditor: active.on
  };

  const subs = [];
  activate({ extensionUri: uri('/ext'), storageUri: uri('/cache'), subscriptions: subs }, vs);
  const posted = [];
  const view = {
    visible: true,
    onDidChangeVisibility: visible.on,
    onDidDispose: dispose.on,
    webview: { onDidReceiveMessage: inbound.on, asWebviewUri: u => u.path, cspSource: 'csp', postMessage: async m => posted.push(m) }
  };
  capturedProvider.resolveWebviewView(view);
  await inbound.fire({ type: 'ready' });
  await until(() => posted.some(m => m.type === 'indexStatus' && m.state === 'off'), 'initially off');

  // Toggle ON -> indexer starts and reports ready
  preIndexVal = true;
  await cfgChange.fire({ affectsConfiguration: k => k === 'sourceInsightPanels.preIndex' });
  await until(() => posted.some(m => m.type === 'indexStatus' && m.state === 'ready'), 'hot enabled');

  // Toggle OFF -> indexer disposes cleanly and emits off
  posted.length = 0;
  preIndexVal = false;
  await cfgChange.fire({ affectsConfiguration: k => k === 'sourceInsightPanels.preIndex' });
  await until(() => posted.some(m => m.type === 'indexStatus' && m.state === 'off'), 'hot disabled');
  for (const s of subs) s.dispose();
});

test('parseSource and sanitizeSource handle extern C, C++ qualifiers, ctor initializers, raw/CRLF strings, and global initializers', () => {
  const { sanitizeSource } = require('../src/indexer');
  const crlfStr = 'const char *s = "hello\\\r\nvoid fake_fn(void) {}";\r\nvoid real_fn(void) {}';
  assert(!sanitizeSource(crlfStr).includes('fake_fn'));

  const rawStr = 'const char *r = R"(has "unbalanced quote fake_raw())";\nconst wchar_t *wr = LR"(wide "unbalanced fake_wraw())";\nvoid after_raw(void) {}';
  const rawParsed = parseSource(rawStr, 'raw.cpp');
  assert(!rawParsed.defs.some(d => d.name === 'fake_raw' || d.name === 'fake_wraw'));
  assert(rawParsed.defs.some(d => d.name === 'after_raw' && d.isFunction));

  const code = [
    'extern "C" /* cmt */ {',
    '  void c_api(void) { c_helper(); }',
    '}',
    'void c_helper(void) {}',
    'class Foo {',
    'public:',
    '  DISALLOW_COPY_AND_ASSIGN(Foo);',
    '  Foo(int v) : x(v), y(0) { init_a(); }',
    '  Foo() : x{1} { init_b(); }',
    '  Foo(const Foo&) = delete;',
    '  virtual void draw() = 0;',
    '  virtual void reset() const = 0;',
    '  int get() const { return x; }',
    '  int calc() const noexcept { return x; }',
    '  int run() const override { return x; }',
    '  int ref() & { return x; }',
    '  struct Inner { int m; } field_var;',
    '  int x; int y;',
    '};',
    'auto trailing_fn(int a) -> int { return a; }',
    'auto arrow_decl(T* p) -> decltype(p->x, int{}) { c_helper(); return 0; }',
    'void attr_fn(void) __attribute__((used)) { c_helper(); }',
    'int g1 = 1, g2 = 2;',
    'int a_var = 1, b_var = { 2, 3 }, c_var = 4;',
    'int sh_a = 1 << 2, sh_b = 3;',
    'bool cmp_a = (a_var < b_var), cmp_b = true;',
    'const int tbl[] = { 1, 2, 3 };',
    'const char *buf[buf];',
    'struct S { int m; } s1 = { 1 }, s2 = { 2 };',
    'static struct St { int m; } st1 = { 1 }, st2 = { 2 };',
    'extern struct Ex { int m; } ex1, ex2;',
    'static int init_a = { 1 }, init_b = 2;'
  ].join('\n');
  const parsed = parseSource(code, 'modern.cpp');
  for (const fn of ['c_api', 'c_helper', 'Foo', 'draw', 'reset', 'get', 'calc', 'run', 'ref', 'trailing_fn', 'arrow_decl', 'attr_fn']) {
    assert(parsed.defs.some(d => d.name === fn && d.isFunction), 'Missing fn: ' + fn);
  }
  assert(!parsed.defs.some(d => d.name === 'DISALLOW_COPY_AND_ASSIGN'));
  assert(!parsed.defs.some(d => d.name === '__attribute__'));
  assert(!parsed.defs.some(d => d.name === 'y' && d.isFunction));
  assert(!parsed.defs.some(d => d.name === 'x' && d.isFunction));
  assert(!parsed.defs.some(d => d.name === 'field_var'));
  assert(parsed.calls.some(call => call.callee === 'c_helper' && parsed.scopes[call.callerIdx]?.name === 'c_api'));
  assert(parsed.calls.some(call => call.callee === 'c_helper' && parsed.scopes[call.callerIdx]?.name === 'arrow_decl'));
  assert(parsed.calls.some(call => call.callee === 'init_a' && parsed.scopes[call.callerIdx]?.name === 'Foo'));
  assert(parsed.calls.some(call => call.callee === 'init_b' && parsed.scopes[call.callerIdx]?.name === 'Foo'));
  for (const g of ['g1', 'g2', 'a_var', 'b_var', 'c_var', 'sh_a', 'sh_b', 'cmp_a', 'cmp_b', 'tbl', 'buf', 's1', 's2', 'st1', 'st2', 'ex1', 'ex2', 'init_a', 'init_b']) {
    assert(parsed.defs.some(d => d.name === g && !d.isFunction), 'Missing global var: ' + g);
  }
  assert.equal(parsed.defs.find(d => d.name === 'buf')?.col, 12);
  assert.equal(parsed.defs.find(d => d.name === 'st1')?.isStatic, true);
  assert.equal(parsed.defs.find(d => d.name === 'st2')?.isStatic, true);
  assert.deepEqual(parsed.defs.filter(d => d.name === 'ex1').map(d => d.kind), ['declaration']);
  assert.deepEqual(parsed.defs.filter(d => d.name === 'ex2').map(d => d.kind), ['declaration']);
  assert.equal(parsed.defs.find(d => d.name === 'init_a')?.isStatic, true);
  assert.equal(parsed.defs.find(d => d.name === 'init_b')?.isStatic, true);
});

test('indexer isolates static callees, evicts oversized files, and queues rebuild during active scan', async () => {
  const fileA = uri('/root/mod_a.c');
  const fileB = uri('/root/mod_b.c');
  let textA = 'static void helper(void) {}\nvoid entry_a(void) { helper(); }\n';
  const textB = 'static void helper(void) {}\nvoid entry_b(void) { helper(); }\n';
  let sizeA = Buffer.byteLength(textA, 'utf8');
  let scanGate = null;
  let findCalls = 0;
  const vs = {
    workspace: {
      textDocuments: [],
      findFiles: async () => {
        findCalls += 1;
        if (scanGate && findCalls === 1) await scanGate.promise;
        return [fileA, fileB];
      },
      asRelativePath: u => u.path.replace(/^\/root\//, ''),
      fs: {
        stat: async u => (u.toString() === fileA.toString() ? { mtime: 10, size: sizeA } : { mtime: 10, size: Buffer.byteLength(textB, 'utf8') }),
        readFile: async u => Buffer.from(u.toString() === fileA.toString() ? textA : textB, 'utf8')
      }
    },
    Uri: { joinPath: (base, ...s) => uri(base.path + '/' + s.join('/')) }
  };

  // Queue rebuild while initial scan is running.
  scanGate = deferred();
  const indexer = createWorkspaceIndexer(vs);
  indexer.start();
  await tick(5);
  await indexer.rebuild();
  scanGate.resolve();
  await until(() => findCalls >= 2 && indexer.getStatus().state === 'ready', 'queued rebuild did not run');

  // Outgoing static callee from entry_b must point to mod_b.c, not mod_a.c.
  const relB = indexer.lookupRelations(request(fileB, 'entry_b', 'c'));
  assert.equal(relB.groups.outgoing.items[0].path, 'mod_b.c');

  // Oversized updateDocument removes stale entries from index.
  const hugeText = 'void entry_a(void) {}\n' + ' '.repeat(1024 * 1024 + 16);
  indexer.updateDocument({ ...document(fileA, 'c', ['']), getText: () => hugeText });
  assert.equal(indexer.lookupRelations(request(fileA, 'entry_a', 'c')), null);

  // Oversized parseOneUri removes stale entries from index.
  sizeA = 1024 * 1024 + 100;
  await indexer.updateUri(fileA);
  assert.equal(indexer.lookupRelations(request(fileA, 'entry_a', 'c')), null);
  indexer.dispose();
});

test('model avoids cross-file merge by name, avoids wrong comment highlight, and marks blocked index preview unnavigable', async () => {
  const fileA = uri('/root/one.c');
  const fileB = uri('/root/two.c');
  const docA = document(fileA, 'c', ['/* tick */ void real_sym(void) {}']);
  const x = host({
    'vscode.executeDefinitionProvider': [location(fileA, 0, 16)]
  }, [docA]);
  // Symbol 'tick' appears in comment at col 3, NOT at col 16 -> must not falsely highlight comment token.
  const ctxRes = await createModel(x).context({ ...request(fileA, 'tick', 'c') });
  assert.equal(ctxRes.items[0].lines[0].highlight, undefined);

  // mergeRelationGroups must not attach fileB occurrences to fileA item sharing the same name.
  const idx = {
    getVersion: () => 1,
    lookupRelations: () => ({
      groups: {
        incoming: {
          state: 'ok',
          items: [{
            name: 'worker',
            path: '/root/two.c',
            location: location(fileB, 2, 0),
            occurrences: [{ location: location(fileB, 5, 2), line: 6 }],
            children: [{ name: 'only_in_b', path: '/root/two.c', location: location(fileB, 1, 0), navigable: true }]
          }]
        },
        outgoing: { state: 'ok', items: [] },
        references: { state: 'ok', items: [] },
        supertypes: { state: 'ok', items: [] },
        subtypes: { state: 'ok', items: [] }
      }
    })
  };
  const y = host({
    'vscode.prepareCallHierarchy': [hierarchy(fileA, 0, 'tick')],
    'vscode.provideIncomingCalls': () => [{ from: hierarchy(fileA, 4, 'worker') }],
    'vscode.provideOutgoingCalls': () => []
  });
  const relRes = await createModel(y, { indexer: idx }).relations(request(fileA, 'tick', 'c'));
  assert.equal(relRes.groups.incoming.items[0].occurrences, undefined);
  assert.equal(relRes.groups.incoming.items[0].children, undefined);

  // Blocked index preview must report navigable: false.
  const remote = { ...uri('/root/remote.c', 'vscode-remote'), authority: 'ssh-remote+A' };
  const outside = { ...uri('/root/outside.c', 'vscode-remote'), authority: 'ssh-remote+B' };
  const blockedIdx = {
    getVersion: () => 1,
    lookupContext: async (req, previewFn, cur) => {
      const p = await previewFn(location(outside, 0, 0), req, cur);
      return { items: [{ location: location(outside, 0, 0), kinds: ['definition'], navigable: p.previewState !== 'blocked', path: outside.path, ...p }], source: 'index' };
    }
  };
  const z = host({}, []);
  const fastCtx = await createModel(z, { indexer: blockedIdx }).fastContext(request(remote, 'tick', 'c'));
  assert.equal(fastCtx.items[0].navigable, false);
  assert.equal(fastCtx.items[0].previewState, 'blocked');
});

test('detectLocale defaults to en, autoOpener retries after failure, fontSize respects workspace target, and panel keeps filter on same symbol', async () => {
  assert.equal(detectLocale({ env: { language: '' } }), 'en');
  assert.equal(detectLocale({}), 'en');

  // autoOpener retries after an early command failure and guards concurrent calls.
  let attempts = 0;
  const openGate = deferred();
  const opener = createAutoOpener({
    commands: {
      executeCommand: async () => {
        attempts += 1;
        if (attempts === 1) throw Error('not ready');
        await openGate.promise;
      }
    },
    workspace: { getConfiguration: () => ({ get: (_k, d) => d }) },
    window: { showTextDocument: async () => {} }
  });
  const ed = { document: document(a, 'c', ['int x;']), viewColumn: 1, selection: { active: pos(0, 4) } };
  await opener.maybeOpen(ed);
  const p1 = opener.maybeOpen(ed);
  const p2 = opener.maybeOpen(ed);
  openGate.resolve();
  await Promise.all([p1, p2]);
  assert.equal(attempts, 2);

  // setFontSize updates Workspace target when workspaceValue is set, initial HTML reflects fontSize,
  // and snapshot.symbolId stays opaque (never leaks file URI).
  const updates = [];
  const sentMsgs = [];
  const inbound = emitter(), dispose = emitter();
  const vs = host({}, []);
  vs.Uri = { joinPath: (base, ...s) => uri(base.path + '/' + s.join('/')) };
  vs.ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };
  vs.workspace.onDidChangeTextDocument = () => ({ dispose() {} });
  vs.workspace.onDidCloseTextDocument = () => ({ dispose() {} });
  vs.workspace.getConfiguration = () => ({
    get: (_k, d) => 18 ?? d,
    inspect: () => ({ workspaceValue: 18 }),
    update: async (k, v, target) => updates.push([k, v, target])
  });
  vs.window = { activeTextEditor: { document: document(a, 'c', ['int tick;']), viewColumn: 1, selection: { active: pos(0, 5) } },
    onDidChangeTextEditorSelection: () => ({ dispose() {} }), onDidChangeActiveTextEditor: () => ({ dispose() {} }) };
  const view = {
    visible: true,
    onDidChangeVisibility: () => ({ dispose() {} }),
    onDidDispose: dispose.on,
    webview: { onDidReceiveMessage: inbound.on, asWebviewUri: u => u.path, cspSource: 'csp', postMessage: async m => sentMsgs.push(m) }
  };
  createProvider(vs, uri('/ext'), { context: async () => ({ items: [] }), relations: async () => ({ groups: {} }) }).resolveWebviewView(view);
  assert.match(view.webview.html, /id="font-reset"[^>]*>18<\/button>/);
  await inbound.fire({ type: 'ready' });
  await until(() => sentMsgs.some(m => m.type === 'snapshot' && m.status === 'ready'), 'snapshot ready');
  const snapMsg = sentMsgs.filter(m => m.type === 'snapshot').at(-1);
  assert.match(snapMsg.symbolId, /^s\d+$/);
  assert(!snapMsg.symbolId.includes('/root/a.c'));
  await inbound.fire({ type: 'setFontSize', fontSize: 20 });
  assert.deepEqual(updates, [['fontSize', 20, 2]]);
  await dispose.fire();

  // onDidRenameFiles removes old URI and updates new URI.
  const renamed = emitter();
  const removedUris = [];
  const updatedUris = [];
  const vsRename = host({}, []);
  vsRename.Uri = { joinPath: (base, ...s) => uri(base.path + '/' + s.join('/')) };
  vsRename.workspace.findFiles = async () => [a];
  vsRename.workspace.getConfiguration = () => ({ get: (_k, d) => d });
  vsRename.workspace.onDidSaveTextDocument = () => ({ dispose() {} });
  vsRename.workspace.onDidRenameFiles = renamed.on;
  vsRename.workspace.fs.stat = async u => { updatedUris.push(u.path); return { mtime: 1, size: 10 }; };
  vsRename.workspace.fs.readFile = async u => { removedUris.push(u.path); return Buffer.from('void renamed_fn(void) {}', 'utf8'); };
  vsRename.commands.registerCommand = () => ({ dispose() {} });
  vsRename.window = {
    activeTextEditor: undefined,
    registerWebviewViewProvider: () => ({ dispose() {} }),
    onDidChangeActiveTextEditor: () => ({ dispose() {} })
  };
  const subs = [];
  activate({ extensionUri: uri('/ext'), storageUri: undefined, subscriptions: subs }, vsRename);
  await tick(10);
  const newFile = uri('/root/renamed.cu');
  updatedUris.length = 0;
  await renamed.fire({ files: [{ oldUri: a, newUri: newFile }] });
  await until(() => updatedUris.includes('/root/renamed.cu'), 'renamed .cu file should be indexed');
  for (const s of subs) s.dispose();

  // panel.js keeps filterText and activeGroupFilter across revision bump with same symbolId.
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const makeEl = (tag, id = '') => {
    const ls = new Map(), attrs = new Map();
    const el = {
      nodeType: 1, tagName: tag, id, _className: '', children: [], parentElement: null,
      style: { setProperty() {} }, textContent: '', title: '', disabled: false, clientWidth: 640, clientHeight: 400,
      scrollTop: 0, scrollLeft: 0, value: '',
      get className() { return this._className; }, set className(v) { this._className = String(v || ''); },
      classList: {
        add() {}, remove() {}, toggle() {},
        contains: n => String(el._className).split(/\s+/).includes(n)
      },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'class') el._className = String(v); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...nodes) { for (const ch of nodes) if (ch && typeof ch === 'object') { ch.parentElement = this; this.children.push(ch); } },
      replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
      closest: () => null,
      querySelectorAll(sel) {
        const out = [];
        const walk = node => { for (const ch of node.children) { if (sel.startsWith('.') && ch.classList?.contains(sel.slice(1))) out.push(ch); walk(ch); } };
        walk(this);
        return out;
      },
      addEventListener(t, fn) { if (!ls.has(t)) ls.set(t, []); ls.get(t).push(fn); },
      dispatchEvent(ev) { for (const fn of (ls.get(ev.type) || [])) fn.call(this, { button: 0, ...ev, preventDefault() {}, stopPropagation() {} }); }
    };
    return el;
  };
  const ids = ['splitter', 'context', 'relation', 'index-status', 'back', 'forward', 'pin',
    'depth-1', 'depth-2', 'font-dec', 'font-reset', 'font-inc', 'rel-filter', 'refresh'];
  const byId = new Map(ids.map(id => [id, makeEl(id === 'rel-filter' ? 'input' : 'div', id)]));
  const wLs = new Map();
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'media', 'panel.js'), 'utf8'), {
    document: {
      documentElement: { dataset: { locale: 'en' }, style: { setProperty() {} } },
      querySelector: () => makeEl('main'),
      getElementById: id => byId.get(id) || null,
      createElement: t => makeEl(t),
      createElementNS: (_ns, t) => makeEl(t),
      createTextNode: t => ({ nodeType: 3, textContent: String(t) })
    },
    window: { addEventListener: (t, fn) => { if (!wLs.has(t)) wLs.set(t, []); wLs.get(t).push(fn); }, getSelection: () => ({ removeAllRanges() {} }) },
    acquireVsCodeApi: () => ({ getState: () => ({}), setState() {}, postMessage() {} }),
    requestAnimationFrame: () => 0, ResizeObserver: undefined, setTimeout, clearTimeout, console
  }, { filename: 'media/panel.js' });

  const onMsg = wLs.get('message')[0];
  const makeSnap = (rev, symbolId, sym, depthVal) => ({
    data: {
      type: 'snapshot', revision: rev, symbolId, status: 'ready', symbol: sym, depth: depthVal,
      context: { items: [] },
      relations: {
        name: sym, depth: depthVal,
        groups: {
          incoming: { state: 'ok', items: [{ id: 'incoming:0', name: 'caller_keep', path: 'a.c', line: 1, navigable: true }] },
          outgoing: { state: 'ok', items: [{ id: 'outgoing:0', name: 'callee_hide', path: 'a.c', line: 2, navigable: true }] },
          references: { state: 'ok', items: [] },
          supertypes: { state: 'ok', items: [] },
          subtypes: { state: 'ok', items: [] }
        }
      }
    }
  });
  onMsg(makeSnap(1, 'id:root', 'root', 1));
  const filterBox = byId.get('rel-filter');
  filterBox.value = 'caller';
  filterBox.dispatchEvent({ type: 'input' });
  // Same symbolId with higher revision (e.g., switching 1-Lvl -> 2-Lvl) preserves filter.
  onMsg(makeSnap(2, 'id:root', 'root', 2));
  assert.equal(filterBox.value, 'caller');
  assert(!byId.get('relation').querySelectorAll('.title').some(t => t.textContent === 'callee_hide'));
  // Different symbolId resets filter.
  onMsg(makeSnap(3, 'id:other', 'other', 2));
  assert.equal(filterBox.value, '');
});

test('isDeclarationPreview distinguishes function/extern/forward prototypes from definitions, variables, statements, and macros', () => {
  const mk = (texts, selectedIdx = 0, startsInBlockComment = false) => ({
    previewState: 'ok',
    startsInBlockComment,
    lines: texts.map((text, idx) => ({ line: idx + 1, text, selected: idx === selectedIdx }))
  });
  assert.equal(isDeclarationPreview(mk([
    'extern int compare_bytes(const unsigned char *p1,',
    '                         unsigned char byte,',
    '                         unsigned short len);'
  ]), 'compare_bytes'), true);
  // Multi-line return type above selected line
  assert.equal(isDeclarationPreview(mk([
    'extern int',
    'compare_bytes(const unsigned char *p1,',
    '              unsigned short len);'
  ], 1), 'compare_bytes'), true);
  // Preceding Doxygen / block comment (both complete and starting mid-block)
  assert.equal(isDeclarationPreview(mk([
    '/**',
    ' * @brief Compare bytes.',
    ' */',
    'int compare_bytes(int a);'
  ], 3), 'compare_bytes'), true);
  assert.equal(isDeclarationPreview(mk([
    ' * continuation of block comment',
    ' */',
    'extern int',
    'compare_bytes(int a);'
  ], 3, true), 'compare_bytes'), true);
  // Template return type with comma & AUTOSAR-style FUNC(...) macro return type
  assert.equal(isDeclarationPreview(mk(['std::pair<int, int> get_pair(void);']), 'get_pair'), true);
  assert.equal(isDeclarationPreview(mk([
    'FUNC(Std_ReturnType, RTE_CODE)',
    'rte_read_val(int *data);'
  ], 1), 'rte_read_val'), true);
  assert.equal(isDeclarationPreview(mk(['int compare_bytes(int a);']), 'compare_bytes'), true);
  assert.equal(isDeclarationPreview(mk(['void init_cfg(int a = 0, const char *p = nullptr);']), 'init_cfg'), true);
  assert.equal(isDeclarationPreview(mk(['virtual void run() const noexcept(true) = 0;']), 'run'), true);
  assert.equal(isDeclarationPreview(mk(['void log_msg(const char *fmt, ...) __attribute__((format(printf, 1, 2)));']), 'log_msg'), true);
  assert.equal(isDeclarationPreview(mk(['void die(void) __declspec(noreturn);']), 'die'), true);
  assert.equal(isDeclarationPreview(mk(['auto compute(int x) -> int;']), 'compute'), true);
  assert.equal(isDeclarationPreview(mk(['extern int g_shared_flag;']), 'g_shared_flag'), true);
  assert.equal(isDeclarationPreview(mk(['struct ForwardNode;']), 'ForwardNode'), true);

  assert.equal(isDeclarationPreview(mk([
    'int compare_bytes(const unsigned char *p1,',
    '                  unsigned short len)',
    '{',
    '  return 0;',
    '}'
  ]), 'compare_bytes'), false);
  assert.equal(isDeclarationPreview(mk(['extern int g_shared_flag = 0;']), 'g_shared_flag'), false);
  assert.equal(isDeclarationPreview(mk(['extern int other_var; int g_shared_flag = 1;']), 'g_shared_flag'), false);
  assert.equal(isDeclarationPreview(mk(['int g_shared_flag = 0;']), 'g_shared_flag'), false);
  assert.equal(isDeclarationPreview(mk(['int g_shared_flag;']), 'g_shared_flag'), false);
  assert.equal(isDeclarationPreview(mk(['#define COMPARE_BYTES(a) ((a) + 1)']), 'COMPARE_BYTES'), false);
  assert.equal(isDeclarationPreview(mk(['typedef void (*compare_bytes)(int);']), 'compare_bytes'), false);
  assert.equal(isDeclarationPreview(mk(['  return compare_bytes(a, b);']), 'compare_bytes'), false);
  assert.equal(isDeclarationPreview(mk(['  else compare_bytes(a, b);']), 'compare_bytes'), false);
  assert.equal(isDeclarationPreview(mk(['  throw compare_bytes(a, b);']), 'compare_bytes'), false);
  assert.equal(isDeclarationPreview(mk(['  if (ready) compare_bytes(a, b);']), 'compare_bytes'), false);
  assert.equal(isDeclarationPreview(mk(['  (void)compare_bytes(a, b);']), 'compare_bytes'), false);
  assert.equal(isDeclarationPreview(mk(['  a * compare_bytes(x)->bar();']), 'compare_bytes'), false);
});

test('context supplements missing function definitions from pre-index, isolates foreign static, and preserves LSP slots', async () => {
  const callerUri = uri('/root/src/app_caller.c');
  const sysCUri = uri('/root/src/sys_utils.c');
  const sysHUri = uri('/root/src/sys_utils.h');
  const foreignStaticUri = uri('/root/src/other_mod.c');
  const inlineHUri = uri('/root/src/inline_util.h');
  const altDriveHUri = { scheme: 'file', path: '/alt/src/sys_utils.h', toString: () => 'file:///E%3A/alt/src/sys_utils.h' };

  const fullDoc = (u, lines) => ({
    ...document(u, 'c', lines),
    getText: () => lines.join('\n')
  });

  const callerDoc = fullDoc(callerUri, [
    'static void local_step(void);',
    'int run_caller(int shared_sym) {',
    '  int local_x = 0;',
    '  local_step();',
    '  return compare_bytes(0, local_x) + foreign_only() + header_inline() + shared_sym;',
    '}',
    'static void local_step(void) {',
    '  return;',
    '}'
  ]);
  const sysCDoc = fullDoc(sysCUri, [
    'int shared_sym = 42;',
    'int compare_bytes(const unsigned char *p1,',
    '                  unsigned short len)',
    '{',
    '  return len;',
    '}',
    'struct ForwardOnly { int v; };',
    'extern int initialized_ext = 9;'
  ]);
  const sysHDoc = fullDoc(sysHUri, [
    'extern int compare_bytes(const unsigned char *p1,',
    '                         unsigned short len);',
    'extern int foreign_only(void);',
    'extern int header_inline(void);',
    'struct ForwardOnly;'
  ]);
  const altDriveHDoc = fullDoc(altDriveHUri, [
    'extern int compare_bytes(const unsigned char *p1,',
    '                         unsigned short len);'
  ]);
  const foreignStaticDoc = fullDoc(foreignStaticUri, [
    'static int foreign_only(void) { return 1; }'
  ]);
  const inlineHDoc = fullDoc(inlineHUri, [
    'static inline int header_inline(void) { return 7; }'
  ]);

  const manyDefs = Array.from({ length: 10 }, (_, idx) => {
    const u = uri('/root/src/dup_' + idx + '.c');
    return fullDoc(u, ['void crowded_fn(void) { return; }']);
  });
  const crowdedHUri = uri('/root/src/crowded.h');
  const crowdedHDoc = fullDoc(crowdedHUri, ['extern void crowded_fn(void);']);

  const docs = [callerDoc, sysCDoc, sysHDoc, altDriveHDoc, foreignStaticDoc, inlineHDoc, crowdedHDoc, ...manyDefs];
  const docMap = new Map(docs.map(d => [d.uri.toString(), d]));
  const vs = host({}, docs, {
    stat: async () => ({ mtime: 10, size: 200 }),
    readFile: async u => Buffer.from(docMap.get(u.toString()).getText(), 'utf8')
  });
  vs.workspace.findFiles = async () => [callerUri, sysCUri, sysHUri, foreignStaticUri, inlineHUri, crowdedHUri, ...manyDefs.map(d => d.uri)];

  const indexer = createWorkspaceIndexer(vs);
  await indexer.rebuild();

  // parseSource marks forward type declaration as declaration and initialized extern as definition.
  assert.equal(indexer.classifyLocation('ForwardOnly', sysHUri, 4), 'declaration');
  assert.equal(indexer.classifyLocation('ForwardOnly', sysCUri, 6), 'definition');
  assert.equal(indexer.classifyLocation('initialized_ext', sysCUri, 7), 'definition');

  let lspReply = () => [];
  vs.commands.executeCommand = async (cmd, ...args) => lspReply(cmd, ...args);
  const model = createModel(vs, { indexer });

  // Case 1: LSP definition is empty and declaration returns cross-file (even alternate-drive) header prototype.
  lspReply = cmd => {
    if (cmd === 'vscode.executeDefinitionProvider') return [];
    if (cmd === 'vscode.executeDeclarationProvider') return [location(altDriveHUri, 0, 11)];
    return [];
  };
  const r1 = await model.context(request(callerUri, 'compare_bytes', 'c'));
  assert.equal(r1.source, 'hybrid');
  assert.deepEqual(r1.items.map(i => [i.path, i.kinds]), [
    [sysCUri.path, ['definition']],
    [altDriveHUri.path, ['declaration']]
  ]);

  // Case 2: LSP definition degrades to returning header prototype -> supplemented definition placed first & degraded badge normalized.
  model.invalidateCache();
  lspReply = cmd => {
    if (cmd === 'vscode.executeDefinitionProvider') return [location(sysHUri, 0, 11)];
    if (cmd === 'vscode.executeDeclarationProvider') return [location(sysHUri, 0, 11)];
    return [];
  };
  const r2 = await model.context(request(callerUri, 'compare_bytes', 'c'));
  assert.equal(r2.source, 'hybrid');
  assert.deepEqual(r2.items.map(i => [i.path, i.kinds]), [
    [sysCUri.path, ['definition']],
    [sysHUri.path, ['declaration']]
  ]);

  // Case 3: Same-file static forward declaration supplemented with same-file static definition.
  model.invalidateCache();
  lspReply = cmd => {
    if (cmd === 'vscode.executeDefinitionProvider') return [];
    if (cmd === 'vscode.executeDeclarationProvider') return [location(callerUri, 0, 12)];
    return [];
  };
  const r3 = await model.context(request(callerUri, 'local_step', 'c'));
  assert.equal(r3.source, 'hybrid');
  assert.equal(r3.items[0].location.range.start.line, 6);
  assert.deepEqual(r3.items[0].kinds, ['definition']);

  // Case 4: Foreign .c static function must NOT satisfy external lookup in context OR fastContext.
  model.invalidateCache();
  lspReply = cmd => {
    if (cmd === 'vscode.executeDefinitionProvider') return [];
    if (cmd === 'vscode.executeDeclarationProvider') return [location(sysHUri, 2, 11)];
    return [];
  };
  const fastForeign = await model.fastContext(request(callerUri, 'foreign_only', 'c'));
  assert(!fastForeign.items.some(i => i.path === foreignStaticUri.path));
  const r4 = await model.context(request(callerUri, 'foreign_only', 'c'));
  assert.equal(r4.source, 'lsp');
  assert.deepEqual(r4.items.map(i => i.path), [sysHUri.path]);

  // Case 5: Header static inline definition IS allowed to supplement external declaration.
  model.invalidateCache();
  lspReply = cmd => {
    if (cmd === 'vscode.executeDefinitionProvider') return [];
    if (cmd === 'vscode.executeDeclarationProvider') return [location(sysHUri, 3, 11)];
    return [];
  };
  const r5 = await model.context(request(callerUri, 'header_inline', 'c'));
  assert.equal(r5.source, 'hybrid');
  assert.equal(r5.items[0].path, inlineHUri.path);

  // Case 6: Same-file local parameter/variable returned by LSP must NOT be polluted by global symbol with same name.
  model.invalidateCache();
  lspReply = cmd => {
    if (cmd === 'vscode.executeDefinitionProvider') return [location(callerUri, 1, 19)];
    if (cmd === 'vscode.executeDeclarationProvider') return [];
    return [];
  };
  const r6 = await model.context(request(callerUri, 'shared_sym', 'c'));
  assert.equal(r6.source, 'lsp');
  assert.deepEqual(r6.items.map(i => i.path), [callerUri.path]);

  // Case 7: When LSP declaration already points to a real cross-file header inline definition, do NOT falsely supplement.
  model.invalidateCache();
  lspReply = cmd => {
    if (cmd === 'vscode.executeDefinitionProvider') return [];
    if (cmd === 'vscode.executeDeclarationProvider') return [location(inlineHUri, 0, 18)];
    return [];
  };
  const r7 = await model.context(request(callerUri, 'header_inline', 'c'));
  assert.equal(r7.source, 'lsp');
  assert.deepEqual(r7.items.map(i => i.path), [inlineHUri.path]);

  // Case 8: MAX_CONTEXT truncation preserves LSP original declaration slots when index has many definitions.
  model.invalidateCache();
  lspReply = cmd => {
    if (cmd === 'vscode.executeDefinitionProvider') return [];
    if (cmd === 'vscode.executeDeclarationProvider') return [location(crowdedHUri, 0, 12)];
    return [];
  };
  const r8 = await model.context(request(callerUri, 'crowded_fn', 'c'));
  assert.equal(r8.source, 'hybrid');
  assert.equal(r8.items.length, 8);
  assert.equal(r8.limited, true);
  assert(r8.items.some(i => i.path === crowdedHUri.path && i.kinds.includes('declaration')));

  // Case 9: Windows drive-letter normalization unifies %3A, %3a, and literal colon forms.
  assert.equal(
    normalizeUriKey('file:///D%3A/proj/src/a.c'),
    normalizeUriKey('file:///d%3a/proj/src/a.c')
  );
  assert.equal(
    normalizeUriKey('file:///D%3A/proj/src/a.c'),
    normalizeUriKey('file:///d:/proj/src/a.c')
  );

  // Case 10: Indexed preview runs through boundedPreview (respects timeout without hanging).
  const slowUri = uri('/root/src/slow_def.c');
  const slowWait = deferred();
  const slowVs = host({}, [], {
    stat: async () => slowWait.promise,
    readFile: async () => Buffer.from('void slow_sym(void) {}', 'utf8')
  });
  slowVs.workspace.findFiles = async () => [slowUri];
  const slowIndexer = createWorkspaceIndexer(slowVs);
  slowIndexer.updateDocument(fullDoc(slowUri, ['void slow_sym(void) {}']));
  const slowModel = createModel(slowVs, { indexer: slowIndexer, previewTimeout: 30 });
  const slowRes = await slowModel.fastContext(request(callerUri, 'slow_sym', 'c'));
  assert.equal(slowRes.items[0].previewState, 'timeout');
  assert.equal(slowRes.items[0].navigable, true);
  slowWait.resolve({ mtime: 1, size: 22 });
  slowIndexer.dispose();
  indexer.dispose();
});

test('indexer warm-starts from gzip cache without indexing flicker, skips rewrite when unchanged, syncs external edits, and migrates legacy v2 cache', async () => {
  const fileA = uri('/root/mod_a.c');
  const fileB = uri('/root/mod_b.c');
  const fileD = uri('/root/mod_d.c');
  const cacheDir = uri('/cache');
  const disk = new Map();
  const fsState = new Map([
    [fileA.toString(), { text: 'void helper_v1(void) {}\nvoid run_a(void) { helper_v1(); }\n', mtime: 100 }],
    [fileB.toString(), { text: 'void keep_b(void) {}\nvoid run_b(void) { keep_b(); }\n', mtime: 200 }]
  ]);

  let findGate = null;
  let workspaceUris = [fileA, fileB];
  let sourceReads = [];
  let cacheWrites = [];
  let cacheDeletes = [];

  const makeVs = () => ({
    workspace: {
      textDocuments: [],
      findFiles: async () => {
        if (findGate) await findGate.promise;
        return workspaceUris;
      },
      asRelativePath: u => u.path.replace(/^\/root\//, ''),
      fs: {
        stat: async u => {
          const rec = fsState.get(u.toString());
          if (!rec) throw new Error('ENOENT');
          return { mtime: rec.mtime, size: Buffer.byteLength(rec.text, 'utf8') };
        },
        readFile: async u => {
          if (disk.has(u.toString())) return disk.get(u.toString());
          const rec = fsState.get(u.toString());
          if (!rec) throw new Error('ENOENT');
          sourceReads.push(u.path);
          return Buffer.from(rec.text, 'utf8');
        },
        createDirectory: async () => {},
        writeFile: async (u, data) => {
          const buf = Buffer.from(data);
          disk.set(u.toString(), buf);
          cacheWrites.push({ path: u.path, bytes: buf.length });
        },
        delete: async u => {
          disk.delete(u.toString());
          cacheDeletes.push(u.path);
        }
      }
    },
    Uri: { joinPath: (base, ...s) => uri(base.path + '/' + s.join('/')) }
  });

  // 1. Cold start builds index and immediately persists compressed v3 cache.
  const idx1 = createWorkspaceIndexer(makeVs(), { storageUri: cacheDir });
  idx1.start();
  await until(() => idx1.getStatus().state === 'ready' && cacheWrites.length >= 1, 'cold start persisted v3 cache');
  await idx1.dispose();
  assert.equal(cacheWrites.at(-1).path, '/cache/symbol-index-v3.json.gz');

  // 2. Restart with unchanged workspace: warm-starts immediately before findFiles resolves,
  // never flashes 'indexing', never re-reads source files, and never rewrites cache.
  sourceReads = [];
  cacheWrites = [];
  findGate = deferred();
  const statuses2 = [];
  const idx2 = createWorkspaceIndexer(makeVs(), {
    storageUri: cacheDir,
    onStatus: st => statuses2.push({ ...st })
  });
  idx2.start();
  await until(() => idx2.getStatus().state === 'ready', 'warm start should reach ready before findFiles resolves');
  assert.equal(idx2.getStatus().indexed, 2);
  assert.ok(idx2.lookupRelations(request(fileA, 'helper_v1', 'c')));
  assert(!statuses2.some(st => st.state === 'indexing'), 'warm start must not flash indexing progress');

  findGate.resolve();
  findGate = null;
  await tick(30);
  assert.deepEqual(sourceReads, [], 'unchanged files must not be re-read from disk');
  assert.deepEqual(cacheWrites, [], 'unchanged workspace must not rewrite cache');
  await idx2.dispose();

  // 3. Restart after external changes: mod_a modified, mod_b deleted, mod_d added.
  // Only mod_a and mod_d are read; cache updates once without flashing indexing.
  fsState.set(fileA.toString(), { text: 'void helper_v2(void) {}\nvoid run_a(void) { helper_v2(); }\n', mtime: 150 });
  fsState.delete(fileB.toString());
  fsState.set(fileD.toString(), { text: 'void added_d(void) {}\nvoid run_d(void) { added_d(); }\n', mtime: 300 });
  workspaceUris = [fileA, fileD];
  sourceReads = [];
  cacheWrites = [];
  const statuses3 = [];
  const idx3 = createWorkspaceIndexer(makeVs(), {
    storageUri: cacheDir,
    onStatus: st => statuses3.push({ ...st })
  });
  idx3.start();
  await until(() => idx3.lookupRelations(request(fileA, 'helper_v2', 'c')) && cacheWrites.length >= 1, 'external edits synced');
  assert(!statuses3.some(st => st.state === 'indexing'), 'silent sync must not flash indexing progress');
  assert.equal(idx3.lookupRelations(request(fileA, 'helper_v1', 'c')), null);
  assert.equal(idx3.lookupRelations(request(fileB, 'keep_b', 'c')), null);
  assert.ok(idx3.lookupRelations(request(fileD, 'added_d', 'c')));
  assert.deepEqual(sourceReads.sort(), ['/root/mod_a.c', '/root/mod_d.c']);
  await idx3.dispose();

  // 4. Legacy v2 JSON cache migrates seamlessly to v3 gzip and removes old v2 file.
  disk.clear();
  cacheWrites = [];
  cacheDeletes = [];
  sourceReads = [];
  const legacyText = fsState.get(fileA.toString()).text;
  const legacyPayload = JSON.stringify({
    version: 2,
    files: {
      [fileA.toString()]: {
        mtime: 150,
        size: Buffer.byteLength(legacyText, 'utf8'),
        parsed: parseSource(legacyText, 'mod_a.c')
      }
    }
  });
  disk.set(uri('/cache/symbol-index-v2.json').toString(), Buffer.from(legacyPayload, 'utf8'));
  workspaceUris = [fileA];
  const idx4 = createWorkspaceIndexer(makeVs(), { storageUri: cacheDir });
  idx4.start();
  await until(() => cacheWrites.some(w => w.path === '/cache/symbol-index-v3.json.gz'), 'legacy v2 migrated to v3');
  assert.deepEqual(sourceReads, [], 'legacy cache hit must not re-parse unchanged file');
  assert(cacheDeletes.includes('/cache/symbol-index-v2.json'));
  assert.ok(idx4.lookupRelations(request(fileA, 'helper_v2', 'c')));
  await idx4.dispose();
});

test('relation group filter persists across restarts via globalState and falls back temporarily without losing preference', async () => {
  assert.equal(normalizeGroupFilter('incoming'), 'incoming');
  assert.equal(normalizeGroupFilter('invalid'), 'all');

  // 1. Extension host persists groupFilter in globalState and restores it on restart.
  const store = new Map();
  const globalState = {
    get: (k, def) => (store.has(k) ? store.get(k) : def),
    update: async (k, v) => { store.set(k, v); }
  };
  const runHostSession = async () => {
    const sent = [];
    const inbound = emitter(), visible = emitter(), dispose = emitter();
    const vs = host({}, []);
    vs.Uri = { joinPath: (base, ...s) => uri(base.path + '/' + s.join('/')) };
    vs.workspace.onDidChangeTextDocument = () => ({ dispose() {} });
    vs.workspace.onDidCloseTextDocument = () => ({ dispose() {} });
    vs.window = {
      activeTextEditor: undefined,
      onDidChangeTextEditorSelection: () => ({ dispose() {} }),
      onDidChangeActiveTextEditor: () => ({ dispose() {} })
    };
    const view = {
      visible: true,
      onDidChangeVisibility: visible.on,
      onDidDispose: dispose.on,
      webview: { onDidReceiveMessage: inbound.on, asWebviewUri: u => u.path, cspSource: 'csp', postMessage: async m => sent.push(m) }
    };
    createProvider(vs, uri('/ext'), { context: async () => ({ items: [] }), relations: async () => ({ groups: {} }) },
      undefined, undefined, globalState).resolveWebviewView(view);
    await inbound.fire({ type: 'ready' });
    return { sent, inbound, dispose };
  };

  const s1 = await runHostSession();
  assert.deepEqual(s1.sent.find(m => m.type === 'groupFilter'), { type: 'groupFilter', groupFilter: 'all' });
  await s1.inbound.fire({ type: 'setGroupFilter', groupFilter: 'incoming' });
  await s1.inbound.fire({ type: 'setGroupFilter', groupFilter: '__proto__' });
  await s1.dispose.fire();

  // Simulated VS Code restart with fresh provider reading same globalState.
  const s2 = await runHostSession();
  assert.deepEqual(s2.sent.find(m => m.type === 'groupFilter'), { type: 'groupFilter', groupFilter: 'incoming' });
  await s2.dispose.fire();
  await deactivate();

  // 2. Webview panel restores groupFilter from host message, keeps it across symbol switches,
  // and temporarily falls back to All on symbols without that category without overwriting preference.
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const makeEl = (tag, id = '') => {
    const ls = new Map(), attrs = new Map();
    const el = {
      nodeType: 1, tagName: tag, id, _className: '', children: [], parentElement: null,
      style: { setProperty() {} }, textContent: '', title: '', disabled: false, clientWidth: 640, clientHeight: 400,
      scrollTop: 0, scrollLeft: 0, value: '',
      get className() { return this._className; }, set className(v) { this._className = String(v || ''); },
      classList: {
        add() {}, remove() {}, toggle() {},
        contains: n => String(el._className).split(/\s+/).includes(n)
      },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'class') el._className = String(v); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...nodes) { for (const ch of nodes) if (ch && typeof ch === 'object') { ch.parentElement = this; this.children.push(ch); } },
      replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
      closest: () => null,
      querySelectorAll(sel) {
        const out = [];
        const walk = node => { for (const ch of node.children) { if (sel.startsWith('.') && ch.classList?.contains(sel.slice(1))) out.push(ch); walk(ch); } };
        walk(this);
        return out;
      },
      addEventListener(t, fn) { if (!ls.has(t)) ls.set(t, []); ls.get(t).push(fn); },
      dispatchEvent(ev) { for (const fn of (ls.get(ev.type) || [])) fn.call(this, { button: 0, ...ev, preventDefault() {}, stopPropagation() {} }); }
    };
    return el;
  };
  const ids = ['splitter', 'context', 'relation', 'index-status', 'back', 'forward', 'pin',
    'depth-1', 'depth-2', 'font-dec', 'font-reset', 'font-inc', 'rel-filter', 'refresh'];
  const byId = new Map(ids.map(id => [id, makeEl(id === 'rel-filter' ? 'input' : 'div', id)]));
  const wLs = new Map();
  const posted = [];
  let webviewState = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'media', 'panel.js'), 'utf8'), {
    document: {
      documentElement: { dataset: { locale: 'en' }, style: { setProperty() {} } },
      querySelector: () => makeEl('main'),
      getElementById: id => byId.get(id) || null,
      createElement: t => makeEl(t),
      createElementNS: (_ns, t) => makeEl(t),
      createTextNode: t => ({ nodeType: 3, textContent: String(t) })
    },
    window: { addEventListener: (t, fn) => { if (!wLs.has(t)) wLs.set(t, []); wLs.get(t).push(fn); }, getSelection: () => ({ removeAllRanges() {} }) },
    acquireVsCodeApi: () => ({
      getState: () => webviewState,
      setState: next => { webviewState = next; },
      postMessage: msg => posted.push(JSON.parse(JSON.stringify(msg)))
    }),
    requestAnimationFrame: () => 0, ResizeObserver: undefined, setTimeout, clearTimeout, console
  }, { filename: 'media/panel.js' });

  const onMsg = wLs.get('message')[0];
  const makeSnap = (rev, symId, sym, { incoming = true, outgoing = true, references = false } = {}) => ({
    data: {
      type: 'snapshot', revision: rev, symbolId: symId, status: 'ready', symbol: sym, depth: 1,
      context: { items: [] },
      relations: {
        name: sym, depth: 1,
        groups: {
          incoming: { state: 'ok', items: incoming ? [{ id: 'incoming:0', name: 'caller_' + sym, path: 'a.c', line: 1, navigable: true }] : [] },
          outgoing: { state: 'ok', items: outgoing ? [{ id: 'outgoing:0', name: 'callee_' + sym, path: 'a.c', line: 2, navigable: true }] : [] },
          references: { state: 'ok', items: references ? [{ id: 'references:0', name: '', path: 'a.c', line: 3, snippet: sym + ';', navigable: true }] : [] },
          supertypes: { state: 'not-applicable', items: [] },
          subtypes: { state: 'not-applicable', items: [] }
        }
      }
    }
  });

  // Host restores 'incoming' on restart.
  onMsg({ data: { type: 'groupFilter', groupFilter: 'incoming' } });
  onMsg(makeSnap(1, 's1', 'fnA'));
  const relEl = byId.get('relation');
  assert.equal(relEl.querySelectorAll('.graph-card').length, 1);
  assert(relEl.querySelectorAll('.title').some(t => t.textContent === 'caller_fnA'));
  assert.equal(relEl.querySelectorAll('.group-chip')[1].getAttribute('aria-pressed'), 'true');

  // Switch to another function -> preference 'incoming' stays active.
  onMsg(makeSnap(2, 's2', 'fnB'));
  assert.equal(relEl.querySelectorAll('.graph-card').length, 1);
  assert(relEl.querySelectorAll('.title').some(t => t.textContent === 'caller_fnB'));

  // Switch to symbol with no incoming callers -> temporarily displays all available categories, without overwriting host preference.
  posted.length = 0;
  onMsg(makeSnap(3, 's3', 'main', { incoming: false, outgoing: true, references: true }));
  assert.equal(relEl.querySelectorAll('.graph-card').length, 2);
  assert.equal(relEl.querySelectorAll('.group-chip')[0].getAttribute('aria-pressed'), 'true');
  assert.equal(posted.filter(m => m.type === 'setGroupFilter').length, 0);

  // Move back to a function with callers -> 'incoming' automatically resumes!
  onMsg(makeSnap(4, 's4', 'fnC'));
  assert.equal(relEl.querySelectorAll('.graph-card').length, 1);
  assert(relEl.querySelectorAll('.title').some(t => t.textContent === 'caller_fnC'));

  // Explicitly clicking 'All' updates preference and notifies host.
  relEl.querySelectorAll('.group-chip')[0].dispatchEvent({ type: 'click', button: 0 });
  assert.deepEqual(posted.at(-1), { type: 'setGroupFilter', groupFilter: 'all' });
  assert.equal(relEl.querySelectorAll('.graph-card').length, 2);
});
