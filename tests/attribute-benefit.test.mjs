import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntime, gameData, sample } from './loadout-evaluation-harness.mjs';
import { publishedData, uiPage, enter } from './ui-update-harness.mjs';

const runtime = await createRuntime();
const { evaluateLoadout } = await runtime.load('frontend/projection.ts');
const { calculateLoadout } = await runtime.load('calculation/loadout-engine.ts');
const { benefitAttributes, rankAttributeBenefits } = await runtime.load('calculation/attribute-benefit.ts');
const attributes = benefitAttributes(gameData.attributes.attributes);
const base = evaluateLoadout(gameData, sample, true, true).comparisonInput;
const loadout = (a, b) => ({
  ...base, classCombatEffects: publishedData.classCombatEffects, lowerwearBonusSources: undefined, stageAdaptabilityPenaltyPct: 60,
  characterBaseStats: { ...base.characterBaseStats, polarizationPct: 0, adaptabilityPct: 0, superAdaptabilityPct: 0 },
  sources: {
    shared: [{ sourceId: 'common', stats: { superAdaptabilityPct: 5, bossDamagePct: 100 } }],
    lowerwearA: [{ sourceId: 'a', stats: { polarizationPct: a, adaptabilityPct: a } }],
    lowerwearB: [{ sourceId: 'b', stats: { polarizationPct: b ?? 0, adaptabilityPct: b ?? 0 } }],
    lowerwearAlternativeEnabled: b !== undefined,
  },
});
const rank = (input, mode, points = 3) => rankAttributeBenefits(attributes, input, calculateLoadout(input), mode, points);
const gain = (rows, key) => rows.find(row => row.key === key).gainPct;
const close = (actual, expected, label = '') => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-9,
  label + ' ' + actual + ' vs ' + expected);

test('effective capped reductions and raw additions use independent lowerwear totals and the correct denominator', () => {
  for (const [a, b, current, plus, minus] of [[30, undefined, 30, 33, 27], [58, undefined, 58, 60, 55],
    [60, undefined, 60, 60, 57], [65, undefined, 60, 60, 57], [65, 58, 59, 60, 56], [66, 61, 60, 60, 57],
    [2, 60, 31, 32.5, 28.5]]) {
    const input = loadout(a, b);
    const added = rank(input, 'added'), removed = rank(input, 'current');
    close(gain(added, 'polarizationPct'), ((100 + plus) / (100 + current) - 1) * 100);
    close(gain(removed, 'polarizationPct'), ((100 + current) / (100 + minus) - 1) * 100);
    close(gain(added, 'adaptabilityPct'), ((45 + plus) / (45 + current) - 1) * 100);
    close(gain(removed, 'adaptabilityPct'), ((45 + current) / (45 + minus) - 1) * 100);
    assert.ok(gain(added, 'superAdaptabilityPct') > 0);
  }
  close(gain(rank(loadout(30), 'added', 1), 'polarizationPct'), (1.31 / 1.30 - 1) * 100);
  const limited = rank(loadout(1), 'current');
  close(gain(limited, 'polarizationPct'), 1);
  assert.equal(gain(limited, 'bleedDamagePct'), 0);
});

test('round-off either side of the cap gives no extra damage in single and dual lowerwear trials', () => {
  for (const b of [undefined, 60.00000000000001]) {
    const input = loadout(59.9999999999999, b);
    const result = calculateLoadout(input);
    const rows = rank(input, 'added');
    for (const key of ['polarizationPct', 'adaptabilityPct']) {
      assert.equal(result.attributes.stats[key].finalTotal, 60);
      assert.equal(gain(rows, key), 0);
      assert.ok(gain(rank(loadout(59.999999, b), 'added'), key) > 0);
    }
  }
});

test('catalog order breaks exact ties only, invalid results and unspecified products rank last', () => {
  assert.equal(attributes.length, 18);
  assert.ok(!attributes.some(a => a.key === 'multiplicativeDamagePct'));
  assert.ok(attributes.every(a => !/cooldown|attackLevel|physicalAttack|magicalAttack/i.test(a.key)));
  const input = loadout(30);
  input.sources.shared[0].stats.bossDamagePct = 100.0001;
  input.sources.shared[0].stats.bleedDamagePct = 100;
  const rows = rank(input, 'added', 1);
  const [boss, bleed] = ['bossDamagePct','bleedDamagePct'].map(key => gain(rows, key));
  assert.equal(boss.toFixed(4), bleed.toFixed(4));
  assert.ok(boss < bleed);
  assert.ok(rows.findIndex(r => r.key === 'bossDamagePct') > rows.findIndex(r => r.key === 'bleedDamagePct'));
  const current = rank(input,'current');
  assert.deepEqual(Array.from(current.slice(-1), r => [r.key,r.gainPct]),
    [['multiplicativeCritDamagePct',null]]);
  const zeros = current.filter(r => r.gainPct === 0);
  assert.deepEqual(zeros.map(r => r.key), attributes.filter(a => zeros.some(z => z.key === a.key)).map(a => a.key));
  assert.equal(gain(rank(input,'added',1000),'defenseIgnorePct'),null);
  for (const value of [0, -1, NaN, Infinity, 1_000_001]) assert.ok(rank(input,'added',value).every(row => row.gainPct === null));
  const zero = { ...input, stageAdaptabilityPenaltyPct: 135 };
  assert.ok(rank(zero,'added').every(row => row.gainPct === null));
  assert.equal(gain(rank({ ...input, stageAdaptabilityPenaltyPct: 132 },'current'), 'adaptabilityPct'), null);
});

test('raw rate trials run through combat caps, including current reductions still above the cap', () => {
  const input = loadout(30);
  Object.assign(input.sources.shared[0].stats, { critRatePct: 200, extremizationPct: 200 });
  const result = calculateLoadout(input);
  assert.equal(result.combatRates.critRate.finalRate, 1);
  assert.equal(result.combatRates.extremization.finalRate, 1);
  for (const mode of ['added', 'current']) {
    const rows = rank(input, mode);
    for (const key of ['critRatePct', 'extremizationPct']) close(gain(rows, key), 0, key);
  }
});

test('individual trials match full loadouts across shares, defense, combat rates, products and manual lowerwear', () => {
  for (const [share, condition] of [[0,'above'], [50,undefined], [100,'below']]) {
    const state = { ...sample, transcendenceSkillDamageSharePct: share,
      bossHealthCondition: { enabled: !!condition, comparison: condition ?? 'above',
        lowerwear: condition === 'above' ? 'lowerwearA' : 'lowerwearB' } };
    const evaluation = evaluateLoadout(gameData, state, true, true, .38, .06);
    const input = { ...evaluation.comparisonInput, lowerwearBonusSources: condition ? undefined : {
      lowerwearA: [{ sourceId: 'a-product', stats: { multiplicativeDamagePct: 17 } }],
      lowerwearB: [{ sourceId: 'b-product', stats: { multiplicativeCritDamagePct: 9 } }],
    }};
    if (condition) assert.equal(input.sources.lowerwearAlternativeEnabled, false);
    const before = JSON.stringify(input);
    const result = calculateLoadout(input);
    const current = result.finalDamage.finalDamage;
    for (const mode of ['current', 'added']) {
      runtime.resetCounts();
      const rows = rankAttributeBenefits(attributes, input, result, mode, 1.125);
      assert.equal(runtime.counts.calculateLoadout ?? 0, 0);
      assert.equal(runtime.counts.prepareLoadoutAttributes ?? 0, 0);
      assert.equal(runtime.counts.calculateLoadoutCombatRates, 1);
      for (const { key, gainPct } of rows) {
        if (mode === 'current' && key.startsWith('multiplicative')) continue;
        const stat = result.attributes.stats[key];
        if (mode === 'current' && stat?.cap !== undefined) continue;
        const total = result.attributes.conditionalDamage[key] ?? stat?.finalTotal;
        const amount = mode === 'added' ? 1.125 : -Math.min(1.125, total);
        const oracle = calculateLoadout({ ...input, sources: { ...input.sources,
          shared: [...input.sources.shared, { sourceId: 'oracle', stats: { [key]: amount } }] } });
        const trial = oracle.finalDamage.finalDamage;
        close(gainPct, ((mode === 'added' ? trial/current : current/trial) - 1)*100, key);
      }
    }
    assert.equal(JSON.stringify(input), before);
  }
});

test('ranking shares the current evaluation, handles strict input and never edits the loadout or history', async () => {
  // The narrow layout starts closed even when an older desktop preference was open.
  const page = await uiPage(undefined, undefined, { storage: {
    'damage-calculator.attribute-benefit.v1': JSON.stringify({ view: 'open' }),
  } });
  try {
    const { document, Event, KeyboardEvent, localStorage } = page.dom.window;
    const panel = document.querySelector('#benefit-panel');
    const input = panel.querySelector('input'), mode = panel.querySelector('select');
    const read = key => panel.querySelector('[data-benefit-key="' + key + '"] td').textContent;
    const set = text => { input.value = text; input.dispatchEvent(new Event('input')); };
    const snapshot = () => ['dab-loadout-v1','dab-baseline-v1','damage-calculator.profiles.v1'].map(k => localStorage.getItem(k));
    const before = snapshot();
    assert.ok(panel.hidden);
    assert.equal(panel.querySelectorAll('tbody tr').length, 0);
    page.runtime.resetCounts();
    const shortcut = document.querySelector('.benefit-shortcut');
    assert.equal(document.querySelectorAll('[aria-controls="benefit-panel"]').length, 1);
    assert.equal(panel.previousElementSibling, shortcut.parentElement);
    shortcut.focus();
    shortcut.click();
    assert.equal(document.activeElement, shortcut);
    assert.equal(page.runtime.counts.evaluateLoadout ?? 0, 0);
    assert.equal(panel.querySelectorAll('tbody tr').length, 18);
    assert.equal(mode.value, 'added');
    const status = () => panel.querySelector('#benefit-status').textContent;
    assert.equal(input.value, '1');
    assert.equal(status(), '當前屬性+1%後的增幅');
    assert.ok(!panel.textContent.includes('試算說明'));
    assert.equal(panel.querySelector('[data-benefit-key="multiplicativeDamagePct"]'), null);
    const expectedCritGain = points => gain(rank(base, 'added', points), 'multiplicativeCritDamagePct').toFixed(4) + '%';
    assert.equal(read('multiplicativeCritDamagePct'), expectedCritGain(1));
    input.focus();
    set('1.234');
    for (const key of ['4','-','+','%','e','E',',','２',' ','.']) {
      const event = new KeyboardEvent('keydown', {key, cancelable:true});
      input.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true, key);
    }
    for (const type of ['paste','drop']) {
      const event = new Event(type, {cancelable:true});
      Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', {value:{getData:()=> '4%'}});
      input.dispatchEvent(event);
      assert.ok(event.defaultPrevented);
    }
    input.dispatchEvent(new Event('compositionstart'));
    set('１');
    input.dispatchEvent(new Event('compositionend'));
    assert.equal(input.value, '1.234');
    for (const text of ['1.2345','-1','1e2','1%','+4',',',' 1','1..2']) {
      set(text);
      assert.equal(input.value, '1.234');
    }
    page.runtime.resetCounts();
    for (const text of ['', '.', '0', '1.', '1000.001', '1000001']) {
      set(text);
      assert.equal(status(), '請輸入 0 至 1,000 的數值');
      assert.equal(read('bossDamagePct'), '—');
    }
    assert.equal(page.runtime.counts.calculateLoadout ?? 0, 0);
    set('1000');
    assert.equal(status(), '當前屬性+1000%後的增幅');
    assert.equal(read('multiplicativeCritDamagePct'), expectedCritGain(1000));
    set('.5');
    assert.equal(status(), '當前屬性+0.5%後的增幅');
    assert.equal(read('multiplicativeCritDamagePct'), expectedCritGain(.5));
    assert.equal(document.activeElement, input);
    input.select();
    mode.focus();
    mode.value='current';
    mode.dispatchEvent(new Event('change'));
    assert.equal(status(), '當前數值相對於增加前的增幅');
    assert.equal(read('multiplicativeCritDamagePct'), '—');
    assert.equal(document.activeElement, input);
    assert.equal(input.selectionStart, input.value.length);
    assert.equal(input.selectionEnd, input.value.length);
    assert.deepEqual(snapshot(),before);
    assert.ok(document.querySelector('#undo').disabled);
    const previous = read('defenseIgnorePct');
    page.runtime.resetCounts();
    enter(page,'Boss防禦','51');
    assert.notEqual(read('defenseIgnorePct'),previous);
    assert.equal(page.runtime.counts.evaluateLoadout,1);
    const current = panel.querySelector('tbody').textContent;
    page.runtime.resetCounts();
    document.querySelector('#baseline').click();
    assert.equal(panel.querySelector('tbody').textContent,current);
    assert.equal(page.runtime.counts.calculateLoadout ?? 0,0);
    panel.querySelector('.benefit-collapse').click();
    page.runtime.resetCounts();
    enter(page,'Boss防禦','60');
    assert.equal(page.runtime.counts.calculateLoadout ?? 0,0);
    panel.querySelector('.benefit-collapse').click();
    assert.notEqual(panel.querySelector('tbody').textContent,current);
    panel.querySelector('.benefit-close').click();
    assert.ok(panel.hidden);
    assert.equal(panel.querySelectorAll('tbody tr').length, 0);
    shortcut.click();
    assert.equal(panel.querySelectorAll('tbody tr').length, 18);
    assert.equal(mode.value, 'current');
    assert.equal(input.value, '.5');
  } finally { page.close(); }
});

test('a wide workspace opens the ranking automatically and releases the table when the margin disappears', async () => {
  let left = 300;
  const page = await uiPage(sample, null, {
    matchMedia: query => ({ matches: query.includes('min-width: 1200px'), addEventListener() {}, removeEventListener() {} }),
    beforeStart(window) {
      const rect = window.HTMLElement.prototype.getBoundingClientRect;
      window.HTMLElement.prototype.getBoundingClientRect = function () {
        if (this === window.document.documentElement) return { width: 1440 };
        if (this.matches('.workbench .battle-panel')) return { left, right: 1100 };
        return rect.call(this);
      };
    },
  });
  try {
    const { window } = page.dom;
    const panel = window.document.getElementById('benefit-panel');
    assert.ok(!panel.hidden && panel.classList.contains('floating'));
    assert.equal(panel.querySelectorAll('tbody tr').length, 18);
    const previous = panel.querySelector('tbody').textContent;
    left = 100;
    window.dispatchEvent(new window.Event('resize'));
    assert.ok(panel.hidden);
    assert.equal(panel.querySelector('table'), null);
    left = 300;
    window.dispatchEvent(new window.Event('resize'));
    assert.equal(panel.querySelector('tbody').textContent, previous);
  } finally { page.close(); }
});

test('incomplete weapons still show all rows as unavailable', async () => {
  const page = await uiPage({ ...sample, values: { ...sample.values, 'Weapon.ENHC': '' } },null);
  try {
    page.dom.window.document.querySelector('.benefit-shortcut').click();
    const cells = page.dom.window.document.querySelectorAll('#benefit-panel tbody td');
    assert.equal(cells.length,18);
    assert.ok([...cells].every(cell => cell.textContent === '—'));
  } finally { page.close(); }
});
