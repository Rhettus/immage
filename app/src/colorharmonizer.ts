// SPDX-License-Identifier: GPL-3.0-or-later
// Pure TypeScript port of darktable's colorharmonizer.c UCS/RYB hue LUTs,
// harmony node angles, and slider/swatch sRGB color helpers.

const LUT_SIZE = 720;
const TWO_PI = Math.PI * 2;
const HARMONY_OFFSETS: readonly (readonly number[])[] = [
  [0],                             // 0: monochromatic
  [-1 / 12, 0, 1 / 12],            // 1: analogous
  [-1 / 12, 0, 1 / 12, 6 / 12],    // 2: analogous complementary
  [0, 6 / 12],                     // 3: complementary
  [0, 5 / 12, 7 / 12],             // 4: split complementary
  [-1 / 12, 1 / 12],               // 5: dyad
  [0, 4 / 12, 8 / 12],             // 6: triad
  [-1 / 12, 1 / 12, 5 / 12, 7 / 12], // 7: tetrad
  [0, 3 / 12, 6 / 12, 9 / 12],     // 8: square
];

// darktable dt_UCS_L_star_to_Y / Y_to_dt_UCS_L_star
function yToUcsLStar(y: number): number {
  const y06316 = Math.pow(Math.max(y, 0), 0.631651345306265);
  return 2.098883786377 * y06316 / (y06316 + 1.12426773749357);
}
const L_WHITE = yToUcsLStar(1.0);

function ucsLStarToY(lStar: number): number {
  const denom = 2.098883786377 - lStar;
  if (denom <= 1e-12) return 1e6;
  return Math.pow(1.12426773749357 * lStar / denom, 1.5831518565279648);
}

// darktable dt_UCS_JCH_to_xyY -> D65 XYZ -> linear sRGB -> sRGB gamma
// (darktable/src/common/colorspaces_inline_conversions.h lines 1475-1572)
function ucsJchToSrgb(J: number, C: number, H: number): [number, number, number] {
  const L_star = Math.min(Math.max(J * L_WHITE, 0), 2.098883786377 - 1e-6);
  const M = L_star !== 0
    ? Math.pow((C * L_WHITE) / (15.932993652962535 * Math.pow(L_star, 0.6523997524738018)), 0.8322850678616855)
    : 0;
  const U_star_prime = M * Math.cos(H);
  const V_star_prime = M * Math.sin(H);
  const UV_star_0 = -5.037522385190711 * U_star_prime - 2.504856328185843 * V_star_prime;
  const UV_star_1 =  4.760029407436461 * U_star_prime + 2.874012963239247 * V_star_prime;
  const UV_0 = (-1.49217352929 * UV_star_0) / (Math.abs(UV_star_0) - 1.39656225667);
  const UV_1 = (-1.52488637914 * UV_star_1) / (Math.abs(UV_star_1) - 1.4513954287);
  const xyD_0 = 0.167171472114775 * UV_0 + 0.141299802443708 * UV_1 - 0.00801531300850582;
  const xyD_1 = -0.150959086409163 * UV_0 - 0.155185060382272 * UV_1 - 0.00843312433578007;
  const xyD_2 = 0.940254742367256 * UV_0 + 1.0 * UV_1 - 0.0256325967652889;
  const div = xyD_2 >= 0 ? Math.max(1e-30, xyD_2) : Math.min(-1e-30, xyD_2);
  const x = xyD_0 / div;
  const y = xyD_1 / div;
  const Y = ucsLStarToY(L_star);
  if (y <= 1e-12) return [-1, -1, -1];
  const X = (x * Y) / y;
  const Z = ((1.0 - x - y) * Y) / y;
  // D65 XYZ -> linear Rec709/sRGB
  const rLin =  3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
  const gLin = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
  const bLin =  0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
  const gamma = (v: number) =>
    v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return [gamma(rLin), gamma(gLin), gamma(bLin)];
}

function findMaxChroma(ucsHue: number): number {
  const H = ucsHue * TWO_PI - Math.PI;
  let lo = 0;
  let hi = 2.0;
  for (let i = 0; i < 16; i++) {
    const mid = 0.5 * (lo + hi);
    const [r, g, b] = ucsJchToSrgb(0.65, mid, H);
    if (r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function ucsHueToSrgb(ucsHue: number): [number, number, number] {
  const h = ((ucsHue % 1) + 1) % 1;
  const H = h * TWO_PI - Math.PI;
  const C = findMaxChroma(h) * 0.85;
  const [r, g, b] = ucsJchToSrgb(0.65, C, H);
  return [Math.min(1, Math.max(0, r)), Math.min(1, Math.max(0, g)), Math.min(1, Math.max(0, b))];
}

function srgbToCss([r, g, b]: [number, number, number]): string {
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
}

export function ucsHueToCss(ucsHue: number): string {
  return srgbToCss(ucsHueToSrgb(ucsHue));
}

// Gossett RGB hue -> RYB hue (darktable/src/common/color_ryb.h)
const RYB_Y_VTX = [0, 1 / 3, 0.472217, 0.611105, 0.715271, 5 / 6, 1];
function rgbHueToRybHue(h: number): number {
  const x = ((h % 1) + 1) % 1;
  const seg = Math.min(5, Math.floor(x * 6));
  const t = x * 6 - seg;
  return RYB_Y_VTX[seg] + t * (RYB_Y_VTX[seg + 1] - RYB_Y_VTX[seg]);
}

function linearSrgbToHue(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d <= 1e-10) return 0;
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h /= 6;
  return h < 0 ? h + 1 : h;
}

function srgbToLinear(v: number): number {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function hueDist(a: number, b: number): number {
  const d = Math.abs(a - b);
  return d > 0.5 ? 1 - d : d;
}

function hueLerp(a: number, b: number, t: number): number {
  let d = b - a;
  if (d > 0.5) d -= 1;
  else if (d < -0.5) d += 1;
  const r = a + d * t;
  return ((r % 1) + 1) % 1;
}

let ucsToRybLut: Float32Array | null = null;
let rybToUcsLut: Float32Array | null = null;

function ensureLuts(): void {
  if (ucsToRybLut && rybToUcsLut) return;
  ucsToRybLut = new Float32Array(LUT_SIZE);
  rybToUcsLut = new Float32Array(LUT_SIZE);
  for (let i = 0; i < LUT_SIZE; i++) {
    const [r, g, b] = ucsHueToSrgb(i / LUT_SIZE);
    const rgbHue = linearSrgbToHue(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b));
    ucsToRybLut[i] = rgbHueToRybHue(rgbHue);
  }
  for (let j = 0; j < LUT_SIZE; j++) {
    const target = j / LUT_SIZE;
    let bestD = 2;
    let bestI = 0;
    for (let i = 0; i < LUT_SIZE; i++) {
      const d = hueDist(ucsToRybLut[i], target);
      if (d < bestD) { bestD = d; bestI = i; }
    }
    rybToUcsLut[j] = bestI / LUT_SIZE;
  }
}

export function ucsToRyb(ucsHue: number): number {
  ensureLuts();
  const h = ((ucsHue % 1) + 1) % 1;
  const f = h * LUT_SIZE;
  const i0 = Math.floor(f) % LUT_SIZE;
  const i1 = (i0 + 1) % LUT_SIZE;
  return hueLerp(ucsToRybLut![i0], ucsToRybLut![i1], f - Math.floor(f));
}

export function rybToUcs(rybHue: number): number {
  ensureLuts();
  const h = ((rybHue % 1) + 1) % 1;
  const f = h * LUT_SIZE;
  const i0 = Math.floor(f) % LUT_SIZE;
  const i1 = (i0 + 1) % LUT_SIZE;
  return hueLerp(rybToUcsLut![i0], rybToUcsLut![i1], f - Math.floor(f));
}

export function getHarmonyNodes(
  rule: number,
  anchorHue: number,
  customHues: readonly number[],
  numCustomNodes: number,
): number[] {
  if (rule === 9) {
    const n = Math.min(4, Math.max(2, Math.round(numCustomNodes || 4)));
    return Array.from({ length: n }, (_, i) => ((customHues[i] ?? i * 0.25) % 1 + 1) % 1);
  }
  const offsets = HARMONY_OFFSETS[rule] ?? HARMONY_OFFSETS[3];
  const rotDeg = Math.round(ucsToRyb(anchorHue) * 360) % 360;
  const rot = rotDeg / 360;
  return offsets.map(off => rybToUcs(((off + rot) % 1 + 1) % 1));
}

let cachedRybTrack: string | null = null;
export function rybHueTrack(): string {
  if (cachedRybTrack) return cachedRybTrack;
  const stops: string[] = [];
  for (let i = 0; i <= 12; i++) {
    const ryb = i / 12;
    stops.push(`${ucsHueToCss(rybToUcs(ryb))} ${(ryb * 100).toFixed(1)}%`);
  }
  cachedRybTrack = `linear-gradient(to right, ${stops.join(", ")})`;
  return cachedRybTrack;
}

export function nodeSatTrack(ucsHue: number): string {
  const h = ((ucsHue % 1) + 1) % 1;
  const H = h * TWO_PI - Math.PI;
  const maxC = findMaxChroma(h);
  const swatchC = maxC * 0.85;
  const c0 = srgbToCss(ucsJchToSrgb(0.65, 0, H));
  const cMid = srgbToCss(ucsJchToSrgb(0.65, swatchC, H));
  const cMax = srgbToCss(ucsJchToSrgb(0.65, maxC, H));
  return `linear-gradient(to right, ${c0} 0%, ${cMid} 50%, ${cMax} 100%)`;
}
