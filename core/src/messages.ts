/**
 * AUTO-GENERATED FROM core/asyncapi.yaml. DO NOT EDIT MANUALLY.
 *
 * Run `npm run asyncapi:generate` to regenerate.
 *
 * Source of truth: the yaml at core/asyncapi.yaml.
 * Editors and clients in any language can consume the spec directly.
 */

export type ServerMessage =
  | ProviderCapabilities
  | AgentCreated
  | AgentClosed
  | AgentSelected
  | ExistingAgents
  | AgentStatus
  | AgentToolStart
  | AgentToolDone
  | AgentToolsClear
  | AgentToolPermission
  | AgentToolPermissionClear
  | SubagentToolStart
  | SubagentToolDone
  | SubagentClear
  | SubagentToolPermission
  | AgentTeamInfo
  | AgentContextUsage
  | AgentCompactions
  | LayoutLoaded
  | FurnitureAssetsLoaded
  | CharacterSpritesLoaded
  | FloorTilesLoaded
  | WallTilesLoaded
  | CarpetTilesLoaded
  | OfficeAccess
  | SettingsLoaded
  | BypassPermissionsUpdated
  | HooksStatus
  | HooksConsentRequest
  | ExternalAssetDirectoriesUpdated
  | AreaMappingsLoaded
  | DirectoriesLoaded
  | DirectorySaved
  | DirectoryRejected
  | DirectorySuggestions
  | TerminalAvailability
  | TerminalSessionOpened
  | TerminalSessionClosed
  | AgentDiagnostics
  | CharacterPresets
  | CharacterRefused
  | CharacterParts
  | DeviceApprovalRequest
  | DeviceApprovalClosed
  | NewDeviceLogin
  | ShellNotice
  | RepoState
  | RepoDiff
  | RepoWorktreeDetail
  | RepoActionResult
  | ReviewNotes
  | ReviewNoteResult
  | ReviewSendResult
  | RepoMergeCheckResult
  | RepoConflictsResult
  | RepoCleanupListResult
  | DevroomStats
  | DevroomSettings
  | PreviewOpen
  | OfficeSnapshot
  | CodexTasks
  | TempStaff
  | SubagentRuns
  | RunHistoryResult
  | OfficeJobs
  | HwSample
  | DiskUsage
  | HwSensorToolState
  | AgentCliUpdateState
  | UsageState
  | CodexUsageCheckResult
  | AgentCliState
  | AgentRules
  | NewAgentPermission
  | GpuBoard
  | OfficeEvent
  | StatusOutput
  | ChatTranscript
  | ChatHistoryResult
  | ChatSearchResult
  | ChatSearchAllResult
  | ChatFilesResult
  | WorkContent
  | SubagentTaskResult
  | ChatSendResult
  | ChatPendingResult
  | ChatWakeResult
  | PermissionAnswerResult
  | SlashCommandsList
  | SideAnswer
  | MessengerContacts
  | GroupRooms
  | GroupTimeline
  | GroupActionResult
  | GroupThreadResult
  | EzRules
  | EngineState
  | EngineActionResult
  | EngineMoveAllResult
  | ProjectScanResult
  | EngineInheritableResult
  | ProjectImportResult
  | ProjectImportSuggestion
  | ProjectRepoResult
  | ProjectRepoProgress
  | JobActionResult
  | RunScriptsResult
  | JobStartResult
  | ViewerVisibilityAck
  | BuildingState
  | HostInfo
  | FolderList
  | PushState
  | WhiteboardMemos
  | PinnedConversations
  | Parties
  | GoneConversationDeleteResult
  | OfficeBackground
  | TaskBoard
  | TaskBoardDelta
  | TaskReleasesResult
  | DelegationApprovals
  | TrackedItems
  | TrackingSources
  | SpecChanged
  | StreetState
  | StreetEnterResult;

export type ClientMessage =
  | WebviewReady
  | LaunchAgent
  | FocusAgent
  | CloseAgent
  | SaveAgentSeats
  | SaveLayout
  | SetSoundEnabled
  | SetLastSeenVersion
  | SetAlwaysShowLabels
  | SetGhostHeadlessAgents
  | SetHooksEnabled
  | HooksConsentResponse
  | SetHooksInfoShown
  | SetWatchAllSessions
  | ExportLayout
  | ImportLayout
  | OpenSessionsFolder
  | AddExternalAssetDirectory
  | RemoveExternalAssetDirectory
  | SaveAreaMappings
  | SetShowAreas
  | SetBypassPermissions
  | SetShowHostDirectories
  | SaveDirectory
  | RemoveDirectory
  | RequestDirectorySuggestions
  | RequestDiagnostics
  | SetCharacter
  | RepoView
  | RepoDiffRequest
  | RepoWorktreeRequest
  | RepoAction
  | ReviewNotesRequest
  | ReviewNoteWrite
  | ReviewSend
  | DevroomView
  | DevroomSettingsSet
  | RepoMergeCheck
  | RepoConflicts
  | RepoCleanupList
  | PreviewAsk
  | StatusView
  | ChatView
  | ChatHistory
  | RunHistory
  | ChatSearch
  | ChatSearchAll
  | ChatFiles
  | WorkView
  | SubagentTask
  | ChatSend
  | ChatSendNow
  | ChatCancel
  | ChatEdit
  | ChatHold
  | ChatWake
  | PermissionAnswer
  | GroupView
  | GroupThread
  | GroupPost
  | GroupAction
  | SlashCommands
  | SideAsk
  | SideCancel
  | EngineAction
  | EngineChoicesRefresh
  | EngineChoicesWarm
  | EngineMoveAll
  | ProjectScan
  | EngineInheritable
  | ProjectImport
  | ProjectImportUndo
  | ProjectImportDismiss
  | ProjectRepo
  | ProjectRepoCancel
  | JobAction
  | RunScripts
  | JobStart
  | ViewerVisibility
  | HwView
  | HwSensorTool
  | AgentCliUpdate
  | AgentCliLatest
  | OwnerActivity
  | AddFloor
  | RenameFloor
  | RemoveFloor
  | MoveToFloor
  | SetFloorRule
  | ResetRoomDecor
  | ListFolders
  | PushSubscribe
  | PushUnsubscribe
  | SetWhiteboardMemo
  | SetConversationPin
  | SetParties
  | GoneConversationDelete
  | WebviewError
  | SetOfficeBackground
  | TaskEdit
  | TaskReleases
  | CodexUsageCheck
  | AgentCliRecheck
  | AgentRulesRequest
  | NewAgentPermissionRequest
  | DelegationDecision
  | TrackingSettings
  | StreetWatch
  | StreetEnter;

export interface ProviderCapabilities {
  type: 'providerCapabilities';
  readingTools: string[];
  subagentToolNames: string[];
}

export interface AgentCreated {
  type: 'agentCreated';
  id: number;
  directoryName?: string;
  isExternal?: boolean;
  palette?: number;
  hueShift?: number;
  seatId?: string;
}

export interface AgentClosed {
  type: 'agentClosed';
  id: number;
}

export interface AgentSelected {
  type: 'agentSelected';
  id: number;
}

export interface ExistingAgents {
  type: 'existingAgents';
  agents: number[];
  agentMeta: Record<string, AgentSeatMeta>;
  directoryNames: Record<string, string>;
  externalAgents: Record<string, boolean>;
}

export interface AgentSeatMeta {
  palette?: number;
  hueShift?: number;
  seatId?: string;
}

export interface AgentStatus {
  type: 'agentStatus';
  id: number;
  status: AgentActivityStatus;
  awaitingInput?: boolean;
  question?: boolean;
  restored?: boolean;
}

export type AgentActivityStatus = 'active' | 'waiting';

export interface AgentToolStart {
  type: 'agentToolStart';
  id: number;
  toolId: string;
  status: string;
  toolName?: string;
  desc?: string;
  permissionActive?: boolean;
  runInBackground?: boolean;
  isTeammateSpawn?: boolean;
  model?: string;
  path?: string;
}

export interface AgentToolDone {
  type: 'agentToolDone';
  id: number;
  toolId: string;
}

export interface AgentToolsClear {
  type: 'agentToolsClear';
  id: number;
}

export interface AgentToolPermission {
  type: 'agentToolPermission';
  id: number;
  asker?: string;
}

export interface AgentToolPermissionClear {
  type: 'agentToolPermissionClear';
  id: number;
}

export interface SubagentToolStart {
  type: 'subagentToolStart';
  id: number;
  parentToolId: string;
  toolId: string;
  status: string;
  desc?: string;
  model?: string;
  path?: string;
}

export interface SubagentToolDone {
  type: 'subagentToolDone';
  id: number;
  parentToolId: string;
  toolId: string;
}

export interface SubagentClear {
  type: 'subagentClear';
  id: number;
  parentToolId: string;
}

export interface SubagentToolPermission {
  type: 'subagentToolPermission';
  id: number;
  parentToolId: string;
}

export interface AgentTeamInfo {
  type: 'agentTeamInfo';
  id: number;
  teamName?: string;
  agentName?: string;
  isTeamLead?: boolean;
  leadAgentId?: number;
  teamUsesTmux?: boolean;
}

export interface AgentContextUsage {
  type: 'agentContextUsage';
  id: number;
  contextTokens: number;
  maxContextTokens: number;
  limitBasis?: ContextLimitBasis;
}

export type ContextLimitBasis = 'reported' | 'estimated' | 'unknown';

export interface AgentCompactions {
  type: 'agentCompactions';
  id: number;
  count: number;
  partial?: boolean;
  recent: CompactionRecord[];
}

export interface CompactionRecord {
  at: number;
  trigger?: CompactionTrigger;
  preTokens?: number;
  postTokens?: number;
}

export type CompactionTrigger = 'auto' | 'manual';

export interface LayoutLoaded {
  type: 'layoutLoaded';
  layout: Record<string, any> | null;
  wasReset?: boolean;
}

export interface FurnitureAssetsLoaded {
  type: 'furnitureAssetsLoaded';
  catalog: FurnitureAssetMessage[];
  sprites: Record<string, string[][]>;
}

export interface FurnitureAssetMessage {
  id: string;
  name: string;
  label: string;
  category: string;
  file: string;
  width: number;
  height: number;
  footprintW: number;
  footprintH: number;
  isDesk: boolean;
  canPlaceOnWalls: boolean;
  groupId?: string;
  canPlaceOnSurfaces?: boolean;
  backgroundTiles?: number;
  orientation?: string;
  state?: string;
  mirrorSide?: boolean;
  rotationScheme?: string;
  animationGroup?: string;
  frame?: number;
  visual?: FurnitureVisual;
}

export interface FurnitureVisual {
  footAnchor?: FurnitureFootAnchor;
  elevation?: number;
  depthOffset?: number;
  occlusionMode?: FurnitureOcclusionMode;
  shadowPreset?: string;
  lightingPreset?: string;
}

export interface FurnitureFootAnchor {
  x: number;
  y: number;
}

export type FurnitureOcclusionMode = 'default' | 'foreground';

export interface CharacterSpritesLoaded {
  type: 'characterSpritesLoaded';
  characters: CharacterSpriteSet[];
}

export interface CharacterSpriteSet {
  down: string[][][];
  up: string[][][];
  right: string[][][];
  downRight?: string[][][];
  upRight?: string[][][];
}

export interface FloorTilesLoaded {
  type: 'floorTilesLoaded';
  sprites: string[][][];
}

export interface WallTilesLoaded {
  type: 'wallTilesLoaded';
  sets: string[][][][];
}

export interface CarpetTilesLoaded {
  type: 'carpetTilesLoaded';
  sets: string[][][][];
}

export interface OfficeAccess {
  type: 'officeAccess';
  readOnly: boolean;
  terminal?: boolean;
  webBuild?: string;
}

export interface SettingsLoaded {
  type: 'settingsLoaded';
  soundEnabled: boolean;
  lastSeenVersion: string;
  extensionVersion: string;
  watchAllSessions: boolean;
  alwaysShowLabels: boolean;
  ghostHeadlessAgents: boolean;
  hooksEnabled: boolean;
  hooksInfoShown: boolean;
  externalAssetDirectories: string[];
  showAreas: boolean;
  bypassPermissions: boolean;
  showHostDirectories: boolean;
}

export interface BypassPermissionsUpdated {
  type: 'bypassPermissionsUpdated';
  enabled: boolean;
}

export interface HooksStatus {
  type: 'hooksStatus';
  providerId: string;
  installed: boolean;
}

export interface HooksConsentRequest {
  type: 'hooksConsentRequest';
  providerId: string;
  headline: string;
  disclosure: string;
}

export interface ExternalAssetDirectoriesUpdated {
  type: 'externalAssetDirectoriesUpdated';
  dirs: string[];
}

export interface AreaMappingsLoaded {
  type: 'areaMappingsLoaded';
  mappings: Record<string, string[]>;
}

export interface DirectoriesLoaded {
  type: 'directoriesLoaded';
  directories: Directory[];
}

export interface Directory {
  name: string;
  path: string;
  source: DirectorySource;
}

export type DirectorySource = 'user' | 'host';

export interface DirectorySaved {
  type: 'directorySaved';
  directory: Directory;
}

export interface DirectoryRejected {
  type: 'directoryRejected';
  path: string;
  reason: string;
}

export interface DirectorySuggestions {
  type: 'directorySuggestions';
  paths: string[];
}

export interface TerminalAvailability {
  type: 'terminalAvailability';
  available: boolean;
  reason?: string;
}

export interface TerminalSessionOpened {
  type: 'terminalSessionOpened';
  agentId: number;
}

export interface TerminalSessionClosed {
  type: 'terminalSessionClosed';
  agentId: number;
  exitCode?: number;
}

export interface AgentDiagnostics {
  type: 'agentDiagnostics';
  agents: Record<string, any>[];
}

export interface CharacterPresets {
  type: 'characterPresets';
  presets: CharacterPreset[];
  assignments: Record<string, CharacterChoice>;
}

export interface CharacterPreset {
  id: string;
  label: string;
  url: string;
  mugshotUrl: string | null;
  thumbUrl?: string;
  density?: CharacterDensity;
  format?: CharacterSheetFormat;
  isoUrl?: string;
  columns?: CharacterColumns;
  walk?: CharacterWalk;
  drinkSteam?: CharacterDrinkSteam[];
}

export type CharacterDensity = 1 | 2 | 12;

export type CharacterSheetFormat = 'iso' | 'iso8';

export type CharacterColumns = 'standFirst';

export type CharacterWalk = 'two';

export interface CharacterDrinkSteam {
  col: number;
  x: number;
  y: number;
}

export interface CharacterChoice {
  preset?: string;
  palette?: number;
  hueShift?: number;
  v?: number;
  kind?: CharacterKind;
  base?: number;
  hue?: number;
  colors?: CharacterColors;
  acc?: CharacterAccessory[];
  species?: MascotSpecies;
  color?: string;
  expr?: LookExpression;
  gear?: MascotGear;
  sheet?: string;
  gender?: CharacterGender;
  parts?: CharacterWorn;
  body?: CharacterBody;
}

export type CharacterKind = 'humanoid' | 'mascot' | 'custom' | 'person';

export interface CharacterColors {
  hair?: string;
  skin?: string;
  top?: string;
  bottom?: string;
  shoes?: string;
  outer?: string;
  acc?: string;
  legwear?: string;
  fullbody?: string;
  neck?: string;
  wrist?: string;
  back?: string;
}

export type CharacterAccessory = 'glasses' | 'headset' | 'cap';

export type MascotSpecies =
  | 'coral'
  | 'byte'
  | 'puff'
  | 'tori'
  | 'kwak'
  | 'bugi'
  | 'moka'
  | 'mungge'
  | 'boo'
  | 'gasi'
  | 'mora'
  | 'shoo';

export type LookExpression =
  'smile' | 'happy' | 'focus' | 'sleepy' | 'neutral' | 'wink' | 'shy' | 'surprised' | 'playful';

export type MascotGear = 'headset' | 'beanie' | 'sprout' | 'crown';

export type CharacterGender = 'm' | 'f';

export interface CharacterWorn {
  back?: string;
  body?: string;
  face?: string;
  legwear?: string;
  bottom?: string;
  shoes?: string;
  top?: string;
  fullbody?: string;
  outer?: string;
  neck?: string;
  wrist?: string;
  hair?: string;
  acc?: string[];
}

export type CharacterBody = 'standard' | 'slim' | 'curvy' | 'plus';

export interface CharacterRefused {
  type: 'characterRefused';
  key: string;
  reason: CharacterRefusalReason;
}

export type CharacterRefusalReason = 'unknown' | 'invalid' | 'full';

export interface CharacterParts {
  type: 'characterParts';
  packs: CharacterPack[];
  parts: CharacterPart[];
  presets: PersonPreset[];
}

export interface CharacterPack {
  id: string;
  version: number;
  title: LocalText;
  builtIn: boolean;
  characters: PackCharacter[];
  presets: PackPreset[];
}

export interface LocalText {
  ko: string;
  en: string;
}

export interface PackCharacter {
  id: string;
  name: LocalText;
  age?: number;
}

export interface PackPreset {
  id: string;
  character?: string;
  outfit?: string;
  name: LocalText;
  look: CharacterChoice;
}

export interface CharacterPart {
  id: string;
  slot: CharacterPartSlot;
  kind: AnonymousSchema_289;
  gender?: CharacterGender;
  name?: string;
  ramp: string[];
  palette: string[];
  pixels: string;
  hd?: CharacterPartHd;
  expressions?: Record<string, CharacterPartArt>;
  bodies?: CharacterBody[];
  variants?: Record<string, CharacterPartArt>;
  pack?: string;
  label?: LocalText;
}

export type CharacterPartSlot =
  | 'back'
  | 'body'
  | 'face'
  | 'legwear'
  | 'bottom'
  | 'shoes'
  | 'top'
  | 'fullbody'
  | 'outer'
  | 'neck'
  | 'wrist'
  | 'hair'
  | 'acc';

export type AnonymousSchema_289 = 'sheet' | 'head';

export interface CharacterPartHd {
  density?: CharacterPartDensity;
  ramp: string[];
  palette: string[];
  pixels: string;
}

export type CharacterPartDensity = 2 | 4;

export interface CharacterPartArt {
  palette: string[];
  pixels: string;
  ramp?: string[];
  hd?: CharacterPartHd;
}

export interface PersonPreset {
  name: string;
  look: CharacterChoice;
}

export interface DeviceApprovalRequest {
  type: 'deviceApprovalRequest';
  id: string;
  label: string;
  agent: string;
  ip: string;
  network: ApprovalNetwork;
  createdAt: number;
  expiresAt: number;
}

export type ApprovalNetwork = 'funnel' | 'tailnet' | 'lan' | 'local';

export interface DeviceApprovalClosed {
  type: 'deviceApprovalClosed';
  id: string;
  outcome: ApprovalOutcome;
}

export type ApprovalOutcome = 'approved' | 'refused' | 'expired';

export interface NewDeviceLogin {
  type: 'newDeviceLogin';
  id: string;
  label: string;
  at: number;
}

export interface ShellNotice {
  type: 'shellNotice';
  action: ShellAction;
  id: string;
  deviceId: string;
  label: string;
  at: number;
}

export type ShellAction = 'open' | 'close';

export interface RepoState {
  type: 'repoState';
  project: string;
  ok: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  branch?: string | null;
  head?: string | null;
  upstream?: string | null;
  ahead?: number | null;
  behind?: number | null;
  files?: RepoFile[];
  filesTruncated?: boolean;
  statUnstaged?: string;
  statStaged?: string;
  worktrees?: RepoWorktree[];
  externalWorktrees?: RepoWorktree[];
  merges?: RepoMerge[];
}

export interface RepoFile {
  path: string;
  origPath?: string;
  index: string;
  worktree: string;
}

export interface RepoWorktree {
  task: string;
  taskId?: string;
  assignmentId?: string;
  assignee?: string;
  createdBy?: string;
  path: string;
  branch: string;
  base: string;
  created: string;
  exists: boolean;
  ahead: number;
  behind: number;
  dirty: number;
  merged: boolean;
  merge?: RepoMerge;
  conflicts?: string[];
  lastChange?: string;
  employee?: ChatEmployee;
  autoMerges?: boolean;
}

export interface RepoMerge {
  task?: string;
  branch?: string;
  ok: boolean;
  at: string;
  target: string;
  auto: boolean;
  kind?: string;
  sha?: string;
  code?: string;
  conflicts?: string[];
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface ChatEmployee {
  employeeId: string;
  nameId: string;
}

export interface RepoDiff {
  type: 'repoDiff';
  requestId: string;
  project: string;
  task?: string;
  since?: string;
  path: string;
  staged: boolean;
  ok: boolean;
  text?: string;
  nextOffset?: number;
  limited?: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface RepoWorktreeDetail {
  type: 'repoWorktreeDetail';
  requestId: string;
  project: string;
  task: string;
  ok: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  files?: RepoChangedFile[];
  filesTruncated?: boolean;
  commits?: RepoCommit[];
  guard?: string;
  stamp?: string;
}

export interface RepoChangedFile {
  path: string;
  origPath?: string;
  status: string;
}

export interface RepoCommit {
  sha: string;
  subject: string;
  author: string;
  at: string;
}

export interface RepoActionResult {
  type: 'repoActionResult';
  requestId: string;
  action: RepoActionKind;
  project: string;
  ok: boolean;
  detail?: string;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  needsForce?: boolean;
  conflicts?: string[];
  cleaned?: boolean;
}

export type RepoActionKind =
  | 'stage'
  | 'unstage'
  | 'commit'
  | 'push'
  | 'worktreeRemove'
  | 'worktreeNew'
  | 'merge'
  | 'sync'
  | 'resolve'
  | 'mergeContinue'
  | 'mergeAbort'
  | 'conflictHandoff';

export interface ReviewNotes {
  type: 'reviewNotes';
  requestId?: string;
  project: string;
  task: string;
  ok: boolean;
  sentHead?: string;
  notes: ReviewNote[];
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface ReviewNote {
  id: string;
  file: string;
  side: 'new';
  startLine?: number;
  line: number;
  body: string;
  createdAt: string;
  updatedAt?: string;
  sentAt?: string;
  diffIdentity: string;
  by: string;
  stale?: boolean;
  sentHead?: string;
  fixed?: boolean;
}

export interface ReviewNoteResult {
  type: 'reviewNoteResult';
  requestId: string;
  project: string;
  task: string;
  op: AnonymousSchema_455;
  id?: string;
  ok: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export type AnonymousSchema_455 = 'add' | 'edit' | 'delete';

export interface ReviewSendResult {
  type: 'reviewSendResult';
  requestId: string;
  project: string;
  task: string;
  ok: boolean;
  to?: string;
  count?: number;
  delivered?: string;
  moved?: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface RepoMergeCheckResult {
  type: 'repoMergeCheckResult';
  requestId: string;
  project: string;
  task: string;
  ok: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  target?: string;
  clean?: boolean;
  conflicts?: string[];
  behind?: number;
  ahead?: number;
  dirty?: number;
  kind?: RepoMergeKind;
  subject?: string;
  reviewNotes?: number;
  notesFixing?: number;
}

export type RepoMergeKind = 'ff' | 'merge' | 'already';

export interface RepoConflictsResult {
  type: 'repoConflictsResult';
  requestId: string;
  project: string;
  task: string;
  ok: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  merging?: boolean;
  files?: RepoConflictFile[];
}

export interface RepoConflictFile {
  path: string;
  text?: string;
  blocks: RepoConflictBlock[];
}

export interface RepoConflictBlock {
  startLine: number;
  endLine: number;
  ours: string;
  theirs: string;
}

export interface RepoCleanupListResult {
  type: 'repoCleanupListResult';
  requestId: string;
  project: string;
  ok: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  rows?: RepoCleanupRow[];
}

export interface RepoCleanupRow {
  task: string;
  taskId?: string;
  assignee?: string;
  branch?: string;
  merged: boolean;
  mergedAt?: string;
  lastChange?: string;
  sizeBytes: number;
  sizeCapped?: boolean;
  sizePending?: boolean;
  unmergedFiles: number;
  dirty: number;
}

export interface DevroomStats {
  type: 'devroomStats';
  terminals: number;
  rssMib: number;
  hostRssMib?: number;
}

export interface DevroomSettings {
  type: 'devroomSettings';
  autoCleanupAfterMerge: boolean;
}

export interface PreviewOpen {
  type: 'previewOpen';
  project: string;
  task: string;
  url: string;
}

export interface OfficeSnapshot {
  type: 'officeSnapshot';
  readOnly: boolean;
  chat?: boolean;
  tabs: OfficeRoom[];
  orchestrators: OfficeOrchestrator[];
  owner?: OwnerStats;
}

export interface OfficeRoom {
  name: string;
  kind: OfficeRoomKind;
  order: number;
}

export type OfficeRoomKind = 'orch' | 'ops';

export interface OfficeOrchestrator {
  name: string;
  dir: string;
  title?: string | null;
  tab: string;
  order: number;
  state: SessionProcessState;
  busy: boolean | null;
  pid?: number | null;
  sessionId?: string | null;
  bg?: BackgroundSession | null;
  remoteControl: RemoteControlState;
  compactions: number;
  alive: boolean;
  agentId: number | null;
  provider?: OrchestratorProvider;
  level?: OfficeLevel;
  renewing?: boolean;
  renewFailed?: boolean;
  shellWait?: boolean;
  compacting?: boolean;
  heldEdits?: number;
}

export type SessionProcessState = 'running' | 'off';

export interface BackgroundSession {
  id: string;
  state: string;
  sessionId?: string | null;
  started?: string | null;
}

export interface RemoteControlState {
  on: boolean;
  url: string | null;
}

export type OrchestratorProvider = 'engine' | 'claude';

export interface OfficeLevel {
  level: number;
  xp: number;
  floor: number;
  next: number;
  rebirths: number;
  inherit?: number;
}

export interface OwnerStats {
  level: OfficeLevel;
  today: OwnerCounts;
  total: OwnerCounts;
}

export interface OwnerCounts {
  instructions: number;
  approvals: number;
  merges: number;
  tasks: number;
  steps: number;
  seconds: number;
}

export interface CodexTasks {
  type: 'codexTasks';
  tasks: CodexTask[];
}

export interface CodexTask {
  id: string;
  project: string;
  model?: string | null;
  state: CodexTaskState;
  pid?: number | null;
  branch?: string | null;
  created?: string | null;
  started?: string | null;
  ended?: string | null;
  exit?: number | null;
  resetAt?: string | null;
  progressDone?: number | null;
  progressTotal?: number | null;
  commits?: number | null;
  agentId?: number | null;
  spec?: string | null;
  title?: string | null;
  provider?: OrchestratorProvider;
  agent?: string;
  task?: string;
}

export type CodexTaskState = 'running' | 'limit' | 'done' | 'failed' | 'stopped' | 'unknown';

export interface TempStaff {
  type: 'tempStaff';
  staff: TempEmployee[];
}

export interface TempEmployee {
  execution: string;
  employeeId: string;
  nameId: string;
  project: string;
  working: boolean;
  level?: OfficeLevel;
  contextTokens?: number;
  maxContextTokens?: number;
  limitBasis?: ContextLimitBasis;
  compactions?: number;
}

export interface SubagentRuns {
  type: 'subagentRuns';
  runs: SubagentRun[];
  prunedBefore?: string;
}

export interface SubagentRun {
  execution: string;
  project: string;
  started: string;
  ended?: string;
  endedBy?: SubagentRunEnd;
  desc?: string;
  employeeId?: string;
  spawner?: string;
  seen?: SubagentRunSeen;
  rebound?: boolean;
}

export type SubagentRunEnd = 'end' | 'restart';

export type SubagentRunSeen = 'spawn' | 'tool' | 'replay';

export interface RunHistoryResult {
  type: 'runHistoryResult';
  requestId: string;
  from: number;
  to: number;
  jobs: OfficeJob[];
  codex: CodexTask[];
  subagents: SubagentRun[];
  subagentsFrom?: string;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface OfficeJob {
  id?: string | null;
  label?: string | null;
  pid: number;
  project: string | null;
  cmd: string;
  tab?: string | null;
  created?: string | null;
  started?: string | null;
  ended?: string | null;
  exit?: number | null;
  progress?: JobProgress | null;
  bars?: JobProgress[];
  gpu?: GpuJobState | null;
  gpuId?: string | null;
  stopped?: boolean;
  stopPct?: number | null;
  stopLine?: string | null;
  run?: OfficeJobRun;
}

export interface JobProgress {
  label?: string | null;
  pct: number;
  count?: string | null;
  elapsed?: string | null;
  rate?: string | null;
  eta?: string | null;
  postfix?: string | null;
  at?: string;
  indeterminate?: boolean;
}

export type GpuJobState = 'queued' | 'leased' | 'done';

export interface OfficeJobRun {
  task: string;
  script: string;
  role: RunRole;
}

export type RunRole = 'dev' | 'test' | 'typecheck' | 'other';

export interface OfficeJobs {
  type: 'officeJobs';
  jobs: OfficeJob[];
}

export interface HwSample {
  type: 'hwSample';
  ts?: string | null;
  stale: boolean;
  cpuTempC?: number | null;
  cpuPowerW?: number | null;
  cpuUtil?: number | null;
  gpuTempC?: number | null;
  gpuHotspotC?: number | null;
  gpuPowerW?: number | null;
  gpuUtil?: number | null;
  vramUsedMib?: number | null;
  vramTotalMib?: number | null;
  cpuCores?: HwCpuCore[];
  cpuCoresW?: number | null;
  cpuCoreMaxC?: number | null;
  cpuCoreAvgC?: number | null;
  cpuBusMhz?: number | null;
  ramDetail?: HwRamDetail;
  hostRamDetail?: HwHostRamDetail;
  gpus?: HwGpu[];
  ramUsedGib?: number | null;
  ramTotalGib?: number | null;
  hostRamUsedGib?: number | null;
  hostRamTotalGib?: number | null;
  topProcesses?: HwTopProcess[];
  gpuProcesses?: GpuProcess[] | null;
  swapUsedGib?: number | null;
  lhm?: boolean | null;
  disks: HwDisk[];
  warnings: string[];
  sources?: Record<string, HwReadingSource>;
  sensorNotes?: HwSensorNote[];
  nvidiaSmi?: HwNvidiaSmiState;
}

export interface HwCpuCore {
  name: string;
  clockMhz?: number | null;
  tempC?: number | null;
  util?: number | null;
}

export interface HwRamDetail {
  usedGib: number;
  cachedGib?: number | null;
  availableGib: number;
  swapUsedGib?: number | null;
  swapTotalGib?: number | null;
}

export interface HwHostRamDetail {
  usedGib: number;
  availableGib: number;
  util?: number | null;
  virtualUsedGib?: number | null;
  virtualTotalGib?: number | null;
}

export interface HwGpu {
  name: string;
  tempC?: number | null;
  hotspotC?: number | null;
  powerW?: number | null;
  util?: number | null;
  vramUsedMib?: number | null;
  vramTotalMib?: number | null;
}

export interface HwTopProcess {
  pid: number;
  cpuPct: number;
  rssMib: number;
  command: string;
}

export interface GpuProcess {
  pid: number;
  usedMib: number | null;
  cmd?: string;
}

export interface HwDisk {
  name: string;
  freeGib: number | null;
  warnGib?: number | null;
  totalGib?: number | null;
  warning?: boolean;
  view?: HwDiskView;
}

export type HwDiskView = 'wsl' | 'windows';

export type HwReadingSource = 'lhm' | 'sysfs' | 'nvidia-smi' | 'ioreg' | 'os';

export type HwSensorNote = 'lhm' | 'nvidiaOff' | 'macTemps' | 'linuxTemps';

export type HwNvidiaSmiState = 'on' | 'off';

export interface DiskUsage {
  type: 'diskUsage';
  measuredAt: string;
  rows: DiskUsageRow[];
  total: number;
}

export interface DiskUsageRow {
  kind: AnonymousSchema_726;
  bytes: number;
  partial: boolean;
}

export type AnonymousSchema_726 =
  'claude' | 'worktrees' | 'logs' | 'hostLog' | 'delivered' | 'roomLogs' | 'office';

export interface HwSensorToolState {
  type: 'hwSensorToolState';
  phase: HwSensorToolPhase;
  lines?: string[];
  canInstall?: boolean;
  ok?: boolean;
  error?: string;
}

export type HwSensorToolPhase = 'plan' | 'running' | 'done' | 'refused';

export interface AgentCliUpdateState {
  type: 'agentCliUpdateState';
  agent: string;
  phase: AgentCliUpdatePhase;
  ok?: boolean;
  before?: string;
  after?: string;
  lines?: string[];
  manual?: boolean;
  command?: string;
  error?: string;
}

export type AgentCliUpdatePhase = 'running' | 'done' | 'refused';

export interface UsageState {
  type: 'usageState';
  ts?: string | null;
  providers: UsageProvider[];
}

export interface UsageProvider {
  id: string;
  name: string;
  windows: UsageLimitWindow[];
  models?: UsageModel[];
  at?: string;
}

export interface UsageLimitWindow {
  id: string;
  pct: number | null;
  resetAt: string | null;
  isReset?: boolean;
}

export interface UsageModel {
  family: string;
  pct: number;
  reset?: string | null;
}

export interface CodexUsageCheckResult {
  type: 'codexUsageCheckResult';
  ok: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface AgentCliState {
  type: 'agentCliState';
  state: AnonymousSchema_766;
  command: string;
  again?: boolean;
}

export type AnonymousSchema_766 = 'missing' | 'restarting' | 'failed';

export interface AgentRules {
  type: 'agentRules';
  language: AnonymousSchema_770;
  defaults: string;
  useBuiltInRules: boolean;
  text: string;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export type AnonymousSchema_770 = 'ko' | 'en';

export interface NewAgentPermission {
  type: 'newAgentPermission';
  mode: AnonymousSchema_777;
  error?: string;
}

export type AnonymousSchema_777 = '' | 'ask' | 'bypass';

export interface GpuBoard {
  type: 'gpuBoard';
  holders: GpuTicket[];
  queue: GpuTicket[];
  recent: GpuEnd[];
  unleased?: GpuProcess[];
  processesUnknown?: boolean;
}

export interface GpuTicket {
  id: string;
  project: string;
  label?: string | null;
  vramGib?: number | null;
  exclusive: boolean;
  ts: string;
  ticket: number;
}

export interface GpuEnd {
  id: string;
  project: string;
  label?: string | null;
  kind: GpuEndKind;
  reason?: string | null;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  exit?: number | null;
  ts: string;
}

export type GpuEndKind = 'release' | 'cancel';

export interface OfficeEvent {
  type: 'officeEvent';
  ts: string;
  kind: string;
  source?: string | null;
  name?: string | null;
  summary: string;
  ref?: string | null;
  provider?: string | null;
  providerName?: string | null;
  period?: string | null;
}

export interface StatusOutput {
  type: 'statusOutput';
  name: string;
  cmd?: string | null;
  isDefault: boolean;
  exit?: number | null;
  output: string;
  truncated: boolean;
  git?: GitSummary | null;
}

export interface GitSummary {
  branch?: string | null;
  dirty?: number | null;
  recent: GitCommit[];
}

export interface GitCommit {
  hash: string;
  subject: string;
  time?: string | null;
}

export interface ChatTranscript {
  type: 'chatTranscript';
  agentId: number;
  items: ChatItem[];
  canSend: boolean;
  append?: boolean;
  queued?: ChatQueued[];
}

export interface ChatItem {
  kind: ChatItemKind;
  text: string;
  toolName?: string;
  desc?: string;
  call?: string;
  args?: string;
  failed?: boolean;
  id: string;
  at: number;
  session?: string;
  sessionStart?: number;
  from?: ChatSender;
  fromName?: string;
  execution?: string;
  employee?: ChatEmployee;
  attachments?: ChatAttachment[];
  messageId?: string;
  replyTo?: ChatReply;
  toRun?: string;
}

export type ChatItemKind = 'user' | 'assistant' | 'tool' | 'result';

export type ChatSender = 'peer' | 'system';

export interface ChatAttachment {
  name: string;
  path?: string;
  type?: string;
  sizeKb?: number;
  unavailable?: boolean;
}

export interface ChatReply {
  id: string;
  sender?: string;
  text: string;
}

export interface ChatQueued {
  id: string;
  text: string;
  at: number;
  now?: boolean;
  edited?: boolean;
  cancelled?: boolean;
  held?: boolean;
  inputWait?: boolean;
  inputWaitLong?: boolean;
  typed?: boolean;
  failed?: boolean;
  messageId?: string;
  replyTo?: ChatReply;
  toRun?: string;
}

export interface ChatHistoryResult {
  type: 'chatHistoryResult';
  requestId: string;
  agentId: number;
  items: ChatItem[];
  done: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface ChatSearchResult {
  type: 'chatSearchResult';
  requestId: string;
  agentId: number;
  hits: ChatSearchHit[];
  truncated: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface ChatSearchHit {
  id: string;
  at: number;
  kind: ChatSearchKind;
  snippet: string;
  session?: string;
  sessionStart?: number;
  sender?: string;
}

export type ChatSearchKind = 'user' | 'assistant';

export interface ChatSearchAllResult {
  type: 'chatSearchAllResult';
  requestId: string;
  groups: ChatSearchAllGroup[];
  truncated: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface ChatSearchAllGroup {
  agentId?: number;
  roomId?: string;
  hits: ChatSearchHit[];
  more: boolean;
}

export interface ChatFilesResult {
  type: 'chatFilesResult';
  requestId: string;
  agentId: number;
  files: ChatLibraryFile[];
  next?: string;
  done: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface ChatLibraryFile {
  id: string;
  at: number;
  kind: ChatSearchKind;
  name: string;
  path?: string;
  type?: string;
  sizeKb?: number;
  unavailable?: boolean;
  missing?: boolean;
}

export interface WorkContent {
  type: 'workContent';
  kind: WorkKind;
  agentId?: number;
  id?: string;
  title?: string;
  items: ChatItem[];
  append?: boolean;
  cut?: boolean;
  run?: WorkRun;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export type WorkKind = 'subagent' | 'teammate' | 'run';

export interface WorkRun {
  state: WorkRunState;
  fileMissing: boolean;
  started?: string;
  ended?: string;
  spawner?: string;
  tell?: boolean;
  direct?: boolean;
  words?: WorkRunWord[];
}

export type WorkRunState = 'running' | 'finished' | 'endUnconfirmed' | 'failed' | 'stopped';

export interface WorkRunWord {
  messageId: string;
  state: WorkRunWordState;
}

export type WorkRunWordState = 'waiting' | 'delivered' | 'relayed' | 'dropped';

export interface SubagentTaskResult {
  type: 'subagentTaskResult';
  requestId: string;
  execution: string;
  text?: string;
  cut?: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface ChatSendResult {
  type: 'chatSendResult';
  requestId: string;
  name: string;
  ok: boolean;
  delivered?: string;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  queueId?: string;
  messageId?: string;
  screen?: 'picker';
}

export interface ChatPendingResult {
  type: 'chatPendingResult';
  requestId: string;
  name: string;
  id: string;
  ok: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  gone?: boolean;
}

export interface ChatWakeResult {
  type: 'chatWakeResult';
  requestId: string;
  name: string;
  ok: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface PermissionAnswerResult {
  type: 'permissionAnswerResult';
  requestId: string;
  agentId: number;
  ok: boolean;
  result?: PermissionAnswerOutcome;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export type PermissionAnswerOutcome =
  'answered' | 'noDialog' | 'otherDialog' | 'notCleared' | 'gone' | 'failed';

export interface SlashCommandsList {
  type: 'slashCommandsList';
  requestId: string;
  agentId: number;
  commands: SlashCommand[];
  models?: CliModel[];
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface SlashCommand {
  name: string;
  args?: string;
  description: string;
  source: SlashCommandSource;
  confirm?: boolean;
  argsRequired?: boolean;
}

export type SlashCommandSource = 'builtin' | 'user' | 'project';

export interface CliModel {
  value: string;
  displayName: string;
}

export interface SideAnswer {
  type: 'sideAnswer';
  requestId: string;
  agentId: number;
  ok: boolean;
  text?: string;
  model?: string;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface MessengerContacts {
  type: 'messengerContacts';
  contacts: MessengerContact[];
}

export interface MessengerContact {
  agentId: number;
  name: string;
  project?: string;
  preview?: string;
  lastAt?: number;
  lastKind?: ChatItemKind;
  lastFrom?: ChatSender;
  lastFromName?: string;
  canSend?: boolean;
  held?: boolean;
  picker?: boolean;
  historyGone?: boolean;
  permission?: PermissionWait;
  room?: string;
  roomId?: string;
  roomPost?: string;
  roomReply?: MessengerRoomReply;
  replies: string[];
  ownerAt?: number[];
  ownerIds?: string[];
  question?: QuestionWait;
}

export interface PermissionWait {
  toolId: string;
  tool?: string;
  detail?: string;
  asker?: string;
  options?: PermissionOption[];
  since?: number;
  more?: number;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: PermissionOptionKind;
}

export type PermissionOptionKind = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';

export interface MessengerRoomReply {
  id: string;
  text: string;
}

export interface QuestionWait {
  text: string;
  at: number;
  tool?: boolean;
}

export interface GroupRooms {
  type: 'groupRooms';
  rooms: GroupRoom[];
}

export interface GroupRoom {
  id: string;
  name: string;
  members: string[];
  preview?: string;
  lastAt?: number;
  updates?: string[];
  systemLines?: boolean;
}

export interface GroupTimeline {
  type: 'groupTimeline';
  room: GroupRoom;
  posts: GroupPostItem[];
}

export interface GroupPostItem {
  id: string;
  at: number;
  sender?: string;
  text: string;
  targets: string[];
  delivery: Record<string, GroupDelivery>;
  replyTo?: ChatReply;
  system?: boolean;
  notice?: boolean;
  replies: GroupReply[];
  loaded?: boolean;
}

export type GroupDelivery = 'pending' | 'delivered' | 'held' | 'off';

export interface GroupReply {
  member: string;
  messageId?: string;
  items: ChatItem[];
  seen?: string[];
  lastAt?: number;
}

export interface GroupActionResult {
  type: 'groupActionResult';
  requestId: string;
  ok: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface GroupThreadResult {
  type: 'groupThreadResult';
  requestId: string;
  ok: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface EzRules {
  type: 'ezRules';
  tools: EzToolRule[];
  commands: EzCommandRule[];
  fatigue?: EzFatigue;
}

export interface EzToolRule {
  tool: string[];
  emoji: string;
  text: string;
}

export interface EzCommandRule {
  program: string[];
  sub?: string[];
  subContains?: string[];
  has?: string[];
  contains?: string[];
  emoji: string;
  text: string;
}

export interface EzFatigue {
  tired?: number;
  yawn?: number;
  rest?: number;
}

export interface EngineState {
  type: 'engineState';
  projects: EngineProject[];
  warnings?: string[];
  agentChoices?: InstalledAgentChoices;
  agentCaps?: Record<string, EngineAgentCaps>;
  moveAll?: EngineMoveAllProgress;
}

export interface EngineProject {
  compactionNudge?: number;
  name: string;
  role?: WorkerRole;
  project?: string;
  folder: string;
  room: string;
  rulesFile?: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
  remoteControl?: boolean;
  alwaysOn?: boolean;
  title?: string;
  wantRunning: boolean;
  live: boolean;
  bgId?: string;
  sessionId?: string;
  needsTrust?: boolean;
  trusting?: boolean;
  downNote?: string;
  down?: EngineDown;
  idleRetired?: boolean;
  provider?: string;
  cliUpdate?: EngineCliUpdate;
  restartWhenIdle?: EngineRestartWait;
}

export type WorkerRole = 'worker' | 'reviewer';

export interface EngineDown {
  kind: EngineDownKind;
  reason: string;
  count?: number;
  cli?: string;
}

export type EngineDownKind = 'gave' | 'cannot';

export interface EngineCliUpdate {
  cli: string;
  running: string;
  installed: string;
  waitMin: number;
}

export type EngineRestartWait = 'waiting' | 'timedOut';

export interface InstalledAgentChoices {
  claude?: AgentChoices;
  codex?: AgentChoices;
}

export interface AgentChoices {
  version?: string;
  latest?: string;
  models: string[];
  modelNames?: CliModel[];
  efforts: string[];
  permissionModes?: string[];
  defaultModel?: string;
  defaultEffort?: string;
}

export interface EngineAgentCaps {
  approvalPolicy: string[];
  sandbox?: string[];
  attach?: 'pty';
  lifetime: EngineAgentLifetime;
  limits: boolean;
  usageRefresh: boolean;
  context: boolean;
  billing: EngineAgentBilling;
  name?: string;
  update?: boolean;
}

export type EngineAgentLifetime = 'session' | 'run';

export type EngineAgentBilling = 'plan' | 'metered' | 'unknown';

export interface EngineMoveAllProgress {
  done: number;
  total: number;
}

export interface EngineActionResult {
  type: 'engineActionResult';
  requestId: string;
  action: EngineActionKind;
  name: string;
  ok: boolean;
  bgId?: string;
  note?: string;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  folderMissing?: boolean;
}

export type EngineActionKind = 'add' | 'edit' | 'remove' | 'start' | 'stop' | 'restart' | 'promote';

export interface EngineMoveAllResult {
  type: 'engineMoveAllResult';
  ok: boolean;
  error?: string;
}

export interface ProjectScanResult {
  type: 'projectScanResult';
  requestId: string;
  ok: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  candidates: ProjectImportCandidate[];
}

export interface ProjectImportCandidate {
  folder: string;
  name: string;
  room: string;
  sessionId?: string;
  lastActivity?: string;
  title?: string;
  live: boolean;
  branch?: string;
  already: boolean;
}

export interface EngineInheritableResult {
  type: 'engineInheritableResult';
  requestId: string;
  folder: string;
  agents: InheritableAgent[];
}

export interface InheritableAgent {
  key: string;
  name: string;
  removedAt: number;
  level: number;
  rebirths: number;
  inherit: number;
  conversations: number;
}

export interface ProjectImportResult {
  type: 'projectImportResult';
  requestId: string;
  batchId?: string;
  error?: string;
  rows: ProjectImportItemResult[];
}

export interface ProjectImportItemResult {
  folder: string;
  name: string;
  status: AnonymousSchema_1186;
  reason?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export type AnonymousSchema_1186 = 'added' | 'skipped' | 'failed' | 'removed';

export interface ProjectImportSuggestion {
  type: 'projectImportSuggestion';
  folder: string;
}

export interface ProjectRepoResult {
  type: 'projectRepoResult';
  requestId: string;
  action: ProjectRepoAction;
  ok: boolean;
  folder?: string;
  repo?: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export type ProjectRepoAction = 'check' | 'init' | 'clone';

export interface ProjectRepoProgress {
  type: 'projectRepoProgress';
  requestId: string;
  phase: CloneProgressPhase;
  percent?: number;
  done?: number;
  total?: number;
  size?: string;
  speed?: string;
}

export type CloneProgressPhase =
  'enumerating' | 'counting' | 'compressing' | 'receiving' | 'resolving' | 'updating';

export interface JobActionResult {
  type: 'jobActionResult';
  requestId: string;
  action: JobActionKind;
  id: string;
  ok: boolean;
  log?: string;
  logPath?: string;
  truncated?: boolean;
  digest?: JobDigest;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export type JobActionKind = 'log' | 'stop';

export interface JobDigest {
  steps: JobDigestStep[];
  lines: JobDigestLine[];
}

export interface JobDigestStep {
  name: string;
  state: AnonymousSchema_1214;
}

export type AnonymousSchema_1214 = 'done' | 'running' | 'failed' | 'waiting';

export interface JobDigestLine {
  text: string;
  error: boolean;
}

export interface RunScriptsResult {
  type: 'runScriptsResult';
  requestId: string;
  project: string;
  task: string;
  ok: boolean;
  scripts: RunScript[];
  picks: RunPick[];
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface RunScript {
  name: string;
  cmd: string;
}

export interface RunPick {
  script: string;
  role: RunRole;
  changed?: boolean;
}

export interface JobStartResult {
  type: 'jobStartResult';
  requestId: string;
  project: string;
  task: string;
  scriptId: string;
  ok: boolean;
  id?: string;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface ViewerVisibilityAck {
  type: 'viewerVisibilityAck';
  visible: boolean;
}

export interface BuildingState {
  type: 'buildingState';
  floors: BuildingFloor[];
  perProject: boolean;
  decor?: BuildingDecor[];
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface BuildingFloor {
  id: string;
  name: string;
  rooms: string[];
  characters: string[];
}

export interface BuildingDecor {
  room: string;
  stored: number;
}

export interface HostInfo {
  type: 'hostInfo';
  os: HostOs;
  home: string;
  pathStyle: PathStyle;
  sep: string;
  caseInsensitive: boolean;
  distro?: string;
  mnt?: string;
  utcOffsetMin?: number;
  hostId?: string;
  hostName?: string;
}

export type HostOs = 'linux' | 'wsl' | 'darwin' | 'win32';

export type PathStyle = 'posix' | 'win32';

export interface FolderList {
  type: 'folderList';
  requestId: string;
  ok: boolean;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  path?: string;
  display?: string;
  parent?: string | null;
  roots: FolderRoot[];
  entries: FolderEntry[];
  truncated?: boolean;
  warnings?: string[];
}

export interface FolderRoot {
  label: string;
  path: string;
}

export interface FolderEntry {
  name: string;
  path: string;
}

export interface PushState {
  type: 'pushState';
  available: boolean;
  publicKey: string | null;
  subscribed: boolean;
  error?: string | null;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface WhiteboardMemos {
  type: 'whiteboardMemos';
  memos: WhiteboardMemo[];
}

export interface WhiteboardMemo {
  uid: string;
  text: string;
  updatedAt: number;
}

export interface PinnedConversations {
  type: 'pinnedConversations';
  keys: string[];
}

export interface Parties {
  type: 'parties';
  parties: Party[];
}

export interface Party {
  id: string;
  name: string;
  members: string[];
}

export interface GoneConversationDeleteResult {
  type: 'goneConversationDeleteResult';
  requestId: string;
  ok: boolean;
  deleted?: number;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface OfficeBackground {
  type: 'officeBackground';
  time: BackgroundTime;
  mix: BackgroundMix;
  seed: number;
}

export type BackgroundTime = 'clock' | 'day' | 'night';

export type BackgroundMix = 'houses' | 'towers' | 'mixed';

export interface TaskBoard {
  type: 'taskBoard';
  tasks: BoardTask[];
  corrupt?: string;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  removedAssignees?: string[];
}

export interface BoardTask {
  id: string;
  project: string;
  title: string;
  detail?: string;
  status: BoardTaskStatus;
  priority?: BoardTaskPriority;
  goal?: string;
  owner?: BoardTaskOwner;
  branch?: string;
  worktree?: string;
  links?: BoardTaskLink[];
  note?: string;
  source: BoardTaskSource;
  externalRef?: BoardTaskExternalRef;
  createdAt: string;
  updatedAt: string;
  history: BoardTaskChange[];
  parentId?: string;
  assignee?: BoardTaskAssignee;
  createdBy?: string;
  delegatedBy?: string;
  statusSource?: BoardFactSource;
  reportedDone?: BoardFactBool;
  commits?: BoardFactNumber;
  filesChanged?: BoardFactNumber;
  testsRan?: BoardFactBool;
  testsPassed?: BoardFactBool;
  executions?: BoardExecution[];
  budget?: BoardTaskBudget;
  check?: BoardTaskCheck;
}

export type BoardTaskStatus = 'proposed' | 'todo' | 'doing' | 'review' | 'blocked' | 'done';

export type BoardTaskPriority = 'P0' | 'P1' | 'P2' | 'later';

export interface BoardTaskOwner {
  kind: BoardTaskOwnerKind;
  name: string;
}

export type BoardTaskOwnerKind = 'lead' | 'worker' | 'subagent' | 'codex' | 'user' | 'unassigned';

export interface BoardTaskLink {
  kind: BoardTaskLinkKind;
  ref: string;
}

export type BoardTaskLinkKind = 'codex' | 'job' | 'url';

export type BoardTaskSource = 'reported' | 'observed';

export interface BoardTaskExternalRef {
  system: string;
  key: string;
  url?: string;
}

export interface BoardTaskChange {
  at: string;
  by: string;
  change: string;
}

export interface BoardTaskAssignee {
  assignmentId: string;
  name: string;
}

export type BoardFactSource = 'observed' | 'reported' | 'inferred' | 'unknown';

export interface BoardFactBool {
  value: boolean;
  source: BoardFactSource;
  at: string;
}

export interface BoardFactNumber {
  value: number;
  source: BoardFactSource;
  at: string;
}

export interface BoardExecution {
  id: string;
  kind: BoardExecutionKind;
  ref: string;
  startedAt?: string;
  endedAt?: BoardFactTime;
  exit?: BoardFactNumber;
  commits?: BoardFactNumber;
  log?: string;
  limit?: BoardFactLimit;
  summary?: BoardFactText;
}

export type BoardExecutionKind = 'codex' | 'job' | 'agent';

export interface BoardFactTime {
  value: string;
  source: BoardFactSource;
  at: string;
}

export interface BoardFactLimit {
  value: BoardLimitValue;
  source: BoardFactSource;
  at: string;
}

export interface BoardLimitValue {
  resetAt?: string;
}

export interface BoardFactText {
  value: string;
  source: BoardFactSource;
  at: string;
}

export interface BoardTaskBudget {
  maxTurns?: number;
  maxMinutes?: number;
}

export interface BoardTaskCheck {
  device?: BoardTaskCheckDevice;
  steps?: string[];
  expect?: string;
  minutes?: number;
  problem?: string;
  change?: string;
  before?: string;
  after?: string;
}

export type BoardTaskCheckDevice = 'phone' | 'pc' | 'both';

export interface TaskBoardDelta {
  type: 'taskBoardDelta';
  tasks: BoardTask[];
  gone?: string[];
}

export interface TaskReleasesResult {
  type: 'taskReleasesResult';
  requestId: string;
  project: string;
  ok: boolean;
  releases?: TaskRelease[];
  shipped?: Record<string, string>;
  pending?: string[];
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface TaskRelease {
  version: string;
  at: string;
}

export interface DelegationApprovals {
  type: 'delegationApprovals';
  approvals: DelegationApproval[];
  requestId?: string;
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
  outcome?: string;
  taskId?: string;
}

export interface DelegationApproval {
  id: string;
  project: string;
  caller: string;
  check: DelegationCheck;
  why: string;
  title: string;
  target: string;
  newWorker: boolean;
  createdAt: string;
  counts?: DelegationCounts;
}

export type DelegationCheck = 'mode' | 'limits';

export interface DelegationCounts {
  workersRunning: number[];
  hostWorkersRunning: number[];
  newWorkersToday: number[];
  delegationsToday: number[];
}

export interface TrackedItems {
  type: 'trackedItems';
  project: string;
  items: TrackedItem[];
  more?: TrackedMore[];
}

export interface TrackedItem {
  key: string;
  kind: TrackedKind;
  parentKey?: string;
  title: string;
  status: TrackedStatus;
  rawStatus?: string;
  source: BoardFactSource;
  reporter?: string;
  ref?: string;
  changedAt?: string | null;
  taskId?: string;
  ended?: boolean;
  unreadable?: boolean;
  path?: string;
  line?: number;
  refs?: string[];
  duplicate?: boolean;
  gone?: boolean;
}

export type TrackedKind = 'session' | 'agentList' | 'codexProgress' | 'doc';

export type TrackedStatus =
  'todo' | 'doing' | 'review' | 'blocked' | 'done' | 'cancelled' | 'unknown';

export interface TrackedMore {
  parentKey: string;
  count: number;
}

export interface TrackingSources {
  type: 'trackingSources';
  project: string;
  settings: TrackingProjectSettings;
  found: TrackingDoc[];
  candidates: string[];
  error?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export interface TrackingProjectSettings {
  on: string[];
  off: string[];
  shortIds: boolean;
  hidden: string[];
}

export interface TrackingDoc {
  path: string;
  conventional: boolean;
  on: boolean;
  items?: number;
}

export interface SpecChanged {
  type: 'specChanged';
  project: string;
  rev: number;
}

export interface StreetState {
  type: 'streetState';
  neighbours: StreetNeighbour[];
}

export interface StreetNeighbour {
  hostId: string;
  name: string;
  url: string;
  state: StreetNeighbourState;
  reason?: StreetNeighbourReason;
  version?: string;
  lastSeen: number | null;
  agents: StreetAgent[];
  waiting: number;
}

export type StreetNeighbourState =
  'unknown' | 'online' | 'off' | 'unreachable' | 'old' | 'unpaired';

export type StreetNeighbourReason =
  'other_host' | 'tls' | 'timeout' | 'network' | 'bad_reply' | 'http' | 'clock';

export interface StreetAgent {
  name: string;
  state: StreetAgentState;
}

export type StreetAgentState = 'working' | 'waiting' | 'idle' | 'off';

export interface StreetEnterResult {
  type: 'streetEnterResult';
  hostId: string;
  url?: string;
  error?: string;
  errorCode?: string;
}

export interface WebviewReady {
  type: 'webviewReady';
}

export interface LaunchAgent {
  type: 'launchAgent';
  directoryPath?: string;
}

export interface FocusAgent {
  type: 'focusAgent';
  id: number;
}

export interface CloseAgent {
  type: 'closeAgent';
  id: number;
}

export interface SaveAgentSeats {
  type: 'saveAgentSeats';
  seats: Record<string, SeatAssignment>;
}

export interface SeatAssignment {
  palette: number;
  hueShift: number;
  seatId: string | null;
}

export interface SaveLayout {
  type: 'saveLayout';
  layout: Record<string, any>;
}

export interface SetSoundEnabled {
  type: 'setSoundEnabled';
  enabled: boolean;
}

export interface SetLastSeenVersion {
  type: 'setLastSeenVersion';
  version: string;
}

export interface SetAlwaysShowLabels {
  type: 'setAlwaysShowLabels';
  enabled: boolean;
}

export interface SetGhostHeadlessAgents {
  type: 'setGhostHeadlessAgents';
  enabled: boolean;
}

export interface SetHooksEnabled {
  type: 'setHooksEnabled';
  providerId: string;
  enabled: boolean;
}

export interface HooksConsentResponse {
  type: 'hooksConsentResponse';
  providerId: string;
  choice: HooksConsentChoice;
}

export type HooksConsentChoice = 'install' | 'notNow' | 'never';

export interface SetHooksInfoShown {
  type: 'setHooksInfoShown';
}

export interface SetWatchAllSessions {
  type: 'setWatchAllSessions';
  enabled: boolean;
}

export interface ExportLayout {
  type: 'exportLayout';
}

export interface ImportLayout {
  type: 'importLayout';
}

export interface OpenSessionsFolder {
  type: 'openSessionsFolder';
}

export interface AddExternalAssetDirectory {
  type: 'addExternalAssetDirectory';
  path?: string;
}

export interface RemoveExternalAssetDirectory {
  type: 'removeExternalAssetDirectory';
  path: string;
}

export interface SaveAreaMappings {
  type: 'saveAreaMappings';
  mappings: Record<string, string[]>;
}

export interface SetShowAreas {
  type: 'setShowAreas';
  enabled: boolean;
}

export interface SetBypassPermissions {
  type: 'setBypassPermissions';
  enabled: boolean;
}

export interface SetShowHostDirectories {
  type: 'setShowHostDirectories';
  enabled: boolean;
}

export interface SaveDirectory {
  type: 'saveDirectory';
  name: string;
  path: string;
  previousPath?: string;
}

export interface RemoveDirectory {
  type: 'removeDirectory';
  path: string;
}

export interface RequestDirectorySuggestions {
  type: 'requestDirectorySuggestions';
}

export interface RequestDiagnostics {
  type: 'requestDiagnostics';
}

export interface SetCharacter {
  type: 'setCharacter';
  key: string;
  character: CharacterChoice | null;
}

export interface RepoView {
  type: 'repoView';
  project: string;
  on: boolean;
}

export interface RepoDiffRequest {
  type: 'repoDiffRequest';
  requestId: string;
  project: string;
  task?: string;
  since?: string;
  path: string;
  staged: boolean;
  offset?: number;
}

export interface RepoWorktreeRequest {
  type: 'repoWorktreeRequest';
  requestId: string;
  project: string;
  task: string;
  since?: string;
}

export interface RepoAction {
  type: 'repoAction';
  requestId: string;
  action: RepoActionKind;
  project: string;
  paths?: string[];
  message?: string;
  task?: string;
  force?: boolean;
  taskId?: string;
  assignee?: string;
  base?: string;
  branch?: string;
  title?: string;
  seat?: boolean;
  text?: string;
  path?: string;
  choices?: RepoConflictChoice[];
}

export type RepoConflictChoice = 'ours' | 'theirs' | 'both' | 'keep';

export interface ReviewNotesRequest {
  type: 'reviewNotesRequest';
  requestId: string;
  project: string;
  task: string;
}

export interface ReviewNoteWrite {
  type: 'reviewNoteWrite';
  requestId: string;
  project: string;
  task: string;
  op: AnonymousSchema_1567;
  id?: string;
  file?: string;
  side?: 'new';
  startLine?: number;
  line?: number;
  body?: string;
}

export type AnonymousSchema_1567 = 'add' | 'edit' | 'delete';

export interface ReviewSend {
  type: 'reviewSend';
  requestId: string;
  project: string;
  task: string;
}

export interface DevroomView {
  type: 'devroomView';
  on: boolean;
}

export interface DevroomSettingsSet {
  type: 'devroomSettingsSet';
  autoCleanupAfterMerge: boolean;
}

export interface RepoMergeCheck {
  type: 'repoMergeCheck';
  requestId: string;
  project: string;
  task: string;
}

export interface RepoConflicts {
  type: 'repoConflicts';
  requestId: string;
  project: string;
  task: string;
}

export interface RepoCleanupList {
  type: 'repoCleanupList';
  requestId: string;
  project: string;
}

export interface PreviewAsk {
  type: 'previewAsk';
  project: string;
  task: string;
  url: string;
}

export interface StatusView {
  type: 'statusView';
  name: string;
  on: boolean;
}

export interface ChatView {
  type: 'chatView';
  agentId: number;
  on: boolean;
}

export interface ChatHistory {
  type: 'chatHistory';
  agentId: number;
  requestId: string;
  before?: string;
  until?: number;
}

export interface RunHistory {
  type: 'runHistory';
  requestId: string;
  from: number;
  to: number;
}

export interface ChatSearch {
  type: 'chatSearch';
  agentId: number;
  requestId: string;
  query: string;
}

export interface ChatSearchAll {
  type: 'chatSearchAll';
  requestId: string;
  query: string;
}

export interface ChatFiles {
  type: 'chatFiles';
  agentId: number;
  requestId: string;
  before?: string;
}

export interface WorkView {
  type: 'workView';
  kind: WorkKind;
  agentId?: number;
  id?: string;
  on: boolean;
}

export interface SubagentTask {
  type: 'subagentTask';
  requestId: string;
  execution: string;
}

export interface ChatSend {
  type: 'chatSend';
  requestId: string;
  name: string;
  text: string;
  now?: boolean;
  replyTo?: ChatReply;
  run?: string;
}

export interface ChatSendNow {
  type: 'chatSendNow';
  requestId: string;
  name: string;
  id: string;
}

export interface ChatCancel {
  type: 'chatCancel';
  requestId: string;
  name: string;
  id: string;
}

export interface ChatEdit {
  type: 'chatEdit';
  requestId: string;
  name: string;
  id: string;
  text: string;
  replyTo?: ChatReply;
}

export interface ChatHold {
  type: 'chatHold';
  name: string;
  id: string;
  on: boolean;
}

export interface ChatWake {
  type: 'chatWake';
  requestId: string;
  name: string;
}

export interface PermissionAnswer {
  type: 'permissionAnswer';
  requestId: string;
  agentId: number;
  toolId: string;
  allow: boolean;
  optionId?: string;
}

export interface GroupView {
  type: 'groupView';
  room: string;
  on: boolean;
}

export interface GroupThread {
  type: 'groupThread';
  requestId: string;
  room: string;
  posts: string[];
  mode?: AnonymousSchema_1670;
}

export type AnonymousSchema_1670 = 'probe' | 'fold';

export interface GroupPost {
  type: 'groupPost';
  requestId: string;
  room: string;
  text: string;
  replyTo?: ChatReply;
}

export interface GroupAction {
  type: 'groupAction';
  requestId: string;
  action: AnonymousSchema_1677;
  id?: string;
  name?: string;
  members?: string[];
  on?: boolean;
}

export type AnonymousSchema_1677 = 'create' | 'rename' | 'delete' | 'setMembers' | 'systemLines';

export interface SlashCommands {
  type: 'slashCommands';
  requestId: string;
  agentId: number;
}

export interface SideAsk {
  type: 'sideAsk';
  requestId: string;
  agentId: number;
  question: string;
  model: string;
  earlier: SideExchange[];
}

export interface SideExchange {
  question: string;
  answer: string;
}

export interface SideCancel {
  type: 'sideCancel';
  requestId: string;
}

export interface EngineAction {
  type: 'engineAction';
  requestId: string;
  action: EngineActionKind;
  name: string;
  role?: WorkerRole;
  project?: string;
  folder?: string;
  room?: string;
  rulesFile?: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
  remoteControl?: boolean;
  alwaysOn?: boolean;
  title?: string;
  mkdir?: boolean;
  purge?: boolean;
  compactionNudge?: number;
  oldLead?: EngineOldLead;
  provider?: string;
  inheritFrom?: string;
  whenIdle?: EngineWhenIdle;
  cloned?: boolean;
}

export type EngineOldLead = 'worker' | 'stop';

export type EngineWhenIdle = 'wait' | 'cancel';

export interface EngineChoicesRefresh {
  type: 'engineChoicesRefresh';
}

export interface EngineChoicesWarm {
  type: 'engineChoicesWarm';
}

export interface EngineMoveAll {
  type: 'engineMoveAll';
  stop?: boolean;
}

export interface ProjectScan {
  type: 'projectScan';
  requestId: string;
  folder?: string;
}

export interface EngineInheritable {
  type: 'engineInheritable';
  requestId: string;
  folder: string;
}

export interface ProjectImport {
  type: 'projectImport';
  requestId: string;
  folder: string;
  rows: ProjectImportRow[];
}

export interface ProjectImportRow {
  folder: string;
  name: string;
  room: string;
  resume: boolean;
  start: boolean;
}

export interface ProjectImportUndo {
  type: 'projectImportUndo';
  requestId: string;
  batchId: string;
}

export interface ProjectImportDismiss {
  type: 'projectImportDismiss';
}

export interface ProjectRepo {
  type: 'projectRepo';
  requestId: string;
  action: ProjectRepoAction;
  folder: string;
  url?: string;
  name?: string;
}

export interface ProjectRepoCancel {
  type: 'projectRepoCancel';
  requestId: string;
}

export interface JobAction {
  type: 'jobAction';
  requestId: string;
  action: JobActionKind;
  id: string;
}

export interface RunScripts {
  type: 'runScripts';
  requestId: string;
  project: string;
  task: string;
  picks?: RunPick[];
}

export interface JobStart {
  type: 'jobStart';
  requestId: string;
  project: string;
  task: string;
  scriptId: string;
}

export interface ViewerVisibility {
  type: 'viewerVisibility';
  visible: boolean;
}

export interface HwView {
  type: 'hwView';
  on: boolean;
}

export interface HwSensorTool {
  type: 'hwSensorTool';
  action: HwSensorToolAction;
  consent?: boolean;
}

export type HwSensorToolAction = 'plan' | 'install' | 'nvidiaOn' | 'nvidiaOff';

export interface AgentCliUpdate {
  type: 'agentCliUpdate';
  agent: string;
}

export interface AgentCliLatest {
  type: 'agentCliLatest';
  refresh?: boolean;
}

export interface OwnerActivity {
  type: 'ownerActivity';
  steps: number;
  seconds: number;
}

export interface AddFloor {
  type: 'addFloor';
  name?: string;
}

export interface RenameFloor {
  type: 'renameFloor';
  floorId: string;
  name: string;
}

export interface RemoveFloor {
  type: 'removeFloor';
  floorId: string;
}

export interface MoveToFloor {
  type: 'moveToFloor';
  floorId: string;
  room?: string;
  character?: string;
}

export interface SetFloorRule {
  type: 'setFloorRule';
  perProject: boolean;
}

export interface ResetRoomDecor {
  type: 'resetRoomDecor';
  room: string;
}

export interface ListFolders {
  type: 'listFolders';
  requestId: string;
  path?: string;
  hidden?: boolean;
}

export interface PushSubscribe {
  type: 'pushSubscribe';
  endpoint: string;
  p256dh: string;
  auth: string;
  kinds: NoticeKind[];
  kindsOff?: NoticeKind[];
  subagents: boolean;
  remoteTurnEnds?: boolean;
  lang?: AnonymousSchema_1798;
}

export type NoticeKind = 'turnEnd' | 'attention' | 'job' | 'reply';

export type AnonymousSchema_1798 = 'en' | 'ko';

export interface PushUnsubscribe {
  type: 'pushUnsubscribe';
}

export interface SetWhiteboardMemo {
  type: 'setWhiteboardMemo';
  uid: string;
  text: string;
}

export interface SetConversationPin {
  type: 'setConversationPin';
  key: string;
  pinned: boolean;
}

export interface SetParties {
  type: 'setParties';
  parties: Party[];
}

export interface GoneConversationDelete {
  type: 'goneConversationDelete';
  requestId: string;
  name: string;
}

export interface WebviewError {
  type: 'webviewError';
  source: WebviewErrorSource;
  region?: string;
  message: string;
  stack?: string;
  componentStack?: string;
}

export type WebviewErrorSource = 'boundary' | 'error' | 'rejection';

export interface SetOfficeBackground {
  type: 'setOfficeBackground';
  time: BackgroundTime;
  mix: BackgroundMix;
  seed: number;
}

export interface TaskEdit {
  type: 'taskEdit';
  id?: string;
  fields: TaskEditFields;
}

export interface TaskEditFields {
  project?: string;
  title?: string;
  status?: BoardTaskStatus;
  priority?: string;
  owner?: BoardTaskOwner;
  note?: string;
}

export interface TaskReleases {
  type: 'taskReleases';
  requestId: string;
  project: string;
}

export interface CodexUsageCheck {
  type: 'codexUsageCheck';
}

export interface AgentCliRecheck {
  type: 'agentCliRecheck';
}

export interface AgentRulesRequest {
  type: 'agentRulesRequest';
  language: AnonymousSchema_1830;
  text?: string;
  useBuiltInRules?: boolean;
}

export type AnonymousSchema_1830 = 'ko' | 'en';

export interface NewAgentPermissionRequest {
  type: 'newAgentPermissionRequest';
  mode: AnonymousSchema_1834;
}

export type AnonymousSchema_1834 = 'ask' | 'bypass';

export interface DelegationDecision {
  type: 'delegationDecision';
  requestId: string;
  id: string;
  decision: DelegationDecisionKind;
  reason?: string;
  errorCode?: string;
  errorParams?: Record<string, string | number>;
}

export type DelegationDecisionKind = 'approve' | 'deny';

export interface TrackingSettings {
  type: 'trackingSettings';
  project: string;
  settings?: TrackingProjectSettings;
  hide?: string;
}

export interface StreetWatch {
  type: 'streetWatch';
  on: boolean;
}

export interface StreetEnter {
  type: 'streetEnter';
  hostId: string;
}
