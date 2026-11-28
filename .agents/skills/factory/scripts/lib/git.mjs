// Git runners shared by the state engine, verification and detection. Arguments are passed as an
// array (no shell), so quoting is identical on Windows and POSIX.
import { execFileSync } from 'node:child_process';

/** Trimmed stdout, or null when git fails or is not installed. */
export function git(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

/** Trimmed stdout; throws a readable error (including git's stderr) when git fails. */
export function gitOrThrow(cwd, args, context) {
  try {
    return execFileSync('git', args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    }).trim();
  } catch (err) {
    const stderr = String(err.stderr || err.message || '').trim();
    throw new Error(`${context}: git ${args.join(' ')} failed. ${stderr}`);
  }
}

export function localBranchExists(cwd, name) {
  return git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]) !== null;
}

export function isGitRepo(cwd) {
  return git(cwd, ['rev-parse', '--is-inside-work-tree']) === 'true';
}
