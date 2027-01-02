import published from './fixtures/balance-v6.03.09.json' with { type: 'json' };
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createCatalogIndex, equipmentTransferCode } from '../dist/frontend/catalog-index.js';
import { catalogLabel } from '../dist/frontend/catalog-identity.js';
import { legacyCatalogId } from '../dist/frontend/legacy-catalog.js';
import { createEquipmentStatSummary, equipmentStatOrder } from '../dist/frontend/equipment-stat-summary.js';
import { createPickerChoices } from '../dist/frontend/picker-choices.js';
import { attributeLabel } from '../dist/frontend/attribute-label.js';
import { decodeSingle } from '../dist/frontend/loadout-archive.js';
import { exportWorkingLoadout, invalidLoadoutFields, serializeLoadout, parseLoadoutJson } from '../dist/frontend/loadout-transfer.js';
import { clearInvalidAccessoryAppraisals } from '../dist/frontend/loadout-normalization.js';
import { isFieldId } from '../dist/frontend/field-ids.js';
import { readState } from '../dist/frontend/state.js';
import { gameData } from './loadout-evaluation-harness.mjs';
import { openInspectorSection, uiPage } from './ui-update-harness.mjs';

const historical = JSON.parse(await readFile(new URL('./fixtures/data-contract/equipment-identities-v1.json', import.meta.url)));
const base = { ...readState('KE'), lowerwearAlternativeEnabled:true };
function checkIdentities(data) {
  const index = createCatalogIndex(data);
  for (const [group, contract] of Object.entries(historical)) {
    for (const field of contract.fields) {
      const mapping = index.equipmentMappings.get(field);
      assert.ok(mapping, field + ': missing catalog mapping');
      assert.equal([mapping.catalogFile, mapping.slotId, mapping.application ?? ''].join('|'), group, field);
      for (const [id, name] of Object.entries(contract.items)) {
        const context = field + ': historical ' + name + ' / ' + id;
        assert.equal(legacyCatalogId(field,name),id,context);
        assert.deepEqual(index.matchEquipment(mapping, name).map(i=>i.id), [id], context);
        assert.equal(index.resolveEquipmentCode(mapping, equipmentTransferCode(id))?.id, id, context);
      }
    }
  }
}

test('published equipment labels and legacy codes still identify exactly the same items', () => checkIdentities(gameData));

function names(options) { return options.map(option => option.name); }
function selections(fields, options) {
  return options.map(name => Object.fromEntries(fields.map(field => [field, name])));
}

// Each series is independent. Combine one row from each series per page import,
// preserving parents, slot applicability and the alternate lowerwear switch.
function catalogs(data, nephron) {
  const sets = [];
  const index = createCatalogIndex(data);
  function add(slot, variants) {
    if (variants.length) sets.push({slot, variants});
  }
  for (const [field, map] of index.equipmentMappings) {
    const slot = data.layout.slots.find(s => s.selectionField === field || s.stoneFields?.includes(field));
    assert.ok(slot, field + ': missing equipment canvas binding');
    const armor = data.innerwear.slots.find(s => s.id === slot.innerwearId);
    if (armor && !nephron && slot.stoneFields.indexOf(field) >= 4) continue;
    // Read the authoritative raw catalog independently of the picker/index.
    const items = data.catalogs[map.catalogFile].items.filter(i => i.active && i.slotId === map.slotId);
    const appraisal = data.accessoryEffects.groups.find(g => g.selectionField === field);
    const variants = [];
    for (const item of items) {
      const value = item.id;
      assert.deepEqual(index.resolveFieldChoices(field, {}).filter(id => id === value),[item.id],field + ': ' + value);
      assert.equal(index.resolveEquipmentCode(map,index.equipmentCode(item.id))?.id,item.id,field + ': ' + item.id);
      const count = item.appraisal?.canAppraise ? item.appraisal.effectCount : 0;
      if (appraisal && count > 0) {
        assert.ok(count <= appraisal.inputFields.length, item.id);
        const options = appraisal.optionsByEquipmentId?.[item.id] ?? appraisal.options;
        for (const effects of selections(appraisal.inputFields.slice(0,count), options.map(option => option.id))) variants.push({[field]:value, ...effects});
      } else variants.push({[field]:value});
    }
    add(slot.id, variants);
  }
  for (const armor of data.innerwear.slots) {
    const slot = data.layout.slots.find(s => s.innerwearId === armor.id);
    add(slot.id, [{[armor.typeField]:nephron ? '內布隆' : '百億'}]);
    add(slot.id, selections([armor.enhancementField],Object.keys(data.innerwear.enhancementStats).map(n => 'Lv.' + n)));
    add(slot.id, selections([armor.forgingField],Object.keys(data.innerwear.forgingAttack)));
    if (!nephron) add(slot.id, selections(data.appraisals.slots.find(s=>s.id === armor.id).inputFields,data.appraisals.options.map(o=>o.id)));
  }
  const weapon = data.layout.slots.find(s=>s.weapon).id;
  add(weapon,selections(['Weapon.ENHC'],Object.keys(data.attack.weaponEnhancementFactors).map(n=>'Lv.'+n)));
  add(weapon,selections([data.growth.settingKey],names(data.growth.levels)));
  for (const group of Object.values(data.weaponAppraisals.groups)) add(weapon,selections([group.settingKey],group.options.map(o=>o.id)));
  for (const group of data.weaponGrades.colorGroups) add(null,selections(group.settingKeys,group.options.map(o=>o.id)));
  add(null,selections(data.giantStones.settingKeys,data.giantStones.options.map(o=>o.id)));
  add(null,selections([data.weaponGrades.settingKey],data.weaponGrades.options.map(o=>o.id)));
  return sets;
}

const optionsFor = data => ({globals:{fetch:async url => {
  assert.match(String(url), /\/data\/game-data\.json/);
  return {ok:true,json:async()=>structuredClone(data)};
}}});

function openSlot(doc, slot) {
  const button = doc.querySelector('[data-slot-id="' + slot + '"]');
  assert.ok(button, slot);
  button.click();
  if (slot === gameData.layout.slots.find(s => s.weapon).id) openInspectorSection(doc, '武器鑑定');
  if (doc.querySelector('#inspector [data-innerwear-type="百億"][aria-pressed="true"]')) openInspectorSection(doc, '鑑定');
  for (const node of doc.querySelectorAll('#inspector [data-field-id]')) assert.ok(isFieldId(node.dataset.fieldId),slot + ': unregistered Picker ' + node.dataset.fieldId);
}
function inputFor(doc,field,data) {
  if (field === data.weaponGrades.settingKey) return doc.querySelector('.weapon-magic-stone-grade input');
  return doc.querySelector('[data-field-id="' + field + '"] input');
}
function checkControl(doc, field, value, data) {
  if (data.innerwear.slots.some(s=>s.typeField === field)) {
    assert.equal(doc.querySelector('[data-innerwear-type][aria-pressed="true"]')?.dataset.innerwearType,value,field);
    return;
  }
  const input = inputFor(doc,field,data);
  assert.ok(input,field + ': missing bound picker');
  assert.equal(input.value,attributeLabel(catalogLabel(data,field,String(value))),field + ': visible selection');
}

for (const nephron of [false,true]) test('all current equipment, stone and applicable appraisal choices survive canvas import/export: ' + (nephron?'內布隆':'百億'), async t => {
  const data = gameData;
  const sets = catalogs(data, nephron);
  const page = await uiPage(base, null, {
    storage: { 'damage-calculator.disclosures.v1': JSON.stringify({ 'weapon-magic-stone': true }) },
  });
  const doc = page.dom.window.document;
  let checked = 0;
  try {
    const rounds = Math.max(...sets.map(s=>s.variants.length));
    for (let i=0;i<rounds;i++) {
      const state = {...base,values:{}};
      const controls = new Map();
      for (const {slot,variants} of sets) {
        // Keep each parent selection while other slots finish their longer series.
        const selection = variants[Math.min(i,variants.length-1)];
        Object.assign(state.values,selection);
        if (i >= variants.length) continue;
        if (!controls.has(slot)) controls.set(slot,{});
        Object.assign(controls.get(slot),selection);
      }
      const raw = exportWorkingLoadout(state);
      await page.importJson(raw);
      assert.deepEqual(page.readState(),state,'batch ' + i + ': saved canvas');
      for (const [slot,fields] of controls) {
        if (slot) openSlot(doc,slot);
        for (const [field,value] of Object.entries(fields)) {
          checkControl(doc,field,value,data);
          checked++;
        }
      }
      assert.deepEqual(decodeSingle(await page.exportJson()),state,'batch ' + i + ': exported canvas');
    }
    t.diagnostic(checked + ' field/choice checks across ' + rounds + ' imports');
  } finally { page.close(); }
});

const specialFields = ['Accessory.FaceBottom.Appraisal.1','Accessory.FaceBottom.Appraisal.2','Accessory.FaceBottom.Appraisal.3',
  'Accessory.Ring1.Appraisal.1','Accessory.Ring1.Appraisal.2'];
test('hidden appraisal slots preserve absence and explicit unrelated across reload but reject inapplicable effects', async () => {
  for (const present of [false,true]) {
    const state = {...base,values:present?Object.fromEntries(specialFields.map(f=>[f,'appraisal-neutral'])):{}};
    const page = await uiPage(base,null);
    let reopened;
    try {
      await page.importJson(exportWorkingLoadout(state));
      reopened = await uiPage(page.readState(),null);
      for (const field of specialFields) {
        openSlot(reopened.dom.window.document,field.split('.Appraisal')[0]);
        assert.equal(inputFor(reopened.dom.window.document,field,gameData),null,field + ': hidden without equipment');
        const bad = structuredClone(state);
        bad.values[field] = '極大化%';
        assert.deepEqual(clearInvalidAccessoryAppraisals(gameData,bad),[field],field);
      }
      const restored = decodeSingle(await reopened.exportJson());
      for (const field of specialFields) {
        assert.equal(Object.hasOwn(restored.values,field),present,field);
        if (present) assert.equal(restored.values[field],'appraisal-neutral',field);
      }
    } finally {reopened?.close();page.close();}
  }
});

test('A/B/C: isolated new equipment, magic stone and item-specific appraisal through picker, reload and export', async () => {
  const data = structuredClone(gameData);
  const group = data.accessoryEffects.groups.find(g=>g.selectionField === 'Accessory.FaceBottom');
  const map = data.mapping.selections.find(m=>m.selectionField === group.selectionField);
  const items = data.catalogs[map.catalogFile].items;
  const item = structuredClone(items.find(it=>it.slotId === map.slotId && it.active && it.appraisal?.canAppraise));
  item.id='contract-new-item'; item.name='契約測試面甲'; items.push(item);
  const effect = '契約測試鑑定';
  group.optionsByEquipmentId = {...group.optionsByEquipmentId,[item.id]:[...group.options,{id:'contract-new-appraisal',name:effect,stats:{}}]};
  const stones = data.catalogs[data.mapping.magicStoneSelections.catalogFile].items;
  const stone = structuredClone(stones.find(it=>it.active));
  stone.id='contract-new-stone';stone.name='契約測試魔法石';
  for (const [application,target] of Object.entries(stone.targetApplications)) target.sourceName='契約魔法石 '+application;
  stones.push(stone);
  const field = group.inputFields[0], stoneField = data.layout.slots.find(s=>s.weapon).stoneFields[0];
  const state = {...base,values:{[map.selectionField]:item.id,[field]:'contract-new-appraisal',[stoneField]:stone.id}};
  const idx = createCatalogIndex(data);
  assert.deepEqual(invalidLoadoutFields(state,data,idx),[]);
  const legacy = serializeLoadout(state,data,idx);
  assert.deepEqual(legacy.omittedFields,[field], 'post-v3 appraisal has no historical name');
  const back = parseLoadoutJson(legacy.json,base,data,idx);
  assert.deepEqual(back.clearedFields,[]);
  assert.equal(back.state.values[field],undefined);
  assert.equal(back.state.values[stoneField],stone.id);
  assert.equal(back.state.values[map.selectionField],item.id);
  const page = await uiPage(base,null,optionsFor(data));
  let reopened;
  try {
    await page.importJson(exportWorkingLoadout(state));
    reopened = await uiPage(page.readState(),null,optionsFor(data));
    const doc = reopened.dom.window.document;
    for (const [slot,fields] of [[map.selectionField,[map.selectionField,field]],['weapon',[stoneField]]]) {
      openSlot(doc,slot);
      for (const key of fields) {
        checkControl(doc,key,state.values[key],data);
        const input = inputFor(doc,key,data);
        input.dispatchEvent(new reopened.dom.window.Event('focus'));
        const options = doc.getElementById(input.getAttribute('aria-controls')).querySelectorAll('[role="option"]');
        assert.ok([...options].some(o=>o.querySelector('span')?.textContent === catalogLabel(data,key,state.values[key])),key + ': selectable after reload');
      }
    }
    const restored = decodeSingle(await reopened.exportJson());
    for (const [key,value] of Object.entries(state.values)) assert.equal(restored.values[key],value,key);
  } finally {reopened?.close();page.close();}
});

test('F: rename, retirement, replacement and ambiguous labels have explicit compatibility outcomes', () => {
  const mapping = gameData.mapping.selections[0];
  const item = gameData.catalogs[mapping.catalogFile].items.find(i=>i.active && i.slotId===mapping.slotId);
  const field = mapping.selectionField;
  const state = {...base,values:{[field]:item.id}};
  const legacy = serializeLoadout(state,gameData).json;
  for (const change of ['rename','disable','remove','new ID same name','alias only','duplicate name']) {
    const data = structuredClone(gameData);
    const items = data.catalogs[mapping.catalogFile].items;
    const position = items.findIndex(i=>i.id===item.id), target = items[position];
    if (change === 'rename' || change === 'alias only') target.name+='（新版）';
    if (change === 'alias only') target.aliases=[item.name];
    if (change === 'disable') target.active=false;
    if (change === 'remove') items.splice(position,1);
    if (change === 'new ID same name') target.id+='-replacement';
    if (change === 'duplicate name') items.push({...target,id:target.id+'-duplicate'});
    const idx = createCatalogIndex(data);
    const retired = ['disable','remove','new ID same name'].includes(change);
    if (retired) assert.throws(()=>checkIdentities(data),undefined,change);
    else checkIdentities(data);
    const old = parseLoadoutJson(legacy,base,data,idx);
    if (retired) {
      assert.ok(old.clearedFields.includes(field),change);
      assert.equal(old.state.values[field],undefined);
    } else assert.equal(old.state.values[field],target.id,change);
    assert.equal(invalidLoadoutFields(state,data,idx).includes(field),retired,change);
  }
});

test('legacy colliding equipment hashes cannot resolve to a different item', () => {
  assert.equal(equipmentTransferCode('costarring'),equipmentTransferCode('liquid'));
  const data = structuredClone(gameData);
  const map = data.mapping.selections[0], items=data.catalogs[map.catalogFile].items;
  const old = items.find(i=>i.active && i.slotId === map.slotId);
  items.push({...old,id:'costarring',name:'契約 A'},{...old,id:'liquid',name:'契約 B'});
  const index=createCatalogIndex(data);
  assert.equal(index.resolveEquipmentCode(map,equipmentTransferCode('costarring')),null);
  assert.deepEqual(invalidLoadoutFields({...base,values:{[map.selectionField]:'契約 A'}},data,index),[map.selectionField]);
});

test('published stone IDs, appraisal names and applicable accessory slots remain readable', async () => {
  const frozen = JSON.parse(await readFile(new URL('./fixtures/data-contract/appraisal-and-stone-choices-v1.json',import.meta.url)));
  function retains(options, previous, scope) {
    for (const [id,name] of Object.entries(previous)) {
      assert.deepEqual(options.filter(o=>o.id===id).map(o=>o.id),[id],scope + ': ' + name + ' / ' + id);
    }
  }
  retains(gameData.appraisals.options,frozen.armor,'armor appraisal');
  retains(gameData.giantStones.options,frozen.giant,'giant stone');
  retains(gameData.weaponGrades.options,frozen.grades,'weapon grade');
  for (const [field,old] of Object.entries(frozen.weapon)) {
    const group=Object.values(gameData.weaponAppraisals.groups).find(g=>g.settingKey===field);
    assert.ok(group,field);
    retains(group.options,old,field);
  }
  for (const [id,old] of Object.entries(frozen.colors)) {
    const group=gameData.weaponGrades.colorGroups.find(g=>g.id===id);
    assert.ok(group,id);
    retains(group.options,old,id);
  }
  for (const [field,old] of Object.entries(frozen.accessories)) {
    const group=gameData.accessoryEffects.groups.find(g=>g.selectionField===field);
    const mapping=gameData.mapping.selections.find(m=>m.selectionField===field);
    assert.ok(group && mapping,field);
    for (const [id,previous] of Object.entries(old.items)) {
      const item=gameData.catalogs[mapping.catalogFile].items.find(i=>i.id===id && i.active && i.slotId===mapping.slotId);
      assert.ok(item?.appraisal?.canAppraise,field + ': ' + id);
      assert.ok(item.appraisal.effectCount>=previous.count,field + ': lost appraisal slot on ' + id);
      assert.deepEqual(group.inputFields.slice(0,previous.count),old.fields.slice(0,previous.count),field);
      const choices=names(group.optionsByEquipmentId?.[item.id] ?? group.options);
      for (const name of previous.options ?? old.options) assert.ok(choices.includes(name),id + ': removed appraisal ' + name);
    }
  }
});

test('removed v4 selection reports the field at import and leaves saved workspace untouched', async () => {
  const data=structuredClone(gameData);
  const mapping=data.mapping.selections[0];
  const item=data.catalogs[mapping.catalogFile].items.find(i=>i.active && i.slotId===mapping.slotId);
  const archive=exportWorkingLoadout({...base,values:{[mapping.selectionField]:item.id}});
  item.active=false;
  const page=await uiPage(base,null,optionsFor(data));
  try {
    const doc=page.dom.window.document, storage=page.dom.window.localStorage;
    const keys=['dab-loadout-v1','dab-baseline-v1','damage-calculator.profiles.v1','damage-calculator.profile-draft.v1'];
    const before=keys.map(k=>storage.getItem(k));
    const file=doc.querySelector('#profile-backup-file');
    Object.defineProperty(file,'files',{value:[{text:async()=>archive}]});
    file.dispatchEvent(new page.dom.window.Event('change'));
    const status=doc.querySelector('#profile-message');
    for (let i=0;i<200 && !status.textContent.includes('匯入失敗');i++) await new Promise(resolve=>setTimeout(resolve,5));
    assert.ok(status.textContent.includes(mapping.selectionField),status.textContent);
    assert.deepEqual(keys.map(k=>storage.getItem(k)),before);
    assert.equal(doc.querySelector('.profile-dialog'),null);
  } finally {page.close();}
});

test('equipment display order covers every attribute exactly once', () => {
  const keys = gameData.attributes.attributes.map(({ key }) => key);
  assert.deepEqual([...equipmentStatOrder].sort(), [...keys].sort(), 'register new attributes in equipmentStatOrder');
  const stats = Object.fromEntries([...keys].reverse().map(key => [key, key === 'magicalAttack' ? 2 : 1]));
  const summary = createEquipmentStatSummary(gameData.attributes.attributes);
  const byKey = Object.fromEntries(keys.map(key => [key, summary({ [key]: stats[key] })]));
  assert.equal(summary(stats), equipmentStatOrder.map(key => byKey[key]).join(' · '));
});

test('equipment summaries use metadata units, preserve digits and leave source data intact', () => {
  const metadata = Object.freeze([...gameData.attributes.attributes.map(entry => Object.freeze({ ...entry })),
    Object.freeze({ key: 'futureRate', unit: 'percent', name: '新詞條％' }),
    Object.freeze({ key: 'flatPct', unit: 'flat', name: '目標100%' }),
  ]);
  const summary = createEquipmentStatSummary(metadata);
  const first = Object.freeze({ critDamagePct: 3, adaptabilityPct: 2, multiplicativeDamagePct: 6 });
  const second = Object.freeze({ multiplicativeDamagePct: 6, critDamagePct: 3, adaptabilityPct: 2 });
  for (const stats of [first, second]) {
    assert.equal(summary(stats), '適應力 2% · 致命傷害 3% · 乘算效果 6%');
  }
  assert.equal(summary({ doubleAttackPct: 4, physicalAttack: 300, magicalAttack: 250, attackLevel: 2 }),
    '物攻 300 · 魔攻 250 · 攻擊力等級 2 · 攻擊力 4%');
  assert.equal(summary({ fullHealthKillDamagePct: 5, adaptabilityPct: 2.5, physicalAttack: -12345.678912, critDamagePct: -0.125 }),
    '物攻 -12,345.67891 · 適應力 2.5% · 致命傷害 -0.125% · 100%血殺 5%');
  const paired = Object.freeze({ extremizationPct: 5, magicalAttack: 200, physicalAttack: 200 });
  assert.equal(summary(paired), '攻擊力 200 · 極大化 5%');
  assert.equal(summary({ physicalAttack: 250 }), '物攻 250');
  assert.equal(summary({ magicalAttack: 250 }), '魔攻 250');
  assert.equal(summary({ physicalAttack: 250.000001, magicalAttack: 250 }), '物攻 250 · 魔攻 250');
  assert.equal(summary({ physicalAttack: 0, magicalAttack: 0, critRatePct: 0, attackLevel: -0 }), '');
  assert.equal(summary({}), '');
  assert.equal(summary({ critDamagePct: 3 }), '致命傷害 3%');
  const unknown = { zPct: 1, futureRate: 2, flatPct: 3, ABC: 4, critDamagePct: 3 };
  const fallback = '致命傷害 3% · ABC 4 · 目標100% 3 · 新詞條 2% · zPct 1';
  assert.equal(summary(unknown), fallback);
  assert.equal(summary(Object.fromEntries(Object.entries(unknown).reverse())), fallback);
});

test('weapon and armor stone summaries are cached with the original equipment choice identities', () => {
  const summary = createEquipmentStatSummary(gameData.attributes.attributes);
  const index = createCatalogIndex(gameData);
  const catalog = gameData.mapping.magicStoneSelections.catalogFile;
  let formats = 0;
  const choices = createPickerChoices(index, stats => { formats++; return summary(stats); });
  for (const application of ['armor', 'weapon']) {
    const mapping = [...index.equipmentMappings.values()].find(m => m.catalogFile === catalog && m.application === application);
    const list = choices.magicStoneChoices(mapping);
    const items = gameData.catalogs[catalog].items.filter(item => item.active);
    assert.ok(list.length > 1);
    assert.deepEqual(list.map(choice => choice.value), items.map(item => item.id));
    assert.deepEqual(list.map(choice => choice.label), items.map(item => item.targetApplications[application].sourceName));
    const publishedIds = published[catalog].items.filter(item => item.active).map(item => item.id);
    assert.deepEqual(list.map(choice => choice.value).filter(id => publishedIds.includes(id)), publishedIds);
    assert.deepEqual(list.map(choice => choice.detail), items.map(item => summary(item.targetApplications[application].stats)));
    assert.ok(list.some(choice => /\d%/.test(choice.detail)));
    const count = formats;
    assert.equal(choices.magicStoneChoices(mapping), list);
    assert.equal(formats, count);
  }
});

for (const [seriesId, label, requiredTier] of [
  ['ice-series-11', '秘宴假面', undefined],
  ['ice-series-13', '奇巧幻術', 'right-ice-set-effects-ff89e11588a1'],
]) test(label + ' can be renamed without changing archived items, tiers, optimizer ranks or rating', async () => {
  const { sample } = await import('./loadout-evaluation-harness.mjs');
  const { parseState } = await import('../dist/frontend/state.js');
  const { encodeLibrary } = await import('../dist/frontend/loadout-archive.js');
  const { parseProfileBackup } = await import('../dist/frontend/loadout-profiles.js');
  const { iceSeriesOrder, createIceSearchDomains } = await import('../dist/features/ice-optimizer/frontend/search-policy.js');
  const { assertCatalogSelections } = await import('../dist/frontend/catalog-identity.js');
  const { projectDamage } = await import('../dist/frontend/projection.js');
  const { readRatingLoadout } = await import('../dist/features/transformation-score/loadout.js');
  const { generateIceSearchStructures, searchIce } = await import('../dist/features/ice-optimizer/frontend/search.js');
  const data = structuredClone(gameData);
  const range = [...new Set(['ice-series-12', 'ice-series-11', 'ice-series-10', seriesId])];
  const searchScope = { allowedSeries: range, requiredSetEffectIds: requiredTier ? [requiredTier] : [] };
  const state = parseState(JSON.stringify(sample));
  const fields = data.mapping.selections.filter(mapping => mapping.catalogFile === 'equipment/right-ice.json');
  const left = data.mapping.selections.find(mapping => mapping.catalogFile === 'equipment/left-ice.json').selectionField;
  const members = new Map([[left, data.catalogs['equipment/left-ice.json'].items.find(item => item.seriesId === seriesId).id]]);
  for (const { selectionField, slotId } of fields) {
    const item = data.catalogs['equipment/right-ice.json'].items.find(item => item.slotId === slotId && item.seriesId === seriesId);
    if (item) members.set(selectionField, item.id);
  }
  state.values[left] = members.get(left);
  if (requiredTier) {
    const publishedSeries = new Set(published['equipment/right-ice-set-effects.json'].series.map(s => s.id));
    assert.equal(iceSeriesOrder(data).filter(id => publishedSeries.has(id)).at(-1), seriesId);
    for (const order of Object.values(data.rightIceSets.tieOrder)) assert.equal(order.filter(id => publishedSeries.has(id)).at(-1), seriesId);
    const domains = createIceSearchDomains(data, state.values, { allowedSeries: range });
    for (const {field, itemIds} of domains) {
      const id = members.get(field);
      assert.equal(itemIds.includes(id), id !== undefined);
    }
  }
  state.values['Effect.Emblem'] = 'mark-challenge-mode';
  state.values['Weapon.MagicStone.1'] = 'magic-stone-limit-crit-extremization';
  const seed = generateIceSearchStructures(data, state.values, searchScope, 1).seeds[0];
  assert.ok(seed?.seriesIds.includes(seriesId));
  Object.assign(state.values, seed.choices);
  data.rightIceSets.selectionFields.forEach((field, i) => {state.values[field] = seed.seriesIds[i];});
  const constraints = {...searchScope, fixedFields: fields.slice(0, 11).map(m => m.selectionField)};
  const archive = exportWorkingLoadout(state);
  if (requiredTier) {
    const baseline = { ...state, values: { ...state.values, ...Object.fromEntries(members) } };
    const store = {schemaVersion: 1, activeProfileId: 'ice', profiles: [{
      id: 'ice', name: label, loadout: state, baseline, createdAt: '2026-12-11T00:00:00.000Z', updatedAt: '2026-12-11T00:00:00.000Z',
    }]};
    assert.deepEqual(parseProfileBackup(encodeLibrary(store)), store);
    assert.deepEqual(parseLoadoutJson(archive, base, data).state, state);
    assert.deepEqual(parseState(JSON.stringify(state)), state);
  }
  const inspect = async revision => {
    const loadout = decodeSingle(JSON.parse(archive));
    assertCatalogSelections(revision, loadout.values);
    const result = projectDamage(revision, loadout);
    const rating = readRatingLoadout(revision, loadout);
    const search = await searchIce(revision, loadout, () => {}, constraints);
    return { values: loadout.values, damage: result.result.finalDamage.finalDamage, stats: result.result.attributes,
      ratingBase: rating.baselineDamage, rating: rating.simulatedDamage(rating.actual),
      results: search.results, best: search.bestSearchDomainDamage, budget: search.budgetUsed };
  };
  const before = await inspect(data);
  if (!requiredTier) {
    const previous = structuredClone(data);
    const addition = 'ice-series-13';
    for (const key of ['series', 'effects']) {
      previous.rightIceSets[key] = previous.rightIceSets[key].filter(row => (row.seriesId ?? row.id) !== addition);
    }
    for (const key of Object.keys(previous.rightIceSets.tieOrder)) {
      previous.rightIceSets.tieOrder[key] = previous.rightIceSets.tieOrder[key].filter(id => id !== addition);
    }
    for (const file of ['equipment/left-ice.json', 'equipment/right-ice.json']) {
      previous.catalogs[file].items = previous.catalogs[file].items.filter(item => item.seriesId !== addition);
    }
    assert.deepEqual(await inspect(previous), before, 'the previous search scope and its ranks stay identical');
  }
  const renamed = structuredClone(data);
  renamed.rightIceSets.series.find(series => series.id === seriesId).name = '測試譯名';
  const after = await inspect(renamed);
  assert.deepEqual(after, before);
  assert.ok(after.results.length);
  for (const [field, id] of members) {
    assert.equal(catalogLabel(data, field, id), label);
    assert.equal(catalogLabel(renamed, field, id), '測試譯名');
    assert.throws(() => assertCatalogSelections(renamed, {[field]: '測試譯名'}), /識別碼/);
  }
  assert.equal(catalogLabel(renamed, data.rightIceSets.selectionFields[0], seriesId), '測試譯名');
  assert.throws(() => assertCatalogSelections(renamed, {[left]: 'right-ice-212411181d4b'}), /識別碼/);
});

test('historical emblem labels restore once and new emblem and stone IDs round-trip', async () => {
  const { sample } = await import('./loadout-evaluation-harness.mjs');
  const { snapshot } = await import('../dist/frontend/loadout-profiles.js');
  const { parseState } = await import('../dist/frontend/state.js');
  const { codeForFieldId } = await import('../dist/frontend/field-ids.js');
  const field = 'Effect.Emblem';
  const current = parseState(JSON.stringify(sample));
  for (const [label, id] of [['有', 'mark-present'], ['沒有', 'mark-absent']]) {
    const historical = { ...sample, values: { ...sample.values, [field]: label } };
    const legacyFile = JSON.parse(serializeLoadout(historical, gameData).json);
    assert.equal(legacyFile.values[codeForFieldId(field)], label);
    assert.equal(parseLoadoutJson(JSON.stringify(legacyFile), current, gameData).state.values[field], id);
    for (const version of [3, 4]) {
      const previous = { ...current, schemaVersion: version, values: version === 3 ? historical.values : { ...current.values, [field]: label } };
      assert.equal(snapshot(previous).values[field], id);
      assert.equal(parseState(JSON.stringify(previous)).values[field], id);
    }
  }
  for (const id of ['mark-present', 'mark-challenge-mode', 'mark-absent']) {
    const newer = { ...current, values: { ...current.values, [field]: id, 'Weapon.MagicStone.1': 'magic-stone-limit-crit-extremization',
      'Left.Armor.Upper.MagicStone.1': 'magic-stone-limit-crit-extremization' } };
    assert.deepEqual(parseLoadoutJson(exportWorkingLoadout(newer), current, gameData).state, newer);
    assert.deepEqual(parseState(JSON.stringify(newer)), newer);
  }
});
