import { hexToRgb, colorDistanceRgb } from './team-color-agent.service';

describe('hexToRgb', () => {
  it('parses 6-digit hex', () => {
    expect(hexToRgb('#ff0000')).toEqual([255, 0, 0]);
    expect(hexToRgb('00ff00')).toEqual([0, 255, 0]);
  });

  it('parses 3-digit hex', () => {
    expect(hexToRgb('#f0a')).toEqual([255, 0, 170]);
  });

  it('returns null for invalid input', () => {
    expect(hexToRgb('')).toBeNull();
    expect(hexToRgb(null)).toBeNull();
    expect(hexToRgb('#gg0000')).toBeNull();
  });
});

describe('colorDistanceRgb', () => {
  it('is zero for identical colours', () => {
    expect(colorDistanceRgb([10, 20, 30], [10, 20, 30])).toBe(0);
  });

  it('matches euclidean distance', () => {
    const d = colorDistanceRgb([0, 0, 0], [3, 4, 0]);
    expect(d).toBe(5);
  });
});
