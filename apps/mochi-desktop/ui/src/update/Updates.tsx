import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";

import { formatSize } from "../browser/format";
import { cancelJob, isIpcError, startJob } from "../ipc/jobs";
import type { JobEvent } from "../ipc/jobs";
import { checkForUpdate, getUpdateSettings, restartAfterUpdate, setUpdateSettings } from "../ipc/update";
import type { UpdateOffer, UpdateSettingsView } from "../ipc/update";
import { t } from "../i18n";
import { useShell } from "../shell/Shell";
import type { UpdateFailureKind } from "../ipc/update";
import { SettingGroup, SettingRow } from "../settings/Row";

/** One sentence per kind of failure; the network's own words go in as a parameter, as text. */
export function failureText(kind: UpdateFailureKind, detail: string): string {
  switch (kind) {
    case "offline":
      return t("update.failOffline");
    case "server":
      return t("update.failServer", { detail });
    case "signature":
      return t("update.failSignature");
    case "install":
      return t("update.failInstall", { detail });
    case "unavailable":
      return t("update.failUnavailable", { detail });
    case "other":
      return t("update.failOther", { detail });
  }
}

/** localStorage key of the last version the start-up alert announced. */
export const ALERTED_KEY = "mochi.updateAlerted";

/**
 * Whether `version` may be announced: true the first time only, when it is
 * recorded. Storage that cannot be read or written announces it (better twice
 * than never).
 */
export function claimAlert(version: string): boolean {
  try {
    if (window.localStorage.getItem(ALERTED_KEY) === version) return false;
    window.localStorage.setItem(ALERTED_KEY, version);
  } catch {
    // Announce it anyway.
  }
  return true;
}

type View =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "up_to_date"; current: string }
  | { state: "available"; offer: UpdateOffer }
  | { state: "installing"; jobId: number | null; done: number; total: number | null; cancelRequested: boolean; offer: UpdateOffer }
  | { state: "installed"; version: string; restartError: string | null }
  | { state: "cancelled" }
  /** `offer`: an install that failed, so "Try again" can start it again. */
  | { state: "failed"; text: string; offer?: UpdateOffer };

/** What the window can do with the offer; the same handlers drive Settings and the alert. */
interface Actions {
  install: (offer: UpdateOffer) => void;
  cancel: () => void;
  restart: () => void;
}

function progressText(done: number, total: number | null): string {
  return total === null
    ? t("update.installingBytes", { size: formatSize(String(done)) })
    : t("update.installingOf", { size: formatSize(String(done)), total: formatSize(String(total)) });
}

function Progress({ done, total }: { done: number; total: number | null }) {
  const textId = useId();
  return (
    <div className="progress">
      <progress data-testid="update-progress" value={done} max={total ?? undefined} aria-labelledby={textId} />
      <span id={textId} data-testid="update-progress-text">
        {progressText(done, total)}
      </span>
    </div>
  );
}

/** Release notes are remote text: a text node inside <pre>, never markup. */
function Notes({ offer, labelId }: { offer: UpdateOffer; labelId: string }) {
  return (
    <>
      <pre aria-labelledby={labelId} data-testid="update-notes" className="update-notes">
        {offer.notes ?? t("update.notesNone")}
      </pre>
      {offer.notes_truncated && <p>{t("update.notesCut")}</p>}
    </>
  );
}

/**
 * The start-up alert: a modal over the window (portalled out of the hidden
 * Settings pane) that carries the whole update, so nobody has to go looking
 * in Settings: what is new, Install now, the download's progress, Restart now
 * once it is installed, and Try again if it failed. Focus goes to its first
 * button at each step, Tab stays inside, and Escape closes it except while
 * downloading (the download keeps going in Settings if it is closed another way).
 */
function UpdateAlert({
  view,
  inWindow,
  actions,
  onClose,
}: {
  view: View;
  inWindow: boolean;
  actions: Actions;
  onClose: () => void;
}) {
  const headingId = useId();
  const textId = useId();
  const notesId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const downloading = view.state === "installing";
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if (opener !== null && opener !== document.body && opener.isConnected) opener.focus();
    };
  }, []);
  // Each step's first button takes focus (Install now, Cancel download, Restart now, Try again).
  useEffect(() => {
    boxRef.current?.querySelector<HTMLButtonElement>(".actions button:not(:disabled)")?.focus();
  }, [view.state]);
  useEffect(() => {
    if (downloading) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        closeRef.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [downloading]);
  // Modal: Tab and Shift+Tab go round the alert's own controls.
  const trap = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), summary"));
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = items[(i + (e.shiftKey ? items.length - 1 : 1)) % items.length];
    if (next === undefined) return;
    e.preventDefault();
    next.focus();
  };

  let heading: string;
  let content: ReactNode;
  switch (view.state) {
    case "available": {
      const o = view.offer;
      heading = t("update.alertHeading", { version: o.version });
      content = (
        <>
          <p id={textId}>{t("update.alertText", { current: o.current_version })}</p>
          <details className="update-whats-new" data-testid="update-alert-notes">
            <summary id={notesId}>{t("update.whatsNew")}</summary>
            <Notes offer={o} labelId={notesId} />
          </details>
          {o.install_mode === "manual" ? (
            <>
              <p>{t("update.manual")}</p>
              <p data-testid="update-alert-page">{o.download_page}</p>
              <div className="actions">
                <button type="button" data-testid="update-alert-later" onClick={onClose}>
                  {t("common.close")}
                </button>
              </div>
            </>
          ) : (
            <>
              {o.needs_admin_prompt && <p>{t("update.adminPrompt")}</p>}
              <div className="actions">
                <button type="button" className="primary" data-testid="update-alert-install" onClick={() => actions.install(o)}>
                  {t("update.installNow")}
                </button>
                <button type="button" data-testid="update-alert-later" onClick={onClose}>
                  {t("update.later")}
                </button>
              </div>
            </>
          )}
        </>
      );
      break;
    }
    case "installing":
      heading = t("update.downloadingHeading", { version: view.offer.version });
      content = (
        <>
          <Progress done={view.done} total={view.total} />
          <p id={textId}>{t("update.closesApp")}</p>
          <div className="actions">
            <button
              type="button"
              data-testid="update-alert-cancel"
              onClick={actions.cancel}
              disabled={view.jobId === null || view.cancelRequested}
            >
              {t("update.cancel")}
            </button>
          </div>
        </>
      );
      break;
    case "installed":
      heading = t("update.installedHeading", { version: view.version });
      content = (
        <>
          <p id={textId}>{t("update.installedText")}</p>
          {view.restartError && <p role="alert">{view.restartError}</p>}
          <div className="actions">
            <button type="button" className="primary" data-testid="update-alert-restart" onClick={actions.restart}>
              {t("update.restartNow")}
            </button>
            <button type="button" data-testid="update-alert-later" onClick={onClose}>
              {t("update.restartLater")}
            </button>
          </div>
        </>
      );
      break;
    case "failed": {
      const retry = view.offer;
      heading = t("update.failedHeading");
      content = (
        <>
          <p id={textId} data-testid="update-alert-failed">
            {view.text}
          </p>
          <div className="actions">
            {retry && (
              <button type="button" className="primary" data-testid="update-alert-retry" onClick={() => actions.install(retry)}>
                {t("update.retry")}
              </button>
            )}
            <button type="button" data-testid="update-alert-later" onClick={onClose}>
              {t("common.close")}
            </button>
          </div>
        </>
      );
      break;
    }
    default:
      return null;
  }

  const alert = (
    <div className="dialog-layer" data-testid="update-alert-layer">
      <div
        ref={boxRef}
        onKeyDown={trap}
        className="panel dialog update-alert"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={textId}
        data-testid="update-alert"
        data-state={view.state}
      >
        <div className="dialog-head">
          <h3 id={headingId}>{heading}</h3>
        </div>
        {content}
      </div>
    </div>
  );
  return inWindow ? createPortal(alert, document.body) : alert;
}

/**
 * Settings: "Check for updates". Nothing here talks to the network by itself:
 * the explicit button asks, the start-up check exists only if the user turned
 * it on (off by default, and Rust refuses an automatic check while it is off),
 * and nothing is downloaded or installed until the user confirms the version
 * shown. Release notes are remote text: rendered as a text node, never HTML.
 *
 * When the start-up check finds a newer version, an alert over the window says
 * so (Settings is closed then, so the offer would otherwise go unseen), once
 * for each version (owner request 2026-12-23): the version is remembered in
 * this computer's window storage when the alert is shown. The alert carries
 * the whole update (owner request 2026-12-27, a smoother update): Install now,
 * the progress, Restart now when it is installed, Try again if it failed. The
 * same state drives Settings, so both always agree.
 */
export function Updates() {
  const [settings, setSettings] = useState<UpdateSettingsView | null>(null);
  const [view, setView] = useState<View>({ state: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const askedRef = useRef(false);
  // The start-up alert is open; it follows the update until the user closes it.
  const [alertOpen, setAlertOpen] = useState(false);
  const shell = useShell();
  const startupId = useId();
  const startupNoteId = useId();
  const notesId = useId();

  const runCheck = useCallback(async (automatic: boolean) => {
    setError(null);
    setView({ state: "checking" });
    try {
      const result = await checkForUpdate(automatic);
      switch (result.result) {
        case "skipped":
          setView({ state: "idle" });
          break;
        case "up_to_date":
          setView({ state: "up_to_date", current: result.current_version });
          break;
        case "available":
          setView({ state: "available", offer: result.offer });
          // The start-up check announces each version once, ever; the explicit
          // button shows the offer here and needs no alert.
          setAlertOpen(automatic && claimAlert(result.offer.version));
          break;
        case "failed":
          setView({ state: "failed", text: failureText(result.kind, result.detail) });
          break;
      }
    } catch (e) {
      setView({
        state: "failed",
        text: failureText("other", isIpcError(e) ? `${e.code}: ${e.message}` : t("update.unknownError")),
      });
    }
  }, []);

  useEffect(() => {
    let live = true;
    getUpdateSettings().then(
      (s) => {
        if (!live) return;
        setSettings(s);
        // Only an opted-in start-up check; the explicit button is separate.
        if (s.check_on_start && !askedRef.current) {
          askedRef.current = true;
          void runCheck(true);
        }
      },
      () => {
        if (live) setError(t("update.loadFailed"));
      },
    );
    return () => {
      live = false;
    };
  }, [runCheck]);

  const toggle = async (on: boolean) => {
    setError(null);
    setSaving(true);
    try {
      setSettings(await setUpdateSettings(on));
    } catch {
      setError(t("update.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const onEvent = useCallback((event: JobEvent) => {
    setView((prev) => {
      if (prev.state !== "installing") return prev;
      switch (event.event) {
        case "started":
          return { ...prev, jobId: event.job_id };
        case "progress":
          return { ...prev, done: event.completed, total: event.total };
        case "finished": {
          const o = event.outcome;
          if (o.status === "completed") return { state: "installed", version: prev.offer.version, restartError: null };
          if (o.status === "cancelled") return { state: "cancelled" };
          return { state: "failed", text: t("update.installFailed", { message: o.message }), offer: prev.offer };
        }
      }
    });
  }, []);

  const install = (offer: UpdateOffer) => {
    setError(null);
    setView({ state: "installing", jobId: null, done: 0, total: null, cancelRequested: false, offer });
    startJob({ kind: "install_update", version: offer.version }, onEvent).catch((e: unknown) => {
      setView({
        state: "failed",
        text: t("update.installFailed", { message: isIpcError(e) ? e.message : t("update.couldNotStart") }),
        offer,
      });
    });
  };

  const cancel = () => {
    if (view.state !== "installing" || view.jobId === null) return;
    setView({ ...view, cancelRequested: true });
    cancelJob(view.jobId).catch(() => {
      // The job's own `finished` event says how it ended.
    });
  };

  const restart = () => {
    restartAfterUpdate().catch((e: unknown) => {
      setView((prev) =>
        prev.state === "installed"
          ? { ...prev, restartError: t("update.restartFailed", { message: isIpcError(e) ? e.message : t("update.unknownError") }) }
          : prev,
      );
    });
  };

  const actions: Actions = { install, cancel, restart };
  const busy = view.state === "checking" || view.state === "installing";

  return (
    <div role="group" aria-label={t("update.heading")} data-testid="updates">
      {alertOpen && (
        <UpdateAlert view={view} inWindow={shell !== null} actions={actions} onClose={() => setAlertOpen(false)} />
      )}
      <SettingGroup>
        <SettingRow
          title={settings ? <span data-testid="update-version">{t("update.version", { current: settings.current_version })}</span> : "…"}
          more={[t("update.intro"), t("update.signing")]}
        >
          <button type="button" data-testid="update-check" onClick={() => void runCheck(false)} disabled={busy}>
            {t("update.check")}
          </button>
        </SettingRow>
        <SettingRow
          title={t("update.startup")}
          titleFor={startupId}
          description={settings ? (settings.check_on_start ? t("update.startupOn") : t("update.startupOff")) : undefined}
          descriptionId={startupNoteId}
        >
          <input
            id={startupId}
            type="checkbox"
            className="switch"
            data-testid="update-startup"
            aria-describedby={settings ? startupNoteId : undefined}
            checked={settings?.check_on_start ?? false}
            disabled={settings === null || saving}
            onChange={(e) => void toggle(e.target.checked)}
          />
        </SettingRow>
      </SettingGroup>
      {error && <p role="alert">{error}</p>}
      <p role="status" data-testid="update-status" data-state={view.state}>
        {view.state === "checking" && t("update.checking")}
        {view.state === "up_to_date" && t("update.upToDate", { current: view.current })}
        {view.state === "cancelled" && t("update.cancelled")}
        {view.state === "installed" && t("update.installedRestart", { version: view.version })}
      </p>
      {view.state === "installed" && (
        <>
          {view.restartError && <p role="alert">{view.restartError}</p>}
          <div className="actions">
            <button type="button" data-testid="update-restart" onClick={restart}>
              {t("update.restartNow")}
            </button>
          </div>
        </>
      )}
      {view.state === "failed" && (
        <>
          <p role="alert" data-testid="update-failed">
            {view.text}
          </p>
          {view.offer && (
            <div className="actions">
              <button type="button" data-testid="update-retry" onClick={() => view.offer && install(view.offer)}>
                {t("update.retry")}
              </button>
            </div>
          )}
        </>
      )}
      {(view.state === "available" || view.state === "installing") && (
        <div role="group" aria-label={t("update.dialogLabel")} data-testid="update-dialog">
          <h4>{t("update.available", { version: view.offer.version, current: view.offer.current_version })}</h4>
          {view.offer.date && <p>{view.offer.date}</p>}
          <h5 id={notesId}>{t("update.notesHeading")}</h5>
          <Notes offer={view.offer} labelId={notesId} />
          {view.offer.install_mode === "manual" ? (
            <>
              <p>{t("update.manual")}</p>
              <p data-testid="update-page">{view.offer.download_page}</p>
              <div className="actions">
                <button type="button" onClick={() => setView({ state: "idle" })}>
                  {t("update.later")}
                </button>
              </div>
            </>
          ) : (
            <>
              {view.offer.needs_admin_prompt && <p>{t("update.adminPrompt")}</p>}
              <p>{t("update.closesApp")}</p>
              <div className="actions">
                <button
                  type="button"
                  data-testid="update-install"
                  disabled={view.state === "installing"}
                  onClick={() => install(view.offer)}
                >
                  {t("update.install")}
                </button>
                {view.state === "available" ? (
                  <button type="button" data-testid="update-later" onClick={() => setView({ state: "idle" })}>
                    {t("update.later")}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="update-cancel"
                    onClick={cancel}
                    disabled={view.jobId === null || view.cancelRequested}
                  >
                    {t("update.cancel")}
                  </button>
                )}
              </div>
            </>
          )}
          {view.state === "installing" && <Progress done={view.done} total={view.total} />}
        </div>
      )}
    </div>
  );
}
