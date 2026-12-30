import * as store from './store.js';
import {extract} from './pdf.js';
import {LIMIT, STAGES, bytes, clipPrompt} from './prompt.js';
import {MODEL, generate} from './gemini.js';
import {check, finish, supported} from './film.js';
import {zip} from './zip.js';

const $ = id => document.getElementById(id);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
let master = '', batch = null, working = null, starting = false; // working: id of the catalogue being produced in this tab
const selected = new Set(), urls = [];

function notice(text) {
  $('notice').textContent = text || '';
  $('notice').hidden = !text;
  if (text) $('notice').scrollIntoView({block: 'nearest'});
}
const attempt = action => async (...args) => {
  notice();
  try { await action(...args); } catch (err) { console.error(err); notice(err.message); }
};
function save(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

/* ---------- catalogues ---------- */
async function loadBatches() {
  const list = (await store.batches()).sort((a, b) => b.created - a.created);
  $('previous').hidden = !list.length;
  $('batches').replaceChildren(new Option('Select a catalogue', ''),
    ...list.map(b => new Option(`${b.name} (${plural(b.items.length, 'artwork')})`, b.id)));
  $('batches').value = batch ? batch.id : '';
}
function showFile() {
  $('filename').textContent = $('file').files[0]?.name || 'Drop a PDF here, or click to browse';
}
$('file').addEventListener('change', showFile);
for (const type of ['dragover', 'dragleave', 'drop'])
  $('drop').addEventListener(type, e => {
    e.preventDefault();
    $('drop').classList.toggle('over', type === 'dragover');
    if (type === 'drop' && e.dataTransfer.files.length) { $('file').files = e.dataTransfer.files; showFile(); }
  });

$('upload').addEventListener('submit', e => {
  e.preventDefault();
  attempt(async () => {
    const file = $('file').files[0];
    if (file.size > 150 * 1024 * 1024) throw new Error('This PDF is larger than 150 MB. Split it into smaller files.');
    const id = crypto.randomUUID(), items = [];
    $('uploadBtn').disabled = true;
    try {
      await extract(file, document.querySelector('input[name=mode]:checked').value, async (art, image, thumb) => {
        await store.putFile(id, art.id, 'image', image);
        await store.putFile(id, art.id, 'thumb', thumb);
        items.push({...art, status: 'ready', progress: 0, message: 'Ready for production'});
      }, (n, all) => { $('uploadBtn').textContent = `Reading page ${n} of ${all}…`; });
      await store.putBatch({id, name: file.name, created: Date.now(), items});
      navigator.storage?.persist?.(); // ask the browser not to clear this under disk pressure
    } catch (err) {
      await store.deleteBatch(id).catch(() => {});
      throw err;
    } finally {
      $('uploadBtn').disabled = false;
      $('uploadBtn').textContent = 'Extract artwork';
    }
    await openBatch(id);
    await loadBatches();
    $('work').scrollIntoView({behavior: 'smooth'});
  })();
});
$('batches').addEventListener('change', attempt(async () => { if ($('batches').value) await openBatch($('batches').value); }));

$('delete').addEventListener('click', attempt(async () => {
  if (!confirm(`Delete “${batch.name}” and its videos from this browser? This cannot be undone.`)) return;
  await store.deleteBatch(batch.id);
  batch = null;
  $('work').hidden = $('produce').hidden = true;
  await loadBatches();
}));

/* ---------- artwork ---------- */
async function openBatch(id) {
  const next = await store.getBatch(id);
  if (!next) throw new Error('This catalogue is no longer in this browser.');
  if (id !== working && !await busyElsewhere()) {
    let changed = false;
    for (const a of next.items) if (a.status === 'running' || a.status === 'queued') {
      Object.assign(a, {status: 'failed', progress: 0, message: 'Interrupted. Run it again with the same settings to continue.'});
      changed = true;
    }
    if (changed) await store.putBatch(next);
  }
  batch = next;
  selected.clear();
  // Finished videos start unticked, so a second run never pays for them again by accident.
  for (const a of batch.items) if (a.status !== 'done') selected.add(a.id);
  $('approve').checked = false;
  urls.splice(0).forEach(URL.revokeObjectURL);
  $('grid').replaceChildren(...await Promise.all(batch.items.map(card)));
  $('work').hidden = $('produce').hidden = false;
  render();
}

async function card(a) {
  const el = document.createElement('article');
  el.id = `art-${a.id}`;
  el.innerHTML = `<label><img alt=""><span class="row"><input type="checkbox"><span class="name"></span></span></label>
    <div class="meta"><span class="where"></span><span class="msg"></span><progress max="100" hidden></progress><button type="button" hidden>Watch video</button></div>`;
  const url = URL.createObjectURL(await store.getFile(batch.id, a.id, 'thumb'));
  urls.push(url);
  el.querySelector('img').src = url;
  el.querySelector('img').alt = `Artwork ${a.id}`;
  el.querySelector('.name').textContent = `Artwork ${a.id}`;
  el.querySelector('.where').textContent = `Page ${a.page}, ${a.width} × ${a.height}`;
  el.querySelector('input').addEventListener('change', e => {
    e.target.checked ? selected.add(a.id) : selected.delete(a.id);
    selectionChanged();
  });
  el.querySelector('button').addEventListener('click', attempt(() => play(a.id)));
  return el;
}

function render() {
  if (!batch) return;
  const count = status => batch.items.filter(a => a.status === status).length, running = working === batch.id;
  for (const a of batch.items) {
    const el = $(`art-${a.id}`), busy = a.status === 'running' || a.status === 'queued';
    el.className = `art ${a.status}${selected.has(a.id) ? ' on' : ''}`;
    el.querySelector('input').checked = selected.has(a.id);
    el.querySelector('input').disabled = running;
    el.querySelector('.msg').textContent = a.message;
    el.querySelector('progress').hidden = !busy;
    el.querySelector('progress').value = a.progress;
    el.querySelector('button').hidden = a.status !== 'done';
  }
  const done = count('done'), failed = count('failed');
  $('h-work').textContent = batch.name;
  $('summary').textContent = [plural(batch.items.length, 'artwork'), `${selected.size} selected`,
    done && `${plural(done, 'video')} ready`, failed && `${failed} failed`, running && 'generating now'].filter(Boolean).join(', ');
  $('zip').hidden = !done;
  $('delete').disabled = running;
  for (const b of document.querySelectorAll('[data-select]')) b.disabled = running || (b.dataset.select === 'failed' && !failed);
  $('approveText').textContent = `I approve up to ${plural(selected.size * 2, 'paid Gemini request')} for ${plural(selected.size, 'artwork')}. Google bills them to my API key, and the selected images are sent to Google.`;
  updateStart();
}
function selectionChanged() {
  $('approve').checked = false; // the approved amount changed
  render();
}
for (const b of document.querySelectorAll('[data-select]'))
  b.addEventListener('click', () => {
    selected.clear();
    for (const a of batch.items)
      if (b.dataset.select === 'all' || (b.dataset.select === 'failed' && a.status === 'failed')) selected.add(a.id);
    selectionChanged();
  });

/* ---------- production ---------- */
function updateStart() {
  const text = $('prompt').value, size = bytes(text), over = size > LIMIT;
  $('count').textContent = `${size.toLocaleString()} of ${LIMIT.toLocaleString()} bytes`;
  $('count').classList.toggle('over', over);
  $('startBtn').disabled = !batch || !!working || starting || !selected.size || !$('approve').checked || !$('key').value.trim() || !text.trim() || over;
  $('startBtn').textContent = working ? 'Generating…' : `Generate ${plural(selected.size, 'video')}`;
}
for (const id of ['key', 'prompt', 'approve']) $(id).addEventListener('input', updateStart);
$('resetPrompt').addEventListener('click', () => { $('prompt').value = master; updateStart(); });

// Only one tab may produce at a time, so nothing is ordered twice.
const busyElsewhere = async () => !working && (await navigator.locks.query()).held.some(l => l.name === 'sdv-production');

$('start').addEventListener('submit', e => {
  e.preventDefault();
  if ($('startBtn').disabled) return;
  starting = true;
  updateStart();
  attempt(async () => {
    const key = $('key').value.trim(), prompt = $('prompt').value, resolution = $('resolution').value, target = batch;
    const ids = target.items.filter(a => selected.has(a.id)).map(a => a.id);
    for (const stage in STAGES) clipPrompt(prompt, stage);
    if (!await supported(resolution)) throw new Error(resolution === '4k'
      ? 'This browser cannot make 4K films. Choose Full HD, or use Chrome or Edge on a more powerful computer.'
      : 'This browser cannot make videos. Use the latest Chrome or Edge on a computer.');
    await navigator.locks.request('sdv-production', {ifAvailable: true}, async lock => {
      if (!lock) throw new Error('Another tab is already generating videos.');
      working = target.id;
      $('key').value = '';
      $('approve').checked = false;
      try { await produce(target, ids, {key, prompt, resolution}); } finally {
        working = null;
        if (batch === target) for (const a of target.items) if (a.status === 'done') selected.delete(a.id);
        render();
      }
    });
  })().finally(() => { starting = false; updateStart(); });
});

async function produce(target, ids, {key, prompt, resolution}) {
  const update = async (a, change) => {
    Object.assign(a, change);
    // The person may have reopened this catalogue meanwhile; keep what they see current.
    if (batch && batch !== target && batch.id === target.id) batch = target;
    render();
    await store.putBatch(target);
  };
  const items = target.items.filter(a => ids.includes(a.id));
  for (const a of items) await update(a, {status: 'queued', progress: 0, message: 'Waiting in production queue'});
  let awake;
  const stayAwake = async () => { if (document.visibilityState === 'visible') awake = await navigator.wakeLock?.request('screen').catch(() => null); };
  await stayAwake();
  document.addEventListener('visibilitychange', stayAwake);
  window.addEventListener('beforeunload', warn);
  try {
    // Clips already paid for are reused only when nothing about the request changed.
    const signature = JSON.stringify([prompt, resolution, MODEL]);
    for (const a of items) {
      try {
        if (a.signature !== signature) {
          for (const name of ['creation', 'interior', 'final']) await store.dropFile(target.id, a.id, name);
          Object.assign(a, {signature, jobs: {}, qc: null});
        }
        await store.dropFile(target.id, a.id, 'final');
        const image = await store.getFile(target.id, a.id, 'image'), clips = {};
        for (const [stage, percent, label] of [['creation', 15, 'Generating creation journey'], ['interior', 55, 'Generating luxury interior']]) {
          await update(a, {status: 'running', progress: percent, message: label});
          clips[stage] = await store.getFile(target.id, a.id, stage);
          if (clips[stage]) continue;
          const clip = await generate({key, image, prompt: clipPrompt(prompt, stage), seconds: STAGES[stage].seconds, resolution,
            job: a.jobs[stage], remember: async id => { a.jobs[stage] = id; await store.putBatch(target); }});
          await check(clip);
          await store.putFile(target.id, a.id, stage, clip);
          delete a.jobs[stage];
          clips[stage] = clip;
        }
        await update(a, {progress: 85, message: 'Assembling the final film'});
        let shown = 85;
        const {blob, qc} = await finish({image, ...clips, resolution, progress: done => {
          const next = 85 + Math.floor(done * 14);
          if (next > shown) { a.progress = shown = next; render(); }
        }});
        await store.putFile(target.id, a.id, 'final', blob);
        await update(a, {status: 'done', progress: 100, message: 'Ready to review', qc});
      } catch (err) {
        console.error(err);
        await update(a, {status: 'failed', progress: 0, message: String(err.message || err).slice(0, 350)});
      }
    }
  } finally {
    document.removeEventListener('visibilitychange', stayAwake);
    window.removeEventListener('beforeunload', warn);
    awake?.release();
  }
}
function warn(e) { e.preventDefault(); }

/* ---------- videos ---------- */
const fileName = id => `SDV_Artwork_${id}.mp4`;
let playing = null;
async function play(id) {
  const a = batch.items.find(x => x.id === id), blob = await store.getFile(batch.id, id, 'final');
  if (!blob) throw new Error('This video is no longer in this browser.');
  playing = URL.createObjectURL(blob);
  $('playerTitle').textContent = `Artwork ${id}`;
  $('video').src = playing;
  $('download').href = playing;
  $('download').download = fileName(id);
  $('qc').textContent = `${a.qc.duration} seconds, ${a.qc.width} × ${a.qc.height}. ${a.qc.audio}. Check the artwork, hands and room before you publish.`;
  $('player').showModal();
}
$('closePlayer').addEventListener('click', () => $('player').close());
$('player').addEventListener('close', () => {
  const url = playing;
  $('video').removeAttribute('src');
  $('video').load();
  setTimeout(() => URL.revokeObjectURL(url), 60000); // a download may still be reading it
});
$('zip').addEventListener('click', attempt(async () => {
  const done = batch.items.filter(a => a.status === 'done'), files = [];
  $('zip').disabled = true;
  $('zip').textContent = 'Preparing…';
  try {
    for (const a of done) files.push({name: fileName(a.id), blob: await store.getFile(batch.id, a.id, 'final')});
    const report = done.map(({id, page, width, height, qc}) => ({id, page, width, height, qc}));
    files.push({name: 'quality_report.json', blob: new Blob([JSON.stringify(report, null, 2)])});
    save(await zip(files), 'SDV_Videos.zip');
  } finally {
    $('zip').disabled = false;
    $('zip').textContent = 'Download all videos';
  }
}));

attempt(async () => {
  const response = await fetch('master_prompt.txt');
  if (!response.ok) throw new Error('The master prompt did not load. Refresh the page.');
  master = await response.text();
  $('prompt').value = master;
  updateStart();
  await loadBatches();
  if (!await supported('1080p')) notice('This browser cannot make videos. Use the latest Chrome or Edge on a computer.');
})();
