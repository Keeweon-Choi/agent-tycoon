/** The feed's rows that are no news (the 현황판's feed and the lobby board skip them). Pure. */

/** Plumbing of the owner's own messages (holding, editing, cancelling a queued one): never news.
 *  `token_guard` and `send_stuck` stay: a blocked input or a stuck pane is a defect the owner should see. */
export const QUEUE_NOISE: ReadonlySet<string> = new Set([
  'send_hold',
  'send_edit',
  'send_cancel',
  'inbox_deliver',
]);

/** Feed rows that are not news: the owner's and the agents' sends (the conversation shows them) and the queue plumbing. */
export const isFeedNoise = (kind: string): boolean => kind === 'send' || QUEUE_NOISE.has(kind);
