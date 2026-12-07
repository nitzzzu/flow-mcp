// A person's pause before every step on Flow's page: each click, fill and typed text waits a random 0.7-1.8 s
// first (FLOW_MCP_STEP_PAUSE_MS="min-max", "0" turns it off). The owner, 2026-12-07: "be nice to Google Flow".
// Key presses, mouse moves and button downs/ups stay instant: they are the inside of one gesture (a drag, a slider
// stepped with ArrowRight) and a pause there would only stretch it.
import type { Page } from "playwright-core";

const [MIN, MAX] = (() => {
  const raw = (process.env.FLOW_MCP_STEP_PAUSE_MS ?? "700-1800").split("-").map(Number);
  const lo = Number.isFinite(raw[0]) ? Math.max(0, raw[0]) : 700;
  const hi = Number.isFinite(raw[1]) ? Math.max(lo, raw[1]) : lo;
  return [lo, hi];
})();

export function stepPause(): Promise<void> {
  if (MAX <= 0) return Promise.resolve();
  return new Promise((r) => setTimeout(r, MIN + Math.random() * (MAX - MIN)));
}

const PACED = {
  locator: ["click", "dblclick", "fill", "pressSequentially", "check", "uncheck", "selectOption", "setInputFiles"],
  keyboard: ["type", "insertText"],
  mouse: ["click", "dblclick"],
} as const;

const done = new WeakSet<object>();

function pace(proto: Record<string, unknown>, names: readonly string[]): void {
  if (done.has(proto)) return;
  done.add(proto);
  for (const name of names) {
    const real = proto[name];
    if (typeof real !== "function") continue;
    proto[name] = async function (this: unknown, ...args: unknown[]) {
      await stepPause();
      return (real as (...a: unknown[]) => unknown).apply(this, args);
    };
  }
}

/** Installs the pauses on Playwright's Locator, Keyboard and Mouse (once per process; every page shares them). */
export function installStepPauses(page: Page): void {
  pace(Object.getPrototypeOf(page.locator("body")), PACED.locator);
  pace(Object.getPrototypeOf(page.keyboard), PACED.keyboard);
  pace(Object.getPrototypeOf(page.mouse), PACED.mouse);
}
