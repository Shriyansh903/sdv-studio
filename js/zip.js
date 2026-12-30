// A minimal ZIP writer. Videos are already compressed, so they are stored as they are.
const TABLE = Uint32Array.from({length: 256}, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
async function crc32(blob) {
  let crc = ~0;
  const reader = blob.stream().getReader();
  for (let part; !(part = await reader.read()).done;) for (const byte of part.value) crc = TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}
export async function zip(files) {
  const now = new Date(), time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
  const day = (now.getFullYear() - 1980) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
  const body = [], index = [];
  let offset = 0, indexSize = 0;
  for (const {name, blob} of files) {
    const label = new TextEncoder().encode(name), crc = await crc32(blob);
    const header = central => {
      const view = new DataView(new ArrayBuffer(central ? 46 : 30));
      let at = 0;
      const u16 = v => { view.setUint16(at, v, true); at += 2; }, u32 = v => { view.setUint32(at, v, true); at += 4; };
      u32(central ? 0x02014b50 : 0x04034b50);
      if (central) u16(20);
      u16(20); u16(0x800); u16(0); u16(time); u16(day); u32(crc); u32(blob.size); u32(blob.size); u16(label.length); u16(0);
      if (central) { u16(0); u16(0); u16(0); u32(0); u32(offset); }
      return view.buffer;
    };
    index.push(header(true), label);
    indexSize += 46 + label.length;
    body.push(header(false), label, blob);
    offset += 30 + label.length + blob.size;
    if (offset > 0xfff00000) throw new Error('These videos are over 4 GB together. Download them one at a time.');
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, indexSize, true); end.setUint32(16, offset, true);
  return new Blob([...body, ...index, end.buffer], {type: 'application/zip'});
}
