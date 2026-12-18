/**
 * T-351: what the phone's 이 폰 zone says. `outside`: this phone is on the outside address.
 * `moved`: the office's address is another one this keyed phone can move to (`lostKey`: that move
 * failed because this browser does not hold the device key). `other`: anything else, where the
 * zone keeps the T-342 sentence of 지금.
 */
export type PhoneState = 'outside' | 'moved' | 'lostKey' | 'other';

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/** This device can move: it has a device key and the server named another address (`here`: this page's origin). */
export const canMoveFrom = (
  me: { moveTo: string | null; deviceId?: string | null } | null,
  here: string,
) => {
  const target = me?.moveTo && me.deviceId ? originOf(me.moveTo) : null;
  return !!target && target !== here;
};

export function phoneState(
  here: string,
  outside: string | null,
  me: { moveTo: string | null; deviceId?: string | null } | null,
  lostKey: boolean,
): PhoneState {
  if (outside && originOf(outside) === here) return 'outside';
  if (canMoveFrom(me, here)) return lostKey ? 'lostKey' : 'moved';
  return 'other';
}
