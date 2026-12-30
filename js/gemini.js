// Talks straight from this browser to Google. The key is sent only to BASE.
export const MODEL = 'gemini-omni-1.2-flash';
const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const WORKING = ['in_progress', 'queued', 'pending', 'running'];
const HELP = {400: 'Google rejected the request.', 401: 'Check your API key.', 403: 'Check your API key, paid billing and video access.',
  404: 'The video model or job was not found.', 429: 'Rate limit or quota reached. Wait, then try again.',
  500: 'Google had a problem. Check your billing before trying again.', 503: 'Google is busy. Check your billing before trying again.'};
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function call(key, method, url, body) {
  let response;
  try {
    response = await fetch(url, {method, headers: {'x-goog-api-key': key, ...(body && {'Content-Type': 'application/json'})}, body: body && JSON.stringify(body)});
  } catch { throw Object.assign(new Error('The connection to Google dropped.'), {network: true}); }
  if (response.ok) return response;
  const detail = (await response.json().catch(() => ({})))?.error?.message || '';
  throw Object.assign(new Error(`${HELP[response.status] || 'Google refused the request.'} (${response.status}) ${detail.replaceAll(key, '[key]').slice(0, 220)}`.trim()), {status: response.status});
}
const json = async (...args) => (await call(...args)).json();

async function toBase64(blob) {
  const url = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return url.slice(url.indexOf(',') + 1);
}
function fromBase64(data) {
  const text = atob(data), out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return new Blob([out], {type: 'video/mp4'});
}

// Reading a job or a finished file costs nothing, so short network drops are retried.
async function patiently(action, deadline) {
  for (;;) {
    try { return await action(); } catch (err) {
      if (!(err.network || err.status === 429 || err.status >= 500) || Date.now() > deadline) throw err;
      await sleep(10000);
    }
  }
}

async function download(key, uri) {
  const name = uri.match(/files\/([A-Za-z0-9_-]+)/)?.[1];
  if (!name) throw new Error('Google returned a video link this site does not recognise.');
  const deadline = Date.now() + 10 * 60000;
  for (;;) {
    const info = await patiently(() => json(key, 'GET', `${BASE}/files/${name}`), deadline);
    if (info.state === 'FAILED') throw new Error('Google could not prepare the finished clip.');
    if (info.state !== 'PROCESSING') break;
    if (Date.now() > deadline) throw new Error('Google is still preparing the clip. Try again shortly.');
    await sleep(5000);
  }
  return new Blob([await patiently(async () => (await call(key, 'GET', `${BASE}/files/${name}:download?alt=media`)).arrayBuffer(), deadline)], {type: 'video/mp4'});
}

/**
 * Makes one clip. `job` is the id of a request that was already paid for; it is picked up
 * again rather than bought twice. `remember(id)` stores or clears that id.
 */
export async function generate({key, image, prompt, seconds, resolution, job, remember}) {
  let result;
  if (job) {
    try { result = await patiently(() => json(key, 'GET', `${BASE}/interactions/${job}`), Date.now() + 120000); }
    catch (err) { if (err.status !== 404) throw err; await remember(null); }
  }
  if (!result) {
    const body = {model: MODEL, background: true,
      input: [{type: 'image', data: await toBase64(image), mime_type: 'image/jpeg'}, {type: 'text', text: prompt}],
      response_format: {type: 'video', aspect_ratio: '9:16', resolution, duration: `${seconds}s`, delivery: 'uri'},
      generation_config: {video_config: {task: 'reference_to_video'}}};
    const post = () => json(key, 'POST', `${BASE}/interactions`, body);
    try {
      result = await post().catch(err => {
        // Refused outright, so nothing was billed: some models only accept foreground jobs.
        if (err.status !== 400 || !/background/i.test(err.message)) throw err;
        delete body.background;
        return post();
      });
    } catch (err) {
      if (err.network) throw new Error('The connection dropped while ordering this clip. Check your Google billing before trying again.');
      throw err;
    }
    if (/^[\w.-]+$/.test(result.id || '')) await remember(result.id);
  }
  const deadline = Date.now() + 30 * 60000, id = result.id || job;
  while (WORKING.includes(result.status)) {
    if (!/^[\w.-]+$/.test(id || '')) throw new Error('Google did not return a job number.');
    if (Date.now() > deadline) throw new Error('Google is still working after 30 minutes. Run this artwork again to check the same job.');
    await sleep(10000);
    result = await patiently(() => json(key, 'GET', `${BASE}/interactions/${id}`), deadline);
  }
  const video = (result.steps || []).filter(s => s.type === 'model_output').flatMap(s => s.content || []).find(c => c.type === 'video' && (c.data || c.uri));
  if (!video) {
    await remember(null);
    throw new Error(`Google returned no video (${result.status || 'no status'}). It may have been blocked by a safety filter. Running it again is a new paid request.`);
  }
  return video.data ? fromBase64(video.data) : download(key, video.uri);
}
