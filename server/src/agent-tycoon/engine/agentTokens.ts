/**
 * Agent session tokens (S7, onboarding-security D-threats A1/A2): who is
 * calling over the control socket. The engine hands each Claude session it
 * starts its own AGTY_AGENT_TOKEN (random 32 bytes, base64url) through the
 * `--settings` env; `agty` sends it with every request, and the daemon
 * maps it back to the project. Rotated on every fresh start (start, restart,
 * revive, renew), dropped on remove. A PTY agent's wake is a full start and
 * rotates too; only the legacy `--bg` agent's bare wake resume carries no
 * flags, so that session keeps the token it already has.
 *
 * Kept as sha256 hashes in ~/.config/agent-tycoon/agent-tokens.json (0600, atomic)
 * so a daemon restart still knows the sessions that keep their old
 * environment. Sessions started before this existed have no token: they keep
 * working as unidentified callers (today's cwd / --from display label, never
 * the owner's header) and get one on their next start; no migration step.
 *
 * ponytail: same-user processes can read another session's environment
 * (/proc/<pid>/environ, the `--settings` argv), so a token separates agents
 * from the owner and from honest mistakes, not from a determined same-user
 * agent. The owner header needs no token at all: only the app writes it.
 */
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { configDir } from './events.js';
import { writeAtomic } from './messenger.js';

export const AGENT_TOKEN_ENV = 'AGTY_AGENT_TOKEN';
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
/**
 * S3-3: how many replaced or dropped hashes the file keeps (newest first).
 * ponytail: a count, not for ever. A token pushed out by RETIRED_MAX later rotations is unknown again, and with the
 * owner token its process is taken for the owner (the hole S3-3 closed, for a process that outlived that many
 * rotations). Every start of an agent rotates one, a PTY agent's wake too: 50 to 300 a day on a busy PC, so 8192
 * lasts weeks to months, at about 550 kB of file and 1.5 ms per `agty` call. If that is not enough: a token that
 * names its daemon needs no list.
 */
export const RETIRED_MAX = 8192;
/** S3-3: where an unreadable tokens file is moved (one, the latest), next to it. */
export const UNREADABLE_SUFFIX = '.unreadable';

const hash = (token: string): Buffer => createHash('sha256').update(token).digest();

/**
 * S3-3: the file is `{v: 1, tokens: {name: hex}, retired?: [hex, newest first], lost?: true}`.
 * `retired` are tokens this daemon issued and replaced (each fresh start) or dropped (remove):
 * a session an earlier conversation left running still holds one, and it is this daemon's
 * agent, never the owner (controlIdentity.cjs reads the same keys). `lost` says a start found
 * the file unreadable, so hashes were forgotten: from then on every token this daemon does not
 * know counts as its own. It is never cleared (no moment says every older session has ended).
 */
export class AgentTokens {
  readonly file: string;
  /** project name → sha256 of its token */
  private readonly hashes = new Map<string, Buffer>();
  /** S3-3: hex sha256 of replaced or dropped tokens, newest first, at most RETIRED_MAX. */
  private retired: string[] = [];
  /** S3-3: a start found the file unreadable (moved aside): hashes were lost. */
  lost = false;

  constructor(home: string, private readonly log: (line: string) => void = () => undefined) {
    this.file = path.join(configDir(home), 'agent-tokens.json');
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, 'utf-8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return; // none yet: a first start
      raw = '';
    }
    try {
      const j = JSON.parse(raw) as { v?: unknown; tokens?: Record<string, unknown>; retired?: unknown; lost?: unknown };
      if (j.v !== 1 || !j.tokens || typeof j.tokens !== 'object') throw new Error('shape');
      for (const [name, h] of Object.entries(j.tokens))
        if (typeof h === 'string' && HASH_RE.test(h))
          this.hashes.set(name, Buffer.from(h, 'hex'));
      if (Array.isArray(j.retired))
        this.retired = j.retired.filter((h): h is string => typeof h === 'string' && HASH_RE.test(h)).slice(0, RETIRED_MAX);
      this.lost = j.lost === true;
    } catch {
      // Unreadable: nobody is identified until their next start issues a fresh token, and the
      // tokens those sessions still hold are not the owner's (S3-3): kept aside, marked lost.
      this.lost = true;
      let moveError: string | null = null;
      try {
        fs.renameSync(this.file, this.file + UNREADABLE_SUFFIX);
      } catch (err) {
        /* the save below replaces it; the mark is what matters */
        moveError = err instanceof Error ? err.message : String(err);
      }
      this.log(moveError === null
        ? `${this.file}: unreadable, moved to ${this.file + UNREADABLE_SUFFIX}; agent tokens are re-issued on each session's next start`
        : `${this.file}: unreadable and could not be moved aside (${moveError}); agent tokens are re-issued on each session's next start`);
      this.save();
    }
  }

  /** A fresh token for `name` (the old one stops working), persisted first. */
  issue(name: string): string {
    const token = randomBytes(32).toString('base64url');
    this.retire(name);
    this.hashes.set(name, hash(token));
    this.save();
    return token;
  }

  drop(name: string): void {
    if (!this.hashes.has(name)) return;
    this.retire(name);
    this.hashes.delete(name);
    this.save();
  }

  /**
   * S3-3: `token` is not an agent now but was this daemon's (replaced or dropped), or may have
   * been (hashes were lost and it is no current one). Such a caller is never the owner.
   */
  wasOurs(token: unknown): boolean {
    if (typeof token !== 'string' || this.agentOf(token)) return false;
    return this.lost || this.retired.includes(hash(token).toString('hex'));
  }

  private retire(name: string): void {
    const old = this.hashes.get(name);
    if (old) this.retired = [old.toString('hex'), ...this.retired].slice(0, RETIRED_MAX);
  }

  /** The project this token was issued to, or null. Constant time per entry. */
  agentOf(token: unknown): string | null {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
    const h = hash(token);
    let found: string | null = null;
    for (const [name, known] of this.hashes) if (timingSafeEqual(h, known)) found = name;
    return found;
  }

  private save(): void {
    const tokens = Object.fromEntries([...this.hashes].map(([n, h]) => [n, h.toString('hex')]));
    try {
      const retired = this.retired.length ? { retired: this.retired } : {};
      writeAtomic(this.file, JSON.stringify({ v: 1, tokens, ...retired, ...(this.lost && { lost: true }) }));
    } catch (err) {
      // In memory still: this daemon recognises them; a restart would not.
      this.log(`${this.file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
