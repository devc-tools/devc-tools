import { assertEquals } from 'jsr:@std/assert';
import {
  createKittyKeys,
  kittyKeySequence,
  STACK_LIMIT,
} from '../web/static/lib/kitty_keys.js';

const enter = (over: object = {}) => ({
  key: 'Enter',
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  ...over,
});

Deno.test('kittyKeySequence: a modified Enter as CSI 13;mods u while a flag is on', () => {
  assertEquals(kittyKeySequence(enter({ shiftKey: true }), 1), '\x1b[13;2u');
  assertEquals(kittyKeySequence(enter({ ctrlKey: true }), 1), '\x1b[13;5u');
  assertEquals(
    kittyKeySequence(enter({ shiftKey: true, altKey: true }), 1),
    '\x1b[13;4u',
  );
  assertEquals(
    kittyKeySequence(enter({ shiftKey: true, ctrlKey: true }), 3),
    '\x1b[13;6u',
  );
});

Deno.test('kittyKeySequence: everything else stays xterm.js’s', () => {
  assertEquals(kittyKeySequence(enter({ shiftKey: true }), 0), null);
  assertEquals(kittyKeySequence(enter(), 1), null);
  assertEquals(kittyKeySequence(enter({ altKey: true }), 1), null);
  assertEquals(
    kittyKeySequence(enter({ shiftKey: true, metaKey: true }), 1),
    null,
  );
  assertEquals(
    kittyKeySequence(enter({ shiftKey: true, isComposing: true }), 1),
    null,
  );
  assertEquals(
    kittyKeySequence(enter({ key: 'a', shiftKey: true }), 1),
    null,
  );
});

Deno.test('createKittyKeys: push, pop and set per the protocol', () => {
  const k = createKittyKeys();
  assertEquals(k.flags('normal'), 0);
  k.push('normal', 1);
  k.push('normal', 3);
  assertEquals(k.flags('normal'), 3);
  k.pop('normal', 1);
  assertEquals(k.flags('normal'), 1);
  k.set('normal', 4, 2);
  assertEquals(k.flags('normal'), 5);
  k.set('normal', 1, 3);
  assertEquals(k.flags('normal'), 4);
  k.set('normal', 2, 1);
  assertEquals(k.flags('normal'), 2);
  k.pop('normal', 5);
  assertEquals(k.flags('normal'), 0);
  // Set on an empty stack starts one.
  k.set('normal', 1, 1);
  assertEquals(k.flags('normal'), 1);
});

Deno.test('createKittyKeys: screens are separate; clear and reset empty them', () => {
  const k = createKittyKeys();
  k.push('normal', 1);
  k.push('alternate', 8);
  assertEquals(k.flags('normal'), 1);
  assertEquals(k.flags('alternate'), 8);
  k.clear('alternate');
  assertEquals(k.flags('alternate'), 0);
  assertEquals(k.flags('normal'), 1);
  k.push('alternate', 1);
  k.reset();
  assertEquals(k.flags('normal'), 0);
  assertEquals(k.flags('alternate'), 0);
});

Deno.test('createKittyKeys: a full stack drops its oldest entry', () => {
  const k = createKittyKeys();
  k.push('normal', 1);
  for (let i = 0; i < STACK_LIMIT; i++) k.push('normal', 2);
  k.pop('normal', STACK_LIMIT - 1);
  assertEquals(k.flags('normal'), 2);
  k.pop('normal', 1);
  assertEquals(k.flags('normal'), 0);
});
