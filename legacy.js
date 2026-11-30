// Text from the old binary Office files (PowerPoint .ppt and Word .doc, 97–2003).
// Both are "compound files": a small FAT file system inside one file. readCfb() opens it, and
// pptSlides() / docParagraphs() pull the text out. Pictures are not read, only text.
// Nothing here touches the page, so it also runs in node for testing.

export class LegacyError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const END = 0xfffffffe;

/** Opens a compound file and returns { stream(name) → Uint8Array | null }. */
export function readCfb(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  if (u8.length < 512 || sig.some((b, i) => u8[i] !== b)) throw new LegacyError('format', 'not a compound file');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const u16 = o => dv.getUint16(o, true);
  const u32 = o => dv.getUint32(o, true);
  const shift = u16(0x1e);
  const size = 1 << shift;
  const miniSize = 1 << u16(0x20);
  const cutoff = u32(0x38);
  const at = sid => (sid + 1) * size;

  // The FAT: which sector follows which. Its own sectors are listed in the DIFAT.
  const fatSectors = [];
  for (let i = 0; i < 109; i++) { const s = u32(0x4c + i * 4); if (s < 0xfffffffa) fatSectors.push(s); }
  let difat = u32(0x44);
  for (let guard = 0; difat < 0xfffffffa && guard < 1e4; guard++) {
    const base = at(difat);
    if (base + size > u8.length) break;
    for (let i = 0; i < size / 4 - 1; i++) { const s = u32(base + i * 4); if (s < 0xfffffffa) fatSectors.push(s); }
    difat = u32(base + size - 4);
  }
  const fat = [];
  for (const s of fatSectors) {
    const base = at(s);
    if (base + size > u8.length) continue;
    for (let i = 0; i < size / 4; i++) fat.push(u32(base + i * 4));
  }
  const chain = (start, table) => {
    const out = [];
    const seen = new Set();
    for (let s = start; s < 0xfffffffa && s < table.length && !seen.has(s); s = table[s]) { seen.add(s); out.push(s); }
    return out;
  };
  const readChain = (start, len) => {
    const sids = chain(start, fat);
    const out = new Uint8Array(sids.length * size);
    sids.forEach((s, i) => { const b = at(s); out.set(u8.subarray(b, Math.min(b + size, u8.length)), i * size); });
    return len == null ? out : out.subarray(0, Math.min(len, out.length));
  };

  // Directory entries (128 bytes each).
  const dir = readChain(u32(0x30));
  const ddv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  const entries = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const nameLen = ddv.getUint16(o + 64, true);
    const type = dir[o + 66];
    if (!type) continue;
    let name = '';
    for (let i = 0; i < Math.max(0, nameLen - 2); i += 2) name += String.fromCharCode(ddv.getUint16(o + i, true));
    entries.push({ name, type, start: ddv.getUint32(o + 116, true), size: ddv.getUint32(o + 120, true) });
  }
  const root = entries.find(e => e.type === 5);

  // Small streams live in the "mini stream", in 64-byte sectors listed by the mini FAT.
  let miniFat = null, mini = null;
  const miniFatOf = () => {
    if (!miniFat) {
      const m = readChain(u32(0x3c));
      const mdv = new DataView(m.buffer, m.byteOffset, m.byteLength);
      miniFat = [];
      for (let i = 0; i + 4 <= m.length; i += 4) miniFat.push(mdv.getUint32(i, true));
      mini = root ? readChain(root.start, root.size) : new Uint8Array(0);
    }
    return miniFat;
  };

  return {
    names: entries.map(e => e.name),
    stream(name) {
      const e = entries.find(x => x.type === 2 && x.name.toLowerCase() === name.toLowerCase());
      if (!e) return null;
      if (e.size >= cutoff) return readChain(e.start, e.size);
      const sids = chain(e.start, miniFatOf());
      const out = new Uint8Array(sids.length * miniSize);
      sids.forEach((s, i) => out.set(mini.subarray(s * miniSize, (s + 1) * miniSize), i * miniSize));
      return out.subarray(0, e.size);
    },
  };
}

const utf16 = (u8, o, len) => {
  let s = '';
  for (let i = o; i + 1 < o + len && i + 1 < u8.length; i += 2) s += String.fromCharCode(u8[i] | (u8[i + 1] << 8));
  return s;
};
const latin1 = (u8, o, len) => {
  let s = '';
  for (let i = o; i < o + len && i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return s;
};
const tidy = s => s.replace(/[\u0000-\u0008\u000e-\u001f]/g, '').replace(/[\u000b\t ]/g, ' ').replace(/ {2,}/g, ' ').trim();

/* ---------- PowerPoint 97–2003 ---------- */

// Record header: recVer (4 bits) + recInstance (12 bits), recType, recLen. recVer 0xF = container.
function rec(dv, o) {
  if (o + 8 > dv.byteLength) return null;
  const vi = dv.getUint16(o, true);
  return { ver: vi & 0xf, inst: vi >> 4, type: dv.getUint16(o + 2, true), len: dv.getUint32(o + 4, true), o, body: o + 8 };
}

const T_DOCUMENT = 0x03e8, T_SLIDE = 0x03ee, T_SLIDE_ATOM = 0x03ef, T_NOTES = 0x03f0, T_SLIDE_PERSIST = 0x03f3;
const T_TEXT_HEADER = 0x0f9f, T_TEXT_CHARS = 0x0fa0, T_TEXT_BYTES = 0x0fa8, T_SLWT = 0x0ff0, T_USER_EDIT = 0x0ff5;
const T_PERSIST_DIR = 0x1772;
const TITLE_TYPES = new Set([0, 6]); // title, centred title

/** [{n, title, lines, notes}] in slide order. */
export function pptSlides(bytes) {
  const cfb = readCfb(bytes);
  const doc = cfb.stream('PowerPoint Document');
  if (!doc) throw new LegacyError('format', 'no PowerPoint Document stream');
  if (cfb.stream('EncryptedSummary')) throw new LegacyError('locked', 'encrypted');
  const dv = new DataView(doc.buffer, doc.byteOffset, doc.byteLength);

  // Text atoms under a record, in order: [{type, text}] where type is the TextHeaderAtom's textType.
  const textsIn = (start, end, out = [], depth = 0) => {
    let type = null;
    for (let o = start; o + 8 <= end;) {
      const r = rec(dv, o);
      if (!r || r.body + r.len > end) break;
      if (r.ver === 0xf && depth < 12) textsIn(r.body, r.body + r.len, out, depth + 1);
      else if (r.type === T_TEXT_HEADER && r.len >= 4) type = dv.getUint32(r.body, true);
      else if (r.type === T_TEXT_CHARS || r.type === T_TEXT_BYTES) {
        const raw = r.type === T_TEXT_CHARS ? utf16(doc, r.body, r.len) : latin1(doc, r.body, r.len);
        out.push({ type, text: raw });
        type = null;
      }
      o = r.body + r.len;
    }
    return out;
  };

  // The persist directory maps persist ids to where each object is stored. Later edits override earlier ones.
  const persist = new Map();
  let docRef = null;
  try {
    const cu = cfb.stream('Current User');
    const cdv = cu && new DataView(cu.buffer, cu.byteOffset, cu.byteLength);
    let edit = cdv ? cdv.getUint32(16, true) : null;
    const edits = [];
    for (let guard = 0; edit && edit < doc.length && guard < 500; guard++) {
      const r = rec(dv, edit);
      if (!r || r.type !== T_USER_EDIT) break;
      edits.push({ dirAt: dv.getUint32(r.body + 12, true), docRef: dv.getUint32(r.body + 16, true) });
      const prev = dv.getUint32(r.body + 8, true);
      edit = prev !== edit ? prev : 0;
    }
    if (edits.length) docRef = edits[0].docRef;
    for (const e of edits.reverse()) {
      const r = rec(dv, e.dirAt);
      if (!r || r.type !== T_PERSIST_DIR) continue;
      for (let o = r.body; o + 4 <= r.body + r.len;) {
        const v = dv.getUint32(o, true);
        const id = v & 0xfffff, n = v >>> 20;
        o += 4;
        for (let k = 0; k < n && o + 4 <= r.body + r.len; k++, o += 4) persist.set(id + k, dv.getUint32(o, true));
      }
    }
  } catch (e) { /* fall back to scanning below */ }

  // Find the document container, then its SlideListWithText for slides (instance 0).
  const find = (start, end, type) => {
    for (let o = start; o + 8 <= end;) {
      const r = rec(dv, o);
      if (!r || r.body + r.len > end) return null;
      if (r.type === type) return r;
      o = r.body + r.len;
    }
    return null;
  };
  let docRec = null;
  if (docRef != null && persist.has(docRef)) { const r = rec(dv, persist.get(docRef)); if (r && r.type === T_DOCUMENT) docRec = r; }
  if (!docRec) docRec = find(0, doc.length, T_DOCUMENT);

  const slides = [];
  if (docRec) {
    for (let o = docRec.body; o + 8 <= docRec.body + docRec.len;) {
      const r = rec(dv, o);
      if (!r || r.body + r.len > docRec.body + docRec.len) break;
      if (r.type === T_SLWT && r.inst === 0) {
        let cur = null;
        let type = null;
        for (let p = r.body; p + 8 <= r.body + r.len;) {
          const a = rec(dv, p);
          if (!a) break;
          if (a.type === T_SLIDE_PERSIST) {
            cur = { ref: dv.getUint32(a.body, true), texts: [] };
            slides.push(cur);
          } else if (a.type === T_TEXT_HEADER && a.len >= 4) type = dv.getUint32(a.body, true);
          else if (cur && (a.type === T_TEXT_CHARS || a.type === T_TEXT_BYTES)) {
            cur.texts.push({ type, text: a.type === T_TEXT_CHARS ? utf16(doc, a.body, a.len) : latin1(doc, a.body, a.len) });
            type = null;
          }
          p = a.body + a.len;
        }
      }
      o = r.body + r.len;
    }
  }

  // Each slide's own drawing holds the text boxes that are not placeholders, and points to its notes.
  for (const s of slides) {
    const at = persist.get(s.ref);
    const r = at != null ? rec(dv, at) : null;
    if (!r || r.type !== T_SLIDE) continue;
    const own = textsIn(r.body, Math.min(doc.length, r.body + r.len));
    const have = new Set(s.texts.map(t => tidy(t.text)));
    for (const t of own) if (!have.has(tidy(t.text))) { s.texts.push(t); have.add(tidy(t.text)); }
    const atom = find(r.body, r.body + r.len, T_SLIDE_ATOM);
    const notesRef = atom && atom.len >= 20 ? dv.getUint32(atom.body + 16, true) : 0;
    const n = notesRef && persist.has(notesRef) ? rec(dv, persist.get(notesRef)) : null;
    if (n && n.type === T_NOTES) s.notes = textsIn(n.body, Math.min(doc.length, n.body + n.len));
  }

  const out = slides.map((s, i) => {
    const split = t => t.split(/[\r\n]+/).map(tidy).filter(Boolean);
    const title = s.texts.filter(t => TITLE_TYPES.has(t.type)).map(t => split(t.text).join(' ')).join(' ');
    const lines = s.texts.flatMap(t => split(t.text));
    const notes = (s.notes || []).flatMap(t => split(t.text)).filter(l => !/^\d+$/.test(l));
    return { n: i + 1, title, lines, notes };
  });
  if (out.some(s => s.lines.length)) return out;

  // Nothing found the normal way: take every text in the file, as one "slide".
  const all = textsIn(0, doc.length).flatMap(t => t.text.split(/[\r\n]+/).map(tidy).filter(Boolean));
  if (!all.length) throw new LegacyError('empty', 'no text');
  return [{ n: 1, title: '', lines: all, notes: [] }];
}

/* ---------- Word 97–2003 ---------- */

/** [{text, heading:false}] — the main body text, paragraph by paragraph. */
export function docParagraphs(bytes) {
  const cfb = readCfb(bytes);
  const wd = cfb.stream('WordDocument');
  if (!wd || wd.length < 0x1aa) throw new LegacyError('format', 'no WordDocument stream');
  const dv = new DataView(wd.buffer, wd.byteOffset, wd.byteLength);
  if (dv.getUint16(0, true) !== 0xa5ec) throw new LegacyError('format', 'not a Word 97+ file');
  const flags = dv.getUint16(0x0a, true);
  if (flags & 0x0100) throw new LegacyError('locked', 'encrypted');
  const table = cfb.stream(flags & 0x0200 ? '1Table' : '0Table');
  if (!table) throw new LegacyError('format', 'no table stream');
  const ccpText = dv.getUint32(0x4c, true);
  const fcClx = dv.getUint32(0x1a2, true), lcbClx = dv.getUint32(0x1a6, true);
  const tdv = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const cp1252 = new TextDecoder('windows-1252');

  // The piece table says where each run of characters is stored, and whether as 1 or 2 bytes per character.
  let text = '';
  let o = fcClx;
  const end = Math.min(table.length, fcClx + lcbClx);
  while (o < end && table[o] === 0x01) o += 3 + tdv.getInt16(o + 1, true);
  if (o < end && table[o] === 0x02) {
    const lcb = tdv.getUint32(o + 1, true);
    const base = o + 5;
    const n = Math.floor((lcb - 4) / 12);
    for (let i = 0; i < n; i++) {
      const cpStart = tdv.getUint32(base + i * 4, true);
      const cpEnd = tdv.getUint32(base + (i + 1) * 4, true);
      if (cpStart >= ccpText) break;
      const count = Math.min(cpEnd, ccpText) - cpStart;
      const pcd = base + (n + 1) * 4 + i * 8;
      const fc = tdv.getUint32(pcd + 2, true);
      if (fc & 0x40000000) {
        const at = (fc & 0x3fffffff) / 2;
        text += cp1252.decode(wd.subarray(at, at + count));
      } else {
        text += utf16(wd, fc, count * 2);
      }
    }
  } else {
    // Very old files without a piece table: the text starts at fcMin and is stored as one block.
    const fcMin = dv.getUint32(0x18, true);
    text = cp1252.decode(wd.subarray(fcMin, fcMin + ccpText));
  }

  // Fields: keep what they show (after the separator), drop their codes.
  let shown = '';
  const stack = [];
  for (const ch of text) {
    if (ch === '\u0013') { stack.push(false); continue; }
    if (ch === '\u0014') { if (stack.length) stack[stack.length - 1] = true; continue; }
    if (ch === '\u0015') { stack.pop(); continue; }
    if (stack.length && !stack[stack.length - 1]) continue;
    shown += ch;
  }
  const paras = shown
    .replace(/\u0007\u0007/g, '\r')        // end of a table row
    .replace(/\u0007/g, '\t')              // end of a table cell
    .replace(/[\u000c\u000b]/g, '\r')      // page / column break, line break
    .replace(/\u001e/g, '-').replace(/\u001f/g, '')
    .split('\r')
    .map(p => p.includes('\t') ? p.split('\t').map(tidy).filter(Boolean).join(' | ') : tidy(p))
    .filter(Boolean)
    .map(t => ({ text: t, heading: false }));
  if (!paras.length) throw new LegacyError('empty', 'no text');
  return paras;
}
