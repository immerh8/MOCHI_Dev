// A dialog that changes size eases to it (owner request 2026-12-27), and does not when
// animations are off. jsdom has no layout: the sizes and the animations are stand-ins here.
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { setMotion } from "../settings/motionChoice";
import { Panel } from "./Panel";

let height = 200;
let calls: Keyframe[][] = [];

beforeEach(() => {
  height = 200;
  calls = [];
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => 500);
  HTMLElement.prototype.animate = function (frames) {
    calls.push(frames as Keyframe[]);
    return { effect: {}, cancel() {}, onfinish: null } as unknown as Animation;
  };
});
afterEach(() => {
  setMotion("system");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
});

/** Show the next step of a dialog, `h` pixels high. */
async function step(h: number, inTool = false) {
  const ui = (text: string) => (
    <div className={inTool ? "tool-pane" : undefined}>
      <Panel heading="Extract">
        <p>{text}</p>
      </Panel>
    </div>
  );
  const { rerender } = render(ui("one"));
  height = h;
  // The observer runs in a microtask after the change.
  await act(async () => rerender(ui("two")));
}

test("a step of another height is eased, from the size on screen to the new one", async () => {
  await step(320);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.map((f) => f.height)).toEqual(["200px", "320px"]);
});

test("a change that keeps the size animates nothing", async () => {
  await step(200);
  expect(calls).toEqual([]);
});

test("with animations off the new size applies at once", async () => {
  setMotion("off");
  await step(320);
  expect(calls).toEqual([]);
});

test("as the system: its reduce-motion setting is followed", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  await step(320);
  expect(calls).toEqual([]);
});

test("a panel inside a tool is left to the tool's own window", async () => {
  await step(320, true);
  expect(calls).toEqual([]);
});
