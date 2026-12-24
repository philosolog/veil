# Veil

Veil visually masks secret values only in files you explicitly include. It does not modify file contents.

Its scope is fail closed:

- `veil.files.include` defaults to an empty list, so a fresh install masks nothing.
- A file must match at least one include pattern.
- Any matching exclude pattern wins over an include pattern.
- Files outside scope have all Veil decorations cleared.

## Configure

Add settings at user or workspace level:

```json
{
  "veil.files.include": [
    "**/.env",
    "**/.env.*",
    "config/secrets.json",
    "deploy/credentials.yaml"
  ],
  "veil.files.exclude": [
    "**/.env.example"
  ],
  "veil.keys.include": [
    "*KEY*",
    "*SECRET*",
    "*TOKEN*",
    "*PASSWORD*"
  ],
  "veil.hover.reveal": false
}
```

Patterns without a slash match a filename at any depth. Patterns with a slash match the workspace-relative path, so `/.env` is only the one in the workspace root. `*`, `**`, and `?` wildcards are supported.

Use `"veil.keys.include": ["*"]` to mask every parsed value in included files. Veil recognizes common dotenv, shell, properties, JSON, YAML, and TOML assignment forms, including multi-line values and commented-out assignments. When a key matches, everything nested under it is masked, except keys in `veil.keys.exclude`.

Other views of an included file, such as the old side of a diff, are masked too. In a multi-root workspace each folder can have its own settings. In a folder you have not trusted, workspace settings can add files and keys to mask but cannot weaken your own settings.

Click a masked value to reveal it for editing. It stays visible while the cursor remains on that line and is masked again when the cursor leaves or another editor takes focus. Keyboard navigation never reveals a value.

The status bar always identifies whether the active file is protected or outside scope. Run `Veil: Toggle Masking` for a session-only toggle and `Veil: Rescan Visible Editors` after external changes.

## Install local VSIX

```sh
code --install-extension veil-0.1.0.vsix
```

Disable other masking extensions while using Veil so their decorations do not affect files outside Veil's scope.

## Security boundary

Veil prevents accidental on-screen disclosure. Values remain in the file and can still be read by extensions, terminals, search, source control, and other processes. Parts of VS Code that Veil cannot decorate can still show them: search results, the Outline view, word suggestions, and the minimap. A value can also be visible for a moment while a file opens or right after you type it.

## Develop

Use Node.js 24.5 or newer.

```sh
npm install
npm test                  # unit tests and a headless activation smoke test
npm run test:integration  # downloads VS Code into .vscode-test/ and runs the checks in a trusted and a Restricted Mode window
npm run package           # writes veil-<version>.vsix
```

On Linux without a display, run the integration tests under `xvfb-run -a`.
