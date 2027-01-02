'use strict';

// Web readonly frame composition: LEA bridge frame/latest returns a complete
// picture as an ordered recipe of JPEG rectangles ({x,y,w,h,jpegBase64})
// covering the whole screen. The browser product gateway contract is raw
// RGBA at most 960x540 (QFV1). This module is the honest conversion between
// the two: decode every rectangle, blit in order, require full coverage,
// then downscale. Anything incomplete or undecodable throws; no frame is
// invented, padded with invented pixels, or passed off as current.
//
// JPEG decoding uses the vendored jpeg-js decoder (see vendor/jpeg-js/);
// the ext service has no npm install step in deployment.
const decodeJpeg = require('./vendor/jpeg-js/decoder.js');

const MAX_WIDTH = 4096;
const MAX_HEIGHT = 2160;
const MAX_RECTS = 512;
const MAX_RECT_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const VIEW_MAX_WIDTH = 960;
const VIEW_MAX_HEIGHT = 540;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

// frame: bridge frame object {seq,width,height,complete,current,rects}.
// Returns {sourceSeq,width,height,rgba} at view size (<=960x540).
function composeWebFrame(frame) {
  if (!frame || typeof frame !== 'object') fail('WEB_FRAME_INVALID');
  const { width, height, rects } = frame;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || width > MAX_WIDTH || height > MAX_HEIGHT ||
      !Array.isArray(rects) || rects.length < 1 || rects.length > MAX_RECTS) {
    fail('WEB_FRAME_INVALID');
  }
  const raster = Buffer.alloc(width * height * 4);
  const covered = new Uint8Array(width * height);
  let coveredCount = 0;
  let totalBytes = 0;
  for (const rect of rects) {
    if (!rect || typeof rect !== 'object') fail('WEB_FRAME_INVALID');
    const { x, y, w, h } = rect;
    if (![x, y, w, h].every(Number.isSafeInteger) || x < 0 || y < 0 ||
        w < 1 || h < 1 || x + w > width || y + h > height ||
        typeof rect.jpegBase64 !== 'string' || !rect.jpegBase64) {
      fail('WEB_FRAME_INVALID');
    }
    const jpeg = Buffer.from(rect.jpegBase64, 'base64');
    totalBytes += jpeg.length;
    if (jpeg.length < 4 || jpeg.length > MAX_RECT_BYTES ||
        totalBytes > MAX_TOTAL_BYTES) fail('WEB_FRAME_TOO_LARGE');
    let decoded;
    try {
      decoded = decodeJpeg(jpeg, { useTArray: true, formatAsRGBA: true,
        tolerantDecoding: false, maxResolutionInMP: 64,
        maxMemoryUsageInMB: 256 });
    } catch { fail('WEB_FRAME_DECODE_FAILED'); }
    if (!decoded || decoded.width !== w ||
        !(decoded.data instanceof Uint8Array) ||
        decoded.data.length !== decoded.width * decoded.height * 4 ||
        decoded.height < 1) fail('WEB_FRAME_DECODE_MISMATCH');
    // A keyframe rectangle may carry encoder padding rows below the screen
    // (encodedHeight > h); only the rectangle's own rows are picture.
    const rows = Math.min(h, decoded.height);
    if (rows < h && decoded.height < h) fail('WEB_FRAME_DECODE_MISMATCH');
    const pixels = Buffer.from(decoded.data.buffer,
      decoded.data.byteOffset, decoded.data.byteLength);
    for (let row = 0; row < rows; row += 1) {
      pixels.copy(raster, ((y + row) * width + x) * 4,
        row * w * 4, (row + 1) * w * 4);
      const base = (y + row) * width + x;
      for (let col = 0; col < w; col += 1) {
        if (!covered[base + col]) { covered[base + col] = 1; coveredCount += 1; }
      }
    }
  }
  if (coveredCount !== width * height) fail('WEB_FRAME_INCOMPLETE');

  const scale = Math.min(1, VIEW_MAX_WIDTH / width, VIEW_MAX_HEIGHT / height);
  if (scale === 1) {
    return { sourceSeq: frame.seq, width, height, rgba: raster };
  }
  const outW = Math.max(1, Math.floor(width * scale));
  const outH = Math.max(1, Math.floor(height * scale));
  const out = Buffer.alloc(outW * outH * 4);
  // 2x2 box sample around each output pixel centre: cheap and keeps text
  // legible at view size without a full resampler.
  for (let oy = 0; oy < outH; oy += 1) {
    const cy = Math.min(height - 1, Math.floor((oy + 0.5) / scale));
    for (let ox = 0; ox < outW; ox += 1) {
      const cx = Math.min(width - 1, Math.floor((ox + 0.5) / scale));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let dy = 0; dy <= 1; dy += 1) {
        const sy = Math.min(height - 1, cy + dy);
        for (let dx = 0; dx <= 1; dx += 1) {
          const sx = Math.min(width - 1, cx + dx);
          const si = (sy * width + sx) * 4;
          r += raster[si]; g += raster[si + 1];
          b += raster[si + 2]; a += raster[si + 3]; n += 1;
        }
      }
      const oi = (oy * outW + ox) * 4;
      out[oi] = Math.round(r / n); out[oi + 1] = Math.round(g / n);
      out[oi + 2] = Math.round(b / n); out[oi + 3] = Math.round(a / n);
    }
  }
  return { sourceSeq: frame.seq, width: outW, height: outH, rgba: out };
}

module.exports = { composeWebFrame, VIEW_MAX_WIDTH, VIEW_MAX_HEIGHT };
