import { describe, expect, it } from 'vitest';

import { isFeedNoise } from './feedNoise.js';

describe('the shared feed-noise filter', () => {
  it('drops sends and queue plumbing, keeps real news', () => {
    expect(['send', 'send_hold', 'inbox_deliver'].every(isFeedNoise)).toBe(true);
    expect(['job_end', 'token_guard', 'send_stuck'].some(isFeedNoise)).toBe(false);
  });
});
