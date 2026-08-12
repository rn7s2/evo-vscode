import { execFileSync } from 'child_process';

/**
 * The user's login-shell environment (PATH etc.), so a GUI-launched VS Code can
 * find `evo` and the toolchain the same way a login terminal would.  Falls back
 * to the current process env on any failure.
 */
export function getUserLoginEnvironment(): NodeJS.ProcessEnv {
  try {
    const shell = process.env.SHELL || '/bin/zsh';
    const output = execFileSync(shell, ['-l', '-c', "printf '\\0'; env -0"], {
      encoding: 'utf8',
      timeout: 3000,
    });
    const environment: NodeJS.ProcessEnv = {};
    for (const entry of output.slice(output.indexOf('\0') + 1).split('\0')) {
      const separator = entry.indexOf('=');
      if (separator > 0) {
        environment[entry.slice(0, separator)] = entry.slice(separator + 1);
      }
    }
    return environment;
  } catch {
    return { ...process.env };
  }
}
