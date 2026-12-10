import { createHash, randomBytes } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { configDirectory } from '../configPath.js';
import { AgentTokens, RETIRED_MAX } from './agentTokens.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmpHome = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-tokens-'));
  dirs.push(d);
  return d;
};
const fileOf = (home: string) => path.join(configDirectory(home), 'agent-tokens.json');
const read = (home: string) => JSON.parse(fs.readFileSync(fileOf(home), 'utf-8')) as Record<string, unknown>;

describe('S3-3: retired agent tokens', () => {
  it('a token replaced by issue() or removed by drop() is retired, no longer an agent, and kept across a restart', () => {
    const home = tmpHome();
    const t = new AgentTokens(home);
    const first = t.issue('alpha');
    const second = t.issue('alpha');
    const beta = t.issue('beta');
    expect(t.agentOf(first)).toBeNull();
    expect(t.wasOurs(first)).toBe(true);
    expect(t.agentOf(second)).toBe('alpha');
    expect(t.wasOurs(second)).toBe(false); // a live token is the agent, not "retired"
    t.drop('beta');
    expect(t.agentOf(beta)).toBeNull();
    expect(t.wasOurs(beta)).toBe(true);
    expect(t.wasOurs('z'.repeat(43))).toBe(false); // another daemon's
    // Newest first, under a key older readers ignore (v stays 1).
    const hex = (s: string) => createHash('sha256').update(s).digest('hex');
    expect(read(home)).toMatchObject({ v: 1, retired: [hex(beta), hex(first)] });
    const again = new AgentTokens(home);
    expect(again.wasOurs(first)).toBe(true);
    expect(again.wasOurs(beta)).toBe(true);
    expect(again.agentOf(second)).toBe('alpha');
    expect(again.lost).toBe(false);
  });

  it('the retired list is bounded, newest kept', () => {
    const home = tmpHome();
    const alpha = randomBytes(32).toString('base64url');
    const old = randomBytes(32).toString('base64url');
    const hash = (token: string) => createHash('sha256').update(token).digest('hex');
    const retired = Array.from({ length: RETIRED_MAX - 1 }, (_, i) => (i + 1).toString(16).padStart(64, '0'));
    retired.push(hash(old));
    fs.mkdirSync(configDirectory(home), { recursive: true });
    fs.writeFileSync(fileOf(home), JSON.stringify({ v: 1, tokens: { alpha: hash(alpha) }, retired }));
    const t = new AgentTokens(home);
    expect(t.wasOurs(old)).toBe(true);
    t.issue('alpha');
    expect((read(home).retired as string[]).length).toBe(RETIRED_MAX);
    expect((read(home).retired as string[])[0]).toBe(hash(alpha));
    expect(t.wasOurs(alpha)).toBe(true);
    expect(t.wasOurs(old)).toBe(false);
    fs.writeFileSync(fileOf(home), JSON.stringify({ v: 1, tokens: {}, retired: [...retired, ...retired.slice(0, 5)] }));
    new AgentTokens(home).issue('alpha');
    expect((read(home).retired as string[]).length).toBe(RETIRED_MAX); // constructor bounds a too-long file before saving
  });

  it('an unreadable file is moved aside, the new file says hashes were lost, and any unknown token is ours from then on', () => {
    const home = tmpHome();
    fs.mkdirSync(configDirectory(home), { recursive: true });
    fs.writeFileSync(fileOf(home), '{"v":1,"tokens":{"alpha":"ab'); // torn
    const lines: string[] = [];
    const t = new AgentTokens(home, (l) => lines.push(l));
    expect(fs.readFileSync(`${fileOf(home)}.unreadable`, 'utf-8')).toBe('{"v":1,"tokens":{"alpha":"ab');
    expect(read(home)).toEqual({ v: 1, tokens: {}, lost: true });
    expect(lines).toHaveLength(1);
    expect(t.lost).toBe(true);
    expect(t.wasOurs('q'.repeat(43))).toBe(true);
    // A fresh token is still that agent; the mark stays after saves and restarts.
    const fresh = t.issue('alpha');
    expect(t.agentOf(fresh)).toBe('alpha');
    expect(t.wasOurs(fresh)).toBe(false);
    const again = new AgentTokens(home);
    expect(again.lost).toBe(true);
    expect(again.agentOf(fresh)).toBe('alpha');
    // A second unreadable file replaces the older one aside.
    fs.writeFileSync(fileOf(home), '[]');
    void new AgentTokens(home);
    expect(fs.readFileSync(`${fileOf(home)}.unreadable`, 'utf-8')).toBe('[]');
  });

  it.skipIf(process.getuid?.() === 0)('an unreadable file in a read-only folder says it could not be moved aside', () => {
    const home = tmpHome();
    const dir = configDirectory(home);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fileOf(home), '{'); // torn
    const lines: string[] = [];
    fs.chmodSync(dir, 0o555);
    try {
      const t = new AgentTokens(home, (line) => lines.push(line));
      expect(t.lost).toBe(true);
      expect(lines[0]).not.toContain('moved to');
    } finally {
      fs.chmodSync(dir, 0o755);
    }
  });

  it('a missing file is a first start, not a loss', () => {
    const home = tmpHome();
    const t = new AgentTokens(home);
    expect(t.lost).toBe(false);
    expect(t.wasOurs('q'.repeat(43))).toBe(false);
    expect(fs.existsSync(fileOf(home))).toBe(false);
    t.issue('alpha');
    expect(read(home).lost).toBeUndefined();
  });
});
