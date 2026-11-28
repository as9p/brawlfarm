/**
 * A centred modal.
 *
 * The same focus contract as Drawer, because it is literally the same hook. A click on the
 * backdrop closes it and a click on the panel does not, which is why the backdrop is the
 * panel's sibling rather than its parent: no click has to be stopped from propagating.
 *
 * It arrives with a short fade and a small scale up from 0.96, and leaves the way it came,
 * a little faster. Under reduced motion only the fade is left.
 */
import { type ReactNode, useId, useRef } from "react";

import { useFocusTrap } from "./useFocusTrap";
import { useHeldWhileLeaving, usePresence } from "./usePresence";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}

const EXIT_MS = 150;

export function Dialog({ open, onClose, ...content }: DialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { mounted, shown } = usePresence(open, panelRef, EXIT_MS);
  const { title, children, actions } = useHeldWhileLeaving(open, content);
  useFocusTrap(open, panelRef, onClose);

  if (!mounted) return null;

  const timing = shown
    ? "duration-[200ms] ease-[var(--ease-fluid)]"
    : "duration-[150ms] ease-[var(--ease-fluid)]";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      inert={!open}
      aria-hidden={open ? undefined : true}
    >
      <div
        aria-hidden="true"
        className={`absolute inset-0 bg-scrim transition-opacity ${timing} ${shown ? "opacity-100" : "opacity-0"}`}
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`relative w-[480px] max-w-full rounded-[10px] border border-line bg-panel outline-none transition-[scale,opacity] ${timing} ${shown ? "scale-100 opacity-100" : "scale-[0.96] opacity-0 motion-reduce:scale-100"}`}
      >
        <h2
          id={titleId}
          className="border-b border-line px-4 py-3 text-[15px] font-semibold tracking-[-0.005em]"
        >
          {title}
        </h2>
        <div className="px-4 py-3 text-[13px] leading-[1.5]">{children}</div>
        {actions !== undefined && (
          <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
            {actions}
          </div>
        )}
      </div>
    </div>
  );
}
