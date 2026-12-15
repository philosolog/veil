'use strict';

// Downloads a VS Code build into .vscode-test/ and runs the integration suite inside it.
const path = require('node:path');
const { runTests } = require('@vscode/test-electron');

async function main() {
  const root = path.resolve(__dirname, '..', '..');
  try {
    await runTests({
      version: process.env.VSCODE_TEST_VERSION || 'stable',
      extensionDevelopmentPath: root,
      extensionTestsPath: path.join(__dirname, 'suite.js'),
      launchArgs: [
        path.join(root, 'test', 'fixtures', 'workspace'),
        '--disable-extensions',
        '--disable-workspace-trust'
      ]
    });
  } catch (error) {
    console.error('Integration tests failed:', error);
    process.exit(1);
  }
}

main();
