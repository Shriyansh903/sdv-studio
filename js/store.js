// Everything the studio keeps lives in this browser's own storage (IndexedDB).
let opening;
function open() {
  return opening ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('sdv-studio', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('batches', {keyPath: 'id'});
      request.result.createObjectStore('files');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('This browser is blocking storage. Leave private browsing mode and try again.'));
  });
}
async function run(store, mode, action) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode), request = action(tx.objectStore(store));
    const fail = () => reject(new Error(tx.error?.name === 'QuotaExceededError'
      ? 'This browser has run out of storage. Download your videos and delete old catalogues.' : 'The browser could not save this work.'));
    tx.oncomplete = () => resolve(request?.result);
    tx.onabort = tx.onerror = fail;
  });
}
const range = batch => IDBKeyRange.bound(`${batch}/`, `${batch}/\uffff`);
export const batches = () => run('batches', 'readonly', s => s.getAll());
export const getBatch = id => run('batches', 'readonly', s => s.get(id));
export const putBatch = batch => run('batches', 'readwrite', s => s.put(batch));
export const getFile = (batch, art, name) => run('files', 'readonly', s => s.get(`${batch}/${art}/${name}`));
export const putFile = (batch, art, name, blob) => run('files', 'readwrite', s => s.put(blob, `${batch}/${art}/${name}`));
export const dropFile = (batch, art, name) => run('files', 'readwrite', s => s.delete(`${batch}/${art}/${name}`));
export async function deleteBatch(id) {
  await run('files', 'readwrite', s => s.delete(range(id)));
  await run('batches', 'readwrite', s => s.delete(id));
}
