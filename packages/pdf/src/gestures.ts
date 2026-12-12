/*
 * Zoom with the gestures and keys people know from viewers, on the scrolling area of a page view and nowhere else:
 * Ctrl or Cmd with the wheel and the pinch of a trackpad (the browser sends both as a wheel event with `ctrlKey`), two
 * fingers on a touch screen, Safari's gesture events, and Ctrl or Cmd with plus, minus and 0. Without this, the browser
 * zooms the whole page instead. Plain DOM without a framework, like the text layer.
 */
import { clampZoom, MAX_ZOOM, MIN_ZOOM, nextZoom } from "./view.ts";

export interface ZoomGestureOptions {
  /** The zoom that holds now */
  zoom: () => number;
  /**
   * Called with the new zoom and the point that is to stay in place, in CSS pixels from the top-left corner of the
   * visible area; without a point (keys) the middle stays
   */
  onZoom: (zoom: number, at?: { x: number; y: number }) => void;
  /** Smallest and largest zoom; default the ends of ZOOM_STEPS */
  min?: number;
  max?: number;
}

/** How strongly a wheel step zooms: a notch of a mouse (100 pixels) by about a fifth, the small steps of a trackpad finely */
const WHEEL_FACTOR = 0.002;

interface PointerEventLike {
  clientX: number;
  clientY: number;
}

type Area = HTMLElement;

const pointIn = (area: Area, event: PointerEventLike) => {
  const rect = area.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
};

function onWheel(area: Area, options: Required<Pick<ZoomGestureOptions, "min" | "max">> & ZoomGestureOptions) {
  return (event: Event) => {
    const wheel = event as WheelEvent;
    if (!(wheel.ctrlKey || wheel.metaKey)) return;
    event.preventDefault();
    // A line or a page as unit (Firefox with a mouse) counts like a notch
    const pixels = wheel.deltaMode === 0 ? wheel.deltaY : wheel.deltaY * 33;
    const zoom = clampZoom(options.zoom() * Math.exp(-pixels * WHEEL_FACTOR), options.min, options.max);
    if (zoom !== options.zoom()) options.onZoom(zoom, pointIn(area, wheel));
  };
}

function onKey(options: Required<Pick<ZoomGestureOptions, "min" | "max">> & ZoomGestureOptions) {
  return (event: Event) => {
    const key = event as KeyboardEvent;
    if (!(key.ctrlKey || key.metaKey) || key.altKey) return;
    const zoom = options.zoom();
    const target = key.key === "+" || key.key === "=" ? nextZoom(zoom, 1) : key.key === "-" ? nextZoom(zoom, -1) : key.key === "0" ? 1 : null;
    if (target === null) return;
    event.preventDefault();
    const clamped = clampZoom(target, options.min, options.max);
    if (clamped !== zoom) options.onZoom(clamped);
  };
}

/** Two fingers: the zoom follows the distance between them, around the point between them */
function pinch(area: Area, options: Required<Pick<ZoomGestureOptions, "min" | "max">> & ZoomGestureOptions) {
  let start: { distance: number; zoom: number } | null = null;
  const fingers = (event: TouchEvent) => {
    const [a, b] = [event.touches[0], event.touches[1]];
    if (!a || !b) return null;
    return {
      distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      middle: { clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 },
    };
  };
  return {
    start: (event: Event) => {
      const two = fingers(event as TouchEvent);
      start = two && two.distance > 0 ? { distance: two.distance, zoom: options.zoom() } : null;
    },
    move: (event: Event) => {
      const two = fingers(event as TouchEvent);
      if (!start || !two) return;
      event.preventDefault();
      const zoom = clampZoom((start.zoom * two.distance) / start.distance, options.min, options.max);
      if (zoom !== options.zoom()) options.onZoom(zoom, pointIn(area, two.middle));
    },
    end: (event: Event) => {
      if ((event as TouchEvent).touches.length < 2) start = null;
    },
  };
}

/** Safari on macOS and iOS: `gesturechange` carries the scale since `gesturestart` */
function safariGesture(area: Area, options: Required<Pick<ZoomGestureOptions, "min" | "max">> & ZoomGestureOptions) {
  let startZoom = 1;
  return {
    start: (event: Event) => {
      event.preventDefault();
      startZoom = options.zoom();
    },
    change: (event: Event) => {
      event.preventDefault();
      const gesture = event as Event & { scale: number; clientX: number; clientY: number };
      const zoom = clampZoom(startZoom * gesture.scale, options.min, options.max);
      if (zoom !== options.zoom()) options.onZoom(zoom, pointIn(area, gesture));
    },
  };
}

/**
 * Listens on `area`, the scrolling area of the pages, and returns the function that stops listening. Keys count while
 * the focus is in the area; the area must take the focus (`tabindex="0"`).
 */
export function attachZoomGestures(area: Area, options: ZoomGestureOptions): () => void {
  const full = { ...options, min: options.min ?? MIN_ZOOM, max: options.max ?? MAX_ZOOM };
  const touch = pinch(area, full);
  const safari = safariGesture(area, full);
  const listeners: [string, (event: Event) => void][] = [
    ["wheel", onWheel(area, full)],
    ["keydown", onKey(full)],
    ["touchstart", touch.start],
    ["touchmove", touch.move],
    ["touchend", touch.end],
    ["touchcancel", touch.end],
    ["gesturestart", safari.start],
    ["gesturechange", safari.change],
  ];
  // Not passive: preventDefault keeps the browser from zooming the whole page
  for (const [type, listener] of listeners) area.addEventListener(type, listener, { passive: false });
  return () => {
    for (const [type, listener] of listeners) area.removeEventListener(type, listener);
  };
}
