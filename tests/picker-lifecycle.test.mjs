import test from 'node:test';
import assert from 'node:assert/strict';
import { pickerPage } from './picker-harness.mjs';

test('未使用的選單只處理已選標籤，首次操作使用最新選項並共用螢幕寬度判斷', async () => {
  const page = await pickerPage();
  try {
    const { window } = page.dom;
    let queries = 0, otherLabels = 0;
    const viewport = { matches: false };
    window.matchMedia = () => { queries++; return viewport; };
    const unused = page.make('未使用');
    const input = unused.querySelector('input');
    page.api.disposePickers(unused);
    input.click();
    assert.equal(queries, 0);
    const next = [
      { value: 'atk', label: '雙攻' },
      { value: 'hp', get label() { otherLabels++; return '體力'; } },
    ];
    page.api.replacePickerOptions(page.root, next, 'atk');
    assert.equal(page.input.value, '攻擊力');
    assert.equal(otherLabels, 0);
    page.key('ArrowDown');
    assert.deepEqual([...page.list.querySelectorAll('span')].map(node => node.textContent), ['攻擊力', '體力']);
    page.key('Enter');
    assert.deepEqual(page.commits, ['atk']);
    viewport.matches = true;
    const another = page.make('手機');
    another.querySelector('input').click();
    assert.equal(window.document.querySelector('dialog').open, true);
    assert.equal(queries, 1);
  } finally { page.close(); }
});

test('新增選單共用首次操作監聽，直接清除或貼上也只處理一次', async () => {
  const page = await pickerPage();
  try {
    const { window } = page.dom;
    const prototype = window.EventTarget.prototype;
    const original = prototype.addEventListener;
    const registrations = [];
    prototype.addEventListener = function (type, handler, options) {
      if (this === window.document || this instanceof window.HTMLElement) registrations.push(type);
      return original.call(this, type, handler, options);
    };
    let fresh, direct;
    try {
      fresh = page.make('未操作');
      direct = page.api.createPicker('輸入', [], '', () => {}, {
        sanitize: text => text, resolve: () => null, onInvalid() {}, allowCharacter: c => /[0-9]/.test(c),
      });
      window.document.body.append(direct);
    } finally { prototype.addEventListener = original; }
    assert.deepEqual(registrations, []);
    const input = fresh.querySelector('input');
    assert.notEqual(input.id, page.input.id);
    assert.equal(fresh.querySelector('label').control, input);
    assert.equal(window.document.getElementById(input.getAttribute('aria-controls')), fresh.querySelector('[role="listbox"]'));
    fresh.querySelector('.picker-clear').click();
    assert.deepEqual(page.commits, ['']);
    assert.equal(page.input.value, '候選 0');
    const paste = new window.Event('paste', { cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'abc' } });
    direct.querySelector('input').dispatchEvent(paste);
    assert.equal(paste.defaultPrevented, true);
  } finally { page.close(); }
});

test('desktop selection, search order, Escape and clear retain their behavior', async () => {
  const page = await pickerPage();
  try {
    page.input.focus(); page.type('候選 9');
    assert.deepEqual([...page.list.querySelectorAll('button span')].map(node => node.textContent), ['候選 9', ...Array.from({ length: 10 }, (_, i) => `候選 9${i}`)]);
    page.list.querySelector('button').click(); assert.deepEqual(page.commits, ['V9']);
    page.type('不存在'); assert.equal(page.list.querySelector('p').textContent, '找不到符合的選項');
    page.key('Escape'); assert.equal(page.input.value, '候選 9'); assert.equal(page.list.hidden, true);
    page.root.querySelector('.picker-clear').click(); assert.equal(page.commits.at(-1), ''); assert.equal(page.input.value, '');
  } finally { page.close(); }
});

test('keyboard arrows, active descendant, Enter and blur preserve selection/focus', async () => {
  const page = await pickerPage();
  try {
    page.input.focus(); page.key('ArrowDown');
    assert.equal(page.input.getAttribute('aria-activedescendant'), `${page.list.id}-0`);
    page.key('ArrowDown'); page.key('ArrowUp'); page.key('Enter'); assert.equal(page.commits.at(-1), 'V0');
    assert.equal(page.dom.window.document.activeElement, page.input);
    page.type('候選 5'); page.input.blur(); assert.equal(page.input.value, '候選 0'); assert.equal(page.list.hidden, true);
  } finally { page.close(); }
});

for (const action of ['Enter', 'mouse outside', 'touch outside', 'focus leaving']) {
  test('direct entry commits once on ' + action + ' and leaves no dirty draft', async () => {
    const page = await pickerPage(false, true);
    try {
      page.input.focus();
      page.type('v7');
      assert.deepEqual(page.commits, [], 'typing alone does not commit');
      if (action === 'Enter') page.key('Enter');
      else if (action === 'focus leaving') {
        const outside = page.dom.window.document.createElement('button');
        page.dom.window.document.body.append(outside);
        outside.focus();
      } else {
        const pointer = new page.dom.window.Event('pointerdown', { bubbles: true });
        Object.defineProperty(pointer, 'pointerType', { value: action.startsWith('touch') ? 'touch' : 'mouse' });
        page.dom.window.document.body.dispatchEvent(pointer);
      }
      assert.deepEqual(page.commits, ['V7']);
      assert.deepEqual(page.invalid, []);
      assert.equal(page.input.value, '候選 7');
      assert.equal(page.list.hidden, true);
      assert.equal(page.input.getAttribute('aria-expanded'), 'false');
      if (action === 'Enter') assert.equal(page.dom.window.document.activeElement, page.input);
      page.input.blur();
      page.dom.window.document.body.dispatchEvent(new page.dom.window.Event('pointerdown', { bubbles: true }));
      page.key('Enter');
      assert.deepEqual(page.commits, ['V7'], 'later blur, outside pointer and Enter do not resubmit');
      if (action === 'mouse outside') {
        page.input.focus(); page.type('bad'); page.key('Enter');
        assert.deepEqual(page.invalid, ['BAD']);
        assert.equal(page.input.value, '候選 7');
      }
    } finally { page.close(); }
  });
}

test('update synchronizes the committed value without replacing DOM and snapshot reset discards drafts', async () => {
  const page = await pickerPage(false, true);
  try {
    page.input.focus(); page.type('v9'); page.api.updatePicker(page.root, 'V2', true);
    assert.equal(page.root.querySelector('input'), page.input); assert.equal(page.input.value, '候選 2');
    page.dom.window.document.body.dispatchEvent(new page.dom.window.Event('pointerdown', { bubbles: true }));
    assert.deepEqual(page.commits, []);
    page.type('v3'); page.api.updatePicker(page.root, 'V2', true); page.key('Enter');
    page.type('v7'); page.key('Escape'); page.input.blur();
    assert.equal(page.input.value, '候選 2');
    assert.deepEqual(page.invalid, [], 'blur does not revalidate the label after cancelling a draft');
    assert.deepEqual(page.commits, []);
  } finally { page.close(); }
});

test('dispose removes registrations and callbacks immediately, is idempotent and leaves siblings active', async () => {
  const page = await pickerPage(false, true);
  try {
    const sibling = page.make('另一欄');
    assert.deepEqual([...page.api.__registrations()], []);
    page.input.focus(); page.type('v3');
    assert.deepEqual([...page.api.__registrations()], [true]);
    const oldCandidate = page.list.querySelector('button span');
    page.api.disposePickers(page.root); page.api.disposePickers(page.root);
    assert.equal(page.list.hidden, true);
    oldCandidate.click();
    assert.deepEqual(page.commits, []);
    assert.deepEqual([...page.api.__registrations()], []);
    page.root.remove(); page.key('Enter'); assert.deepEqual(page.commits, []);
    const input = sibling.querySelector('input'); input.value = 'V4'; input.dispatchEvent(new page.dom.window.Event('input'));
    assert.deepEqual([...page.api.__registrations()], [true]);
    page.dom.window.document.body.dispatchEvent(new page.dom.window.Event('pointerdown', { bubbles: true }));
    assert.deepEqual(page.commits, ['V4']);
    assert.deepEqual([...page.api.__registrations()], []);
  } finally { page.close(); }
});

test('repeated mount/dispose leaves zero registrations and installs only one document listener', async () => {
  const page = await pickerPage(false, true);
  try {
    let listeners = 0;
    const original = page.dom.window.document.addEventListener;
    page.dom.window.document.addEventListener = function (type, ...args) { if (type === 'pointerdown') listeners++; return original.call(this, type, ...args); };
    const container = page.dom.window.document.querySelector('#app');
    for (let i = 0; i < 20; i++) {
      page.api.disposePickers(container);
      container.replaceChildren();
      const root = page.make();
      assert.equal(page.api.__registrations().length, 0);
      root.querySelector('input').focus();
    }
    assert.equal(listeners, 0); assert.deepEqual([...page.api.__registrations()], [true]);
    assert.equal(page.listenerCount(), 1);
    page.api.disposePickers(container); assert.equal(page.api.__registrations().length, 0);
  } finally { page.close(); }
});

test('fixed candidate text is normalized once and identical matches retain candidate buttons', async () => {
  const page = await pickerPage();
  try {
    page.runtime.resetCounts(); page.input.focus(); const rows = [...page.list.children];
    assert.equal(page.runtime.counts.normalize ?? 0, 0, 'opening without a search needs no search index');
    for (const text of ['候', '選', '候']) page.type(text);
    assert.deepEqual([...page.list.children], rows);
    assert.equal(page.runtime.counts.normalize, 103); // 100 fixed texts + three nonempty queries.
    page.key('ArrowDown');
    page.type('9'); assert.equal(page.runtime.counts.normalize, 104);
    assert.equal(page.list.firstElementChild, rows[9]);
    assert.equal(page.list.lastElementChild, rows[99]);
    page.type('');
    assert.equal(page.list.firstElementChild, rows[0]);
    assert.equal(page.list.querySelector('[aria-selected="true"]'), null);
    assert.equal(page.input.hasAttribute('aria-activedescendant'), false);
    page.key('Escape');
    assert.equal(page.list.childElementCount, 0, 'closing releases the candidate rows');
    page.key('ArrowDown');
    assert.equal(page.list.childElementCount, 100);
    assert.notEqual(page.list.firstElementChild, rows[0]);
    assert.equal(page.runtime.counts.normalize, 104, 'reopening skips filtering');
    page.type('候'); assert.equal(page.runtime.counts.normalize, 105, 'searching again reuses normalized labels');
    page.key('ArrowDown');
    page.key('Enter');
    assert.deepEqual(page.commits, ['V0']);
  } finally { page.close(); }
});

test('變更搜尋或可用條件時只增減受影響的選項，同名項目仍按原始代碼選取', async () => {
  const page = await pickerPage();
  try {
    const { window } = page.dom;
    const choices = ['A', 'AB', 'B', 'AC', 'BC', 'ABC'].map(value => ({ value, label: '同名' }));
    let blocked;
    const root = page.api.createPicker('測試代碼', choices, '', value => page.commits.push(value), {
      sanitize: text => text, resolve: () => null, onInvalid() {}, isAvailable: code => code !== blocked,
    });
    window.document.body.append(root);
    const input = root.querySelector('input');
    const list = root.querySelector('[role="listbox"]');
    input.focus();
    const rows = [...list.children];
    const changes = new window.MutationObserver(() => {});
    changes.observe(list, { childList: true });
    const filter = (query, expected) => {
      const before = [...list.children];
      input.value = query;
      input.dispatchEvent(new window.Event('input'));
      const after = expected.map(i => rows[i]);
      assert.deepEqual([...list.children], after);
      const records = changes.takeRecords();
      assert.deepEqual(records.flatMap(r => [...r.removedNodes]), before.filter(row => !after.includes(row)));
      assert.deepEqual(records.flatMap(r => [...r.addedNodes]), after.filter(row => !before.includes(row)));
    };
    filter('A', [0, 1, 3, 5]);
    filter('B', [1, 2, 4, 5]);
    blocked = 'AB';
    filter('B', [2, 4, 5]);
    blocked = undefined;
    filter('', [0, 1, 2, 3, 4, 5]);
    filter('C', [3, 4, 5]);
    changes.disconnect();
    rows[4].querySelector('span').click();
    assert.deepEqual(page.commits, ['BC']);
  } finally { page.close(); }
});

test('first Up selects the last match and arrow navigation only updates the two affected rows', async () => {
  const page = await pickerPage();
  try {
    page.input.focus();
    assert.equal(page.list.querySelector('[id]'), null);
    const observer = new page.dom.window.MutationObserver(() => {});
    observer.observe(page.list, { subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
    page.key('ArrowUp');
    const last = page.list.lastElementChild;
    assert.equal(last.id, page.list.id + '-99');
    assert.equal(page.input.getAttribute('aria-activedescendant'), last.id);
    assert.deepEqual(observer.takeRecords().map(change => change.target), [last]);
    page.key('ArrowDown');
    assert.deepEqual(observer.takeRecords().map(change => change.target), [last, page.list.firstElementChild]);
    assert.equal(page.list.querySelector('[aria-selected="true"]'), page.list.firstElementChild);
    observer.disconnect();
    page.type('9'); page.key('ArrowUp');
    assert.equal(page.input.getAttribute('aria-activedescendant'), page.list.id + '-99');
    page.key('Enter');
    assert.deepEqual(page.commits, ['V99']);
  } finally { page.close(); }
});

test('Chinese composition search uses the latest text and retains the existing matching semantics', async () => {
  const page = await pickerPage();
  try {
    page.input.focus(); page.input.dispatchEvent(new page.dom.window.CompositionEvent('compositionstart'));
    page.type('候'); page.type('候選 99'); page.input.dispatchEvent(new page.dom.window.CompositionEvent('compositionend'));
    assert.equal(page.list.querySelectorAll('button').length, 1); assert.equal(page.list.querySelector('span').textContent, '候選 99');
    page.type(''); assert.equal(page.list.querySelectorAll('button').length, 100);
  } finally { page.close(); }
});

test('mobile dialog supports detail search, selection, close and focus return', async () => {
  const page = await pickerPage(true);
  try {
    page.runtime.resetCounts();
    page.input.focus(); page.input.click();
    assert.equal(page.runtime.counts.normalize ?? 0, 0);
    const dialog = page.dom.window.document.querySelector('dialog'); assert.ok(dialog.open);
    const last = dialog.querySelector('.mobile-picker-options').lastElementChild;
    const toggle = dialog.querySelector('.mobile-picker-search-toggle'); toggle.click();
    const input = dialog.querySelector('input'); input.value = 'detail 99'; input.dispatchEvent(new page.dom.window.Event('input'));
    assert.equal(dialog.querySelectorAll('[role="option"]').length, 1);
    const match = dialog.querySelector('[role="option"]');
    assert.equal(match, last);
    input.value = 'DETAIL 99'; input.dispatchEvent(new page.dom.window.Event('input'));
    assert.equal(dialog.querySelector('[role="option"]'), match);
    match.querySelector('small').click(); assert.deepEqual(page.commits, ['V99']);
    assert.equal(dialog.open, false); assert.equal(page.dom.window.document.activeElement, page.input);
    assert.equal(input.oninput, null); assert.equal(dialog.querySelector('.mobile-picker-options').childNodes.length, 0);
  } finally { page.close(); }
});

test('a queued mobile close cannot empty a reopened picker or commit a stale option', async () => {
  const page = await pickerPage(true);
  try {
    const sibling = page.make('第二欄').querySelector('input');
    page.input.click();
    const { document, Event } = page.dom.window;
    const dialog = document.querySelector('dialog');
    const oldOption = dialog.querySelector('[role="option"]');
    // Native close() clears open synchronously and dispatches close in a later task.
    dialog.open = false;
    sibling.click();
    dialog.dispatchEvent(new Event('close'));
    assert.equal(page.input.getAttribute('aria-expanded'), 'false');
    assert.equal(sibling.getAttribute('aria-expanded'), 'true');
    assert.equal(dialog.querySelectorAll('[role="option"]').length, 100);
    oldOption.click();
    assert.deepEqual(page.commits, []);
    assert.equal(dialog.open, true);
    dialog.querySelector('[role="option"] span').click();
    assert.deepEqual(page.commits, ['V0']);
    assert.equal(document.activeElement, sibling);
  } finally { page.close(); }
});

test('disposing the mobile owner releases dialog callbacks without affecting another mounted picker', async () => {
  const page = await pickerPage(true);
  try {
    const sibling = page.make('第二欄'); page.input.click();
    const dialog = page.dom.window.document.querySelector('dialog');
    page.api.disposePickers(page.root); page.root.remove();
    assert.equal(dialog.open, false); assert.equal(dialog.querySelector('input').oninput, null);
    assert.equal(dialog.querySelector('.mobile-picker-search-toggle').onclick, null);
    sibling.querySelector('input').click(); assert.equal(dialog.open, true);
    dialog.querySelector('.mobile-picker-close').click();
    assert.equal(page.dom.window.document.activeElement, sibling.querySelector('input'));
    assert.deepEqual(page.commits, []);
  } finally { page.close(); }
});

test('mobile direct-entry reads anchor geometry before candidate DOM writes and releases resize ownership', async () => {
  const page = await pickerPage(true, true);
  try {
    const events = [];
    page.input.getBoundingClientRect = () => { events.push('read'); return { top: 500, bottom: 530 }; };
    const original = page.list.replaceChildren;
    page.list.replaceChildren = function (...args) { events.push('write'); return original.apply(this, args); };
    page.input.focus(); assert.ok(events.indexOf('read') < events.indexOf('write'));
    assert.equal(page.list.classList.contains('opens-above'), false);
    page.api.disposePickers(page.root); events.length = 0;
    page.dom.window.dispatchEvent(new page.dom.window.Event('resize')); assert.deepEqual(events, []);
  } finally { page.close(); }
});
