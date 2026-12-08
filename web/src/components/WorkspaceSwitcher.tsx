import { Check, Layers, LayoutGrid, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fetchWorkspaces, removeWorkspace } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { useResource } from "../lib/useResource";

interface WorkspaceSwitcherProps {
  currentWorkspaceId?: string;
  isLocalhost: boolean;
  onSwitchWorkspace: (id: string | null) => void;
}

export function WorkspaceSwitcher({ currentWorkspaceId, isLocalhost, onSwitchWorkspace }: WorkspaceSwitcherProps) {
  const { t } = useI18n();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const dropdown = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const [revision, setRevision] = useState(0);
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState(false);
  const open = position !== null;
  const load = useCallback((signal: AbortSignal) => fetchWorkspaces(signal), [revision]);
  const { data, pending, error } = useResource(open ? "workspace-switcher" : null, load);

  useEffect(() => {
    if (!open) return;
    dropdown.current?.focus({ preventScroll: true });
    function onPointerDown(event: PointerEvent) {
      if (!(event.target instanceof Node)) return;
      if (!dropdown.current?.contains(event.target) && !trigger.current?.contains(event.target)) setPosition(null);
    }
    function close() { setPosition(null); }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
      trigger.current?.focus();
    }
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  function choose(workspaceId: string | null) {
    setPosition(null);
    if (workspaceId === currentWorkspaceId) trigger.current?.focus();
    onSwitchWorkspace(workspaceId);
  }

  async function remove(workspaceId: string) {
    setRemoving(workspaceId);
    setRemoveError(false);
    try {
      await removeWorkspace(workspaceId);
      if (workspaceId === currentWorkspaceId) choose(null);
      else setRevision((value) => value + 1);
    } catch {
      setRemoveError(true);
    } finally {
      setRemoving(null);
    }
  }

  return (
    <>
      <button type="button" ref={trigger} className="icon-button ws-switcher-trigger"
        aria-label={t("workspaces.switch")} title={t("workspaces.switch")} aria-expanded={open}
        aria-controls={open ? id : undefined} onClick={(event) => {
          if (open) { setPosition(null); return; }
          const rect = event.currentTarget.getBoundingClientRect();
          setRemoveError(false);
          setRevision((value) => value + 1);
          setPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 288)), top: rect.bottom + 6 });
        }}>
        <Layers size={16} aria-hidden />
      </button>
      {position && createPortal(
        <div ref={dropdown} id={id} tabIndex={-1} role="region" aria-label={t("workspaces.title")}
          className="crumb-dropdown ws-switcher-dropdown" style={position}>
          <div className="crumb-dropdown-header">{t("workspaces.title")}</div>
          <div className="crumb-dropdown-body" aria-busy={pending}>
            {removeError && <p className="crumb-dropdown-message" role="alert">{t("workspaces.removeError")}</p>}
            {error && <p className="crumb-dropdown-message" role="alert">{error}</p>}
            {pending && <p className="crumb-dropdown-message" role="status">{t("workspaces.loading")}</p>}
            {!pending && !error && !data?.workspaces.length && <p className="crumb-dropdown-message">{t("workspaces.empty")}</p>}
            {!pending && <ul className="crumb-dropdown-list">
              {data?.workspaces.map((ws) => {
                const current = ws.id === currentWorkspaceId;
                const removeLabel = t("workspaces.remove", { name: ws.rootName });
                const status = t(ws.watching ? "workspaces.live" : ws.active ? "workspaces.active" : "workspaces.idle");
                return (
                  <li key={ws.id} className="ws-switcher-row">
                    <button type="button" className={`crumb-dropdown-item${current ? " is-active" : ""}`}
                      aria-current={current || undefined} disabled={!ws.exists || removing !== null} onClick={() => choose(ws.id)}>
                      {ws.exists && <span className={`hub-dot${ws.watching ? " is-live" : ws.active ? " is-active" : ""}`}
                        role="img" aria-label={status} title={status} />}
                      <span className="ws-switcher-label">
                        <span className="truncate">{ws.rootName}</span>
                        {ws.rootPath && <span className="hub-path truncate" title={ws.rootPath}>{ws.rootPath}</span>}
                      </span>
                      {!ws.exists && <span className="hub-missing">{t("workspaces.missing")}</span>}
                      {current && <Check size={14} className="crumb-item-trailing" aria-hidden />}
                    </button>
                    {isLocalhost && <button type="button" className="icon-button hub-remove" aria-label={removeLabel}
                      title={removeLabel} disabled={removing !== null} onClick={(event) => {
                        event.stopPropagation();
                        void remove(ws.id);
                      }}>
                      <Trash2 size={14} aria-hidden />
                    </button>}
                  </li>
                );
              })}
            </ul>}
          </div>
          <footer className="ws-switcher-footer">
            <button type="button" className="crumb-dropdown-item" disabled={removing !== null} onClick={() => choose(null)}>
              <LayoutGrid size={15} aria-hidden />{t("workspaces.all")}
            </button>
          </footer>
        </div>,
        document.body,
      )}
    </>
  );
}
