// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// what is drawn over the map while a trip plays: the photo of the stop, like a
// print laid on it, and the map's credit. the panel and a video draw with the
// same code, so the video looks as the playback did
export interface Card { photo: ImageBitmap | null; title: string; alpha: number }

const ellipsis = (x: CanvasRenderingContext2D, text: string, width: number) => {
  if (x.measureText(text).width <= width) return text;
  let end = text.length;
  while (end > 1 && x.measureText(`${text.slice(0, end)}…`).width > width) end--;
  return `${text.slice(0, end)}…`;
};

export function drawCard(x: CanvasRenderingContext2D, width: number, height: number, { photo, title, alpha }: Card) {
  if (alpha <= 0 || (!photo && !title)) return;
  const side = Math.min(width, height), long = side * 0.34, ratio = photo ? photo.width / photo.height : 1;
  const w = photo ? (ratio >= 1 ? long : long * ratio) : long, h = photo ? w / ratio : 0;
  const pad = side * 0.014, line = title ? side * 0.055 : 0, grow = 0.9 + 0.1 * alpha;
  x.save();
  x.globalAlpha = alpha;
  // above the middle, where the stop is
  x.translate(width / 2, height * 0.42);
  x.scale(grow, grow);
  const top = -(h + pad * 2 + line);
  x.shadowColor = "rgba(0,0,0,0.5)"; x.shadowBlur = side * 0.04; x.shadowOffsetY = side * 0.012;
  x.fillStyle = "#fff";
  x.beginPath();
  x.roundRect(-w / 2 - pad, top, w + pad * 2, h + pad * 2 + line, side * 0.012);
  x.fill();
  x.shadowColor = "transparent";
  if (photo) { x.imageSmoothingQuality = "high"; x.drawImage(photo, -w / 2, top + pad, w, h); }
  if (!title) { x.restore(); return; }
  x.fillStyle = "#1c1c1c";
  x.font = `600 ${side * 0.03}px Poppins, sans-serif`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillText(ellipsis(x, title, w), 0, top + pad + h + (pad + line) / 2);
  x.restore();
}

export function drawCredit(x: CanvasRenderingContext2D, width: number, height: number, text: string) {
  const side = Math.min(width, height);
  let size = Math.max(10, side * 0.016);
  x.save();
  x.font = `500 ${size}px Poppins, sans-serif`;
  // whole, however narrow the video: the licenses ask for all of it
  const room = width - size * 2, wide = x.measureText(text).width;
  if (wide > room) { size *= room / wide; x.font = `500 ${size}px Poppins, sans-serif`; }
  const w = Math.min(wide, room) + size, h = size * 1.8;
  x.fillStyle = "rgba(0,0,0,0.55)";
  x.fillRect(width - w, height - h, w, h);
  x.fillStyle = "#e8e8e8";
  x.textAlign = "right"; x.textBaseline = "middle";
  x.fillText(text, width - size / 2, height - h / 2);
  x.restore();
}
