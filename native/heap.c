/* Browser entry points for memory-allocator.
 *
 * The four source files are included unmodified. Including them, rather than
 * linking them, is what lets heap_base() see the static heap. */
#include "utils.c"
#include "mymalloc.c"
#include "free.c"
#include "calloc.c"
#include "realloc.c"

#define EXPORT(name) __attribute__((export_name(name)))

EXPORT("heap_malloc") void *heap_malloc(size_t n) { return my_malloc(n); }
EXPORT("heap_free") void heap_free(void *p) { my_free(p); fflush(stderr); }
EXPORT("heap_base") char *heap_base(void) { return heap; }
EXPORT("heap_used") size_t heap_used_bytes(void) { return heap_used; }
EXPORT("heap_first") block_header_t *heap_first(void) { return my_heap_list(); }
EXPORT("heap_header") size_t heap_header(void) { return sizeof(block_header_t); }
