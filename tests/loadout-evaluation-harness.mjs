import { snapToBoundary } from '../calculation/precision.ts';
import { referenceGameData } from './balance-reference.mjs';
import { readSitePage } from '../scripts/site-shell.mjs';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';
import { JSDOM } from 'jsdom';
import { createHash } from 'node:crypto';
import publishedPassives from './fixtures/class-damage-passives-v6.03.09.json' with { type: 'json' };

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const gameData = JSON.parse(await readFile(resolve(root, 'dist/data/game-data.json'), 'utf8'));
export const sample = JSON.parse(await readFile(resolve(root, 'data/examples/public-example-2026-09-28.json'), 'utf8'));

/** Compare historical hashes with the original stat roster and raid-set labels. */
export function historicalEvaluationData() {
  const data = referenceGameData(gameData);
  data.classDamagePassives = structuredClone(publishedPassives);
  data.attributes.attributes = data.attributes.attributes.filter(({ key }) => key !== 'cooldownResetPct');
  for (const entry of [...data.catalogs['equipment/right-ice.json'].items, ...data.rightIceSets.effects]) {
    delete entry.cooldownReductionPct;
  }
  delete data.spiritRecord.defaultMaxedStats.cooldownReductionPct;
  data.spiritRecord.traits = data.spiritRecord.traits.filter(trait => trait.statKey !== 'cooldownReductionPct');
  data.resonance.effects = data.resonance.effects.filter(effect => !effect.stats.cooldownReductionPct);
  const beast = data.masterBeast;
  beast.customAttributeOptions.head = beast.customAttributeOptions.head.filter(name => beast.statKeyByAttributeName[name] !== 'cooldownReductionPct');
  delete beast.statKeyByAttributeName['所有技能冷卻'];
  const defenseIgnoreIndex = data.attributes.attributes.findIndex(({ key }) => key === 'defenseIgnorePct');
  data.attributes.attributes.splice(defenseIgnoreIndex, 0, {
    key: 'actionSpeedPct', name: '動作速度%', unit: 'percent',
    calculationScope: 'characterTotal', aggregation: 'sum', active: true,
  });
  delete data.circuits.inputs.find(({ slot }) => slot === 'upper').statKeyByAttributeName['重置機率%'];
  delete data.colorSetEffects.options.find(({ name }) => name === '藍').stats.cooldownResetPct;
  data.raidSets.sets.find(({ id }) => id === 'raid-set-21').name = '21襲擊套效';
  data.raidSets.sets.find(({ id }) => id === 'raid-set-18').name = '18襲擊套效';
  return data;
}

/** Real source modules, with counters inserted only in the test's VM copies. */
export async function createRuntime({ dom, data = gameData, sourceReader, transformSource, globals: extraGlobals, instrument = true, matchMedia } = {}) {
  const counts = {};
  const globals = { console, structuredClone, URL, URLSearchParams, Intl, Error, RangeError, TypeError,
    TextEncoder, TextDecoder, btoa, atob,
    setTimeout, clearTimeout, queueMicrotask,
    __count: (name, amount = 1) => { counts[name] = (counts[name] ?? 0) + amount; }, ...extraGlobals };
  if (dom) {
    for (const name of ['window', 'document', 'location', 'localStorage', 'navigator', 'HTMLElement',
      'HTMLInputElement', 'Option', 'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLDetailsElement', 'Element',
      'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'File', 'Blob']) globals[name] = dom.window[name];
    globals.requestAnimationFrame = callback => setTimeout(callback, 0);
    globals.cancelAnimationFrame = clearTimeout;
    globals.fetch = async url => {
      if (String(url).includes('/data/examples/public-example-2026-09-28.json'))
        return { ok: true, json: async () => structuredClone(sample) };
      if (!String(url).includes('/data/game-data.json')) throw new Error(`Unexpected request: ${url}`);
      return { ok: true, json: async () => structuredClone(data) };
    };
    dom.window.matchMedia = matchMedia ?? (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  }
  Object.assign(globals, extraGlobals);
  const context = createContext(globals);
  const modules = new Map();
  const dependencyPath = (specifier, parent) => {
    if (/^https?:/.test(specifier)) {
      const url = new URL(specifier);
      const base = new URL('./', dom.window.document.baseURI);
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw new Error('Unexpected external test import');
      return resolve(root, 'site-dist', decodeURIComponent(url.pathname.slice(base.pathname.length))) + url.search;
    }
    return resolve(dirname(parent.identifier.split('?')[0]), specifier);
  };
  const pendingModules = new Map();
  async function getModule(path) {
    if (modules.has(path)) return modules.get(path);
    if (pendingModules.has(path)) return pendingModules.get(path);
    const pending = createModule(path);
    pendingModules.set(path, pending);
    try { return await pending; } finally { pendingModules.delete(path); }
  }
  async function createModule(path) {
    let source = sourceReader ? await sourceReader(relative(root, path).replaceAll('\\', '/')) : await readFile(path.split('?')[0], 'utf8');
    if (path.split('?')[0].endsWith('.json')) {
      const value = JSON.parse(source);
      const module = new SyntheticModule(['default'], function () { this.setExport('default', value); }, { context, identifier: path });
      modules.set(path, module);
      return module;
    }
    source = stripTypeScriptTypes(source);
    const file = relative(root, path).replaceAll('\\', '/');
    // The original HTML digests include the retired action-speed card in
    // catalog order, with super adaptability immediately after adaptability.
    // Replay only the order for that roster, using the live card renderers.
    if (file === 'frontend/result-cards-view.ts' && data.attributes.attributes.some(entry => entry.key === 'actionSpeedPct')) {
      source = source.replace(/const ordered = \[[\s\S]*?\];/, layout => layout + `
        const cards = new Map(ordered.filter(item => item.key?.startsWith('stat:')).map(item => [item.key.slice(5), item]));
        cards.set('actionSpeedPct', stat('actionSpeedPct'));
        const historical = Object.keys(current.stats).filter(key => cards.has(key) && key !== 'superAdaptabilityPct');
        historical.splice(historical.indexOf('adaptabilityPct') + 1, 0, 'superAdaptabilityPct');
        const groups = ordered.filter(item => !item.key?.startsWith('stat:'));
        ordered.splice(0, ordered.length, cards.get('attackPower'), ...historical.map(key => cards.get(key)), ...groups);
      `);
    }
    if (transformSource) source = transformSource(file, source);
    if (instrument) {
      const names = file === 'calculation/attribute-aggregation.ts' ? ['aggregateCharacterAttributes', 'aggregateStat', 'prepareCharacterAttributeInput']
        : file === 'calculation/attack.ts' ? ['calculateWeaponBaseAttack']
        : file === 'calculation/final-damage.ts' ? ['calculateFinalDamage']
        : file === 'frontend/projection.ts' ? ['projectAttributes', 'resolveLoadoutSources', 'projectDamage', 'projectCombatRates', 'evaluateLoadout']
        : file === 'calculation/loadout-engine.ts' ? ['calculateLoadout', 'calculateLoadoutCombatRates', 'prepareLoadoutAttributes', 'evaluatePreparedLoadout']
        : file === 'frontend/loadout-field-transfer.ts' ? ['invalidLoadoutFields']
        : file === 'frontend/main.ts' ? ['renderResults']
        : file === 'frontend/catalog-index.ts' ? ['createCatalogIndex', 'equipmentTransferCode', 'resolveFieldChoices', 'matchEquipment', 'resolveEquipmentCode']
        : file === 'frontend/input-validation.ts' ? ['findValidationCatalog', 'createValidationCatalogIndex'] : [];
      for (const name of names) source = source.replace(new RegExp(`(function ${name}\\([\\s\\S]*?\\)\\s*\\{)`), `$1\n__count('${name}');`);
    }
    if (file === 'frontend/main.ts') source = source.replace('start().catch(', 'globalThis.__startup = start().catch(');
    const module = new SourceTextModule(source, { context, identifier: path,
      importModuleDynamically: async (specifier, parent) => {
        const child = await getModule(dependencyPath(specifier, parent));
        if (child.status === 'unlinked') await child.link((name, owner) => getModule(dependencyPath(name, owner)));
        if (child.status === 'linked') await child.evaluate();
        return child;
      },
    });
    modules.set(path, module);
    return module;
  }
  return {
    counts,
    loadedFiles: () => [...modules.keys()].map(path => relative(root, path).replaceAll('\\', '/')),
    resetCounts() { for (const key of Object.keys(counts)) delete counts[key]; },
    async load(path) {
      const module = await getModule(resolve(root, path));
      if (module.status === 'unlinked') await module.link((specifier, parent) => getModule(resolve(dirname(parent.identifier), specifier)));
      if (module.status === 'linked') await module.evaluate();
      return module.namespace;
    },
    async start() { await this.load('frontend/main.ts'); await context.__startup; },
  };
}

let homePage;
export async function createPage(state, baseline, options = {}) {
  const html = await (homePage ??= readSitePage());
  const dom = new JSDOM(html, { url: options.url ?? 'https://loadout.test/', pretendToBeVisual: true });
  dom.window.localStorage.setItem('dab-loadout-v1', JSON.stringify(state));
  if (baseline) dom.window.localStorage.setItem('dab-baseline-v1', JSON.stringify(baseline));
  for (const [key, value] of Object.entries(options.storage ?? {})) dom.window.localStorage.setItem(key, value);
  const runtime = await createRuntime({ dom, ...options });
  options.beforeStart?.(dom.window);
  await runtime.start();
  if (!options.expectStartupError && dom.window.document.querySelector('.error-card')) throw new Error(dom.window.document.querySelector('.error-card').textContent);
  return { dom, runtime, close: () => dom.window.close() };
}

export function legacyEvaluation(projection, data, state, fallbackRates = true) {
  let damage = null, attributes = null, combatRates = null, damageError, attributeError;
  try { damage = projection.projectDamage(data, state); attributes = damage.attributes; combatRates = damage.result.combatRates; }
  catch (error) { damageError = error; }
  if (!attributes) {
    try { attributes = projection.projectAttributes(data, state); }
    catch (error) { attributeError = error; }
    if (attributes && fallbackRates) {
      try { combatRates = projection.projectCombatRates(data, state); } catch { /* Existing UI fallback. */ }
    }
  }
  return { damage, attributes, combatRates, damageError, attributeError };
}

export function normalize(value) {
  return JSON.parse(JSON.stringify(value, (_key, item) => item instanceof Error
    ? { name: item.name, message: item.message } : item));
}

export function resultHtml(document) {
  // Include the complete comparison in the same historical digest.
  const inspection = document.querySelector('.calculation-inspection-panel');
  inspection.open = true;
  inspection.dispatchEvent(new document.defaultView.Event('toggle'));
  // Compare every source row and formula against the published markup, including initially closed details.
  for (const card of document.querySelectorAll('#results details.stat:not([open]), #calculation-details details:not([open])')) {
    card.open = true;
    card.dispatchEvent(new document.defaultView.Event('toggle'));
    card.open = false;
  }
  // Disclosure storage keys do not change the rendered result or comparison content.
  return Object.fromEntries(['results', 'damage-result', 'calculation-details', 'calculation-comparison',
    'equipment-damage-summary', 'comparison-label'].map(id => {
    const html = document.getElementById(id)?.innerHTML.replace(/ data-disclosure-key="[^"]*"/g, '') ?? null;
    // The display test checks the spans while this digest retains the exact historical number text.
    const comparableHtml = id === 'equipment-damage-summary' && html !== null
      ? html.replace(/<span class="damage-(?:integer|decimal)">([^<]*)<\/span>/g, '$1')
      : html;
    return [id, comparableHtml];
  }));
}

// The old ratio is only needed to serialize the original HTML fixtures.
export function historicalDamageRatio(currentFinalDamage, previousFinalDamage, formatter) {
  const damageRatio = previousFinalDamage === undefined || previousFinalDamage === 0
    ? null
    : snapToBoundary(currentFinalDamage / previousFinalDamage * 100, 100);
  const damageDifference = damageRatio === null ? null : damageRatio - 100;
  const damageDifferenceClass = damageDifference === null || damageDifference === 0 ? '' : damageDifference > 0 ? 'positive' : 'negative';
  const damageRatioClass = damageDifference === null || damageDifference === 0 ? '' : damageDifference > 0 ? 'damage-ratio-positive' : 'damage-ratio-negative';
  const damageDifferenceLabel = damageDifference === null ? '—' : (damageDifference > 0 ? '+' : '') + formatter.format(damageDifference) + '%';
  return '<div class="damage-ratio ' + damageRatioClass + '"><div class="damage-ratio-group"><span>新配置是舊配置的</span><strong>' + (damageRatio === null ? '無法計算' : formatter.format(damageRatio) + '%') + '</strong></div><div class="damage-ratio-group"><span>與基準差異</span><strong class="' + damageDifferenceClass + '">' + damageDifferenceLabel + '</strong></div></div>';
}

// Keep the historical digests tied to the original display wording.
export function historicalResultHtml(document) {
  const parts = resultHtml(document);
  // These same values now live in the attack card, inspection and raw damage table.
  const range = document.querySelector('#results .attack-range');
  if (range) {
    parts.results = parts.results.replace(range.outerHTML, '');
    const attacks = [...range.children].map(row =>
      `<div><span>${row.firstChild.textContent.trim()}</span>${row.querySelector('strong').outerHTML}</div>`).join('');
    const final = parts['damage-result'].replace('<span>理論傷害</span>', '<span>最終傷害</span>');
    let ratio = '';
    if (!parts['comparison-label']) {
      const toggle = document.querySelector('#score-toggle');
      toggle.click();
      const [, before, after] = document.querySelector('#score-details table').rows[1].cells;
      const read = cell => Number(cell.textContent.replaceAll(',', ''));
      ratio = historicalDamageRatio(read(after), before.hidden ? undefined : read(before),
        new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 3 }));
      toggle.click();
    }
    parts['damage-result'] = `<div class="damage-summary">${attacks}${final}</div>${ratio}`;
  }
  return Object.fromEntries(Object.entries(parts)
    .map(([section, content]) => {
      let historical = content?.replaceAll('聖獸迷鏡變換', '聖獸迷鏡效果')
        .replaceAll('<span>百億套效</span>', '<span>百億紅上衣、暴上</span>')
        .replaceAll('（百億套效）', '（百億紅上衣、暴上）') ?? null;
      if (section === 'results' && historical !== null) {
        // Restore the original source labels for historical HTML snapshots.
        for (const { name } of gameData.spiritRecord.branchBonuses) {
          historical = historical.replaceAll(`<span>賦靈錄加成：${name}</span>`, `<span>賦靈錄：${name}</span>`);
        }
        for (const { name } of gameData.spiritRecord.traits) {
          historical = historical.replaceAll(`<span>賦靈錄加成：${name}</span>`, `<span>賦靈錄特性：${name}</span>`);
        }
        // These additive details are asserted separately. Keep the original numerical and layout digests.
        historical = historical.replace(/<details\b[^>]*>.*?<\/details>/gs, card => card.includes('class="stat-cap-breakdown"')
          ? card.replace(/<div class="stat-cap-breakdown">.*?<\/div>/s, '')
            .replace('共同與下衣來源', '共同來源').replace('下衣來源小計平均', '下衣+強/排褲平均')
          : card);
      }
      return [section, historical];
    }));
}

export function digest(value) {
  const canonical = item => Array.isArray(item) ? item.map(canonical)
    : item && typeof item === 'object' ? Object.fromEntries(Object.keys(item).sort().map(key => [key, canonical(item[key])])) : item;
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

export function evaluationSnapshot(value) {
  const normalized = normalize(value);
  return {
    // No tolerances: raw totals, rates, attack, products and every final-damage factor.
    stats: Object.fromEntries(Object.entries(normalized.attributes?.stats ?? {}).map(([key, stat]) =>
      [key, Object.fromEntries(Object.entries(stat).filter(([, item]) => typeof item === 'number'))])),
    conditionalDamage: normalized.attributes?.conditionalDamage ?? null,
    result: normalized.damage ? Object.fromEntries(Object.entries(normalized.damage.result).filter(([key]) => key !== 'attributes')) : null,
    combatRates: normalized.combatRates,
    damageError: normalized.damageError ?? null,
    attributeError: normalized.attributeError ?? null,
    // Complete ordered sources and all nested fields, including fallback calculationSources.
    completeEvaluationHash: digest(normalized),
  };
}
