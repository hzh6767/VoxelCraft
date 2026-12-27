'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { protectClose } = require('../close-window');

function setup(execute, choice, ms) {
  const win = new EventEmitter();
  win.closed = false;
  win.isDestroyed = () => win.closed;
  win.webContents = { isDestroyed: () => false, executeJavaScript: execute };
  win.close = () => {
    let cancelled = false;
    win.emit('close', { preventDefault() { cancelled = true; } });
    if (!cancelled) win.closed = true;
  };
  win.warnings = [];
  protectClose(win, {
    async showMessageBox(parent, options) {
      win.warnings.push(options);
      return { response: choice() };
    },
  }, ms);
  return win;
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('repeated close requests wait for one commit and never duplicate the prompt', async () => {
  let finish;
  let calls = 0;
  const win = setup(() => {
    calls++;
    return new Promise(resolve => { finish = resolve; });
  });
  win.close();
  win.close();
  assert.equal(calls, 1);
  assert.equal(win.closed, false);
  finish(true);
  await tick();
  assert.equal(win.closed, true);
  assert.equal(win.warnings.length, 0);
});

test('storage failure defaults to returning to the game, with a distinct explicit exit', async () => {
  let choice = 0;
  const win = setup(async () => false, () => choice);
  win.close();
  await tick();
  assert.equal(win.closed, false);
  assert.equal(win.warnings[0].defaultId, 0);
  assert.equal(win.warnings[0].cancelId, 0);
  choice = 1;
  win.close();
  await tick();
  assert.equal(win.closed, true);
  assert.equal(win.warnings.length, 2);
});

test('an unresponsive renderer cannot leave a pending close forever', async () => {
  const win = setup(() => new Promise(() => {}), () => 1, 5);
  win.close();
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(win.warnings.length, 1);
  assert.equal(win.closed, true);
});

test('a rejected commit can be retried after returning to the game', async () => {
  let attempts = 0;
  const win = setup(async () => {
    if (!attempts++) throw Error('Interrupted');
    return true;
  }, () => 0);
  win.close();
  await tick();
  assert.equal(win.closed, false);
  win.close();
  await tick();
  assert.equal(win.closed, true);
  assert.equal(win.warnings.length, 1);
});
