import { describe, expect, it } from "vitest";
import { attachZoomGestures } from "./gestures.ts";
import { MAX_ZOOM, MIN_ZOOM } from "./view.ts";

/** The scrolling area: Node's EventTarget plus where it sits on the screen, enough without a browser */
const fakeArea = () =>
  Object.assign(new EventTarget(), { getBoundingClientRect: () => ({ left: 100, top: 50, right: 900, bottom: 1050, width: 800, height: 1000 }) });

/** An event the area may cancel, with the fields of a wheel, key, touch or gesture event */
const event = (type: string, fields: Record<string, unknown> = {}) => Object.assign(new Event(type, { cancelable: true }), fields);
const finger = (clientX: number, clientY: number) => ({ clientX, clientY });

function setup(start = 1, limits: { min?: number; max?: number } = {}) {
  const area = fakeArea();
  const calls: { zoom: number; at?: { x: number; y: number } }[] = [];
  let zoom = start;
  const detach = attachZoomGestures(area as unknown as HTMLElement, {
    zoom: () => zoom,
    onZoom: (next, at) => {
      zoom = next;
      calls.push(at ? { zoom: next, at } : { zoom: next });
    },
    ...limits,
  });
  const send = (e: Event) => {
    area.dispatchEvent(e);
    return e;
  };
  return { area, calls, detach, send };
}

describe("wheel", () => {
  it("zooms in around the pointer with Ctrl and leaves the browser's own zoom alone", () => {
    const { calls, send } = setup();
    const wheel = send(event("wheel", { ctrlKey: true, deltaY: -100, deltaMode: 0, clientX: 300, clientY: 250 }));
    expect(wheel.defaultPrevented).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.zoom).toBeCloseTo(Math.exp(0.2), 5);
    // Relative to the area, not the window
    expect(calls[0]?.at).toEqual({ x: 200, y: 200 });
  });

  it("counts a line of Firefox like 33 pixels and zooms out on a turn downwards", () => {
    const { calls, send } = setup();
    send(event("wheel", { metaKey: true, deltaY: 3, deltaMode: 1, clientX: 100, clientY: 50 }));
    expect(calls[0]?.zoom).toBeCloseTo(Math.exp(-3 * 33 * 0.002), 5);
  });

  it("scrolls as usual without Ctrl or Cmd", () => {
    const { calls, send } = setup();
    const wheel = send(event("wheel", { deltaY: -100, deltaMode: 0, clientX: 300, clientY: 250 }));
    expect(wheel.defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
  });

  it("stops at the largest zoom and calls nothing once it is reached", () => {
    const { calls, send } = setup(MAX_ZOOM);
    const wheel = send(event("wheel", { ctrlKey: true, deltaY: -500, deltaMode: 0, clientX: 300, clientY: 250 }));
    // Still prevented: otherwise the browser zooms the whole page at the end
    expect(wheel.defaultPrevented).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe("keys", () => {
  it("steps with Ctrl plus and minus, and goes back to 100 % with Ctrl 0", () => {
    const { calls, send } = setup();
    send(event("keydown", { ctrlKey: true, key: "+" }));
    send(event("keydown", { metaKey: true, key: "=" }));
    send(event("keydown", { ctrlKey: true, key: "-" }));
    send(event("keydown", { ctrlKey: true, key: "0" }));
    expect(calls).toEqual([{ zoom: 1.25 }, { zoom: 1.5 }, { zoom: 1.25 }, { zoom: 1 }]);
  });

  it("leaves other keys and Ctrl with Alt to the browser", () => {
    const { calls, send } = setup();
    const plain = send(event("keydown", { key: "+" }));
    const alt = send(event("keydown", { ctrlKey: true, altKey: true, key: "+" }));
    const other = send(event("keydown", { ctrlKey: true, key: "f" }));
    expect([plain.defaultPrevented, alt.defaultPrevented, other.defaultPrevented]).toEqual([false, false, false]);
    expect(calls).toEqual([]);
  });

  it("keeps the browser from zooming the page at the smallest step", () => {
    const { calls, send } = setup(MIN_ZOOM);
    expect(send(event("keydown", { ctrlKey: true, key: "-" })).defaultPrevented).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe("two fingers", () => {
  it("zoom with the distance between them, around the point between them", () => {
    const { calls, send } = setup();
    send(event("touchstart", { touches: [finger(200, 150), finger(400, 150)] }));
    const move = send(event("touchmove", { touches: [finger(100, 150), finger(500, 150)] }));
    expect(move.defaultPrevented).toBe(true);
    expect(calls).toEqual([{ zoom: 2, at: { x: 200, y: 100 } }]);
  });

  it("leave a single finger to scrolling, also after the second one is lifted", () => {
    const { calls, send } = setup();
    expect(send(event("touchmove", { touches: [finger(200, 150)] })).defaultPrevented).toBe(false);
    send(event("touchstart", { touches: [finger(200, 150), finger(400, 150)] }));
    send(event("touchend", { touches: [finger(200, 150)] }));
    expect(send(event("touchmove", { touches: [finger(100, 150), finger(500, 150)] })).defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
  });

  it("stay within the limits given", () => {
    const { calls, send } = setup(1, { max: 1.5 });
    send(event("touchstart", { touches: [finger(200, 150), finger(400, 150)] }));
    send(event("touchmove", { touches: [finger(0, 150), finger(800, 150)] }));
    expect(calls).toEqual([{ zoom: 1.5, at: { x: 300, y: 100 } }]);
  });
});

describe("Safari's gestures", () => {
  it("multiply the zoom at the start by the scale", () => {
    const { calls, send } = setup(1.5);
    expect(send(event("gesturestart", { scale: 1, clientX: 300, clientY: 250 })).defaultPrevented).toBe(true);
    send(event("gesturechange", { scale: 2, clientX: 300, clientY: 250 }));
    expect(calls).toEqual([{ zoom: 3, at: { x: 200, y: 200 } }]);
  });
});

describe("detach", () => {
  it("stops listening", () => {
    const { calls, detach, send } = setup();
    detach();
    const wheel = send(event("wheel", { ctrlKey: true, deltaY: -100, deltaMode: 0, clientX: 300, clientY: 250 }));
    send(event("keydown", { ctrlKey: true, key: "+" }));
    expect(wheel.defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
  });
});
