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
import { X } from "lucide-react";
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
        className={`absolute flex flex-col border-line bg-panel outline-none transition-[translate,opacity] ${timing} max-[819px]:inset-x-0 max-[819px]:bottom-0 max-[819px]:max-h-[82vh] max-[819px]:rounded-t-[10px] max-[819px]:border-t max-[819px]:pb-[env(safe-area-inset-bottom)] min-[820px]:top-0 min-[820px]:right-0 min-[820px]:h-full min-[820px]:w-[400px] min-[820px]:border-l ${shown ? "translate-0 opacity-100" : "opacity-0 motion-safe:max-[819px]:translate-y-full motion-safe:min-[820px]:translate-x-full"}`}
      >
        {/* On a phone the panel is a sheet from the bottom edge, with a grab bar on top.
            Under reduced motion it only fades: the slide classes are motion-safe. */}
        <header className="relative flex h-[52px] shrink-0 items-center gap-2 border-b border-line pr-3 pl-4">
          <span
            aria-hidden="true"
            className="absolute top-1.5 left-1/2 h-1 w-9 -translate-x-1/2 rounded-full bg-line min-[820px]:hidden"
          />
          <h2 className="flex-1 text-[15px] font-semibold tracking-[-0.005em]">{title}</h2>
          {actions}
          <Button variant="secondary" size="sm" onClick={onClose} aria-label="Close">
            <X aria-hidden="true" size={14} />
          </Button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
