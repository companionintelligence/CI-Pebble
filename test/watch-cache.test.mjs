// Exercise the production C inbox handler with minimal Pebble SDK stand-ins.
import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

test('the watch forgets both persisted and visible answers on account change', (t) => {
  if (spawnSync('cc', ['--version']).error) return t.skip('C compiler unavailable');
  const source = readFileSync(new URL('../src/c/main.c', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('static void inbox_received_handler('),
    source.indexOf('static void inbox_dropped_handler('));
  assert.match(handler, /KEY_CLEAR_CACHE/);
  const dir = mkdtempSync(join(tmpdir(), 'pebble-inbox-'));
  try {
    const test = join(dir, 'watch.c');
    const app = join(dir, 'watch');
    writeFileSync(test, `
#include <assert.h>
#include <string.h>
${source.match(/^#define (?:KEY_\w+|PERSIST_KEY_LAST_RESULT|MAX_RESULT_LEN)\s+\d+/gm).join('\n')}
#define APP_LOG(...)
#define STATUS_READY "ready"
typedef struct { const char *cstring; } Value;
typedef struct { Value *value; } Tuple;
typedef struct { int key; Tuple msg; } DictionaryIterator;
static Tuple *dict_find(DictionaryIterator *it, int key) { return it->key == key ? &it->msg : 0; }
static const char *saved;
static int s_result_text;
static char s_result_buf[MAX_RESULT_LEN];
static void persist_delete(int key) { assert(key == PERSIST_KEY_LAST_RESULT); saved = 0; }
static void persist_write_string(int key, const char *text) { assert(key == PERSIST_KEY_LAST_RESULT); saved = text; }
static void result_window_push(const char *text) { strcpy(s_result_buf, text); s_result_text = 1; }
static void set_status(const char *status) {}
static void vibes_short_pulse(void) {}
${handler}
static void deliver(int key, const char *text) {
  Value value = {text};
  DictionaryIterator event = {key, {&value}};
  inbox_received_handler(&event, 0);
}
int main(void) {
  deliver(KEY_RESULT, "saved");
  deliver(KEY_NOTICE, "partial");
  assert(!strcmp(saved,"saved"));
  deliver(KEY_ERROR, "unavailable");
  assert(!strcmp(saved,"saved"));
  deliver(KEY_NOTICE, "offline saved");
  deliver(KEY_CLEAR_CACHE, "1");
  assert(!saved && !strstr(s_result_buf,"saved"));
  deliver(KEY_RESULT, "new");
  s_result_text = 0;
  deliver(KEY_CLEAR_CACHE, "1");
  assert(!saved && !*s_result_buf && !s_result_text);
  return 0;
}
`);
    execFileSync('cc', ['-std=c99', test, '-o', app]);
    execFileSync(app);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
