import { referenceGameData } from '../../../tests/balance-reference.mjs';
import { catalogLabel } from '../../../dist/frontend/catalog-identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readSitePage } from '../../../scripts/site-shell.mjs';
import { JSDOM } from 'jsdom';
import { createRuntime, gameData as liveData, sample } from '../../../tests/loadout-evaluation-harness.mjs';
import { generateIceSearchStructures } from '../../../dist/features/ice-optimizer/frontend/search.js';
import { projectDamage } from '../../../dist/frontend/projection.js';
import { iceScenario } from './scenarios.mjs';

const gameData = referenceGameData(liveData);

test('即時排名、取消、過期訊息及套用要求均使用同一份搜尋快照', async t => {
  const html = (await readSitePage('features/ice-optimizer/index.html'))
    .replace('</head>', '<meta name="optimizer-worker-dependency" content="../assets/engine.test.js"></head>')
    .replace('__OPTIMIZER_GAME_DATA_URL__', '../data/game-data.test.json')
    .replace('__OPTIMIZER_WORKER_URL__', '../assets/worker.test.js');
  const dom = new JSDOM(html, { url: 'https://optimizer.test/damage-calculator/ice-optimizer/' });
  const state = iceScenario(gameData, sample, 17), raw = JSON.stringify(state);
  dom.window.localStorage.setItem('dab-loadout-v1', raw);
  const workers = [];
  const warmed = [];
  let failNextWorker = false;
  class Worker {
    listeners = new Map();
    terminated = false;
    constructor() { if (failNextWorker) { failNextWorker = false; throw new Error('worker unavailable'); } workers.push(this); }
    addEventListener(type, callback) { this.listeners.set(type, callback); }
    postMessage(value) { this.request = structuredClone(value); }
    terminate() { this.terminated = true; }
    send(type, fields) {
      this.listeners.get('message')?.({ data: { type, searchId: this.request.searchId, ...structuredClone(fields) } });
    }
  }
  let navigated, navigations = 0;
  const runtime = await createRuntime({ dom, instrument: false, globals: {
    Worker, sessionStorage: dom.window.sessionStorage,
    location: { href: dom.window.location.href, assign: url => { navigated = url; navigations++; } },
    fetch: async url => {
      if (url === '../assets/engine.test.js') {
        warmed.push(url);
        throw Error('optional request failed');
      }
      return { ok: true, headers: new Headers({ 'cache-control': 'public, max-age=600' }), json: async () => structuredClone(gameData) };
    },
  } });
  try {
    await runtime.load('features/ice-optimizer/frontend/main.ts');
    await new Promise(resolve => setTimeout(resolve, 0));
    const { document } = dom.window;
    const start = document.querySelector('#optimizer-start'), cancel = document.querySelector('#optimizer-cancel');
    const empty = document.querySelector('#optimizer-empty');
    assert.equal(empty.hidden, true);
    dom.window.localStorage.removeItem('dab-loadout-v1');
    dom.window.dispatchEvent(new dom.window.StorageEvent('storage', { key: 'dab-loadout-v1' }));
    assert.equal(empty.hidden, false);
    assert.equal(empty.querySelector('a').getAttribute('href'), '../');
    assert.equal(start.disabled, true);
    dom.window.localStorage.setItem('dab-loadout-v1', raw);
    dom.window.dispatchEvent(new dom.window.StorageEvent('storage', { key: 'dab-loadout-v1' }));
    assert.equal(empty.hidden, true);
    assert.equal(start.disabled, false);
    const baselineDamage = projectDamage(gameData, state).result.finalDamage.finalDamage;
    const right = gameData.mapping.selections.filter(entry => entry.catalogFile === 'equipment/right-ice.json');
    const choices = Object.fromEntries(right.map(entry => [entry.selectionField, String(state.values[entry.selectionField] ?? '')]));
    const seeds = generateIceSearchStructures(gameData, choices, { allowedSeries: [...new Set(gameData.rightIceSets.effects.filter(effect => effect.active && effect.seriesId !== 'ice-series-01').map(effect => effect.seriesId))] }).seeds.slice(0, 20);
    const candidates = seeds.map(seed => {
      const values = { ...state.values, ...seed.choices };
      gameData.rightIceSets.selectionFields.forEach((field, index) => { values[field] = seed.seriesIds[index] ?? ''; });
      return { choices: seed.choices, seriesIds: seed.seriesIds, damage: projectDamage(gameData, { ...state, values }).result.finalDamage.finalDamage };
    }).sort((a, b) => b.damage - a.damage);
    const winner = candidates[0];
    assert.ok(winner.damage > baselineDamage);
    const baseline = { choices, seriesIds: [], damage: baselineDamage, isBaseline: true };
    const progress = items => ({ evaluated: 20, budgetUsed: 20, phase: 'test', baselineDamage,
      baselineInScope: true, bestDamage: items[0].damage, results: items.map(item => ({ ...item, alternatives: [item] })) });
    const result = { ...progress([winner]), baseline, scope: 'three-set-3x3-bounded', globallyOptimalProven: false,
      bestSearchDomainDamage: winner.damage, termination: 'budget-exhausted', localOptimality: 'current-best' };

    const detailAt = index => document.querySelectorAll('#optimizer-results details')[index];
    const summaryAt = index => detailAt(index).querySelector('summary');
    const emit = (active, items) => active.send('progress', { progress: progress(items) });
    const [a, b, c] = candidates;
    const scenario = async (name, run) => t.test(name, async () => {
      start.click();
      const active = workers.at(-1);
      try { await run(active); } finally { cancel.click(); document.querySelector('#optimizer-clear').click(); }
    });
    assert.equal(warmed.length, 0, 'configuring a search does not request the engine');
    start.dispatchEvent(new dom.window.MouseEvent('pointerdown', { button: 0 }));
    assert.equal(workers.length, 0, 'pressing without clicking does not start a search');
    await scenario('相同條件下重新搜尋仍會核對草稿原文', active => {
      cancel.click();
      const changed = !active.request.state.petSkillAttackEnabled;
      dom.window.localStorage.setItem('dab-loadout-v1', JSON.stringify({ ...state, petSkillAttackEnabled: changed }));
      start.click();
      assert.equal(workers.at(-1).request.state.petSkillAttackEnabled, changed);
      dom.window.localStorage.setItem('dab-loadout-v1', raw);
    });
    await scenario('相同搜尋只啟動一次，完成後重按保留結果，清空後可重新搜尋', active => {
      const count = workers.length;
      start.click();
      document.querySelector('#minimum-cooldown').dispatchEvent(new dom.window.Event('change'));
      assert.equal(active.terminated, false, 'repeating the current condition must not cancel a running search');
      active.send('complete', { result });
      const card = detailAt(0);
      card.open = true;
      const cached = dom.window.sessionStorage.getItem('dab-ice-optimizer-result-v1');
      assert.ok(cached);
      start.click();
      assert.equal(workers.length, count);
      assert.equal(detailAt(0), card);
      assert.equal(card.open, true);
      assert.equal(dom.window.sessionStorage.getItem('dab-ice-optimizer-result-v1'), cached);
      document.querySelector('#optimizer-clear').click();
      start.click();
      assert.equal(workers.length, count + 1);
      assert.deepEqual(warmed, ['../assets/engine.test.js']);
    });
    await scenario('分頁還原保留舊格式與最終排名，配裝改變後只能檢視', async active => {
      const key = 'dab-ice-optimizer-result-v1';
      const final = { ...result, candidatePolicy: active.request.constraints,
        hybrid: { a: { results: result.results }, c: { results: result.results } } };
      final.results = [{ ...winner, alternatives: [{ ...winner, attributeChanges: '適應力 +1%' }] }];
      active.send('complete', { result: final });
      const cached = dom.window.sessionStorage.getItem(key);
      const snapshot = JSON.parse(cached);
      assert.equal(snapshot.format, 2);
      assert.equal(snapshot.baseState, undefined);
      assert.equal(snapshot.result.hybrid, true);
      const legacy = JSON.stringify({ revision: snapshot.revision, baseRaw: raw, baseState: active.request.state, result: final });
      const restore = async (saved, draft, expected) => {
        const { window } = new JSDOM(html, { url: dom.window.location.href });
        try {
          window.localStorage.setItem('dab-loadout-v1', draft);
          window.sessionStorage.setItem(key, saved);
          const page = await createRuntime({ dom: { window }, instrument: false, globals: {
            sessionStorage: window.sessionStorage, fetch: async () => ({ ok: true, json: async () => structuredClone(gameData) }),
          } });
          await page.load('features/ice-optimizer/frontend/main.ts');
          await new Promise(resolve => setTimeout(resolve, 0));
          const button = window.document.querySelector('.optimizer-apply');
          if (expected === 'invalid') return assert.equal(button, null);
          assert.equal(button.disabled, expected === 'stale');
          assert.match(window.document.querySelector('#optimizer-results').textContent, /適應力 \+1%/);
          assert.match(window.document.querySelector('#optimizer-progress').textContent, /100,000/);
        } finally { window.close(); }
      };
      await restore(cached, raw, 'current');
      await restore(legacy, raw, 'current');
      await restore(cached, JSON.stringify({ ...state, petSkillAttackEnabled: !state.petSkillAttackEnabled }), 'stale');
      snapshot.result.results[0][0].seriesIds = [];
      await restore(JSON.stringify(snapshot), raw, 'invalid');
    });
    await scenario('Only a visible negative percentage uses the loss color, including ties', active => {
      for (const [ratio, expected] of [[0.99729, '-0.271%'], [0.9999999, '0.000%'], [1, '0.000%'], [1.01, '1.000%'], [null, '—']]) {
        const damage = baselineDamage * (ratio ?? 1);
        active.send('progress', { progress: { ...progress([a]), baselineDamage: ratio === null ? 0 : baselineDamage,
          results: [{ ...a, damage, alternatives: [{ ...a, damage }, { ...b, damage }] }] } });
        const header = document.querySelector('.optimizer-result-header');
        assert.ok(header.textContent.includes('相對目前配裝 ' + expected), header.textContent);
        assert.deepEqual([...header.querySelectorAll('.optimizer-loss')].map(node => node.textContent),
          expected.startsWith('-') ? [expected] : []);
      }
    });
    await scenario('冷卻來源只在冷卻欄列出，並列方案依實際穿搭列出明細', active => {
      const support = 'Right.Ice.Support';
      const requiredItemIds = { [support]: 'right-ice-88d6408d870b', 'Right.Ice.Arm': 'right-ice-67c0ec54a812' };
      const allowedSeries = ['ice-series-05', 'ice-series-08', 'ice-series-10', 'ice-series-11', 'ice-series-12', 'ice-series-13'];
      const requiredSetEffectIds = ['ice-series-11', 'ice-series-12', 'ice-series-13'].map(id =>
        gameData.rightIceSets.effects.find(effect => effect.seriesId === id && effect.active).id);
      const [seed] = generateIceSearchStructures(gameData, choices,
        { allowedSeries, requiredSetEffectIds, requiredItemIds }, 1).seeds;
      assert.ok(seed, '需要可行的幻影面紗、日冕支援與紫霄手臂配置');
      const outfit = { ...seed, damage: a.damage };
      emit(active, [outfit]);
      assert.equal(detailAt(0).querySelector('dt'), null);
      const cooldown = summaryAt(0).querySelector('.optimizer-cooldown');
      assert.equal(cooldown.textContent, '冷卻減少 15%');
      cooldown.click();
      assert.equal(detailAt(0).open, true);
      const firstTerm = detailAt(0).querySelector('dt');
      assert.ok(firstTerm);
      summaryAt(0).click();
      summaryAt(0).click();
      assert.equal(detailAt(0).querySelector('dt'), firstTerm, '重開保留原有明細');
      const row = label => [...detailAt(0).querySelectorAll('dt')]
        .find(term => term.textContent === label)?.nextElementSibling.textContent;
      assert.match(row('啟用套效'), /幻影面紗/);
      assert.doesNotMatch(row('啟用套效'), /冷卻|3set/);
      const full = '15%　幻影面紗3set、日冕．灼耀花仙 支援、紫霄花郎 手臂';
      assert.equal(row('冷卻減少'), full);
      assert.equal(summaryAt(0).querySelector('.optimizer-cooldown').textContent, '冷卻減少 15%');

      const replacement = gameData.catalogs['equipment/right-ice.json'].items.find(item =>
        item.active && item.slotId === 'support' && item.seriesId === 'ice-series-05');
      const tie = { ...outfit, choices: { ...outfit.choices, [support]: replacement.id } };
      active.send('progress', { progress: {
        ...progress([outfit]), results: [{ ...outfit, alternatives: [outfit, tie] }],
      } });
      assert.equal(detailAt(0).open, true);
      assert.doesNotMatch(row('支援'), /冷卻/);
      assert.equal(summaryAt(0).querySelector('.optimizer-cooldown').textContent, '冷卻減少 15% / 10%');
      const replacementName = catalogLabel(gameData, support, replacement.id);
      assert.equal(row('冷卻減少'), `日冕．灼耀花仙：${full} / ${replacementName}：10%　幻影面紗3set、紫霄花郎 手臂`);
    });
    await scenario('Progress retains multiple disclosures and Summary focus without scrolling focus', active => {
      emit(active, [a, b, c]);
      detailAt(0).open = true; detailAt(2).open = true;
      summaryAt(2).focus();
      const current = detailAt(2);
      const focusOptions = [];
      const originalFocus = dom.window.HTMLElement.prototype.focus;
      dom.window.HTMLElement.prototype.focus = function (options) {
        focusOptions.push(options); originalFocus.call(this, options);
      };
      try { emit(active, [a, b, c]); }
      finally { dom.window.HTMLElement.prototype.focus = originalFocus; }
      assert.deepEqual([...document.querySelectorAll('#optimizer-results details')].map(d => d.open), [true, false, true]);
      assert.equal(document.activeElement, summaryAt(2));
      assert.equal(detailAt(2), current, '相同排名不重建穿搭明細');
      assert.ok(focusOptions.every(options => options?.preventScroll === true));
    });
    await scenario('插入新名次與補上最終屬性差異時保留既有卡片和套用按鈕', active => {
      emit(active, [b, c]);
      const detail = detailAt(0);
      const card = detail.closest('article');
      const apply = card.querySelector('.optimizer-apply');
      detail.open = true;
      apply.focus();
      emit(active, [a, b, c]);
      assert.equal(detailAt(1), detail);
      assert.match(card.querySelector('h2').textContent, /第 2 名/);
      const updated = { ...b, attributeChanges: '兩極化 +2%' };
      active.send('complete', { result: { ...result, ...progress([a, updated, c]) } });
      assert.equal(detailAt(1), detail);
      assert.equal(detail.open, true);
      assert.equal(document.activeElement, apply);
      assert.match(detail.textContent, /兩極化 \+2%/);
      assert.equal(detail.querySelectorAll('h3').length, 1);
    });
    await scenario('Reordering, insertion and changed damage follow outfit identity rather than rank', active => {
      emit(active, [a, b, c]); detailAt(2).open = true; summaryAt(2).focus();
      const reordered = { ...c, damage: c.damage + 1,
        choices: Object.fromEntries(Object.entries(c.choices).reverse()), seriesIds: [...c.seriesIds].reverse() };
      emit(active, [reordered, candidates[3], a, b]);
      assert.equal(detailAt(0).open, true);
      assert.equal(document.activeElement, summaryAt(0));
      assert.equal(detailAt(2).open, false);
    });
    await scenario('Removing a focused outfit falls back to the existing search status', active => {
      emit(active, [a, b]); detailAt(0).open = true; summaryAt(0).focus();
      emit(active, [b, c]);
      assert.equal(detailAt(0).open, false);
      assert.equal(detailAt(1).open, false);
      assert.equal(document.activeElement, document.querySelector('#optimizer-status'));
      assert.equal(document.activeElement.tabIndex, -1);
      emit(active, [a, b]);
      assert.equal(detailAt(0).open, false, 'removed identities must not retain stale open state');
    });
    await scenario('Progress to Complete retains disclosure and Apply focus', active => {
      emit(active, [a, b]); detailAt(1).open = true;
      document.querySelectorAll('.optimizer-apply')[1].focus();
      active.send('complete', { result: { ...result, ...progress([b, a]) } });
      assert.equal(detailAt(0).open, true);
      assert.equal(document.activeElement, document.querySelectorAll('.optimizer-apply')[0]);
    });
    await scenario('Updates never steal focus from controls outside results', active => {
      emit(active, [a]); detailAt(0).open = true; cancel.focus();
      emit(active, [a, b]);
      assert.equal(detailAt(0).open, true);
      assert.equal(document.activeElement, cancel);
    });
    await scenario('New searches reset disclosure state and ignore old worker messages', active => {
      emit(active, [a]); detailAt(0).open = true; summaryAt(0).focus();
      cancel.click(); start.click(); const next = workers.at(-1);
      emit(active, [a]); assert.equal(document.querySelector('#optimizer-results').childElementCount, 0);
      emit(next, [a]); assert.equal(detailAt(0).open, false);
      assert.notEqual(document.activeElement, summaryAt(0));
    });
    await scenario('Tied outfit regrouping preserves surviving identities and exact Apply focus', active => {
      const entry = right.find(entry => gameData.catalogs[entry.catalogFile].items.some(item =>
        item.active && item.slotId === entry.slotId && item.id !== a.choices[entry.selectionField]));
      const replacement = gameData.catalogs[entry.catalogFile].items.find(item =>
        item.active && item.slotId === entry.slotId && item.id !== a.choices[entry.selectionField]);
      const variant = { ...a, choices: { ...a.choices, [entry.selectionField]: replacement.id } };
      const tied = items => active.send('progress', { progress: {
        ...progress([a]), results: [{ ...a, alternatives: items }] } });
      emit(active, [a]); detailAt(0).open = true;
      tied([variant, a]);
      assert.equal(detailAt(0).open, true);
      document.querySelectorAll('.optimizer-apply')[1].focus();
      tied([a, variant]);
      assert.equal(document.activeElement, document.querySelectorAll('.optimizer-apply')[0]);
      tied([variant]);
      assert.equal(document.activeElement, document.querySelector('#optimizer-status'));
    });
    await scenario('Worker error preserves the current disclosure and reports the error', active => {
      emit(active, [a]); detailAt(0).open = true; summaryAt(0).focus();
      active.send('error', { message: 'controlled failure' });
      assert.equal(detailAt(0).open, true);
      assert.equal(document.activeElement, summaryAt(0));
      assert.equal(start.dataset.searchState, 'idle');
      assert.equal(document.querySelector('#optimizer-status').textContent, 'controlled failure');
    });

    assert.equal(start.disabled, false);
    failNextWorker = true;
    start.click();
    assert.equal(start.dataset.searchState, 'idle');
    assert.match(document.querySelector('#optimizer-status').textContent, /無法啟動背景搜尋/);
    start.click();
    const first = workers.at(-1);
    assert.equal(start.dataset.searchState, 'running');
    first.send('progress', { progress: progress([baseline]) });
    assert.match(document.querySelector('.optimizer-result-progress').textContent, /當前配裝為目前已知最佳解/);
    assert.equal(document.querySelector('.optimizer-result-state'), null);
    first.send('progress', { progress: progress([winner]) });
    assert.equal(document.querySelector('.optimizer-result-progress'), null);
    assert.ok(document.querySelector('.optimizer-apply'));
    cancel.click();
    assert.equal(start.dataset.searchState, 'idle');
    assert.equal(first.terminated, true);
    first.send('complete', { result });
    assert.equal(document.querySelector('#optimizer-results').childElementCount, 0);

    start.click();
    const second = workers.at(-1);
    assert.notEqual(second.request.searchId, first.request.searchId);
    first.send('progress', { progress: progress([winner]) });
    assert.equal(document.querySelector('#optimizer-results').childElementCount, 0);
    second.send('complete', { result });
    assert.equal(start.dataset.searchState, 'idle');
    const completed = document.querySelector('#optimizer-results').innerHTML;
    second.send('progress', { progress: progress([baseline]) });
    assert.equal(document.querySelector('#optimizer-results').innerHTML, completed);
    dom.window.localStorage.setItem('dab-loadout-v1', JSON.stringify({ ...state, nutProtectionPotionEnabled: !state.nutProtectionPotionEnabled }));
    dom.window.dispatchEvent(new dom.window.StorageEvent('storage', { key: 'dab-loadout-v1' }));
    assert.equal(document.querySelector('.optimizer-apply').disabled, true);
    assert.equal(dom.window.sessionStorage.getItem('dab-ice-optimizer-apply-v1'), null);

    dom.window.localStorage.setItem('dab-loadout-v1', raw);
    start.click();
    const third = workers.at(-1);
    assert.equal(start.dataset.searchState, 'running');
    third.send('progress', { progress: progress([winner]) });
    const apply = document.querySelector('.optimizer-apply');
    apply.click();
    apply.click();
    assert.equal(navigations, 1, 'a second click before navigation cannot submit the handoff twice');
    assert.equal(third.terminated, true);
    assert.equal(navigated, '../');
    const handoff = JSON.parse(dom.window.sessionStorage.getItem('dab-ice-optimizer-apply-v1'));
    assert.equal(handoff.baseRaw, raw);
    assert.equal(handoff.expectedDamage, winner.damage);
    assert.deepEqual(handoff.choices, winner.choices);
    assert.equal(dom.window.localStorage.getItem('dab-loadout-v1'), raw);
    assert.equal(JSON.stringify(third.request.state.values), JSON.stringify(first.request.state.values));

    start.click();
    const fourth = workers.at(-1);
    const variantEntry = right.find(entry => gameData.catalogs[entry.catalogFile]?.items.some(item =>
      item.active && item.slotId === entry.slotId && item.id !== winner.choices[entry.selectionField]));
    assert.ok(variantEntry, 'fixture needs an alternate item for one right-ice slot');
    const replacement = gameData.catalogs[variantEntry.catalogFile].items.find(item =>
      item.active && item.slotId === variantEntry.slotId && item.id !== winner.choices[variantEntry.selectionField]);
    const tiedAlternative = { ...winner, choices: { ...winner.choices,
      [variantEntry.selectionField]: replacement.id } };
    fourth.send('complete', { result: { ...result, results: [{ ...winner,
      alternatives: [{ ...winner, attributeChanges: '兩極化 -2%' }, { ...tiedAlternative, attributeChanges: '適應力 +1%' }] }] } });
    const tieDetails = [...document.querySelectorAll('#optimizer-results article.optimizer-result details')];
    assert.equal(tieDetails.length, 1, 'same-slot tied alternatives should share one compact outfit');
    const opened = new Promise(resolve => tieDetails[0].addEventListener('toggle', resolve, { once: true }));
    tieDetails[0].open = true;
    await opened;
    const slotLabel = gameData.layout.slots.find(slot => slot.selectionField === variantEntry.selectionField).label;
    const slotTerm = [...tieDetails[0].querySelectorAll('dt')].find(term => term.textContent === slotLabel);
    assert.equal(slotTerm?.nextElementSibling.textContent,
      `${catalogLabel(gameData,variantEntry.selectionField,winner.choices[variantEntry.selectionField])} / ${catalogLabel(gameData,variantEntry.selectionField,replacement.id)}`);
    assert.equal(tieDetails[0].querySelectorAll('.optimizer-apply').length, 2,
      'each alternative remains individually applicable');
    assert.deepEqual([...tieDetails[0].querySelectorAll('.optimizer-variant-differences li')].map(li => li.textContent), [
      `${catalogLabel(gameData,variantEntry.selectionField,winner.choices[variantEntry.selectionField])}：兩極化 -2%`,
      `${catalogLabel(gameData,variantEntry.selectionField,replacement.id)}：適應力 +1%`,
    ]);

    const minimum = document.querySelector('#minimum-cooldown');
    const setMinimum = value => {
      minimum.value = value;
      minimum.dispatchEvent(new dom.window.Event('change'));
    };
    assert.equal(minimum.value, '0');
    assert.deepEqual([...minimum.options].map(option => option.value), ['0', '5', '10', '15', '20', '25']);
    const pending = document.querySelector('#fixed-item');
    pending.selectedIndex = 1;
    const choice = pending.selectedOptions[0];
    assert.ok(choice);
    const seriesCheckbox = document.querySelector('#series-options input');
    seriesCheckbox.focus();
    const unchanged = new dom.window.MutationObserver(() => {});
    for (const element of document.querySelectorAll('#constraint-status, #condition-summary-status, #optimizer-empty, #series-options')) {
      unchanged.observe(element, { attributes:true, childList:true, subtree:true });
    }
    setMinimum('10');
    assert.equal(unchanged.takeRecords().length, 0, '調整冷卻後條件仍成立時，不重寫提示及搜尋範圍');
    unchanged.disconnect();
    assert.equal(pending.selectedOptions[0], choice, 'a cooldown change preserves the pending equipment selection');
    assert.equal(document.activeElement, seriesCheckbox, 'unchanged series controls remain connected and focused');
    assert.ok([...document.querySelectorAll('.optimizer-apply')].every(button => button.disabled));
    assert.equal(dom.window.sessionStorage.getItem('dab-ice-optimizer-result-v1'), null);
    start.click();
    const limited = workers.at(-1);
    assert.equal(limited.request.constraints.minimumCooldownReductionPct, 10);
    setMinimum('25');
    assert.equal(limited.terminated, true);
    limited.send('complete', { result });
    assert.equal(document.querySelector('#optimizer-results').childElementCount, 0);
    assert.equal(start.disabled, true);
    assert.match(document.querySelector('#constraint-status').textContent, /無法達到指定冷卻減少/);
    assert.equal(JSON.parse(dom.window.sessionStorage.getItem('dab-ice-optimizer-conditions-v2')).minimumCooldownReductionPct, 25);
    for (const value of ['10', '5', '10']) {
      setMinimum(value);
      assert.equal(start.disabled, false);
      assert.equal(document.querySelector('#constraint-status').textContent, '條件可成立');
      assert.equal(pending.selectedOptions[0], choice);
    }
    setMinimum('25');
    assert.equal(start.disabled, true);
    document.querySelector('#constraint-clear').click();
    assert.equal(minimum.value, '0');
    start.click();
    workers.at(-1).send('complete', { result });
    const setSelect = document.querySelector('#required-set');
    const setOptions = [...setSelect.options];
    const requiredId = setSelect.value;
    document.querySelector('#set-add').click();
    document.querySelector('#set-add').dispatchEvent(new dom.window.MouseEvent('click', { detail: 2 }));
    assert.equal(document.querySelector('#set-list').children.length, 1);
    assert.ok(document.querySelector('#optimizer-results').textContent.includes('目前配裝基準傷害'));
    assert.ok([...document.querySelectorAll('.optimizer-apply')].every(button => button.disabled));
    assert.equal(start.disabled, false);
    start.click();
    const constrained = workers.at(-1);
    assert.deepEqual(constrained.request.constraints.requiredSetEffectIds, [requiredId]);
    const setList = document.querySelector('#set-list');
    const firstSet = setList.firstElementChild;
    document.querySelector('#set-add').click();
    assert.equal(constrained.terminated, true, 'changing conditions cancels the old worker');
    constrained.send('complete', { result });
    assert.equal(document.querySelector('#optimizer-results').childElementCount, 0);
    assert.equal(setList.firstElementChild, firstSet);
    const secondSet = setList.lastElementChild;
    const pendingSet = setSelect.value;
    firstSet.querySelector('button').click();
    assert.equal(setList.firstElementChild, secondSet);
    assert.equal(setSelect.value, pendingSet);
    secondSet.querySelector('button').click();
    assert.equal(setList.childElementCount, 0);
    assert.deepEqual([...setSelect.options], setOptions);

    document.querySelector('#constraint-clear').click();
    const slotControl = document.querySelector('#fixed-slot');
    const itemControl = document.querySelector('#fixed-item');
    const slotOptions = [...slotControl.options];
    const fixedList = document.querySelector('#fixed-list');
    document.querySelector('#fixed-add').click();
    const firstFixed = fixedList.firstElementChild;
    document.querySelector('#fixed-add').click();
    const secondFixed = fixedList.lastElementChild;
    itemControl.selectedIndex = 1;
    const pendingItem = itemControl.selectedOptions[0];
    assert.ok(pendingItem);
    firstFixed.querySelector('button').click();
    assert.equal(fixedList.firstElementChild, secondFixed);
    assert.equal(itemControl.selectedOptions[0], pendingItem);
    secondFixed.querySelector('button').click();
    assert.equal(fixedList.childElementCount, 0);
    assert.deepEqual([...slotControl.options], slotOptions);
    for (const entry of right.slice(0, 11)) {
      slotControl.value = entry.selectionField;
      slotControl.dispatchEvent(new dom.window.Event('change'));
      itemControl.value = gameData.catalogs[entry.catalogFile].items.find(item =>
        item.active && item.slotId === entry.slotId && item.seriesId === 'ice-series-01').id;
      assert.ok(itemControl.value, entry.selectionField);
      document.querySelector('#fixed-add').click();
      document.querySelector('#fixed-add').dispatchEvent(new dom.window.MouseEvent('click', { detail: 2 }));
      assert.equal(document.querySelector('#fixed-list').children.length, right.indexOf(entry) + 1);
    }
    assert.match(document.querySelector('#fixed-count').textContent, /11／11/);
    assert.equal(document.querySelector('#fixed-add').disabled, true);
    assert.equal(start.disabled, true);
    assert.match(document.querySelector('#constraint-status').textContent, /無法同時達成/);

    document.querySelector('#constraint-clear').click();
    const boxes = [...document.querySelectorAll('#series-options input')];
    for (const box of boxes) if (!['ice-series-10', 'ice-series-11'].includes(box.value)) { box.checked = false; box.dispatchEvent(new dom.window.Event('change')); }
    assert.equal(start.disabled, true);
    const thirdBox = document.querySelector('#series-options input[value="ice-series-12"]');
    thirdBox.checked = true; thirdBox.dispatchEvent(new dom.window.Event('change'));
    assert.equal(start.disabled, false);
    start.click();
    const rangedWorker = workers.at(-1);
    assert.deepEqual([...rangedWorker.request.constraints.allowedSeries].sort(), ['ice-series-12', 'ice-series-10', 'ice-series-11'].sort());
    document.querySelector('#range-clear').click();
    assert.equal(rangedWorker.terminated, true);
    rangedWorker.send('complete', { result });
    assert.equal(document.querySelector('#optimizer-results').childElementCount, 0);
  } finally { dom.window.close(); }
});

test('LA additive ignore is captured by Worker and invalidates running search when only additive changes',async()=>{
  const html=(await readSitePage('features/ice-optimizer/index.html')).replace('__OPTIMIZER_GAME_DATA_URL__','../data/game-data.test.json').replace('__OPTIMIZER_WORKER_URL__','../assets/worker.test.js');
  const dom=new JSDOM(html,{url:'https://optimizer.test/damage-calculator/ice-optimizer/'});
  dom.window.localStorage.setItem('dab-loadout-v1',JSON.stringify(iceScenario(gameData,sample,17)));
  const key='damage-calculator.battle-defense.v1',snapshot={mode:'single',target:'single',rate:.915,sources:[],sourceRevision:'x',dataRevision:'x',importedAt:'2026-11-08',defenseIgnoreAdditive:.05,defenseIgnoreSources:['職業：LA']};
  const env={schemaVersion:2,mode:'sources',manualPercentage:'0',sources:[{kind:'team',id:'team',snapshot}]};
  dom.window.localStorage.setItem(key,JSON.stringify(env));
  const workers=[];class Worker{constructor(){workers.push(this);}addEventListener(){}postMessage(request){this.request=request;}terminate(){this.terminated=true;}}
  const runtime=await createRuntime({dom,instrument:false,globals:{Worker,sessionStorage:dom.window.sessionStorage,location:{href:dom.window.location.href,assign(){}},fetch:async()=>({ok:true,json:async()=>structuredClone(gameData)})}});
  try{await runtime.load('features/ice-optimizer/frontend/main.ts');await new Promise(r=>setTimeout(r,0));
    dom.window.document.querySelector('#optimizer-start').click();assert.equal(workers.at(-1).request.defenseIgnoreAdditive,.05);assert.equal(workers.at(-1).request.externalDefenseBreakRate,.915);
    const running=workers.at(-1);snapshot.defenseIgnoreAdditive=0;dom.window.localStorage.setItem(key,JSON.stringify(env));dom.window.dispatchEvent(new dom.window.StorageEvent('storage',{key}));
    assert.equal(running.terminated,true);dom.window.document.querySelector('#optimizer-start').click();assert.equal(workers.at(-1).request.defenseIgnoreAdditive,0);
  }finally{dom.window.close();}
});
