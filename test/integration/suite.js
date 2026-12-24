'use strict';

// Runs inside the VS Code extension host. Plain async checks, so no test framework is needed.
const assert = require('node:assert/strict');
const vscode = require('vscode');

async function waitFor(check, message, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(message);
}

async function open(name) {
  const uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, name);
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document, { preview: false });
  return document;
}

async function run() {
  const checks = [];
  const check = (name, fn) => checks.push({ name, fn });
  let api;

  check('extension activates and returns its API', async () => {
    const extension = vscode.extensions.getExtension('philosolog.veil');
    assert.ok(extension, 'philosolog.veil is not installed in the test host');
    api = await extension.activate();
    assert.ok(extension.isActive);
    assert.equal(typeof api.hiddenCount, 'function');
  });

  check('workspace trust matches the run (trusted or Restricted Mode)', async () => {
    const expected = process.env.VEIL_EXPECT_TRUSTED;
    assert.ok(expected === '0' || expected === '1', 'VEIL_EXPECT_TRUSTED is not set by runTest.js');
    assert.equal(vscode.workspace.isTrusted, expected === '1');
  });

  check('commands are registered', async () => {
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes('veil.toggle'));
    assert.ok(commands.includes('veil.rescan'));
  });

  check('included .env file masks matching keys without editing the file', async () => {
    const document = await open('.env');
    const before = document.getText();
    assert.ok(api.isProtected(document));
    await waitFor(() => api.hiddenCount(document.uri) === 2, `expected 2 hidden values, got ${api.hiddenCount(document.uri)}`);
    assert.equal(document.getText(), before);
    assert.equal(document.isDirty, false);
  });

  check('an untrusted folder cannot turn hover reveal on', async () => {
    const config = vscode.workspace.getConfiguration('veil');
    assert.equal(config.get('hover.reveal'), vscode.workspace.isTrusted);
  });

  check('typed, pasted and undone values are masked', async () => {
    const document = await open('.env');
    const editor = vscode.window.activeTextEditor;
    const before = document.getText();
    try {
      await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'NEW_KEY="line1\nline2"\n'));
      assert.ok(document.getText().includes('line2'));
      await waitFor(() => api.hiddenCount(document.uri) === 4, `expected 4 hidden values, got ${api.hiddenCount(document.uri)}`);
      // Undo goes to whatever has the focus, which another window or view may have taken.
      await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
      await vscode.commands.executeCommand('undo');
      await waitFor(() => document.getText() === before, 'undo did not restore the text');
      await waitFor(() => api.hiddenCount(document.uri) === 2, 'undo changed the hidden count');
    } finally {
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
  });

  check('both sides of a diff are masked', async () => {
    const right = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, '.env');
    const left = right.with({ scheme: 'veil-test' });
    const provider = vscode.workspace.registerTextDocumentContentProvider('veil-test', {
      provideTextDocumentContent: () => 'API_KEY=old-secret\r\nPORT=1\r\n'
    });
    try {
      await vscode.commands.executeCommand('vscode.diff', left, right);
      await waitFor(() => api.hiddenCount(left) === 1, 'the old version of the file is not masked');
      await waitFor(() => api.hiddenCount(right) === 2, 'the file is not masked in the diff');
    } finally {
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      provider.dispose();
    }
  });

  check('excluded file stays visible, unless an untrusted folder excludes it', async () => {
    const document = await open('.env.example');
    const hidden = vscode.workspace.isTrusted ? 0 : 1;
    assert.equal(api.isProtected(document), hidden === 1);
    await waitFor(() => api.hiddenCount(document.uri) === hidden, `expected ${hidden} hidden values`);
  });

  check('file outside the include list stays visible', async () => {
    const document = await open('app.js');
    assert.equal(api.isProtected(document), false);
    await waitFor(() => api.hiddenCount(document.uri) === 0, 'out-of-scope file has hidden values');
  });

  check('toggle command turns masking off and back on', async () => {
    const document = await open('.env');
    await waitFor(() => api.hiddenCount(document.uri) === 2, 'masking not applied before toggle');
    await vscode.commands.executeCommand('veil.toggle');
    await waitFor(() => api.hiddenCount(document.uri) === 0, 'toggle did not clear masking');
    await vscode.commands.executeCommand('veil.toggle');
    await waitFor(() => api.hiddenCount(document.uri) === 2, 'toggle did not restore masking');
  });

  check('rescan command runs', async () => {
    await vscode.commands.executeCommand('veil.rescan');
    const document = vscode.window.activeTextEditor.document;
    await waitFor(() => api.hiddenCount(document.uri) === 2, 'rescan changed the hidden count');
  });

  let failed = 0;
  for (const { name, fn } of checks) {
    try {
      await fn();
      console.log(`  ok - ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`  not ok - ${name}\n    ${error.message}`);
    }
  }
  console.log(`${checks.length - failed}/${checks.length} integration checks passed`);
  if (failed > 0) {
    throw new Error(`${failed} integration check(s) failed`);
  }
}

module.exports = { run };
