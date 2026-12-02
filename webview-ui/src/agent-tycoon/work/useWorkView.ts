import { useEffect, useState } from 'react';

import { transport } from '../../transport/index.js';
import type { WorkRef } from '../temps.js';
import { applyContent, EMPTY, viewMessage, type WorkSnapshot } from './workStore.js';

/** One work view, watched while it is on screen and `on`: its items as they come (nothing once it is off). */
export function useWorkView({ kind, agentId, id }: WorkRef, on: boolean): WorkSnapshot {
  const [snap, setSnap] = useState<WorkSnapshot>(EMPTY);
  useEffect(() => {
    if (!on) return;
    const ref = { kind, agentId, id };
    setSnap({ ...EMPTY, open: { ref, kind: 'subagent', name: '', leadId: agentId ?? null, model: null, modelId: null } });
    const off = transport.onMessage((m) => {
      if (m.type === 'workContent') setSnap((s) => applyContent(s, m));
    });
    transport.send(viewMessage(ref, true));
    return () => {
      off();
      transport.send(viewMessage(ref, false));
    };
  }, [kind, agentId, id, on]);
  return snap;
}
