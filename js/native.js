/* Runs Yashasvi's C projects in the page.
 *
 * The two modules are simple-sqlite and memory-allocator compiled to
 * WebAssembly (see native/). C expects an operating system, so wasi() below
 * supplies the few calls they make: one in-memory file and two output streams. */
'use strict';

const bytesOf = (b64) => { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };

function wasi() {
  const files = new Map(), fds = new Map();
  let out = '', next = 4, mem;
  const dv = () => new DataView(mem.buffer), u8 = () => new Uint8Array(mem.buffer), dec = new TextDecoder();
  const each = (iov, n, fn) => { let t = 0; for (let i = 0; i < n; i++) { const v = dv(), p = v.getUint32(iov + i * 8, true), l = v.getUint32(iov + i * 8 + 4, true); const k = fn(p, l); t += k; if (k < l) break; } return t; };
  const api = {
    fd_write(fd, iov, n, ret) {
      const f = fds.get(fd);
      const t = each(iov, n, (p, l) => {
        if (!f) { out += dec.decode(u8().slice(p, p + l)); return l; }
        const end = f.pos + l;
        if (end > f.file.data.length) { const g = new Uint8Array(Math.max(end, f.file.data.length * 2)); g.set(f.file.data); f.file.data = g; }
        f.file.data.set(u8().subarray(p, p + l), f.pos); f.pos = end; f.file.size = Math.max(f.file.size, end);
        return l;
      });
      dv().setUint32(ret, t, true); return 0;
    },
    fd_read(fd, iov, n, ret) {
      const f = fds.get(fd); if (!f) return 8;
      const t = each(iov, n, (p, l) => { const k = Math.max(0, Math.min(l, f.file.size - f.pos)); u8().set(f.file.data.subarray(f.pos, f.pos + k), p); f.pos += k; return k; });
      dv().setUint32(ret, t, true); return 0;
    },
    fd_seek(fd, off, whence, ret) {
      const f = fds.get(fd); if (!f) return 70;
      f.pos = Number(off) + (whence === 0 ? 0 : whence === 1 ? f.pos : f.file.size);
      dv().setBigUint64(ret, BigInt(f.pos), true); return 0;
    },
    fd_close(fd) { fds.delete(fd); return 0; },
    fd_fdstat_get(fd, p) {
      const v = dv(); v.setUint8(p, fd === 3 ? 3 : fd < 3 ? 2 : 4); v.setUint16(p + 2, 0, true);
      v.setBigUint64(p + 8, 0x1fffffffn, true); v.setBigUint64(p + 16, 0x1fffffffn, true); return 0;
    },
    fd_fdstat_set_flags: () => 0,
    fd_prestat_get(fd, p) { if (fd !== 3) return 8; dv().setUint32(p, 0, true); dv().setUint32(p + 4, 1, true); return 0; },
    fd_prestat_dir_name(fd, p) { u8()[p] = 47; return 0; },
    path_open(dir, _f, p, l, oflags, _a, _b, _c, ret) {
      const name = dec.decode(u8().slice(p, p + l));
      let file = files.get(name);
      if (!file) { if (!(oflags & 1)) return 44; files.set(name, file = { data: new Uint8Array(8192), size: 0 }); }
      if (oflags & 8) file.size = 0;
      fds.set(next, { file, pos: 0 }); dv().setUint32(ret, next++, true); return 0;
    },
    proc_exit() { throw new Error('exit'); },
  };
  return { imports: { wasi_snapshot_preview1: api }, attach(m) { mem = m; }, take() { const s = out; out = ''; return s; } };
}

async function boot(b64) {
  const sys = wasi();
  const { instance } = await WebAssembly.instantiate(bytesOf(b64), sys.imports);
  const x = instance.exports;
  sys.attach(x.memory); x._initialize();
  return { x, sys, u8: () => new Uint8Array(x.memory.buffer), dv: () => new DataView(x.memory.buffer) };
}

/* ------------------------------------------------------- simple-sqlite */

async function openDatabase() {
  const { x, sys, u8, dv } = await boot(BLOBS.db);
  if (x.db_open() !== 0) throw new Error('could not open database');
  const enc = new TextEncoder();
  const node = (n) => {
    const p = x.db_page(n), v = dv(), leaf = v.getUint8(p) === 1, count = v.getUint32(p + 2, true);
    const cells = [], kids = [];
    if (leaf) for (let i = 0; i < count; i++) cells.push({ key: v.getUint32(p + 8 + i * 295, true), at: p + 8 + i * 295 });
    else {
      for (let i = 0; i < count; i++) { cells.push({ key: v.getUint32(p + 12 + i * 8, true) }); kids.push(v.getUint32(p + 16 + i * 8, true)); }
      kids.push(v.getUint32(p + 8, true));
    }
    return { page: n, leaf, cells, kids };
  };
  return {
    run(sql) {
      const b = enc.encode(sql.replace(/[\r\n]+/g, ' ')).subarray(0, 1000), at = x.db_line();
      u8().set(b, at); u8()[at + b.length] = 0;
      x.db_exec();
      return sys.take().trimEnd();
    },
    pages: () => x.db_pages(),
    bytes: (n) => u8().subarray(x.db_page(n), x.db_page(n) + 4096),
    root: () => x.db_root(0),
    leafFor: (key) => x.db_leaf_for(0, key),
    node,
    tree() {
      const r = x.db_root(0); if (r < 0) return null;
      const root = node(r);
      return root.leaf ? { root: null, leaves: [root] } : { root, leaves: root.kids.map(node) };
    },
  };
}

/* ---------------------------------------------------- memory-allocator */

const HEAP = 1024 * 1024;

async function openHeap() {
  const { x, sys, dv } = await boot(BLOBS.heap);
  const base = x.heap_base(), head = x.heap_header();
  return {
    head,
    malloc: (n) => x.heap_malloc(n),
    free(p) { x.heap_free(p); return sys.take(); },
    used: () => x.heap_used(),
    /* Walk the allocator's own linked list. */
    blocks() {
      const v = dv(), list = [];
      for (let b = x.heap_first(); b; b = v.getUint32(b + 8, true))
        list.push({ ptr: b + head, start: b - base, size: v.getUint32(b, true), free: v.getUint32(b + 4, true) === 1 });
      return list;
    },
  };
}
