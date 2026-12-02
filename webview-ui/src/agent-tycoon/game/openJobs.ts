import { showOffice } from '../hud/hudStore.js';
import { setRunsPick, setRunsProject, setTimelineSpan } from '../panels/runsFilter.js';

/** The 현황판's 실행 tab on every project (the job chip, the control center's 실행 중, the 실행 중 card). */
export function openJobs(): void {
  setRunsProject(null);
  showOffice('runs');
}

/** The 실행 tab on one project (the 요약's and the 프로젝트 tab's run chips, 실행 탭에서 보기). */
export function openRunsOf(project: string): void {
  setRunsProject(project);
  showOffice('runs');
}

/** The 실행 tab on one project with one of its runs picked (the 프로젝트 tab's 지금 움직이는 것); a phone opens the run's page. */
export function openRun(project: string, key: string, phone: boolean): void {
  setRunsProject(project);
  setRunsPick(key, phone);
  showOffice('runs');
}

/** The 타임라인 tab at 오늘 on one project (T-231: the messenger's 타임라인에서 더 보기). */
export function openTimelineToday(project: string): void {
  setRunsProject(project);
  setTimelineSpan('today');
  showOffice('timeline');
}
