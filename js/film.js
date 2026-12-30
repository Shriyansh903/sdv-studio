// Builds the finished 24-second film in the browser.
import {ALL_FORMATS, AudioBufferSink, AudioBufferSource, BlobSource, BufferTarget, Input, Mp4OutputFormat, Output,
  VideoSample, VideoSampleSink, VideoSampleSource, canEncodeAudio, canEncodeVideo, registerAacEncoder} from '../vendor/media.js';

const FPS = 30, RATE = 48000;
const SIZES = {'1080p': {width: 1080, height: 1920, bitrate: 12e6}, '4k': {width: 2160, height: 3840, bitrate: 35e6}};
const open = blob => new Input({source: new BlobSource(blob), formats: ALL_FORMATS});

/** Checked before anything is paid for. */
export async function supported(resolution) {
  if (!('VideoEncoder' in window && 'VideoDecoder' in window && 'AudioDecoder' in window)) return false;
  const decode = await VideoDecoder.isConfigSupported({codec: 'avc1.640028'}).catch(() => ({}));
  return !!decode.supported && canEncodeVideo('avc', SIZES[resolution]);
}

/** Throws if a clip is damaged or cannot be read here. */
export async function check(blob) {
  const input = open(blob);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !await track.canDecode()) throw new Error('This browser cannot read the clip from Google. Use the latest Chrome or Edge.');
  } finally { input.dispose(); }
}

function fit(ctx, width, height, draw, share = 1) {
  const {width: w, height: h} = ctx.canvas, scale = Math.min(w * share / width, h * share / height);
  ctx.fillStyle = '#181614';
  ctx.fillRect(0, 0, w, h);
  draw((w - width * scale) / 2, (h - height * scale) / 2, width * scale, height * scale);
}

function brand(ctx) {
  const {width: w, height: h} = ctx.canvas;
  for (let y = 0; y < h; y++) {
    const v = Math.trunc(12 + 15 * (1 - Math.abs(y - h / 2) / (h / 2)));
    ctx.fillStyle = `rgb(${v + 3},${v},${v - 2})`;
    ctx.fillRect(0, y, w, 1);
  }
  ctx.fillStyle = 'rgb(218,187,124)';
  ctx.font = `400 ${Math.trunc(w * .1)}px Brand`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('SDV Group', w / 2, h / 2);
  ctx.fillStyle = 'rgb(128,102,65)';
  ctx.fillRect(w * .39, h * .56, w * .22, Math.max(1, Math.floor(w / 550)));
}

// Standard video colour (BT.709, limited range). Left to itself the browser may write full range,
// which some phones and social apps show with the wrong contrast.
const COLOR = {primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false};
function toYuv(ctx) {
  const {width: w, height: h} = ctx.canvas, px = ctx.getImageData(0, 0, w, h).data, out = new Uint8Array(w * h * 3 / 2);
  for (let i = 0, y = 0, n = w * h; y < n; i += 4, y++) out[y] = (11966 * px[i] + 40254 * px[i + 1] + 4064 * px[i + 2] + 1081344) >> 16;
  let u = w * h, v = u + u / 4;
  for (let y = 0; y < h; y += 2) for (let x = 0, a = y * w * 4, b = a + w * 4; x < w; x += 2, a += 8, b += 8) {
    const r = px[a] + px[a + 4] + px[b] + px[b + 4], g = px[a + 1] + px[a + 5] + px[b + 1] + px[b + 5], l = px[a + 2] + px[a + 6] + px[b + 2] + px[b + 6];
    out[u++] = (-6596 * r - 22189 * g + 28784 * l + 33685504) >> 18;
    out[v++] = (28784 * r - 26145 * g - 2639 * l + 33685504) >> 18;
  }
  return out;
}

// Reads a clip's sound into one buffer, or null when the clip is silent.
async function sound(input, seconds) {
  const track = await input.getPrimaryAudioTrack();
  if (!track || !await track.canDecode()) return null;
  const parts = [], start = await track.getFirstTimestamp();
  for await (const {buffer, timestamp} of new AudioBufferSink(track).buffers()) {
    if (timestamp - start >= seconds) break;
    parts.push({buffer, at: Math.max(0, Math.round((timestamp - start) * buffer.sampleRate))});
  }
  if (!parts.length) return null;
  const {sampleRate, numberOfChannels} = parts[0].buffer;
  const whole = new AudioBuffer({length: Math.ceil(seconds * sampleRate), numberOfChannels, sampleRate});
  for (const {buffer, at} of parts) for (let c = 0; c < numberOfChannels; c++) {
    const data = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1)), room = whole.length - at;
    if (room > 0) whole.copyToChannel(room < data.length ? data.subarray(0, room) : data, c, at);
  }
  return whole;
}

export async function finish({image, creation, interior, resolution, progress}) {
  const size = SIZES[resolution], picture = await createImageBitmap(image), inputs = [open(creation), open(interior)];
  const segments = [{seconds: 12, input: inputs[0]}, {seconds: 2, still: 'art'}, {seconds: 6, input: inputs[1]}, {seconds: 4, still: 'brand'}];
  const total = segments.reduce((sum, s) => sum + s.seconds, 0);
  let output;
  try {
    await document.fonts.load('400 108px Brand', 'SDV Group');
    if (!document.fonts.check('400 108px Brand', 'SDV Group')) throw new Error('The brand font did not load. Refresh the page and try again.');
    if (!await canEncodeAudio('aac', {numberOfChannels: 2, sampleRate: RATE, bitrate: 192000})) registerAacEncoder();

    // Sound first: every clip fades in and out, and the stills are silent.
    const mix = new OfflineAudioContext(2, total * RATE, RATE);
    let at = 0, voices = 0;
    for (const s of segments) {
      const buffer = s.input && await sound(s.input, s.seconds);
      if (buffer) {
        const node = mix.createBufferSource(), gain = mix.createGain();
        node.buffer = buffer;
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(1, at + .18);
        gain.gain.setValueAtTime(1, at + s.seconds - .45);
        gain.gain.linearRampToValueAtTime(0, at + s.seconds);
        node.connect(gain).connect(mix.destination);
        node.start(at, 0, s.seconds);
        voices++;
      }
      at += s.seconds;
    }
    const audio = await mix.startRendering();

    const canvas = document.createElement('canvas');
    canvas.width = size.width; canvas.height = size.height;
    const ctx = canvas.getContext('2d', {alpha: false, willReadFrequently: true});
    ctx.imageSmoothingQuality = 'high';
    output = new Output({format: new Mp4OutputFormat({fastStart: 'in-memory'}), target: new BufferTarget()});
    const video = new VideoSampleSource({codec: 'avc', bitrate: size.bitrate, keyFrameInterval: 2});
    const track = new AudioBufferSource({codec: 'aac', bitrate: 192000});
    output.addVideoTrack(video, {frameRate: FPS});
    output.addAudioTrack(track);
    await output.start();

    let frame = 0, pixels;
    const emit = async () => {
      if (frame % FPS === 0) { // one second of sound beside each second of picture
        const from = frame / FPS * RATE, piece = new AudioBuffer({length: RATE, numberOfChannels: 2, sampleRate: RATE});
        for (let c = 0; c < 2; c++) piece.copyToChannel(audio.getChannelData(c).subarray(from, from + RATE), c);
        await track.add(piece);
        progress(frame / (total * FPS));
      }
      const sample = new VideoSample(pixels, {format: 'I420', codedWidth: size.width, codedHeight: size.height, timestamp: frame / FPS, duration: 1 / FPS, colorSpace: COLOR});
      try { await video.add(sample); } finally { sample.close(); }
      frame++;
    };
    for (const s of segments) {
      const frames = s.seconds * FPS;
      if (s.still) {
        if (s.still === 'brand') brand(ctx);
        else fit(ctx, picture.width, picture.height, (...box) => ctx.drawImage(picture, ...box), .94);
        pixels = toYuv(ctx);
        for (let i = 0; i < frames; i++) await emit();
        continue;
      }
      const source = await s.input.getPrimaryVideoTrack(), start = await source.getFirstTimestamp();
      const times = Array.from({length: frames}, (_, i) => start + i / FPS + .001);
      // A clip that runs short holds its last frame.
      for await (const sample of new VideoSampleSink(source).samplesAtTimestamps(times)) {
        if (sample) {
          fit(ctx, sample.displayWidth, sample.displayHeight, (...box) => sample.draw(ctx, ...box));
          sample.close();
          pixels = toYuv(ctx);
        }
        await emit();
      }
    }
    await output.finalize();
    const blob = new Blob([output.target.buffer], {type: 'video/mp4'});

    const made = open(blob);
    try {
      const v = await made.getPrimaryVideoTrack(), a = await made.getPrimaryAudioTrack(), duration = await made.computeDuration();
      if (!v || !a || duration < 23.8 || duration > 24.4 || await v.getDisplayWidth() !== size.width || await v.getDisplayHeight() !== size.height)
        throw new Error('The finished film failed its technical check.');
      return {blob, qc: {duration: Math.round(duration * 100) / 100, width: size.width, height: size.height, fps: FPS,
        audio: voices === 2 ? 'AI sound in both clips' : 'Sound is missing from one or both clips', review: 'Manual visual review required'}};
    } finally { made.dispose(); }
  } catch (err) {
    if (output && output.state === 'started') await output.cancel().catch(() => {});
    throw err;
  } finally {
    picture.close();
    for (const input of inputs) input.dispose();
  }
}
