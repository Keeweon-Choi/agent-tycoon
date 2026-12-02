import { useEffect, useState } from 'react';

import { leadDefaults } from '../../../core/src/agent-tycoon/leadDefaults.js';
import { defaultProjectFolder, normalizeProjectPath } from '../../../core/src/agent-tycoon/projectPath.js';
import type { EngineProject } from '../../../core/src/messages.js';
import { Button } from '../components/ui/Button.js';
import { Modal } from '../components/ui/Modal.js';
import { t } from '../i18n/index.js';
import { transport } from '../transport/index.js';
import type { EngineForm } from './engine.js';
import {
  baseName,
  engineConfirmText,
  engineLabel,
  formError,
  formFields,
  formFor,
  modelChoices,
  modelName,
  PTY_PROVIDER,
  rulesFileLabel,
} from './engine.js';
import {
  engineCancel,
  engineCloseForm,
  engineConfirm,
  engineConnectionLost,
  engineDismissToast,
  engineOpenForm,
  engineSubmit,
  useEngineStore,
} from './engineStore.js';
import { FloatingToast } from './FloatingToast.js';
import { FolderPicker } from './FolderPicker.js';
import { ImportProjects } from './ImportProjects.js';
import { InheritChoice } from './InheritChoice.js';
import { useAgtyStore } from './officeStore.js';
import { serverLine } from './serverText.js';
import { useCanAct } from './useCanAct.js';

/** The operations room (server OPS_ROOM): environment work, not a product or a personal project (user 10-22 17:05). */
// Canonical server room name; the server's room identifiers are not localized.
const OPS_ROOM = String.fromCodePoint(0xad00, 0xb9ac, 0xc2e4);

const input = 'w-full border border-border bg-black/20 px-8 py-4 text-sm';
const OFFICES_LIST = 'agty-offices';
const CUSTOM = '__custom__';

/** An engine project's notes on its member card (FEAT-PARTY-V2: its 켜기 / 끄기 / 재시작 / 설정 / 삭제 are the
 *  card's buttons and ⋯ menu, party/MemberCard.tsx, on these same engineAsk / engineOpenForm handlers). */
export function EngineNotes({ project: p }: { project: EngineProject }) {
  const { busy } = useEngineStore();
  const canAct = useCanAct();
  const running = busy[p.name] !== undefined;
  if (!p.needsTrust && !p.downNote && !(p.live && !p.bgId) && !running && !p.trusting && !p.cliUpdate) return null;
  return (
    <div className="flex flex-col gap-4 text-xs break-words" data-testid="engine-notes">
      {p.needsTrust && (
        <p className="text-yellow-300">
          {t('engine.trust.before')} <code className="text-text">cd {p.folder}</code>{' '}
          {t('engine.trust.after')} <code className="text-text">claude</code>{t('engine.trust.end')}
        </p>
      )}
      {p.needsTrust && canAct && <p className="text-text-muted">{t('autoTrust.cardHelp')}</p>}
      {p.downNote && (
        <p className="text-yellow-300">
          {serverLine(p.downNote)} · {t('engine.retry')}
        </p>
      )}
      {p.live && !p.bgId && <p className="text-text-muted">{t('engine.terminalOpen')}</p>}
      {/* STALE-CLI: the running session is older than the installed CLI (its Restart is the messenger band's). */}
      {p.cliUpdate && (
        <p className="text-accent-text" data-testid="stale-cli-mark" data-wait={p.restartWhenIdle}>
          {p.restartWhenIdle === 'waiting'
            ? t('staleCli.waiting')
            : t('staleCli.band', { from: p.cliUpdate.running, to: p.cliUpdate.installed })}
        </p>
      )}
      {(running || p.trusting) && (
        <p className="text-accent-text pixel-pulse">{p.trusting ? t('autoTrust.running') : t('engine.working')}</p>
      )}
    </div>
  );
}

/**
 * The 요약's one way to add a project (T-212, the 개발실 calls the same act 프로젝트 추가): it offers the
 * engine's three ways in, each under its own name; 모두 옮기기 stays beside it while it applies.
 */
export function ProjectAdd() {
  const { state } = useEngineStore();
  const canAct = useCanAct();
  const [open, setOpen] = useState(false);
  if (!state || !canAct) return null;
  return (
    <div className="sm-add" data-testid="summary-add">
      <button type="button" className="sm-add-btn" aria-expanded={open} data-testid="summary-add-open" onClick={() => setOpen(!open)}>
        {t('devroom.add.button')}
      </button>
      {open && (
        <>
          <Button size="sm" onClick={() => engineOpenForm(null)}>
            {t('engine.addOrchestrator')}
          </Button>
          <Button size="sm" onClick={() => window.dispatchEvent(new Event('agty-import-open'))}>
            {t('engine.import')}
          </Button>
          <Button size="sm" onClick={() => engineOpenForm(null, { newOffice: true })}>
            {t('engine.addOffice')}
          </Button>
        </>
      )}
      {(state.moveAll || state.projects.some((p) => !p.provider)) && <MoveAllButton moving={state.moveAll} />}
    </div>
  );
}

/** TERM-P3: the owner's one click to move every agent into the new terminal; a stop while it runs. */
function MoveAllButton({ moving }: { moving?: { done: number; total: number } }) {
  return moving ? (
    <>
      <span className="text-xs self-center" data-testid="engine-move-all-progress">
        {t('engine.moveAllRunning', { done: moving.done, total: moving.total })}
      </span>
      <Button
        size="sm"
        data-testid="engine-move-all-stop"
        onClick={() => transport.send({ type: 'engineMoveAll', stop: true })}
      >
        {t('engine.moveAllStop')}
      </Button>
    </>
  ) : (
    <Button
      size="sm"
      data-testid="engine-move-all"
      title={t('engine.moveAllHelp')}
      onClick={() => transport.send({ type: 'engineMoveAll' })}
    >
      {t('engine.moveAll')}
    </Button>
  );
}

function EngineFormModal({
  project,
  adding,
  newOffice,
  startFolder,
  cloned,
}: {
  project: EngineProject | null;
  adding: boolean;
  newOffice: boolean;
  /** The add form's folder, given (the dev room's 프로젝트 추가); its name the folder's. */
  startFolder?: string;
  /** That folder is a fresh clone: the engine never answers its trust question by itself. */
  cloned?: boolean;
}) {
  const { hostInfo, officeSnapshot } = useAgtyStore();
  const { state } = useEngineStore();
  const [f, setF] = useState<EngineForm>(() => {
    const form = formFor(project);
    if (!adding) return form;
    // A new Lead starts with the Leads' model and effort (or the CLI's top ones), never empty.
    const d = leadDefaults(
      (state?.projects ?? []).filter((p) => !p.role),
      state?.agentChoices?.claude,
    );
    return {
      ...form,
      folder: startFolder ?? defaultProjectFolder(hostInfo),
      ...(startFolder && { name: baseName(startFolder) }),
      model: d.model ?? '',
      effort: d.effort ?? '',
    };
  });
  const [picking, setPicking] = useState(false);
  /** A picker child folder is created by the add request, without another prompt. */
  const [newFolder, setNewFolder] = useState(false);
  const [advanced, setAdvanced] = useState(
    () =>
      !!project &&
      !!(
        project.rulesFile ||
        project.model ||
        project.permissionMode ||
        project.effort ||
        project.title ||
        project.remoteControl ||
        project.alwaysOn ||
        project.provider === PTY_PROVIDER ||
        project.compactionNudge
      ),
  );
  const [nameTouched, setNameTouched] = useState(false);
  /** INHERIT: the removed agent of this folder whose records the new one takes over. */
  const [inheritFrom, setInheritFrom] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 직접 입력 picked: the select keeps showing it while the typed value is still empty. */
  const [custom, setCustom] = useState<{ model?: boolean; effort?: boolean }>({});
  const offices = [
    OPS_ROOM, // the 관리실 is always offered (user 10-22 17:05)
    ...(state?.projects ?? []).map((p) => p.room.trim()),
    ...(officeSnapshot?.tabs ?? []).filter((tab) => tab.kind === 'orch').map((tab) => tab.name.trim()),
  ]
    .filter(Boolean)
    .filter((room, i, all) => all.indexOf(room) === i)
    .sort((a, b) => a.localeCompare(b, 'ko'));
  const claudeChoices = state?.agentChoices?.claude;
  const codexChoices = state?.agentChoices?.codex;
  const models = [
    ...modelChoices(claudeChoices).map((m) => ({ ...m, source: 'Claude Code' })),
    ...modelChoices(codexChoices).map((m) => ({ ...m, source: 'Codex' })),
  ].filter((choice, index, all) => all.findIndex((other) => other.id === choice.id) === index);
  const efforts = [
    ...new Set([...(claudeChoices?.efforts ?? []), ...(codexChoices?.efforts ?? [])]),
  ];
  const selectValue = (value: string, choices: string[]) =>
    !value ? '' : choices.includes(value) ? value : CUSTOM;
  // T-143: opening the form starts the CLI's model-name probe once, if none is cached.
  useEffect(() => transport.send({ type: 'engineChoicesWarm' }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') engineCloseForm();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const text = (
    key: Exclude<keyof EngineForm, 'remoteControl' | 'alwaysOn' | 'pty'>,
    label: string,
    placeholder = '',
  ) => (
    <label className="block text-xs">
      {label}
      <input
        className={input}
        value={key === 'rulesFile' ? rulesFileLabel(f.rulesFile) : f[key]}
        title={key === 'rulesFile' && f.rulesFile ? f.rulesFile : undefined}
        placeholder={placeholder}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onChange={(e) => {
          const v = e.target.value;
          if (key === 'name') setNameTouched(true);
          if (key === 'folder') setFolder(v);
          else setF({ ...f, [key]: v });
          setError(null);
        }}
      />
    </label>
  );
  const choice = (
    key: 'model' | 'effort',
    label: string,
    choices: Array<{ id: string; label?: string; source?: string }>,
  ) => {
    const ids = choices.map((item) => item.id);
    const selected = custom[key] ? CUSTOM : selectValue(f[key], ids);
    return (
      <label className="block text-xs">
        {label}
        <select
          className={input}
          value={selected}
          onChange={(e) => {
            const value = e.target.value;
            setCustom({ ...custom, [key]: value === CUSTOM });
            setF({ ...f, [key]: value === CUSTOM ? '' : value });
            setError(null);
          }}
        >
          <option value="">{t('engine.default')}</option>
          {choices.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label ?? item.id}
              {item.source ? ` · ${item.source}` : ''}
            </option>
          ))}
          <option value={CUSTOM}>{t('engine.custom')}</option>
        </select>
        {!f[key] && !custom[key] && (
          <span className="block text-xs text-text-muted">
            {t('leadDefault.claudeDefault', {
              value:
                (key === 'model'
                  ? claudeChoices?.defaultModel && modelName(claudeChoices, claudeChoices.defaultModel)
                  : claudeChoices?.defaultEffort) || t('leadDefault.unknown'),
            })}
          </span>
        )}
        {selected === CUSTOM && (
          <input
            className={`${input} mt-4`}
            value={f[key]}
            placeholder={key === 'model' ? t('engine.newModel') : t('engine.exampleMax')}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => setF({ ...f, [key]: e.target.value })}
          />
        )}
      </label>
    );
  };
  const setFolder = (v: string, fromNewPicker = false) => {
    setNewFolder(fromNewPicker);
    setF({ ...f, folder: v, ...(adding && !nameTouched && { name: baseName(v) }) });
  };
  const typed = hostInfo && f.folder.trim() ? normalizeProjectPath(f.folder, hostInfo) : null;
  const folderNotes =
    typed && !('error' in typed)
      ? [
          typed.path !== f.folder.trim() && `→ ${typed.path}`,
          typed.display !== typed.path && typed.display !== f.folder.trim() && typed.display,
        ].filter((x): x is string => !!x)
      : [];
  const submit = () => {
    if (newOffice && !f.room.trim()) {
      setError(t('engine.error.office'));
      return;
    }
    const err = formError(f, adding, hostInfo);
    if (err) {
      setError(err);
      return;
    }
    engineSubmit(
      (m) => transport.send(m),
      transport.state === 'connected',
      adding ? 'add' : 'edit',
      adding ? f.name.trim() : project!.name,
      {
        ...formFields(f, project),
        ...(adding && newFolder && { mkdir: true }),
        ...(adding && inheritFrom && { inheritFrom }),
        ...(adding && cloned && { cloned: true }),
      },
    );
  };
  return (
    <Modal
      isOpen
      onClose={engineCloseForm}
      title={
        // Words kept whole: on a phone the title breaks at the space, not mid-word.
        <span className="break-keep">
          {adding
            ? newOffice
              ? t('engine.addOffice')
              : t('engine.addOrchestrator')
            : t('engine.editTitle', { name: project?.name ?? '' })}
        </span>
      }
      zIndex={60}
    >
      <form
        className="space-y-8 px-10 pb-10 w-[min(420px,calc(100vw-48px))]"
        aria-label={adding ? (newOffice ? t('engine.addOffice') : t('engine.addOrchestrator')) : t('engine.projectSettings')}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex items-end gap-8">
          <div className="flex-1 min-w-0">
            {text('folder', t('engine.folder'), defaultProjectFolder(hostInfo))}
          </div>
          <Button size="sm" onClick={() => setPicking(true)}>
            {t('engine.browse')}
          </Button>
        </div>
        {folderNotes.map((note) => (
          <p key={note} className="text-xs text-text-muted font-mono break-all">
            {note}
          </p>
        ))}
        {newFolder && <p className="text-xs text-text-muted">{t('engine.newFolderHelp')}</p>}
        {adding && <InheritChoice folder={f.folder} who="lead" value={inheritFrom} onChange={setInheritFrom} />}
        {adding && <p className="text-xs text-text-muted">{t('autoTrust.addHelp')}</p>}
        {typed &&
          !('error' in typed) &&
          typed.warnings.map((w) => (
            <p key={w} className="text-xs text-yellow-300">
              ⚠ {serverLine(w)}
            </p>
          ))}
        {adding && text('name', t('engine.name'))}
        <label className="block text-xs">
          {t('engine.office')}
          <input
            className={input}
            value={f.room}
            // A new office has no default: the folder's name would read as one.
            placeholder={newOffice ? t('engine.newOfficeName') : baseName(f.folder) || t('engine.folderName')}
            list={OFFICES_LIST}
            required={newOffice}
            autoFocus={newOffice}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => {
              setF({ ...f, room: e.target.value });
              setError(null);
            }}
          />
        </label>
        <datalist id={OFFICES_LIST}>
          {offices.map((office) => (
            <option key={office} value={office} />
          ))}
        </datalist>
        {newOffice && (
          <p className="text-xs text-text-muted">{t('engine.newOfficeHelp')}</p>
        )}
        <p className="text-xs text-text-muted">{t('engine.opsRoomHelp')}</p>
        <div className="space-y-8 border-l-2 border-border pl-8">
          <div className="flex items-center justify-between gap-8">
            <p className="text-xs text-text-muted">
              {t('engine.choicesHelp')}
            </p>
            <button
              type="button"
              className="text-xs text-accent-text shrink-0"
              onClick={() => transport.send({ type: 'engineChoicesRefresh' })}
            >
              {t('engine.refresh')}
            </button>
          </div>
          {choice('model', t('engine.model'), models)}
          {choice(
            'effort',
            t('engine.effort'),
            efforts.map((id) => ({ id })),
          )}
          <p className="text-xs text-text-muted">
            {t('engine.customHelp')}
          </p>
          <label className="block text-xs">
            {t('engine.nudge')}
            <select
              className={input}
              value={f.compactionNudge}
              onChange={(e) => setF({ ...f, compactionNudge: e.target.value })}
            >
              <option value="">{t('engine.nudgeOff')}</option>
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  {t('engine.nudgeCount', { count: n })}
                </option>
              ))}
              {f.compactionNudge && !['1', '2', '3', '4'].includes(f.compactionNudge) && (
                <option value={f.compactionNudge}>{t('engine.nudgeCurrent', { count: f.compactionNudge })}</option>
              )}
            </select>
          </label>
          <p className="text-xs text-text-muted">
            {t('engine.nudgeHelp')}
          </p>
        </div>
        <button
          type="button"
          className="text-xs text-accent-text"
          aria-expanded={advanced}
          onClick={() => setAdvanced(!advanced)}
        >
          {t('engine.advanced')} {advanced ? '▲' : '▼'}
        </button>
        {advanced && (
          <div className="space-y-8 border-l-2 border-border pl-8">
            <p className="text-xs text-text-muted">{t('engine.advancedHelp')}</p>
            {text('rulesFile', t('engine.rulesFile'), t('engine.none'))}
            {text('permissionMode', t('engine.permissionMode'), t('engine.defaultShort'))}
            {text('title', t('engine.conversationName'), f.name || project?.name || '')}
            <label className="flex gap-4 items-center text-xs">
              <input
                type="checkbox"
                checked={f.remoteControl}
                onChange={(e) => setF({ ...f, remoteControl: e.target.checked })}
              />
              {t('engine.remoteControl')}
            </label>
            <label className="flex gap-4 items-center text-xs">
              <input
                type="checkbox"
                checked={f.alwaysOn}
                onChange={(e) => setF({ ...f, alwaysOn: e.target.checked })}
              />
              {t('engine.alwaysOn')}
            </label>
            {!adding && (!project?.provider || project.provider === PTY_PROVIDER) && (
              <label className="flex gap-4 items-center text-xs" title={t('engine.ptyHostHelp')}>
                <input
                  type="checkbox"
                  data-testid="engine-pty-host"
                  checked={f.pty}
                  onChange={(e) => setF({ ...f, pty: e.target.checked })}
                />
                {t('engine.ptyHost')}
              </label>
            )}
          </div>
        )}
        {!adding && project?.live && (
          <p className="text-xs text-yellow-300">
            {t('engine.runningHelp')}
          </p>
        )}
        {error && (
          <p role="alert" className="text-xs text-red-400">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-8">
          <Button
            size="sm"
            variant="accent"
            type="submit"
            // The accent variant has no disabled look of its own.
            className="disabled:opacity-(--btn-disabled-opacity) disabled:cursor-default"
            disabled={newOffice && !f.room.trim()}
          >
            {adding ? t('engine.action.add') : t('engine.save')}
          </Button>
          <Button size="sm" type="button" onClick={engineCloseForm}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
      {picking && (
        <FolderPicker
          start={f.folder}
          allowNew={adding}
          onClose={() => setPicking(false)}
          onPick={(p, options) => {
            setFolder(p, options?.isNew === true);
            setError(null);
            setPicking(false);
          }}
        />
      )}
    </Modal>
  );
}

/** The engine's form, confirmation and toast; mounted once at the top level. */
export function EngineLayer() {
  const { confirm, toast, form, state } = useEngineStore();
  // PROJECT-DATA: remove's "also delete its related data" box, off for every new question.
  const [purge, setPurge] = useState(false);
  useEffect(() => setPurge(false), [confirm]);
  const purgeShown = confirm?.action === 'remove' && !confirm.mkdir;
  useEffect(
    () =>
      transport.onStateChange((s) => {
        if (s !== 'connected') engineConnectionLost();
      }),
    [],
  );
  useEffect(() => {
    if (!confirm) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') engineCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirm]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(
      () => engineDismissToast(toast.id),
      toast.tone === 'error' ? 8_000 : 4_000,
    );
    return () => window.clearTimeout(timer);
  }, [toast]);
  const project = form?.name ? (state?.projects.find((p) => p.name === form.name) ?? null) : null;
  const text = !confirm
    ? null
    : confirm.mkdir
      ? { question: t('engine.missingFolder'), note: confirm.mkdir }
      : confirm.action === 'add' || confirm.action === 'edit' || confirm.action === 'promote'
        ? null // promote has its own dialog (the 작업실)
        : engineConfirmText(confirm.action, confirm.name);
  return (
    <>
      <ImportProjects />
      {form && (
        <EngineFormModal
          key={form.name ?? (form.newOffice ? 'office' : '+')}
          project={project}
          adding={!form.name}
          newOffice={form.newOffice === true}
          startFolder={form.folder}
          cloned={form.cloned}
        />
      )}
      <Modal isOpen={!!text} onClose={engineCancel} title={confirm?.name} zIndex={62}>
        {confirm && text && (
          <div className="px-10 pb-8" role="alertdialog" aria-label={text.question}>
            <p className="text-base">{text.question}</p>
            {text.note && <p className="text-sm text-text-muted mt-4 break-all">{text.note}</p>}
            {purgeShown && (
              <label className="flex gap-4 items-start text-sm mt-8">
                <input
                  type="checkbox"
                  className="mt-2"
                  checked={purge}
                  onChange={(e) => setPurge(e.target.checked)}
                />
                <span>{t('projectData.purge')}</span>
              </label>
            )}
            {purgeShown && purge && (
              <p className="text-sm text-red-400 mt-4" role="alert">
                {t('projectData.purgeWarn')}
              </p>
            )}
            <div className="flex justify-end gap-8 mt-16">
              <Button
                variant="accent"
                size="sm"
                onClick={() =>
                  engineConfirm(
                    (m) => transport.send(m),
                    transport.state === 'connected',
                    purgeShown && purge ? { purge: true } : {},
                  )
                }
              >
                {confirm.mkdir ? t('common.create') : engineLabel(confirm.action)}
              </Button>
              <Button size="sm" onClick={engineCancel} autoFocus>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        )}
      </Modal>
      {toast && (
        <FloatingToast
          key={toast.id}
          over={toast.own === true}
          className="w-max max-w-[min(420px,calc(100vw-32px))] cursor-pointer"
          frameClassName={`px-12 py-8 text-sm break-words ${toast.tone === 'error' ? 'text-red-400' : toast.tone === 'info' ? 'text-yellow-300' : 'text-text'}`}
          onDismiss={() => engineDismissToast(toast.id)}
          onTap={() => engineDismissToast(toast.id)}
        >
          <strong className="mr-8">{toast.name}</strong>
          {toast.text}
        </FloatingToast>
      )}
    </>
  );
}
