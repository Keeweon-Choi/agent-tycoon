/**
 * Web Push (T-0039, FR-NTF-001/002/004/006, IR-PUSH-001): the daemon tells a
 * device about a turn end, a question or permission ask, or a finished job
 * while that device has no visible client open.
 *
 * - push.json (~/.config/agent-tycoon, 0600, write-then-rename): the VAPID keys,
 *   made once, and one subscription per device (its device-key id, else its
 *   session handle). Unreadable: kept as it is, logged, push off.
 * - Messages are encrypted for the subscription (RFC 8291 aes128gcm) and
 *   signed with VAPID (RFC 8292, ES256, `sub` the public host's https origin, else a mailto: address), with
 *   node:crypto alone. The payload is title, body, character id and url;
 *   never transcript text.
 * - One POST to the subscription's https endpoint, with a timeout and no
 *   retry; 404/410 removes the subscription. Endpoints are capability URLs:
 *   never logged.
 * - Same rules as the screen (core/src/agent-tycoon/notices.ts): per device, its kinds,
 *   orchestrator-only turn ends unless asked, the 5-minute cooldown.
 * - U-49: a turn that ends with text the agent wrote to the user is pushed AS that message
 *   (title the sender, body a masked preview), in place of the generic turn-end push, never held
 *   back by the burst window or the cooldown (its tag makes the newest replace the one shown).
 *   Only that preview of the last assistant text leaves the machine: never tool output or private
 *   thinking (the "updates"-mode lines a lead shows its user mid-turn count as its words, as in the messenger).
 */
import * as crypto from 'crypto';

import {
  CAUSE_TEXT,
  DEVICE_ICON,
  DEVICE_PUSH_KIND,
  DEVICE_PUSH_TITLE,
  DEVICE_PUSH_VIA,
  NOTICE_ICON,
  type NoticeCause,
  type NoticeKind,
  type NoticeTarget,
  noticeTarget,
  noticeUrl,
  noticeVerdict,
  PUSH_TIME_MARK,
  pushTag,
  turnEndText,
} from '../../../core/src/agent-tycoon/notices.js';
import { plainText } from '../../../core/src/agent-tycoon/plainText.js';
import { koText, textIn, type TextLang } from '../../../core/src/agent-tycoon/serverText.js';
import { staffName } from '../../../core/src/agent-tycoon/staffNames.js';
import { LOOKING_FRESH_MS } from '../../../core/src/constants.js';
import type { ChatAttachment } from '../../../core/src/messages.js';
import type { AgentStateStore } from '../agentStateStore.js';
import { cleanAuditText } from './audit.js';
import type { DeviceEvent, StandaloneAuth } from './auth.js';
import type { WsSend } from './hooks.js';
import { readJson, writeJsonAtomic } from './jsonFile.js';
import { maskText } from './mask.js';
import { PushImages } from './pushImage.js';
import type { RoomRef } from './transcriptView.js';

/** One push request may take this long; then it is dropped (no retry). */
export const PUSH_TIMEOUT_MS = 10_000;
/** How long the push service may hold a message for an offline device. */
export const PUSH_TTL_SEC = 3600;
/** VAPID JWTs live this long (RFC 8292 caps it at 24 h). */
const VAPID_JWT_SEC = 12 * 3600;
/** IR-PUSH-001: the subject with no public host: a mailto: address (never a person's). push.json's `subject` replaces it. */
export const DEFAULT_PUSH_SUBJECT = 'mailto:agty@localhost';
const RECORD_SIZE = 4096;
/** Turn ends to one device closer together than this are one buzz (asks and job ends are never held). */
export const PUSH_COALESCE_MS = 10_000;
/** A "nobody to push to" line at most this often; the events in between are counted in it. */
export const PUSH_SKIP_LOG_MS = 10 * 60_000;
const KINDS: readonly NoticeKind[] = ['turnEnd', 'attention', 'job', 'reply'];
const ENDPOINT_MAX = 2048;
/** U-49: a message's body is at most this many characters (a notification is a glance, not the text). */
export const PUSH_PREVIEW_MAX = 120;
/** U-49: the same message from the same sender again within this is one turn's end reported twice (a hook and the idle timer), not a new message. */
export const PUSH_REPEAT_MS = 30_000;
/** U-49: the counters in push.json are written at most this often (agty doctor reads them). */
const STATS_SAVE_MS = 60_000;

export interface PushSubscriptionRow {
  /** The device-list row: a device-key id, or a session handle. */
  device: string;
  endpoint: string;
  /** base64url: the 65-byte P-256 public key, the 16-byte auth secret. */
  p256dh: string;
  auth: string;
  /** The kinds that were on when it was saved. */
  kinds: NoticeKind[];
  /**
   * U-49: the kinds the user turned off. ABSENT = a row saved before `reply` existed: its `kinds`
   * is the whole truth for the kinds it knew (an old "turn ends off" stays off) and `reply` is on
   * until the user turns 메시지 off. PRESENT (every client that knows `reply` sends it, even
   * empty) = a kind is off only if listed here: "absent = on", like core NoticeRules.
   */
  off?: NoticeKind[];
  subagents: boolean;
  /** FR-NTF-006: turn ends of remote-control orchestrators too (absent: yes). */
  remoteTurnEnds?: boolean;
  /** I1: the language the device reads; its pushes are worded in it (absent: Korean). */
  lang?: TextLang;
  createdAt: number;
}

interface Vapid {
  /** base64url uncompressed P-256 point (the browser's applicationServerKey). */
  publicKey: string;
  /** JWK of the private key. */
  privateKey: crypto.webcrypto.JsonWebKey;
}

interface PushFile {
  vapid: Vapid;
  subject?: string;
  subscriptions: PushSubscriptionRow[];
  /** U-49: counters of what went out and what was left (`sent.reply`, `skipped.reply.looking`, ...); numbers only. */
  stats?: Record<string, number>;
}

/** Whether a device wants a kind (see PushSubscriptionRow.off). */
export function kindOn(row: Pick<PushSubscriptionRow, 'kinds' | 'off'>, kind: NoticeKind): boolean {
  return row.off ? !row.off.includes(kind) : kind === 'reply' || row.kinds.includes(kind);
}

/**
 * U-49: the body of a message push from the turn's last assistant text: secrets masked first
 * (mask.ts works per line, so before the whitespace is folded), then folded to one line and cut
 * to PUSH_PREVIEW_MAX characters. null: nothing to say (the generic turn-end push stays).
 */
export function replyPreview(text: string | null): string | null {
  if (!text) return null;
  const chars = [...plainText(maskText(text))];
  if (!chars.length) return null;
  return chars.length > PUSH_PREVIEW_MAX
    ? `${chars.slice(0, PUSH_PREVIEW_MAX - 1).join('')}…`
    : chars.join('');
}

/**
 * What a message with files says where it has no words: "[사진]" / "[사진 N장]" for pictures,
 * "[동영상]" for videos, else "첨부 파일". null: no file to speak of.
 */
export function attachmentLabel(files: readonly ChatAttachment[] | undefined): string | null {
  const sent = (files ?? []).filter((f) => f.path);
  if (!sent.length) return null;
  const photos = sent.filter((f) => f.type?.startsWith('image/')).length;
  if (photos) return koText(photos === 1 ? 'push_photo' : 'push_photos', { n: photos });
  return koText(
    sent.every((f) => f.type?.startsWith('video/')) ? 'attachment_video_label' : 'attachment_label',
  );
}

/** The label that only counts pictures, for the tail of a body that has words (null: no picture). */
function photoLabel(files: readonly ChatAttachment[]): string | null {
  return files.some((f) => f.path && f.type?.startsWith('image/')) ? attachmentLabel(files) : null;
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const unb64 = (s: string) => Buffer.from(s, 'base64url');

function newVapid(): Vapid {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  return {
    publicKey: b64url(Buffer.concat([Buffer.from([4]), unb64(jwk.x!), unb64(jwk.y!)])),
    privateKey: jwk,
  };
}

function isPushFile(v: unknown): v is PushFile {
  const f = v as PushFile;
  return (
    !!f &&
    typeof f === 'object' &&
    typeof f.vapid?.publicKey === 'string' &&
    typeof f.vapid?.privateKey?.d === 'string' &&
    Array.isArray(f.subscriptions)
  );
}

/** push.json: VAPID keys and subscriptions. `available` false = push off. */
export class PushStore {
  private data: PushFile | null = null;

  /**
   * `publicHost`: the daemon's first `--allowed-host`; its https origin is then the VAPID
   * subject (RFC 8292 takes mailto: or https:), unless push.json names one.
   */
  constructor(
    private readonly file: string,
    private readonly publicHost?: string,
  ) {
    let raw: unknown;
    try {
      raw = readJson(file);
    } catch (err) {
      console.warn(`[agty push] ${file} could not be read, push off (file kept): ${errText(err)}`);
      return;
    }
    if (raw === null) {
      this.data = { vapid: newVapid(), subscriptions: [] };
      this.save();
    } else if (isPushFile(raw)) {
      this.data = raw;
    } else {
      console.warn(`[agty push] ${file} is not a push file, push off (file kept)`);
    }
  }

  get available(): boolean {
    return this.data !== null;
  }
  get vapid(): Vapid | null {
    return this.data?.vapid ?? null;
  }
  get subject(): string {
    return (
      this.data?.subject ?? (this.publicHost ? `https://${this.publicHost}` : DEFAULT_PUSH_SUBJECT)
    );
  }
  list(): readonly PushSubscriptionRow[] {
    return this.data?.subscriptions ?? [];
  }
  get(device: string): PushSubscriptionRow | undefined {
    return this.list().find((s) => s.device === device);
  }

  /** The device's subscription, replacing its previous one. */
  set(row: PushSubscriptionRow): void {
    if (!this.data) return;
    this.data.subscriptions = [
      ...this.data.subscriptions.filter(
        (s) => s.device !== row.device && s.endpoint !== row.endpoint,
      ),
      row,
    ];
    this.save();
  }

  get stats(): Readonly<Record<string, number>> {
    return this.data?.stats ?? {};
  }
  /** U-49: replace the counters (saved with the file). */
  setStats(stats: Record<string, number>): void {
    if (!this.data) return;
    this.data.stats = stats;
    this.save();
  }

  /** Forget subscriptions matching `drop`; true when one went. */
  removeWhere(drop: (s: PushSubscriptionRow) => boolean): boolean {
    if (!this.data) return false;
    const kept = this.data.subscriptions.filter((s) => !drop(s));
    if (kept.length === this.data.subscriptions.length) return false;
    this.data.subscriptions = kept;
    this.save();
    return true;
  }

  private save(): void {
    try {
      writeJsonAtomic(this.file, this.data);
    } catch (err) {
      console.warn(`[agty push] could not save ${this.file}: ${errText(err)}`);
    }
  }
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

// ── RFC 8291 / 8292 ───────────────────────────────────────────

const hkdf = (ikm: Buffer, salt: Buffer, info: Buffer | string, len: number) =>
  Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from(info), len));

/**
 * RFC 8291 aes128gcm body for one subscription: header (salt, record size,
 * the sender's public key) and one record. `salt`/`sender` only for the
 * RFC's test vector.
 */
export function encryptPayload(
  plaintext: Buffer,
  p256dh: Buffer,
  authSecret: Buffer,
  test?: { salt: Buffer; sender: crypto.ECDH },
): Buffer {
  const sender = test?.sender ?? crypto.createECDH('prime256v1');
  if (!test) sender.generateKeys();
  const senderPublic = sender.getPublicKey();
  const shared = sender.computeSecret(p256dh);
  const ikm = hkdf(
    shared,
    authSecret,
    Buffer.concat([Buffer.from('WebPush: info\0'), p256dh, senderPublic]),
    32,
  );
  const salt = test?.salt ?? crypto.randomBytes(16);
  const cek = hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16);
  const nonce = hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const record = Buffer.concat([
    cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), // 2: the last record
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(senderPublic.length, 20);
  return Buffer.concat([header, senderPublic, record]);
}

/** RFC 8292 Authorization header for `endpoint`'s push service. */
export function vapidAuthorization(
  endpoint: string,
  vapid: Vapid,
  subject: string,
  now = Date.now(),
): string {
  const head = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64url(
    JSON.stringify({
      aud: new URL(endpoint).origin,
      exp: Math.floor(now / 1000) + VAPID_JWT_SEC,
      sub: subject,
    }),
  );
  const key = crypto.createPrivateKey({ key: vapid.privateKey, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), {
    key,
    dsaEncoding: 'ieee-p1363',
  });
  return `vapid t=${head}.${claims}.${b64url(sig)}, k=${vapid.publicKey}`;
}

/** What a device is shown: no transcript text, ever. */
export interface PushPayload {
  title: string;
  body: string;
  agentId: number | null;
  url: string;
  /** The notification's tag: the same event again replaces the one shown. */
  tag: string;
  /** When it happened: the service worker fills it into the body's time mark. */
  at?: number;
  /** A short-lived picture link (pushImage.ts) for a browser that shows one in a notification. */
  image?: string;
  /** "[사진]" / "[사진 N장]" in the device's language: the body's tail where the browser shows no picture. */
  imageLabel?: string;
}

export type PushResult = 'sent' | 'gone' | 'failed';

/** One POST, no retry. */
export async function sendPush(
  sub: Pick<PushSubscriptionRow, 'endpoint' | 'p256dh' | 'auth'>,
  payload: PushPayload,
  vapid: Vapid,
  subject: string,
  fetchFn: typeof fetch = fetch,
): Promise<PushResult> {
  if (!isHttpsUrl(sub.endpoint)) return 'failed';
  try {
    const res = await fetchFn(sub.endpoint, {
      method: 'POST',
      headers: {
        TTL: String(PUSH_TTL_SEC),
        Urgency: 'normal',
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        Authorization: vapidAuthorization(sub.endpoint, vapid, subject),
      },
      body: new Uint8Array(
        encryptPayload(Buffer.from(JSON.stringify(payload)), unb64(sub.p256dh), unb64(sub.auth)),
      ),
      redirect: 'error',
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    if (res.status === 404 || res.status === 410) return 'gone';
    if (res.ok) return 'sent';
    console.warn(`[agty push] push service answered ${res.status}`);
    return 'failed';
  } catch (err) {
    console.warn(`[agty push] push failed: ${err instanceof Error ? err.name : 'error'}`);
    return 'failed';
  }
}

function isHttpsUrl(s: string): boolean {
  try {
    return new URL(s).protocol === 'https:';
  } catch {
    return false;
  }
}

/** A pushSubscribe's fields, checked; null when malformed. */
export function parsePushSubscribe(
  msg: Record<string, unknown>,
): Pick<
  PushSubscriptionRow,
  'endpoint' | 'p256dh' | 'auth' | 'kinds' | 'off' | 'subagents' | 'remoteTurnEnds' | 'lang'
> | null {
  const { endpoint, p256dh, auth, kinds, kindsOff, subagents, remoteTurnEnds, lang } = msg;
  if (typeof endpoint !== 'string' || endpoint.length > ENDPOINT_MAX || !isHttpsUrl(endpoint))
    return null;
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return null;
  const key = unb64(p256dh);
  if (key.length !== 65 || key[0] !== 4 || unb64(auth).length !== 16) return null;
  if (!Array.isArray(kinds) || typeof subagents !== 'boolean') return null;
  if (remoteTurnEnds !== undefined && typeof remoteTurnEnds !== 'boolean') return null;
  if (kindsOff !== undefined && !Array.isArray(kindsOff)) return null;
  return {
    endpoint,
    p256dh,
    auth,
    kinds: KINDS.filter((k) => kinds.includes(k)),
    ...(kindsOff && { off: KINDS.filter((k) => kindsOff.includes(k)) }),
    subagents,
    remoteTurnEnds: remoteTurnEnds !== false,
    ...(lang === 'en' && { lang }),
  };
}

// ── The service ───────────────────────────────────────────────

/** What a turn end's push needs to know of the turn that ended. */
export interface TurnInfo {
  room: RoomRef | null;
  text: string | null;
  /** The files that message carries (their outbox copies). */
  attachments?: ChatAttachment[];
}

export interface PushServiceOptions {
  store: PushStore;
  agents: AgentStateStore;
  /**
   * When this socket's page last reported "showing" (T-0025 visibility, repeated while it shows,
   * U-49); null when it is hidden or not a viewer. A device is looking only through a page that
   * said so within LOOKING_FRESH_MS: a suspended phone page keeps its socket but stops reporting.
   */
  lookedAt(send: WsSend): number | null;
  /** Character `id`'s name and kind ('teammate' and 'subagent' are noise for turn ends). */
  describe(id: number): {
    name: string;
    who: string;
    remote?: boolean;
    /** T-0043: it is a lead (its notice opens its conversation); its session is a background one. */
    lead?: boolean;
    background?: boolean;
    /** The title of the Task it works on now: what its turn end says it finished. */
    task?: string | null;
  } | null;
  /** The character of a project (a feed event names it). */
  agentIdOf(name: string): number | null;
  /**
   * Character `id`'s newest turn: the room whose post it answers (C3; null: a one-to-one turn) and
   * the text of its last assistant message (U-49; null: none). A turn end of a room turn notifies
   * the room, never the character's conversation. Asked only when a push has someone to go to;
   * may answer later (a transcript read).
   */
  turn?(id: number): TurnInfo | Promise<TurnInfo>;
  fetchFn?: typeof fetch;
  /** The picture links of this daemon's pushes (the HTTP route serves the same instance). */
  images?: PushImages;
}

/**
 * Who is connected from which device, the subscriptions' messages, and the
 * pushes: listens to the office's broadcasts (agentStatus waiting,
 * agentToolPermission, officeEvent job_end/codex_end).
 */
export class PushService {
  private readonly deviceOf = new Map<WsSend, string>();
  /** device -> kind:target -> when it last went out (the cooldown). */
  private readonly last = new Map<string, Map<string, number>>();
  /** device -> when its last turn-end push went out (the burst window). */
  private readonly lastTurnEnd = new Map<string, number>();
  private skipped = 0;
  private skipLoggedAt = -Infinity;
  /** tag -> the last message pushed under it (PUSH_REPEAT_MS). */
  private readonly lastReply = new Map<string, { body: string; at: number }>();
  readonly images: PushImages;
  private stats: Record<string, number>;
  private statsTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly onBroadcast = (m: Record<string, unknown>) => this.broadcast(m);

  constructor(private readonly opts: PushServiceOptions) {
    this.images = opts.images ?? new PushImages();
    this.stats = { ...opts.store.stats };
    opts.agents.on('broadcast', this.onBroadcast);
  }

  dispose(): void {
    this.opts.agents.off('broadcast', this.onBroadcast);
    if (this.statsTimer) {
      clearTimeout(this.statsTimer);
      this.statsTimer = null;
      this.opts.store.setStats(this.stats);
    }
  }

  /** U-49: what went out and what was left, for `agty doctor` (push.json, at most once a minute). */
  private count(key: string): void {
    this.stats[key] = (this.stats[key] ?? 0) + 1;
    if (this.statsTimer) return;
    this.statsTimer = setTimeout(() => {
      this.statsTimer = null;
      this.opts.store.setStats(this.stats);
    }, STATS_SAVE_MS);
    this.statsTimer.unref();
  }

  /** A device or session is gone: its subscription goes with it. */
  useAuth(auth: StandaloneAuth): void {
    // Composed, never replaced: a revoke must still end that device's shells (T-0052).
    const previous = auth.onRowGone;
    auth.onRowGone = (id) => {
      previous?.(id);
      if (this.opts.store.removeWhere((s) => s.device === id))
        console.log('[agty push] subscription of a revoked device removed');
    };
    // O3: composed too; the toast and the audit line stay where they are.
    const previousEvent = auth.onDeviceEvent;
    auth.onDeviceEvent = (event) => {
      previousEvent?.(event);
      this.notifyDevice(event);
    };
  }

  /**
   * O3 (T16): a device came in. Every OTHER subscribed device is told, whatever
   * its notice settings, cooldown or visible page say, and the new device's own
   * subscription (under its device id or the session it came through) never is.
   * Nothing the new device sent is in the text but its masked name.
   */
  notifyDevice(event: DeviceEvent): void {
    const { store } = this.opts;
    const vapid = store.vapid;
    if (!vapid) return;
    const payload = (lang: TextLang): PushPayload => ({
      title: `${DEVICE_ICON} ${textIn(lang, DEVICE_PUSH_TITLE[event.event] ?? DEVICE_PUSH_TITLE.new)}: ${cleanAuditText(event.label)}`,
      body: [
        textIn(lang, DEVICE_PUSH_KIND[event.kind] ?? DEVICE_PUSH_KIND.unknown),
        PUSH_TIME_MARK,
        ...(event.via && DEVICE_PUSH_VIA[event.via] ? [textIn(lang, DEVICE_PUSH_VIA[event.via])] : []),
      ].join(' · '),
      agentId: null,
      url: noticeUrl({ open: 'security' }),
      // One per event: a later notice never replaces this one in the tray.
      tag: `device:${event.id}:${event.at}`,
      at: event.at,
    });
    for (const sub of store.list()) {
      // A new device's own row is never told. For a replaced key or an added passkey the row IS the
      // device that already existed (its old browser, or a stolen cookie's victim): only the session
      // that just did it is left out.
      if (event.handle !== undefined && sub.device === event.handle) continue;
      if (sub.device === event.id && (event.event === 'new' || event.event === 'unknown')) continue;
      void sendPush(sub, payload(sub.lang ?? 'ko'), vapid, store.subject, this.opts.fetchFn).then((result) => {
        if (result === 'gone' && store.removeWhere((s) => s.endpoint === sub.endpoint))
          console.log('[agty push] subscription expired at the push service: removed');
      });
    }
  }

  opened(send: WsSend, device: string | undefined): void {
    if (device) this.deviceOf.set(send, device);
  }
  closed(send: WsSend): void {
    this.deviceOf.delete(send);
  }

  ready(send: WsSend): void {
    send({ ...this.state(send) });
  }

  private state(send: WsSend, error: string | null = null) {
    const { store } = this.opts;
    const device = this.deviceOf.get(send);
    return {
      type: 'pushState',
      available: store.available && device !== undefined,
      publicKey: store.vapid?.publicKey ?? null,
      subscribed: device !== undefined && store.get(device) !== undefined,
      error,
    };
  }

  /** pushSubscribe / pushUnsubscribe; false for any other message. */
  onClientMessage(msg: Record<string, unknown>, send: WsSend, privileged: boolean): boolean {
    if (msg.type !== 'pushSubscribe' && msg.type !== 'pushUnsubscribe') return false;
    const device = this.deviceOf.get(send);
    const { store } = this.opts;
    if (!privileged || !device || !store.available) {
      send(this.state(send, koText('push_not_allowed')));
      return true;
    }
    if (msg.type === 'pushUnsubscribe') {
      store.removeWhere((s) => s.device === device);
      send(this.state(send));
      return true;
    }
    const sub = parsePushSubscribe(msg);
    if (!sub) {
      console.warn('[agty push] malformed pushSubscribe dropped');
      send(this.state(send, koText('push_registration_invalid')));
      return true;
    }
    store.set({ ...sub, device, createdAt: Date.now() });
    console.log('[agty push] a device subscribed');
    send(this.state(send));
    return true;
  }

  /** Devices with a Web Push subscription (the device list shows it). */
  subscribedDevices(): ReadonlySet<string> {
    return new Set(this.opts.store.list().map((s) => s.device));
  }

  /** A notice that had nobody to go to: one log line per PUSH_SKIP_LOG_MS, counting the rest. */
  private noteSkipped(reason: string, now: number): void {
    this.skipped++;
    if (now - this.skipLoggedAt < PUSH_SKIP_LOG_MS) return;
    console.warn(`[agty push] ${this.skipped} notice(s) not pushed: ${reason}`);
    this.skipped = 0;
    this.skipLoggedAt = now;
  }

  private deviceVisible(device: string, now: number): boolean {
    for (const [send, d] of this.deviceOf) {
      if (d !== device) continue;
      const at = this.opts.lookedAt(send);
      if (at !== null && now - at < LOOKING_FRESH_MS) return true;
    }
    return false;
  }

  /**
   * Character id -> the one-line description of its newest tool call: what a turn end names when
   * no Task does. ponytail: only a description the call gave itself; the screen's own phrase for
   * the activity is webview-only (ez rules), so a push without both keeps the plain turn end.
   */
  private readonly lastDoing = new Map<number, string>();
  /** WAITING-PERSIST: characters whose current turn already buzzed (a turn end or its question),
   *  until they go on: one question turn is one push, whichever of Stop and turn_duration says it. */
  private readonly turnPushed = new Set<number>();

  private broadcast(m: Record<string, unknown>): void {
    if (m.type === 'agentToolStart' && typeof m.id === 'number' && typeof m.desc === 'string' && m.desc)
      this.lastDoing.set(m.id, m.desc);
    if (m.type === 'agentStatus' && typeof m.id === 'number' && m.status !== 'waiting') {
      // a real turn boundary (the last turn buzzed): its end names its own call, never the last turn's.
      // Not on every active: the hook path sends the tool start and then active within one turn.
      if (this.turnPushed.delete(m.id)) this.lastDoing.delete(m.id);
    } else if (m.type === 'agentStatus' && m.status === 'waiting' && typeof m.id === 'number') {
      if (m.restored === true) return; // a question given back after a restart: shown, not pushed
      if (m.question === true) {
        if (this.turnPushed.has(m.id)) return;
        this.turnPushed.add(m.id);
        this.notifyAgent(m.id, 'question', undefined, true);
      } else if (m.awaitingInput !== true) {
        this.turnPushed.add(m.id);
        this.notifyAgent(m.id, 'turnEnd');
      }
    } else if (m.type === 'agentClosed' && typeof m.id === 'number') {
      this.turnPushed.delete(m.id);
      this.lastDoing.delete(m.id);
    } else if (m.type === 'agentToolPermission' && typeof m.id === 'number') {
      // PERM-PROMPT: a sub-agent's dialog names it (its staff name).
      this.notifyAgent(m.id, 'permission', typeof m.asker === 'string' ? m.asker : undefined);
    } else if (
      m.type === 'officeEvent' &&
      (m.kind === 'delegation_approval' || m.kind === 'delegation_start_failed') &&
      typeof m.name === 'string' &&
      typeof m.summary === 'string'
    ) {
      // ponytail: both kinds share one rule (permission cause, same cooldown); split them if the owner wants one off alone.
      // C6, as the screen's own ask (notices.ts): the owner has to act, in that project's 작업실.
      this.notify('permission', this.opts.agentIdOf(m.name), m.name, m.summary, 'orchestrator', false, Date.now(), {
        target: { open: 'workbench', project: m.name },
      });
    } else if (
      m.type === 'officeEvent' &&
      (m.kind === 'send_input_wait' || m.kind === 'send_held') &&
      typeof m.name === 'string' &&
      typeof m.summary === 'string'
    ) {
      // T-165: messages wait on an input box only someone at that terminal can clear: an ask that opens the agent.
      // T-290: the same for a dialog on its terminal (send_held).
      const agentId = this.opts.agentIdOf(m.name);
      this.notify('permission', agentId, m.name, m.summary, 'orchestrator', false, Date.now(), {
        target: agentId === null ? { open: 'office' } : { open: 'agent', agentId },
      });
    } else if (
      m.type === 'officeEvent' &&
      (m.kind === 'job_end' || m.kind === 'codex_end' || m.kind === 'orch_giveup') &&
      typeof m.summary === 'string'
    ) {
      const name = typeof m.name === 'string' ? m.name : koText('work_default');
      const event = { kind: m.kind, ref: typeof m.ref === 'string' ? m.ref : null };
      const agentId = this.opts.agentIdOf(name);
      this.notify('job', agentId, name, m.summary, 'orchestrator', false, Date.now(), {
        // T-0091: the engine gave up on a session: its character, not a job.
        target:
          m.kind === 'orch_giveup'
            ? agentId === null
              ? { open: 'office' }
              : { open: 'agent', agentId }
            : noticeTarget({ cause: 'job', agentId, event }),
      });
    }
  }

  private notifyAgent(
    id: number,
    cause: Exclude<NoticeCause, 'job' | 'reply'>,
    asker?: string,
    /** The turn ended on a question: its text and room, like a turn end, worded as a question. */
    asked = false,
  ): void {
    const d = this.opts.describe(id);
    if (!d) return;
    const now = Date.now();
    if (asker) {
      // ponytail: the Korean staff name in every language (textIn swaps the words around it).
      const text = koText('cause_permission_sub', { sub: staffName(asker, 'ko') });
      return this.deliverTurnEnd(id, d, cause, now, null, undefined, text);
    }
    const none: TurnInfo = { room: null, text: null };
    const turn = (cause === 'turnEnd' || asked) && this.hasAudience() ? (this.opts.turn?.(id) ?? none) : none;
    if (turn instanceof Promise) {
      void turn.then(
        (r) => this.deliverAgent(id, d, cause, now, r, asked),
        () => this.deliverAgent(id, d, cause, now, none, asked),
      );
      return;
    }
    this.deliverAgent(id, d, cause, now, turn, asked);
  }

  /** Someone could be pushed to at all (checked before any transcript is read for a turn end). */
  private hasAudience(): boolean {
    const { store } = this.opts;
    return store.vapid !== null && store.list().length > 0;
  }

  private deliverAgent(
    id: number,
    d: NonNullable<ReturnType<PushServiceOptions['describe']>>,
    cause: Exclude<NoticeCause, 'job' | 'reply'>,
    now: number,
    { room, text, attachments }: TurnInfo,
    asked = false,
  ): void {
    // U-49: a turn that ended with text for the user is that message, in place of the generic
    // turn end (one buzz). Asks stay asks, except a turn that ended on a question (WAITING-PERSIST):
    // its words are the ask, opening the same chat or room, to every device.
    const preview =
      cause === 'turnEnd' || asked ? (replyPreview(text) ?? attachmentLabel(attachments)) : null;
    if (preview) {
      const target: NoticeTarget = room
        ? room.id
          ? { open: 'room', room: room.id }
          : { open: 'office' }
        : noticeTarget({ cause: 'reply', agentId: id, lead: d.lead ? d.name : null, at: now });
      const sender = room ? `${room.name} · ${d.name}` : d.name;
      if (asked) {
        this.notify('question', room ? null : id, sender, preview, d.who, d.remote, now, {
          target,
          ...(room && { key: `${room.post ?? room.id ?? room.name}:${d.name}` }),
          files: attachments,
        });
        return;
      }
      this.notify('reply', room ? null : id, sender, preview, d.who, d.remote, now, {
        target,
        devices: (s) => kindOn(s, 'reply'),
        files: attachments,
      });
      // A device with 메시지 off still gets the turn end, as on the screen.
      this.deliverTurnEnd(id, d, cause, now, room, (s) => !kindOn(s, 'reply'));
      return;
    }
    this.deliverTurnEnd(id, d, cause, now, room);
  }

  private deliverTurnEnd(
    id: number,
    d: NonNullable<ReturnType<PushServiceOptions['describe']>>,
    cause: Exclude<NoticeCause, 'job' | 'reply'>,
    now: number,
    room: RoomRef | null,
    devices?: (s: PushSubscriptionRow) => boolean,
    text = cause === 'turnEnd'
      ? turnEndText({ task: d.task, doing: this.lastDoing.get(id) })
      : CAUSE_TEXT[cause],
  ): void {
    // ROOM-NOTICE: a room turn's end is the MEMBER's, in the room ("<room> · <member>", the room
    // thread opens): one per member and post (the cooldown folds a repeat), so two members
    // answering one post are two notices. Asks (a question, a permission) stay the character's.
    if (room) {
      this.notify(cause === 'question' ? 'question' : 'turnEnd', null, `${room.name} · ${d.name}`, text, d.who, d.remote, now, {
        target: room.id ? { open: 'room', room: room.id } : { open: 'office' },
        key: `${room.post ?? room.id ?? room.name}:${d.name}`,
        devices,
      });
      return;
    }
    const target = noticeTarget({
      cause,
      agentId: id,
      lead: d.lead ? d.name : null,
      background: d.background,
      at: now,
    });
    this.notify(cause, id, d.name, text, d.who, d.remote, now, { target, devices });
  }

  /** Push one notice to every subscribed device that is not looking. */
  notify(
    cause: NoticeCause,
    agentId: number | null,
    name: string,
    text: string,
    who: string,
    remote = false,
    now = Date.now(),
    /** Where its click opens (T-0043); the character when absent. */
    opts: {
      target?: NoticeTarget;
      /** C3: what one notice is about, for a notice with no character (a room's post): its cooldown key. */
      key?: string;
      /** Only these devices (U-49: who wants the message, who the plain turn end). */
      devices?: (s: PushSubscriptionRow) => boolean;
      /** The files the message carries: a picture is offered to the notification, and counted in its text. */
      files?: ChatAttachment[];
    } = {},
  ): void {
    const { store } = this.opts;
    const vapid = store.vapid;
    if (!vapid) return this.noteSkipped('push is off on this host', now);
    if (store.list().length === 0)
      return this.noteSkipped('no device has push notifications on', now);
    const pushTarget =
      opts.target ??
      (agentId === null ? ({ open: 'office' } as const) : { open: 'agent' as const, agentId });
    const payload: PushPayload = {
      // A message is titled by its sender alone; the other notices lead with their kind's icon.
      title: cause === 'reply' ? name : `${NOTICE_ICON[cause]} ${name}`,
      body: text,
      agentId,
      url: noticeUrl(pushTarget),
      tag: pushTag(cause, agentId, name, pushTarget),
    };
    const label = opts.files ? photoLabel(opts.files) : null;
    if (label) {
      const first = opts.files!.find((f) => f.path && f.type?.startsWith('image/'));
      const image = first?.path ? this.images.mint(first.path) : null;
      if (image) payload.image = image;
    }
    const sends: Promise<PushResult>[] = [];
    const left = (why: string) => {
      this.count(`skipped.${cause}.${why.replace(/ /g, '-')}`);
      this.noteSkipped(`${cause}: ${why}`, now);
    };
    if (cause === 'reply') {
      const before = this.lastReply.get(payload.tag);
      if (before && before.body === text && Math.abs(now - before.at) < PUSH_REPEAT_MS)
        return left('repeat');
      if (this.lastReply.size > 200) this.lastReply.clear();
      this.lastReply.set(payload.tag, { body: text, at: now });
    }
    for (const sub of store.list().filter(opts.devices ?? (() => true))) {
      if (this.deviceVisible(sub.device, now)) {
        left('device looking');
        continue;
      }
      const rules = {
        kinds: Object.fromEntries(KINDS.map((k) => [k, kindOn(sub, k)])) as Record<
          NoticeKind,
          boolean
        >,
        subagents: sub.subagents,
        remoteTurnEnds: sub.remoteTurnEnds,
      };
      let last = this.last.get(sub.device);
      if (!last) this.last.set(sub.device, (last = new Map()));
      const target = agentId !== null ? String(agentId) : opts.key ? `room:${opts.key}` : name;
      const verdict = noticeVerdict(
        { cause, target, who, remote, at: now },
        rules,
        last,
        false,
        true,
      );
      if (verdict !== 'loud') {
        left(verdict === 'off' ? 'switched off here' : 'cooldown');
        continue;
      }
      if (cause === 'turnEnd' && !opts.key) {
        // A room member's turn end is its own notice (like its text reply), never part of a burst.
        const prev = this.lastTurnEnd.get(sub.device);
        if (prev !== undefined && now - prev < PUSH_COALESCE_MS) {
          left('burst'); // the burst's one buzz went out
          continue;
        }
        this.lastTurnEnd.set(sub.device, now);
      }
      sends.push(
        sendPush(sub, { ...payload, body: textIn(sub.lang ?? 'ko', payload.body), ...(label && { imageLabel: textIn(sub.lang ?? 'ko', label) }) }, vapid, store.subject, this.opts.fetchFn).then((result) => {
          if (result === 'gone' && store.removeWhere((s) => s.endpoint === sub.endpoint))
            console.log('[agty push] subscription expired at the push service: removed');
          return result;
        }),
      );
    }
    if (!sends.length) return;
    // One line per batch, no content: whether pushes go out is visible in `agty logs`.
    void Promise.all(sends).then((results) => {
      const ok = results.filter((r) => r === 'sent').length;
      const bad = results.length - ok;
      for (let i = 0; i < results.length; i++)
        this.count(`${results[i] === 'sent' ? 'sent' : 'failed'}.${cause}`);
      console.log(`[agty push] sent ${cause} to ${ok} device(s)${bad ? `, ${bad} failed` : ''}`);
    });
  }
}
