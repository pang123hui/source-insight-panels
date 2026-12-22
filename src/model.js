'use strict';

const MAX_CONTEXT = 8;
const MAX_GROUP = 60;
const MAX_SCAN = 600;
const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;
const MAX_PREVIEW_LINES = 24;
const MAX_EXPANDED_PREVIEW_LINES = 120;
const EXPAND_STEP = 20;
const MAX_LINE_CHARS = 360;
const MAX_SCOPE_FILES = 6;
const MAX_SNIPPET_FILES = 6;
const MAX_SNIPPET_BYTES = 512 * 1024;
const MAX_SCOPE_SYMBOLS = 1500;
const MAX_CACHE_ENTRIES = 64;
const MAX_OCCURRENCES = 30;
const MAX_DEPTH2_PARENTS = 6;
const MAX_DEPTH2_CHILDREN = 4;
const GROUP_KEYS = ['incoming', 'outgoing', 'references', 'supertypes', 'subtypes'];

function computeBlockCommentState(document, targetLine) {
  if (!document || targetLine <= 0) return false;
  const startLine = Math.max(0, targetLine - 120);
  let inBlock = false;
  for (let ln = startLine; ln < targetLine; ln += 1) {
    const text = document.lineAt(ln).text;
    let i = 0;
    const len = text.length;
    while (i < len) {
      const ch = text[i];
      const next = text[i + 1];
      if (inBlock) {
        if (ch === '*' && next === '/') {
          inBlock = false;
          i += 2;
        } else {
          i += 1;
        }
        continue;
      }
      if (ch === '/' && next === '/') break;
      if (ch === '/' && next === '*') {
        inBlock = true;
        i += 2;
        continue;
      }
      if (ch === '"' || ch === '\'') {
        const quote = ch;
        i += 1;
        while (i < len) {
          if (text[i] === '\\') { i += 2; continue; }
          if (text[i] === quote) { i += 1; break; }
          i += 1;
        }
        continue;
      }
      i += 1;
    }
  }
  return inBlock;
}

function createLru(limit = MAX_CACHE_ENTRIES) {
  const map = new Map();
  return {
    get(key) {
      if (!map.has(key)) return undefined;
      const val = map.get(key);
      map.delete(key);
      map.set(key, val);
      return val;
    },
    set(key, val) {
      if (map.has(key)) map.delete(key);
      else if (map.size >= limit) {
        const oldest = map.keys().next().value;
        map.delete(oldest);
      }
      map.set(key, val);
    },
    clear() { map.clear(); }
  };
}

function looksLikePosition(p) {
  return p && Number.isInteger(p.line) && p.line >= 0 &&
    Number.isInteger(p.character) && p.character >= 0;
}

function safeUri(uri) {
  return uri && typeof uri.toString === 'function' &&
    ['file', 'vscode-remote', 'untitled'].includes(uri.scheme);
}

function normalizeUriKey(uri) {
  const raw = typeof uri === 'string' ? uri : uri?.toString?.() || '';
  return raw.replace(/^file:\/\/\/([A-Za-z])(?:%3A|:)/i, (_, drive) =>
    'file:///' + drive.toLowerCase() + ':');
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripLineCommentsAndStrings(text, initialInBlock = false) {
  const len = text.length;
  const out = [];
  let i = 0;
  let inBlock = Boolean(initialInBlock);
  while (i < len) {
    const ch = text[i];
    const next = text[i + 1];
    if (inBlock) {
      if (ch === '*' && next === '/') {
        inBlock = false;
        out.push(' ');
        i += 2;
      } else {
        if (ch === '\n' || ch === '\r') out.push(ch);
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < len && text[i] !== '\n' && text[i] !== '\r') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlock = true;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === '\'') {
      const quote = ch;
      out.push(' ');
      i += 1;
      while (i < len) {
        if (text[i] === '\\' && i + 1 < len) { i += 2; continue; }
        if (text[i] === quote) { i += 1; break; }
        if (text[i] === '\n' || text[i] === '\r') { out.push(text[i]); i += 1; break; }
        i += 1;
      }
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join('');
}

const NON_DECL_PREFIX_WORDS = new Set([
  'return', 'else', 'do', 'throw', 'delete', 'case', 'goto', 'new', 'sizeof',
  'co_return', 'co_yield', 'if', 'for', 'while', 'switch', 'catch'
]);

function isValidDeclarationPrefix(prefix) {
  if (!prefix) return false;
  let paren = 0;
  let angle = 0;
  let lastOpenParenIdx = -1;
  const topLevelChunks = [];
  let topStart = 0;
  for (let i = 0; i < prefix.length; i += 1) {
    const c = prefix[i];
    if (c === '(') {
      if (paren === 0 && angle === 0) {
        topLevelChunks.push(prefix.slice(topStart, i));
        lastOpenParenIdx = i;
      }
      paren += 1;
    } else if (c === ')') {
      if (paren === 0) return false;
      paren -= 1;
      if (paren === 0 && angle === 0) topStart = i + 1;
    } else if (paren === 0 && c === '<') {
      if (angle === 0) topLevelChunks.push(prefix.slice(topStart, i));
      angle += 1;
    } else if (paren === 0 && c === '>') {
      if (angle > 0) {
        angle -= 1;
        if (angle === 0) topStart = i + 1;
      } else if (prefix[i - 1] === '-') {
        return false; // top-level '->'
      }
    }
  }
  if (paren !== 0 || angle !== 0) return false;
  topLevelChunks.push(prefix.slice(topStart));
  const topLevel = topLevelChunks.join(' ');
  if (/[.?!=+\/%|^,]/.test(topLevel) || /->/.test(topLevel)) return false;
  const topWords = topLevel.match(/[A-Za-z_][A-Za-z_0-9]*/g) || [];
  if (topWords.some(w => NON_DECL_PREFIX_WORDS.has(w))) return false;
  if (/[A-Za-z_0-9*>&\]]$/.test(prefix)) return true;
  // Allow macro/attribute return types ending with balanced `(...)` (e.g. AUTOSAR `FUNC(Std_ReturnType, RTE_CODE)`),
  // while rejecting bare casts like `(int)foo()` and control headers like `if (x)`.
  if (prefix.endsWith(')') && lastOpenParenIdx > 0) {
    const beforeParen = prefix.slice(0, lastOpenParenIdx).trimEnd();
    const macroId = /([A-Za-z_][A-Za-z_0-9]*)$/.exec(beforeParen);
    return Boolean(macroId && !NON_DECL_PREFIX_WORDS.has(macroId[1]));
  }
  return false;
}

function hasTopLevelEquals(text) {
  let paren = 0;
  let bracket = 0;
  let angle = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '(') paren += 1;
    else if (c === ')' && paren > 0) paren -= 1;
    else if (c === '[') bracket += 1;
    else if (c === ']' && bracket > 0) bracket -= 1;
    else if (c === '<') angle += 1;
    else if (c === '>' && angle > 0) angle -= 1;
    else if (c === '=' && paren === 0 && bracket === 0 && angle === 0) return true;
  }
  return false;
}

function isValidPrototypeSuffix(suffix, allowTrailingReturn) {
  let k = 0;
  const len = suffix.length;
  const skipWs = () => { while (k < len && /\s/.test(suffix[k])) k += 1; };
  const skipBalanced = (openCh, closeCh) => {
    if (suffix[k] !== openCh) return false;
    let depth = 0;
    while (k < len) {
      if (suffix[k] === openCh) depth += 1;
      else if (suffix[k] === closeCh) {
        depth -= 1;
        if (depth === 0) { k += 1; return true; }
      }
      k += 1;
    }
    return false;
  };
  while (k < len) {
    skipWs();
    if (k >= len) return true;
    const c = suffix[k];
    if (c === '&') {
      k += suffix[k + 1] === '&' ? 2 : 1;
      continue;
    }
    if (c === '[') {
      if (suffix[k + 1] === '[' && skipBalanced('[', ']')) continue;
      return false;
    }
    if (c === '-' && suffix[k + 1] === '>') {
      if (!allowTrailingReturn) return false;
      k += 2;
      const tail = suffix.slice(k).trim();
      // Trailing return type should not look like a chained member call (e.g. ->bar()).
      if (!tail || /\([^)]*\)\s*$/.test(tail)) return false;
      return true;
    }
    const kw = /^(const|volatile|override|final|noexcept|__attribute__|__declspec)\b/.exec(suffix.slice(k));
    if (kw) {
      k += kw[1].length;
      skipWs();
      if ((kw[1] === 'noexcept' || kw[1] === '__attribute__' || kw[1] === '__declspec') && suffix[k] === '(') {
        if (!skipBalanced('(', ')')) return false;
      }
      continue;
    }
    return false;
  }
  return true;
}

function isDeclarationPreview(item, symbol) {
  if (!item || item.previewState !== 'ok' || !Array.isArray(item.lines) || !symbol) return false;
  const startIdx = item.lines.findIndex(l => l.selected);
  if (startIdx < 0) return false;
  // Strip comments/strings across the entire preview window first so multi-line /* ... */ comments
  // immediately preceding a declaration never bleed into upward line walking.
  const fullClean = stripLineCommentsAndStrings(
    item.lines.map(l => l.text || '').join('\n'),
    Boolean(item.startsInBlockComment)
  );
  const cleanLines = fullClean.split('\n');
  let fromIdx = startIdx;
  for (let i = startIdx - 1; i >= 0; i -= 1) {
    const cleanPrev = (cleanLines[i] || '').trim();
    if (!cleanPrev || cleanPrev.startsWith('#') || /[;{}]/.test(cleanPrev) ||
        /^(?:public|private|protected)\s*:$/.test(cleanPrev)) {
      break;
    }
    fromIdx = i;
  }
  const clean = cleanLines.slice(fromIdx).join('\n');
  let parenDepth = 0;
  let stmtEnd = -1;
  let terminator = '';
  for (let i = 0; i < clean.length; i += 1) {
    const c = clean[i];
    if (c === '(') parenDepth += 1;
    else if (c === ')' && parenDepth > 0) parenDepth -= 1;
    else if (parenDepth === 0 && (c === ';' || c === '{')) {
      stmtEnd = i;
      terminator = c;
      break;
    }
  }
  if (terminator !== ';' || stmtEnd <= 0) return false;
  const declText = clean.slice(0, stmtEnd).trim();
  if (!declText || declText.startsWith('#') || /\btypedef\b/.test(declText)) return false;

  const symIdRe = new RegExp('(?:^|[^A-Za-z_0-9])' + escapeRegExp(symbol) + '(?:$|[^A-Za-z_0-9])');
  if (!symIdRe.test(declText)) return false;

  // 1. Check function prototype: <return-type> symbol(<params>) [qualifiers] [= 0|default|delete];
  const fnNoTrailingEq = declText.replace(/=\s*(?:0|default|delete)\s*$/, '').trim();
  const symCallRe = new RegExp('(?:^|[^A-Za-z_0-9])' + escapeRegExp(symbol) + '\\s*\\(');
  const m = symCallRe.exec(fnNoTrailingEq);
  if (m && !hasTopLevelEquals(fnNoTrailingEq)) {
    const nameOffset = m.index + m[0].indexOf(symbol);
    const prefix = fnNoTrailingEq.slice(0, nameOffset).trim();
    const openIdx = fnNoTrailingEq.indexOf('(', nameOffset + symbol.length);
    if (openIdx >= 0 && isValidDeclarationPrefix(prefix)) {
      let depth = 0;
      let closeIdx = -1;
      for (let i = openIdx; i < fnNoTrailingEq.length; i += 1) {
        if (fnNoTrailingEq[i] === '(') depth += 1;
        else if (fnNoTrailingEq[i] === ')') {
          depth -= 1;
          if (depth === 0) { closeIdx = i; break; }
        }
      }
      if (closeIdx >= 0) {
        const suffix = fnNoTrailingEq.slice(closeIdx + 1).trim();
        const allowTrailingReturn = /\bauto\b/.test(prefix);
        if (isValidPrototypeSuffix(suffix, allowTrailingReturn)) return true;
      }
    }
  }

  // 2. Extern variable declaration (without initializer; `extern int g = 0;` is a definition).
  if (/\bextern\b/.test(declText) && !hasTopLevelEquals(declText)) return true;

  // 3. Pure forward type declaration (`struct Foo;`, `class Bar;`, `enum Baz;`).
  if (/^(?:struct|union|class|enum(?:\s+(?:class|struct))?)\s+[A-Za-z_][A-Za-z_0-9]*$/.test(declText)) return true;

  return false;
}

function readableFrom(uri, origin) {
  if (!safeUri(uri)) return false;
  if (uri.scheme === 'file') return !uri.authority && !/^[\\/]{2}/.test(uri.fsPath || uri.path || '');
  if (uri.scheme === 'vscode-remote') {
    return !!uri.authority && origin?.scheme === uri.scheme && origin.authority === uri.authority;
  }
  return origin?.scheme === 'untitled' && uri.toString() === origin.toString();
}

function locationOf(value) {
  const uri = value?.targetUri ?? value?.uri;
  const range = value?.targetSelectionRange ?? value?.selectionRange ?? value?.range ?? value?.targetRange;
  return safeUri(uri) && looksLikePosition(range?.start) ?
    { uri, range, whole: value.targetRange ?? value.range ?? range } : undefined;
}

function locationKey(location) {
  const { uri, range } = location;
  return JSON.stringify([uri.toString(), range.start.line, range.start.character]);
}

function bounded(text, length = 160) {
  return typeof text === 'string' ? text.length > length ? text.slice(0, length - 1) + '…' : text : '';
}

function scanLocations(values, max, pick, label, meta) {
  const unique = new Map();
  for (const candidate of values.slice(0, MAX_SCAN)) {
    const location = locationOf(pick(candidate));
    if (!location || unique.has(locationKey(location))) continue;
    if (unique.size === max) return { items: [...unique.values()], limited: true };
    const extra = meta ? meta(candidate) : undefined;
    unique.set(locationKey(location), { location, name: bounded(label(candidate)), ...(extra || {}) });
  }
  return { items: [...unique.values()], limited: values.length > MAX_SCAN };
}

function createQueryRunner(execute, timeout = 4000, limit = 2, onSlotReleased) {
  const active = new Map();
  const busySeen = new Set();
  return async (command, ...args) => {
    const count = active.get(command) ?? 0;
    if (count >= limit) {
      busySeen.add(command);
      return { values: [], state: 'busy' };
    }
    active.set(command, count + 1);
    // Retain the slot until VS Code actually settles even after UI timeout.
    const work = Promise.resolve().then(() => execute(command, ...args))
      .then(value => ({ values: Array.isArray(value) ? value : [], state: 'ok' }),
        () => ({ values: [], state: 'unavailable' }))
      .finally(() => {
        const remaining = active.get(command) - 1;
        if (remaining) active.set(command, remaining); else active.delete(command);
        if (busySeen.delete(command) && typeof onSlotReleased === 'function') {
          queueMicrotask(() => onSlotReleased(command));
        }
      });
    let timer;
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => resolve({ values: [], state: 'timeout' }), timeout);
    });
    try { return await Promise.race([work, deadline]); } finally { clearTimeout(timer); }
  };
}

function stripBalancedTrailingTemplate(text) {
  const trimmed = text.trim();
  if (!trimmed.endsWith('>')) return trimmed;
  let depth = 0;
  for (let i = trimmed.length - 1; i >= 0; i -= 1) {
    const ch = trimmed[i];
    if (ch === '>') depth += 1;
    else if (ch === '<') {
      depth -= 1;
      if (depth === 0) return trimmed.slice(0, i).trim();
    }
  }
  return trimmed;
}

function stripCallSignature(text) {
  let angleDepth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '<') angleDepth += 1;
    else if (ch === '>' && angleDepth > 0) angleDepth -= 1;
    else if (ch === '(' && angleDepth === 0) return text.slice(0, i).trim();
  }
  return text.trim();
}

function lastQualifiedSegment(text) {
  let angleDepth = 0;
  for (let i = text.length - 1; i >= 1; i -= 1) {
    const ch = text[i];
    if (ch === '>') angleDepth += 1;
    else if (ch === '<' && angleDepth > 0) angleDepth -= 1;
    else if (angleDepth === 0 && ch === ':' && text[i - 1] === ':') return text.slice(i + 1).trim();
  }
  return text.trim();
}

function isSelectedSymbol(value, symbol) {
  if (!value || typeof value.name !== 'string' || !symbol) return false;
  const raw = bounded(value.name, 400).trim();
  if (raw === symbol) return true;
  const noParams = stripCallSignature(raw);
  const segment = lastQualifiedSegment(noParams);
  const label = stripBalancedTrailingTemplate(segment);
  const name = /[A-Za-z_][A-Za-z_0-9]*$/.exec(label)?.[0];
  return name === symbol;
}

function createModel(vscode, options = {}) {
  const getIndexer = typeof options.getIndexer === 'function' ? options.getIndexer : () => options.indexer;
  const query = createQueryRunner(
    vscode.commands.executeCommand.bind(vscode.commands),
    options.timeout,
    options.limit,
    options.onSlotReleased
  );
  const previewParallelism = 3;
  const boundedPreview = createQueryRunner(async (_, location, request, current, windowSpec) =>
    [await preview(location, request, current, windowSpec)],
  options.previewTimeout ?? 2500, previewParallelism, options.onSlotReleased);

  let cacheEpoch = 0;
  const contextCache = createLru();
  const relationsCache = createLru();
  function invalidateCache() {
    cacheEpoch += 1;
    contextCache.clear();
    relationsCache.clear();
  }
  function cacheKey(request) {
    const idx = getIndexer();
    const idxVer = idx ? idx.getVersion() : 0;
    const depth = request.depth === 2 ? 2 : 1;
    return request.key + '@' + cacheEpoch + ':' + idxVer + ':d' + depth;
  }

  function safeLabel(location) {
    return bounded(vscode.workspace.asRelativePath(location.uri, true), 320);
  }

  async function preview(location, request, current, windowSpec) {
    try {
      const { uri, range, whole } = location;
      if (!current()) return { previewState: 'unavailable' };
      if (!readableFrom(uri, request.uri)) return { previewState: 'blocked' };
      const symbol = request.symbol;
      let document = vscode.workspace.textDocuments.find(item => item.uri.toString() === uri.toString());
      if (!document) {
        if (uri.scheme === 'untitled') return { previewState: 'unavailable' };
        const stat = await vscode.workspace.fs.stat(uri);
        if (!current()) return { previewState: 'unavailable' };
        if (stat.size > MAX_PREVIEW_BYTES) return { previewState: 'large' };
        document = await vscode.workspace.openTextDocument(uri);
      }
      if (!current()) return { previewState: 'unavailable' };
      const line = range.start.line;
      if (line >= document.lineCount) return { previewState: 'unavailable' };
      const custom = windowSpec && Number.isInteger(windowSpec.beforeLines) && Number.isInteger(windowSpec.afterLines);
      const maxLines = custom ? MAX_EXPANDED_PREVIEW_LINES : MAX_PREVIEW_LINES;
      const beforeLines = custom ? Math.max(3, Math.min(maxLines - 1, windowSpec.beforeLines)) : 3;
      const afterLines = custom ? Math.max(12, Math.min(maxLines - 1, windowSpec.afterLines)) : 12;
      const from = Math.max(0, line - beforeLines);
      const reportedEnd = looksLikePosition(whole?.end) ? whole.end.line : line;
      const targetThrough = custom ? line + afterLines : Math.max(line + afterLines, reportedEnd);
      const through = Math.min(document.lineCount - 1, from + maxLines - 1, targetThrough);
      const lines = [];
      for (let i = from; i <= through; i += 1) {
        const text = bounded(document.lineAt(i).text, MAX_LINE_CHARS);
        const selected = i === line;
        const hits = selected ? [...text.matchAll(/[A-Za-z_][A-Za-z_0-9]*/g)].filter(match => match[0] === symbol) : [];
        const hasCol = Number.isInteger(range.start.character) && range.start.character >= 0;
        const hit = hasCol
          ? (range.start.character < MAX_LINE_CHARS ? hits.find(match => match.index === range.start.character) : undefined)
          : hits[0];
        lines.push({ line: i + 1, text, selected,
          highlight: hit ? [hit.index, hit.index + hit[0].length] : undefined });
      }
      const totalShown = through - from + 1;
      const startsInBlockComment = computeBlockCommentState(document, from);
      return {
        previewState: 'ok',
        lines,
        startsInBlockComment,
        clipped: through < reportedEnd,
        fromLine: from + 1,
        throughLine: through + 1,
        totalLines: document.lineCount,
        beforeLines,
        afterLines,
        canExpandBefore: from > 0 && totalShown < MAX_EXPANDED_PREVIEW_LINES,
        canExpandAfter: through < document.lineCount - 1 && totalShown < MAX_EXPANDED_PREVIEW_LINES
      };
    } catch {
      return { previewState: 'unavailable' };
    }
  }

  async function expandPreview(location, request, windowSpec, current = () => true) {
    if (!location || !request || !readableFrom(location.uri, request.uri)) return { previewState: 'blocked' };
    const result = await boundedPreview('preview', location, request, current, windowSpec);
    return result?.values[0] || { previewState: result?.state || 'unavailable' };
  }

  async function loadPreview(location, request, current) {
    if (!location || !request || !readableFrom(location.uri, request.uri)) return { previewState: 'blocked' };
    if (!current()) return { previewState: 'unavailable' };
    const result = await boundedPreview('preview', location, request, current);
    return result?.values[0] || { previewState: result?.state || 'unavailable' };
  }

  async function fastContext(request, current = () => true) {
    const cached = contextCache.get(cacheKey(request));
    if (cached) return { ...cached, cached: true };
    const idx = getIndexer();
    if (!idx || !current()) return null;
    return idx.lookupContext(request, loadPreview, current, { excludeForeignStatic: true });
  }

  async function context(request, current = () => true) {
    const { uri, position } = request;
    const parts = await Promise.all([
      ['definition', 'vscode.executeDefinitionProvider'],
      ['declaration', 'vscode.executeDeclarationProvider']
    ].map(async ([kind, command]) => [kind, await query(command, uri, position)]));
    const merged = new Map();
    let limited = false;
    for (const [kind, part] of parts) {
      const result = scanLocations(part.values, MAX_CONTEXT, x => x, () => '');
      limited ||= result.limited;
      for (const { location } of result.items) {
        const key = locationKey(location);
        const known = merged.get(key);
        if (known) { known.kinds.push(kind); continue; }
        if (merged.size === MAX_CONTEXT) { limited = true; continue; }
        merged.set(key, { location, kinds: [kind] });
      }
    }
    const rows = [...merged.values()];
    const items = [];
    for (let i = 0; i < rows.length && current(); i += previewParallelism) {
      items.push(...await Promise.all(rows.slice(i, i + previewParallelism).map(async row => {
        const navigable = readableFrom(row.location.uri, uri);
        const result = navigable && current() ? await boundedPreview('preview', row.location, request, current) : null;
        return { ...row, navigable, path: safeLabel(row.location),
          ...(result?.values[0] || { previewState: result?.state || 'blocked' }) };
      })));
    }
    const providers = Object.fromEntries(parts.map(([kind, part]) => [kind, part.state]));
    let finalResult = { items, limited, providers, source: 'lsp' };
    const idx = getIndexer();
    if (idx && current()) {
      if (items.length === 0) {
        const idxResult = await idx.lookupContext(request, loadPreview, current, { excludeForeignStatic: true });
        if (current() && idxResult && idxResult.items.length > 0) {
          finalResult = { ...idxResult, providers, source: 'index' };
        }
      } else {
        const originKey = normalizeUriKey(uri);
        const defItems = items.filter(row => row.kinds.includes('definition'));
        const isConfirmedDecl = row => {
          const classified = idx.classifyLocation?.(request.symbol, row.location.uri, row.location.range.start.line);
          if (classified === 'definition') return false;
          if (classified === 'declaration') return true;
          return isDeclarationPreview(row, request.symbol);
        };
        const isDeclOnlyTrigger = row => {
          const classified = idx.classifyLocation?.(request.symbol, row.location.uri, row.location.range.start.line);
          if (classified === 'definition') return false;
          if (classified === 'declaration') return true;
          if (isDeclarationPreview(row, request.symbol)) return true;
          return normalizeUriKey(row.location.uri) !== originKey && row.previewState !== 'ok';
        };
        const degradedDefs = defItems.length > 0 && defItems.every(isConfirmedDecl);
        const needsDefinitions = defItems.length === 0 ? items.some(isDeclOnlyTrigger) : degradedDefs;
        if (needsDefinitions) {
          const idxResult = await idx.lookupContext(
            request,
            loadPreview,
            current,
            { onlyDefinitions: true, excludeForeignStatic: true }
          );
          if (current() && idxResult && idxResult.items.length > 0) {
            const existingKeys = new Set(items.map(row =>
              normalizeUriKey(row.location.uri) + ':' + row.location.range.start.line));
            const addedDefs = idxResult.items.filter(row =>
              !existingKeys.has(normalizeUriKey(row.location.uri) + ':' + row.location.range.start.line));
            if (addedDefs.length > 0) {
              const normalizedItems = degradedDefs
                ? items.map(row => (row.kinds.includes('definition') ? { ...row, kinds: ['declaration'] } : row))
                : items;
              const reservedLsp = Math.min(normalizedItems.length, 2);
              const maxAddedDefs = Math.max(1, MAX_CONTEXT - reservedLsp);
              const keptDefs = addedDefs.slice(0, maxAddedDefs);
              const keptLsp = normalizedItems.slice(0, Math.max(0, MAX_CONTEXT - keptDefs.length));
              const combined = [...keptDefs, ...keptLsp];
              finalResult = {
                items: combined,
                limited: Boolean(limited || idxResult.limited ||
                  keptDefs.length < addedDefs.length || keptLsp.length < normalizedItems.length),
                providers,
                source: 'hybrid'
              };
            }
          }
        }
      }
    }
    const transient = Object.values(providers).some(s => s === 'busy' || s === 'timeout') ||
      finalResult.items.some(row => row.previewState === 'busy' || row.previewState === 'timeout');
    if (current() && !transient) {
      contextCache.set(cacheKey(request), finalResult);
    }
    return finalResult;
  }

  function group(result, pick, label, origin, meta) {
    const b = scanLocations(result.values, MAX_GROUP, pick, label, meta);
    return { state: result.state, limited: b.limited,
      items: b.items.map(row => ({ ...row, navigable: readableFrom(row.location.uri, origin), path: safeLabel(row.location) })) };
  }

  async function pair(prepare, first, second, request, current, kinds) {
    const init = await query(prepare, request.uri, request.position);
    // Do not present a field's reference parents, or an enclosing function
    // supplied for a macro/variable, as callers of the selected symbol.
    const found = current() ? init.values.slice(0, MAX_SCAN)
      .filter(v => locationOf(v) && kinds.has(v.kind) && isSelectedSymbol(v, request.symbol)) : [];
    const [item] = found;
    if (!item) return { name: '', multiple: false, rootItem: undefined, values: [first, second].map(() => ({
      values: [], state: init.state === 'ok' ? 'unreported' : init.state
    })) };
    // VS Code carries provider/session identity in the original object.
    const values = await Promise.all([first, second].map(command => query(command, item)));
    return { name: bounded(item.name, 100), multiple: found.length > 1, rootItem: item, values };
  }

  function enclosingFunctions(values, uri) {
    const stack = values.slice(0, MAX_SCOPE_SYMBOLS).reverse();
    const scopes = [];
    const kinds = vscode.SymbolKind;
    let visited = 0;
    while (stack.length && visited++ < MAX_SCOPE_SYMBOLS) {
      const symbol = stack.pop();
      const children = symbol?.children;
      if (Array.isArray(children)) {
        const remaining = Math.max(0, MAX_SCOPE_SYMBOLS - visited - stack.length);
        for (let i = Math.min(children.length, remaining) - 1; i >= 0; i -= 1) stack.push(children[i]);
      }
      if (!symbol || !kinds || ![kinds.Function, kinds.Method, kinds.Constructor].includes(symbol.kind)) continue;
      const range = symbol.range ?? symbol.location?.range;
      if (!looksLikePosition(range?.start) || !looksLikePosition(range?.end) ||
          symbol.location?.uri && symbol.location.uri.toString() !== uri.toString()) continue;
      scopes.push({ name: bounded(symbol.name), range,
        span: (range.end.line - range.start.line) * 1000000 + range.end.character - range.start.character });
    }
    return scopes.sort((a, b) => a.span - b.span);
  }

  async function referenceGroups(result, current) {
    const byFile = new Map();
    for (const row of result.items) {
      if (!row.navigable) continue;
      const key = row.location.uri.toString();
      if (!byFile.has(key)) byFile.set(key, []);
      byFile.get(key).push(row);
    }
    const files = [...byFile.values()].filter(rows => rows.length > 1)
      .sort((a, b) => b.length - a.length).slice(0, MAX_SCOPE_FILES);
    if (!current()) return result;
    await Promise.all(files.map(async rows => {
      const uri = rows[0].location.uri;
      const info = await query('vscode.executeDocumentSymbolProvider', uri);
      if (!current()) return;
      const scopes = enclosingFunctions(info.values, uri);
      for (const row of rows) {
        const p = row.location.range.start;
        const scope = scopes.find(({ range }) => {
          const { start, end } = range;
          return (p.line > start.line || p.line === start.line && p.character >= start.character) &&
            (p.line < end.line || p.line === end.line && p.character < end.character);
        });
        if (scope?.name) {
          row.scope = scope.name;
          row.scopeKey = JSON.stringify([uri.toString(), scope.range.start.line, scope.range.start.character]);
        }
      }
    }));
    return result;
  }

  async function attachReferenceSnippets(result, origin, current) {
    if (!current() || !result.items.length) return result;
    const byFile = new Map();
    for (const row of result.items) {
      if (!row.navigable) continue;
      const key = row.location.uri.toString();
      if (!byFile.has(key)) byFile.set(key, []);
      byFile.get(key).push(row);
    }
    const openDocs = new Map(vscode.workspace.textDocuments.map(doc => [doc.uri.toString(), doc]));
    const canReadFile = typeof vscode.workspace.fs?.readFile === 'function';
    const candidates = [...byFile.entries()]
      .sort((a, b) => (openDocs.has(b[0]) ? 1 : 0) - (openDocs.has(a[0]) ? 1 : 0) || b[1].length - a[1].length)
      .slice(0, MAX_SNIPPET_FILES);

    await Promise.all(candidates.map(async ([uriKey, rows]) => {
      if (!current()) return;
      const openDoc = openDocs.get(uriKey);
      if (openDoc) {
        for (const row of rows) {
          const line = row.location.range.start.line;
          if (line < openDoc.lineCount) {
            const snippet = bounded(openDoc.lineAt(line).text.trim(), 120);
            if (snippet) row.snippet = snippet;
          }
        }
        return;
      }
      const uri = rows[0].location.uri;
      if (!canReadFile || uri.scheme === 'untitled' || !readableFrom(uri, origin)) return;
      try {
        const stat = await vscode.workspace.fs.stat(uri);
        if (!current() || !stat || stat.size > MAX_SNIPPET_BYTES) return;
        const raw = await vscode.workspace.fs.readFile(uri);
        if (!current() || !raw) return;
        const lines = Buffer.from(raw).toString('utf8').split(/\r?\n/);
        for (const row of rows) {
          const line = row.location.range.start.line;
          if (line < lines.length) {
            const snippet = bounded(lines[line].trim(), 120);
            if (snippet) row.snippet = snippet;
          }
        }
      } catch {
        // Ignore read failures on individual reference files.
      }
    }));
    return result;
  }

  const kinds = vscode.SymbolKind || {};
  const callable = new Set([kinds.Function, kinds.Method, kinds.Constructor, kinds.Operator].filter(Number.isInteger));
  const inheritable = new Set([kinds.Class, kinds.Struct, kinds.Interface].filter(Number.isInteger));

  function extractOccurrences(fromRanges, occUri) {
    if (!Array.isArray(fromRanges) || !fromRanges.length || !safeUri(occUri)) return undefined;
    const seen = new Set();
    const valid = [];
    for (const r of fromRanges) {
      if (!looksLikePosition(r?.start)) continue;
      const k = r.start.line + ':' + r.start.character;
      if (seen.has(k)) continue;
      seen.add(k);
      valid.push(r);
    }
    if (!valid.length) return undefined;
    valid.sort((a, b) => a.start.line - b.start.line || a.start.character - b.start.character);
    return valid.slice(0, MAX_OCCURRENCES).map(r => ({
      location: { uri: occUri, range: r, whole: r },
      line: r.start.line + 1
    }));
  }

  const callMeta = (key, parentUri) => x => {
    const count = Array.isArray(x?.fromRanges) ? x.fromRanges.length : 0;
    const occUri = key === 'incoming' ? x?.from?.uri : parentUri;
    const occurrences = extractOccurrences(x?.fromRanges, occUri);
    const out = {};
    if (count > 1) out.callCount = count;
    if (occurrences) out.occurrences = occurrences;
    return Object.keys(out).length ? out : undefined;
  };

  function rawLookupMap(values, pick) {
    const map = new Map();
    for (const v of (values || []).slice(0, MAX_SCAN)) {
      const raw = pick(v);
      const loc = locationOf(raw);
      if (!loc) continue;
      const k = locationKey(loc);
      if (!map.has(k)) map.set(k, raw);
    }
    return map;
  }

  async function attachDepth2(items, rawValues, pick, command, labelFn, metaFn, rootLocKey, rootName, origin, current) {
    if (!items.length || !current()) return;
    const byLoc = rawLookupMap(rawValues, pick);
    const targets = items.slice(0, MAX_DEPTH2_PARENTS).filter(item => item.navigable !== false);
    await Promise.all(targets.map(async item => {
      if (!current()) return;
      const parentLocKey = locationKey(item.location);
      const rawItem = byLoc.get(parentLocKey);
      if (!rawItem) return;
      const res = await query(command, rawItem);
      if (!current() || !res.values.length) return;
      const children = [];
      const seen = new Set();
      for (const entry of res.values.slice(0, MAX_SCAN)) {
        const picked = pick(entry);
        const loc = locationOf(picked);
        if (!loc) continue;
        const k = locationKey(loc);
        if (k === rootLocKey || k === parentLocKey || seen.has(k)) continue;
        const childName = bounded(labelFn(entry));
        if (rootName && childName === rootName) continue;
        seen.add(k);
        const extra = metaFn ? metaFn(entry, rawItem) : undefined;
        children.push({
          location: loc,
          name: childName,
          navigable: readableFrom(loc.uri, origin),
          path: safeLabel(loc),
          ...(extra || {})
        });
        if (children.length >= MAX_DEPTH2_CHILDREN) break;
      }
      if (children.length) item.children = children;
    }));
  }

  function mergeRelationGroups(lspGroups, idxGroups) {
    if (!idxGroups) return { groups: lspGroups, source: 'lsp' };
    let usedIndex = false;
    const merged = {};
    for (const key of GROUP_KEYS) {
      const lsp = lspGroups[key];
      const idx = idxGroups[key];
      if (lsp && lsp.items.length > 0) {
        if (idx && idx.items.length > 0) {
          if (key === 'incoming' || key === 'outgoing') {
            for (const item of lsp.items) {
              const match = idx.items.find(x => x.name === item.name && x.path === item.path);
              if (match) {
                if (!item.occurrences?.length && match.occurrences?.length) {
                  item.occurrences = match.occurrences;
                  if (!item.callCount && match.callCount) item.callCount = match.callCount;
                }
                if (!item.children?.length && match.children?.length) {
                  item.children = match.children;
                  usedIndex = true;
                }
              }
            }
          } else if (key === 'references') {
            const idxScopeChildren = new Map();
            for (const r of idx.items) {
              if (r.scopeChildren?.length && r.scope) {
                idxScopeChildren.set((r.path || '') + '::' + r.scope, r.scopeChildren);
              }
            }
            if (idxScopeChildren.size) {
              const assigned = new Set();
              for (const r of lsp.items) {
                const scopeId = (r.path || '') + '::' + r.scope;
                const assignKey = r.scopeKey || scopeId;
                if (r.scope && !assigned.has(assignKey) && idxScopeChildren.has(scopeId)) {
                  r.scopeChildren = idxScopeChildren.get(scopeId);
                  assigned.add(assignKey);
                  usedIndex = true;
                }
              }
            }
          }
        }
        merged[key] = lsp;
      } else if (idx && idx.items.length > 0) {
        merged[key] = idx;
        usedIndex = true;
      } else {
        merged[key] = lsp;
      }
    }
    return { groups: merged, source: usedIndex ? 'hybrid' : 'lsp' };
  }

  async function fastRelations(request, current = () => true) {
    const cached = relationsCache.get(cacheKey(request));
    if (cached) return { ...cached, cached: true };
    const idx = getIndexer();
    if (!idx || !current()) return null;
    const depth = request.depth === 2 ? 2 : 1;
    return idx.lookupRelations(request, depth);
  }

  async function relations(request, current = () => true, options = {}) {
    const depth = request.depth === 2 || options.depth === 2 ? 2 : 1;
    const [calls, types, references] = await Promise.all([
      pair('vscode.prepareCallHierarchy', 'vscode.provideIncomingCalls',
        'vscode.provideOutgoingCalls', request, current, callable),
      request.languageId === 'c' ? { name: '', multiple: false, rootItem: undefined, values: [1, 2].map(() => ({
        values: [], state: 'not-applicable'
      })) } : pair('vscode.prepareTypeHierarchy', 'vscode.provideSupertypes',
        'vscode.provideSubtypes', request, current, inheritable),
      query('vscode.executeReferenceProvider', request.uri, request.position)
    ]);
    const refGroup = group(references, x => x, () => '', request.uri);
    await Promise.all([
      referenceGroups(refGroup, current),
      attachReferenceSnippets(refGroup, request.uri, current)
    ]);
    const rootCallUri = calls.rootItem?.uri ?? request.uri;
    const incomingGroup = group(calls.values[0], x => x?.from, x => x?.from?.name, request.uri, callMeta('incoming', rootCallUri));
    const outgoingGroup = group(calls.values[1], x => x?.to, x => x?.to?.name, request.uri, callMeta('outgoing', rootCallUri));
    const supertypesGroup = group(types.values[0], x => x, x => x?.name, request.uri);
    const subtypesGroup = group(types.values[1], x => x, x => x?.name, request.uri);

    if (depth === 2 && current()) {
      const rootCallLoc = calls.rootItem && locationOf(calls.rootItem);
      const rootCallKey = rootCallLoc ? locationKey(rootCallLoc) : '';
      const rootTypeLoc = types.rootItem && locationOf(types.rootItem);
      const rootTypeKey = rootTypeLoc ? locationKey(rootTypeLoc) : '';
      await Promise.all([
        attachDepth2(incomingGroup.items, calls.values[0].values, x => x?.from,
          'vscode.provideIncomingCalls', x => x?.from?.name,
          x => callMeta('incoming', x?.from?.uri)(x), rootCallKey, calls.name || request.symbol, request.uri, current),
        attachDepth2(outgoingGroup.items, calls.values[1].values, x => x?.to,
          'vscode.provideOutgoingCalls', x => x?.to?.name,
          (x, rawParent) => callMeta('outgoing', rawParent?.uri)(x), rootCallKey, calls.name || request.symbol, request.uri, current),
        attachDepth2(supertypesGroup.items, types.values[0].values, x => x,
          'vscode.provideSupertypes', x => x?.name, null, rootTypeKey, types.name || request.symbol, request.uri, current),
        attachDepth2(subtypesGroup.items, types.values[1].values, x => x,
          'vscode.provideSubtypes', x => x?.name, null, rootTypeKey, types.name || request.symbol, request.uri, current)
      ]);
    }

    const lspGroups = {
      incoming: incomingGroup,
      outgoing: outgoingGroup,
      references: refGroup,
      supertypes: supertypesGroup,
      subtypes: subtypesGroup
    };
    const idx = getIndexer();
    const idxResult = idx && current() ? idx.lookupRelations(request, depth) : null;
    const { groups, source } = mergeRelationGroups(lspGroups, idxResult?.groups);
    const result = {
      name: calls.name || types.name || request.symbol,
      multiple: calls.multiple || types.multiple,
      depth,
      source,
      groups
    };
    const transient = Object.values(groups).some(g => g?.state === 'busy' || g?.state === 'timeout');
    if (current() && !transient) {
      relationsCache.set(cacheKey(request), result);
    }
    return result;
  }

  return { context, relations, fastContext, fastRelations, expandPreview, invalidateCache };
}

module.exports = {
  createModel, createQueryRunner, locationOf, looksLikePosition, safeUri, normalizeUriKey,
  readableFrom, isSelectedSymbol, isDeclarationPreview, computeBlockCommentState,
  GROUP_KEYS, EXPAND_STEP, MAX_EXPANDED_PREVIEW_LINES
};
