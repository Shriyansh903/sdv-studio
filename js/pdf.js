// Finds the artwork in a PDF. The PDF never leaves the browser.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
const vendor = name => new URL(`../vendor/pdfjs/${name}`, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = vendor('pdf.worker.min.mjs');
const {OPS} = pdfjs;
const MAX = 2400;

const multiply = (a, b) => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];

function newCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}
const toJpeg = (canvas, quality) => new Promise((resolve, reject) =>
  canvas.toBlob(b => b ? resolve(b) : reject(new Error('The browser ran out of memory.')), 'image/jpeg', quality));

function shrink(source, width, height, limit) {
  const scale = Math.min(1, limit / Math.max(width, height)), canvas = newCanvas(width * scale, height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function toDrawable(img) {
  if (img.bitmap) return img.bitmap;
  const {width, height, data, kind} = img, out = new ImageData(width, height), px = out.data;
  if (kind === pdfjs.ImageKind.RGBA_32BPP) px.set(data.subarray(0, px.length));
  else if (kind === pdfjs.ImageKind.RGB_24BPP)
    for (let i = 0, j = 0; j < px.length; i += 3, j += 4) { px[j] = data[i]; px[j + 1] = data[i + 1]; px[j + 2] = data[i + 2]; px[j + 3] = 255; }
  else { // 1 bit per pixel, rows padded to whole bytes
    const row = (width + 7) >> 3;
    for (let y = 0, j = 0; y < height; y++) for (let x = 0; x < width; x++, j += 4) {
      px[j] = px[j + 1] = px[j + 2] = (data[y * row + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0;
      px[j + 3] = 255;
    }
  }
  const canvas = newCanvas(width, height);
  canvas.getContext('2d').putImageData(out, 0, 0);
  return canvas;
}

// Images placed on the page, with the size they are shown at in points.
async function placedImages(page) {
  const {fnArray, argsArray} = await page.getOperatorList(), found = [], stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  for (let i = 0; i < fnArray.length; i++) {
    const args = argsArray[i];
    switch (fnArray[i]) {
      case OPS.save: stack.push(ctm); break;
      case OPS.restore: ctm = stack.pop() || ctm; break;
      case OPS.transform: ctm = multiply(ctm, args); break;
      case OPS.paintFormXObjectBegin: stack.push(ctm); if (args[0]) ctm = multiply(ctm, args[0]); break;
      case OPS.paintFormXObjectEnd: ctm = stack.pop() || ctm; break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject: {
        const shownW = Math.abs(ctm[0]) + Math.abs(ctm[2]), shownH = Math.abs(ctm[1]) + Math.abs(ctm[3]);
        if (shownW < 40 || shownH < 40) break;
        if (fnArray[i] === OPS.paintInlineImageXObject) { found.push(args[0]); break; }
        const objs = args[0].startsWith('g_') ? page.commonObjs : page.objs;
        const image = await new Promise(resolve => objs.get(args[0], resolve));
        if (image) found.push(image);
      }
    }
  }
  return found.filter(im => im.width >= 350 && im.height >= 250);
}

/** Calls save({id, page, width, height}, image, thumb) for each artwork found. */
export async function extract(file, mode, save, progress) {
  const task = pdfjs.getDocument({data: await file.arrayBuffer(), cMapUrl: vendor('cmaps/'), cMapPacked: true,
    standardFontDataUrl: vendor('standard_fonts/'), wasmUrl: vendor('wasm/'), iccUrl: vendor('iccs/'), isEvalSupported: false});
  let doc;
  try { doc = await task.promise; } catch (err) {
    throw new Error(err.name === 'PasswordException' ? 'This PDF has a password. Unlock it first.' : 'This file could not be read as a PDF.');
  }
  try {
    if (doc.numPages > 250) throw new Error('This PDF has more than 250 pages. Split it into smaller files.');
    const seen = new Set();
    let count = 0;
    const add = async (source, width, height, page) => {
      const canvas = shrink(source, width, height, MAX), image = await toJpeg(canvas, .94);
      const hash = String(new Uint8Array(await crypto.subtle.digest('SHA-256', await image.arrayBuffer())));
      if (seen.has(hash)) return;
      seen.add(hash);
      if (++count > 500) throw new Error('More than 500 artworks found. Split this PDF into smaller files.');
      const thumb = await toJpeg(shrink(canvas, canvas.width, canvas.height, 400), .85);
      await save({id: String(count).padStart(4, '0'), page, width: canvas.width, height: canvas.height}, image, thumb);
      canvas.width = canvas.height = 0; // release memory now, not at the next collection
    };
    for (let n = 1; n <= doc.numPages; n++) {
      progress(n, doc.numPages);
      const page = await doc.getPage(n);
      const images = mode === 'embedded' ? await placedImages(page) : [];
      for (const im of images) await add(toDrawable(im), im.width, im.height, n);
      if (!images.length) {
        const size = page.getViewport({scale: 1}), viewport = page.getViewport({scale: Math.min(2.5, MAX / Math.max(size.width, size.height))});
        const canvas = newCanvas(viewport.width, viewport.height);
        await page.render({canvas, canvasContext: canvas.getContext('2d'), viewport}).promise;
        await add(canvas, canvas.width, canvas.height, n);
      }
      page.cleanup();
    }
    if (!count) throw new Error('No artwork found in this PDF.');
  } finally { await task.destroy(); }
}
