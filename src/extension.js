'use strict';

const vscode = require('vscode');
const { findSecretRanges, isFileIncluded } = require('./core');

let decorationType;
let statusBar;
let sessionEnabled = true;
const updateTimers = new Map();

function configuration() {
  const config = vscode.workspace.getConfiguration('veil');
  return {
    enabled: config.get('enabled', true),
    includeFiles: config.get('files.include', []),
    excludeFiles: config.get('files.exclude', []),
    includeKeys: config.get('keys.include', []),
    excludeKeys: config.get('keys.exclude', []),
    maskText: config.get('mask.text', '••••••••'),
    hoverReveal: config.get('hover.reveal', false),
    showStatusBar: config.get('statusBar.show', true)
  };
}

function relativePath(document) {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (folder) {
    return vscode.workspace.asRelativePath(document.uri, false).replace(/\\/g, '/');
  }
  return document.uri.path.split('/').pop() || document.fileName;
}

function documentIsProtected(document, config) {
  return document.uri.scheme === 'file'
    && config.enabled
    && sessionEnabled
    && isFileIncluded(relativePath(document), config.includeFiles, config.excludeFiles);
}

function recreateDecoration() {
  if (decorationType) {
    decorationType.dispose();
  }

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
  if (!config.showStatusBar || !editor) {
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

function updateEditor(editor) {
  if (!editor || !decorationType) {
    return;
  }

  const config = configuration();
  const protectedFile = documentIsProtected(editor.document, config);
  if (!protectedFile) {
    editor.setDecorations(decorationType, []);
    if (editor === vscode.window.activeTextEditor) {
      updateStatus(editor, false, 0, config);
    }
    return;
  }

  const secrets = findSecretRanges(
    editor.document.getText(),
    config.includeKeys,
    config.excludeKeys
  );
  const decorations = secrets.map((secret) => {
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
        ? new vscode.MarkdownString(`\`${editor.document.getText(range)}\``)
        : undefined
    };
  });

  editor.setDecorations(decorationType, decorations);
  if (editor === vscode.window.activeTextEditor) {
    updateStatus(editor, true, decorations.length, config);
  }
}

function updateVisibleEditors() {
  const config = configuration();
  recreateDecoration();
  for (const editor of vscode.window.visibleTextEditors) {
    updateEditor(editor);
  }
  if (!vscode.window.activeTextEditor) {
    updateStatus(undefined, false, 0, config);
  }
}

function scheduleUpdate(document) {
  const key = document.uri.toString();
  clearTimeout(updateTimers.get(key));
  updateTimers.set(key, setTimeout(() => {
    updateTimers.delete(key);
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document === document) {
        updateEditor(editor);
      }
    }
  }, 75));
}

function activate(context) {
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  context.subscriptions.push(statusBar);

  context.subscriptions.push(vscode.commands.registerCommand('veil.toggle', () => {
    sessionEnabled = !sessionEnabled;
    updateVisibleEditors();
  }));
  context.subscriptions.push(vscode.commands.registerCommand('veil.rescan', updateVisibleEditors));
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(updateVisibleEditors));
  context.subscriptions.push(vscode.window.onDidChangeVisibleTextEditors(updateVisibleEditors));
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument((event) => scheduleUpdate(event.document)));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('veil')) {
      updateVisibleEditors();
    }
  }));

  updateVisibleEditors();
}

function deactivate() {
  for (const timer of updateTimers.values()) {
    clearTimeout(timer);
  }
  updateTimers.clear();
  if (decorationType) {
    decorationType.dispose();
  }
}

module.exports = { activate, deactivate };
