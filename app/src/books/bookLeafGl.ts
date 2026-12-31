// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The turning leaf drawn with WebGL: one canvas over the open book, the page a
// bent sheet of a few dozen columns, each face the page as books_render.rs
// draws it (the Proof pictures), lit by its tilt, with its shadow on the page
// below. Drawn this way, and not as 3D-transformed page elements, because
// WebKitGTK on NVIDIA's 580 driver leaks a file handle for many frames of a
// CSS 3D scene with see-through layers (about 90 a turn), and an app started
// from the desktop hangs at 1024; this canvas leaked none measurable over 200
// frames. The book at rest stays the page elements.

import type { Book } from "../bindings";

/** The fold's shade by binding, from the spine out: [where, as a share of the page, red, green, blue, alpha]. */
export const SHADES: Record<Book["binding"], [number, number, number, number, number][]> = {
  hardcover: [[0, 40, 28, 10, 0.34], [0.04, 40, 28, 10, 0.14], [0.11, 40, 28, 10, 0.04], [0.18, 255, 255, 255, 0.07], [0.30, 0, 0, 0, 0], [0.88, 0, 0, 0, 0], [1, 0, 0, 0, 0.05]],
  layflat: [[0, 40, 28, 10, 0.16], [0.014, 40, 28, 10, 0.04], [0.03, 0, 0, 0, 0]],
  softcover: [[0, 30, 20, 8, 0.55], [0.05, 30, 20, 8, 0.28], [0.13, 30, 20, 8, 0.10], [0.22, 255, 255, 255, 0.05], [0.34, 0, 0, 0, 0]],
  zine: [[0, 40, 28, 10, 0.22], [0.025, 40, 28, 10, 0.06], [0.06, 0, 0, 0, 0]],
};

/** The same shade as a CSS gradient, for the pages at rest. */
export function shadeCss(binding: Book["binding"], side: "left" | "right"): string {
  const stops = SHADES[binding].map(([at, r, g, b, a]) => `rgb(${r} ${g} ${b} / ${a}) ${+(at * 100).toFixed(2)}%`);
  return `linear-gradient(${side === "left" ? "to left" : "to right"}, ${stops.join(", ")})`;
}

/** The editor's paper (books.css --paper): the print's white shows as it. */
const PAPER = [0xf8 / 255, 0xf5 / 255, 0xef / 255];
/** The CSS perspective of .bk-book. */
const DEPTH = 1900;
/** Columns the sheet is drawn in. */
const COLUMNS = 64;
const MAX_TEXTURES = 8;

export type LeafFrame = {
  /** degrees the leaf has turned, 0 to 180 */
  angle: number;
  forward: boolean;
  /** degrees the outer edge runs ahead of the spine edge now */
  bend: number;
  /** px the leaf lifts off the block as it turns */
  lift: number;
  front: string;
  back: string;
  binding: Book["binding"];
  /** the paper's grain, as on the pages at rest (not in Proof) */
  grain: boolean;
};

const VS = `#version 300 es
in vec3 pos; in vec2 uv; in vec3 nrm;
uniform vec2 center; uniform vec2 origin; uniform vec2 area; uniform float depth;
out vec2 vUv; out vec3 vN; out vec3 vP;
void main() {
  vUv = uv; vN = nrm; vP = pos;
  float w = (depth - pos.z) / depth;
  vec2 c = center - origin;
  vec2 n0 = vec2(c.x / area.x * 2.0 - 1.0, 1.0 - c.y / area.y * 2.0);
  vec2 rel = pos.xy - center;
  gl_Position = vec4(n0.x * w + rel.x * 2.0 / area.x, n0.y * w - rel.y * 2.0 / area.y, -pos.z / depth * w, w);
}`;

const FS = `#version 300 es
precision highp float;
in vec2 vUv; in vec3 vN; in vec3 vP;
uniform sampler2D front; uniform sampler2D back; uniform sampler2D noise;
uniform bool forward; uniform bool grain; uniform vec2 page; uniform vec3 eye; uniform vec3 paper;
uniform float stopAt[8]; uniform vec4 stopColor[8]; uniform int stops;
out vec4 o;
vec4 shadeAt(float d) {
  if (d <= stopAt[0]) return stopColor[0];
  for (int i = 1; i < 8; i++) {
    if (i >= stops) break;
    if (d <= stopAt[i]) return mix(stopColor[i - 1], stopColor[i], (d - stopAt[i - 1]) / max(1e-4, stopAt[i] - stopAt[i - 1]));
  }
  return stopColor[stops - 1];
}
void main() {
  vec3 toEye = normalize(eye - vP);
  vec3 n = normalize(vN);
  bool isFront = dot(n, toEye) >= 0.0;
  float u = vUv.x;
  // each face's own left edge is 0: the front of a right-hand page starts at the spine, a left-hand page ends there
  float tu = isFront ? (forward ? u : 1.0 - u) : (forward ? 1.0 - u : u);
  vec2 tc = vec2(tu, vUv.y);
  vec3 c = isFront ? texture(front, tc).rgb : texture(back, tc).rgb;
  c = mix(c, c * paper, smoothstep(0.93, 0.995, min(c.r, min(c.g, c.b))));
  if (grain) { vec4 g = texture(noise, tc * page / 128.0); c = mix(c, g.rgb, g.a); }
  vec4 s = shadeAt(u);
  c = c * (1.0 - s.a) + s.rgb;
  // a face keeps its own colours lying flat and as it faces the reader, greying only as it turns edge on; light from the
  // upper left adds a little on the side that faces it, and a sheen runs along the curve
  if (!isFront) n = -n;
  vec3 L = normalize(vec3(-0.3, -0.4, 1.0));
  float facing = sqrt(clamp(n.z, 0.0, 1.0));
  float side = 0.06 * dot(n.xy, L.xy) / length(L.xy);
  float spec = pow(max(dot(n, normalize(L + toEye)), 0.0), 40.0) * 0.08 * (1.0 - abs(n.z));
  o = vec4(c * clamp(0.55 + 0.45 * facing + side, 0.0, 1.04) + spec, 1.0);
}`;

const SHADOW_FS = `#version 300 es
precision highp float;
in vec2 vUv; in vec3 vN; in vec3 vP;
uniform float edge; uniform float reach; uniform float strength;
out vec4 o;
void main() {
  float t = clamp(abs(vP.x - edge) / max(1.0, reach), 0.0, 1.0);
  o = vec4(0.0, 0.0, 0.0, strength * (1.0 - t));
}`;

/** The canvas's box around a book of two `px` by `ph` pages, in the book's own pixels: room for the leaf standing up. */
export function leafFrame(px: number, ph: number) {
  const mx = Math.ceil(px * 0.12), my = Math.ceil(ph * 0.32);
  return { left: -mx, top: -my, width: 2 * px + 2 * mx, height: ph + 2 * my };
}

type Program = { p: WebGLProgram; u: (name: string) => WebGLUniformLocation | null };

export class LeafGl {
  private gl: WebGL2RenderingContext;
  private leaf: Program;
  private shadow: Program;
  private vbo: WebGLBuffer;
  private ibo: WebGLBuffer;
  private shadowVbo: WebGLBuffer;
  private vao: WebGLVertexArrayObject;
  private shadowVao: WebGLVertexArrayObject;
  private textures = new Map<string, WebGLTexture>();
  private noise: WebGLTexture | null = null;
  private verts = new Float32Array((COLUMNS + 1) * 2 * 8);
  private px = 0;
  private ph = 0;
  private mx = 0;
  private my = 0;
  lost = false;

  /** A renderer on `canvas`, or null where WebGL 2 is not to be had. */
  static create(canvas: HTMLCanvasElement): LeafGl | null {
    try {
      const gl = canvas.getContext("webgl2", { antialias: true, premultipliedAlpha: true, alpha: true });
      return gl ? new LeafGl(canvas, gl) : null;
    } catch { return null; }
  }

  private constructor(private canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.gl = gl;
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.lost = true; this.textures.clear(); });
    this.leaf = this.program(VS, FS);
    this.shadow = this.program(VS, SHADOW_FS);
    this.vbo = gl.createBuffer()!;
    this.ibo = gl.createBuffer()!;
    this.shadowVbo = gl.createBuffer()!;
    const idx: number[] = [];
    for (let i = 0; i < COLUMNS; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.verts.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    this.attribs(this.leaf.p);
    this.shadowVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.shadowVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shadowVbo);
    gl.bufferData(gl.ARRAY_BUFFER, 4 * 8 * 4, gl.DYNAMIC_DRAW);
    this.attribs(this.shadow.p);
    gl.bindVertexArray(null);
    this.loadNoise();
  }

  private program(vs: string, fs: string): Program {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "program");
    const cache = new Map<string, WebGLUniformLocation | null>();
    return { p, u: (name) => { if (!cache.has(name)) cache.set(name, gl.getUniformLocation(p, name)); return cache.get(name)!; } };
  }

  private attribs(p: WebGLProgram) {
    const gl = this.gl;
    const at = (name: string, n: number, off: number) => {
      const l = gl.getAttribLocation(p, name);
      if (l < 0) return;
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, n, gl.FLOAT, false, 32, off * 4);
    };
    at("pos", 3, 0); at("uv", 2, 3); at("nrm", 3, 5);
  }

  /** The paper grain tile paperNoise.ts set on the document, as a repeating texture. */
  private loadNoise() {
    const v = getComputedStyle(document.documentElement).getPropertyValue("--bk-paper-noise");
    const m = /url\(["']?(data:[^"')]+)["']?\)/.exec(v);
    if (!m) return;
    const img = new Image();
    img.src = m[1];
    void img.decode().then(() => {
      if (this.lost) return;
      const gl = this.gl;
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this.noise = t;
    }).catch(() => {});
  }

  size(px: number, ph: number) {
    if (px === this.px && ph === this.ph) return;
    const f = leafFrame(px, ph);
    this.px = px; this.ph = ph; this.mx = -f.left; this.my = -f.top;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(f.width * dpr);
    this.canvas.height = Math.round(f.height * dpr);
  }

  has(url: string) { return !this.lost && this.textures.has(url); }

  /** Decodes and uploads a page picture, so a turn never waits for it. */
  async prepare(url: string): Promise<boolean> {
    if (this.lost) return false;
    if (this.textures.has(url)) { const t = this.textures.get(url)!; this.textures.delete(url); this.textures.set(url, t); return true; }
    const img = new Image();
    img.src = url;
    try { await img.decode(); } catch { return false; }
    if (this.lost) return false;
    if (this.textures.has(url)) return true;
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    this.textures.set(url, t);
    while (this.textures.size > MAX_TEXTURES) {
      const [oldest, tex] = this.textures.entries().next().value as [string, WebGLTexture];
      gl.deleteTexture(tex);
      this.textures.delete(oldest);
    }
    return true;
  }

  private common(p: Program) {
    const gl = this.gl;
    gl.useProgram(p.p);
    gl.uniform2f(p.u("center"), this.px, this.ph / 2);
    gl.uniform2f(p.u("origin"), -this.mx, -this.my);
    gl.uniform2f(p.u("area"), 2 * this.px + 2 * this.mx, this.ph + 2 * this.my);
    gl.uniform1f(p.u("depth"), DEPTH);
  }

  draw(f: LeafFrame) {
    const gl = this.gl;
    const front = this.textures.get(f.front), back = this.textures.get(f.back);
    if (this.lost || !front || !back || !this.px) return;
    const { px, ph } = this;
    const sgn = f.forward ? 1 : -1;
    // the sheet from the spine out: each column turned a little further than the last, so it curves
    const theta = (u: number) => Math.max(0, Math.min(180, f.angle + (u - 0.5) * f.bend)) * Math.PI / 180;
    let x = px, z = f.lift;
    const v = this.verts;
    for (let i = 0; i <= COLUMNS; i++) {
      const u = i / COLUMNS;
      if (i > 0) {
        const mid = theta((i - 0.5) / COLUMNS);
        x += sgn * Math.cos(mid) * px / COLUMNS;
        z += Math.sin(mid) * px / COLUMNS;
      }
      const th = theta(u);
      const nx = -sgn * Math.sin(th), nz = Math.cos(th);
      for (let r = 0; r < 2; r++) v.set([x, r * ph, z, u, r, nx, 0, nz], (i * 2 + r) * 8);
    }
    const outer = x;

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // its shadow on the page below, beyond its outer edge, deepest when it stands upright
    const k = f.angle / 180;
    const up = Math.sin(Math.PI * k);
    if (up > 0.01) {
      const reach = px * 0.35 * up + 8;
      const right = f.forward ? f.angle < 90 : f.angle > 90;
      const x0 = right ? outer : Math.max(0, outer - reach), x1 = right ? Math.min(2 * px, outer + reach) : outer;
      if (x1 > x0) {
        const q = new Float32Array([x0, 0, 0, 0, 0, 0, 0, 1, x1, 0, 0, 0, 0, 0, 0, 1, x0, ph, 0, 0, 0, 0, 0, 1, x1, ph, 0, 0, 0, 0, 0, 1]);
        this.common(this.shadow);
        gl.uniform1f(this.shadow.u("edge"), outer);
        gl.uniform1f(this.shadow.u("reach"), reach);
        gl.uniform1f(this.shadow.u("strength"), 0.38 * up);
        gl.bindVertexArray(this.shadowVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.shadowVbo);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, q);
        gl.disable(gl.DEPTH_TEST);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }

    // the sheet: where it curls back over itself, the nearer part hides the rest
    const p = this.leaf;
    this.common(p);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, v);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, front);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, back);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.uniform1i(p.u("front"), 0);
    gl.uniform1i(p.u("back"), 1);
    gl.uniform1i(p.u("noise"), 2);
    gl.uniform1i(p.u("forward"), f.forward ? 1 : 0);
    gl.uniform1i(p.u("grain"), f.grain && this.noise ? 1 : 0);
    gl.uniform2f(p.u("page"), px, ph);
    gl.uniform3f(p.u("eye"), px, ph / 2, DEPTH);
    gl.uniform3f(p.u("paper"), PAPER[0], PAPER[1], PAPER[2]);
    const stops = SHADES[f.binding].slice(0, 8);
    gl.uniform1fv(p.u("stopAt"), new Float32Array(8).map((_, i) => stops[Math.min(i, stops.length - 1)][0]));
    // premultiplied, as CSS mixes gradient stops
    const col = new Float32Array(32);
    stops.forEach(([, r, g, b, a], i) => col.set([(r / 255) * a, (g / 255) * a, (b / 255) * a, a], i * 4));
    gl.uniform4fv(p.u("stopColor"), col);
    gl.uniform1i(p.u("stops"), stops.length);
    gl.drawElements(gl.TRIANGLES, COLUMNS * 6, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
  }

  clear() {
    if (this.lost) return;
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  dispose() {
    for (const t of this.textures.values()) this.gl.deleteTexture(t);
    this.textures.clear();
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
