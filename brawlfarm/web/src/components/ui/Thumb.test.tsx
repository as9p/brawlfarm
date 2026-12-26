/** The preview box: it polls, it skips the frames that have not changed, it ages, it
 * retries, it never leaks an object URL, and its image is marked private so the pull
 * request's screenshots can blur it. */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Thumb } from "./Thumb";
import { jpegResponse, jsonResponse, stubFetch } from "../../test/http";

const created: string[] = [];
const revoked: string[] = [];

beforeEach(() => {
  created.length = 0;
  revoked.length = 0;
  let counter = 0;
  URL.createObjectURL = (() => {
    counter += 1;
    const url = `blob:fake/${counter}`;
    created.push(url);
    return url;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = ((url: string) => {
    revoked.push(url);
  }) as typeof URL.revokeObjectURL;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Thumb", () => {
  it("fetches the preview, draws nothing over it and marks the image private", async () => {
    const { calls } = stubFetch(() => jpegResponse());
    render(<Thumb name="Pie64" refreshMs={false} />);
    const image = await screen.findByRole("img", { name: "Pie64 screen" });
    expect(image).toHaveAttribute("src", "blob:fake/1");
    expect(image).toHaveAttribute("data-private");
    expect(image.parentElement).toHaveTextContent("");
    expect(calls[0].url).toBe("/api/instances/Pie64/preview.jpg");
  });

  it("hands up the frame's own timestamp, not the moment of the fetch", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-10T12:00:05Z"));
    stubFetch(() => jpegResponse({ "last-modified": "Thu, 10 Sep 2026 12:00:00 GMT" }));
    const frames: number[] = [];
    render(
      <Thumb name="Pie64" refreshMs={false} onFrame={(takenAt) => frames.push(takenAt)} />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(frames).toEqual([Date.parse("2026-09-10T12:00:00Z")]);
  });

  it("refreshes on the interval and revokes the url it replaced", async () => {
    vi.useFakeTimers();
    // No etag at all: every answer is a frame we have not seen.
    const { calls } = stubFetch(() => jpegResponse());
    render(<Thumb name="Pie64" refreshMs={1000} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(calls).toHaveLength(2);
    expect(revoked).toEqual(["blob:fake/1"]);
    expect(created).toEqual(["blob:fake/1", "blob:fake/2"]);
  });

  it("keeps the frame it is showing while the etag stays the same", async () => {
    vi.useFakeTimers();
    const { calls } = stubFetch(() => jpegResponse({ etag: '"one"' }));
    render(<Thumb name="Pie64" refreshMs={1000} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(calls).toHaveLength(2);
    expect(calls[1].init?.headers).toEqual({ "if-none-match": '"one"' });
    expect(created).toEqual(["blob:fake/1"]);
    expect(revoked).toEqual([]);
  });

  it("takes a new frame when the etag changes and revokes the one it dropped", async () => {
    vi.useFakeTimers();
    let frame = 0;
    stubFetch(() => {
      frame += 1;
      return jpegResponse({ etag: `"${frame}"` });
    });
    render(<Thumb name="Pie64" refreshMs={1000} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(created).toEqual(["blob:fake/1", "blob:fake/2"]);
    expect(revoked).toEqual(["blob:fake/1"]);
    expect(screen.getByRole("img", { name: "Pie64 screen" })).toHaveAttribute("src", "blob:fake/2");
  });

  it("fetches again as soon as refreshKey changes", async () => {
    const { calls } = stubFetch(() => jpegResponse());
    const { rerender } = render(<Thumb name="Pie64" refreshMs={false} refreshKey={0} />);
    await screen.findByRole("img", { name: "Pie64 screen" });
    expect(calls).toHaveLength(1);
    rerender(<Thumb name="Pie64" refreshMs={false} refreshKey={1} />);
    await vi.waitFor(() => {
      expect(calls).toHaveLength(2);
    });
  });

  it("shows the failure detail in the box and retries 15 s later", async () => {
    vi.useFakeTimers();
    const { calls } = stubFetch(() => jsonResponse({ detail: "boom" }, 503));
    render(<Thumb name="Pie64" refreshMs={false} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(
      screen.getByText("No screenshot yet. Check that the instance is running."),
    ).toBeInTheDocument();
    expect(screen.getByText("Retrying in 15 s.")).toBeInTheDocument();
    expect(screen.queryByText(/boom/)).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(calls).toHaveLength(2);
  });

  it("revokes its object url when it unmounts", async () => {
    stubFetch(() => jpegResponse());
    const { unmount } = render(<Thumb name="Pie64" refreshMs={false} />);
    await screen.findByRole("img", { name: "Pie64 screen" });
    unmount();
    expect(revoked).toEqual(["blob:fake/1"]);
  });
  it("says when a pressed capture is in flight, and never says the same thing twice", async () => {
    vi.useFakeTimers();
    stubFetch(() => jpegResponse({ etag: '"one"' }));
    const busy: boolean[] = [];
    const onBusyChange = (next: boolean) => busy.push(next);
    const { rerender } = render(
      <Thumb name="Pie64" refreshMs={1000} refreshKey={0} onBusyChange={onBusyChange} />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    // Neither the load a mount starts nor the poll a second later is a press, and a
    // control that went dead once a second would flicker rather than inform.
    expect(busy).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(busy).toEqual([]);

    rerender(<Thumb name="Pie64" refreshMs={1000} refreshKey={1} onBusyChange={onBusyChange} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(busy).toEqual([true, false]);
    // The poll the press scheduled is background again.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(busy).toEqual([true, false]);
  });

  it("closes the in-flight signal when the pressed capture fails", async () => {
    vi.useFakeTimers();
    stubFetch(() => jsonResponse({ detail: "boom" }, 503));
    const busy: boolean[] = [];
    const onBusyChange = (next: boolean) => busy.push(next);
    const { rerender } = render(
      <Thumb name="Pie64" refreshMs={false} refreshKey={0} onBusyChange={onBusyChange} />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    rerender(<Thumb name="Pie64" refreshMs={false} refreshKey={1} onBusyChange={onBusyChange} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(busy).toEqual([true, false]);
  });

  it("frees the control when a prop change throws away the pressed capture", async () => {
    vi.useFakeTimers();
    let land = () => {};
    stubFetch(
      () =>
        new Promise<Response>((resolve) => {
          land = () => resolve(jpegResponse());
        }),
    );
    const busy: boolean[] = [];
    const onBusyChange = (next: boolean) => busy.push(next);
    const { rerender } = render(
      <Thumb name="Pie64" refreshMs={1000} refreshKey={0} onBusyChange={onBusyChange} />,
    );
    rerender(<Thumb name="Pie64" refreshMs={1000} refreshKey={1} onBusyChange={onBusyChange} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(busy).toEqual([true]);
    // The tab goes hidden mid-capture: that fetch never settles, and the control it
    // disabled has to be freed anyway.
    rerender(<Thumb name="Pie64" refreshMs={false} refreshKey={1} onBusyChange={onBusyChange} />);
    expect(busy).toEqual([true, false]);
    await act(async () => {
      land();
      await vi.advanceTimersByTimeAsync(0);
    });
  });
});
