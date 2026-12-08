/** T-255: the 꿈 풍선 switch, on by default, per browser (the gameMotion.ts pattern). */
import { useSyncExternalStore } from 'react';

export const DREAM_BUBBLE_KEY = 'agty.dream-bubble';

let on = (() => {
  try {
    return localStorage.getItem(DREAM_BUBBLE_KEY) !== 'off';
  } catch {
    return true;
  }
})();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const dreamBubbleOn = () => on;
export const useDreamBubble = () => useSyncExternalStore(subscribe, dreamBubbleOn);

export function setDreamBubble(next: boolean): void {
  on = next;
  try {
    localStorage.setItem(DREAM_BUBBLE_KEY, next ? 'on' : 'off');
  } catch {
    // Private mode: this visit still remembers it.
  }
  for (const l of listeners) l();
}
