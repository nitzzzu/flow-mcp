// Human pace on Flow's page.
// 1. A pause before every step: each click, fill and typed text waits a random 0.7-1.8 s first
//    (FLOW_MCP_STEP_PAUSE_MS="min-max", "0" turns it off). Key presses and button downs/ups stay instant: they are the
//    inside of one gesture (a drag, a slider stepped with ArrowRight), and a pause there would only stretch it.
// 2. A curved pointer path: before a click or hover the pointer travels from where it last was to a random point inside
//    the target along a bezier curve, easing in and out (FLOW_MCP_MOUSE_PATH=straight turns it off). A target outside
//    the window is left to Playwright, which scrolls it into view itself.
import type { Locator, Mouse, Page } from "playwright-core";

const [MIN, MAX] = (() => {
  const raw = (process.env.FLOW_MCP_STEP_PAUSE_MS ?? "700-1800").split("-").map(Number);
  const lo = Number.isFinite(raw[0]) ? Math.max(0, raw[0]) : 700;
  const hi = Number.isFinite(raw[1]) ? Math.max(lo, raw[1]) : lo;
  return [lo, hi];
})();
const CURVES = (process.env.FLOW_MCP_MOUSE_PATH ?? "curve") !== "straight";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const between = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

export function stepPause(): Promise<void> {
  return MAX <= 0 ? Promise.resolve() : sleep(between(MIN, MAX));
}

type Point = { x: number; y: number };
const where = new WeakMap<object, Point>(); // the pointer's last position, per Mouse
let realMove: Mouse["move"] | undefined;

/** The points of a curved path from `a` to `b`: a cubic bezier whose two control points sit off the straight line on
 *  random sides, sampled with ease-in-out so the pointer starts and stops slowly. Exported for tests. */
export function curvePath(a: Point, b: Point, rnd: () => number = Math.random): Point[] {
  const dx = b.x - a.x, dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 4) return [b];
  const nx = -dy / dist, ny = dx / dist; // the unit normal of the straight line
  const bend = () => (rnd() < 0.5 ? -1 : 1) * Math.min(140, dist * (0.08 + rnd() * 0.17));
  const o1 = bend(), o2 = bend();
  const c1 = { x: a.x + dx * 0.3 + nx * o1, y: a.y + dy * 0.3 + ny * o1 };
  const c2 = { x: a.x + dx * 0.7 + nx * o2, y: a.y + dy * 0.7 + ny * o2 };
  const steps = Math.max(12, Math.min(45, Math.round(dist / 18)));
  const out: Point[] = [];
  for (let i = 1; i <= steps; i++) {
    const s = i / steps;
    const t = s < 0.5 ? 2 * s * s : 1 - (-2 * s + 2) ** 2 / 2;
    const u = 1 - t;
    out.push({
      x: u ** 3 * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t ** 3 * b.x,
      y: u ** 3 * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t ** 3 * b.y,
    });
  }
  out[out.length - 1] = b;
  return out;
}

async function travel(mouse: Mouse, to: Point): Promise<void> {
  if (!realMove) return;
  const from = where.get(mouse) ?? { x: to.x + between(-200, 200), y: to.y + between(80, 240) };
  for (const p of curvePath(from, to)) {
    await realMove.call(mouse, p.x, p.y);
    await sleep(between(6, 14));
  }
  where.set(mouse, to);
}

/** Moves the pointer along a curve to a random point inside the locator's box, and returns that point relative to the
 *  box (to hand on as the click's `position`), or undefined when the target is not on screen. */
async function travelTo(locator: Locator, given?: Point): Promise<Point | undefined> {
  if (!CURVES) return undefined;
  const page: Page = locator.page();
  const box = await locator.boundingBox({ timeout: 2000 }).catch(() => null);
  if (!box || box.width < 1 || box.height < 1) return undefined;
  const [w, h] = await page.evaluate(() => [innerWidth, innerHeight]).catch(() => [0, 0]);
  if (box.x < 0 || box.y < 0 || box.x + box.width > w || box.y + box.height > h) return undefined;
  const rel = given ?? { x: box.width * between(0.35, 0.65), y: box.height * between(0.35, 0.65) };
  await travel(page.mouse, { x: box.x + rel.x, y: box.y + rel.y });
  return rel;
}

type Opts = { position?: Point; force?: boolean; trial?: boolean } | undefined;
type Fn = (...a: unknown[]) => Promise<unknown>;
const done = new WeakSet<object>();

function wrap(proto: Record<string, unknown>, name: string, around: (real: Fn) => Fn): void {
  const real = proto[name];
  if (typeof real === "function") proto[name] = around(real as Fn);
}

/** Installs the pauses and curves on Playwright's Locator, Keyboard and Mouse (once per process; pages share them). */
export function installStepPauses(page: Page): void {
  const loc = Object.getPrototypeOf(page.locator("body")) as Record<string, unknown>;
  const kb = Object.getPrototypeOf(page.keyboard) as Record<string, unknown>;
  const ms = Object.getPrototypeOf(page.mouse) as Record<string, unknown>;
  if (done.has(loc)) return;
  done.add(loc);
  realMove = ms.move as Mouse["move"];

  for (const name of ["click", "dblclick", "check", "uncheck"]) {
    wrap(loc, name, (real) => async function (this: Locator, ...args: unknown[]) {
      await stepPause();
      const opts = args[0] as Opts;
      if (!opts?.force && !opts?.trial) {
        const rel = await travelTo(this, opts?.position);
        if (rel) args[0] = { ...(opts ?? {}), position: rel };
      }
      return real.apply(this, args);
    });
  }
  wrap(loc, "hover", (real) => async function (this: Locator, ...args: unknown[]) {
    const opts = args[0] as Opts;
    const rel = opts?.force || opts?.trial ? undefined : await travelTo(this, opts?.position);
    if (rel) args[0] = { ...(opts ?? {}), position: rel };
    return real.apply(this, args);
  });
  for (const name of ["fill", "pressSequentially", "selectOption", "setInputFiles"]) {
    wrap(loc, name, (real) => async function (this: unknown, ...args: unknown[]) {
      await stepPause();
      return real.apply(this, args);
    });
  }
  for (const name of ["type", "insertText"]) {
    wrap(kb, name, (real) => async function (this: unknown, ...args: unknown[]) {
      await stepPause();
      return real.apply(this, args);
    });
  }
  wrap(ms, "move", (real) => async function (this: Mouse, ...args: unknown[]) {
    const [x, y] = args as [number, number];
    const out = await real.apply(this, args);
    where.set(this, { x, y });
    return out;
  });
  for (const name of ["click", "dblclick"]) {
    wrap(ms, name, (real) => async function (this: Mouse, ...args: unknown[]) {
      await stepPause();
      const [x, y] = args as [number, number];
      await travel(this, { x, y });
      return real.apply(this, args);
    });
  }
}
