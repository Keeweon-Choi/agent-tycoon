import { describe, expect, it } from 'vitest';

import { canMoveFrom, phoneState } from './phoneAccess.js';

const IP = 'https://203.0.113.24';
const DUCK = 'https://myoffice.duckdns.org/k3v9q2x7';
const keyed = { moveTo: DUCK, deviceId: 'dev' };

describe('phoneState (T-351)', () => {
  it('a phone on the outside address is told so, whatever the server names', () => {
    expect(phoneState(IP, `${IP}/k3v9q2x7/`, { moveTo: null, deviceId: 'dev' }, false)).toBe(
      'outside',
    );
    expect(phoneState('https://myoffice.duckdns.org', DUCK, keyed, true)).toBe('outside');
  });

  it('the office moved: a keyed phone on the old address gets the move, and a lost key says so', () => {
    expect(phoneState(IP, DUCK, keyed, false)).toBe('moved');
    expect(phoneState(IP, DUCK, keyed, true)).toBe('lostKey');
    expect(phoneState(IP, null, keyed, false)).toBe('moved');
  });

  it('anything else keeps the T-342 sentence: no key, no address named, already there, unreadable', () => {
    expect(phoneState(IP, DUCK, { ...keyed, deviceId: null }, false)).toBe('other');
    expect(phoneState(IP, DUCK, { moveTo: null, deviceId: 'dev' }, true)).toBe('other');
    expect(phoneState(IP, null, null, false)).toBe('other');
    expect(phoneState(IP, 'not a url', { moveTo: `${IP}/x`, deviceId: 'dev' }, false)).toBe(
      'other',
    );
  });

  it('canMoveFrom: the move needs the key and another, readable origin', () => {
    expect(canMoveFrom(keyed, IP)).toBe(true);
    expect(canMoveFrom(keyed, 'https://myoffice.duckdns.org')).toBe(false);
    expect(canMoveFrom({ moveTo: 'not a url', deviceId: 'dev' }, IP)).toBe(false);
    expect(canMoveFrom(null, IP)).toBe(false);
  });
});
