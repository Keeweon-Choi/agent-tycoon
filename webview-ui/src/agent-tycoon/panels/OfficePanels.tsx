import { useEffect, useState } from 'react';

import type { ToolActivity } from '../../office/types.js';
import { AddDeviceButton } from '../auth/AddDevice.js';
import { ActivityLegend } from '../ez/ActivityLegend.js';
import { FileExplorer } from '../files/FileExplorer.js';
import { FloorPicker } from '../FloorControls.js';
import type { OfficePanel } from '../format.js';
import { HeatGauge, JobCounter } from '../game/GameHud.js';
import { GameOptions } from '../GameOptions.js';
import { HostClock } from '../HostClock.js';
import { TerminalWorkspace } from '../terminal/TerminalWorkspace.js';
import { useToastTop } from '../toastSlot.js';
import { RunsPanel } from './RunsPanel.js';
import { SummaryPanel } from './SummaryPanel.js';
import { TimelinePanel } from './TimelinePanel.js';

export type { OfficePanel } from '../format.js';

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

export function OfficePanelContent({
  panel,
  agentTools,
  mobile = false,
  keyboardOpen = false,
}: {
  panel: Exclude<OfficePanel, 'dev'>;
  agentTools: Record<number, ToolActivity[]>;
  /** The phone's panel (T-0052: the terminal's key bar). */
  mobile?: boolean;
  keyboardOpen?: boolean;
}) {
  const now = useNow();
  if (panel === 'terminal')
    return <TerminalWorkspace mobile={mobile} keyboardOpen={keyboardOpen} />;
  if (panel === 'status') return <SummaryPanel agentTools={agentTools} now={now} />;
  if (panel === 'runs') return <RunsPanel />;
  if (panel === 'timeline') return <TimelinePanel agentTools={agentTools} />;
  return <FileExplorer />;
}

/**
 * The phone's top bar (owner 10-24): only the floor, the clock and 설정 stay on top. 기기 추가,
 * 보안 and 범례 moved into 설정, two taps away: 기기 추가 under 연결, 범례 under 화면, 보안 is
 * its own tab (UI-FONT: they were a second row that looked like the tab row).
 */
export function MobileTopBar() {
  const bar = useToastTop<HTMLDivElement>();
  return (
    <div
      ref={bar}
      className="pixel-panel shrink-0 grid grid-cols-[minmax(min-content,1fr)_auto_minmax(min-content,1fr)] items-center gap-8 min-w-0 pt-[calc(var(--agty-safe-top)+4px)] pb-8 pl-[calc(var(--agty-safe-left)+8px)] pr-[calc(var(--agty-safe-right)+8px)]"
      data-testid="mobile-top-bar"
    >
      {/* GAME-UI-1 (07): the job chip, and the heat only when it is hot. */}
      <div className="flex items-center gap-4 min-w-0">
        <FloorPicker />
        <JobCounter chip />
        <HeatGauge chip />
      </div>
      <HostClock size="text-sm" game />
      {/* 44×44 for the thumb. The bar pads its bottom like its ends (T-111: the buttons touched its border). */}
      <div className="flex justify-end [&>button]:min-h-44 [&>button]:min-w-44 [&>button]:justify-center">
        <GameOptions
          phoneRows={{
            access: <AddDeviceButton zIndex={62} />,
            display: <ActivityLegend zIndex={62} />,
          }}
        />
      </div>
    </div>
  );
}
