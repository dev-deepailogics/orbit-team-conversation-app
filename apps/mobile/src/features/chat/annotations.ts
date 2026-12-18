// Marks drawn on a photo in the image editor. Coordinates are in the photo's own pixels, so the
// same list renders on screen (scaled to fit) and into the saved full-resolution copy.

export type Tool = 'pen' | 'arrow' | 'rect' | 'ellipse' | 'text';
export type ShapeTool = 'arrow' | 'rect' | 'ellipse';

export type Annotation =
  | { kind: 'pen'; color: string; width: number; points: number[] } // flat [x0, y0, x1, y1, …]
  | { kind: ShapeTool; color: string; width: number; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'text'; color: string; size: number; x: number; y: number; text: string };

export interface Size {
  width: number;
  height: number;
}

// How a photo sits inside the canvas ("contain"): its scale and top-left offset.
export function fitContain(image: Size, box: Size) {
  const scale = Math.min(box.width / image.width, box.height / image.height);
  return {
    scale,
    x: (box.width - image.width * scale) / 2,
    y: (box.height - image.height * scale) / 2,
  };
}

// A touch on the canvas → photo pixels, clamped so marks can't start or run off the photo.
export function toImagePoint(touchX: number, touchY: number, fit: ReturnType<typeof fitContain>, image: Size) {
  const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max);
  return {
    x: clamp((touchX - fit.x) / fit.scale, image.width),
    y: clamp((touchY - fit.y) / fit.scale, image.height),
  };
}

// The two short lines of an arrowhead at (x2, y2), each `length` long and ~28° off the shaft.
export function arrowHead(x1: number, y1: number, x2: number, y2: number, length: number) {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const spread = (28 * Math.PI) / 180;
  return [angle - spread, angle + spread].map(a => ({ x: x2 - length * Math.cos(a), y: y2 - length * Math.sin(a) }));
}
