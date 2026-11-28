/**
 * A right-side modal panel.
 *
 * Focus moves into the panel on open, Tab cycles inside it, Escape closes it, and focus
 * returns to whatever opened it: useFocusTrap owns all four, and Dialog shares the same
 * hook, so the two modals cannot drift apart.
 *
 * The page behind it does not scroll either: the body keeps its own overflow while the
 * panel is open and gets the captured value back on close, never a hard-coded "", so a
 * confirm opening over the drawer cannot unlock the page when it closes.
 *
 * It slides in from the right edge and leaves the same way, the scrim fading with it.
 * While it leaves it is inert and hidden from assistive tech, so nothing can be clicked or
 * read on a panel that is already on its way out.
 */
import { type ReactNode, useEffect, useRef } from "react";

import { Button } from "./Button";
import { useFocusTrap } from "./useFocusTrap";
import { useHeldWhileLeaving, usePresence } from "./usePresence";

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}

const EXIT_MS = 200;

export function Drawer({ open, onClose, ...content }: DrawerProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const { mounted, shown } = usePresence(open, panelRef, EXIT_MS);
  const { title, children, actions } = useHeldWhileLeaving(open, content);
  useFocusTrap(open, panelRef, onClose);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  if (!mounted) return null;

  // Arriving takes the sheet curve at 240 ms; leaving is quicker, so the page is never
  // waiting on a panel the reader already dismissed.
  const timing = shown
    ? "duration-[240ms] ease-[var(--ease-sheet)]"
    : "duration-[200ms] ease-[var(--ease-sheet)]";

  return (
    <div
      className="fixed inset-0 z-40"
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
        aria-label={title}
        tabIndex={-1}
        className={`absolute right-0 top-0 flex h-full w-[360px] flex-col border-l border-line bg-panel outline-none transition-[translate,opacity] ${timing} ${shown ? "translate-x-0" : "translate-x-full motion-reduce:translate-x-0 motion-reduce:opacity-0"}`}
      >
        <header className="flex h-[52px] shrink-0 items-center justify-between border-b border-line px-4">
          <h2 className="text-[15px] font-semibold tracking-[-0.005em]">{title}</h2>
          <div className="flex items-center gap-2">
            {actions}
            <Button variant="quiet" size="sm" onClick={onClose}>
              Close
            </Button>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
