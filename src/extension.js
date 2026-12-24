'use strict';

const vscode = require('vscode');
const { findSecretRanges, isFileIncluded, nextRevealedLines } = require('./core');

let decorationType;
let statusBar;
let sessionEnabled = true;
let revealed;
// Number of values currently masked per document URI, exposed to the integration tests.
const hiddenCounts = new Map();

function revealedLinesFor(editor) {
  return revealed && revealed.editor === editor ? revealed.lines : new Set();
}

// A setting of the wrong type must not stop masking with an exception.
function patternList(value) {
  return (Array.isArray(value) ? value : [value]).filter((pattern) => typeof pattern === 'string');
}

// An untrusted folder may add patterns to the user's, but not replace them: an empty list would
// switch masking off. The other settings that weaken masking are restricted in package.json.
function includePatterns(config, name) {
  if (vscode.workspace.isTrusted) {
    return patternList(config.get(name, []));
  }
  const { defaultValue, globalValue, workspaceValue, workspaceFolderValue } = config.inspect(name) || {};
  return [globalValue ?? defaultValue, workspaceValue, workspaceFolderValue].flatMap(patternList);
}

function configuration(document) {
  const config = vscode.workspace.getConfiguration('veil', fileUri(document));
  const maskText = config.get('mask.text');
  return {
    enabled: config.get('enabled', true) !== false,
    includeFiles: includePatterns(config, 'files.include'),
    excludeFiles: patternList(config.get('files.exclude', [])),
    includeKeys: includePatterns(config, 'keys.include'),
    excludeKeys: patternList(config.get('keys.exclude', [])),
    maskText: typeof maskText === 'string' ? maskText : '••••••••',
    hoverReveal: config.get('hover.reveal', false) === true,
    showStatusBar: vscode.workspace.getConfiguration('veil').get('statusBar.show', true)
  };
}

// The file a document shows. Diff editors and unsaved files use other schemes with the same path.
function fileUri(document) {
  const { uri } = document;
  if (uri.scheme === 'file') {
    return uri;
  }
  let { path } = uri;
  if (uri.scheme === 'git') {
    try {
      // The Git extension may append .git to the path; the query has the real one.
      return vscode.Uri.file(JSON.parse(uri.query).path);
    } catch {
      path = path.replace(/\.git$/, '');
    }
  }
  return vscode.Uri.file(path);
}

function relativePath(document) {
  const uri = fileUri(document);
  if (vscode.workspace.getWorkspaceFolder(uri)) {
    return vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/');
  }
  return uri.path.split('/').pop() || document.fileName;
}

function documentIsProtected(document, config) {
  return config.enabled
    && sessionEnabled
    && isFileIncluded(relativePath(document), config.includeFiles, config.excludeFiles);
}

// Created once: replacing the type would show every value until the new decorations are applied.
function createDecoration() {
  decorationType = vscode.window.createTextEditorDecorationType({
    letterSpacing: '-1000em',
    color: 'transparent',
    opacity: '0',
    cursor: 'default',
    textDecoration: 'none'
  });
}

function updateStatus(editor, protectedFile, count, config) {
  if (!statusBar) {
    return;
  }
  if (!editor || !config.showStatusBar) {
    statusBar.hide();
    return;
  }

  statusBar.command = 'veil.toggle';
  if (!config.enabled || !sessionEnabled) {
    statusBar.text = '$(eye) Veil: Off';
    statusBar.tooltip = 'Veil masking is disabled for this session.';
  } else if (protectedFile) {
    statusBar.text = `$(shield) Veil: ${count} hidden`;
    statusBar.tooltip = 'This file matches veil.files.include. Click to toggle masking.';
  } else {
    statusBar.text = '$(eye) Veil: Outside scope';
    statusBar.tooltip = 'This file does not match veil.files.include. Veil made no decorations.';
  }
  statusBar.show();
}

function secretsIn(document, config) {
  return findSecretRanges(document.getText(), config.includeKeys, config.excludeKeys, relativePath(document));
}

function updateEditor(editor) {
  if (!editor || !decorationType) {
    return;
  }

  const config = configuration(editor.document);
  const protectedFile = documentIsProtected(editor.document, config);
  if (!protectedFile) {
    editor.setDecorations(decorationType, []);
    hiddenCounts.set(editor.document.uri.toString(), 0);
    if (editor === vscode.window.activeTextEditor) {
      updateStatus(editor, false, 0, config);
    }
    return;
  }

  const secrets = secretsIn(editor.document, config);
  const revealedLines = revealedLinesFor(editor);
  const decorations = secrets.filter((secret) => (
    !revealedLines.has(editor.document.positionAt(secret.start).line)
  )).map((secret) => {
    const range = new vscode.Range(
      editor.document.positionAt(secret.start),
      editor.document.positionAt(secret.end)
    );
    return {
      range,
      renderOptions: {
        after: {
          contentText: config.maskText,
          color: new vscode.ThemeColor('editor.foreground'),
          backgroundColor: new vscode.ThemeColor('editor.background'),
          margin: '0 2px'
        }
      },
      hoverMessage: config.hoverReveal
        ? new vscode.MarkdownString().appendCodeblock(editor.document.getText(range), 'text')
        : undefined
    };
  });

  editor.setDecorations(decorationType, decorations);
  hiddenCounts.set(editor.document.uri.toString(), decorations.length);
  if (editor === vscode.window.activeTextEditor) {
    updateStatus(editor, true, decorations.length, config);
  }
}

function updateVisibleEditors() {
  for (const editor of vscode.window.visibleTextEditors) {
    updateEditor(editor);
  }
  if (!vscode.window.activeTextEditor) {
    updateStatus();
  }
}

function updateReveal(event) {
  const editor = event.textEditor;
  const document = editor.document;
  const config = configuration(document);
  // Only a mouse click reveals, so keyboard navigation cannot expose values during screen sharing.
  const clicked = event.kind === vscode.TextEditorSelectionChangeKind.Mouse
    && documentIsProtected(document, config);
  const previous = revealedLinesFor(editor);
  const lines = nextRevealedLines(
    previous,
    event.selections.map(({ active }) => ({ line: active.line, offset: document.offsetAt(active) })),
    clicked ? secretsIn(document, config) : []
  );
  if (lines.size === previous.size && [...lines].every((line) => previous.has(line))) {
    return;
  }
  revealed = { editor, lines };
  updateEditor(editor);
}

// Runs on every change without a delay, so that a typed or pasted value is not readable meanwhile.
function updateChangedDocument({ document, contentChanges }) {
  // Lines were added or removed at or above a revealed line, so its number may now be another secret's.
  if (revealed && revealed.editor.document === document) {
    const lastRevealed = Math.max(...revealed.lines);
    if (contentChanges.some(({ range, text }) => range.start.line <= lastRevealed
      && (range.start.line !== range.end.line || /[\r\n]/.test(text)))) {
      revealed = undefined;
    }
  }

  if (!documentIsProtected(document, configuration(document))) {
    return;
  }
  for (const editor of vscode.window.visibleTextEditors) {
    if (editor.document === document) {
      updateEditor(editor);
    }
  }
}

function activate(context) {
  createDecoration();
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  context.subscriptions.push(statusBar);

  context.subscriptions.push(vscode.commands.registerCommand('veil.toggle', () => {
    sessionEnabled = !sessionEnabled;
    revealed = undefined;
    updateVisibleEditors();
  }));
  context.subscriptions.push(vscode.commands.registerCommand('veil.rescan', updateVisibleEditors));
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor((editor) => {
    if (revealed && revealed.editor !== editor) {
      revealed = undefined;
    }
    updateVisibleEditors();
  }));
  context.subscriptions.push(vscode.window.onDidChangeTextEditorSelection(updateReveal));
  context.subscriptions.push(vscode.window.onDidChangeVisibleTextEditors(updateVisibleEditors));
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(updateChangedDocument));
  context.subscriptions.push(vscode.workspace.onDidCloseTextDocument((document) => {
    hiddenCounts.delete(document.uri.toString());
  }));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('veil')) {
      revealed = undefined;
      updateVisibleEditors();
    }
  }));
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(updateVisibleEditors));

  updateVisibleEditors();

  // Read-only view of masking state, used by the integration tests.
  return {
    hiddenCount: (uri) => hiddenCounts.get(uri.toString()) || 0,
    isProtected: (document) => documentIsProtected(document, configuration(document))
  };
}

function deactivate() {
  hiddenCounts.clear();
  if (decorationType) {
    decorationType.dispose();
  }
}

module.exports = { activate, deactivate };
