/**
 * @file public/views/admin/library-zip.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A ZIP archive written in the browser, for the library dialog of the admin Cortex page
 *   (cortex-tab.library.js). The node takes a library as one ZIP put to an upload address
 *   (POST /v1/cortex with mode presigned), which has no request body limit of the JSON kind and
 *   takes a WebAssembly module as its bytes. The entries are stored, not compressed: a minified
 *   script and a .wasm gain little, and the upload is to the person's own node.
 * @structure crc32(bytes) · zipStore(entries) → Blob
 * @usage const blob = zipStore([{ name: 'manifest.yaml', bytes }, { name: 'libs/a.js', bytes }]);
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial (wish-kirjastojen-hallinta-operaattorin-valikosta).
 */

let table = null;

/** The CRC-32 of a byte array (the ZIP format's checksum). */
export function crc32(bytes) {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * A ZIP of stored entries. `entries`: [{ name, bytes }] with `bytes` a Uint8Array; a name is a
 * forward-slash path. Sizes are 32-bit, so one archive holds under 4 GB.
 */
export function zipStore(entries) {
  const encoder = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const bytes = entry.bytes;
    const crc = crc32(bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);   // local file header
    local.setUint16(4, 20, true);           // version needed
    local.setUint16(6, 0x0800, true);       // names are UTF-8
    local.setUint16(8, 0, true);            // stored
    local.setUint32(14, crc, true);
    local.setUint32(18, bytes.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, bytes);

    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);     // central directory header
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint16(10, 0, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, bytes.length, true);
    dir.setUint32(24, bytes.length, true);
    dir.setUint16(28, name.length, true);
    dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), name);
    offset += 30 + name.length + bytes.length;
  }
  const centralSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);       // end of central directory
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}
