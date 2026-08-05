import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/**
 * Publishes editor focus and selection to evo through a small JSON file.
 *
 * Evo needs this state at exactly two moments and initiates both of them (when
 * a prompt is submitted, and when it repaints its status line), so there is
 * nothing to push and no socket worth maintaining: the file *is* the protocol.
 * A terminal learns where to look from EVO_IDE_CONTEXT.
 *
 * Contract (v1) — keys are snake_case because evo maps them onto keywords:
 *
 *   { "v": 1, "ide": "VS Code", "pid": 1234,
 *     "workspace_folder": "/abs/path", "file": "/abs/path/src/foo.ts",
 *     "language_id": "typescript", "dirty": false, "untitled": false,
 *     "cursor_line": 12,
 *     "selection": { "start_line": 10, "end_line": 12, "line_count": 3 },
 *     "selected_text": "…", "selected_text_truncated": false,
 *     "updated_at": "2026-08-05T11:00:00.000Z" }
 *
 * `selection` and `selected_text` are null when nothing is selected.  Lines are
 * 1-based, matching what a human (and evo) reads off the gutter.
 */

const WRITE_DEBOUNCE_MS = 100;
const KEEPALIVE_MS = 30_000;
const MAX_SELECTED_LINES = 200;
const MAX_SELECTED_CHARS = 16000;

/** Schemes worth reporting.  Output panels, debug consoles, diff views and
 * assorted virtual documents are noise — reporting them would tell evo the
 * user is "editing" a log file every time one scrolls. */
const REPORTED_SCHEMES = new Set(["file", "untitled"]);

type IdeContextPayload = {
  v: 1;
  ide: string;
  pid: number;
  workspace_folder: string | null;
  file: string;
  language_id: string;
  dirty: boolean;
  untitled: boolean;
  cursor_line: number;
  selection: { start_line: number; end_line: number; line_count: number } | null;
  selected_text: string | null;
  selected_text_truncated: boolean;
  updated_at: string;
};

export function stateDirectory(): string {
  return path.join(os.homedir(), ".evo", "ide");
}

function stateFileFor(pid: number): string {
  return path.join(stateDirectory(), `vscode-${pid}.json`);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to somebody else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Remove state files left behind by windows that are gone (a crash skips
 * deactivate).  Cheap, and it keeps ~/.evo/ide from growing forever. */
function sweepStaleStateFiles(keep: string): void {
  let entries: string[];
  try {
    entries = fs.readdirSync(stateDirectory());
  } catch {
    return;
  }
  for (const entry of entries) {
    const match = /^vscode-(\d+)\.json$/.exec(entry);
    if (!match) {
      continue;
    }
    const file = path.join(stateDirectory(), entry);
    if (file !== keep && !isAlive(Number(match[1]))) {
      try {
        fs.unlinkSync(file);
      } catch {
        // Another window may have swept it first; that is the desired end state.
      }
    }
  }
}

function truncateSelection(text: string): { text: string; truncated: boolean } {
  const lines = text.split("\n");
  let truncated = false;
  let out = text;
  if (lines.length > MAX_SELECTED_LINES) {
    out = lines.slice(0, MAX_SELECTED_LINES).join("\n");
    truncated = true;
  }
  if (out.length > MAX_SELECTED_CHARS) {
    out = out.slice(0, MAX_SELECTED_CHARS);
    truncated = true;
  }
  return { text: out, truncated };
}

function describe(editor: vscode.TextEditor): IdeContextPayload | null {
  const document = editor.document;
  if (!REPORTED_SCHEMES.has(document.uri.scheme)) {
    return null;
  }

  const selection = editor.selection;
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  let selectionInfo: IdeContextPayload["selection"] = null;
  let selectedText: string | null = null;
  let truncated = false;

  if (!selection.isEmpty) {
    // A selection dragged to the start of a line does not really include that
    // line; counting it would report "4 lines selected" for three.
    const endLine =
      selection.end.character === 0 && selection.end.line > selection.start.line
        ? selection.end.line - 1
        : selection.end.line;
    selectionInfo = {
      start_line: selection.start.line + 1,
      end_line: endLine + 1,
      line_count: endLine - selection.start.line + 1,
    };
    const capped = truncateSelection(document.getText(selection));
    selectedText = capped.text;
    truncated = capped.truncated;
  }

  return {
    v: 1,
    ide: "VS Code",
    pid: process.pid,
    workspace_folder: folder ? folder.uri.fsPath : null,
    file: document.uri.scheme === "untitled" ? document.uri.toString() : document.uri.fsPath,
    language_id: document.languageId,
    dirty: document.isDirty,
    untitled: document.uri.scheme === "untitled",
    cursor_line: selection.active.line + 1,
    selection: selectionInfo,
    selected_text: selectedText,
    selected_text_truncated: truncated,
    updated_at: new Date().toISOString(),
  };
}

export class IdeContextWriter {
  private readonly file = stateFileFor(process.pid);
  private timer: NodeJS.Timeout | undefined;
  private keepalive: NodeJS.Timeout | undefined;
  private lastWritten = "";

  register(context: vscode.ExtensionContext): void {
    fs.mkdirSync(stateDirectory(), { recursive: true });
    sweepStaleStateFiles(this.file);

    // Every terminal of this window can find the file, whether it was opened
    // by "Evo: Open in CLI" or typed into by hand.  Not persistent: the path
    // carries this extension host's pid, so restoring it into a future
    // session's terminals would point at a file nobody is updating.
    context.environmentVariableCollection.persistent = false;
    context.environmentVariableCollection.replace("EVO_IDE_CONTEXT", this.file);

    context.subscriptions.push(
      vscode.window.onDidChangeActiveTextEditor(() => this.schedule()),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (event.textEditor === vscode.window.activeTextEditor) {
          this.schedule();
        }
      }),
      vscode.workspace.onDidSaveTextDocument(() => this.schedule()),
      vscode.workspace.onDidChangeTextDocument((event) => {
        // Only for the dirty flag flipping; content itself is read on write.
        if (event.document === vscode.window.activeTextEditor?.document) {
          this.schedule();
        }
      }),
      { dispose: () => this.dispose() },
    );

    // Editor events cannot notice the file going missing while the window sits
    // idle, so re-assert it now and then.  write() is a no-op when the state is
    // unchanged and the file is present, which is the common case.
    this.keepalive = setInterval(() => this.write(), KEEPALIVE_MS);

    this.write();
  }

  /** Debounced: dragging a selection or holding an arrow key fires these
   * events per keystroke, and evo only ever reads the latest state. */
  private schedule(): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.write();
    }, WRITE_DEBOUNCE_MS);
  }

  private write(): void {
    // No active editor means focus moved to a terminal or a panel — which is
    // precisely when the user is about to talk to evo.  Keep the last known
    // editor state instead of blanking it.  The exception is a cold start with
    // the focus already in a terminal: there is no previous state to keep, so
    // seed from whatever editor is on screen rather than staying silent until
    // the user clicks back into the editor.
    const editor =
      vscode.window.activeTextEditor ??
      (this.lastWritten === ""
        ? vscode.window.visibleTextEditors.find((candidate) =>
            REPORTED_SCHEMES.has(candidate.document.uri.scheme),
          )
        : undefined);
    if (!editor) {
      return;
    }
    const payload = describe(editor);
    if (!payload) {
      return;
    }

    const { updated_at, ...comparable } = payload;
    const fingerprint = JSON.stringify(comparable);
    // Unchanged state is not worth a write — but only if the file is still
    // there.  It may not be: a temp-file reaper, a manual clean-up, or another
    // window's stale sweep can take it away, and without this check evo would
    // stay blind until the user happened to move the cursor.
    if (fingerprint === this.lastWritten && fs.existsSync(this.file)) {
      return;
    }

    const body = JSON.stringify(payload, null, 2);
    const temporary = `${this.file}.tmp`;
    try {
      // Write-then-rename: evo may read the file at any instant, and rename is
      // atomic, so it never sees half a document.
      fs.writeFileSync(temporary, body, { encoding: "utf8", mode: 0o600 });
      fs.renameSync(temporary, this.file);
      this.lastWritten = fingerprint;
    } catch {
      // A missing home directory or a full disk is not worth a popup: evo
      // degrades to no IDE context, which is exactly how it runs without this
      // extension installed.
      try {
        fs.unlinkSync(temporary);
      } catch {
        // ignore
      }
    }
  }

  private dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.keepalive) {
      clearInterval(this.keepalive);
      this.keepalive = undefined;
    }
    try {
      fs.unlinkSync(this.file);
    } catch {
      // ignore
    }
  }

  get statePath(): string {
    return this.file;
  }
}
