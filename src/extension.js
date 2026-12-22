'use strict';

const { createModel, safeUri, EXPAND_STEP, MAX_EXPANDED_PREVIEW_LINES } = require('./model');
const { createRefresh } = require('./refresh');
const { createWorkspaceIndexer } = require('./indexer');
const VIEW = 'sourceInsightPanels.view';
const LANGUAGES = new Set(['c', 'cpp', 'cuda-cpp']);
const MAX_HISTORY = 30;
const DEFAULT_FONT_SIZE = 14;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 26;
const GROUP_FILTER_STATE_KEY = 'sourceInsightPanels.relationGroupFilter';
const GROUP_FILTERS = new Set(['all', 'incoming', 'outgoing', 'references', 'types']);

let pendingShutdown = Promise.resolve();

function clampFontSize(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_FONT_SIZE;
  return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(value)));
}

function normalizeGroupFilter(value) {
  return typeof value === 'string' && GROUP_FILTERS.has(value) ? value : 'all';
}

const FILE_EXT_RE = /\.(c|h|cpp|hpp|cc|hh|cxx|hxx|inc|cu|cuh)$/i;

function detectLocale(vscode) {
  const lang = String(vscode?.env?.language || '').trim().toLowerCase();
  if (!lang) return 'en';
  if (lang.startsWith('zh')) return 'zh';
  if (lang.startsWith('ja')) return 'ja';
  return 'en';
}

const EXT_I18N = {
  en: {
    htmlLang: 'en',
    ctxSub: '',
    relSub: '',
    fontGroup: 'Font size',
    fontDecTitle: 'Decrease font size (Ctrl+Wheel)',
    fontDecAria: 'Decrease font size',
    fontResetTitle: 'Reset default font size (14px)',
    fontResetAria: 'Reset default font size',
    fontIncTitle: 'Increase font size (Ctrl+Wheel)',
    fontIncAria: 'Increase font size',
    indexReady: 'Indexed',
    indexTitle: 'Click to rebuild workspace symbol index',
    indexAria: 'Workspace symbol index status',
    backTitle: 'Previous symbol',
    forwardTitle: 'Next symbol',
    pinTitle: 'Pin current symbol',
    pinText: 'Pin',
    idleContext: 'Place the cursor on a C/C++ symbol.',
    splitterAria: 'Resize panels',
    depthGroup: 'Relation depth',
    depth1Title: 'Level 1 direct relations',
    depth1Text: '1-Lvl',
    depth2Title: 'Level 2 expanded relations',
    depth2Text: '2-Lvl',
    filterPlaceholder: 'Filter nodes / files…',
    filterAria: 'Filter relation nodes',
    refreshTitle: 'Re-query symbol',
    idleRelation: 'Waiting for symbol.',
    openError: 'Unable to open this source location. The file may have moved.'
  },
  zh: {
    htmlLang: 'zh-CN',
    ctxSub: '上下文',
    relSub: '关系',
    fontGroup: '字体大小',
    fontDecTitle: '减小字号 (Ctrl+滚轮)',
    fontDecAria: '减小字号',
    fontResetTitle: '重置默认字号 (14px)',
    fontResetAria: '重置默认字号',
    fontIncTitle: '增大字号 (Ctrl+滚轮)',
    fontIncAria: '增大字号',
    indexReady: '索引就绪',
    indexTitle: '点击重建项目预索引',
    indexAria: '项目预索引状态',
    backTitle: '上一个符号',
    forwardTitle: '下一个符号',
    pinTitle: '锁定当前符号',
    pinText: '锁定',
    idleContext: '将光标移到 C/C++ 符号上。',
    splitterAria: '调整左右面板宽度',
    depthGroup: '关系层级',
    depth1Title: '1级直接关系',
    depth1Text: '1级',
    depth2Title: '2级展开关系',
    depth2Text: '2级',
    filterPlaceholder: '过滤节点/文件…',
    filterAria: '过滤关系节点',
    refreshTitle: '重新查询符号',
    idleRelation: '等待符号。',
    openError: '无法打开该源码位置，文件可能已移动。'
  },
  ja: {
    htmlLang: 'ja',
    ctxSub: 'コンテキスト',
    relSub: 'リレーション',
    fontGroup: 'フォントサイズ',
    fontDecTitle: 'フォントサイズを縮小 (Ctrl+ホイール)',
    fontDecAria: 'フォントサイズを縮小',
    fontResetTitle: '既定サイズに戻す (14px)',
    fontResetAria: '既定サイズに戻す',
    fontIncTitle: 'フォントサイズを拡大 (Ctrl+ホイール)',
    fontIncAria: 'フォントサイズを拡大',
    indexReady: 'インデックス待機',
    indexTitle: 'クリックしてシンボルインデックスを再構築',
    indexAria: 'ワークスペースインデックス状態',
    backTitle: '前のシンボル',
    forwardTitle: '次のシンボル',
    pinTitle: '現在のシンボルを固定',
    pinText: '固定',
    idleContext: 'C/C++ シンボルにカーソルを合わせてください。',
    splitterAria: '左右パネルの幅を調整',
    depthGroup: '関連の深さ',
    depth1Title: '第1階層（直接参照）',
    depth1Text: '1階層',
    depth2Title: '第2階層（展開参照）',
    depth2Text: '2階層',
    filterPlaceholder: 'ノード / ファイルで絞り込み…',
    filterAria: '関連ノードを絞り込み',
    refreshTitle: 'シンボルを再検索',
    idleRelation: 'シンボル待機中。',
    openError: 'このソース位置を開けません。ファイルが移動した可能性があります。'
  }
};
const KEYWORDS = new Set([
  'alignas', 'alignof', 'and', 'and_eq', 'asm', 'auto', 'bitand', 'bitor', 'bool', 'break',
  'case', 'catch', 'char', 'char8_t', 'char16_t', 'char32_t', 'class', 'compl', 'concept',
  'const', 'consteval', 'constexpr', 'constinit', 'const_cast', 'continue', 'co_await',
  'co_return', 'co_yield', 'decltype', 'default', 'delete', 'do', 'double', 'dynamic_cast',
  'else', 'enum', 'explicit', 'export', 'extern', 'false', 'float', 'for', 'friend', 'goto',
  'if', 'inline', 'int', 'long', 'mutable', 'namespace', 'new', 'noexcept', 'not', 'not_eq',
  'nullptr', 'operator', 'or', 'or_eq', 'private', 'protected', 'public', 'register',
  'reinterpret_cast', 'requires', 'restrict', 'return', 'short', 'signed', 'sizeof', 'static',
  'static_assert', 'static_cast', 'struct', 'switch', 'template', 'this', 'thread_local',
  'throw', 'true', 'try', 'typedef', 'typeid', 'typename', 'union', 'unsigned', 'using',
  'virtual', 'void', 'volatile', 'wchar_t', 'while', 'xor', 'xor_eq',
  'define', 'defined', 'elif', 'elifdef', 'elifndef', 'endif', 'error', 'ifdef', 'ifndef',
  'include', 'pragma', 'undef', 'warning', 'override', 'final'
]);

function isSupportedEditor(editor) {
  return Boolean(editor && !editor.document.isClosed &&
    LANGUAGES.has(editor.document.languageId) && safeUri(editor.document.uri));
}

function caretRequest(editor) {
  if (!isSupportedEditor(editor)) return;
  const { document, selection } = editor;
  const word = document.getWordRangeAtPosition(selection.active, /[A-Za-z_][A-Za-z_0-9]*/);
  if (!word) return;
  const symbol = document.getText(word);
  if (!symbol || symbol.length > 200 || KEYWORDS.has(symbol)) return;
  const position = word.start;
  return { key: JSON.stringify([document.uri.toString(), document.version, position.line, position.character]),
    symbolId: JSON.stringify([document.uri.toString(), position.line, position.character, symbol]),
    uri: document.uri, position, symbol, languageId: document.languageId };
}

function html(webview, vscode, root, initialFontSize = DEFAULT_FONT_SIZE) {
  const style = webview.asWebviewUri(vscode.Uri.joinPath(root, 'media', 'panel.css'));
  const script = webview.asWebviewUri(vscode.Uri.joinPath(root, 'media', 'panel.js'));
  const locale = detectLocale(vscode);
  const L = EXT_I18N[locale] || EXT_I18N.en;
  const fontText = String(clampFontSize(initialFontSize));
  const ctxTitle = 'Context Window' + (L.ctxSub ? ' <span>' + L.ctxSub + '</span>' : '');
  const relTitle = 'Relation Window' + (L.relSub ? ' <span>' + L.relSub + '</span>' : '');
  return '<!doctype html><html lang="' + L.htmlLang + '" data-locale="' + locale + '"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
    'style-src ' + webview.cspSource + '; script-src ' + webview.cspSource + ';">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<link rel="stylesheet" href="' + style + '"><title>Source Insight</title></head><body>' +
    '<main class="panes" aria-label="Source Insight">' +
    '<section class="pane" aria-labelledby="context-title">' +
    '<header><h2 id="context-title">' + ctxTitle + '</h2><div class="tools">' +
    '<div class="toggle" role="group" aria-label="' + L.fontGroup + '">' +
    '<button id="font-dec" type="button" title="' + L.fontDecTitle + '" aria-label="' + L.fontDecAria + '">A-</button>' +
    '<button id="font-reset" type="button" title="' + L.fontResetTitle + '" aria-label="' + L.fontResetAria + '">' + fontText + '</button>' +
    '<button id="font-inc" type="button" title="' + L.fontIncTitle + '" aria-label="' + L.fontIncAria + '">A+</button></div>' +
    '<button id="index-status" type="button" class="index-badge" title="' + L.indexTitle + '" aria-label="' + L.indexAria + '">' + L.indexReady + '</button>' +
    '<button id="back" type="button" title="' + L.backTitle + '" aria-label="' + L.backTitle + '" disabled>←</button>' +
    '<button id="forward" type="button" title="' + L.forwardTitle + '" aria-label="' + L.forwardTitle + '" disabled>→</button>' +
    '<button id="pin" type="button" title="' + L.pinTitle + '" aria-label="' + L.pinTitle + '" aria-pressed="false">' + L.pinText + '</button>' +
    '</div></header>' +
    '<div id="context" class="scroll"><p class="status">' + L.idleContext + '</p></div></section>' +
    '<div id="splitter" class="splitter" role="separator" aria-orientation="vertical" aria-label="' + L.splitterAria + '" tabindex="0"></div>' +
    '<section class="pane" aria-labelledby="relation-title"><header>' +
    '<h2 id="relation-title">' + relTitle + '</h2><div class="tools">' +
    '<div class="toggle" role="group" aria-label="' + L.depthGroup + '">' +
    '<button id="depth-1" type="button" aria-pressed="true" title="' + L.depth1Title + '">' + L.depth1Text + '</button>' +
    '<button id="depth-2" type="button" aria-pressed="false" title="' + L.depth2Title + '">' + L.depth2Text + '</button></div>' +
    '<input id="rel-filter" class="filter-box" type="search" placeholder="' + L.filterPlaceholder + '" aria-label="' + L.filterAria + '">' +
    '<button id="refresh" type="button" title="' + L.refreshTitle + '" aria-label="' + L.refreshTitle + '">↻</button></div></header>' +
    '<div id="relation" class="scroll"><p class="status">' + L.idleRelation + '</p></div></section>' +
    '</main><script src="' + script + '"></script></body></html>';
}

function toVsCodeRange(vscode, range) {
  const sLine = Math.max(0, Number.isInteger(range?.start?.line) ? range.start.line : 0);
  const sChar = Math.max(0, Number.isInteger(range?.start?.character) ? range.start.character : 0);
  const eLine = Math.max(0, Number.isInteger(range?.end?.line) ? range.end.line : sLine);
  const eChar = Math.max(0, Number.isInteger(range?.end?.character) ? range.end.character : sChar);
  if (typeof vscode?.Range === 'function') {
    return new vscode.Range(sLine, sChar, eLine, eChar);
  }
  return { start: { line: sLine, character: sChar }, end: { line: eLine, character: eChar } };
}

function reviveTargetUri(vscode, rawUri) {
  return (typeof vscode?.Uri?.revive === 'function' && rawUri &&
    !(vscode.Uri && rawUri instanceof vscode.Uri))
    ? vscode.Uri.revive(rawUri)
    : rawUri;
}

function sameSymbolPosition(a, b) {
  return a && b && a.symbol === b.symbol && a.uri.toString() === b.uri.toString() &&
    a.position.line === b.position.line && a.position.character === b.position.character;
}

function createProvider(vscode, extensionUri, suppliedModel, onResolved, indexerController, uiState) {
  return {
    resolveWebviewView(view) {
      onResolved?.();
      let ready = false;
      let pinned = false;
      let relationDepth = 1;
      let relationGroupFilter = normalizeGroupFilter(uiState?.get?.(GROUP_FILTER_STATE_KEY, 'all'));
      let currentFontSize = clampFontSize(vscode.workspace?.getConfiguration?.('sourceInsightPanels')?.get('fontSize', DEFAULT_FONT_SIZE));
      let relationJumpGuard = null;
      let activeRequest;
      let snapshot = { revision: -1, status: 'idle', symbol: '' };
      let targets = new Map();
      let previewWindows = new Map();
      const symbolIdMap = new Map();
      let nextSymbolId = 0;
      const history = [];
      let historyIndex = -1;
      let lastEditor = vscode.window.activeTextEditor;
      const disposables = [];
      const webview = view.webview;
      webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')] };

      function opaqueSymbolId(rawKey) {
        if (!rawKey) return '';
        let id = symbolIdMap.get(rawKey);
        if (!id) {
          if (symbolIdMap.size >= 64) {
            const oldest = symbolIdMap.keys().next().value;
            symbolIdMap.delete(oldest);
          }
          id = 's' + (++nextSymbolId);
          symbolIdMap.set(rawKey, id);
        }
        return id;
      }

      let refresh;
      const model = suppliedModel || createModel(vscode, {
        getIndexer: () => indexerController?.indexer,
        onSlotReleased: () => { if (view.visible && ready) refresh.retryIfBusy(); }
      });

      function withDepth(request) {
        if (!request) return undefined;
        return { ...request, depth: relationDepth, key: request.key + '|d' + relationDepth };
      }

      function sendFontSize() {
        if (!ready || !view.visible) return;
        void Promise.resolve(webview.postMessage({
          type: 'fontSize',
          fontSize: currentFontSize
        })).catch(() => {});
      }

      function sendGroupFilter() {
        if (!ready || !view.visible) return;
        void Promise.resolve(webview.postMessage({
          type: 'groupFilter',
          groupFilter: relationGroupFilter
        })).catch(() => {});
      }

      function sendIndexStatus(statusValue) {
        if (!ready || !view.visible) return;
        const liveIndexer = indexerController?.indexer;
        void Promise.resolve(webview.postMessage({
          type: 'indexStatus',
          ...(statusValue || liveIndexer?.getStatus?.() || { state: 'off', indexed: 0, total: 0 })
        })).catch(() => {});
      }

      function send() {
        if (!ready || !view.visible) return;
        const next = new Map();
        const nextWindows = new Map();
        function registerContextItem(row, id) {
          const { location, ...safe } = row;
          if (row.navigable !== false) next.set(id, location);
          if (Number.isInteger(row.fromLine) && Number.isInteger(row.throughLine)) {
            nextWindows.set(id, {
              fromLine: row.fromLine,
              throughLine: row.throughLine,
              beforeLines: row.beforeLines ?? 3,
              afterLines: row.afterLines ?? 12
            });
          }
          return { ...safe, id, line: location.range.start.line + 1 };
        }
        function registerRelationItem(row, id) {
          const { location, occurrences, children, scopeChildren, ...safe } = row;
          if (row.navigable !== false && location && safeUri(location.uri)) next.set(id, location);
          const safeOccurrences = Array.isArray(occurrences) ? occurrences.map((occ, j) => {
            const occId = id + ':o' + j;
            if (row.navigable !== false && occ.location && safeUri(occ.location.uri)) {
              next.set(occId, occ.location);
            }
            return { id: occId, line: occ.line, ...(occ.snippet ? { snippet: occ.snippet } : {}) };
          }) : undefined;
          const safeChildren = Array.isArray(children)
            ? children.map((child, k) => registerRelationItem(child, id + '>c' + k))
            : undefined;
          const safeScopeChildren = Array.isArray(scopeChildren)
            ? scopeChildren.map((child, k) => registerRelationItem(child, id + '>s' + k))
            : undefined;
          return {
            ...safe,
            id,
            line: location ? location.range.start.line + 1 : 1,
            ...(safeOccurrences ? { occurrences: safeOccurrences } : {}),
            ...(safeChildren ? { children: safeChildren } : {}),
            ...(safeScopeChildren ? { scopeChildren: safeScopeChildren } : {})
          };
        }
        const context = snapshot.context && { ...snapshot.context,
          items: (snapshot.context.items || []).map((row, i) => registerContextItem(row, 'context:' + i)) };
        const relations = snapshot.relations && { ...snapshot.relations,
          groups: Object.fromEntries(Object.entries(snapshot.relations.groups || {}).map(([key, group]) =>
            [key, { ...group, items: group.items.map((row, i) => registerRelationItem(row, key + ':' + i)) }])) };
        targets = next;
        previewWindows = nextWindows;
        void Promise.resolve(webview.postMessage({
          type: 'snapshot',
          ...snapshot,
          symbolId: opaqueSymbolId(snapshot.symbolId),
          pinned,
          depth: relationDepth,
          fontSize: currentFontSize,
          canBack: historyIndex > 0,
          canForward: historyIndex >= 0 && historyIndex < history.length - 1,
          context,
          relations
        })).catch(() => {});
      }

      refresh = createRefresh({
        queryContext: model.context,
        queryRelations: model.relations,
        queryFastContext: typeof model.fastContext === 'function' ? model.fastContext : undefined,
        queryFastRelations: typeof model.fastRelations === 'function' ? model.fastRelations : undefined,
        publish(value) { snapshot = value; send(); }
      });
      if (indexerController?.onStatus) {
        disposables.push(indexerController.onStatus(st => sendIndexStatus(st)));
      }
      if (indexerController?.onDidUpdate) {
        disposables.push(indexerController.onDidUpdate(() => {
          model.invalidateCache?.();
          const hasData = Boolean(snapshot.context?.items?.length) ||
            Boolean(snapshot.relations?.groups && Object.values(snapshot.relations.groups).some(g => g?.items?.length > 0));
          if (view.visible && ready && activeRequest && snapshot.status === 'ready' && !hasData) {
            refresh.update(withDepth(activeRequest), true);
          }
        }));
      }

      function pushHistory(request) {
        if (historyIndex >= 0 && sameSymbolPosition(history[historyIndex], request)) {
          history[historyIndex] = request;
          return;
        }
        if (historyIndex < history.length - 1) history.splice(historyIndex + 1);
        history.push(request);
        if (history.length > MAX_HISTORY) history.shift();
        historyIndex = history.length - 1;
      }

      function runRequest(request, force = false, recordHistory = true) {
        activeRequest = request;
        if (recordHistory) pushHistory(request);
        refresh.update(withDepth(request), force);
      }

      function update(force = false) {
        if (!view.visible || !ready) return;
        if (pinned) {
          if (force && activeRequest) refresh.update(withDepth(activeRequest), true);
          return;
        }
        const editor = vscode.window.activeTextEditor || lastEditor;
        if (!isSupportedEditor(editor)) {
          activeRequest = undefined;
          refresh.update(undefined, force);
          return;
        }
        const request = caretRequest(editor);
        if (!request) {
          if (snapshot.status === 'idle') refresh.update(undefined, force);
          return;
        }
        runRequest(request, force, true);
      }

      function shouldIgnoreForRelationJump(editor, eventKind) {
        if (!relationJumpGuard) return false;
        const sameSpot = Boolean(editor &&
          editor.document.uri.toString() === relationJumpGuard.uriStr &&
          editor.selection?.active?.line === relationJumpGuard.line);
        const isUserAction = Boolean(vscode.TextEditorSelectionChangeKind &&
          (eventKind === vscode.TextEditorSelectionChangeKind.Mouse ||
           eventKind === vscode.TextEditorSelectionChangeKind.Keyboard));
        if (Date.now() < relationJumpGuard.until && !isUserAction) return true;
        if (sameSpot && !isUserAction) return true;
        relationJumpGuard = null;
        return false;
      }

      async function jumpToTarget(id, revision, line) {
        if (revision !== snapshot.revision || typeof id !== 'string') return;
        const target = targets.get(id);
        if (!target || !safeUri(target.uri)) return;
        let targetRange = target.range;
        if (line !== undefined) {
          const win = previewWindows.get(id);
          if (!Number.isInteger(line) || !win || line < win.fromLine || line > win.throughLine) return;
          const zeroLine = line - 1;
          targetRange = { start: { line: zeroLine, character: 0 }, end: { line: zeroLine, character: 0 } };
        }
        try {
          const document = await vscode.workspace.openTextDocument(reviveTargetUri(vscode, target.uri));
          if (!view.visible || snapshot.revision !== revision || targets.get(id) !== target) return;
          if (targetRange.start.line >= document.lineCount) return;
          const column = vscode.window.activeTextEditor?.viewColumn || lastEditor?.viewColumn || vscode.ViewColumn.Active;
          const selection = document.validateRange(toVsCodeRange(vscode, targetRange));
          if (!id.startsWith('context:')) {
            relationJumpGuard = { uriStr: document.uri.toString(), line: selection.start.line, until: Date.now() + 1500 };
          }
          await vscode.window.showTextDocument(document, { viewColumn: column, selection, preview: true });
          if (!id.startsWith('context:')) {
            relationJumpGuard = { uriStr: document.uri.toString(), line: selection.start.line, until: Date.now() + 1500 };
          }
        } catch {
          const L = EXT_I18N[detectLocale(vscode)] || EXT_I18N.en;
          void vscode.window.showWarningMessage(L.openError);
        }
      }

      async function drillDownTarget(id, revision) {
        if (revision !== snapshot.revision || typeof id !== 'string') return;
        const target = targets.get(id);
        if (!target || !safeUri(target.uri)) return;
        relationJumpGuard = null;
        try {
          const document = await vscode.workspace.openTextDocument(reviveTargetUri(vscode, target.uri));
          if (!view.visible || snapshot.revision !== revision || targets.get(id) !== target) return;
          if (!LANGUAGES.has(document.languageId)) return;
          const line = Math.max(0, Number.isInteger(target.range?.start?.line) ? target.range.start.line : 0);
          const ch = Math.max(0, Number.isInteger(target.range?.start?.character) ? target.range.start.character : 0);
          if (line >= document.lineCount) return;
          const probePos = { line, character: ch };
          const wordRange = typeof document.getWordRangeAtPosition === 'function'
            ? document.getWordRangeAtPosition(probePos, /[A-Za-z_][A-Za-z_0-9]*/)
            : undefined;
          const lineText = document.lineAt(line).text;
          let symPos = wordRange?.start;
          let symbol = wordRange ? document.getText(wordRange) : '';
          if (!symbol) {
            const tail = lineText.slice(ch);
            const m = /[A-Za-z_][A-Za-z_0-9]*/.exec(tail) || /[A-Za-z_][A-Za-z_0-9]*/.exec(lineText);
            if (!m) return;
            const startChar = lineText.indexOf(m[0], tail.includes(m[0]) ? ch : 0);
            symPos = { line, character: startChar };
            symbol = m[0];
          }
          if (!symbol || symbol.length > 200 || KEYWORDS.has(symbol)) return;
          const column = vscode.window.activeTextEditor?.viewColumn || lastEditor?.viewColumn || vscode.ViewColumn.Active;
          const selection = document.validateRange(toVsCodeRange(vscode, wordRange || { start: symPos, end: symPos }));
          await vscode.window.showTextDocument(document, { viewColumn: column, selection, preview: true });
          relationJumpGuard = null;
          if (!view.visible || snapshot.revision !== revision) return;
          const drillReq = {
            key: JSON.stringify([document.uri.toString(), document.version ?? 0, symPos.line, symPos.character]),
            symbolId: JSON.stringify([document.uri.toString(), symPos.line, symPos.character, symbol]),
            uri: document.uri,
            position: symPos,
            symbol,
            languageId: document.languageId
          };
          runRequest(drillReq, true, true);
        } catch {
          const L = EXT_I18N[detectLocale(vscode)] || EXT_I18N.en;
          void vscode.window.showWarningMessage(L.openError);
        }
      }

      async function expandContextItem(message) {
        if (message.revision !== snapshot.revision || typeof message.id !== 'string') return;
        if (message.direction !== 'before' && message.direction !== 'after') return;
        if (typeof model.expandPreview !== 'function' || !activeRequest || !snapshot.context?.items) return;
        const target = targets.get(message.id);
        const win = previewWindows.get(message.id);
        const index = Number(message.id.replace('context:', ''));
        if (!target || !win || !Number.isInteger(index) || !snapshot.context.items[index]) return;
        const beforeLines = message.direction === 'before'
          ? Math.min(MAX_EXPANDED_PREVIEW_LINES - 1, win.beforeLines + EXPAND_STEP) : win.beforeLines;
        const afterLines = message.direction === 'after'
          ? Math.min(MAX_EXPANDED_PREVIEW_LINES - 1, win.afterLines + EXPAND_STEP) : win.afterLines;
        const rev = snapshot.revision;
        const nextPreview = await model.expandPreview(target, activeRequest, { beforeLines, afterLines },
          () => view.visible && snapshot.revision === rev);
        if (!view.visible || snapshot.revision !== rev || nextPreview?.previewState !== 'ok') return;
        const items = snapshot.context.items.slice();
        items[index] = { ...items[index], ...nextPreview };
        snapshot = { ...snapshot, context: { ...snapshot.context, items } };
        send();
      }

      disposables.push(webview.onDidReceiveMessage(async message => {
        if (!message || typeof message !== 'object' || !view.visible) return;
        if (message.type === 'ready') {
          ready = true;
          if (message.depth === 1 || message.depth === 2) relationDepth = message.depth;
          if (uiState && typeof uiState.get === 'function') {
            relationGroupFilter = normalizeGroupFilter(uiState.get(GROUP_FILTER_STATE_KEY, relationGroupFilter));
          } else if (typeof message.groupFilter === 'string' && GROUP_FILTERS.has(message.groupFilter)) {
            relationGroupFilter = message.groupFilter;
          }
          sendFontSize();
          sendGroupFilter();
          sendIndexStatus();
          update(true);
          return;
        }
        if (message.type === 'setGroupFilter') {
          if (typeof message.groupFilter !== 'string' || !GROUP_FILTERS.has(message.groupFilter)) return;
          relationGroupFilter = message.groupFilter;
          if (uiState && typeof uiState.update === 'function') {
            void Promise.resolve(uiState.update(GROUP_FILTER_STATE_KEY, relationGroupFilter)).catch(() => {});
          }
          return;
        }
        if (message.type === 'setFontSize') {
          currentFontSize = clampFontSize(message.fontSize);
          sendFontSize();
          try {
            const scope = activeRequest?.uri || lastEditor?.document?.uri;
            const cfg = vscode.workspace?.getConfiguration?.('sourceInsightPanels', scope);
            if (cfg && typeof cfg.update === 'function') {
              const info = typeof cfg.inspect === 'function' ? cfg.inspect('fontSize') : undefined;
              const target = info?.workspaceFolderValue !== undefined && scope
                ? vscode.ConfigurationTarget?.WorkspaceFolder
                : info?.workspaceValue !== undefined
                  ? vscode.ConfigurationTarget?.Workspace
                  : vscode.ConfigurationTarget?.Global;
              void Promise.resolve(cfg.update('fontSize', currentFontSize, target)).catch(() => {});
            }
          } catch {
            // Ignore if configuration cannot be updated.
          }
          return;
        }
        if (message.type === 'setDepth') {
          const nextDepth = message.depth === 2 ? 2 : message.depth === 1 ? 1 : 0;
          if (!nextDepth || nextDepth === relationDepth) return;
          relationDepth = nextDepth;
          if (activeRequest) refresh.update(withDepth(activeRequest), true);
          else send();
          return;
        }
        if (message.type === 'rebuildIndex') {
          const liveIndexer = indexerController?.indexer;
          if (liveIndexer?.rebuild) void liveIndexer.rebuild();
          return;
        }
        if (message.type === 'refresh') { model.invalidateCache?.(); update(true); return; }
        if (message.type === 'togglePin') {
          pinned = !pinned;
          send();
          if (!pinned) update(false);
          return;
        }
        if (message.type === 'history') {
          const delta = message.direction === 'back' ? -1 : message.direction === 'forward' ? 1 : 0;
          const nextIndex = historyIndex + delta;
          if (!delta || nextIndex < 0 || nextIndex >= history.length) return;
          historyIndex = nextIndex;
          runRequest(history[historyIndex], true, false);
          return;
        }
        if (message.type === 'expandContext') {
          await expandContextItem(message);
          return;
        }
        if (message.type === 'openLine') {
          await jumpToTarget(message.id, message.revision, message.line);
          return;
        }
        if (message.type === 'drillDown') {
          await drillDownTarget(message.id, message.revision);
          return;
        }
        if (message.type === 'open') {
          await jumpToTarget(message.id, message.revision);
        }
      }));
      disposables.push(vscode.window.onDidChangeTextEditorSelection(event => {
        if (event.textEditor !== vscode.window.activeTextEditor) return;
        lastEditor = event.textEditor;
        if (shouldIgnoreForRelationJump(event.textEditor, event.kind)) return;
        update();
      }));
      disposables.push(vscode.window.onDidChangeActiveTextEditor(editor => {
        if (editor) lastEditor = editor;
        if (shouldIgnoreForRelationJump(editor)) return;
        update();
      }));
      disposables.push(vscode.workspace.onDidChangeTextDocument(event => {
        if (!event.contentChanges.length || !LANGUAGES.has(event.document.languageId)) return;
        model.invalidateCache?.();
        if (event.document === lastEditor?.document) update();
      }));
      disposables.push(vscode.workspace.onDidCloseTextDocument(document => {
        if (document === lastEditor?.document) { lastEditor = undefined; update(); }
      }));
      if (typeof vscode.workspace?.onDidChangeConfiguration === 'function') {
        disposables.push(vscode.workspace.onDidChangeConfiguration(event => {
          if (event.affectsConfiguration?.('sourceInsightPanels.fontSize')) {
            currentFontSize = clampFontSize(vscode.workspace?.getConfiguration?.('sourceInsightPanels')?.get('fontSize', DEFAULT_FONT_SIZE));
            sendFontSize();
          }
        }));
      }
      disposables.push(view.onDidChangeVisibility(() => {
        if (!view.visible) { refresh.stop(); targets.clear(); previewWindows.clear(); return; }
        if (uiState && typeof uiState.get === 'function') {
          const latest = normalizeGroupFilter(uiState.get(GROUP_FILTER_STATE_KEY, relationGroupFilter));
          if (latest !== relationGroupFilter) {
            relationGroupFilter = latest;
            sendGroupFilter();
          }
        }
        update(true);
      }));
      disposables.push(view.onDidDispose(() => {
        refresh.dispose();
        targets.clear();
        previewWindows.clear();
        for (const disposable of disposables) disposable.dispose();
      }));
      // Set HTML after the ready listener exists.
      webview.html = html(webview, vscode, extensionUri, currentFontSize);
    }
  };
}

function createAutoOpener(vscode) {
  let opened = false;
  let opening = false;
  return {
    markOpened() { opened = true; },
    async maybeOpen(editor) {
      if (opened || opening || !isSupportedEditor(editor)) return;
      const enabled = vscode.workspace?.getConfiguration?.('sourceInsightPanels')?.get('autoOpen', true) !== false;
      if (!enabled) return;
      opening = true;
      try {
        await vscode.commands.executeCommand(VIEW + '.focus');
        opened = true;
        if (editor && !editor.document.isClosed) {
          await vscode.window.showTextDocument(editor.document, {
            viewColumn: editor.viewColumn,
            selection: editor.selection,
            preserveFocus: false
          });
        }
      } catch {
        // Ignore auto-open failures so editor navigation is never disrupted.
      } finally {
        opening = false;
      }
    }
  };
}

function activate(context, testVscode) {
  const vscode = testVscode || require('vscode');
  const autoOpener = createAutoOpener(vscode);
  const statusListeners = new Set();
  const updateListeners = new Set();
  let indexer;
  const indexerController = {
    indexer: undefined,
    onStatus(fn) { statusListeners.add(fn); return { dispose: () => statusListeners.delete(fn) }; },
    onDidUpdate(fn) { updateListeners.add(fn); return { dispose: () => updateListeners.delete(fn) }; }
  };

  function startIndexer() {
    if (indexer) return;
    indexer = createWorkspaceIndexer(vscode, {
      storageUri: context.storageUri,
      onStatus: st => { for (const fn of statusListeners) fn(st); },
      onDidUpdate: () => { for (const fn of updateListeners) fn(); }
    });
    indexerController.indexer = indexer;
    indexer.start();
  }

  function stopIndexer() {
    if (!indexer) return;
    const flushPromise = Promise.resolve(indexer.dispose()).catch(() => {});
    pendingShutdown = pendingShutdown.then(() => flushPromise, () => flushPromise);
    indexer = undefined;
    indexerController.indexer = undefined;
    for (const fn of statusListeners) fn({ state: 'off', indexed: 0, total: 0 });
    for (const fn of updateListeners) fn();
  }

  if (vscode.workspace?.getConfiguration?.('sourceInsightPanels')?.get('preIndex', true) !== false) {
    startIndexer();
  }

  context.subscriptions.push(
    { dispose: () => stopIndexer() },
    vscode.window.registerWebviewViewProvider(VIEW,
      createProvider(vscode, context.extensionUri, undefined, () => autoOpener.markOpened(), indexerController, context.globalState)),
    vscode.commands.registerCommand('sourceInsightPanels.open',
      () => vscode.commands.executeCommand(VIEW + '.focus')),
    vscode.commands.registerCommand('sourceInsightPanels.rebuildIndex',
      () => indexer ? indexer.rebuild() : undefined),
    vscode.commands.registerCommand('sourceInsightPanels.toggleBottomFullWidth', async () => {
      try {
        const cfg = vscode.workspace.getConfiguration('workbench');
        const current = cfg.get('panel.alignment');
        const next = current === 'justify' ? 'center' : 'justify';
        await cfg.update('panel.alignment', next, vscode.ConfigurationTarget.Global);
      } catch {
        // Ignore if global configuration cannot be updated.
      }
    }),
    vscode.workspace.onDidSaveTextDocument(document => {
      if (indexer && LANGUAGES.has(document.languageId) && safeUri(document.uri)) {
        indexer.updateDocument(document);
      }
    }),
    vscode.window.onDidChangeActiveTextEditor(editor => {
      void autoOpener.maybeOpen(editor);
    })
  );
  if (typeof vscode.workspace.onDidChangeConfiguration === 'function') {
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration?.('sourceInsightPanels.preIndex')) {
        const nextEnabled = vscode.workspace?.getConfiguration?.('sourceInsightPanels')?.get('preIndex', true) !== false;
        if (nextEnabled) startIndexer();
        else stopIndexer();
      }
    }));
  }
  if (typeof vscode.workspace.onDidCreateFiles === 'function') {
    context.subscriptions.push(vscode.workspace.onDidCreateFiles(e => {
      if (!indexer) return;
      for (const uri of e.files) {
        if (FILE_EXT_RE.test(uri.path || '')) void indexer.updateUri(uri);
      }
    }));
  }
  if (typeof vscode.workspace.onDidDeleteFiles === 'function') {
    context.subscriptions.push(vscode.workspace.onDidDeleteFiles(e => {
      if (!indexer) return;
      for (const uri of e.files) indexer.removeUri(uri);
    }));
  }
  if (typeof vscode.workspace.onDidRenameFiles === 'function') {
    context.subscriptions.push(vscode.workspace.onDidRenameFiles(e => {
      if (!indexer) return;
      for (const { oldUri, newUri } of e.files) {
        indexer.removeUri(oldUri);
        if (safeUri(newUri) && FILE_EXT_RE.test(newUri.path || '')) void indexer.updateUri(newUri);
      }
    }));
  }
  void autoOpener.maybeOpen(vscode.window.activeTextEditor);
}

function deactivate() {
  return pendingShutdown;
}

module.exports = { activate, deactivate, caretRequest, clampFontSize, createAutoOpener, createProvider, detectLocale, normalizeGroupFilter, toVsCodeRange, KEYWORDS };
