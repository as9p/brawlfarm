/** The Calibration page: it preselects the running instance, scores its last frame, says
 * what calibration.toml has changed, and never offers a way to write a coordinate. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Calibration } from "./Calibration";
import type { Calibration as CalibrationPayload, Recorder, Scores } from "../api/calibration";
import { Toaster } from "../components/ui/Toast";
import { CALIBRATION_INTRO } from "../lib/copy";
import { resetToasts } from "../lib/toast";
import { makeInstance } from "../test/fixtures";
import { type FetchCall, jpegResponse, jsonResponse, stubFetch } from "../test/http";
import { renderWithProviders } from "../test/renderWithProviders";

function makeCalibration(overrides: Partial<CalibrationPayload["file"]> = {}): CalibrationPayload {
  return {
    file: { present: true, changed_since_start: false, problems: [], ...overrides },
    constants: [
      {
        name: "PLAY_BUTTON",
        group: "tap",
        default: [1434, 830],
        value: [1434, 826],
        source: "calibration.toml",
      },
      {
        name: "MATCH_THRESHOLD",
        group: "threshold",
        default: 0.85,
        value: 0.85,
        source: "package",
      },
    ],
    templates: [{ name: "play", source: "package", width: 110, height: 60, threshold: 0.85 }],
  };
}

const SCORES: Scores = {
  at: "2026-09-12T19:05:40+00:00",
  width: 1600,
  height: 900,
  state: "menu",
  phase: "at_menu",
  anchors: [
    {
      name: "play",
      threshold: 0.85,
      score: 0.93,
      found: true,
      expected: true,
      box: { x: 1380, y: 790, w: 110, h: 60 },
    },
    {
      name: "matchmaking",
      threshold: 0.85,
      score: 0.41,
      found: false,
      expected: true,
      box: { x: 611, y: 112, w: 276, h: 45 },
    },
  ],
};

const RECORDER: Recorder = {
  on: false,
  frames: 0,
  bytes: 0,
  session: null,
  path: null,
  reason: null,
  last_session: null,
  last_frames: 0,
  flag: false,
  mode: "farm",
};

/** Two configured instances, the second one stopped; `file` reshapes calibration.toml,
 * `scoresStatus` makes the scores route fail, `folderStatus` the folder button. */
function server(
  options: {
    file?: Partial<CalibrationPayload["file"]>;
    calibrationStatus?: number;
    scoresStatus?: number;
    folderStatus?: number;
    instances?: ReturnType<typeof makeInstance>[];
  } = {},
): FetchCall[] {
  return stubFetch((url) => {
    if (url === "/api/instances") {
      return jsonResponse({
        instances: options.instances ?? [
          makeInstance({ name: "Pie64_1", adb_port: 5565, state: "stopped" }),
          makeInstance({ name: "Pie64", state: "farming" }),
        ],
      });
    }
    if (url === "/api/calibration") {
      if (options.calibrationStatus !== undefined) {
        return jsonResponse({ detail: "calibration.toml is unreadable" }, options.calibrationStatus);
      }
      return jsonResponse(makeCalibration(options.file));
    }
    if (url === "/api/calibration/open-folder") {
      if (options.folderStatus !== undefined) {
        return jsonResponse({ detail: "Only on Windows" }, options.folderStatus);
      }
      return jsonResponse(null, 204);
    }
    if (url.endsWith("/calibration/scores")) {
      if (options.scoresStatus !== undefined) {
        return jsonResponse({ detail: "no frame yet" }, options.scoresStatus);
      }
      return jsonResponse(SCORES);
    }
    if (url.endsWith("/recorder")) return jsonResponse(RECORDER);
    if (url.endsWith("/preview.jpg")) return jpegResponse();
    throw new Error(`unstubbed request: ${url}`);
  }).calls;
}

function mount() {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/calibration" element={<Calibration />} />
      </Routes>
      <Toaster />
    </>,
    { route: "/calibration" },
  );
}

function overlay(): SVGSVGElement {
  return screen.getByTestId("overlay") as unknown as SVGSVGElement;
}

beforeEach(() => {
  URL.createObjectURL = (() => "blob:fake/1") as typeof URL.createObjectURL;
  URL.revokeObjectURL = (() => undefined) as typeof URL.revokeObjectURL;
});

afterEach(() => {
  resetToasts();
  vi.unstubAllGlobals();
});

describe("Calibration", () => {
  it("names itself and preselects the first running instance", async () => {
    server();
    mount();
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "Calibration",
    ]);
    // Pie64_1 is listed first and is stopped, so the running Pie64 is the one preselected.
    expect(await screen.findByRole("button", { name: "Pie64" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Pie64_1" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("says in plain words what the page is for", async () => {
    server();
    mount();
    expect(await screen.findByText(CALIBRATION_INTRO)).toBeInTheDocument();
    expect(CALIBRATION_INTRO).toBe(
      "What brawlfarm looks for on the screen. Green means found where expected; nothing " +
        "here changes settings.",
    );
  });

  it("lays out the header, the two-column body and the three bottom regions in order", async () => {
    server();
    mount();
    const body = await screen.findByTestId("calibration-body");
    const toolbar = screen.getByTestId("calibration-toolbar");
    const header = screen.getByRole("heading", { level: 1, name: "Calibration" }).closest("header");
    expect(header).not.toBeNull();
    // Header, then toolbar, then body, then the band, in document order.
    const band = screen.getByTestId("calibration-band");
    const order = [header as Element, toolbar, body, band];
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(within(toolbar).getByRole("button", { name: "Open calibration folder" })).toBeInTheDocument();
    // The frame column comes first, the anchor table second.
    expect(body.children[0]).toBe(screen.getByTestId("calibration-frame"));
    expect(within(screen.getByTestId("calibration-anchors")).getByRole("heading", { level: 2 })).toHaveTextContent(
      "What it looks for",
    );
    // Recorder, Observe and Thresholds, left to right.
    expect(await within(band).findAllByRole("heading", { level: 2 })).toSatisfy((headings: HTMLElement[]) =>
      headings.map((h) => h.textContent).join(",") === "Recorder,Observe,Thresholds",
    );
    // No region sits in a bordered card any more.
    expect(band.querySelector(".rounded-\\[10px\\]")).toBeNull();
  });

  it("puts the frame age beside the screen chip", async () => {
    server();
    mount();
    const frame = await screen.findByTestId("calibration-frame");
    expect(await within(frame).findByText(/^Frame .+ ago$/)).toBeInTheDocument();
  });

  it("names the overlay control by outcome rather than by the drawing", async () => {
    server();
    mount();
    const group = await screen.findByRole("radiogroup", { name: "Show" });
    expect(within(group).getAllByRole("radio").map((radio) => radio.textContent)).toEqual([
      "Where it taps",
      "What it looks for",
      "Both",
    ]);
    expect(screen.queryByText("Taps")).toBeNull();
    expect(screen.queryByText("Anchors")).toBeNull();
  });

  it("offers the four screen filters and starts on all of them", async () => {
    server();
    mount();
    const group = await screen.findByRole("radiogroup", { name: "Screen" });
    expect(within(group).getAllByRole("radio").map((radio) => radio.textContent)).toEqual([
      "Menu",
      "Brawlers",
      "Match",
      "All",
    ]);
    expect(within(group).getByRole("radio", { name: "All" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("reads the frame back as two labelled chips under a heading in plain words", async () => {
    server();
    mount();
    expect(await screen.findByText("Screen: Main menu")).toBeInTheDocument();
    expect(screen.getByText("Step: At the menu")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "What it looks for" }),
    ).toBeInTheDocument();
  });

  it("scores every anchor and marks the one that drifted", async () => {
    server();
    mount();
    // Found by its status word: "Play button" is also the tap constant's label on the
    // overlay, and the overlay is on screen before the scores arrive.
    const play = (await screen.findByText("Found")).closest("tr");
    expect(within(play as HTMLElement).getByText("Play button")).toBeInTheDocument();
    expect(within(play as HTMLElement).getByText("93%")).toBeInTheDocument();
    expect(within(play as HTMLElement).getByText("just now")).toBeInTheDocument();
    const drifted = screen.getByText("Players found").closest("tr");
    expect(within(drifted as HTMLElement).getByText("Missing")).toBeInTheDocument();
    expect(within(drifted as HTMLElement).getByText("never")).toBeInTheDocument();
  });

  it("lists the overridden constant with its value, the packaged one and its source", async () => {
    server();
    mount();
    const row = (await screen.findByText("1434, 826")).closest("tr") as HTMLElement;
    expect(within(row).getByText("Play button")).toBeInTheDocument();
    expect(within(row).getByText("Packaged value 1434, 830")).toBeInTheDocument();
    expect(within(row).getByText("override")).toBeInTheDocument();
    // A threshold is listed whether or not anyone has overridden it.
    expect(screen.getByText("Match confidence")).toBeInTheDocument();
  });

  it("prints every problem the file has", async () => {
    server({ file: { problems: ["PLAY_BUTTON: expected two integers"] } });
    mount();
    expect(await screen.findByText("PLAY_BUTTON: expected two integers")).toBeInTheDocument();
  });

  it("warns that a changed file does not reach an instance already running", async () => {
    server({ file: { changed_since_start: true } });
    mount();
    expect(
      await screen.findByText(
        "The calibration file changed. Instances started before that keep the old values until you restart them.",
      ),
    ).toBeInTheDocument();
  });

  it("asks for the first capture when there is no frame yet", async () => {
    server({ scoresStatus: 404 });
    mount();
    // Once, where the frame would be; the anchor table beside it says only that it has
    // nothing yet rather than repeating the sentence.
    await waitFor(() => {
      expect(
        screen.getAllByText(
          "Start Pie64 to see its screen. Matches appear once it sends the first picture.",
        ),
      ).toHaveLength(1);
    });
    expect(
      within(screen.getByTestId("calibration-anchors")).getByText("Nothing yet."),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("overlay")).toBeNull();
  });

  it("shows a failed read and retries it", async () => {
    const calls = server({ calibrationStatus: 500 });
    mount();
    expect(await screen.findByText("calibration.toml is unreadable")).toBeInTheDocument();
    const before = calls.filter((call) => call.url === "/api/calibration").length;
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(calls.filter((call) => call.url === "/api/calibration").length).toBeGreaterThan(
        before,
      );
    });
  });

  it("draws both layers, then one at a time", async () => {
    server();
    mount();
    await waitFor(() => {
      expect(overlay().querySelectorAll('[data-kind="anchor"]')).toHaveLength(2);
    });
    expect(overlay().querySelectorAll('[data-kind="tap"]')).toHaveLength(1);

    await userEvent.click(screen.getByRole("radio", { name: "Where it taps" }));
    expect(overlay().querySelectorAll('[data-kind="anchor"]')).toHaveLength(0);
    expect(overlay().querySelectorAll('[data-kind="tap"]')).toHaveLength(1);

    await userEvent.click(screen.getByRole("radio", { name: "What it looks for" }));
    expect(overlay().querySelectorAll('[data-kind="tap"]')).toHaveLength(0);
    expect(overlay().querySelectorAll('[data-kind="anchor"]')).toHaveLength(2);
  });

  it("opens the calibration folder, and says so when the platform cannot", async () => {
    const calls = server();
    mount();
    await userEvent.click(
      await screen.findByRole("button", { name: "Open calibration folder" }),
    );
    await waitFor(() => {
      expect(calls.some((call) => call.url === "/api/calibration/open-folder")).toBe(true);
    });
    expect(
      calls.find((call) => call.url === "/api/calibration/open-folder")?.init?.method,
    ).toBe("POST");
  });

  it("toasts the API's own sentence when the folder cannot be opened", async () => {
    server({ folderStatus: 501 });
    mount();
    await userEvent.click(
      await screen.findByRole("button", { name: "Open calibration folder" }),
    );
    expect(await screen.findByText("Only on Windows")).toBeInTheDocument();
  });

  it("says there is no instance yet and links to adding one", async () => {
    server({ instances: [] });
    mount();
    expect(await screen.findByRole("heading", { name: "No instances yet" })).toBeInTheDocument();
    expect(
      screen.getByText("Calibration needs an instance to read frames from."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add instance" })).toHaveAttribute(
      "href",
      "/settings/instances",
    );
  });
});
