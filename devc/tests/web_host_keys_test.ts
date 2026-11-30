import { assertEquals } from 'jsr:@std/assert';
import { HOST_SHORTCUTS, hostShortcut } from '../web/static/lib/host_keys.js';

const key = (code: string, over: object = {}) => ({
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...over,
});

Deno.test('hostShortcut: on a Mac, Cmd; elsewhere Ctrl+Shift, leaving Ctrl to the shell', () => {
  const cmd = { metaKey: true };
  assertEquals(hostShortcut(key('KeyD', cmd), true), 'split-right');
  assertEquals(
    hostShortcut(key('KeyD', { ...cmd, shiftKey: true }), true),
    'split-below',
  );
  assertEquals(hostShortcut(key('KeyT', cmd), true), 'new-tab');
  assertEquals(hostShortcut(key('KeyW', cmd), true), 'close');
  assertEquals(hostShortcut(key('KeyD', { ctrlKey: true }), true), null);
  assertEquals(hostShortcut(key('KeyT', { ...cmd, altKey: true }), true), null);

  const both = { ctrlKey: true, shiftKey: true };
  assertEquals(hostShortcut(key('KeyD', both), false), 'split-right');
  assertEquals(
    hostShortcut(key('KeyD', { ...both, altKey: true }), false),
    'split-below',
  );
  assertEquals(hostShortcut(key('KeyT', both), false), 'new-tab');
  assertEquals(hostShortcut(key('KeyW', both), false), 'close');
  // Ctrl+D is the shell's end of input, Ctrl+W its word rub-out.
  assertEquals(hostShortcut(key('KeyD', { ctrlKey: true }), false), null);
  assertEquals(hostShortcut(key('KeyW', { ctrlKey: true }), false), null);
});

Deno.test('HOST_SHORTCUTS names every command hostShortcut gives', () => {
  assertEquals(Object.keys(HOST_SHORTCUTS).sort(), [
    'close',
    'new-tab',
    'split-below',
    'split-right',
  ]);
  assertEquals(HOST_SHORTCUTS['split-right'], {
    mac: 'Cmd+D',
    other: 'Ctrl+Shift+D',
  });
});
