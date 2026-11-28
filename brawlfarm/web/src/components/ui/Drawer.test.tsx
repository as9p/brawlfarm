/** The alerts drawer's frame: a modal dialog that traps focus, closes on Escape and
 * closes when the scrim is clicked. */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Button } from "./Button";
import { Drawer } from "./Drawer";

describe("Drawer", () => {
  it("renders nothing while closed", () => {
    const { container } = render(
      <Drawer open={false} onClose={vi.fn()} title="Alerts">
        <p>rows</p>
      </Drawer>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("is a modal dialog named by its title, with its actions in the header", () => {
    render(
      <Drawer
        open
        onClose={vi.fn()}
        title="Alerts"
        actions={<Button variant="quiet">Dismiss all</Button>}
      >
        <p>rows</p>
      </Drawer>,
    );
    const dialog = screen.getByRole("dialog", { name: "Alerts" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(
      screen.getByRole("button", { name: "Dismiss all" }),
    ).toBeInTheDocument();
  });

  it("closes on Escape", async () => {
    const onClose = vi.fn();
    render(
      <Drawer open onClose={onClose} title="Alerts">
        <p>rows</p>
      </Drawer>,
    );
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps Tab inside the panel", async () => {
    render(
      <Drawer open onClose={vi.fn()} title="Alerts">
        <Button variant="quiet">Dismiss</Button>
      </Drawer>,
    );
    const close = screen.getByRole("button", { name: "Close" });
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
    // The header, Close included, comes before the children in the DOM, so Tab reaches
    // Close first and wraps from Dismiss back to it.
    await userEvent.tab();
    expect(close).toHaveFocus();
    await userEvent.tab();
    expect(dismiss).toHaveFocus();
    await userEvent.tab();
    expect(close).toHaveFocus();
  });

  it("leaves focus alone when the caller re-renders with a fresh onClose", () => {
    const panel = (
      <Drawer open onClose={() => undefined} title="Alerts">
        <Button variant="quiet">Dismiss</Button>
      </Drawer>
    );
    const { rerender } = render(panel);
    screen.getByRole("button", { name: "Dismiss" }).focus();
    // A caller that builds onClose inline hands over a new function every render. That must
    // not re-run the focus effect, whose cleanup returns focus to whatever opened the panel.
    rerender(
      <Drawer open onClose={() => undefined} title="Alerts">
        <Button variant="quiet">Dismiss</Button>
      </Drawer>,
    );
    expect(screen.getByRole("button", { name: "Dismiss" })).toHaveFocus();
  });

  it("stays mounted, inert and hidden while it slides out, then unmounts", async () => {
    vi.useFakeTimers();
    try {
      const panel = (open: boolean) => (
        <Drawer open={open} onClose={vi.fn()} title="Alerts">
          <p>rows</p>
        </Drawer>
      );
      const { rerender } = render(panel(true));
      rerender(panel(false));
      // On its way out: no longer a dialog to assistive tech, and nothing in it clickable.
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByText("rows").closest("[inert]")).not.toBeNull();
      // jsdom fires no transitionend, so the fallback timer has to finish the exit.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(screen.queryByText("rows")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("locks the page behind it and puts the body back the way it found it", () => {
    document.body.style.overflow = "auto";
    const panel = (open: boolean) => (
      <Drawer open={open} onClose={vi.fn()} title="Alerts">
        <p>rows</p>
      </Drawer>
    );
    const { rerender } = render(panel(true));
    expect(document.body.style.overflow).toBe("hidden");
    // The captured value, not a hard-coded "": a second modal closing would otherwise
    // unlock the page behind the first.
    rerender(panel(false));
    expect(document.body.style.overflow).toBe("auto");
    document.body.style.overflow = "";
  });
});
