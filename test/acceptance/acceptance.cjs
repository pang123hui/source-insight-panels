'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function run() {
  const location = process.env.SI_ACCEPTANCE_RUN;
  const report = path.join(location, 'semantic.json');
  const records = [];
  const notes = [];
  function output(value) { fs.writeFileSync(report, JSON.stringify({ version: vscode.version, records, notes, ...value }, null, 2)); }
  try {
    const product = vscode.extensions.getExtension('alex-pang.source-insight-panels');
    const clangd = vscode.extensions.getExtension('llvm-vs-code-extensions.vscode-clangd');
    assert(product && clangd, 'Both verified VSIX packages must be present in the isolated host');
    assert(product.extensionPath.toLowerCase().startsWith(path.join(location, 'extensions').toLowerCase()));
    assert.equal(product.packageJSON.version, require('../../package.json').version);
    assert.equal(clangd.packageJSON.version, '0.6.0');
    const { createModel, locationOf } = require(path.join(product.extensionPath, 'src', 'model.js'));
    const { caretRequest } = require(path.join(product.extensionPath, 'src', 'extension.js'));
    const fixture = vscode.Uri.file(path.join(__dirname, 'fixture'));
    const opened = new Map();
    for (const n of ['embedded.c', 'analysis.cpp', 'analysis.hpp', 'same_a.c', 'same_b.c']) {
      opened.set(n, await vscode.workspace.openTextDocument(vscode.Uri.joinPath(fixture, n)));
    }

    function tokenPosition(file, marker, offset) {
      const d = opened.get(file), at = d.getText().indexOf(marker);
      assert(at >= 0, 'Missing fixture token: ' + marker);
      return d.positionAt(at + offset);
    }
    async function select(file, marker, offset) {
      const d = opened.get(file);
      const p = tokenPosition(file, marker, offset);
      const editor = await vscode.window.showTextDocument(d, { preview: false, preserveFocus: false });
      editor.selection = new vscode.Selection(p, p);
      editor.revealRange(new vscode.Range(p, p));
      const request = caretRequest(editor);
      assert.ok(request, file + ' ' + marker);
      return { editor, request };
    }
    async function expect(check, attempt) {
      let last;
      for (let i = 0; i < 6; i += 1) {
        try { const value = await attempt(); records.push(check); output({ pending: true }); return value; }
        catch (e) { last = e; await wait(700); }
      }
      throw last;
    }
    async function phase(name) {
      if (process.env.SI_ACCEPTANCE_UI !== '1') return;
      const ack = path.join(location, name + '.ack.json');
      fs.writeFileSync(path.join(location, 'phase.json'), JSON.stringify({ name }));
      for (let i = 0; i < 350; i += 1) {
        if (fs.existsSync(ack)) {
          const result = JSON.parse(fs.readFileSync(ack, 'utf8'));
          if (!result.ok) throw Error(result.error);
          notes.push(result);
          output({ pending: true });
          return;
        }
        await wait(100);
      }
      throw Error('Timed out waiting for independent UI check: ' + name);
    }
    const checkPreview = (data, kind, file, word) => {
      const hit = data.items.find(x => x.kinds.includes(kind) && x.location.uri.path.endsWith('/' + file));
      assert.ok(hit, 'Missing ' + kind + ' preview in ' + file);
      assert(hit.lines?.some(row => row.highlight &&
        row.text.slice(row.highlight[0], row.highlight[1]) === word), 'Missing exact selected token in preview');
      return hit;
    };
    await product.activate();
    await clangd.activate();
    const model = createModel(vscode);

    const cal = await select('analysis.cpp', 'calibrate(sensor.sample()', 4);
    await vscode.commands.executeCommand('sourceInsightPanels.open');
    assert.equal(vscode.window.activeTextEditor.document.uri.toString(), cal.editor.document.uri.toString());
    records.push('Installed VSIX activation opens a contributed Panel, not an editor tab');
    output({ pending: true });
    await expect('Real clangd function definition + header declaration with symbol highlight', async () => {
      const r = await model.context(cal.request);
      checkPreview(r, 'definition', 'analysis.cpp', 'calibrate');
      checkPreview(r, 'declaration', 'analysis.hpp', 'calibrate');
    });
    await expect('Real clangd caller capture and callee normalize', async () => {
      const r = await model.relations(cal.request);
      assert(r.groups.incoming.items.some(row => row.name === 'capture'));
      assert(r.groups.outgoing.items.some(row => row.name === 'normalize'));
    });
    const gv = await select('embedded.c', 'return g_scale', 9);
    await expect('Real clangd global variable definition', async () => {
      checkPreview(await model.context(gv.request), 'definition', 'embedded.c', 'g_scale');
    });
    const macro = await select('embedded.c', 'SCALE_RAW(sensor', 2);
    await expect('Real clangd C macro definition', async () => {
      assert(checkPreview(await model.context(macro.request), 'definition', 'embedded.c', 'SCALE_RAW')
        .lines.some(row => row.text.includes('#define SCALE_RAW')));
    });
    const member = await select('embedded.c', 'sensor->level +=', 9);
    const memberDefinition = await expect('Real C member definition and exact references grouped in measure and publish', async () => {
      const hit = checkPreview(await model.context(member.request), 'definition', 'embedded.c', 'level');
      const r = await model.relations(member.request);
      assert(r.groups.references.items.filter(row => row.scope === 'measure').length === 2);
      assert(r.groups.references.items.filter(row => row.scope === 'publish').length === 1);
      assert.equal(r.groups.supertypes.state, 'not-applicable');
      assert.equal(r.groups.incoming.items.length, 0, 'A C field is not a called function');
      assert.equal(r.groups.outgoing.items.length, 0, 'A C field does not call functions');
      return hit.location.range.start;
    });
    // Explicit refresh after cold indexing so the rendered Panel gets the same stable data.
    await vscode.commands.executeCommand('sourceInsightPanels.view.focus');
    await phase('member');
    if (process.env.SI_ACCEPTANCE_UI === '1') {
      await expect('Webview jump changes the native editor selection to the exact definition', async () => {
        const e = vscode.window.activeTextEditor;
        assert.equal(e.document.uri.toString(), member.editor.document.uri.toString());
        assert.equal(e.selection.start.line, memberDefinition.line);
        assert.equal(e.selection.start.character, memberDefinition.character);
      });
    }
    for (const [file, signature] of [['same_a.c', 'return 111'], ['same_b.c', 'return -222']]) {
      const s = await select(file, 'return same_helper(', 10);
      await expect('Real definition agrees with F12 provider for ' + file, async () => {
        const direct = (await vscode.commands.executeCommand('vscode.executeDefinitionProvider', s.request.uri, s.request.position))
          .map(locationOf).filter(Boolean);
        assert(direct.length && direct.every(l => l.uri.toString() === s.request.uri.toString()));
        const result = await model.context(s.request);
        assert(result.items.length && result.items.every(r => r.location.uri.toString() === s.request.uri.toString()));
        assert(result.items.some(r => r.lines.some(l => l.text.includes(signature))));
      });
    }
    await select('same_a.c', 'return same_helper(', 10);
    await select('same_b.c', 'return same_helper(', 10);
    await phase('same-name');

    const type = await select('analysis.hpp', 'SensorDevice : Device', 3);
    await expect('Real C++ class hierarchy: Device base and AdvancedSensor derived', async () => {
      const r = await model.relations(type.request);
      assert(r.groups.supertypes.items.some(row => row.name === 'Device'));
      assert(r.groups.subtypes.items.some(row => row.name === 'AdvancedSensor'));
    });
    await phase('type');
    fs.writeFileSync(path.join(location, 'phase.json'), JSON.stringify({ name: 'done' }));
    output({ ok: true, packagedPath: product.extensionPath });
  } catch (error) {
    output({ ok: false, error: String(error.stack || error) });
    throw error;
  }
}
module.exports = { run };
