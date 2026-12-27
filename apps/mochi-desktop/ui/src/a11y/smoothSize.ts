// Dialogs that change size ease to the new size (owner request 2026-12-27): a jump from one
// step of a dialog to the next is hard on the eyes. One ref callback on a `.dialog-layer`
// watches its dialog; nothing waits for the animation, and with animations off (Settings, or
// the system's reduce-motion) the dialog takes its new size at once, as before.
import { motionAllowed } from "../settings/motionChoice";

/** Long enough to follow, short enough not to wait for. */
export const RESIZE_MS = 260;
const EASING = "cubic-bezier(0.3, 0, 0.2, 1)";

interface Size {
  width: number;
  height: number;
}

/** The laid-out size: whole pixels, without the entrance animation's transform. */
const sizeOf = (el: HTMLElement): Size => ({ width: el.offsetWidth, height: el.offsetHeight });
const near = (a: Size, b: Size) => Math.abs(a.width - b.width) < 2 && Math.abs(a.height - b.height) < 2;

/**
 * Ref callback for a `.dialog-layer`. Changes of the content are what is eased; a size that
 * follows the program's window (or a text box the user drags) is only noted, so it never lags
 * behind the pointer. A panel inside a tool is part of the tool's page: the tool's own window
 * eases instead.
 */
export function smoothSize(layer: HTMLElement | null): (() => void) | undefined {
  const box = layer?.querySelector<HTMLElement>(":scope > .dialog");
  if (!layer || !box || layer.closest(".tool-pane") || typeof ResizeObserver === "undefined") return undefined;

  let shown = sizeOf(box);
  let running: { animation: Animation; to: Size } | null = null;

  const settle = () => {
    const from = running ? sizeOf(box) : shown;
    // The size the content asks for, measured with a running animation lifted.
    const effect = running?.animation.effect ?? null;
    if (running) running.animation.effect = null;
    const to = sizeOf(box);
    const fits = box.scrollHeight <= box.clientHeight;
    if (running && near(to, running.to)) {
      running.animation.effect = effect;
      return;
    }
    running?.animation.cancel();
    running = null;
    shown = to;
    // Hidden before or now (a closed tool window): opening has its own entrance.
    if (from.height === 0 || to.height === 0 || near(from, to) || !motionAllowed()) return;

    // `clip` keeps focus from scrolling the half-grown box; one that scrolls keeps its place.
    const overflow = fits ? "clip" : "hidden";
    const frame = (s: Size) => ({ width: `${s.width}px`, height: `${s.height}px`, overflow });
    const animation = box.animate([frame(from), frame(to)], { duration: RESIZE_MS, easing: EASING });
    running = { animation, to };
    animation.onfinish = () => {
      if (running?.animation === animation) running = null;
    };
  };

  const changes = new MutationObserver(settle);
  changes.observe(box, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["hidden", "open", "class", "data-state"],
  });
  // A picture takes its size when it has loaded; `load` does not bubble.
  box.addEventListener("load", settle, true);
  // Reads only, so it cannot loop.
  const resizes = new ResizeObserver(() => {
    if (!running) shown = sizeOf(box);
  });
  resizes.observe(box);

  return () => {
    changes.disconnect();
    resizes.disconnect();
    box.removeEventListener("load", settle, true);
    running?.animation.cancel();
  };
}
