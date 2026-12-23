#!/usr/bin/env bash
# Compiles the two C projects to WebAssembly and packs them into js/blobs.js.
# Needs zig (it bundles a WASI libc), git and python 3 with Pillow.
#   bash native/build.sh            clones the repositories into native/.cache
#   SRC=/path/to/repos bash native/build.sh
set -euo pipefail
cd "$(dirname "$0")"
SRC="${SRC:-.cache}"
mkdir -p .cache
fetch() { # repo commit
  [ -d "$SRC/$1" ] || { git clone -q "https://github.com/Yashik077/$1.git" "$SRC/$1"; git -C "$SRC/$1" checkout -q "$2"; }
}
fetch simple-sqlite 716f2af
fetch memory-allocator b4afd09

FLAGS="-target wasm32-wasi -Oz -s -std=gnu11 -mexec-model=reactor -Wl,--strip-all -Wl,--gc-sections"
D="$SRC/simple-sqlite"
zig cc $FLAGS -I"$D/include" -o .cache/db.wasm db.c \
  "$D"/src/{btree,cursor,pager,parser,row,util,vm}.c
A="$SRC/memory-allocator"
zig cc $FLAGS -I"$A/include" -I"$A/src" -o .cache/heap.wasm heap.c
ls -l .cache/*.wasm
python pack.py
