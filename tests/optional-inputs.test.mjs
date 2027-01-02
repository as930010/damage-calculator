import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRuntime } from './loadout-evaluation-harness.mjs';
import { openInspectorSection, openStatCards, publishedData as gameData, publishedPage as uiPage, stateA, workloadActions } from './ui-update-harness.mjs';
import { upgradeCatalogState } from '../dist/frontend/legacy-catalog.js';

test('首頁共用右冰套效，改武器不重算，換裝、清除及重載型錄後更新冷卻', async t => {
  const page = await uiPage(stateA, null, {
    transformSource(file, source) {
      return file === 'calculation/equipment-effects.ts'
        ? source.replace(/(function resolveRightIceSetCounts\([^{]+\{)/, "$1\n__count('iceEffects');")
        : source;
    },
  });
  t.after(() => page.close());
  const { runtime } = page;
  openStatCards(page, 'stat:cooldownReductionPct');
  assert.equal(runtime.counts.iceEffects, 1);
  await workloadActions.equipment(page);
  assert.equal(runtime.counts.iceEffects, 1);
  page.dom.window.document.querySelector('#right-ice-set-selectors .picker-clear').click();
  assert.equal(runtime.counts.iceEffects, 2);

  const { createRightIceReader, rightIceCooldown } = await runtime.load('frontend/right-ice-cooldown.ts');
  const { resetCatalogIdentity } = await runtime.load('frontend/catalog-identity.ts');
  const data = structuredClone(gameData);
  const read = createRightIceReader(data);
  const values = upgradeCatalogState(structuredClone(stateA)).values;
  const [first, second] = data.rightIceSets.selectionFields;
  const original = read(values);
  values[first] = values[second];
  assert.throws(() => read(values).resolved, /不可重複/);
  values[first] = '';
  assert.equal(read(values).gear, original.gear);
  values['Right.Ice.Arm'] = 'right-ice-67c0ec54a812';
  const changed = read(values);
  assert.notEqual(changed.gear, original.gear);
  assert.equal(changed.cooldown.total, rightIceCooldown(data, values));
  const arm = data.catalogs['equipment/right-ice.json'].items.find(item => item.id === values['Right.Ice.Arm']);
  arm.cooldownReductionPct += 1;
  resetCatalogIdentity(data);
  assert.equal(read(values).cooldown.total, changed.cooldown.total + 1);
});

test('屬性卡依閱讀順序排列，冷卻減少可在武器待補時獨立比較', async () => {
  const baseline = upgradeCatalogState(structuredClone(stateA));
  const state = structuredClone(baseline);
  state.values['Right.Ice.Arm'] = 'right-ice-67c0ec54a812';
  Object.assign(state.values, {
    'Resonance.CooldownReduction.Points': 100,
    'MasterBeast.Head.CustomAttribute': '所有技能冷卻', 'MasterBeast.Head.CustomValue': '5',
    'SpiritRecord.Class.1': 'CS', 'SpiritRecord.Class.4': 'DN',
  });
  delete state.values['Weapon.ENHC'];
  const page = await uiPage(state, baseline);
  try {
    const { document } = page.dom.window;
    const [before, current, gain] = document.querySelectorAll('#equipment-damage-summary strong');
    assert.notEqual(before.textContent, '—');
    assert.equal(current.textContent, '—');
    assert.equal(gain.textContent, '—');
    document.querySelector('#score-toggle').click();
    assert.match(document.querySelector('#score-details').textContent, /請先完成/);
    assert.equal(document.querySelector('#score-details tbody td:nth-child(3)').textContent, '—');
    assert.equal(document.querySelector('#score-details tbody td:last-child').textContent, '—');
    assert.equal(document.querySelector('#score-details tbody tr:last-child td:last-child').textContent, '—');
    const cards = [...document.querySelectorAll('#results .stat')];
    assert.deepEqual(cards.map(card => card.querySelector('summary span, p').textContent), [
      '攻擊力', '攻擊力等級', '攻擊力%', '強烈技傷%', '超越技傷%', '所有技能傷害%',
      '致命傷害%', 'Boss傷害%', '無視防禦%', '兩極化%', '流血%', '技能類攻%',
      '強者（Boss 體力 > 50%）', '排熱（Boss 體力 ≤ 50%）', '100%血殺%',
      '適應力%', '超適應力%', '乘算效果', '重置冷卻%', '冷卻減少%', '實戰致命一擊機率', '實戰極大化',
    ]);
    assert.equal(document.querySelectorAll('#results .stat-source-row').length, 0);
    openStatCards(page, 'stat:cooldownReductionPct');
    assert.equal(cards[5].querySelector('.stat-source-row'), null);
    openStatCards(page, cards[5].dataset.disclosureKey);
    const skillDamageLabels = [...cards[5].querySelectorAll('.stat-source-row > span')].map(node => node.textContent);
    assert.deepEqual(skillDamageLabels.filter(label => label.startsWith('賦靈錄')), ['賦靈錄', '賦靈錄加成：2支線']);
    assert.match(cards[17].textContent, /待補輸入/);
    assert.equal(cards[19].querySelector('summary strong').textContent, '35%');
    assert.deepEqual([...cards[19].querySelectorAll('summary small')].map(node => node.textContent), ['超出上限 6%', '+26%']);
    assert.equal(cards[19].querySelector('.cap-overflow').getAttribute('role'), 'status');
    assert.match(cards[19].textContent, /日冕．灼耀花仙（支援）/);
    assert.match(cards[19].textContent, /紫霄花郎（手臂）/);
    assert.match(cards[19].textContent, /來源合計 41%，適用上限後為 35%/);
    assert.match(cards[19].textContent, /基準 9% → 目前 35%，差異 \+26%/);
    assert.deepEqual([...cards[19].querySelectorAll('.stat-source-row')].slice(2).map(row => row.textContent), [
      '共鳴：冷卻減少+20%', '聖獸頭飾精靈石：所有技能冷卻+5%', '賦靈錄+2%', '賦靈錄加成：納斯德研究+4%',
    ]);
  } finally { page.close(); }
});

test('冷卻減少比較為基準和目前配置各自套用 35% 上限', async () => {
  const baseline = upgradeCatalogState(structuredClone(stateA));
  Object.assign(baseline.values, {
    'Right.Ice.Arm': 'right-ice-67c0ec54a812', 'Resonance.CooldownReduction.Points': 100,
    'MasterBeast.Head.CustomAttribute': '所有技能冷卻', 'MasterBeast.Head.CustomValue': '5',
  });
  const current = structuredClone(baseline);
  current.values['Resonance.CooldownReduction.Points'] = 65;
  const page = await uiPage(current, baseline);
  try {
    openStatCards(page, 'stat:cooldownReductionPct');
    const card = page.dom.window.document.querySelector('[data-disclosure-key="stat:cooldownReductionPct"]');
    assert.equal(card.querySelector('summary strong').textContent, '32%');
    assert.equal(card.querySelector('.cap-overflow'), null);
    assert.equal(card.querySelector('.negative').textContent, '−3%');
    assert.match(card.textContent, /基準 35% → 目前 32%，差異 −3%/);
  } finally { page.close(); }
});

const rowsField = 'Left.Armor.Gloves.Circuit.Rows';
const upperAttribute = 'Left.Armor.Upper.Circuit.Attribute';
const upperValue = 'Left.Armor.Upper.Circuit.Value';
const boards = [
  { slot: 'upper', gear: 'inner-upper', attribute: 'Left.Armor.Upper.Circuit.Attribute', value: 'Left.Armor.Upper.Circuit.Value', max: 4 },
  { slot: 'lowerwear', gear: 'inner-lowerwear', attribute: 'Left.Armor.Bottom.Circuit.Attribute', value: 'Left.Armor.Bottom.Circuit.Value', max: 5 },
  { slot: 'lowerwearAlternative', gear: 'inner-lowerwearAlternative', attribute: 'Left.Armor.SwitchBottom.Circuit.Attribute', value: 'Left.Armor.SwitchBottom.Circuit.Value', max: 5 },
  { slot: 'gloves', gear: 'inner-gloves', attribute: 'Left.Armor.Gloves.Circuit.Attribute', value: 'Left.Armor.Gloves.Circuit.Value', max: 3 },
  { slot: 'shoes', gear: 'inner-shoes', attribute: 'Left.Armor.Shoes.Circuit.Attribute', value: 'Left.Armor.Shoes.Circuit.Value', max: 2 },
];
const rows = page => JSON.parse(page.readState().values[rowsField]);
const openGloves = page => openBoard(page, boards[3]);
function openBoard(page, board) {
  const doc = page.dom.window.document;
  doc.querySelector(`.gear-slot[data-slot-id="${board.gear}"]`).click();
  openInspectorSection(doc, '電路板');
}
const controls = page => [...page.dom.window.document.querySelectorAll('.circuit-board-row input[type="number"]')];
function input(page, control, value) {
  control.value = value;
  control.dispatchEvent(new page.dom.window.Event('input', { bubbles: true }));
}
function select(page, label, value) {
  const control = page.dom.window.document.querySelector(`input[aria-label="${label}"]`);
  control.dispatchEvent(new page.dom.window.Event('focus'));
  const list = page.dom.window.document.getElementById(control.getAttribute('aria-controls'));
  const option = [...list.querySelectorAll('[role="option"]')].find(node => node.querySelector('span')?.textContent === value);
  assert.ok(option, value); option.click();
}

test('cooldown reset adds upper circuit rows and the blue set without contributing damage', async () => {
  const runtime = await createRuntime();
  const { projectAttributes, evaluateLoadout } = await runtime.load('frontend/projection.ts');
  const { finalDamageInputs } = await runtime.load('calculation/loadout-engine.ts');
  const dataWithoutBlueReset = structuredClone(gameData);
  delete dataWithoutBlueReset.colorSetEffects.options.find(option => option.name === '藍').stats.cooldownResetPct;
  const withoutResetStatistic = result => {
    const damage = structuredClone(result);
    delete damage.attributes.stats.cooldownResetPct;
    for (const { result: variant } of damage.lowerwearConfigurations ?? []) delete variant.attributes.stats.cooldownResetPct;
    return damage;
  };
  const rowField = upperAttribute.replace(/\.Attribute$/, '.Rows');
  const scenarios = [
    { color: '', expectedSet: 0, rows: [0.12] },
    { color: '紅', expectedSet: 0, rows: [0.12] },
    { color: '綠', expectedSet: 0, rows: [] },
    { color: '藍', expectedSet: 8, rows: [] },
    { color: '藍', expectedSet: 8, rows: [0.05, 0.07] },
  ];
  for (const { color, expectedSet, rows: resetRows } of scenarios) {
    const state = structuredClone(stateA);
    delete state.values[rowField];
    state.values['Left.Armor.SetColor'] = color;
    state.values[upperAttribute] = resetRows.length ? '重置機率%' : '無關傷害';
    state.values[upperValue] = resetRows[0] ?? 0;
    const reference = structuredClone(state);
    reference.values[upperAttribute] = '無關傷害';
    reference.values[upperValue] = 0;
    if (resetRows.length > 1) {
      const board = resetRows.map(percentageValue => ({ attribute: '重置機率%', percentageValue }));
      const unrelated = { attribute: '無關傷害', percentageValue: 0 };
      const boss = { attribute: 'Boss傷害%', percentageValue: 0.06 };
      state.values[rowField] = JSON.stringify([...board, boss]);
      reference.values[rowField] = JSON.stringify([...board.map(() => unrelated), boss]);
    }
    const result = projectAttributes(gameData, state).stats.cooldownResetPct;
    assert.equal(result.finalTotal, (resetRows.length ? 12 : 0) + expectedSet);
    assert.deepEqual(Array.from(result.sharedSources, ({ sourceId }) => sourceId), [
      ...resetRows.map((_, i) => resetRows.length > 1 ? 'circuit-board:upper:' + (i + 1) : 'circuit-board:upper'),
      ...(expectedSet ? ['color-set:藍'] : []),
    ]);
    // Keep the blue set's damage multiplier in both evaluations and remove only its reset chance.
    const current = evaluateLoadout(gameData, state, true, true);
    const withoutReset = evaluateLoadout(dataWithoutBlueReset, reference, true, true);
    assert.ok(current.damage && withoutReset.damage, 'test loadouts have valid damage results');
    assert.equal(withoutReset.damage.result.attributes.stats.cooldownResetPct.finalTotal, 0);
    assert.deepEqual(finalDamageInputs(current.comparisonInput, current.damage.result),
      finalDamageInputs(withoutReset.comparisonInput, withoutReset.damage.result));
    assert.deepEqual(withoutResetStatistic(current.damage.result), withoutResetStatistic(withoutReset.damage.result));
  }
});

test('等價評分只替換藍套與上衣重置，與實際換裝後的傷害一致', async () => {
  const runtime = await createRuntime();
  const { projectDamage } = await runtime.load('frontend/projection.ts');
  const { equivalentLoadoutScore } = await runtime.load('calculation/equivalent-score.ts');
  const rowField = upperAttribute.replace(/\.Attribute$/, '.Rows');
  const data = structuredClone(gameData);
  const resultFor = (color, rows) => {
    const state = structuredClone(stateA);
    state.values['Left.Armor.SetColor'] = color;
    state.values[rowField] = JSON.stringify(rows.map(([attribute, percentageValue]) => ({ attribute, percentageValue })));
    return projectDamage(data, state).result;
  };
  for (const color of ['藍', '紅', '綠', '']) {
    for (const rows of [
      [['流血%', 0.15]],
      [['重置機率%', 0.15]],
      [['流血%', 0.09], ['重置機率%', 0.06]],
      [['重置機率%', 0.05], ['重置機率%', 0.07], ['Boss傷害%', 0.03]],
      [['無關傷害', 0.18]],
    ]) {
      const actual = resultFor(color, rows);
      const replacement = rows.map(([key, value]) => [key === '重置機率%' ? '流血%' : key, value]);
      const reference = resultFor(color === '藍' ? '紅' : color, replacement);
      const original = actual.finalDamage.finalDamage;
      const { score, resetPct, damage } = equivalentLoadoutScore(actual, data.colorSetEffects);
      assert.ok(Math.abs(score - reference.finalDamage.finalDamage) < 1e-6, JSON.stringify({color, rows}));
      assert.equal(resetPct, actual.attributes.stats.cooldownResetPct.finalTotal);
      assert.equal(damage, original);
      assert.equal(actual.finalDamage.finalDamage, original);
    }
  }
  // 套裝數值維護後也應依資料換算。其他來源的重置不應計入上衣流血。
  data.colorSetEffects.options.find(option => option.name === '紅').stats.multiplicativeDamagePct = 25;
  const board = [['流血%', 0.09]];
  const blue = resultFor('藍', board);
  blue.attributes.stats.cooldownResetPct.sharedSources.push({ sourceId: 'circuit-board:lowerwear:1', valuePct: 5 });
  const changed = equivalentLoadoutScore(blue, data.colorSetEffects);
  assert.equal(changed.redPct, 25);
  assert.ok(Math.abs(changed.score - resultFor('紅', board).finalDamage.finalDamage) < 1e-6);
});

test('計算結果驗算忽略上次的展開狀態，保留其他偏好和查看傷害明細捷徑', async () => {
  const page = await uiPage(stateA, stateA, { storage: {
    'damage-calculator.disclosures.v1': JSON.stringify({ 'calculation-inspection': true, 'weapon-magic-stone': true }),
  } });
  try {
    const { document } = page.dom.window;
    const inspection = document.querySelector('#damage-detail-heading');
    assert.equal(inspection.open, false);
    assert.equal(inspection.querySelector('#calculation-comparison table'), null);
    assert.ok(document.querySelector('.weapon-magic-stone-panel').open);
    document.querySelector('a[href="#damage-detail-heading"]').click();
    assert.ok(inspection.open);
  } finally { page.close(); }
});

test('主列比較等價評分，展開才顯示原配置傷害、實際重置與換算明細', async () => {
  const page = await uiPage();
  try {
    const { document, Event } = page.dom.window;
    const scores = () => [...document.querySelectorAll('#equipment-damage-summary strong')].map(node => node.textContent);
    const toggle = document.querySelector('#score-toggle');
    const details = document.getElementById(toggle.getAttribute('aria-controls'));
    const values = () => [...details.querySelectorAll('td')].map(node => node.textContent);
    const theory = () => document.querySelector('.final-damage strong').textContent;
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.ok(details.hidden);
    const [before, current] = document.querySelectorAll('#equipment-damage-summary strong');
    const original = current.textContent;
    assert.equal(original, before.textContent);
    assert.deepEqual(scores(), [original, original, '0.00%']);
    const global = document.querySelector('#global-source-settings');
    global.open = true;
    global.dispatchEvent(new Event('toggle'));
    select(page, '百億/內布隆套效', '藍');
    assert.deepEqual(scores(), [original, original, '0.00%']);
    assert.notEqual(theory(), original);
    assert.equal(details.childElementCount, 0);
    page.runtime.resetCounts();
    toggle.click();
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(details.hidden, false);
    assert.equal(toggle.querySelector('.score-toggle-label').textContent, '查看明細');
    assert.deepEqual(values(), [original, theory(), '-6.67%', '0.00%', '8.00%', '8%']);
    assert.equal(details.querySelector('td.gain-positive').textContent, '8%');
    assert.equal(details.querySelector('td.gain-negative').textContent, '-6.67%');
    assert.match(details.textContent, /新配置已套用 1 項換算/);
    assert.match(details.textContent, /藍套和紅套的配裝評分相同/);
    assert.match(details.textContent, /評分會補償選擇 重置機率 時的機會成本/);
    assert.match(details.textContent, /計算結果驗算、傷害屬性等效比較、屬性效益排行等功能照原本的傷害值計算，不受影響。/);
    assert.equal(page.runtime.counts.evaluateLoadout ?? 0, 0);
    details.focus();
    details.dispatchEvent(new page.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.ok(details.hidden);
    assert.equal(document.activeElement, toggle);
    openBoard(page, boards[0]);
    select(page, '電路板項目 1', '重置機率%');
    input(page, controls(page)[0], '15');
    assert.deepEqual(scores(), [original, original, '0.00%']);
    const damage = theory();
    assert.notEqual(damage, original);
    toggle.click();
    const change = ((Number(damage.replaceAll(',', '')) / Number(original.replaceAll(',', '')) - 1) * 100).toFixed(2) + '%';
    assert.deepEqual(values(), [original, damage, change, '0.00%', '23.00%', '23%']);
    assert.match(details.textContent, /新配置已套用 2 項換算/);
    assert.match(details.textContent, /15% 重置機率，評分時視為 15% 流血/);
    toggle.click();
    assert.ok(details.hidden);
    input(page, controls(page)[0], '12');
    assert.equal(document.querySelector('.final-damage strong').textContent, damage);
    assert.notEqual(scores()[1], original);
    assert.match(scores()[2], /^-/);
    toggle.click();
    assert.deepEqual(values(), [original, damage, change, '0.00%', '20.00%', '20%']);
    assert.match(details.textContent, /12% 重置機率，評分時視為 12% 流血/);
    controls(page)[0].focus();
    controls(page)[0].dispatchEvent(new Event('pointerdown', { bubbles: true }));
    assert.equal(details.hidden, false);
    input(page, controls(page)[0], '15');
    assert.deepEqual(values(), [original, damage, change, '0.00%', '23.00%', '23%']);
    document.querySelector('#restore-baseline').click();
    assert.deepEqual(scores(), [original, original, '0.00%']);
    assert.equal(document.querySelector('.final-damage strong').textContent, original);
    assert.match(details.textContent, /未套用換算/);
    assert.deepEqual(values(), [original, original, '0.00%', '0.00%', '0.00%', '0%']);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    assert.equal(details.hidden, false);
    toggle.click();
    assert.ok(details.hidden);
  } finally { page.close(); }
});

test('藍套與上衣重置只換算評分，驗算、屬性等效與效益排行使用原配裝', async () => {
  const state = structuredClone(stateA);
  state.values['Left.Armor.SetColor'] = '藍';
  state.values[upperAttribute] = '重置機率%';
  state.values[upperValue] = 0.159;
  const baseline = structuredClone(state);
  baseline.values[upperAttribute] = '流血%';
  const page = await uiPage(state, baseline);
  try {
    const { document, Event } = page.dom.window;
    const { evaluateLoadout } = await page.runtime.load('frontend/projection.ts');
    const { comparisonInput, damage } = evaluateLoadout(gameData, state, false, true);
    const fmt = value => value.toLocaleString('zh-TW', { maximumFractionDigits: 3 });
    const raw = fmt(damage.result.finalDamage.finalDamage);
    const reference = fmt(evaluateLoadout(gameData, baseline).damage.result.finalDamage.finalDamage);
    const [before, after, gain] = document.querySelectorAll('#equipment-damage-summary strong');
    assert.equal(before.textContent, after.textContent);
    assert.equal(gain.textContent, '0.00%');
    assert.notEqual(after.textContent, raw);
    document.querySelector('#score-toggle').click();
    const panel = document.querySelector('#score-details');
    assert.match(panel.textContent, /15\.9% 重置機率，評分時視為 15\.9% 流血/);
    assert.deepEqual([...panel.querySelector('table').rows[2].cells].slice(1).map(cell => cell.textContent),
      ['8.00%', '23.90%', '15.9%']);
    assert.equal(panel.querySelector('table').rows[1].cells[3].className, 'gain-negative');
    const open = selector => {
      const element = document.querySelector(selector);
      element.open = true;
      element.dispatchEvent(new Event('toggle'));
    };
    open('.calculation-inspection-panel');
    const row = [...document.querySelectorAll('[data-disclosure-key="comparison-all-values"] tbody tr')]
      .find(tr => tr.cells[0].textContent === '最終傷害');
    assert.equal(row.cells[1].textContent, reference);
    assert.equal(row.cells[2].textContent, raw);
    assert.equal(document.querySelector('#damage-result strong').textContent, raw);
    open('.attribute-equivalence-panel');
    document.querySelector('button[aria-controls="attribute-equivalence-combined"]').click();
    assert.equal(document.querySelector('[data-combined-result="base"]').textContent, raw);
    assert.equal(document.querySelector('[data-combined-result="simulated"]').textContent, raw);
    document.querySelector('.benefit-shortcut').click();
    const { rankAttributeBenefits, benefitAttributes } = await page.runtime.load('calculation/attribute-benefit.ts');
    const expected = rankAttributeBenefits(benefitAttributes(gameData.attributes.attributes), comparisonInput, damage.result, 'added', 1);
    const bleed = expected.find(item => item.key === 'bleedDamagePct');
    assert.equal(document.querySelector('[data-benefit-key="bleedDamagePct"] td').textContent, bleed.gainPct.toFixed(4) + '%');
  } finally { page.close(); }
});

test('重置增幅直接比較百分點，基準 23.9% 變為 8% 顯示 -15.9%', async () => {
  const baseline = structuredClone(stateA);
  baseline.values['Left.Armor.SetColor'] = '藍';
  baseline.values[upperAttribute] = '重置機率%';
  baseline.values[upperValue] = 0.159;
  const state = structuredClone(baseline);
  state.values[upperAttribute] = '流血%';
  const page = await uiPage(state, baseline);
  try {
    const { document } = page.dom.window;
    document.querySelector('#score-toggle').click();
    const row = document.querySelector('#score-details table').rows[2];
    assert.deepEqual([...row.cells].slice(1).map(cell => cell.textContent), ['23.90%', '8.00%', '-15.9%']);
    assert.equal(row.cells[3].className, 'gain-negative');
    document.querySelector('#restore-baseline').click();
    assert.equal(row.cells[3].textContent, '0%');
    assert.equal(row.cells[3].className, '');
  } finally { page.close(); }
});

test('只有基準配置需要換算時，明細標示正確來源，還原後合併相同說明', async () => {
  const baseline = structuredClone(stateA);
  baseline.values['Left.Armor.SetColor'] = '藍';
  baseline.values[upperAttribute] = '重置機率%';
  const page = await uiPage(stateA, baseline);
  try {
    const { document } = page.dom.window;
    document.querySelector('#score-toggle').click();
    const panel = document.querySelector('#score-details');
    const table = panel.querySelector('table');
    assert.match(panel.textContent, /基準配置已套用 2 項換算/);
    assert.doesNotMatch(panel.textContent, /新配置已套用/);
    assert.equal(document.querySelector('.equipment-damage-gain strong').textContent, '0.00%');
    assert.deepEqual([...table.rows[2].querySelectorAll('td')].map(cell => cell.textContent), ['23.00%', '0.00%', '-23%']);
    assert.equal(table.rows[1].cells[3].className, 'gain-positive');
    document.querySelector('#restore-baseline').click();
    assert.equal(panel.querySelector('table'), table);
    assert.match(panel.textContent, /兩套配置均已套用 2 項換算/);
    assert.equal(panel.querySelectorAll('li').length, 2);
    assert.equal(table.rows[2].cells[2].textContent, '23.00%');
  } finally { page.close(); }
});

test('未設基準時，藍套與單列上衣重置評分沿用破防更新結果', async () => {
  const state = structuredClone(stateA);
  state.values['Left.Armor.SetColor'] = '藍';
  state.values[upperAttribute] = '重置機率%';
  const page = await uiPage(state, null, {
    storage: { 'damage-calculator.disclosures.v1': JSON.stringify({ 'battle-defense-context': true }) },
  });
  try {
    const { document } = page.dom.window;
    const [before, current, gain] = document.querySelectorAll('#equipment-damage-summary strong');
    document.querySelector('#score-toggle').click();
    const details = document.querySelector('#score-details');
    assert.equal(details.querySelectorAll('td:not([hidden])').length, 2);
    assert.equal(details.querySelector('tbody tr:last-child td:nth-child(3)').textContent, '23.00%');
    const { projectDamage } = await page.runtime.load('frontend/projection.ts');
    const fmt = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 3 });
    const reference = rate => fmt.format(projectDamage(gameData, stateA, rate).result.finalDamage.finalDamage);
    assert.equal(before.textContent, '—');
    assert.equal(gain.textContent, '—');
    assert.equal(current.textContent, reference(0));
    const expected = reference(0.2);
    page.runtime.resetCounts();
    input(page, document.querySelector('[data-defense-manual]'), '20');
    assert.equal(current.textContent, expected);
    assert.equal(details.querySelector('td:nth-child(3)').textContent, document.querySelector('.final-damage strong').textContent);
    assert.notEqual(details.querySelector('td:nth-child(3)').textContent, expected);
    assert.equal(page.runtime.counts.resolveLoadoutSources ?? 0, 0);
  } finally { page.close(); }
});

test('upper circuit reset chance can be edited and survives export, import and reload', async () => {
  const page = await uiPage(); let reload;
  try {
    const { document } = page.dom.window;
    openBoard(page, boards[0]);
    select(page, '電路板項目 1', '無關傷害');
    const result = document.querySelector('#damage-result').innerHTML;
    select(page, '電路板項目 1', '重置機率%');
    assert.equal(controls(page)[0].disabled, false);
    input(page, controls(page)[0], '12');
    assert.equal(controls(page)[0].value, '12');
    openStatCards(page, 'stat:cooldownResetPct');
    const resetTotal = () => document.querySelector('#results [data-disclosure-key="stat:cooldownResetPct"]');
    assert.equal(resetTotal().nextElementSibling.dataset.disclosureKey, 'stat:cooldownReductionPct');
    assert.equal(resetTotal().querySelector('summary span').textContent, '重置冷卻%');
    assert.equal(resetTotal().querySelector('summary strong').textContent, '12%');
    assert.equal(document.querySelector('#damage-result').innerHTML, result);
    const allRows = () => [...document.querySelectorAll('#calculation-comparison [data-disclosure-key="comparison-all-values"] tbody tr')];
    const comparisonRow = () => allRows().find(row => row.querySelector('th').textContent === '重置冷卻%');
    const inspection = document.querySelector('.calculation-inspection-panel');
    const showInspection = open => {
      inspection.open = open;
      inspection.dispatchEvent(new page.dom.window.Event('toggle'));
    };
    assert.equal(allRows().length, 0);
    showInspection(true);
    assert.ok(comparisonRow());
    assert.equal(comparisonRow().nextElementSibling.querySelector('th').textContent, '乘算效果');
    assert.deepEqual([...comparisonRow().querySelectorAll('td')].map(cell => cell.textContent), ['0', '12', '+12']);
    document.querySelector('#global-source-settings').open = true;
    document.querySelector('#global-source-settings').dispatchEvent(new page.dom.window.Event('toggle'));
    select(page, '百億/內布隆套效', '藍');
    assert.equal(resetTotal().querySelector('summary strong').textContent, '20%');
    assert.deepEqual([...comparisonRow().querySelectorAll('td')].map(cell => cell.textContent), ['0', '20', '+20']);
    showInspection(false);
    assert.equal(allRows().length, 0);
    input(page, controls(page)[0], '11');
    assert.equal(allRows().length, 0);
    showInspection(true);
    assert.deepEqual([...comparisonRow().querySelectorAll('td')].map(cell => cell.textContent), ['0', '19', '+19']);
    input(page, controls(page)[0], '12');
    assert.deepEqual([...resetTotal().querySelectorAll('.stat-source-row strong')].map(value => value.textContent), ['12%', '8%']);
    assert.doesNotMatch(document.body.textContent, /尚未有屬性對應/);
    const exported = await page.exportJson();
    await page.importJson(JSON.stringify(exported));
    reload = await uiPage(page.readState());
    openBoard(reload, boards[0]);
    assert.equal(reload.dom.window.document.querySelector('input[aria-label="電路板項目 1"]').value, '重置機率%');
    assert.equal(controls(reload)[0].value, '12');
    assert.equal(controls(reload)[0].disabled, false);
    assert.equal(reload.dom.window.document.querySelector('#results [data-disclosure-key="stat:cooldownResetPct"] summary strong').textContent, '20%');
    assert.doesNotMatch(reload.dom.window.document.body.textContent, /尚未有屬性對應/);
  } finally { page.close(); reload?.close(); }
});

test('all unrelated-damage fields normalize empty/invalid values while valid saved choices survive', async () => {
  const runtime = await createRuntime();
  const { createCatalogIndex } = await runtime.load('frontend/catalog-index.ts');
  const { normalizeOptionalEffectValues } = await runtime.load('frontend/state.ts');
  const { FIELD_ID_TO_CODE } = await runtime.load('frontend/field-ids.ts');
  const index = createCatalogIndex(gameData);
  const {equipmentProgressChoiceFields}=await runtime.load('frontend/equipment-progress.ts');
  const progressChoices=equipmentProgressChoiceFields(index);
  // Weapon transformation choices and their zero rolls have their own normalizer and UI tests.
  const weaponChoices = new Set(gameData.transformations.slots.map(slot => slot.choiceField));
  const fields = Object.keys(FIELD_ID_TO_CODE).filter(fieldId =>
    !weaponChoices.has(fieldId) && index.resolveFieldChoices(fieldId, {})?.includes('無關傷害'));
  for (const invalid of [undefined, null, '', 'not-a-valid-option']) {
    const values = Object.fromEntries(fields.map(fieldId => [fieldId, invalid]));
    normalizeOptionalEffectValues(values, index);
    for (const fieldId of fields) assert.equal(values[fieldId], (fieldId.startsWith('MasterBeast.') || progressChoices.has(fieldId)) ? undefined : '無關傷害', fieldId);
    assert.equal(normalizeOptionalEffectValues(values, index), false, 'normalization is stable');
  }
  for (const fieldId of fields) {
    const choices = gameData.circuits.inputs.find(circuit => circuit.attributeField === fieldId)?.attributeOptions
      ?? index.resolveFieldChoices(fieldId, {});
    const choice = choices.find(value => value !== '無關傷害');
    if (choice === undefined) continue;
    const values = { [fieldId]: choice };
    normalizeOptionalEffectValues(values, index);
    assert.equal(values[fieldId], choice, fieldId);
  }
  const invalidCircuit = { [upperAttribute]: '物攻', [upperValue]: 0.11 };
  normalizeOptionalEffectValues(invalidCircuit, index);
  assert.equal(invalidCircuit[upperAttribute], '無關傷害'); assert.equal(invalidCircuit[upperValue], 0);
});

test('unrelated-damage X resets paired inputs to disabled zero and survives import/history/reload', async () => {
  const state = structuredClone(stateA);
  state.values[upperAttribute] = 'Boss傷害%'; state.values[upperValue] = 0.11;
  const page = await uiPage(state);
  let reload;
  try {
    const open = () => openBoard(page, boards[0]);
    open();
    const attribute = page.dom.window.document.querySelector('input[aria-label="電路板項目 1"]');
    attribute.closest('.picker').querySelector('.picker-clear').click();
    assert.equal(page.readState().values[upperAttribute], '無關傷害');
    assert.equal(page.readState().values[upperValue], 0);
    let value = controls(page)[0];
    assert.equal(value.disabled, true); assert.equal(value.value, '0');
    await workloadActions.undo(page); open();
    assert.equal(page.readState().values[upperValue], 0.11);
    await workloadActions.redo(page); open();
    assert.equal(page.readState().values[upperValue], 0);
    const exported = await page.exportJson(); await page.importJson(JSON.stringify(exported)); open();
    assert.equal(page.readState().values[upperAttribute], '無關傷害');
    reload = await uiPage(page.readState());
    openBoard(reload, boards[0]);
    value = controls(reload)[0];
    assert.equal(value.value, '0'); assert.equal(value.disabled, true);
    select(page, '電路板項目 1', 'Boss傷害%');
    value = controls(page)[0];
    assert.equal(value.disabled, false); assert.equal(value.value, '0');
    input(page, value, '19'); assert.equal(value.value, '18');
    input(page, value, '-1'); assert.equal(value.value, '0');
    input(page, value, ''); assert.equal(page.readState().values[upperValue], 0);
  } finally { page.close(); reload?.close(); }
});

test('glove circuit edits retain the last field, update peers, preserve focus and restore with history', async () => {
  const state = structuredClone(stateA);
  state.values[rowsField] = JSON.stringify([{ attribute: 'Boss傷害%', percentageValue: 0.11 }, { attribute: '單技傷%', percentageValue: 0.02 }]);
  const page = await uiPage(state);
  try {
    openGloves(page); const [a, b] = controls(page); b.focus(); input(page, b, '12.4');
    assert.deepEqual(rows(page).map(row => row.percentageValue), [0.056, 0.124]);
    assert.equal(a.value, '5.6'); assert.equal(b.value, '12.4');
    assert.equal(page.dom.window.document.activeElement, b);
    input(page, a, '18');
    assert.deepEqual(rows(page).map(row => row.percentageValue), [0.18, 0]);
    assert.equal(b.value, '0');
    await workloadActions.undo(page); openGloves(page);
    assert.deepEqual(controls(page).map(control => control.value), ['5.6', '12.4']);
    await workloadActions.redo(page); openGloves(page);
    assert.deepEqual(controls(page).map(control => control.value), ['18', '0']);
    input(page, controls(page)[0], ''); assert.equal(rows(page)[0].percentageValue, 0);
    select(page, '電路板項目 1', '無關傷害');
    assert.equal(controls(page)[0].disabled, true); assert.equal(controls(page)[0].value, '0');
    select(page, '電路板項目 1', 'Boss傷害%');
    assert.equal(controls(page)[0].disabled, false); assert.equal(controls(page)[0].value, '0');
  } finally { page.close(); }
});

test('circuit row budget removes floating point residue from 18% minus 17%', async () => {
  const state = structuredClone(stateA);
  state.values[rowsField] = JSON.stringify([
    { attribute: 'Boss傷害%', percentageValue: 0.18 },
    { attribute: '單技傷%', percentageValue: 0 },
  ]);
  const page = await uiPage(state);
  try {
    openGloves(page);
    const [a, b] = controls(page);
    input(page, b, '17');
    assert.deepEqual(rows(page).map(row => row.percentageValue), [0.01, 0.17]);
    assert.equal(a.value, '1');
    assert.equal(b.value, '17');
  } finally { page.close(); }
});

test('all circuit boards support bounded rows and retain them across compact export, import and reload', async () => {
  const state = structuredClone(stateA);
  state.lowerwearAlternativeEnabled = true;
  const page = await uiPage(state); let reload;
  try {
    for (const board of boards) {
      openBoard(page, board);
      const rowField = board.attribute.replace(/\.Attribute$/, '.Rows');
      assert.equal(JSON.parse(page.readState().values[rowField]).length, 1, board.slot);
      const add = page.dom.window.document.querySelector('.circuit-board-add');
      while (JSON.parse(page.readState().values[rowField]).length < board.max) add.click();
      assert.equal(JSON.parse(page.readState().values[rowField]).length, board.max, board.slot);
      assert.equal(add.disabled, true, board.slot);
      const styles = page.dom.window.document.createElement('style');
      styles.textContent = await readFile(new URL('../frontend/equipment-workspace.css', import.meta.url), 'utf8');
      page.dom.window.document.head.append(styles);
      assert.equal(page.dom.window.getComputedStyle(add).opacity, '0.58', `${board.slot} add button visibly disabled`);
      assert.equal(page.dom.window.getComputedStyle(add).cursor, 'not-allowed', `${board.slot} add button cursor`);
      add.click();
      assert.equal(JSON.parse(page.readState().values[rowField]).length, board.max, `${board.slot} disabled add has no effect`);
      page.dom.window.document.querySelector('.circuit-board-remove:not([disabled])').click();
      assert.equal(JSON.parse(page.readState().values[rowField]).length, board.max - 1, board.slot);
      assert.equal(page.dom.window.document.querySelector('.circuit-board-add').disabled, false, board.slot);
      while (JSON.parse(page.readState().values[rowField]).length > 1) {
        page.dom.window.document.querySelector('.circuit-board-remove:not([disabled])').click();
      }
      assert.equal(page.dom.window.document.querySelector('.circuit-board-remove').disabled, true, board.slot);
      page.dom.window.document.querySelector('.circuit-board-add').click();
      assert.equal(JSON.parse(page.readState().values[rowField]).length, 2, board.slot);
    }

    for (const board of boards) {
      const rowField = board.attribute.replace(/\.Attribute$/, '.Rows');
      const savedRows = page.readState().values[rowField];
      const exported = await page.exportJson();
      const { decodeSingle } = await page.runtime.load('frontend/loadout-archive.ts');
      assert.equal(decodeSingle(exported).values[rowField], savedRows, `${board.slot} rows exported`);
      await page.importJson(JSON.stringify(exported));
      assert.equal(page.readState().values[rowField], savedRows, `${board.slot} rows imported`);
    }
    reload = await uiPage(page.readState());
    for (const board of boards) {
      const rowField = board.attribute.replace(/\.Attribute$/, '.Rows');
      assert.equal(reload.readState().values[rowField], page.readState().values[rowField], `${board.slot} rows reloaded`);
    }
  } finally { page.close(); reload?.close(); }
});

test('lowerwear can combine stronger and heat rows while alternate toggle keeps cross-set exclusion', async () => {
  const state = structuredClone(stateA);
  state.lowerwearAlternativeEnabled = false;
  const page = await uiPage(state);
  try {
    openBoard(page, boards[1]);
    select(page, '電路板項目 1', '強者%');
    page.dom.window.document.querySelector('.circuit-board-add').click();
    select(page, '電路板項目 2', '排熱%');
    input(page, controls(page)[0], '5');
    input(page, controls(page)[1], '4');
    const lowerwearRows = JSON.parse(page.readState().values['Left.Armor.Bottom.Circuit.Rows']);
    assert.deepEqual(lowerwearRows.map(row => row.attribute), ['強者%', '排熱%']);
    const { projectAttributes } = await page.runtime.load('frontend/projection.ts');
    const projected = projectAttributes(gameData, page.readState());
    const sources = projected.calculationSources.lowerwearA.filter(source => source.sourceId.startsWith('circuit-board:lowerwear:'));
    assert.deepEqual(Array.from(sources, source => Object.values(source.stats)[0]), [5, 4]);

    const conditional = structuredClone(stateA);
    conditional.lowerwearAlternativeEnabled = true;
    conditional.values['Left.Armor.Bottom.Circuit.Rows'] = JSON.stringify([{ attribute: '強者%', percentageValue: 0.05 }]);
    const toggledPage = await uiPage(conditional);
    try {
      openBoard(toggledPage, boards[2]);
      const pickerInput = toggledPage.dom.window.document.querySelector('input[aria-label="電路板項目 1"]');
      pickerInput.dispatchEvent(new toggledPage.dom.window.Event('focus'));
      const list = toggledPage.dom.window.document.getElementById(pickerInput.getAttribute('aria-controls'));
      const choices = [...list.querySelectorAll('[role="option"] span')].map(option => option.textContent);
      assert.ok(!choices.includes('強者%'));
      assert.ok(choices.includes('排熱%'));
    } finally { toggledPage.close(); }
  } finally { page.close(); }
});

test('legacy circuit budgets normalize deterministically on import, save/reload, and baseline restore', async () => {
  const page = await uiPage(); let reload;
  try {
    const { serializeLoadout } = await page.runtime.load('frontend/loadout-transfer.ts');
    const exported = JSON.parse(serializeLoadout(page.readState(), gameData).json);
    const { FIELD_ID_TO_CODE } = await page.runtime.load('frontend/field-ids.ts');
    exported.values[FIELD_ID_TO_CODE[rowsField]] = JSON.stringify([
      { attribute: 'Boss傷害%', percentageValue: 0.11 },
      { attribute: '單技傷%', percentageValue: 0.124 },
      { attribute: null, percentageValue: 0.1 },
      { attribute: 'Boss傷害%', percentageValue: 'invalid' },
    ]);
    delete exported.values[FIELD_ID_TO_CODE['Left.Armor.Upper.Circuit.Rows']];
    exported.values[FIELD_ID_TO_CODE[upperAttribute]] = null;
    exported.values[FIELD_ID_TO_CODE[upperValue]] = 0.9;
    await page.importJson(JSON.stringify(exported)); openGloves(page);
    assert.deepEqual(rows(page).map(row => row.percentageValue), [0.11, 0.07, 0]);
    assert.equal(page.readState().values[upperValue], 0);
    assert.equal(rows(page)[2].attribute, '無關傷害');
    reload = await uiPage(page.readState()); openGloves(reload);
    assert.deepEqual(controls(reload).map(control => control.value), ['11', '7', '0']);
    page.dom.window.document.querySelector('#baseline').click();
    input(page, controls(page)[0], '18');
    page.dom.window.document.querySelector('#restore-baseline').click(); openGloves(page);
    assert.deepEqual(rows(page).map(row => row.percentageValue), [0.11, 0.07, 0]);
    const validExport = await page.exportJson(); await page.importJson(JSON.stringify(validExport));
    assert.deepEqual(rows(page).map(row => row.percentageValue), [0.11, 0.07, 0]);
  } finally { page.close(); reload?.close(); }
});

test('circuit editor remount releases detached row events and commits each active input once', async () => {
  const page = await uiPage(stateA);
  try {
    for (let i = 0; i < 5; i++) {
      openGloves(page);
      const old = page.dom.window.document.querySelector('.circuit-board-add');
      openGloves(page);
      assert.equal(page.dom.window.document.querySelector('.circuit-board-add'), old, '重選相同部位保留編輯器');
      openBoard(page, boards[4]);
      assert.equal(old.isConnected, false, '切換部位後才測試已卸載的按鈕');
      openGloves(page);
      page.runtime.resetCounts();
      const before = JSON.stringify(page.readState());
      old.click();
      assert.equal(JSON.stringify(page.readState()), before);
      assert.equal(page.runtime.counts.renderResults ?? 0, 0);
      const control = controls(page)[0]; control.focus();
      input(page, control, String(1 + i));
      assert.equal(page.runtime.counts.renderResults, 1);
      assert.equal(page.dom.window.document.activeElement, control);
    }
  } finally { page.close(); }
});
