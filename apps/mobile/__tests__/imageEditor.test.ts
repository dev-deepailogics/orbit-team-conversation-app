import { arrowHead, fitContain, toImagePoint } from '../src/features/chat/annotations';
import { withExtension } from '../src/features/chat/utils';

describe('fitContain', () => {
  it('scales a wide photo to the box width and centers it vertically', () => {
    expect(fitContain({ width: 4000, height: 2000 }, { width: 400, height: 800 })).toEqual({ scale: 0.1, x: 0, y: 300 });
  });
});

describe('toImagePoint', () => {
  const image = { width: 4000, height: 2000 };
  const fit = fitContain(image, { width: 400, height: 800 });

  it('maps a touch on the photo to photo pixels', () => {
    expect(toImagePoint(200, 400, fit, image)).toEqual({ x: 2000, y: 1000 });
  });

  it('clamps touches in the letterbox onto the photo edge', () => {
    expect(toImagePoint(-10, 100, fit, image)).toEqual({ x: 0, y: 0 });
    expect(toImagePoint(500, 790, fit, image)).toEqual({ x: 4000, y: 2000 });
  });
});

describe('arrowHead', () => {
  it('puts both barbs behind the tip, mirrored across the shaft', () => {
    const [l, r] = arrowHead(0, 0, 100, 0, 10);
    expect(l.x).toBeCloseTo(100 - 10 * Math.cos((28 * Math.PI) / 180));
    expect(r.x).toBeCloseTo(l.x);
    expect(l.y).toBeCloseTo(-r.y);
    expect(Math.abs(l.y)).toBeGreaterThan(0);
  });
});

describe('withExtension', () => {
  it('swaps or adds the extension', () => {
    expect(withExtension('IMG_1.HEIC', 'jpg')).toBe('IMG_1.jpg');
    expect(withExtension('clip.final.mov', 'mp4')).toBe('clip.final.mp4');
    expect(withExtension('photo', 'jpg')).toBe('photo.jpg');
    expect(withExtension('.hidden', 'jpg')).toBe('file.jpg');
  });
});
