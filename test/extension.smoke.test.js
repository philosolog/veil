'use strict';

// Headless smoke test: loads src/extension.js against a minimal stand-in for the `vscode` module,
// so activation, commands, scope and click-to-reveal can be checked without downloading VS Code.
// test/integration/ runs the same kind of checks inside a real VS Code (`npm run test:integration`).
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

function emitter() {
  const listeners = [];
  const event = (listener) => {
    listeners.push(listener);
    return { dispose() {} };
  };
  event.fire = (value) => listeners.forEach((listener) => listener(value));
  return event;
}

function fakeDocument(relativePath, text) {
  const lineStarts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') {
      lineStarts.push(index + 1);
    }
  }
  const fsPath = `/workspace/${relativePath}`;
  return {
    uri: { scheme: 'file', path: fsPath, fsPath, toString: () => `file://${fsPath}` },
    fileName: fsPath,
    relativePath,
    getText: (range) => (range ? text.slice(range.startOffset, range.endOffset) : text),
    positionAt(offset) {
      let line = 0;
      while (line + 1 < lineStarts.length && lineStarts[line + 1] <= offset) {
        line += 1;
      }
      return { line, character: offset - lineStarts[line], offset };
    },
    offsetAt: (position) => lineStarts[position.line] + position.character
  };
}

function fakeVscode(settings) {
  const events = {
    activeEditor: emitter(),
    selection: emitter(),
    visibleEditors: emitter(),
    documentChange: emitter(),
    documentClose: emitter(),
    configuration: emitter()
  };
  const commands = new Map();
  const vscode = {
    events,
    commands: { registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; } },
    registered: commands,
    StatusBarAlignment: { Left: 1, Right: 2 },
    TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2, Command: 3 },
    Range: class { constructor(start, end) { this.start = start; this.end = end; this.startOffset = start.offset; this.endOffset = end.offset; } },
    ThemeColor: class { constructor(id) { this.id = id; } },
    MarkdownString: class { constructor(value) { this.value = value; } },
    workspace: {
      getConfiguration: () => ({ get: (key, fallback) => (key in settings ? settings[key] : fallback) }),
      getWorkspaceFolder: () => ({ uri: { path: '/workspace' } }),
      asRelativePath: (uri) => uri.path.replace('/workspace/', ''),
      onDidChangeTextDocument: events.documentChange,
      onDidCloseTextDocument: events.documentClose,
      onDidChangeConfiguration: events.configuration
    },
    window: {
      visibleTextEditors: [],
      activeTextEditor: undefined,
      createStatusBarItem: () => ({ show() { this.visible = true; }, hide() { this.visible = false; }, dispose() {} }),
      createTextEditorDecorationType: () => ({ dispose() {} }),
      onDidChangeActiveTextEditor: events.activeEditor,
      onDidChangeTextEditorSelection: events.selection,
      onDidChangeVisibleTextEditors: events.visibleEditors
    }
  };
  return vscode;
}

function fakeEditor(document) {
  return {
    document,
    hidden: [],
    setDecorations(_type, decorations) {
      this.hidden = decorations.map((decoration) => document.getText(decoration.range));
    }
  };
}

function loadExtension(vscode) {
  const extensionPath = path.join(__dirname, '..', 'src', 'extension.js');
  delete require.cache[extensionPath];
  const originalLoad = Module._load;
  Module._load = function load(request, ...rest) {
    return request === 'vscode' ? vscode : originalLoad.call(this, request, ...rest);
  };
  try {
    return require(extensionPath);
  } finally {
    Module._load = originalLoad;
  }
}

function setup() {
  const vscode = fakeVscode({
    'files.include': ['**/.env'],
    'keys.include': ['*KEY*', '*PASSWORD*']
  });
  const env = fakeEditor(fakeDocument('.env', 'API_KEY=alpha\nPORT=3000\nDB_PASSWORD="beta"\n'));
  const app = fakeEditor(fakeDocument('src/app.js', 'const API_KEY = "gamma";\n'));
  vscode.window.visibleTextEditors = [env, app];
  vscode.window.activeTextEditor = env;
  const extension = loadExtension(vscode);
  const context = { subscriptions: [] };
  const api = extension.activate(context);
  return { vscode, extension, context, api, env, app };
}

test('activates, registers commands and masks only included files', () => {
  const { vscode, extension, api, env, app } = setup();
  assert.ok(vscode.registered.has('veil.toggle'));
  assert.ok(vscode.registered.has('veil.rescan'));
  assert.deepEqual(env.hidden, ['alpha', 'beta']);
  assert.deepEqual(app.hidden, []);
  assert.equal(api.hiddenCount(env.document.uri), 2);
  assert.equal(api.isProtected(app.document), false);
  extension.deactivate();
});

test('toggle clears and restores masking', () => {
  const { vscode, extension, env } = setup();
  vscode.registered.get('veil.toggle')();
  assert.deepEqual(env.hidden, []);
  vscode.registered.get('veil.toggle')();
  assert.deepEqual(env.hidden, ['alpha', 'beta']);
  extension.deactivate();
});

test('a mouse click reveals one line, keyboard movement never does', () => {
  const { vscode, extension, env } = setup();
  const select = (offset, kind) => vscode.events.selection.fire({
    textEditor: env,
    kind,
    selections: [{ active: env.document.positionAt(offset) }]
  });

  select(10, vscode.TextEditorSelectionChangeKind.Keyboard);
  assert.deepEqual(env.hidden, ['alpha', 'beta']);

  select(10, vscode.TextEditorSelectionChangeKind.Mouse);
  assert.deepEqual(env.hidden, ['beta']);

  select(16, vscode.TextEditorSelectionChangeKind.Keyboard);
  assert.deepEqual(env.hidden, ['alpha', 'beta']);
  extension.deactivate();
});

test('closing a document forgets its masking state', () => {
  const { vscode, extension, api, env } = setup();
  assert.equal(api.hiddenCount(env.document.uri), 2);
  vscode.events.documentClose.fire(env.document);
  assert.equal(api.hiddenCount(env.document.uri), 0);
  extension.deactivate();
});
