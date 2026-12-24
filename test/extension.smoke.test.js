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

function fakeDocument(relativePath, text, scheme = 'file') {
  const lineStarts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') {
      lineStarts.push(index + 1);
    }
  }
  const fsPath = `/workspace/${relativePath}`;
  return {
    uri: { scheme, path: fsPath, fsPath, toString: () => `${scheme}://${fsPath}` },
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
    MarkdownString: class { appendCodeblock(value) { this.value = value; return this; } },
    Uri: { file: (fsPath) => ({ scheme: 'file', path: fsPath, fsPath }) },
    decorationTypes: 0,
    workspace: {
      isTrusted: true,
      getConfiguration: (_section, uri) => {
        vscode.configuredFor = uri || vscode.configuredFor;
        return {
          get: (key, fallback) => (key in settings ? settings[key] : fallback),
          inspect: (key) => settings.inspect?.[key]
        };
      },
      onDidGrantWorkspaceTrust: emitter(),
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
      createTextEditorDecorationType: () => { vscode.decorationTypes += 1; return { dispose() {} }; },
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

function setup(settings = {}, trusted = true) {
  const vscode = fakeVscode({
    'files.include': ['**/.env'],
    'keys.include': ['*KEY*', '*PASSWORD*'],
    ...settings
  });
  vscode.workspace.isTrusted = trusted;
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

test('a changed document is masked again without a delay', () => {
  const { vscode, extension, env } = setup();
  env.document = fakeDocument('.env', 'API_KEY=alpha2\n');
  env.setDecorations = (_type, decorations) => {
    env.hidden = decorations.map((decoration) => env.document.getText(decoration.range));
  };
  vscode.events.documentChange.fire({ document: env.document, contentChanges: [] });
  assert.deepEqual(env.hidden, ['alpha2']);
  extension.deactivate();
});

test('removing a revealed line does not reveal the line that takes its place', () => {
  const { vscode, extension, env } = setup();
  vscode.events.selection.fire({
    textEditor: env,
    kind: vscode.TextEditorSelectionChangeKind.Mouse,
    selections: [{ active: env.document.positionAt(10) }]
  });
  assert.deepEqual(env.hidden, ['beta']);
  vscode.events.documentChange.fire({
    document: env.document,
    contentChanges: [{ range: { start: { line: 0 }, end: { line: 1 } }, text: '' }]
  });
  assert.deepEqual(env.hidden, ['alpha', 'beta']);
  extension.deactivate();
});

test('toggling or changing settings ends a reveal', () => {
  const { vscode, extension, env } = setup();
  const click = () => vscode.events.selection.fire({
    textEditor: env,
    kind: vscode.TextEditorSelectionChangeKind.Mouse,
    selections: [{ active: env.document.positionAt(10) }]
  });
  click();
  assert.deepEqual(env.hidden, ['beta']);
  vscode.registered.get('veil.toggle')();
  vscode.registered.get('veil.toggle')();
  assert.deepEqual(env.hidden, ['alpha', 'beta']);
  click();
  assert.deepEqual(env.hidden, ['beta']);
  vscode.events.configuration.fire({ affectsConfiguration: () => true });
  assert.deepEqual(env.hidden, ['alpha', 'beta']);
  extension.deactivate();
});

test('switching editors keeps the decoration type, so masks are never dropped', () => {
  const { vscode, extension, app } = setup();
  vscode.events.activeEditor.fire(app);
  vscode.events.visibleEditors.fire([app]);
  vscode.registered.get('veil.rescan')();
  assert.equal(vscode.decorationTypes, 1);
  extension.deactivate();
});

test('the other side of a diff and unsaved files are masked too', () => {
  const { vscode, extension } = setup();
  const text = 'API_KEY=alpha\n';
  const git = fakeEditor(fakeDocument('.env.git', text, 'git'));
  git.document.uri.query = JSON.stringify({ path: '/workspace/.env', ref: '~' });
  const untitled = fakeEditor(fakeDocument('.env', text, 'untitled'));
  const other = fakeEditor(fakeDocument('app.js', text, 'git'));
  other.document.uri.query = 'not json';
  vscode.window.visibleTextEditors = [git, untitled, other];
  vscode.registered.get('veil.rescan')();
  assert.deepEqual([git.hidden, untitled.hidden, other.hidden], [['alpha'], ['alpha'], []]);
  extension.deactivate();
});

test('settings of the wrong type do not stop masking', () => {
  const { extension, env } = setup({
    enabled: null, 'files.exclude': null, 'keys.exclude': 5, 'files.include': '**/.env', 'mask.text': { toString: 1 }
  });
  assert.deepEqual(env.hidden, ['alpha', 'beta']);
  extension.deactivate();
});

test('an untrusted folder can add patterns but not remove the user\'s', () => {
  const { extension, env } = setup({
    'files.include': [],
    'keys.include': ['PORT'],
    inspect: {
      'files.include': { defaultValue: [], globalValue: ['**/.env'], workspaceValue: [] },
      'keys.include': { defaultValue: ['*KEY*', '*PASSWORD*'], workspaceValue: ['PORT'] }
    }
  }, false);
  assert.deepEqual(env.hidden, ['alpha', '3000', 'beta']);
  extension.deactivate();
});

test('settings are read for the document, so each folder of a multi-root workspace has its own', () => {
  const { vscode, extension, api, app } = setup();
  api.isProtected(app.document);
  assert.equal(vscode.configuredFor, app.document.uri);
  extension.deactivate();
});
