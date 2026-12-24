'use strict';

// Downloads a VS Code build into .vscode-test/ and runs the integration suite inside it twice:
// once in a trusted workspace and once in Restricted Mode, since Veil declares support for
// untrusted workspaces.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runTests } = require('@vscode/test-electron');

const root = path.resolve(__dirname, '..', '..');
const workspace = path.join(root, 'test', 'fixtures', 'workspace');

// A fresh profile that keeps Workspace Trust on but never prompts, so the fixture folder opens
// untrusted (Restricted Mode) without a modal dialog.
function restrictedUserDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-restricted-'));
  fs.mkdirSync(path.join(dir, 'User'));
  fs.writeFileSync(path.join(dir, 'User', 'settings.json'), JSON.stringify({
    'security.workspace.trust.enabled': true,
    'security.workspace.trust.startupPrompt': 'never',
    'security.workspace.trust.banner': 'never'
  }, null, 2));
  return dir;
}

async function run(name, launchArgs, expectTrusted) {
  console.log(`\n${name}`);
  await runTests({
    version: process.env.VSCODE_TEST_VERSION || 'stable',
    extensionDevelopmentPath: root,
    extensionTestsPath: path.join(__dirname, 'suite.js'),
    extensionTestsEnv: { VEIL_EXPECT_TRUSTED: expectTrusted ? '1' : '0' },
    // Without this, runTests passes --disable-workspace-trust and every workspace is trusted.
    enableWorkspaceTrust: !expectTrusted,
    launchArgs: [workspace, '--disable-extensions', ...launchArgs]
  });
}

async function main() {
  const userDataDir = restrictedUserDataDir();
  let failed = false;
  try {
    await run('Trusted workspace', [], true);
    await run('Restricted Mode', [`--user-data-dir=${userDataDir}`], false);
  } catch (error) {
    console.error('Integration tests failed:', error);
    failed = true;
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
  if (failed) {
    process.exit(1);
  }
}

main();
