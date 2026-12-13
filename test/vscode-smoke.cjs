'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { createModel } = require('../src/model');
const { caretRequest, toVsCodeRange } = require('../src/extension');

async function run() {
  const checks = [];
  const disposables = [];
  const add = name => checks.push(name);
  const output = process.env.SI_SMOKE_OUTPUT;
  const real = process.env.SI_SMOKE_REAL_PROVIDER === '1';
  const fixture = vscode.Uri.file(path.join(__dirname, 'fixture'));
  const open = name => vscode.workspace.openTextDocument(vscode.Uri.joinPath(fixture, name));
  const [cpp, header, c] = await Promise.all([open('analysis.cpp'), open('analysis.hpp'), open('embedded.c')]);
  const locate = (doc, text, delta) => doc.positionAt(doc.getText().indexOf(text) + delta);
  const tokenRange = (doc, name, prefix = '') => {
    const start = locate(doc, prefix + name, prefix.length);
    const end = start.translate(0, name.length);
    return new vscode.Range(start, end);
  };
  const makeItem = (Type, doc, name, prefix, kind) => {
    const select = tokenRange(doc, name, prefix);
    const start = new vscode.Position(select.start.line, 0);
    const end = doc.lineAt(Math.min(doc.lineCount - 1, start.line + 2)).range.end;
    return new Type(kind, name, '', doc.uri, new vscode.Range(start, end), select);
  };
  const call = (doc, name, prefix) => makeItem(vscode.CallHierarchyItem, doc, name, prefix, vscode.SymbolKind.Function);
  const type = (doc, name, prefix) => makeItem(vscode.TypeHierarchyItem, doc, name, prefix, vscode.SymbolKind.Struct);
  const request = async (doc, marker, offset = 0) => {
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    const p = locate(doc, marker, offset);
    editor.selection = new vscode.Selection(p, p);
    const r = caretRequest(editor);
    assert.ok(r, 'Fixture selection must resolve: ' + marker);
    return r;
  };

  try {
    const extension = vscode.extensions.getExtension('alex-pang.source-insight-panels');
    assert.ok(extension, 'Test is not running with this development extension');
    await extension.activate();
    assert((await vscode.commands.getCommands()).includes('sourceInsightPanels.open'));
    const current = await request(cpp, 'calibrate(sensor.sample()', 3);
    await vscode.commands.executeCommand('sourceInsightPanels.open');
    assert.equal(vscode.window.activeTextEditor.document.uri.toString(), cpp.uri.toString());
    add('Extension activated and its registered Panel open command kept the source editor');

    if (!real) {
      const selector = ['c', 'cpp'].map(language => ({ scheme: 'file', language, pattern: '**/fixture/*' }));
      disposables.push(vscode.languages.registerDefinitionProvider(selector, {
        provideDefinition(doc, p) {
          const r = doc.getWordRangeAtPosition(p);
          const word = r && doc.getText(r);
          if (word === 'calibrate') {
            const hit = tokenRange(cpp, 'calibrate', 'int ');
            return [{ targetUri: cpp.uri, targetSelectionRange: hit,
              targetRange: new vscode.Range(hit.start, cpp.lineAt(hit.start.line + 2).range.end) }];
          }
          if (word === 'SCALE_RAW') return new vscode.Location(c.uri, tokenRange(c, 'SCALE_RAW', '#define '));
          if (word === 'level') return new vscode.Location(c.uri, tokenRange(c, 'level', 'int '));
        }
      }));
      disposables.push(vscode.languages.registerDeclarationProvider(selector, {
        provideDeclaration(doc, p) {
          const r = doc.getWordRangeAtPosition(p);
          if (r && doc.getText(r) === 'calibrate') {
            return new vscode.Location(header.uri, tokenRange(header, 'calibrate', 'int '));
          }
        }
      }));
      const memberHits = ['sensor->level)', 'sensor->level;', 'sensor->level +='].map(
        marker => new vscode.Location(c.uri, locate(c, marker, 8)));
      disposables.push(vscode.languages.registerReferenceProvider(selector, { provideReferences: () => memberHits }));
      disposables.push(vscode.languages.registerDocumentSymbolProvider(selector, { provideDocumentSymbols(doc) {
        if (doc !== c) return [];
        return ['measure', 'publish'].map(name => {
          const item = call(c, name, 'int ');
          return new vscode.DocumentSymbol(name, '', item.kind, item.range, item.selectionRange);
        });
      } }));
      disposables.push(vscode.languages.registerCallHierarchyProvider(selector, {
        prepareCallHierarchy: doc => doc === cpp ? call(cpp, 'calibrate', 'int ') : undefined,
        provideCallHierarchyIncomingCalls: item => [new vscode.CallHierarchyIncomingCall(
          call(cpp, 'capture', 'int '), [tokenRange(cpp, 'calibrate', 'return ')])],
        provideCallHierarchyOutgoingCalls: item => [new vscode.CallHierarchyOutgoingCall(
          call(cpp, 'sample', 'int Device::'), [tokenRange(cpp, 'VIRTUAL_SCALE', 'return ')])]
      }));
      disposables.push(vscode.languages.registerTypeHierarchyProvider(selector, {
        prepareTypeHierarchy: doc => doc === header ? type(header, 'SensorDevice', 'struct ') : undefined,
        provideTypeHierarchySupertypes: () => [type(header, 'Device', 'struct ')],
        provideTypeHierarchySubtypes: () => []
      }));
    } else {
      const cppTools = vscode.extensions.getExtension('ms-vscode.cpptools');
      assert(cppTools, 'Existing Microsoft C/C++ must be supplied in the isolated profile');
      await cppTools.activate();
      add('Isolated Microsoft C/C++ provider version ' + cppTools.packageJSON.version);
    }
    const model = createModel(vscode, { timeout: 4500 });
    let context;
    for (let i = 0; i < (real ? 4 : 1); ++i) {
      context = await model.context(current);
      if (context.items.length) break;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    assert(context.items.some(row => row.kinds.includes('definition') && row.location.uri.path.endsWith('/analysis.cpp')));
    if (!real) assert(context.items.some(row => row.kinds.includes('declaration') && row.location.uri.path.endsWith('/analysis.hpp')));
    assert(context.items.some(row => row.lines?.some(line => line.text.includes('int calibrate(int raw)') && line.highlight)));
    add('Actual VS Code definition command returned source and an exact highlighted token');

    const callResult = await model.relations(current);
    if (!real) {
      assert.equal(callResult.groups.incoming.items[0]?.name, 'capture');
      assert.equal(callResult.groups.outgoing.items[0]?.name, 'sample');
    }
    add('Actual VS Code hierarchy API results: call ' + JSON.stringify(Object.fromEntries(
      ['incoming', 'outgoing'].map(k => [k, { state: callResult.groups[k].state, count: callResult.groups[k].items.length }]))));

    const macro = await model.context(await request(c, 'SCALE_RAW(sensor->level)', 2));
    assert(macro.items.some(row => row.lines?.some(line => line.text.includes('#define SCALE_RAW'))));
    add('Actual VS Code definition command resolved C macro');
    const member = await model.relations(await request(c, 'sensor->level +=', 9));
    assert(member.groups.references.items.some(row => row.location.uri.toString() === c.uri.toString()));
    if (!real) {
      const scopes = member.groups.references.items.map(row => row.scope);
      assert.equal(scopes.filter(s => s === 'measure').length, 2);
      assert.equal(scopes.filter(s => s === 'publish').length, 1);
    }
    assert.equal(member.groups.supertypes.state, 'not-applicable');
    add('C member references: ' + member.groups.references.items.length + '; no fictional inheritance');
    const types = await model.relations(await request(header, 'SensorDevice : Device', 3));
    if (!real) assert.equal(types.groups.supertypes.items[0]?.name, 'Device');
    add('C++ hierarchy returned ' + types.groups.supertypes.items.length + ' base and ' + types.groups.subtypes.items.length + ' derived items');
    const validated = c.validateRange(toVsCodeRange(vscode, { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } }));
    assert(validated instanceof vscode.Range);
    add('Plain index range converted to real vscode.Range for validateRange');
    if (output) fs.writeFileSync(output, JSON.stringify({ ok: true, checks, version: vscode.version, real }, null, 2));
  } catch (e) {
    if (output) fs.writeFileSync(output, JSON.stringify({ ok: false, checks, error: String(e.stack || e), version: vscode.version, real }, null, 2));
    throw e;
  } finally { vscode.Disposable.from(...disposables).dispose(); }
}
module.exports = { run };
