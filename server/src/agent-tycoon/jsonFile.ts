/**
 * The login stores under ~/.config/agent-tycoon (passkeys, sessions): read them,
 * and write them 0600 through a temp file and a rename, so a crash never
 * leaves half a file.
 */
import * as fs from 'fs';
import * as path from 'path';

/** A JSON file's contents, or null when it does not exist. Throws when it can't be read or parsed. */
export function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** 0600, write-then-rename. */
export function writeTextAtomic(file: string, text: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600); // a leftover tmp keeps its old mode
  fs.renameSync(tmp, file);
}

/** 0600, write-then-rename; `indent` 0 writes it on one line (a big machine-only file). */
export function writeJsonAtomic(file: string, data: unknown, indent = 2): void {
  writeTextAtomic(file, `${JSON.stringify(data, null, indent)}\n`);
}

/** Moves an unreadable file aside, returning its new name when the rename succeeds. */
export function moveAside(file: string): string | null {
  const aside = `${file}.corrupt-${Date.now()}`;
  try {
    fs.renameSync(file, aside);
    return aside;
  } catch {
    return null;
  }
}
