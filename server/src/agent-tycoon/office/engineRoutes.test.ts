import { expect, it, vi } from 'vitest';

import type { Engine } from '../engine/engine.js';
import { engineRoutes } from './engineRoutes.js';

it("S1: an import hands the engine the socket's step-up standing, as an engineAction does", async () => {
  const importProjects = vi.fn(async (requestId: string) => ({ type: 'projectImportResult', requestId, rows: [] }));
  const sent: unknown[] = [];
  const stepUp = { remote: true, fresh: () => false };
  const rows = [{ folder: '/w/a', name: 'a', room: 'projects', resume: false, start: true }];
  engineRoutes(
    { type: 'projectImport', requestId: 'i1', folder: '/w', rows },
    { send: (m) => sent.push(m), privileged: true, stepUp },
    { engine: { importProjects } as unknown as Engine, jobs: null, readOnly: false, home: '/h' },
  );
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(importProjects).toHaveBeenCalledWith('i1', '/w', rows, true, stepUp);
});
