import test from 'node:test';
import assert from 'node:assert/strict';
import { preventScientificNotation } from '../frontend/numeric-input.ts';
import { classCodeInput, classCodeIssue, createClassCodeResolver, resolveClassCode, sanitizeClassCode } from '../frontend/class-code.ts';
import { resolveUnsignedInteger, sanitizeUnsignedInteger } from '../frontend/direct-input.ts';

const codes = ['DaB', 'BMa', 'MN'];

test('職業代碼正規化並拒絕未知或含非法字元的代碼', () => {
  assert.equal(resolveClassCode('DAB', codes), 'DaB');
  assert.equal(resolveClassCode('dab', codes), 'DaB');
  assert.equal(resolveClassCode('bma', codes), 'BMa');
  assert.equal(resolveClassCode('mn', codes), 'MN');

  assert.equal(sanitizeClassCode('DaB123中'), 'DaB');
  assert.equal(resolveClassCode('Unknown', codes), null);
  assert.equal(resolveClassCode('DaB1', codes), null);
  assert.equal(resolveClassCode('', codes), null);
});

test('職業清單含數字時可輸入完整代碼，未知代碼不套用同名職業', () => {
  assert.equal(classCodeInput(codes).allowCharacter('2'), false);
  const jobs = [...codes, 'DaB2'];
  const input = classCodeInput(jobs);
  assert.equal(input.allowCharacter('2'), true);
  assert.equal(input.allowCharacter('２'), false);
  assert.equal(input.sanitize('dab2'), 'dab2');
  const resolve = createClassCodeResolver(jobs);
  assert.equal(resolve('dab2'), 'DaB2');
  assert.equal(resolve(input.sanitize('DaB3')), null);
  assert.equal(resolveClassCode('DAB2', jobs), 'DaB2');
  assert.equal(classCodeIssue('DaB2'), undefined);
  for (const invalid of ['2EX', ' EX', 'EX-', 'ＥＸ', 'constructor', null]) assert.ok(classCodeIssue(invalid));
});

test('關卡自訂值只接受非負整數字串', () => {
  assert.equal(resolveUnsignedInteger('95'), '95');
  assert.equal(resolveUnsignedInteger('0'), '0');
  assert.equal(resolveUnsignedInteger('71.5'), null);
  assert.equal(resolveUnsignedInteger('-1'), null);
  assert.equal(resolveUnsignedInteger(''), null);
  assert.equal(sanitizeUnsignedInteger('9a5'), '95');
});

function fakeInput(value = '') {
  const listeners = new Map();
  return {
    value,
    inputMode: '',
    addEventListener(type, listener) {
      const entries = listeners.get(type) ?? [];
      entries.push(listener);
      listeners.set(type, entries);
    },
    emit(type, event = {}) {
      event.preventDefault ??= () => { event.defaultPrevented = true; };
      for (const listener of listeners.get(type) ?? []) listener(event);
      return event;
    },
  };
}

test('數值欄位拒絕鍵入、貼上或輸入科學記號 E，並保留合法小數', () => {
  const input = fakeInput('12.5');
  preventScientificNotation(input);
  assert.equal(input.inputMode, 'decimal');

  assert.equal(input.emit('keydown', { key: 'e' }).defaultPrevented, true);
  assert.equal(input.emit('keydown', { key: 'E' }).defaultPrevented, true);
  assert.equal(input.emit('keydown', { key: '5' }).defaultPrevented, undefined);
  assert.equal(input.emit('beforeinput', { data: 'e' }).defaultPrevented, true);
  assert.equal(input.emit('paste', { clipboardData: { getData: () => '1e3' } }).defaultPrevented, true);

  input.value = '1e3';
  input.emit('input');
  assert.equal(input.value, '12.5');
  input.value = '13.75';
  input.emit('input');
  assert.equal(input.value, '13.75');
});
