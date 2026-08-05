# Evo CLI for VS Code

Open the [Evo](https://github.com/rn7s2/evo-agent) AI agent in a VS Code
terminal, side-by-side with your editor — and let it see what you are looking
at.

## Usage

Run **Evo: Open in CLI** from the command palette (`Cmd+Shift+P`).  Evo
opens in a split terminal to the right.

## Editor context

While the extension is active it keeps a small JSON file up to date with the
file you have focused and the text you have selected, and points every
terminal in the window at it through `EVO_IDE_CONTEXT`.  Evo picks it up with
its bundled `ide-context` extension:

- the focused file — and the selected lines, verbatim — are prefixed to each
  prompt you submit, so "explain this function" needs no further pointing;
- its status line shows `⧉ 3 lines selected` while a selection exists.

The file lives at `~/.evo/ide/vscode-<pid>.json`, is rewritten atomically, and
is deleted when the window closes.  Nothing is sent anywhere: no server, no
port, no token.  An evo that does not see `EVO_IDE_CONTEXT` behaves exactly as
it did before.

## Configuration

| Setting | Default | Description |
| --- | --- | --- |
| `evo.cliPath` | `"evo"` | Path to the evo executable |

## Requirements

- [Evo](https://github.com/rn7s2/evo-agent) installed and on your PATH
- For the editor context, evo's `ide-context` extension installed in
  `~/.evo/extensions/` (`make install-home` in the evo repository)
