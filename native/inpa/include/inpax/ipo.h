/*
 * IPO files: INPA's compiled scripts (inpax docs/ipo-file-structure.md).
 *
 * A port of inpax's TypeScript parser (packages/parser/src/parser/
 * ipo-parser.ts). Like it, the parser normalises v1.x (NCSEXPERT) files
 * to the v5.x vocabulary at read time, so nothing downstream knows about
 * versions: opcodes, ALLOC / PUSHIMM type markers, constant and global
 * types are always v5.x.
 *
 * The parser keeps its own copy of the file. Strings point into it, are
 * NUL-terminated, and stay CP1252 as INPA writes them.
 */
#ifndef INPAX_IPO_H
#define INPAX_IPO_H
#include <stddef.h>
#include <stdint.h>

enum ipx_value_type {
  IPX_VOID, IPX_BOOL, IPX_BYTE, IPX_INT, IPX_LONG, IPX_REAL, IPX_STRING, IPX_ULONG, IPX_NUMERIC, IPX_OBJECT,
};

enum ipx_block_type {
  IPX_B_SCREEN = 0x01, IPX_B_MENU = 0x02, IPX_B_STATE_MACHINE = 0x03, IPX_B_LOGIC_TABLE = 0x04,
  IPX_B_FUNCTION = 0x05, IPX_B_GLOBALS = 0x11, IPX_B_CONSTANTS = 0x12, IPX_B_SCREEN_FUNC = 0x21,
  IPX_B_LINE_FUNC = 0x22, IPX_B_CONTROL_FUNC = 0x23, IPX_B_MENU_ITEM_FUNC = 0x24, IPX_B_STATE_FUNC = 0x25,
};

enum ipx_opcode {
  IPX_LOAD = 0x01, IPX_PUSHREF, IPX_LOADINOUTREF, IPX_NOP, IPX_MOVE, IPX_PUSHR, IPX_PUSHREFSTORE, IPX_ALLOC,
  IPX_ALU, IPX_JMP, IPX_JMPZ, IPX_CALL, IPX_CALLE, IPX_RET, IPX_FRAME, IPX_LOGTABLE, IPX_PUSHIMM,
};

typedef struct {
  uint8_t type, marker;
  uint16_t id, flags, size;
  const char *name, *arg1, *arg2;
} ipx_block_hdr_t;

typedef struct {
  uint8_t op, a1; /* v5.x opcode and operand 1 */
  uint16_t a2;
  uint32_t raw;   /* the word as on disk */
} ipx_insn_t;

typedef struct {
  ipx_block_hdr_t h;
  ipx_insn_t *code;
  uint16_t n;
} ipx_func_t;

typedef struct {
  uint8_t type; /* enum ipx_value_type */
  union {
    int32_t i; /* BOOL, BYTE, INT, LONG, ULONG, NUMERIC, OBJECT */
    double f;  /* REAL */
    const char *s;
  } v;
} ipx_value_t;

typedef struct {
  ipx_func_t func;
  ipx_func_t *controls;
  uint16_t n_controls;
} ipx_line_t;

typedef struct {
  ipx_block_hdr_t h;
  ipx_func_t alloc, init; /* init.n == 0: none */
  ipx_line_t *lines;
  uint16_t n_lines;
} ipx_screen_t;

/* A menu (its items) or a state machine (its states): the block's own
 * function and its children. */
typedef struct {
  ipx_block_hdr_t h;
  ipx_func_t func;
  ipx_func_t *items;
  uint16_t n_items;
} ipx_group_t;

typedef struct {
  uint8_t version_hi, version_lo;
  uint8_t *buf; /* the file's copy: strings point into it */
  size_t len;
  uint8_t *globals; /* types, v5.x */
  uint16_t n_globals;
  ipx_value_t *constants;
  uint16_t n_constants;
  ipx_func_t *functions;
  ipx_screen_t *screens;
  ipx_group_t *menus, *machines;
  uint16_t n_functions, n_screens, n_menus, n_machines;
} ipx_file_t;

/* 0, or an error with a message (at the offset) into err. */
int ipx_parse(ipx_file_t *f, const uint8_t *data, size_t len, char *err, size_t err_size);
void ipx_free(ipx_file_t *f);

/* By block id; NULL when absent. */
const ipx_func_t *ipx_function(const ipx_file_t *f, uint16_t id);
const ipx_screen_t *ipx_screen(const ipx_file_t *f, uint16_t id);
const ipx_group_t *ipx_menu(const ipx_file_t *f, uint16_t id);
const ipx_group_t *ipx_machine(const ipx_file_t *f, uint16_t id);
#endif
