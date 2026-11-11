export const X11_COLORS: Record<string, [number, number, number]> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  green: [0, 255, 0],
  blue: [0, 0, 255],
  yellow: [255, 255, 0],
  cyan: [0, 255, 255],
  magenta: [255, 0, 255],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  lightgray: [211, 211, 211],
  lightgrey: [211, 211, 211],
  darkgray: [169, 169, 169],
  darkgrey: [169, 169, 169],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  orange: [255, 165, 0],
  navy: [0, 0, 128],
  maroon: [128, 0, 0],
  purple: [128, 0, 128],
  brown: [165, 42, 42],
  pink: [255, 192, 203],
  cadetblue: [95, 158, 160],
  steelblue: [70, 130, 180],
  beige: [245, 245, 220],
  wheat: [245, 222, 179],
  bisque: [255, 228, 196],
};

export function resolveColorName(rawName: string): { r: number; g: number; b: number } {
  const name = rawName.trim().toLowerCase();

  if (name.startsWith('rgb:')) {
    const parts = name.substring(4).split('/');
    if (parts.length === 3) {
      const parsePart = (p: string) => {
        const val = parseInt(p, 16);
        if (p.length === 1) return (val << 4) | val;
        if (p.length === 2) return val;
        if (p.length === 3) return val >> 4;
        return (val >> 8) & 0xff;
      };
      return { r: parsePart(parts[0]), g: parsePart(parts[1]), b: parsePart(parts[2]) };
    }
  }

  if (name.startsWith('#')) {
    const hex = name.substring(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return { r, g, b };
    }
    if (hex.length === 6) {
      const r = parseInt(hex.substring(0, 2), 16);
      const g = parseInt(hex.substring(2, 4), 16);
      const b = parseInt(hex.substring(4, 6), 16);
      return { r, g, b };
    }
  }

  const grayMatch = name.match(/^gray([0-9]+)$/) || name.match(/^grey([0-9]+)$/);
  if (grayMatch) {
    const pct = parseInt(grayMatch[1], 10);
    const v = Math.round((pct / 100) * 255);
    return { r: v, g: v, b: v };
  }

  const clean = name.replace(/[\s\-_]+/g, '');
  if (X11_COLORS[clean]) {
    const [r, g, b] = X11_COLORS[clean];
    return { r, g, b };
  }

  return { r: 0, g: 0, b: 0 };
}
