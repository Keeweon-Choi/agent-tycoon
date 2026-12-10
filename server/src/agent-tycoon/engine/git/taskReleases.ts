/**
 * T-264: the project's releases and which one each issue shipped in, for the 이슈 tab's version view.
 * Read on request only (the tab opening, an issue of the project changing status): nothing polls.
 *
 * - A release is a version-shaped tag (`v1.2.3`, `0.1.0-rc.25`; shown without the `v`) merged into the
 *   project folder's HEAD (a fork's upstream tags that are not in its history are not its releases), ordered
 *   by the tag's creation date: one `for-each-ref --merged=HEAD refs/tags` call, the newest RELEASE_TAGS_MAX kept.
 * - Each review/done issue whose branch (its own, else its worktree record's) is a local branch now: the
 *   oldest release containing that branch's tip (`for-each-ref --contains <sha>`), recorded with the tip.
 *   None → `pending` (recorded too, until the tip or the newest release changes). The branch name is only
 *   looked up in the one `for-each-ref refs/heads` list: no name an agent wrote reaches a git command line,
 *   only a commit id git printed. At most RELEASE_LOOKUPS_MAX such calls per request, newest issues first.
 * - The record (`task-releases.json`, { project: { taskId: { tip, version? , newest? } } }) keeps an issue
 *   in its version after its branch is deleted. Written whole through a temporary file and a rename; a file
 *   that is not valid JSON is replaced, one that exists and cannot be read is not written over (the entry is dropped). A record for the screen, never an input to a decision.
 */
import { readJson, writeJsonAtomic } from '../../jsonFile.js';
import { branchTips } from './cleanupList.js';
import type { GitRunner } from './gitRun.js';
import { READ_ENV } from './gitRun.js';

/** The newest version tags kept. */
export const RELEASE_TAGS_MAX = 100;
/** `--contains` lookups in one request; the rest wait for the next. */
export const RELEASE_LOOKUPS_MAX = 30;
const TAGS_MAX_BYTES = 1024 * 1024;
const VERSION_TAG = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export interface Release {
  /** Without a leading `v`. */
  version: string;
  /** The tag's creation date (ISO). */
  at: string;
}

/** The tag's commit, kept off the wire. */
type Tag = Release & { name: string; commit: string };

/** The version tags of the repository at `top`, oldest first (at most RELEASE_TAGS_MAX, the newest). */
export async function readReleases(run: GitRunner, top: string): Promise<Tag[]> {
  const r = await run(
    top,
    // ponytail: the folder's HEAD is the project's line; a folder parked on an old branch shows fewer releases
    // until it returns. Upgrade path: the project's integration branch instead of HEAD.
    ['for-each-ref', '--merged=HEAD', '--sort=-creatordate', '--format=%(refname:lstrip=2)%00%(creatordate:iso-strict)%00%(objectname)%00%(*objectname)', 'refs/tags/'],
    { env: READ_ENV, maxBytes: TAGS_MAX_BYTES },
  );
  if (r.code !== 0) return [];
  const tags: Tag[] = [];
  for (const line of r.stdout.toString('utf-8').split('\n')) {
    const [name, at, obj, peeled] = line.split('\0');
    const commit = peeled || obj;
    if (!name || !VERSION_TAG.test(name) || !at || !commit || !OBJECT_ID.test(commit)) continue;
    tags.push({ name, version: name.replace(/^v/, ''), at: new Date(at).toISOString(), commit });
    if (tags.length >= RELEASE_TAGS_MAX) break;
  }
  return tags.reverse();
}

/** The oldest of `tags` (oldest first) whose history holds `sha`; null: none does; undefined: git failed
 *  (a timeout or the output cap also leave `code` null), so nothing is known. */
async function firstContaining(run: GitRunner, top: string, sha: string, tags: readonly Tag[]): Promise<string | null | undefined> {
  const r = await run(top, ['for-each-ref', '--merged=HEAD', '--contains', sha, '--format=%(refname:lstrip=2)', 'refs/tags/'], { env: READ_ENV, maxBytes: TAGS_MAX_BYTES });
  if (r.code !== 0) return undefined;
  const names = new Set(r.stdout.toString('utf-8').split('\n'));
  return tags.find((t) => names.has(t.name))?.version ?? null;
}

interface Seen {
  tip: string;
  /** The release holding `tip`; absent: none held it when `newest` was the newest. */
  version?: string;
  newest?: string;
}

const isSeen = (v: unknown): v is Seen => {
  const o = v as Record<string, unknown> | null;
  return typeof o === 'object' && o !== null && typeof o.tip === 'string' && (o.version === undefined || typeof o.version === 'string');
};

export class ReleaseRecord {
  constructor(private readonly file: string) {}

  /** Throws when the file exists and cannot be read or parsed. */
  private load(): Record<string, Record<string, Seen>> {
    const data = readJson(this.file);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    return Object.fromEntries(
      Object.entries(data).map(([p, m]) => [
        p,
        m && typeof m === 'object' && !Array.isArray(m)
          ? Object.fromEntries(Object.entries(m as Record<string, unknown>).filter((e): e is [string, Seen] => isSeen(e[1])))
          : {},
      ]),
    );
  }

  private all(): Record<string, Record<string, Seen>> {
    try {
      return this.load();
    } catch {
      return {};
    }
  }

  read(project: string): Record<string, Seen> {
    return this.all()[project] ?? {};
  }

  /** A file that is not valid JSON is replaced; one that exists and cannot be read is not written over (the entry is dropped, with a log line). */
  write(project: string, seen: Record<string, Seen>): void {
    let all: Record<string, Record<string, Seen>>;
    try {
      all = this.load();
    } catch (err) {
      if (!(err instanceof SyntaxError)) return console.warn(`[agty repo] task-releases.json cannot be read (${String(err)}); entry dropped`);
      all = {};
    }
    writeJsonAtomic(this.file, { ...all, [project]: seen }, 0);
  }
}

export interface ReleaseTask {
  id: string;
  status: string;
  updatedAt: string;
  branch?: string;
}

export interface TaskReleases {
  releases: Release[];
  shipped: Record<string, string>;
  pending: string[];
}

/** The releases of the repository at `top` and where `tasks` (one project's) shipped. */
export async function taskReleases(o: {
  run: GitRunner;
  top: string;
  project: string;
  tasks: readonly ReleaseTask[];
  /** The branch of task `id`'s worktree record, when the task names none. */
  branchOf: (id: string) => string | undefined;
  record: ReleaseRecord;
  maxLookups?: number;
}): Promise<TaskReleases> {
  const tags = await readReleases(o.run, o.top);
  const releases = tags.map(({ version, at }) => ({ version, at }));
  if (!tags.length) return { releases, shipped: {}, pending: [] };
  const tips = await branchTips(o.run, o.top);
  const seen = o.record.read(o.project);
  const newest = tags[tags.length - 1].version;
  const shipped: Record<string, string> = {};
  const pending: string[] = [];
  let lookups = 0;
  let changed = false;
  const asked = o.tasks
    .filter((t) => t.status === 'review' || t.status === 'done')
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  for (const t of asked) {
    const name = t.branch || o.branchOf(t.id);
    const tip = name ? tips.get(name)?.sha : undefined;
    let rec = seen[t.id];
    if (tip && OBJECT_ID.test(tip)) {
      const stale = !rec || rec.tip !== tip || (!rec.version && rec.newest !== newest);
      if (stale && lookups < (o.maxLookups ?? RELEASE_LOOKUPS_MAX)) {
        lookups++;
        const version = await firstContaining(o.run, o.top, tip, tags);
        // A failed lookup records nothing and answers nothing: the page estimates, the next request looks again.
        if (version !== undefined) {
          rec = version ? { tip, version } : { tip, newest };
          seen[t.id] = rec;
          changed = true;
        }
      }
      // ponytail: a moved tip past the lookup cap answers nothing this time (the page estimates it); the next request looks.
      if (rec && rec.tip === tip) {
        if (rec.version) shipped[t.id] = rec.version;
        else if (rec.newest === newest) pending.push(t.id);
      }
    } else if (rec?.version) shipped[t.id] = rec.version;
  }
  if (changed) o.record.write(o.project, seen);
  return { releases, shipped, pending };
}
