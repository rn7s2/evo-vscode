import * as vscode from 'vscode';
import * as path from 'path';

// We do NOT bundle node-pty.  VS Code already ships it — built for its exact
// Electron ABI, for every platform it supports (including Linux, where node-pty
// publishes no prebuilds) — so we load THAT copy and ship zero native binaries.
//
// It lives in the app's asar; Electron's asar hooks make a plain require of the
// in-asar package work, redirecting the native .node to node_modules.asar.
// unpacked.  We try a few known layouts and finally a bare require (covers
// remote/dev-host setups where node-pty is on the module path).

export interface IPty {
  readonly pid: number;
  readonly cols: number;
  readonly rows: number;
  onData(cb: (data: string) => void): { dispose(): void };
  onExit(cb: (e: { exitCode: number; signal?: number }) => void): { dispose(): void };
  resize(cols: number, rows: number): void;
  write(data: string): void;
  kill(signal?: string): void;
}

export interface IPtySpawnOptions {
  name?: string;
  cols?: number;
  rows?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  encoding?: string | null;
}

export interface IPtyModule {
  spawn(file: string, args: string[] | string, options: IPtySpawnOptions): IPty;
}

let cached: IPtyModule | undefined;

function candidatePaths(): string[] {
  const appRoot = vscode.env.appRoot; // e.g. /Applications/VS Code.app/Contents/Resources/app
  const list: string[] = [];
  if (appRoot) {
    list.push(path.join(appRoot, 'node_modules.asar', 'node-pty'));
    list.push(path.join(appRoot, 'node_modules', 'node-pty'));
  }
  list.push('node-pty'); // bare: remote extension host / dev
  return list;
}

/**
 * Load VS Code's bundled node-pty.  Throws with a clear message if unavailable.
 */
export function loadVscodePty(): IPtyModule {
  if (cached) return cached;
  // Use the runtime require, not a bundler's.
  const req: NodeRequire = eval('require');
  const tried: string[] = [];
  for (const p of candidatePaths()) {
    try {
      const mod = req(p) as IPtyModule;
      if (mod && typeof mod.spawn === 'function') {
        cached = mod;
        return mod;
      }
      tried.push(`${p} (no spawn export)`);
    } catch (e) {
      tried.push(`${p} (${(e as Error).message.split('\n')[0]})`);
    }
  }
  throw new Error(
    "Could not load VS Code's bundled node-pty. Tried:\n  " + tried.join('\n  '),
  );
}
