import { headCooldownStoneAttribute, headCooldownStoneRolls } from '../calculation/equipment-effects.ts';
import { RESONANCE_INPUT_MAX_POINTS } from '../calculation/resonance-input.ts';
import { cooldownDescription } from './right-ice-cooldown.ts';
import { catalogIdentity, catalogLabel, assertCatalogSelections, rightIceDisplayGroup } from './catalog-identity.ts';
import { ProfileDraft } from './profile-draft.ts';
import { mountProfileManager } from './loadout-profiles-ui.ts';
import { equipmentProgress, equipmentProgressFields, equipmentProgressChoiceFields } from './equipment-progress.ts';
import { beastSkillParticipates, beastSkills, beastSkillValueChoices, readBeastSkillSelection } from '../calculation/beast-armor-skill.ts';
import { beastAccessoryStatus } from './beast-accessory-status.ts';
import { mountCircuitBoardEditor } from './circuit-board-editor.ts';
import { createSkillShareControl } from './skill-share-control.ts';
import { mountAttributeBenefit } from './attribute-benefit-ui.ts';
import { createPickerChoices } from './picker-choices.ts';
import { createEquipmentStatSummary } from './equipment-stat-summary.ts';
import * as normalization from './loadout-normalization.ts';
import { attributeLabel } from './attribute-label.ts';
import { normalizeTransformationValues, transformationRolls, UNRELATED_TRANSFORMATION } from '../calculation/transformation-selections.ts';
import { availableWeaponEngravingEffects, clearInvalidWeaponEngravingFields, weaponEngravingEffect, weaponEngravingSlots, weaponEngravingValueLabel } from '../calculation/weapon-engravings.ts';
import { abyssWeapon, defaultWeapon, selectedWeapon, selectedWeaponGrowth, weaponTypeField } from '../calculation/weapon-types.ts';
import { createResultCardsView, renderDamageFormula, updateFormulaDefense, type StatCardContent } from './result-cards-view.ts';
import { sourceLabel as resolveSourceLabel } from './source-labels.ts';
import { renderEquipmentDamageSummary, renderFinalDamageNumber, renderDamageRatio, updateDamageNumber } from './damage-summary-view.ts';
import { initializeSkillSelections } from '../features/buff-simulator/calculation/class-skill-definitions.ts';
import { getClassSkillVersionOptions, isClassSkillVersionEnabled, normalizeClassSkillVersions } from '../calculation/class-skill-versions.ts';
import { type AccessoryEffectOption } from '../calculation/equipment-effects.ts';
import { loadGameData, readJson, escapeHtml as h, formatNumber as fmt } from './data.ts';
import { parseStateValue, readState, readBaseline, resolveBossDefenseInput, normalizePortraitAwakeningValues as normalizePortraitValues, normalizeTranscendenceSkillDamageShare, type LoadoutState } from './state.ts';
import { upgradeCatalogState } from './legacy-catalog.ts';
import { codeForFieldId } from './field-ids.ts';
import { createTransferLoader } from './loadout-transfer-loader.ts';
import { normalizeOptionalEffectValues, isUnrelatedEffectValue, normalizeNephronMagazineSelections, normalizeBossHealthCondition, DEFAULT_BOSS_HEALTH_CONDITION } from './state.ts';
import { equipmentDefenseRates, evaluateLoadout as evaluateLoadoutBase, projectDamage as projectDamageBase } from './projection.ts';
import { updateLoadoutDefense } from '../calculation/loadout-engine.ts';
import { createBattleDefenseStore } from './battle-defense-state.ts';
import { createBattleDefenseEditor } from './battle-defense-ui.ts';
import { createBaselineEvaluationCache } from './baseline-evaluation.ts';
import { createAttributeEquivalencePanel } from './attribute-equivalence-ui.ts';
import { createDisclosurePreferences } from './disclosure-preferences.ts';
import { compareLoadoutResults } from './calculation-comparison.ts';
import { renderCalculationComparisonHtml } from './calculation-comparison-view.ts';
import { createPicker, updatePicker, replacePickerOptions, disposePickers, type PickerOption } from './picker.ts';
import { circuitBoardRowsField, readCircuitBoardRows, serializeCircuitBoardRows, normalizeCircuitPercentage } from './circuit-board-rows.ts';
import { renderSlotContent, updateSlotState, renderEquipmentHeading, createEditorSection, attributeValueGrid, statusLabels } from './equipment-workspace.ts';
import { createCatalogIndexScope } from './catalog-index.ts';
import { canonicalizeNumber, preventScientificNotation } from './numeric-input.ts';
import { classCodeInput } from './class-code.ts';
import { resolveUnsignedInteger, sanitizeUnsignedInteger } from './direct-input.ts';
import { configurationStatesEqual, historyShortcutAction, LoadoutHistory, sealBaseline } from './history.ts';
import { takeIceOptimizerHandoff, type IceOptimizerHandoff } from './ice-optimizer-handoff.ts';

const visibleNumberFormatter = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 3 });
const twoDecimalFormatter = new Intl.NumberFormat('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 2 });


async function start() {
  const data = await loadGameData();
  const battleDefense = createBattleDefenseStore(window);
  const evaluateLoadout = (game: typeof data, loadout: LoadoutState, rates = true, input = false) => evaluateLoadoutBase(game, loadout, rates, input, battleDefense.rate, battleDefense.defenseIgnoreAdditive);
  const projectDamage = (game: typeof data, loadout: LoadoutState) => projectDamageBase(game, loadout, battleDefense.rate, battleDefense.defenseIgnoreAdditive);
  // This page loads GameData once. Controls/import/history change state, never this data.
  // A future in-session data/parameter refresh must replace this revision token.
  const calculationDataRevision = Symbol('loaded-game-data');
  const catalogIndex = createCatalogIndexScope().get(data, calculationDataRevision);
  const spiritClassInput = classCodeInput(catalogIndex.spiritClassCodes);
  const renderResultCards = createResultCardsView(data, visibleNumberFormatter, catalogIndex.classById, calculationIssue);
  const baselineEvaluationCache = createBaselineEvaluationCache();
  const sampleId = new URLSearchParams(location.search).get('sample');
  if (sampleId !== null && !/^[a-z0-9-]+$/.test(sampleId)) throw new RangeError('驗算範例名稱無效。');
  const sampleMode = sampleId !== null;
  const profileDraft = new ProfileDraft(undefined, sampleMode);
  let refreshProfiles = () => {};
  const savedLoadoutAtStartup = profileDraft.loadoutRaw;
  const initialState = sampleMode
    ? parseStateValue(await readJson<LoadoutState>(`examples/${sampleId}.json`))
    : readState(catalogIndex.activeClasses[0]?.id ?? 'DaB', savedLoadoutAtStartup);
  if (!initialState) throw Error('範例配裝格式無效。');
  const state = sampleMode ? upgradeCatalogState(initialState) : initialState;
  const identity = catalogIdentity(data);
  const skillPreferencesKey = 'damage-calculator.class-skill-version-preferences.v1';
  const skillPreferences = (() => {
    if (!sampleMode) {
      try {
        return normalizeClassSkillVersions(JSON.parse(localStorage.getItem(skillPreferencesKey) ?? 'null')) ?? {};
      } catch { /* Keep preferences in memory if storage is unavailable. */ }
    }
    return {};
  })() as Record<string, boolean>;
  let baseline = sampleMode ? null : readBaseline(profileDraft.baselineRaw);
  assertCatalogSelections(data, state.values);
  if (baseline) assertCatalogSelections(data, baseline.values);
  const saveState = (value: LoadoutState, isBaseline = false) => profileDraft.write(isBaseline ? state : value, isBaseline ? value : baseline);
  const startupEngravingFields = clearInvalidWeaponEngravingFields(state.values);
  const baselineEngravingFields = baseline ? clearInvalidWeaponEngravingFields(baseline.values) : [];
  state.transcendenceSkillDamageSharePct = normalizeTranscendenceSkillDamageShare(state.transcendenceSkillDamageSharePct);
  const normalizePortraitAwakeningValues = (target: LoadoutState) => normalizePortraitValues(target.values, data.otherEffects.portraitAwakening);
  const startupPortraitAwakeningNormalized = normalizePortraitAwakeningValues(state);
  const clearInvalidAccessoryAppraisals = (target: LoadoutState) => normalization.clearInvalidAccessoryAppraisals(data, target);
  const startupInvalidAccessoryAppraisalFields = clearInvalidAccessoryAppraisals(state);
  const clearDuplicateTransformationChoices = (target: LoadoutState) => normalization.clearDuplicateTransformationChoices(data, target);
  const startupDuplicateTransformationFields = clearDuplicateTransformationChoices(state);
  const startupTransformationValues = normalizeTransformationValues(data.transformations, state.values);
  const clearDuplicateNephronTransformationChoices = (target: LoadoutState) => normalization.clearDuplicateNephronTransformationChoices(data, target);
  const startupDuplicateNephronTransformationFields = clearDuplicateNephronTransformationChoices(state);
  const startupDuplicateNephronMagazineFields = normalizeNephronMagazineSelections(state.values, catalogIndex);
  const startupOptionalEffectsNormalized = normalizeOptionalEffectValues(state.values, catalogIndex);
  const repairedFields = startupEngravingFields.length || baselineEngravingFields.length
    || startupTransformationValues.changed || startupPortraitAwakeningNormalized
    || startupDuplicateTransformationFields.length || startupDuplicateNephronTransformationFields.length
    || startupInvalidAccessoryAppraisalFields.length || startupDuplicateNephronMagazineFields.changed;
  let repairedBaseline = false;
  if (baseline) {
    const baselineTransformValues = normalizeTransformationValues(data.transformations, baseline.values);
    if (baselineTransformValues.messages.length) startupTransformationValues.messages.push('比較基準：' + baselineTransformValues.messages.join(' '));
    const normalizedBaselinePortraitAwakening = normalizePortraitAwakeningValues(baseline);
    const clearedBaselineMagazines = normalizeNephronMagazineSelections(baseline.values, catalogIndex);
    const clearedBaselineTransformations = clearDuplicateNephronTransformationChoices(baseline);
    const normalizedBaselineOptionalEffects = normalizeOptionalEffectValues(baseline.values, catalogIndex);
    repairedBaseline = baselineTransformValues.changed || normalizedBaselineOptionalEffects
      || normalizedBaselinePortraitAwakening || clearedBaselineMagazines.changed || clearedBaselineTransformations.length > 0;
    sealBaseline(baseline);
  }
  // A draft transaction already covers both loadouts. Keep preset defaults transient
  // for repairs that historically only saved the pre-preset fields.
  const persistPreset = startupOptionalEffectsNormalized || repairedBaseline;
  if (!sampleMode && repairedFields && !persistPreset) saveState(state);
  const applyWeaponMagicStonePreset = (grade: string, overwrite = false) => normalization.applyWeaponMagicStonePreset(data, state, grade, overwrite);
  applyWeaponMagicStonePreset(String(state.values[data.weaponGrades.settingKey] ?? ''));
  if (!sampleMode && persistPreset) saveState(state);
  let baselineIsValid = false;
  const history = new LoadoutHistory(state);
  let optimizerApplyMessage = '';
  let optimizerApplied = false;
  if (!sampleMode) {
    const pending = (() => { try { return takeIceOptimizerHandoff(); } catch { return null; } })();
    if (pending !== null) {
      const request = pending as Partial<IceOptimizerHandoff>;
      const selections = identity.rightIceSelections;
      const fields = selections.map(entry => entry.selectionField);
      const version = document.querySelector<HTMLMetaElement>('meta[name="game-data-url"]')?.content.split('/').pop() ?? '';
      const validChoices = request.choices && typeof request.choices === 'object'
        && Object.keys(request.choices).length === fields.length
        && fields.every(field => {
          const choice = request.choices?.[field];
          return choice === '' || typeof choice === 'string' && !!identity.itemForField(field, choice);
        });
      const validSets = Array.isArray(request.seriesIds)
        && request.seriesIds.length <= data.rightIceSets.maxSelectedSets
        && request.seriesIds.every(name => typeof name === 'string'
          && data.rightIceSets.effects.some(effect => effect.seriesId === name))
        && new Set(request.seriesIds).size === request.seriesIds.length;
      if (request.format !== 'ice-optimizer-selection' || request.version !== 2
        || !savedLoadoutAtStartup || request.baseRaw !== savedLoadoutAtStartup
        || !version || request.dataRevision !== version || !validChoices || !validSets
        || (request.externalDefenseBreakRate ?? 0) !== battleDefense.rate
        || (request.defenseIgnoreAdditive ?? 0) !== battleDefense.defenseIgnoreAdditive
        || typeof request.expectedDamage !== 'number' || !Number.isFinite(request.expectedDamage)) {
        optimizerApplyMessage = '冰裝搜尋結果已過期或資料不完整；原配裝保持不變，請重新搜尋。';
      } else {
        const values = { ...state.values, ...request.choices };
        for (const [index, field] of data.rightIceSets.selectionFields.entries()) values[field] = request.seriesIds![index] ?? '';
        const candidate = { ...state, values };
        try {
          const actual = projectDamage(data, candidate).result.finalDamage.finalDamage;
          if (Math.abs(actual - request.expectedDamage) > Math.max(1e-6, Math.abs(actual) * 1e-12)) {
            optimizerApplyMessage = '冰裝結果與目前計算資料不一致；原配裝保持不變，請重新搜尋。';
          } else {
            Object.assign(state.values, values);
            optimizerApplied = true;
          }
        } catch {
          optimizerApplyMessage = '冰裝結果無法套用至目前配裝；原配裝保持不變。';
        }
      }
    }
  }
  let selected = data.layout.slots.find(slot => slot.weapon)!;
  type BeastAccessorySlotId = 'headwear' | 'armor' | 'necklace' | 'ring-one' | 'ring-two';
  type BeastManualCategory = keyof typeof data.masterBeast.customAttributeOptions;
  let selectedBeastSlotId: BeastAccessorySlotId | null = null;
  const beastAccessorySlots: readonly {
    id: BeastAccessorySlotId; label: string; icon: string;
    fixedFields?: readonly [string, string]; stoneFields?: readonly [string, string]; stoneCategory?: BeastManualCategory;
    mirrorFields: readonly (readonly [string, string])[];
  }[] = [
    { id: 'headwear', label: '頭飾', icon: 'hair', fixedFields: ['MasterBeast.Head.Option1', 'MasterBeast.Head.Option2'], stoneFields: ['MasterBeast.Head.CustomAttribute', 'MasterBeast.Head.CustomValue'], stoneCategory: 'head', mirrorFields: [['MasterBeast.Head.Mirror.1.Attribute', 'MasterBeast.Head.Mirror.1.Value'], ['MasterBeast.Head.Mirror.2.Attribute', 'MasterBeast.Head.Mirror.2.Value'], ['MasterBeast.Head.Mirror.3.Attribute', 'MasterBeast.Head.Mirror.3.Value']] },
    { id: 'armor', label: '盔甲', icon: 'upper', mirrorFields: [['MasterBeast.Armor.Mirror.1.Attribute', 'MasterBeast.Armor.Mirror.1.Value'], ['MasterBeast.Armor.Mirror.2.Attribute', 'MasterBeast.Armor.Mirror.2.Value'], ['MasterBeast.Armor.Mirror.3.Attribute', 'MasterBeast.Armor.Mirror.3.Value']] },
    { id: 'necklace', label: '項鍊', icon: 'necklace', stoneFields: ['MasterBeast.Necklace.CustomAttribute', 'MasterBeast.Necklace.CustomValue'], stoneCategory: 'necklace', mirrorFields: [['MasterBeast.Necklace.Mirror.1.Attribute', 'MasterBeast.Necklace.Mirror.1.Value'], ['MasterBeast.Necklace.Mirror.2.Attribute', 'MasterBeast.Necklace.Mirror.2.Value'], ['MasterBeast.Necklace.Mirror.3.Attribute', 'MasterBeast.Necklace.Mirror.3.Value']] },
    { id: 'ring-one', label: '指環 1', icon: 'ring', fixedFields: ['MasterBeast.Ring1.Option1', 'MasterBeast.Ring1.Option2'], stoneFields: ['MasterBeast.Ring1.CustomAttribute', 'MasterBeast.Ring1.CustomValue'], stoneCategory: 'ring', mirrorFields: [['MasterBeast.Ring1.Mirror.1.Attribute', 'MasterBeast.Ring1.Mirror.1.Value'], ['MasterBeast.Ring1.Mirror.2.Attribute', 'MasterBeast.Ring1.Mirror.2.Value'], ['MasterBeast.Ring1.Mirror.3.Attribute', 'MasterBeast.Ring1.Mirror.3.Value']] },
    { id: 'ring-two', label: '指環 2', icon: 'ring', fixedFields: ['MasterBeast.Ring2.Option1', 'MasterBeast.Ring2.Option2'], stoneFields: ['MasterBeast.Ring2.CustomAttribute', 'MasterBeast.Ring2.CustomValue'], stoneCategory: 'ring', mirrorFields: [['MasterBeast.Ring2.Mirror.1.Attribute', 'MasterBeast.Ring2.Mirror.1.Value'], ['MasterBeast.Ring2.Mirror.2.Attribute', 'MasterBeast.Ring2.Mirror.2.Value'], ['MasterBeast.Ring2.Mirror.3.Attribute', 'MasterBeast.Ring2.Mirror.3.Value']] },
  ];
  const app = document.querySelector<HTMLElement>('#app')!;
  app.innerHTML = `<section class="workbench"><header class="workspace-heading"><div class="workspace-intro"><h1>裝備傷害比較</h1><a class="workspace-jump" href="#equipment-config-heading">前往裝備配置</a><p class="workspace-summary">比較配裝的理論最高傷害，不計冷卻與動作速度。</p></div></header>
      <section class="battle-panel">
        <div class="panel-heading"><h2>關卡設定</h2></div>
        <div class="battle-inputs">
          <div class="character-settings"><div id="class-picker"></div></div>
          <div id="battle-settings" class="battle-fields"></div>
        </div>
        <span id="save-status" role="status"></span>
        <span id="transfer-status" role="status" aria-live="polite"></span>
      </section>
      <div class="damage-toolbar">
        <div id="equipment-damage-summary" class="equipment-damage-summary" aria-live="polite"></div>
        <div class="toolbar-actions">
          <div class="history-actions" role="group" aria-label="操作歷史"></div>
          <div class="baseline-buttons" role="group" aria-label="比較基準">
            <button id="restore-baseline" type="button" aria-label="還原至比較基準配置" disabled>還原至<span>比較基準</span></button>
            <button id="baseline" type="button" title="保存目前完整配置作為比較基準；不會改動操作歷史">設為<span>比較基準</span></button>
          </div>
          <div class="mobile-transfer-actions" role="group" aria-label="配置匯入與匯出" hidden></div>
        </div>
      </div>
      <div class="equipment-workspace"><section class="equipment-panel"><div class="panel-heading"><h2 id="equipment-config-heading" class="site-inpage-target" tabindex="-1">裝備配置</h2><a class="site-inpage-link" href="#damage-detail-heading">查看傷害明細</a></div><div class="canvas-scroll"><div class="equipment-canvas"><span class="group-label costume-label">連身時裝</span><span class="group-label left-label">左冰</span><span class="group-label inner-label">內裝左四</span><span class="group-label weapon-label">冰武 / 武器</span><span class="group-label right-label">右冰</span><span class="group-label accessory-label">飾品</span><span class="group-label beast-label">聖獸飾品</span><div id="title-input" data-equipment-fields class="canvas-title-input"></div><div id="slots"></div><div id="beast-accessory-fields" class="gear-beast-slots" aria-label="聖獸飾品配置"></div></div></div><section class="right-ice-set-area"><div class="beast-accessories-heading"><h3>右冰套效</h3><span>最多選擇 ${data.rightIceSets.maxSelectedSets} 套</span></div><div id="right-ice-set-selectors" data-equipment-fields class="right-ice-set-selectors"></div></section><div class="beast-accessories-area"><div class="beast-accessories-heading"><h3>聖獸效果設定</h3></div><div id="master-beast-controls" data-equipment-fields class="master-beast-controls"></div></div></section><div id="inspector-backdrop" class="inspector-backdrop" aria-hidden="true"></div><aside id="inspector" data-equipment-fields class="inspector" aria-label="部位設定"></aside></div><details class="global-source-panel weapon-magic-stone-panel"><summary>武器魔力石</summary><div id="weapon-magic-stone-fields" data-equipment-fields></div></details><details id="global-source-settings" class="global-source-panel"><summary>其他效果來源設定</summary><p class="panel-note">未列在此處的特殊條件或 Buff／Debuff 尚未納入計算。</p><div id="global-source-fields"></div></details><section class="results-panel"><div class="panel-heading"><h2>目前填寫的屬性</h2><span id="comparison-label"></span></div><p class="panel-note">包含裝備、冰裝、飾品、聖獸、關卡、效果設定等所有已填入的屬性加總</p><div id="results" aria-live="polite"></div><section class="damage-panel"><div class="panel-heading"><h2 id="damage-detail-heading" class="site-inpage-target" tabindex="-1">攻擊與最終傷害</h2><a class="site-inpage-link" href="#equipment-config-heading">返回裝備配置</a></div><div id="damage-result" aria-live="polite"></div><details class="calculation-inspection-panel"><summary>計算結果驗算</summary><div class="calculation-inspection-content"><div id="calculation-comparison" class="calculation-comparison" aria-live="polite"><p>先點選「設為比較基準」保存目前配置，表格就會比較基準與目前配裝。</p></div><div id="calculation-details"></div></div></details></section></section></section>`;
  const disclosurePreferences = createDisclosurePreferences(document);
  const resultsPanel = app.querySelector<HTMLElement>('.results-panel')!;
  const resultsDisclosure = document.createElement('details');
  resultsDisclosure.className = resultsPanel.className;
  resultsDisclosure.dataset.disclosureKey = 'filled-attributes';
  resultsDisclosure.open = true;
  const resultsSummary = document.createElement('summary');
  resultsSummary.textContent = '目前填寫的屬性';
  const resultsHeading = resultsPanel.querySelector<HTMLElement>(':scope > .panel-heading')!;
  const comparisonLabel = resultsHeading.querySelector<HTMLElement>('#comparison-label')!;
  resultsPanel.querySelector<HTMLElement>(':scope > .panel-note')!.append(' ', comparisonLabel);
  resultsHeading.remove();
  resultsDisclosure.append(resultsSummary, ...resultsPanel.childNodes);
  resultsPanel.replaceWith(resultsDisclosure);
  for (const [selector, key] of [
    ['.weapon-magic-stone-panel', 'weapon-magic-stone'],
    ['#global-source-settings', 'global-sources'],
    ['.calculation-inspection-panel', 'calculation-inspection'],
    ['.site-credits-notes', 'site-credits'],
  ] as const) document.querySelector<HTMLDetailsElement>(selector)!.dataset.disclosureKey = key;
  const defenseEditor = createBattleDefenseEditor(battleDefense, new URL(app.querySelector<HTMLAnchorElement>('a[href*="buff-simulator"]')?.href ?? new URL('./buff-simulator/', location.href).href));
  defenseEditor.root.id = 'battle-defense-context';
  const battlePanel = app.querySelector<HTMLElement>('.battle-panel')!;
  battlePanel.after(defenseEditor.root);
  const saveStatus = battlePanel.querySelector<HTMLElement>('#save-status')!;
  const transferStatus = battlePanel.querySelector<HTMLElement>('#transfer-status')!;
  defenseEditor.root.open = disclosurePreferences.preferredOpen('battle-defense-context', false);
  battleDefense.subscribeCalculation(() => renderResults(true));
  const attributeEquivalence = createAttributeEquivalencePanel(data.attributes.attributes);
  app.querySelector<HTMLElement>('.results-panel')!.after(attributeEquivalence.root);
  const benefitShortcut = document.createElement('button');
  benefitShortcut.type = 'button';
  benefitShortcut.className = 'benefit-shortcut';
  benefitShortcut.textContent = '屬性效益排行';
  benefitShortcut.setAttribute('aria-controls', 'benefit-panel');
  app.querySelector('#equipment-config-heading')!.after(benefitShortcut);
  const benefit = mountAttributeBenefit(data.attributes.attributes, benefitShortcut,
    () => JSON.stringify([state, battleDefense.rate, battleDefense.defenseIgnoreAdditive]));
  const canvasScroll = app.querySelector<HTMLElement>('.canvas-scroll')!;
  const canvasNav = document.createElement('div');
  canvasNav.className = 'canvas-navigation';
  canvasNav.innerHTML = `<div role="group" aria-label="切換裝備檢視區域">
    <button type="button" data-position="0"><span aria-hidden="true">‹</span> 左冰・內裝</button>
    <button type="button" data-position="0.5">聖獸</button>
    <button type="button" data-position="1">右冰・飾品・武器 <span aria-hidden="true">›</span></button>
  </div>`;
  for (const button of canvasNav.querySelectorAll('button')) {
    button.addEventListener('click', () => {
      const travel = canvasScroll.scrollWidth - canvasScroll.clientWidth;
      canvasScroll.scrollTo({ left: travel * Number(button.dataset.position),
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    });
  }
  canvasScroll.before(canvasNav);
  const skillShareControl = createSkillShareControl(
    () => state.transcendenceSkillDamageSharePct,
    value => { state.transcendenceSkillDamageSharePct = value; },
    () => update(),
  );
  battlePanel.querySelector('.character-settings')!.append(skillShareControl.root);
  const renderSkillDamageShare = skillShareControl.render;
  const inspectorPanel = document.querySelector<HTMLElement>('#inspector')!;
  const inspectorBackdrop = document.querySelector<HTMLElement>('#inspector-backdrop')!;
  const toolbarActions = app.querySelector<HTMLElement>('.toolbar-actions')!;
  const mobileInspectorQuery = window.matchMedia('(max-width: 700px)');
  const suspendedEditorBackground = new Set<HTMLElement>();
  const suspendMobileEditorBackground = () => {
    const activeBranches = new Set<HTMLElement>();
    for (const active of [inspectorPanel, toolbarActions, inspectorBackdrop]) {
      for (let node: HTMLElement | null = active; node && node !== document.body; node = node.parentElement) {
        activeBranches.add(node);
      }
    }
    const parents = new Set([...activeBranches].map(branch => branch.parentElement!));
    for (const parent of parents) {
      for (const sibling of parent.children) {
        if (!(sibling instanceof HTMLElement) || activeBranches.has(sibling) || sibling.inert ||
          sibling.matches('dialog')) continue;
        // Page-level dialogs manage their own focus when opened by the toolbar or Picker.
        sibling.inert = true;
        suspendedEditorBackground.add(sibling);
      }
    }
  };
  const closeMobileInspector = () => {
    document.body.classList.remove('mobile-inspector-open');
    for (const area of suspendedEditorBackground) area.inert = false;
    suspendedEditorBackground.clear();
    inspectorPanel.removeAttribute('role');
    inspectorBackdrop.hidden = true;
    const trigger = selectedBeastSlotId
      ? [...document.querySelectorAll<HTMLElement>('#beast-accessory-fields [data-beast-slot-id]')].find(button => button.dataset.beastSlotId === selectedBeastSlotId)
      : [...document.querySelectorAll<HTMLElement>('#slots [data-slot-id]')].find(button => button.dataset.slotId === selected.id);
    if (mobileInspectorQuery.matches || !toolbarActions.contains(document.activeElement)) trigger?.focus();
    if (mobileInspectorQuery.matches) {
      disposeInspector();
      inspectorPanel.replaceChildren();
    }
  };
  const openInspector = () => {
    if (!mobileInspectorQuery.matches) return renderInspector();
    document.body.classList.add('mobile-inspector-open');
    inspectorPanel.setAttribute('role', 'dialog');
    renderInspector();
    inspectorBackdrop.hidden = false;
    suspendMobileEditorBackground();
    inspectorPanel.querySelector<HTMLButtonElement>('.inspector-close')?.focus();
  };
  inspectorBackdrop.addEventListener('click', closeMobileInspector);
  inspectorPanel.addEventListener('click', event => {
    if (event.target instanceof Element && event.target.closest('.inspector-close')) closeMobileInspector();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && document.body.classList.contains('mobile-inspector-open') &&
      !document.querySelector('dialog[open]')) closeMobileInspector();
  });
  mobileInspectorQuery.addEventListener('change', event => {
    if (event.matches) return;
    if (document.body.classList.contains('mobile-inspector-open')) closeMobileInspector();
    if (!inspectorPanel.childElementCount) renderInspector();
  });
  const baselineButton = toolbarActions.querySelector<HTMLButtonElement>('#baseline')!;
  const restoreBaselineButton = toolbarActions.querySelector<HTMLButtonElement>('#restore-baseline')!;
  const historyActions = toolbarActions.querySelector<HTMLElement>('.history-actions')!;
  const mobileTransferActions = toolbarActions.querySelector<HTMLElement>('.mobile-transfer-actions')!;
  const makeHistoryButton = (id: string, glyph: string, label: string, shortcut: string, ariaShortcuts: string) => {
    const button = document.createElement('button');
    button.id = id;
    button.type = 'button';
    button.disabled = true;
    button.title = `${label}（${shortcut}）`;
    button.setAttribute('aria-label', `${label}（${shortcut}）`);
    button.setAttribute('aria-keyshortcuts', ariaShortcuts);
    button.innerHTML = `<span class="history-action-glyph" aria-hidden="true">${h(glyph)}</span><span>${h(label)}</span>`;
    return button;
  };
  const undoButton = makeHistoryButton('undo', '↶', '復原', 'Ctrl+Z / ⌘Z', 'Control+Z Meta+Z');
  const redoButton = makeHistoryButton('redo', '↷', '重做', 'Ctrl+Y / Ctrl+Shift+Z / ⌘Y / ⌘Shift+Z', 'Control+Y Control+Shift+Z Meta+Y Meta+Shift+Z');
  historyActions.append(undoButton, redoButton);
  // The mobile inspector makes the summary inert. Its actions stay interactive
  // as a sibling outside the sticky stacking context.
  const damageToolbar = app.querySelector<HTMLElement>('.damage-toolbar')!;
  const placeActions = () => {
    const focused = document.activeElement;
    const mobile = mobileInspectorQuery.matches;
    mobileTransferActions.hidden = !mobile;
    if (mobile) {
      damageToolbar.after(toolbarActions);
      toolbarActions.append(redoButton);
    } else {
      damageToolbar.append(toolbarActions);
      historyActions.append(redoButton);
    }
    if (focused instanceof HTMLElement && toolbarActions.contains(focused)) {
      const next = !mobile && mobileTransferActions.contains(focused) ? baselineButton : focused;
      next.focus({preventScroll: true});
    }
  };
  mobileInspectorQuery.addEventListener('change', placeActions);
  placeActions();

  if (sampleMode) {
    app.querySelector('.workspace-heading')!.insertAdjacentHTML('afterend', '<p class="sample-banner">已載入驗算範例。這個分頁的調整不會覆蓋你原本儲存在瀏覽器的配裝。</p>');
    document.querySelector('footer')!.textContent = '這個分頁使用驗算範例；調整只保留至關閉或重新整理頁面。';
    saveStatus.textContent = '驗算範例模式';
  }
  if (startupDuplicateTransformationFields.length) {
    transferStatus.textContent = `已清除舊配裝中的重複武器變換詞條（${startupDuplicateTransformationFields.length} 個欄位）。`;
  }
  if (startupInvalidAccessoryAppraisalFields.length) {
    transferStatus.textContent = `已清除不符合目前裝備的鑑定選項（${startupInvalidAccessoryAppraisalFields.length} 個欄位）。`;
  }
  const val = (fieldId: string) => String(state.values[fieldId] ?? '');
  if (startupEngravingFields.length) startupTransformationValues.messages.push(`已清除配裝中無效或重複的刻印石欄位：${startupEngravingFields.join('、')}。`);
  if (baselineEngravingFields.length) startupTransformationValues.messages.push(`已清除比較基準中無效或重複的刻印石欄位：${baselineEngravingFields.join('、')}。`);
  if (startupTransformationValues.messages.length) transferStatus.textContent = startupTransformationValues.messages.join(' ');
  const summary = createEquipmentStatSummary(data.attributes.attributes);
  const pickerChoices = createPickerChoices(catalogIndex, summary);
  const { options, magicStoneChoices, validationChoices } = pickerChoices;
  const headCooldownStoneChoices = headCooldownStoneRolls.map(value => ({ value: String(value), label: `${value}%` }));
  const titleChoices = data.otherEffects.titles.map(({id, name}) => ({value: id, label: name}));
  const classPickerChoices = Object.freeze(catalogIndex.activeClasses.map(entry => Object.freeze({ value: entry.id, label: entry.name })));
  const equipmentPickerChoices = new Map<string, readonly PickerOption[]>();
  const growthChoices = new Map<string, readonly PickerOption[]>();
  const orderedEquipmentItems = new Map<string, ReturnType<typeof catalogIndex.equipmentItems>>();
  const refreshHistoryControls = () => {
    refreshProfiles();
    const canRestore = Boolean(baseline && baselineIsValid && !history.matches(baseline));
    const restoreTitle = !baseline
      ? '請先設定比較基準'
      : !baselineIsValid
        ? '已保存的基準配置無法套用目前資料，請重新設定基準'
      : canRestore ? '一鍵還原至比較基準（可用復原撤銷）' : '目前配置已與基準一致';
    const focused = document.activeElement;
    undoButton.toggleAttribute('disabled', !history.canUndo);
    redoButton.toggleAttribute('disabled', !history.canRedo);
    restoreBaselineButton.toggleAttribute('disabled', !canRestore);
    if (restoreBaselineButton.title !== restoreTitle) restoreBaselineButton.title = restoreTitle;
    if (focused === undoButton && undoButton.disabled) redoButton.focus({preventScroll: true});
    if (focused === redoButton && redoButton.disabled) undoButton.focus({preventScroll: true});
    if (focused === restoreBaselineButton && restoreBaselineButton.disabled) baselineButton.focus({preventScroll: true});
  };
  const bossHealthCondition = () => state.bossHealthCondition ?? DEFAULT_BOSS_HEALTH_CONDITION;
  const isLowerwearAveraging = () => state.lowerwearAlternativeEnabled && !bossHealthCondition().enabled;
  const alternateLowerwearAvailable = () => state.lowerwearAlternativeEnabled
    || bossHealthCondition().enabled && bossHealthCondition().lowerwear === 'lowerwearB';
  const lowerwearConditionalCircuitConflict = (): string | null => {
    if (!isLowerwearAveraging()) return null;
    const lowerwear = data.circuits.inputs.find(slot => slot.slot === "lowerwear");
    const alternative = data.circuits.inputs.find(slot => slot.slot === "lowerwearAlternative");
    if (!lowerwear || !alternative) return null;
    const conditionalAttributes = new Set(["強者%", "排熱%"]);
    const lowerwearAttributes = new Set(readCircuitBoardRows(state.values, lowerwear.attributeField, lowerwear.valueField)
      .map(row => row.attribute).filter(attribute => conditionalAttributes.has(attribute)));
    return readCircuitBoardRows(state.values, alternative.attributeField, alternative.valueField)
      .find(row => lowerwearAttributes.has(row.attribute))?.attribute ?? null;
  };
  const circuitAttributeOptions = (slot: (typeof data.circuits.inputs)[number], rows: ReturnType<typeof readCircuitBoardRows>, rowIndex: number) => {
    if (!isLowerwearAveraging() || (slot.slot !== "lowerwear" && slot.slot !== "lowerwearAlternative")) return options(slot.attributeOptions);
    const peerSlot = slot.slot === "lowerwear" ? "lowerwearAlternative" : "lowerwear";
    const peer = data.circuits.inputs.find(entry => entry.slot === peerSlot);
    const conditionalAttributes = new Set(["強者%", "排熱%"]);
    const peerAttributes = new Set(peer
      ? readCircuitBoardRows(state.values, peer.attributeField, peer.valueField).map(row => row.attribute)
      : []);
    const currentAttribute = rows[rowIndex]?.attribute;
    const names = slot.attributeOptions.filter(name =>
      !conditionalAttributes.has(name) || !peerAttributes.has(name) || name === currentAttribute);
    return options(names);
  };
  const lowerwearConditionalChipConflict = (): string | null => {
    if (!isLowerwearAveraging()) return null;
    const lowerwear = data.chipSlots.slots.find(slot => slot.id === "lowerwear");
    const alternative = data.chipSlots.slots.find(slot => slot.id === "lowerwearAlternative");
    if (!lowerwear || !alternative) return null;
    const selected = val(lowerwear.attributeField);
    return selected === val(alternative.attributeField) && (selected === "chip-strongerPct" || selected === "chip-heatPct") ? catalogLabel(data, lowerwear.attributeField, selected) : null;
  };
  const chipAttributeOptions = (slot: (typeof data.chipSlots.slots)[number]) => {
    const chipChoices = (ids: readonly string[]) => ids.map(value => ({value, label: catalogLabel(data, slot.attributeField, value)}));
    const chipNames = catalogIndex.resolveFieldChoices(slot.attributeField, state.values) as readonly string[];
    if (!isLowerwearAveraging() || (slot.id !== "lowerwear" && slot.id !== "lowerwearAlternative")) return chipChoices(chipNames);
    const peerId = slot.id === "lowerwear" ? "lowerwearAlternative" : "lowerwear";
    const peer = data.chipSlots.slots.find(entry => entry.id === peerId);
    const peerAttribute = peer ? val(peer.attributeField) : "";
    const blocked = peerAttribute === "chip-strongerPct" || peerAttribute === "chip-heatPct";
    return chipChoices(blocked ? chipNames.filter(name => name !== peerAttribute) : chipNames);
  };
  const renderedHtml = new WeakMap<Element, string>();
  const writeHtml = (target: Element, html: string, preserveDetails = false) => {
    if (renderedHtml.get(target) === html) return;
    const detailKey = (detail: HTMLDetailsElement) => detail.dataset.disclosureKey
      ?? detail.querySelector('summary span')?.textContent ?? detail.querySelector('summary')?.textContent ?? '';
    const prior = preserveDetails ? new Map([...target.querySelectorAll<HTMLDetailsElement>('details')]
      .map(detail => [detailKey(detail), detail.open] as const)) : null;
    target.innerHTML = html; renderedHtml.set(target, html);
    if (html.includes('<details')) disclosurePreferences.restore(target);
    if (prior) target.querySelectorAll<HTMLDetailsElement>('details').forEach(detail => {
      const key = detailKey(detail);
      if (prior.has(key)) detail.open = prior.get(key)!;
    });
  };
  const toggleClass = (node: HTMLElement, name: string, enabled: boolean) => {
    if (node.classList.contains(name) !== enabled) node.classList.toggle(name, enabled);
  };
  const beastButtons = new Map<string, HTMLButtonElement>();
  const rightIceFields = new Set(identity.rightIceSelections.map(entry => entry.selectionField));
  const rightIceSetEffectIndexes = new Map<string, number>();
  const selectedEffects: string[] = [];
  const progressChoices = equipmentProgressChoiceFields(catalogIndex);
  // Both pants can affect each other's progress. A set selection changes the
  // badge on every matching right-ice slot, even when its item stays the same.
  const pants = data.layout.slots.filter(slot => slot.innerwearId === 'lowerwear' || slot.innerwearId === 'lowerwearAlternative');
  const pantsFields = pants.flatMap(slot => equipmentProgressFields(slot, catalogIndex));
  const slotViews = data.layout.slots.map(slot => {
    const isPants = pants.includes(slot);
    const dependencies = isPants ? pantsFields : equipmentProgressFields(slot, catalogIndex);
    const hasBadge = slot.group === 'rightIce' || slot.group === 'iceWeapon';
    return { slot, fields: dependencies, isPants, hasBadge, badge: undefined as number | undefined,
      button: null as HTMLButtonElement | null, displayed: new Array<string | number | undefined>(dependencies.length) };
  });
  let displayedAveraging: boolean, displayedAlternate: boolean;
  function refreshSlots() {
    const averaging = isLowerwearAveraging(), alternate = alternateLowerwearAvailable();
    const modeChanged = displayedAveraging !== averaging || displayedAlternate !== alternate;
    const badgeChange = data.rightIceSets.selectionFields.some((field, i) => val(field) !== selectedEffects[i]);
    if (badgeChange) {
      rightIceSetEffectIndexes.clear();
      data.rightIceSets.selectionFields.forEach((field, i) => {
        const id = selectedEffects[i] = val(field);
        if (id && !rightIceSetEffectIndexes.has(id)) rightIceSetEffectIndexes.set(id, i + 1);
      });
    }
    const changed = slotViews.filter(({ slot, fields, button, isPants, displayed, hasBadge, badge }) => !button
      || (modeChanged && (isPants || slot.enabledBy))
      || fields.some((id, i) => displayed[i] !== state.values[id])
      || (badgeChange && hasBadge && slot.selectionField && badge !== rightIceSetEffectIndexes.get(
        identity.itemForField(slot.selectionField, val(slot.selectionField))?.seriesId ?? '')));
    if (!changed.length) return;
    renderSlots(changed);
    displayedAveraging = averaging;
    displayedAlternate = alternate;
  }
  const beastViews = beastAccessorySlots.map(slot => {
    const fields = [...(slot.fixedFields ?? []), ...(slot.stoneFields ?? []), ...slot.mirrorFields.flat()];
    return { slot, fields, displayed: new Array<string | number | undefined>(fields.length) };
  });
  let displayedColor: LoadoutState['masterBeastSpiritStoneColor'];
  let displayedPotential: string;
  const refreshEquipmentUi = () => {
    refreshSlots();
    const changed = beastViews.filter(({ fields, displayed }) => fields.some((id, i) => displayed[i] !== state.values[id]));
    if (changed.length) renderBeastAccessories(changed);
    if (displayedColor !== state.masterBeastSpiritStoneColor || displayedPotential !== val('MasterBeast.OverallPotential')) renderMasterBeastColorSelector();
  };
  // Groups backed entirely by loadout values can release their fields while closed.
  // Inspector sections with local drafts keep their controls after first use.
  function deferredEditor(panel: HTMLDetailsElement, render: () => void, release?: () => void) {
    disclosurePreferences.restore(panel);
    let mounted = false;
    const sync = (event?: Event) => {
      if (event && !panel.isConnected) return;
      if (!panel.open) {
        if (mounted && release) {
          release();
          mounted = false;
        }
      } else if (!mounted || !event) {
        render();
        mounted = true;
        if (!release) panel.removeEventListener('toggle', sync);
      }
    };
    panel.addEventListener('toggle', sync);
    return () => sync();
  }
  const globalFields = document.getElementById('global-source-fields')!;
  const stoneFields = document.getElementById('weapon-magic-stone-fields')!;
  // The controls register their own field IDs. Retain only the IDs when closed
  // so undo can skip the inspector without retaining detached controls.
  type FieldBindings = Map<string, (() => void) | undefined>;
  const globalBindings: FieldBindings = new Map();
  const stoneBindings: FieldBindings = new Map();
  function bindPickers(root: HTMLElement, bindings: FieldBindings) {
    for (const picker of root.querySelectorAll<HTMLElement>('.picker[data-field-id]')) {
      const id = picker.dataset.fieldId!;
      bindings.set(id, () => updatePicker(picker, val(id), true));
    }
  }
  function releaseFields(root: HTMLElement, bindings: FieldBindings) {
    for (const id of bindings.keys()) bindings.set(id, undefined);
    disposePickers(root);
    root.replaceChildren();
  }
  const syncGlobalInputs = deferredEditor(globalFields.closest('details')!, renderGlobalInputs, clearGlobalInputs);
  const syncWeaponStones = deferredEditor(stoneFields.closest('details')!, renderWeaponMagicStones,
    () => releaseFields(stoneFields, stoneBindings));
  const rightIceInputs = [...rightIceFields, ...data.rightIceSets.selectionFields];
  const displayedIceInputs: string[] = [];
  const refreshRightIceSelectors = () => {
    if (rightIceInputs.some((id, i) => displayedIceInputs[i] !== val(id))) renderRightIceSetSelectors();
  };
  const update = (force = false, persistedImport = false) => {
    if (!persistedImport) {
      normalizeNephronMagazineSelections(state.values, catalogIndex);
      normalizeOptionalEffectValues(state.values, catalogIndex);
    }
    const changed = history.record(state);
    if (!changed && !force) {
      refreshHistoryControls();
      return;
    }
    // Imports report completion (including dropped fields) in the profile manager.
    saveStatus.textContent = persistedImport ? '' : sampleMode ? '驗算範例模式：本頁調整不儲存'
      : saveState(state) ? '已儲存於此裝置' : '此瀏覽器無法儲存設定';
    refreshEquipmentUi(); renderResults();
    refreshHistoryControls();
  };
  const sourceLabel = (sourceId: string) => resolveSourceLabel(sourceId, data, state);
  function calculationIssue(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error ?? '未知錯誤');
    const missingEnhancement = message.match(/Missing enhancement selection: (\S+)/);
    if (missingEnhancement?.[1] === 'Left.Armor.Bottom.ENHC') {
      return '內裝左四的「下衣」尚未選擇強化等級。請點選裝備配置中的「下衣」，填寫「強化」欄位。';
    }
    if (missingEnhancement?.[1] === 'Left.Armor.Shoes.ENHC') {
      return '內裝左四的「鞋子」尚未選擇強化等級。請點選裝備配置中的「鞋子」，填寫「強化」欄位。';
    }
    return message;
  }
  const inspectorPickers = new Map<string, HTMLElement>();
  function setFieldDisabled(picker: HTMLElement, disabled: boolean, hint: string) {
    toggleClass(picker, 'field-disabled', disabled);
    if (disabled) {
      picker.setAttribute('aria-disabled', 'true');
      picker.title = hint;
    } else {
      picker.removeAttribute('aria-disabled');
      picker.removeAttribute('title');
    }
    const input = picker.querySelector('input')!;
    input.disabled = disabled;
    input.placeholder = disabled ? hint : '搜尋或選擇…';
  }
  const field = (parent: HTMLElement, label: string, fieldId: string, choices: readonly PickerOption[], redraw: boolean | (() => void) = false, disabled = false, disabledHint = '請先選擇屬性') => {
    const picker = createPicker(label, choices, val(fieldId), value => {
      if (typeof redraw === 'function' && val(fieldId) === value) return;
      const transformSlot = data.transformations.slots.find(slot => slot.choiceField === fieldId);
      if (transformSlot && state.values[fieldId] === UNRELATED_TRANSFORMATION && value !== UNRELATED_TRANSFORMATION) {
        delete state.values[transformSlot.valueField];
      }
      const beastSkill = beastSkills.find(skill => skill.effect === fieldId || skill.value === fieldId);
      if (beastSkill && val(fieldId) !== value) {
        if (!val(beastSkill.enabled)) {
          const participates = beastSkillParticipates(beastSkill, readBeastSkillSelection(beastSkill, state.values));
          state.values[beastSkill.enabled] = Number(participates);
        }
        if (fieldId === beastSkill.effect) {
          if (beastSkillValueChoices(beastSkill, value)[0] === 0) state.values[beastSkill.value] = 0;
          else delete state.values[beastSkill.value];
        }
      }
      // Clear a roll when switching between the two head spirit stone ranges.
      if (fieldId === 'MasterBeast.Head.CustomAttribute' && val(fieldId) !== value
        && (val(fieldId) === headCooldownStoneAttribute || value === headCooldownStoneAttribute)) {
        const rollField = 'MasterBeast.Head.CustomValue';
        const validRolls = catalogIndex.resolveFieldChoices(rollField, { ...state.values, [fieldId]: value });
        if (!validRolls?.some(roll => String(roll) === val(rollField))) delete state.values[rollField];
      }
      state.values[fieldId] = value;
      if (weaponEngravingSlots.some(slot => slot.effectField === fieldId)) clearInvalidWeaponEngravingFields(state.values);
      if (transformSlot) {
        const cleaned = normalizeTransformationValues(data.transformations, state.values);
        if (cleaned.messages.length) transferStatus.textContent = cleaned.messages.join(' ');
      }
      for (const armor of data.nephronArmor.fields) {
        const transform = armor.transformFields.find(entry => entry.attributeField === fieldId);
        if (transform) delete state.values[transform.valueField];
        if (armor.magazineField === fieldId) delete state.values[armor.magazineLevelField];
      }
      if (data.accessoryEffects.groups.some(group => group.selectionField === fieldId)) {
        const cleared = clearInvalidAccessoryAppraisals(state);
        if (cleared.length) {
          transferStatus.textContent = `已清除不符合目前裝備的鑑定選項（${cleared.length} 個欄位）。`;
        }
      }
      update();
      if (rightIceFields.has(fieldId)) refreshRightIceSelectors();
      if (typeof redraw === 'function') redraw();
      else if (redraw) {
        const opened = [...document.querySelectorAll<HTMLDetailsElement>('#inspector details[open]')].map(node => node.querySelector('summary')!.textContent);
        renderInspector();
        document.querySelectorAll<HTMLDetailsElement>('#inspector details').forEach(node => { node.open = opened.includes(node.querySelector('summary')!.textContent); });
      }
    }, undefined, fieldId.startsWith('MasterBeast.') || progressChoices.has(fieldId));
    picker.dataset.fieldId = fieldId;
    if (!redraw && !disabled && !selectedBeastSlotId && equipmentProgressFields(selected, catalogIndex).includes(fieldId)) {
      inspectorPickers.set(fieldId, picker);
    }
    if (disabled) setFieldDisabled(picker, true, disabledHint);
    parent.append(picker);
    if (isUnrelatedEffectValue(fieldId, state.values, catalogIndex)) updatePicker(picker, '0', true);
    return picker;
  };
  function getEquippedRightIceSetCounts() {
    const counts = new Map<string, number>();
    for (const { selectionField } of identity.rightIceSelections) {
      const seriesId = identity.itemForField(selectionField, val(selectionField))?.seriesId;
      if (seriesId) counts.set(seriesId, (counts.get(seriesId) ?? 0) + 1);
    }
    return counts;
  }
  const rightIcePickers: HTMLElement[] = [];
  function buildRightIceOptions() {
    const bySeries = new Map<string, Map<string, number>>();
    for (const effect of data.rightIceSets.effects) {
      const id = effect.seriesId;
      if (identity.series.get(id)?.manualSelectable === false) continue;
      let descriptions = bySeries.get(id);
      if (!descriptions) bySeries.set(id, descriptions = new Map());
      if (!effect.active || !effect.cooldownReductionPct) continue;
      const label = cooldownDescription(effect.cooldownReductionPct, '技能冷卻');
      descriptions.set(label, Math.min(descriptions.get(label) ?? Infinity, effect.requiredPieces.count));
    }
    return [...bySeries].sort(([a], [b]) => rightIceDisplayGroup(a) - rightIceDisplayGroup(b))
      .map(([value, descriptions]) => {
        const detail = [...descriptions].sort((a, b) => a[1] - b[1])
          .map(([label, pieces]) => `${pieces}set：${label}`).join(' · ');
        return { value, label: identity.series.get(value)!.name, ...(detail ? { detail } : {}) };
      });
  }
  const rightIceOptions = buildRightIceOptions();
  function renderRightIceSetSelectors() {
    const root = document.getElementById('right-ice-set-selectors');
    if (!root) return;
    rightIceInputs.forEach((id, i) => { displayedIceInputs[i] = val(id); });
    const fields = data.rightIceSets.selectionFields;
    const equippedCounts = getEquippedRightIceSetCounts();
    const options = rightIceOptions.map(option => {
      const count = equippedCounts.get(option.value);
      if (!count) return option;
      const detail = `目前選擇 ${count} 件` + (option.detail ? ' · ' + option.detail : '');
      return { ...option, detail };
    }).sort((a, b) => (equippedCounts.get(b.value) ?? 0) - (equippedCounts.get(a.value) ?? 0));
    const selectedNames = fields.map(val);
    const selections = selectedNames.filter(Boolean);
    const used = new Set(selections);
    fields.forEach((fieldId, index) => {
      const selected = selectedNames[index];
      const choices = options.filter(option => option.value === selected || !used.has(option.value));
      let picker = rightIcePickers[index];
      if (!picker) {
        picker = createPicker(`套效選擇 ${index + 1}`, choices, selected, value => {
          if (val(fieldId) === value) return;
          state.values[fieldId] = value;
          update();
          renderRightIceSetSelectors();
        });
        picker.dataset.fieldId = fieldId;
        picker.classList.add('right-ice-set-picker', `right-ice-effect-${index + 1}`);
        root.append(picker);
        rightIcePickers[index] = picker;
      } else replacePickerOptions(picker, choices, selected);
      toggleClass(picker, 'has-selection', !!selected);
    });
    const warning = root.querySelector('.right-ice-selection-warning');
    if (used.size === selections.length) warning?.remove();
    else if (!warning) {
      const message = document.createElement('p');
      message.className = 'input-warning right-ice-selection-warning';
      message.textContent = '同一套裝不可重複選擇；請清除重複項目。';
      root.append(message);
    }
  }
          const numeric = (parent: HTMLElement, label: string, fieldId: string, percentage = true, constraints?: { min?: number; max?: number; step?: number | 'any'; integer?: boolean; bindings?: FieldBindings }, disabled = false, editableDecimal = false) => {
    const wrapper = document.createElement('label'); wrapper.className = 'field'; wrapper.textContent = label;
            const integer = constraints?.integer === true;
            const input = document.createElement('input'); input.type = integer || editableDecimal ? 'text' : 'number'; input.step = integer ? '1' : 'any'; input.placeholder = disabled ? '請先選擇屬性' : '請填寫數值';
            if (integer) {
              const maximum = constraints?.max ?? 999;
              input.inputMode = 'numeric'; input.pattern = '[0-9]*'; input.maxLength = String(maximum).length;
              input.autocomplete = 'off'; input.spellcheck = false;
              input.title = `只接受 ${constraints?.min ?? 0}–${maximum} 的整數。`;
            } else if (editableDecimal) {
              input.inputMode = 'decimal'; input.autocomplete = 'off'; input.spellcheck = false;
            } else {
              preventScientificNotation(input);
            }
    if (constraints?.min !== undefined) input.min = String(constraints.min);
    if (constraints?.max !== undefined) input.max = String(constraints.max);
    if (constraints?.step !== undefined) input.step = String(constraints.step);
    const initialValue = Number(val(fieldId)) * (percentage ? 100 : 1);
    input.value = val(fieldId) === '' ? '' : String(editableDecimal ? canonicalizeNumber(initialValue) : initialValue);
    if (disabled) { input.disabled = true; wrapper.classList.add('field-disabled'); wrapper.setAttribute('aria-disabled', 'true'); wrapper.title = '請先選擇屬性'; }
            if (integer) {
              const minimum = constraints?.min ?? 0;
              const maximum = constraints?.max ?? 999;
              const isValidInteger = (value: string) => value === '' || /^\d+$/.test(value) && Number(value) >= minimum && Number(value) <= maximum;
              const isValidInsertion = (inserted: string) => {
                const start = input.selectionStart ?? input.value.length;
                const end = input.selectionEnd ?? start;
                const nextValue = input.value.slice(0, start) + inserted + input.value.slice(end);
                return nextValue.length <= input.maxLength && isValidInteger(nextValue);
              };
              let lastValidValue = input.value;
              constraints?.bindings?.set(fieldId, () => {
                lastValidValue = val(fieldId);
                input.value = lastValidValue;
                input.setAttribute('aria-invalid', 'false');
              });
              input.addEventListener('focus', () => input.select());
              input.addEventListener('keydown', event => {
                if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1 && !isValidInsertion(event.key)) {
                  event.preventDefault();
                  input.setAttribute('aria-invalid', 'true');
                }
              });
              input.addEventListener('beforeinput', event => {
                const inputEvent = event as InputEvent;
                if (inputEvent.inputType.startsWith('insert') && inputEvent.data !== null && !isValidInsertion(inputEvent.data)) {
                  event.preventDefault();
                  input.setAttribute('aria-invalid', 'true');
                }
              });
              input.addEventListener('paste', event => {
                const pasted = event.clipboardData?.getData('text') ?? '';
                if (!isValidInsertion(pasted)) {
                  event.preventDefault();
                  input.setAttribute('aria-invalid', 'true');
                }
              });
              input.addEventListener('drop', event => {
                const dropped = event.dataTransfer?.getData('text') ?? '';
                if (!isValidInsertion(dropped)) {
                  event.preventDefault();
                  input.setAttribute('aria-invalid', 'true');
                }
              });
              input.addEventListener('input', () => {
                if (!isValidInteger(input.value)) {
                  input.value = lastValidValue;
                  input.setAttribute('aria-invalid', 'true');
                  return;
                }
                input.setAttribute('aria-invalid', 'false');
                if (input.value === '') return;
                lastValidValue = input.value;
                state.values[fieldId] = Number(input.value);
                update();
              });
              input.addEventListener('blur', () => {
                if (input.value === '') input.value = lastValidValue;
                input.setAttribute('aria-invalid', 'false');
              });
            } else if (editableDecimal) {
              const isDecimalDraft = (value: string) => /^\d*(?:\.\d*)?$/.test(value);
              const isCompleteDecimal = (value: string) => /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value);
              const minimum = constraints?.min;
              const maximum = constraints?.max;
              const step = typeof constraints?.step === 'number' ? constraints.step : undefined;
              const isAllowedNumber = (value: number) => {
                if (!Number.isFinite(value) || (minimum !== undefined && value < minimum - 1e-9) || (maximum !== undefined && value > maximum + 1e-9)) return false;
                if (step === undefined) return true;
                const stepIndex = (value - (minimum ?? 0)) / step;
                return Math.abs(stepIndex - Math.round(stepIndex)) <= 1e-8;
              };
              const formatEditableDecimal = (value: number) => String(canonicalizeNumber(value));
              const storeEditableDecimal = (value: number) => canonicalizeNumber(percentage ? value / 100 : value);
              let lastValidValue = input.value;
              const isValidInsertion = (inserted: string) => {
                const start = input.selectionStart ?? input.value.length;
                const end = input.selectionEnd ?? start;
                return isDecimalDraft(input.value.slice(0, start) + inserted + input.value.slice(end));
              };
              const commitDecimal = () => {
                const raw = input.value;
                if (raw === '') {
                  lastValidValue = '';
                  input.setAttribute('aria-invalid', 'false');
                  return;
                }
                const normalized = raw.startsWith('.') ? `0${raw}` : raw;
                const parsed = Number(normalized);
                if (!isCompleteDecimal(normalized) || normalized.endsWith('.') || !isAllowedNumber(parsed)) {
                  input.value = lastValidValue;
                  input.setAttribute('aria-invalid', 'true');
                  return;
                }
                input.value = formatEditableDecimal(parsed);
                lastValidValue = input.value;
                state.values[fieldId] = storeEditableDecimal(parsed);
                input.setAttribute('aria-invalid', 'false');
                update();
              };
              input.addEventListener('beforeinput', event => {
                const inputEvent = event as InputEvent;
                if (inputEvent.inputType.startsWith('insert') && inputEvent.data !== null && !isValidInsertion(inputEvent.data)) {
                  event.preventDefault();
                  input.setAttribute('aria-invalid', 'true');
                }
              });
              input.addEventListener('paste', event => {
                const pasted = event.clipboardData?.getData('text') ?? '';
                if (!isValidInsertion(pasted)) {
                  event.preventDefault();
                  input.setAttribute('aria-invalid', 'true');
                }
              });
              input.addEventListener('input', () => {
                const raw = input.value;
                if (!isDecimalDraft(raw)) {
                  input.setAttribute('aria-invalid', 'true');
                  return;
                }
                input.setAttribute('aria-invalid', 'false');
                if (raw === '') {
                  lastValidValue = '';
                  state.values[fieldId] = '';
                  update();
                  return;
                }
                if (!isCompleteDecimal(raw) || raw.endsWith('.')) return;
                const parsed = Number(raw);
                if (!isAllowedNumber(parsed)) {
                  input.setAttribute('aria-invalid', 'true');
                  return;
                }
                lastValidValue = formatEditableDecimal(parsed);
                state.values[fieldId] = storeEditableDecimal(parsed);
                update();
              });
              input.addEventListener('keydown', event => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  input.blur();
                }
              });
              input.addEventListener('blur', commitDecimal);
            } else {
              input.addEventListener('input', () => {
                if (data.circuits.inputs.some(circuit => circuit.valueField === fieldId)) {
                  if (input.validity.badInput) return;
                  const value = normalizeCircuitPercentage(Number(input.value) / 100);
                  state.values[fieldId] = canonicalizeNumber(value);
                  if (input.value === '' || Number(input.value) !== canonicalizeNumber(value * 100)) input.value = String(canonicalizeNumber(value * 100));
                  update();
                  return;
                }
                if (input.value !== '' && constraints?.min !== undefined && Number(input.value) < constraints.min) {
                  input.value = val(fieldId) === '' ? '' : String(Number(val(fieldId)) * (percentage ? 100 : 1));
                  return;
                }
                if (!input.validity.valid) return;
                state.values[fieldId] = input.value === '' ? '' : Number(input.value) / (percentage ? 100 : 1);
                update();
              });
            }
    wrapper.append(input); parent.append(wrapper);
    return input;
  };
  const section = (parent: HTMLElement, label: string, open = false, preferenceLabel = label) => {
    const key = `inspector:${selectedBeastSlotId ?? selected.id}:${preferenceLabel}`;
    return createEditorSection(parent, label, key, disclosurePreferences.preferredOpen(key, open));
  };
  const appendParticipationToggle = (parent: HTMLElement, fieldId: string, caption: string, name: string, checked: boolean) => {
    const toggle = document.createElement('label');
    toggle.className = 'toggle';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.dataset.fieldId = fieldId;
    input.setAttribute('aria-label', `${caption}（${name}）`);
    input.checked = checked;
    input.addEventListener('change', () => {
      state.values[fieldId] = Number(input.checked);
      update();
    });
    toggle.append(input, caption);
    parent.append(toggle);
  };
  function globalToggle(key: 'petSkillAttackEnabled' | 'nutProtectionPotionEnabled', caption: string) {
    const label = document.createElement('label');
    label.className = 'pet-skill-toggle';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.addEventListener('change', () => { state[key] = input.checked; update(); });
    const text = document.createElement('span');
    text.textContent = caption;
    label.append(input, text);
    return { label, input, key };
  }
  let globalToggles: ReturnType<typeof globalToggle>[] | undefined;
  function clearGlobalInputs() {
    // Keep the two checkboxes, detached from the groups that are being released.
    globalToggles?.forEach(({ label }) => label.remove());
    releaseFields(globalFields, globalBindings);
  }
  function renderGlobalInputs() {
    const root = globalFields;
    if (root.firstChild) clearGlobalInputs();
    const group = (label: string, noteText?: string) => {
      const container = document.createElement('section'); container.className = 'global-input-group';
      const heading = document.createElement('h3'); heading.textContent = label; container.append(heading);
      if (noteText) { const note = document.createElement('p'); note.className = 'global-input-note'; note.textContent = noteText; container.append(note); }
      const grid = document.createElement('div'); grid.className = 'global-input-grid'; container.append(grid); root.append(container); return grid;
    };
    const pick = (container: HTMLElement, label: string, fieldId: string, entries: readonly { name: string }[]) =>
      field(container, label, fieldId, identity.fields.has(fieldId)
        ? [...identity.fields.get(fieldId)!.values()].map(({id, label}) => ({value: id, label}))
        : options([...new Set(entries.map(entry => entry.name))]));
    const general = group('增益與環境');
    general.classList.add('global-environment-grid');
    pick(general, '消耗品', 'Effect.Consumable', data.otherEffects.consumables);
    pick(general, '場地', 'Effect.Environment', data.otherEffects.environments);
    pick(general, '巔峰選項', 'Peak.Option', data.otherEffects.peakOptions);
    pick(general, '寵物', 'Pet.Passive', data.pets.options);
    for (const effect of data.otherEffects.binaryEffects) pick(general, effect.name, effect.settingKey, effect.options);
    globalToggles ??= [
      globalToggle('petSkillAttackEnabled', '寵物具有 2% 攻擊力'),
      globalToggle('nutProtectionPotionEnabled', '特殊靈藥：努特的庇護'),
    ];
    for (const { key, input, label } of globalToggles) {
      input.checked = state[key];
      general.append(label);
    }
    const portrait = data.otherEffects.portraitAwakening;
    const portraitSection = document.createElement('section');
    portraitSection.className = 'portrait-awakening-fields';
    const portraitHeading = document.createElement('h4');
    portraitHeading.textContent = '立繪、覺醒';
    const portraitNote = document.createElement('p');
    portraitNote.className = 'global-input-note';
    portraitNote.textContent = '輸入任一欄 1–5%，另一欄會自動補足，兩項合計固定為 5%。';
    const portraitGrid = document.createElement('div');
    portraitGrid.className = 'portrait-awakening-grid';
    const portraitInputs = new Map<string, HTMLInputElement>();
    const portraitErrors = new Map<string, HTMLElement>();
    const portraitFields = [
      { fieldId: portrait.strongSettingKey, otherField: portrait.transcendenceSettingKey, label: '強烈技傷%' },
      { fieldId: portrait.transcendenceSettingKey, otherField: portrait.strongSettingKey, label: '超越技傷%' },
    ] as const;
    for (const entry of portraitFields) {
      const wrapper = document.createElement('label');
      wrapper.className = 'field';
      wrapper.append(document.createTextNode(entry.label));
      const input = document.createElement('input');
      input.type = 'text';
      input.inputMode = 'numeric';
      input.pattern = `[${portrait.minPct}-${portrait.maxPct}]`;
      input.maxLength = 1;
      input.placeholder = '';
      input.value = String(state.values[entry.fieldId] ?? 0);
      input.setAttribute('aria-label', `立繪、覺醒${entry.label}`);
      input.title = `只接受 ${portrait.minPct}–${portrait.maxPct} 的正整數；另一欄會自動補足至 ${portrait.maxTotalPct}%。`;
      const error = document.createElement('small');
      error.className = 'portrait-awakening-error';
      error.setAttribute('role', 'alert');
      error.hidden = true;
      portraitInputs.set(entry.fieldId, input);
      portraitErrors.set(entry.fieldId, error);
      const isManualValue = (raw: string) => /^\d$/.test(raw)
        && Number(raw) >= portrait.minPct && Number(raw) <= portrait.maxPct;
      const showError = (message: string) => {
        input.setAttribute('aria-invalid', 'true');
        error.textContent = message;
        error.hidden = false;
      };
      const clearError = () => {
        input.setAttribute('aria-invalid', 'false');
        error.textContent = '';
        error.hidden = true;
      };
      const invalidEntryMessage = `只能輸入 ${portrait.minPct}–${portrait.maxPct} 的正整數。`;
      input.addEventListener('focus', () => input.select());
      input.addEventListener('keydown', event => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
        if (!isManualValue(event.key)) {
          event.preventDefault();
          showError(invalidEntryMessage);
        }
      });
      input.addEventListener('beforeinput', event => {
        const inputEvent = event as InputEvent;
        if (inputEvent.inputType.startsWith('insert') && inputEvent.data !== null && !isManualValue(inputEvent.data)) {
          event.preventDefault();
          showError(invalidEntryMessage);
        }
      });
      input.addEventListener('paste', event => {
        const pasted = event.clipboardData?.getData('text') ?? '';
        if (!isManualValue(pasted)) {
          event.preventDefault();
          showError(invalidEntryMessage);
        }
      });
      input.addEventListener('input', () => {
        const raw = input.value;
        if (!isManualValue(raw)) {
          input.value = String(state.values[entry.fieldId] ?? 0);
          showError(invalidEntryMessage);
          return;
        }
        const value = Number(raw);
        const otherValue = portrait.maxTotalPct - value;
        state.values[entry.fieldId] = value;
        state.values[entry.otherField] = otherValue;
        for (const field of portraitFields) {
          const fieldInput = portraitInputs.get(field.fieldId);
          if (fieldInput) fieldInput.value = String(state.values[field.fieldId] ?? 0);
          fieldInput?.setAttribute('aria-invalid', 'false');
          const fieldError = portraitErrors.get(field.fieldId);
          if (fieldError) {
            fieldError.textContent = '';
            fieldError.hidden = true;
          }
        }
        update();
      });
      const restorePortrait = () => {
        input.value = String(state.values[entry.fieldId] ?? 0);
        clearError();
      };
      input.addEventListener('blur', restorePortrait);
      globalBindings.set(entry.fieldId, restorePortrait);
      wrapper.append(input, error);
      portraitGrid.append(wrapper);
    }
    portraitSection.append(portraitHeading, portraitNote, portraitGrid);
    general.append(portraitSection);
    field(general, '百億/內布隆套效', data.colorSetEffects.settingKey, options(catalogIndex.resolveFieldChoices(data.colorSetEffects.settingKey, state.values) as readonly string[]));
    const atma = group('亞特瑪');
    field(atma, '亞特瑪屬性', 'Atma.Element', options(catalogIndex.resolveFieldChoices('Atma.Element', state.values) as readonly string[]));
    field(atma, '亞特瑪顏色', 'Atma.Color', options(catalogIndex.resolveFieldChoices('Atma.Color', state.values) as readonly string[]));
    const resonance = group('共鳴輸入', '輸入已分配的共鳴點，例如適應力點滿應該填100而非7。');
    for (const effect of data.resonance.effects) {
      numeric(resonance, attributeLabel(effect.name), effect.settingKey, false,
        { min: 0, max: RESONANCE_INPUT_MAX_POINTS[effect.settingKey], step: 1, integer: true, bindings: globalBindings });
    }
    const spirit = group('賦靈錄');
    const spiritFields = data.spiritRecord.classSelectors.settingKeys;
    const choices = catalogIndex.spiritClassCodes.map(code => ({ value: code, label: code }));
    const selected = spiritFields.map(id => catalogIndex.resolveSpiritClassCode(val(id)));
    const usedElsewhere = (code: string, index: number) => selected.some((other, i) => i !== index && other === code);
    const duplicateMessage = (code: string) => '職業「' + code + '」已在其他欄位選擇。';
    const errors: HTMLElement[] = [];
    const syncDuplicates = () => errors.forEach((error, index) => {
      const code = selected[index];
      const message = code && usedElsewhere(code, index) ? duplicateMessage(code) : '';
      if (error.textContent !== message) error.textContent = message;
      error.hidden = !message;
    });
    spiritFields.forEach((fieldId, index) => {
      const error = document.createElement('span');
      error.className = 'input-hint class-picker-error';
      error.setAttribute('role', 'alert');
      errors.push(error);
      const picker = createPicker('職業 ' + (index + 1), choices, val(fieldId), value => {
        selected[index] = value || null;
        syncDuplicates();
        if (val(fieldId) === value) return;
        state.values[fieldId] = value;
        update();
      }, {
        ...spiritClassInput,
        resolve: catalogIndex.resolveSpiritClassCode,
        isAvailable: code => !usedElsewhere(code, index),
        onInvalid: value => {
          const resolved = catalogIndex.resolveSpiritClassCode(value);
          error.textContent = resolved && usedElsewhere(resolved, index)
            ? duplicateMessage(resolved)
            : value ? '查無此職業代碼，請確認後再按 Enter。' : '請輸入職業代碼。';
          error.hidden = false;
        },
        onInput: () => { error.textContent = ''; error.hidden = true; },
      });
      const wrapper = document.createElement('div');
      wrapper.className = 'spirit-record-class-field';
      globalBindings.set(fieldId, () => {
        selected[index] = catalogIndex.resolveSpiritClassCode(val(fieldId));
        updatePicker(picker, val(fieldId), true);
        syncDuplicates();
      });
      wrapper.append(picker, error);
      spirit.append(wrapper);
    });
    syncDuplicates();
    const fountain = group('公會噴泉');
    for (const stage of data.otherEffects.guildFountain) pick(fountain, `${stage.stage}階`, stage.settingKey, stage.options);
    bindPickers(root, globalBindings);
  }
  function renderWeaponMagicStones() {
    const root = stoneFields;
    if (root.firstChild) {
      for (const refresh of stoneBindings.values()) refresh?.();
      return;
    }
    const grid = document.createElement('div'); grid.className = 'weapon-magic-stone-grid'; root.append(grid);
    const gradePicker = createPicker('武器魔力石', data.weaponGrades.options.map(option => ({value: option.id, label: option.name})), val(data.weaponGrades.settingKey), value => {
      state.values[data.weaponGrades.settingKey] = value;
      applyWeaponMagicStonePreset(value, true);
      update();
      syncWeaponStones();
    });
    gradePicker.dataset.fieldId = data.weaponGrades.settingKey;
    gradePicker.classList.add('weapon-magic-stone-grade');
    grid.append(gradePicker);
    const giantChoices = data.giantStones.options.map(option => ({ value: option.id, label: option.name }));
    data.giantStones.settingKeys.forEach((fieldId, index) =>
      field(grid, `巨型魔力石 ${index + 1}`, fieldId, giantChoices));
    const colors = document.createElement('div'); colors.className = 'weapon-magic-stone-colors'; root.append(colors);
    for (const colorGroup of data.weaponGrades.colorGroups) {
      const card = document.createElement('section'); card.className = `weapon-magic-stone-color weapon-magic-stone-${colorGroup.id}`;
      const heading = document.createElement('h3'); heading.textContent = `${colorGroup.name}（9 格）`; card.append(heading);
      const slots = document.createElement('div'); slots.className = 'weapon-magic-stone-slots'; card.append(slots);
      const choices = colorGroup.options.map(option => ({ value: option.id, label: option.name }));
      colorGroup.settingKeys.forEach((fieldId, index) => field(slots, String(index + 1), fieldId, choices));
      colors.append(card);
    }
    bindPickers(root, stoneBindings);
  }
  let masterColorPicker: HTMLElement | undefined;
  let masterPotentialPicker: HTMLElement | undefined;
  function renderMasterBeastColorSelector() {
    const root = document.querySelector<HTMLElement>('#master-beast-controls')!;
    displayedColor = state.masterBeastSpiritStoneColor;
    displayedPotential = val('MasterBeast.OverallPotential');
    const color = state.masterBeastSpiritStoneColor ?? data.masterBeast.spiritStoneColorSelector.defaultColor;
    if (masterColorPicker && masterPotentialPicker) {
      updatePicker(masterColorPicker, color);
      updatePicker(masterPotentialPicker, val('MasterBeast.OverallPotential'));
      return;
    }
    const inputs = document.createElement('div'); inputs.className = 'master-beast-control-inputs'; root.append(inputs);
    masterColorPicker = createPicker(
      '聖獸精靈石顏色',
      options(data.masterBeast.spiritStoneColorSelector.options),
      color,
      value => { state.masterBeastSpiritStoneColor = value as LoadoutState['masterBeastSpiritStoneColor']; update(); },
    );
    inputs.append(masterColorPicker);
    field(inputs, '聖獸潛力', 'MasterBeast.OverallPotential', options(catalogIndex.resolveFieldChoices('MasterBeast.OverallPotential', state.values) as readonly string[]));
    masterPotentialPicker = inputs.lastElementChild as HTMLElement;
  }
  function renderTitleInput() {
    const root = document.querySelector<HTMLElement>('#title-input')!;
    const picker = root.querySelector<HTMLElement>('.picker');
    if (picker) { updatePicker(picker, val('Effect.Title'), true); return; }
    field(root, '稱號', 'Effect.Title', titleChoices);
  }
  function openEquipmentSlot(button: HTMLButtonElement) {
    const previous = inspectorPanel.parentElement!.querySelector('.gear-slot[aria-pressed="true"]');
    if (previous !== button) {
      previous?.classList.remove('selected');
      previous?.setAttribute('aria-pressed', 'false');
      button.classList.add('selected');
      button.setAttribute('aria-pressed', 'true');
    }
    openInspector();
  }
  function renderBeastAccessories(views = beastViews) {
    const root = document.querySelector<HTMLElement>('#beast-accessory-fields')!;
    const rightIceEarring = data.layout.slots.find(slot => slot.selectionField === 'Right.Ice.Earring');
    const rightIceNecklace = data.layout.slots.find(slot => slot.selectionField === 'Right.Ice.Necklace');
    const rightIceSupport = data.layout.slots.find(slot => slot.selectionField === 'Right.Ice.Support');
    const accessoryWeapon = data.layout.slots.find(slot => slot.selectionField === 'Accessory.WeaponAccessory');
    const accessoryRingOne = data.layout.slots.find(slot => slot.selectionField === 'Accessory.Ring1');
    const accessoryRingTwo = data.layout.slots.find(slot => slot.selectionField === 'Accessory.Ring2');
    if (!beastButtons.size && rightIceEarring && rightIceNecklace && rightIceSupport && accessoryWeapon && accessoryRingOne && accessoryRingTwo) {
      const rightIceToAccessoryGap = accessoryWeapon.x - rightIceSupport.x;
      const beastCenterX = rightIceEarring.x - rightIceToAccessoryGap;
      const beastRingStep = accessoryRingTwo.x - accessoryRingOne.x;
      const ringOneX = beastCenterX - beastRingStep;
      const canvas = root.closest<HTMLElement>('.equipment-canvas')!;
      canvas.style.setProperty('--beast-accessory-center-x', `${beastCenterX}%`);
      canvas.style.setProperty('--beast-ring-one-x', `${ringOneX}%`);
      canvas.style.setProperty('--beast-ring-two-x', `${beastCenterX}%`);
    }
    for (const { slot, fields, displayed } of views) {
      fields.forEach((field, i) => { displayed[i] = state.values[field]; });
      let button = beastButtons.get(slot.id);
      if (!button) {
        button = document.createElement('button'); button.type = 'button'; button.className = `gear-slot beast-accessory-slot beast-accessory-slot-${slot.id}`; button.dataset.beastSlotId = slot.id;
        button.addEventListener('click', () => {
          selectedBeastSlotId = slot.id;
          openEquipmentSlot(button!);
        });
        beastButtons.set(slot.id, button); root.append(button);
      }
      const configuration = beastAccessoryStatus(slot, state.values, catalogIndex);
      updateSlotState(button, configuration, selectedBeastSlotId === slot.id,
        `聖獸飾品 ${slot.label}（${statusLabels[configuration]}）`);
      writeHtml(button, renderSlotContent(slot.icon, slot.label, '', configuration));
    }
  }
  let circuitEditor: ReturnType<typeof mountCircuitBoardEditor> | undefined;
  function renderBeastInspector(panel: HTMLElement) {
    const slot = beastAccessorySlots.find(candidate => candidate.id === selectedBeastSlotId)!;
    panel.innerHTML = renderEquipmentHeading('聖獸飾品', slot.label, slot.icon, '', '', true);
    const fixed = section(panel, '固定效果', true);
    if (slot.fixedFields) slot.fixedFields.forEach((fieldId, index) => field(
      fixed,
      `固定效果 ${index + 1}`,
      fieldId,
      validationChoices(fieldId),
    ));
    else fixed.insertAdjacentHTML('beforeend', `<p class="panel-note">${h(slot.label)}的鑑定效果與傷害無關，無需設定。</p>`);

    const stone = section(panel, '精靈石', true);
    if (slot.stoneFields && slot.stoneCategory) {
      const [attributeField, valueField] = slot.stoneFields;
      const stoneGrid = attributeValueGrid(stone);
      field(stoneGrid, '精靈石屬性', attributeField, options(data.masterBeast.customAttributeOptions[slot.stoneCategory]), true);
      const attribute = val(attributeField);
      const rolls = slot.stoneCategory === 'head' && attribute === headCooldownStoneAttribute
        ? headCooldownStoneChoices : validationChoices(valueField, true);
      field(stoneGrid, '精靈石數值（%）', valueField, rolls, false, attribute === '' || attribute === '無關傷害');
    } else {
      stone.insertAdjacentHTML('beforeend', `<p class="panel-note">盔甲精靈石的個別屬性不影響傷害，無需設定。精靈石套裝增幅 ${fmt(data.masterBeast.armorSpiritStoneSetEffect.multiplicativeDamagePct)}% 已預設套用。</p>`);
    }

    const mirrorArea = section(panel, '迷鏡變換', true, '迷鏡效果');
    const mirrorGrid = attributeValueGrid(mirrorArea, 'beast-mirror-grid');
    slot.mirrorFields.forEach(([attributeField, valueField], index) => {
      const attribute = val(attributeField);
      field(mirrorGrid, '迷鏡變換屬性', attributeField, options(data.masterBeast.customAttributeOptions.mirror), true);
      const unrelated = attribute === '無關傷害';
      const valueRule = data.masterBeast.mirrorValueRules.byAttribute[attribute] ?? data.masterBeast.mirrorValueRules.default;
      const input = numeric(
        mirrorGrid,
        '數值(%)',
        valueField,
        true,
        { min: 0, max: valueRule.maxPct, step: valueRule.stepPct },
        unrelated,
        true,
      );
      input.setAttribute('aria-label', `迷鏡變換 ${index + 1} 數值(%)`);
      if (unrelated) {
        input.value = '0';
        input.placeholder = '此屬性無需數值';
        input.parentElement!.title = '此屬性無需數值';
      }
    });

    const skill = beastSkills.find(candidate => candidate.slotId === slot.id);
    if (skill) {
      const row = document.createElement('div');
      row.className = 'skill-participation-row';
      section(panel, '聖獸技能', true).append(row);
      const checked = beastSkillParticipates(skill, readBeastSkillSelection(skill, state.values));
      appendParticipationToggle(row, skill.enabled, '該聖獸技能是否參與計算', slot.label, checked);
      const grid = attributeValueGrid(row);
      const choices = beastSkillValueChoices(skill, state.values[skill.effect]);
      const unrelated = choices[0] === 0;
      field(grid, '技能屬性', skill.effect, skill.effects.map(({ id, label }) => ({ value: id, label })), true);
      const picker = field(grid, '數值', skill.value, unrelated ? [] : choices.map(value => ({ value: String(value), label: `${value}%` })),
        false, unrelated || !choices.length, unrelated ? '此屬性無需數值' : '先選技能屬性');
      picker.querySelector('input')!.setAttribute('aria-label', `${slot.label} 聖獸技能數值`);
      if (unrelated) {
        updatePicker(picker, '0', true);
        picker.querySelector<HTMLButtonElement>('.picker-clear')!.hidden = true;
      }
    }
  }
  function renderSlots(slots: typeof slotViews) {
    const container = document.querySelector('#slots')!;
    for (const view of slots) {
      const { slot, fields, displayed } = view;
      fields.forEach((id, i) => { displayed[i] = state.values[id]; });
      const group = data.layout.groups.find(group => group.id === slot.group)!;
      let button = view.button;
      if (!button) {
        button = document.createElement('button'); button.type = 'button'; button.className = 'gear-slot'; button.dataset.slotId = slot.id;
        button.style.cssText = `left:${slot.x}%;top:${slot.y}%;--group-color:${group.color}`;
        button.addEventListener('click', () => {
          selected = slot;
          selectedBeastSlotId = null;
          openEquipmentSlot(button!);
        });
        view.button = button; container.append(button);
      }
      const configured = slot.selectionField ? val(slot.selectionField) : slot.weapon ? val('Weapon.ENHC') : slot.innerwearId ? val(data.innerwear.slots.find(s => s.id === slot.innerwearId)!.enhancementField) : '';
      const isIceEquipment = slot.group === 'leftIce' || slot.group === 'rightIce' || slot.group === 'iceWeapon';
      const entry = slot.selectionField ? identity.fields.get(slot.selectionField)?.get(configured) : undefined;
      const series = identity.series.get(entry?.item?.seriesId ?? '');
      const item = slot.weapon ? catalogLabel(data, weaponTypeField, selectedWeapon(state.values)) : entry?.label ?? '';
      const selectedItemName = isIceEquipment ? series?.abbreviation === 'full' ? item : series?.abbreviation === 'suffix' ? item.slice(-2) : item.slice(0, 2) : '';
      const rightIceEffectIndex = view.hasBadge ? rightIceSetEffectIndexes.get(series?.id ?? '') : undefined;
      view.badge = rightIceEffectIndex;
      const rightIceSetHint = rightIceEffectIndex ? `；屬於套效 ${rightIceEffectIndex}` : '';
      const inactive = !!slot.enabledBy && !alternateLowerwearAvailable();
      const progress = inactive ? 'empty' : equipmentProgress(slot, state, catalogIndex);
      const pressed = !selectedBeastSlotId && selected.id === slot.id;
      toggleClass(button, 'inactive', inactive);
      toggleClass(button, 'right-ice-effect-1', rightIceEffectIndex === 1);
      toggleClass(button, 'right-ice-effect-2', rightIceEffectIndex === 2);
      toggleClass(button, 'right-ice-effect-3', rightIceEffectIndex === 3);
      const description = [group.name + ' ' + slot.label, item, slot.weapon ? configured : '', inactive ? '未啟用' : statusLabels[progress]].filter(Boolean).join(' · ') + rightIceSetHint;
      updateSlotState(button, progress, pressed, description);
      writeHtml(button, renderSlotContent(null, slot.label, selectedItemName, progress, rightIceEffectIndex));
    }
  }
  function disposeInspector() {
    inspectorPickers.clear();
    circuitEditor?.dispose();
    circuitEditor = undefined;
    disposePickers(inspectorPanel);
  }
  function renderInspector() {
    // On phones the empty inspector is only a host until a slot is opened.
    if (mobileInspectorQuery.matches && !inspectorPanel.childElementCount && !document.body.classList.contains('mobile-inspector-open')) return;
    disposeInspector();
    const content = document.createElement('div');
    if (selectedBeastSlotId) renderBeastInspector(content);
    else renderEquipmentInspector(content);
    inspectorPanel.replaceChildren(...content.childNodes);
  }
  function renderEquipmentInspector(panel: HTMLElement) {
    const group = data.layout.groups.find(group => group.id === selected.group)!;
    const innerwearSlot = selected.innerwearId ? data.innerwear.slots.find(slot => slot.id === selected.innerwearId) : undefined;
    const innerwearType = innerwearSlot && val(innerwearSlot.typeField) === "內布隆" ? "內布隆" : "百億";
    const typeSwitch = innerwearSlot ? `<div class="innerwear-type-switch" role="group" aria-label="內裝防具類型"><button type="button" data-innerwear-type="百億" aria-pressed="${innerwearType === "百億"}">百億</button><button type="button" data-innerwear-type="內布隆" aria-pressed="${innerwearType === "內布隆"}">內布隆</button></div>` : "";
    const weapon = selectedWeapon(state.values);
    const weaponSwitch = selected.weapon
      ? `<div class="innerwear-type-switch weapon-type-switch" role="group" aria-label="武器類型">${data.growth.weapons.map(({id, name}) =>
        `<button type="button" data-weapon-type="${h(id)}" aria-pressed="${id === weapon}">${h(name)}</button>`).join("")}</div>`
      : '';
    panel.innerHTML = renderEquipmentHeading(group.name, selected.label, selected.icon, typeSwitch + weaponSwitch, group.color);
    if (innerwearSlot) panel.querySelectorAll<HTMLButtonElement>("[data-innerwear-type]").forEach(button => button.addEventListener("click", () => {
      if (innerwearType === button.dataset.innerwearType) return;
      state.values[innerwearSlot.typeField] = button.dataset.innerwearType!;
      update(); renderInspector();
    }));
    if (selected.weapon) panel.querySelectorAll<HTMLButtonElement>("[data-weapon-type]").forEach(button => button.addEventListener("click", () => {
      const choice = button.dataset.weaponType;
      if (choice === weapon) return;
      if (choice === abyssWeapon) state.values[weaponTypeField] = abyssWeapon;
      else delete state.values[weaponTypeField];
      update(); renderInspector();
      inspectorPanel.querySelector<HTMLButtonElement>('[data-weapon-type][aria-pressed="true"]')?.focus({ preventScroll: true });
    }));
    if (selected.enabledBy && !alternateLowerwearAvailable()) { panel.insertAdjacentHTML('beforeend', '<p class="panel-note">請先啟用上方「強/排褲切換」，或在 Boss 體力條件中選用強/排褲。設定會保留於裝置，停用時不參與計算。</p>'); return; }
    if (selected.selectionField) {
      const selectionField = selected.selectionField;
      const mapping = catalogIndex.equipmentMappings.get(selectionField)!;
      let items = orderedEquipmentItems.get(selectionField);
      if (!items) {
        const slotItems = catalogIndex.equipmentItems(mapping);
        const isRightIceCatalog = mapping.catalogFile.endsWith('right-ice.json');
        items = isRightIceCatalog ? Object.freeze([...slotItems].sort((a, b) =>
          rightIceDisplayGroup(a.seriesId) - rightIceDisplayGroup(b.seriesId))) : slotItems;
        orderedEquipmentItems.set(selectionField, items);
      }
      const isAccessory = mapping.catalogFile === 'equipment/accessories.json';
      let choices = equipmentPickerChoices.get(selectionField);
      if (!choices) {
        choices = Object.freeze(items.map(item => Object.freeze({
          value: item.id, label: catalogLabel(data, selectionField, item.id),
          detail: [summary(item.stats ?? {}), item.pickerDescription, cooldownDescription(item.cooldownReductionPct)].filter(Boolean).join(' · '),
        })));
        equipmentPickerChoices.set(selectionField, choices);
      }
      field(panel, selected.sharedSelection ? '左冰套裝（五部位共用）' : '選擇裝備', selectionField, choices, isAccessory);
      if (isAccessory) {
        const appraisalGroup = data.accessoryEffects.groups.find(entry => entry.selectionField === selectionField);
        const selectedItem = identity.itemForField(selectionField, val(selectionField));
        if (selectedItem?.description) {
          const description = document.createElement('p');
          description.className = 'panel-note accessory-item-description';
          description.textContent = selectedItem.description;
          panel.append(description);
        }
        const cannotAppraise = selectedItem?.appraisal?.canAppraise === false;
        if (cannotAppraise) {
          panel.insertAdjacentHTML('beforeend', '<p class="panel-note">此飾品不可鑑定。</p>');
        } else if (appraisalGroup && selectedItem) {
          const appraisal = selectedItem.appraisal;
          if (!appraisal || appraisal.canAppraise === null || appraisal.effectCount === null) {
            panel.insertAdjacentHTML('beforeend', '<p class="panel-note">此飾品的「是否可鑑定」與「鑑定效果條數」尚未設定；未確認前不會套用鑑定效果。更新 <code>data/equipment/accessories.json</code> 後即可啟用。</p>');
          } else if (appraisal.canAppraise && Number.isInteger(appraisal.effectCount) && appraisal.effectCount > 0 && appraisal.effectCount <= appraisalGroup.inputFields.length) {
            const appraisalArea = section(panel, '飾品鑑定', true);
            const itemOptions = appraisalGroup.optionsByEquipmentId?.[selectedItem.id] ?? appraisalGroup.options;
            const choices: PickerOption[] = itemOptions.map((option: AccessoryEffectOption) => ({ value: option.id, label: option.name }));
            appraisalGroup.inputFields.slice(0, appraisal.effectCount).forEach((fieldId, index) => field(appraisalArea, `鑑定效果 ${index + 1}`, fieldId, choices));
          } else if (appraisal.canAppraise) {
            panel.insertAdjacentHTML('beforeend', '<p class="input-warning">此飾品的鑑定效果條數資料不正確，請檢查裝備 JSON。</p>');
          }
        }
      }
    }
    if (selected.innerwearId) {
      const slot = data.innerwear.slots.find(slot => slot.id === selected.innerwearId)!;
      field(panel, '強化', slot.enhancementField, options(Object.keys(data.innerwear.enhancementStats).map(level => 'Lv.' + level)));
      field(panel, '鍛造', slot.forgingField, options(Object.keys(data.innerwear.forgingAttack)));
      if (innerwearType === '內布隆') {
        const nephronField = data.nephronArmor.fields.find(entry => entry.slotId === slot.id)!;
        const transformationArea = section(panel, '屬性變換', true);
        const transformationGrid = attributeValueGrid(transformationArea, 'nephron-transformation-grid');
        const attributes = data.nephronArmor.transformations.map(entry => ({
          value: entry.name, label: entry.name.replace('（依強化等級）', '(×強化)'),
        }));
        const availableAttributes = (id: string) => attributes.filter(option => option.value === '無關傷害'
          || !nephronField.transformFields.some(other => other.attributeField !== id && val(other.attributeField) === option.value));
        const attributePickers = new Map<string, HTMLElement>();
        nephronField.transformFields.forEach(({ attributeField, valueField }, index) => {
          const label = '變換 ' + (index + 1);
          const picker = field(transformationGrid, label + ' 屬性', attributeField, availableAttributes(attributeField), () => {
            for (const [id, other] of attributePickers) {
              if (id !== attributeField) replacePickerOptions(other, availableAttributes(id), val(id));
            }
            syncRoll();
          });
          attributePickers.set(attributeField, picker);
          let roll: HTMLElement;
          function syncRoll() {
            const name = val(attributeField);
            const tiers = data.nephronArmor.transformations.find(entry => entry.name === name)?.tierValuesPct ?? [];
            const choices = tiers.map(value => ({ value: String(value / 100), label: value + '%' }));
            const hint = name === '無關傷害' ? '此屬性無需數值' : '請先選擇屬性';
            if (!roll) roll = field(transformationGrid, label + ' 數值（%）', valueField, choices, false, !tiers.length, hint);
            else {
              replacePickerOptions(roll, choices, name === '無關傷害' ? '0' : val(valueField));
              setFieldDisabled(roll, !tiers.length, hint);
            }
          }
          syncRoll();
        });

        const magazineArea = section(panel, '彈匣', true);
        const magazineGrid = attributeValueGrid(magazineArea, 'nephron-magazine-grid');
        const equippedNephronFields = data.nephronArmor.fields.filter(entry => {
          const armor = data.innerwear.slots.find(candidate => candidate.id === entry.slotId);
          return !!armor && val(armor.typeField) === '內布隆';
        });
        const otherMagazineIds = new Set(equippedNephronFields.filter(entry => entry.slotId !== nephronField.slotId)
          .map(entry => val(entry.magazineField)).filter(Boolean));
        const selectedMagazine = val(nephronField.magazineField);
        const magazineChoices = data.nephronArmor.magazines
          .filter(magazine => !otherMagazineIds.has(magazine.id) || magazine.id === selectedMagazine)
          .map(magazine => {
            const attributeName = (key: string) => key === 'multiplicativeDamagePct'
              ? '乘算%' : data.attributes.attributes.find(attribute => attribute.key === key)?.name ?? key;
            const levelKeys = [magazine.levelStatKey ?? magazine.statKey, ...(magazine.additionalLevelStatKeys ?? [])];
            const detail = magazine.id === 'combat-type-iii' ? '強烈、超越技傷%' : [
              ...levelKeys.filter((key): key is NonNullable<typeof key> => !!key).map(attributeName),
              ...Object.entries(magazine.baseStats ?? {}).map(([key, value]) => `${attributeName(key).replace(/%$/, '')}${fmt(value)}%`),
            ].join(' · ') || (magazine.otherEffects ?? []).join('；');
            return { value: magazine.id, label: magazine.name, detail };
          });
        let levelPicker: HTMLElement;
        function syncMagazineLevel() {
          const id = val(nephronField.magazineField);
          const magazine = data.nephronArmor.magazines.find(entry => entry.id === id);
          const fixed = magazine?.fixedLevel;
          const levels = fixed === undefined ? data.nephronArmor.levelLabels : [`Lv.${fixed}`];
          const choices = levels.map(level => {
            const amount = magazine?.levelValuesPct[Number(level.match(/[0-9]+/)?.[0]) - 1];
            const prefix = magazine?.statKey === 'multiplicativeDamagePct' ? '乘算傷害增幅：' : '數值：';
            return { value: level, label: level, detail: amount === undefined ? undefined : prefix + amount + '%' };
          });
          const disabled = !id || fixed !== undefined;
          const hint = fixed === undefined ? '請先選擇彈匣' : `此彈匣固定為 Lv.${fixed}`;
          if (!levelPicker) levelPicker = field(magazineGrid, '彈匣等級', nephronField.magazineLevelField, choices, false, disabled, hint);
          else {
            replacePickerOptions(levelPicker, choices, val(nephronField.magazineLevelField));
            setFieldDisabled(levelPicker, disabled, hint);
          }
          levelPicker.querySelector<HTMLButtonElement>('.picker-clear')!.disabled = fixed !== undefined;
          magazineArea.querySelector('.panel-note')?.remove();
          magazineArea.querySelector('.input-warning')?.remove();
          if (magazine?.otherEffects?.length) {
            const note = document.createElement('p'); note.className = 'panel-note';
            note.textContent = magazine.otherEffects.join('；'); magazineArea.append(note);
          }
          if (id && otherMagazineIds.has(id)) {
            magazineArea.insertAdjacentHTML('beforeend', '<p class="input-warning">相同名稱的彈匣不可重複裝備。</p>');
          }
        }
        field(magazineGrid, '彈匣種類', nephronField.magazineField, magazineChoices, syncMagazineLevel);
        syncMagazineLevel();
      }
    }
    if (selected.weapon) {
      field(panel, '武器強化', 'Weapon.ENHC', options(Object.keys(data.attack.weaponEnhancementFactors).map(level => `Lv.${level}`)));
      const growth = selectedWeaponGrowth(data.growth, state.values);
      let choices = growthChoices.get(growth.settingKey);
      if (!choices) {
        choices = Object.freeze(growth.levels.map(level => ({
          value: level.name, label: level.name, detail: summary(level.stats),
        })));
        growthChoices.set(growth.settingKey, choices);
      }
      field(panel, '武器成長', growth.settingKey, choices);
    }
    if (selected.stoneFields?.length) {
      const area = section(panel, '魔法石', true);
      const visibleStoneFields = innerwearSlot && innerwearType === "百億" ? selected.stoneFields.slice(0, 4) : selected.stoneFields;
      for (const [index, fieldId] of visibleStoneFields.entries()) {
        const mapping = catalogIndex.equipmentMappings.get(fieldId)!;
        field(area, `魔法石 ${index + 1}`, fieldId, magicStoneChoices(mapping));
      }
    }
    if (selected.innerwearId) {
      if (innerwearType !== "內布隆") {
        const appraisal = data.appraisals.slots.find(slot => slot.id === selected.innerwearId)!;
        const area = section(panel, '鑑定'); appraisal.inputFields.forEach((fieldId, i) => field(area, `鑑定 ${i + 1}`, fieldId, data.appraisals.options.map(option => ({ value: option.id, label: option.name }))));
      }
      const circuit = data.circuits.inputs.find(slot => slot.slot === selected.innerwearId)!;
      const board = section(panel, '電路板');
      const readRows = () => readCircuitBoardRows(state.values, circuit.attributeField, circuit.valueField);
      const storeRows = (rows: ReturnType<typeof readRows>) => {
        state.values[circuitBoardRowsField(circuit.attributeField)] = serializeCircuitBoardRows(rows);
        state.values[circuit.attributeField] = rows[0].attribute;
        state.values[circuit.valueField] = normalizeCircuitPercentage(rows[0].percentageValue);
      };
      circuitEditor = mountCircuitBoardEditor(board, circuit.attributeOptions, readRows, rows => { storeRows(rows); update(); },
        (rows, index) => circuitAttributeOptions(circuit, rows, index));
      const conditionalCircuitConflict = lowerwearConditionalCircuitConflict();
      if (conditionalCircuitConflict && (circuit.slot === "lowerwear" || circuit.slot === "lowerwearAlternative")) {
        const warning = document.createElement("p");
        warning.className = "input-warning";
        warning.textContent = "下衣與強/排褲不可同時選擇「" + conditionalCircuitConflict + "」。請讓兩套配置分別使用「強者%」與「排熱%」，以符合 Boss 體力切換條件。";
        board.append(warning);
      }
      const chip = data.chipSlots.slots.find(slot => slot.id === selected.innerwearId)!;
      const chipArea = section(panel, '芯片與芯片調校');
      const chipGrid = attributeValueGrid(chipArea);
      field(chipGrid, '芯片屬性', chip.attributeField, chipAttributeOptions(chip), true);
      const chosen = data.chips.chips.find(entry => entry.id === val(chip.attributeField));
      const tuningChoices: PickerOption[] = chosen?.tuningLevels.map(level => ({
        value: level.level,
        label: level.level,
        detail: `${fmt(level.value)}%`,
      })) ?? [];
      field(chipGrid, '芯片調校等級', chip.tuningField, tuningChoices, false, val(chip.attributeField) === '');
      const conditionalChipConflict = lowerwearConditionalChipConflict();
      if (conditionalChipConflict && (chip.id === "lowerwear" || chip.id === "lowerwearAlternative")) {
        const warning = document.createElement("p");
        warning.className = "input-warning";
        warning.textContent = "下衣與強/排褲不可同時使用「" + conditionalChipConflict + "」芯片。請讓兩套配置分別使用「強者%」與「排熱%」，以符合 Boss 體力切換條件。";
        chipArea.append(warning);
      }
    }
    if (selected.weapon) {
      const weaponSection = (label: string, render: (body: HTMLElement) => void) => {
        const body = section(panel, label);
        const sync = deferredEditor(body.closest('details')!, () => render(body));
        sync();
      };
      weaponSection('武器鑑定', appraisal => {
        Object.values(data.weaponAppraisals.groups).forEach((group, i) => field(appraisal, `鑑定 ${i + 1}`, group.settingKey,
          group.options.map(option => ({ value: option.id, label: option.name }))));
      });
      if (weapon === defaultWeapon) weaponSection('武器變換', transform => {
        const transformationGrid = attributeValueGrid(transform, 'weapon-transformation-grid');
        data.transformations.slots.forEach((slot, i) => {
          const selectedElsewhere = new Set(data.transformations.slots
            .filter(other => other.choiceField !== slot.choiceField)
            .map(other => val(other.choiceField))
            .filter(Boolean));
          const availableOptions = data.transformations.rules
            .filter(rule => !selectedElsewhere.has(rule.choice))
            .map(rule => ({ value: rule.choice, label: rule.label }));
          availableOptions.push({ value: UNRELATED_TRANSFORMATION, label: UNRELATED_TRANSFORMATION });
          field(transformationGrid, `變換 ${i + 1}`, slot.choiceField, availableOptions, true);
          const unrelated = val(slot.choiceField) === UNRELATED_TRANSFORMATION;
          const rule = data.transformations.rules.find(rule => rule.choice === val(slot.choiceField));
          const choices = rule ? transformationRolls(rule).map(roll => ({
            value: String(roll / rule.valueMultiplier), label: String(roll) + (rule.valueMultiplier === 1 ? ' 級' : '%'),
          })) : [];
          const raw = state.values[slot.valueField];
          const chosen = rule && raw !== undefined ? choices.find(option => Math.abs((Number(option.value) - Number(raw)) * rule.valueMultiplier) <= 1e-8) : undefined;
          const picker = createPicker(`變換 ${i + 1} 數值`, choices, unrelated ? '0' : chosen?.value ?? '', value => {
            if (value === '') delete state.values[slot.valueField];
            else state.values[slot.valueField] = Number(value);
            update();
          });
          picker.dataset.fieldId = slot.valueField;
          picker.querySelector('label')!.textContent = '數值';
          if (!rule) {
            picker.querySelector<HTMLInputElement>('input')!.disabled = true;
            picker.querySelector<HTMLButtonElement>('.picker-clear')!.hidden = true;
          }
          transformationGrid.append(picker);
        });
      });
      weaponSection('刻印石', renderWeaponEngravings);
    }
  }
  function renderWeaponEngravings(engraving: HTMLElement) {
    const participationLabel = '該刻印石是否參與計算';
    for (const { line, enabledField, effectField, valueField } of weaponEngravingSlots) {
      const label = `刻印石 ${line}`;
      const row = document.createElement('div');
      row.className = 'weapon-engraving-row skill-participation-row';
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', label);
      appendParticipationToggle(row, enabledField, participationLabel, label, val(enabledField) === '1');
      const grid = attributeValueGrid(row);
      const effects = availableWeaponEngravingEffects(state.values, effectField);
      field(grid, '效果', effectField, effects.map(({ id, label }) => ({ value: id, label })), true);
      const unrelated = val(effectField) === 'unrelated';
      const valueOptions = weaponEngravingEffect(state.values[effectField])?.values ?? [];
      const valuePicker = field(grid, '數值', valueField,
        valueOptions.map(value => ({ value, label: weaponEngravingValueLabel(value) })),
        false, !valueOptions.length, unrelated ? '無需選擇數值' : '請先選擇效果');
      valuePicker.querySelector('input')!.setAttribute('aria-label', `${label} 數值`);
      if (unrelated) updatePicker(valuePicker, '0', true);
      if (!valueOptions.length) valuePicker.querySelector<HTMLButtonElement>('.picker-clear')!.hidden = true;
      engraving.append(row);
    }
  }
  const inspection = document.querySelector<HTMLDetailsElement>('.calculation-inspection-panel')!;
  const comparison = inspection.querySelector<HTMLElement>('#calculation-comparison')!;
  // Keep the small numeric snapshot, not two hidden tables or the whole evaluation.
  let comparisonRows: ReturnType<typeof compareLoadoutResults> | undefined;
  function displayComparison() {
    if (!comparisonRows) return;
    writeHtml(comparison, inspection.open ? renderCalculationComparisonHtml(
      comparisonRows, catalogIndex.classById(state.Job)?.attackType, visibleNumberFormatter,
    ) : '', true);
  }
  inspection.addEventListener('toggle', displayComparison);
  function renderCalculationComparison(
    currentResult: ReturnType<typeof projectDamage>['result'] | undefined,
    baselineResult: ReturnType<typeof projectDamage>['result'] | undefined,
  ) {
    comparisonRows = undefined;
    if (!currentResult) {
      writeHtml(comparison, '<p>目前配裝的輸入尚未完成或無法計算，修正後即可與比較基準對照。</p>', true);
      return;
    }
    if (!baselineResult) {
      writeHtml(comparison, `<p>${baseline ? '已設定的比較基準目前無法計算，請重新設定基準。' : '先點選「設為比較基準」保存目前配置，表格就會比較基準與目前配裝。'}</p>`, true);
      return;
    }
    comparisonRows = compareLoadoutResults(currentResult, baselineResult);
    displayComparison();
  }
  const statsTarget = resultsDisclosure.querySelector<HTMLElement>('#results')!;
  const equipmentDamageSummary = document.getElementById('equipment-damage-summary')!;
  const damageTarget = document.getElementById('damage-result')!;
  const calculationDetailsTarget = document.getElementById('calculation-details')!;
  const cardContents = new Map<string, StatCardContent>();
  function syncCardDetails(card: HTMLDetailsElement, content: StatCardContent) {
    const body = card.querySelector('.stat-details')!;
    if (card.open) writeHtml(body, content.body());
    else if (body.hasChildNodes()) writeHtml(body, '');
  }
  statsTarget.addEventListener('toggle', event => {
    if (!(event.target instanceof HTMLDetailsElement)) return;
    const content = cardContents.get(event.target.dataset.disclosureKey ?? '');
    if (content) syncCardDetails(event.target, content);
  }, true);
  // The defense editor cannot change equipment, stat sources or the selected class.
  // Reuse the last successful result only for notifications from that editor.
  let defenseSource: ReturnType<typeof evaluateLoadout> | undefined;
  let hadBaselineDamage = false;
  function updateDefense() {
    const previous = defenseSource;
    if (!previous?.damage || !previous.comparisonInput
      || battleDefense.rate === null || battleDefense.defenseIgnoreAdditive === null) return;
    try {
      const { comparisonInput, result } = updateLoadoutDefense(previous.comparisonInput, previous.damage.result,
        battleDefense.rate, battleDefense.defenseIgnoreAdditive);
      return { ...previous, comparisonInput, damage: { attributes: result.attributes, result } };
    } catch {
      // The full evaluation supplies the usual partial results and error messages.
      return;
    }
  }
  function renderResults(defenseOnly = false) {
    const target = statsTarget;
    const hadContext = !!defenseSource?.damage?.result.finalDamage.defenseContext;
    const updated = defenseOnly ? updateDefense() : undefined;
    const currentEvaluation = updated ?? evaluateLoadout(data, state, true, true);
    defenseSource = undefined;
    const currentDamage = currentEvaluation.damage;
    const comparisonInput = 'comparisonInput' in currentEvaluation ? currentEvaluation.comparisonInput : undefined;
    benefit.update(comparisonInput, currentDamage?.result);
    attributeEquivalence.update(comparisonInput, currentDamage?.result);
    if (!updated) defenseEditor.setEquipment(equipmentDefenseRates(currentEvaluation));
    const damageCalculationError = currentEvaluation.damageError;
    const baselineEvaluation = baselineEvaluationCache.get(data, baseline, calculationDataRevision, battleDefense.rate, battleDefense.defenseIgnoreAdditive);
    const baselineDamage = baselineEvaluation?.damage ?? null;
    const baselineAttributes = baselineEvaluation?.attributes ?? null;
    baselineIsValid = baselineAttributes !== null;
    if (!currentDamage) renderCalculationComparison(undefined, baselineDamage?.result);
    // Without a baseline only the current number changes in both summaries.
    const summaryNumber = updated && !baseline && equipmentDamageSummary.querySelector('.damage-integer');
    const finalNumber = updated && !baseline && damageTarget.querySelector('.final-damage .damage-integer');
    if (summaryNumber && finalNumber) {
      updateDamageNumber(updated.damage.result.finalDamage.finalDamage, visibleNumberFormatter, summaryNumber, finalNumber);
      renderedHtml.delete(equipmentDamageSummary);
      renderedHtml.delete(damageTarget);
    } else {
      writeHtml(equipmentDamageSummary, renderEquipmentDamageSummary(currentDamage?.result.finalDamage.finalDamage, baselineDamage?.result.finalDamage.finalDamage, visibleNumberFormatter, twoDecimalFormatter));
    }
    try {
      if (!currentEvaluation.attributes) throw currentEvaluation.attributeError;
      const before = baselineAttributes;
      if (!updated || hadBaselineDamage !== !!baselineDamage) {
        document.querySelector('#comparison-label')!.textContent = before ? '' : baseline ? '比較基準已不適用目前資料，請重新設定' : '可儲存目前配置作為比較基準';
        cardContents.clear();
        writeHtml(target, renderResultCards(state, baseline, currentEvaluation, baselineEvaluation, cardContents), true);
        for (const card of target.querySelectorAll<HTMLDetailsElement>('details[data-disclosure-key]')) {
          const content = cardContents.get(card.dataset.disclosureKey!)!;
          writeHtml(card.querySelector('summary')!, content.summary);
          if (card.open) syncCardDetails(card, content);
        }
      }
      hadBaselineDamage = !!baselineDamage;
      try {
        if (!currentDamage) throw damageCalculationError;
        const { result } = currentDamage;
        renderCalculationComparison(result, baselineDamage?.result);
        if (!summaryNumber || !finalNumber) {
          const damageRatioHtml = baseline && before ? renderDamageRatio(result.finalDamage.finalDamage, baselineDamage?.result.finalDamage.finalDamage, visibleNumberFormatter) : '';
          writeHtml(damageTarget, `<div class="damage-summary"><div><span>最小攻擊力</span><strong>${fmt(result.attack.lowerDamage)}</strong></div><div><span>最大攻擊力</span><strong>${fmt(result.attack.upperDamage)}</strong></div><div class="final-damage"><span>最終傷害</span><strong>${renderFinalDamageNumber(result.finalDamage.finalDamage, visibleNumberFormatter)}</strong></div></div>${damageRatioHtml}`);
        }
        const formula = calculationDetailsTarget.querySelector<HTMLDetailsElement>('.formula-detail');
        if (updated && formula && updateFormulaDefense(formula, result, visibleNumberFormatter, hadContext)) {
          renderedHtml.delete(calculationDetailsTarget);
        } else {
          writeHtml(calculationDetailsTarget, renderDamageFormula(result, sourceLabel, formula?.open ?? false, visibleNumberFormatter), true);
        }
        defenseSource = { ...currentEvaluation, comparisonPreparation: undefined };
      } catch (error) {
        writeHtml(damageTarget, `<p class="input-warning">尚未計算：${h(calculationIssue(error))}請完成後再試。</p>`, true);
        renderedHtml.delete(calculationDetailsTarget); calculationDetailsTarget.replaceChildren();
      }
    } catch (error) {
      cardContents.clear();
      const message = h(calculationIssue(error));
      writeHtml(target, `<p class="input-warning" role="status">${message}</p>`, true);
      writeHtml(damageTarget, `<p class="input-warning">尚未計算：${message}</p>`);
      renderedHtml.delete(calculationDetailsTarget); calculationDetailsTarget.replaceChildren();
    }
  }
  let classPickerControl: HTMLElement | undefined;
  let classPickerError: HTMLElement | undefined;
  const classSkillVersionRoot = document.createElement('div');
  classSkillVersionRoot.className = 'class-skill-versions';
  const renderClassSkillVersions = () => {
    const options = getClassSkillVersionOptions(state.Job);
    if (classSkillVersionRoot.dataset.classId !== state.Job) {
      classSkillVersionRoot.dataset.classId = state.Job;
      classSkillVersionRoot.replaceChildren();
      for (const option of options) {
        const label = document.createElement('label'); label.className = 'toggle';
        const input = document.createElement('input'); input.type = 'checkbox';
        input.dataset.classSkillVersion = option.id;
        input.addEventListener('change', () => {
          state.classSkillVersions = { ...state.classSkillVersions, [option.id]: input.checked };
          skillPreferences[option.id] = input.checked;
          update();
          if (!sampleMode) {
            try { localStorage.setItem(skillPreferencesKey, JSON.stringify(skillPreferences)); }
            catch { saveStatus.textContent = '技能轉換偏好僅保留於此頁，無法儲存。'; }
          }
        });
        label.append(input, document.createTextNode(option.label));
        classSkillVersionRoot.append(label);
      }
    }
    classSkillVersionRoot.hidden = !options.length;
    for (const option of options) {
      classSkillVersionRoot.querySelector<HTMLInputElement>(`input[data-class-skill-version="${option.id}"]`)!.checked = isClassSkillVersionEnabled(option, state.classSkillVersions);
    }
  };
  const renderClassPicker = () => {
    const root = document.querySelector<HTMLElement>('#class-picker')!;
    if (classPickerControl && classPickerError) {
      updatePicker(classPickerControl, state.Job, true);
      classPickerError.textContent = ''; classPickerError.hidden = true;
      renderClassSkillVersions();
      return;
    }
    const error = document.createElement('span');
    error.className = 'input-hint class-picker-error';
    error.hidden = true;
    error.setAttribute('role', 'alert');
    const picker = createPicker('職業', classPickerChoices, state.Job, value => {
      state.Job = value;
      const selections = initializeSkillSelections(getClassSkillVersionOptions(value), skillPreferences, state.classSkillVersions);
      if (selections) state.classSkillVersions = selections;
      error.textContent = ''; error.hidden = true; renderClassSkillVersions(); update();
    }, {
      ...classCodeInput(classPickerChoices.map(option => option.value)),
      resolve: catalogIndex.resolveActiveClassCode,
      onInvalid: value => { error.textContent = value ? '查無此職業代碼，請確認後再按 Enter。' : '請輸入職業代碼。'; error.hidden = false; },
      onInput: () => { error.textContent = ''; error.hidden = true; },
    });
    const input = picker.querySelector<HTMLInputElement>('input');
    if (input) input.placeholder = '輸入職業代碼（例如 DaB）';
    classPickerControl = picker; classPickerError = error;
    root.replaceChildren(picker, error, classSkillVersionRoot);
    renderClassSkillVersions();
  };
  renderClassPicker();
  renderSkillDamageShare();
  const alternateLabel = document.createElement('label');
  alternateLabel.className = 'toggle';
  const toggle = document.createElement('input');
  toggle.id = 'alternate';
  toggle.type = 'checkbox';
  toggle.checked = state.lowerwearAlternativeEnabled;
  alternateLabel.append(toggle, '啟用強/排褲切換');
  const suppressionTitleLabel = document.createElement('label');
  suppressionTitleLabel.className = 'toggle';
  const suppressionTitleToggle = document.createElement('input');
  suppressionTitleToggle.type = 'checkbox';
  suppressionTitleToggle.checked = state.suppressionTitleEnabled === true;
  suppressionTitleToggle.addEventListener('change', () => { state.suppressionTitleEnabled = suppressionTitleToggle.checked; update(); });
  suppressionTitleLabel.append(suppressionTitleToggle, document.createTextNode('擁有『制壓』稱號'));
  const nephronRaidLabel = document.createElement('label');
  nephronRaidLabel.className = 'toggle';
  const nephronRaidToggle = document.createElement('input');
  nephronRaidToggle.id = 'nephron-raid-enabled';
  nephronRaidToggle.type = 'checkbox';
  nephronRaidToggle.checked = state.nephronRaidEnabled;
  nephronRaidToggle.addEventListener('change', () => { state.nephronRaidEnabled = nephronRaidToggle.checked; update(); });
  nephronRaidLabel.append(nephronRaidToggle, document.createTextNode('內布隆襲擊戰'));
  const battleHeaderControls = document.createElement('div'); battleHeaderControls.className = 'battle-header-controls';
  const bossHealthControls = document.createElement('div'); bossHealthControls.className = 'boss-health-controls';
  bossHealthControls.innerHTML = '<div class="boss-health-condition"><label class="toggle"><input id="boss-health-enabled" type="checkbox">僅針對 Boss 體力</label><select id="boss-health-comparison" aria-label="Boss 體力條件"><option value="above">大於</option><option value="below">低於</option></select><span>50% 做計算</span></div><label class="boss-health-lowerwear">以<select id="boss-health-lowerwear" aria-label="Boss 體力條件使用下衣"><option value="lowerwearA">下衣</option><option value="lowerwearB">強／排褲</option></select>做計算</label>';
  const bossHealthEnabled = bossHealthControls.querySelector<HTMLInputElement>('#boss-health-enabled')!;
  const bossHealthComparison = bossHealthControls.querySelector<HTMLSelectElement>('#boss-health-comparison')!;
  const bossHealthLowerwear = bossHealthControls.querySelector<HTMLSelectElement>('#boss-health-lowerwear')!;
  const syncBossHealthControls = () => {
    const condition = bossHealthCondition();
    bossHealthEnabled.checked = condition.enabled;
    bossHealthComparison.value = condition.comparison;
    bossHealthLowerwear.value = condition.lowerwear;
    bossHealthLowerwear.parentElement!.hidden = !condition.enabled;
  };
  const applyBossHealthControls = () => {
    state.bossHealthCondition = normalizeBossHealthCondition({ enabled: bossHealthEnabled.checked,
      comparison: bossHealthComparison.value, lowerwear: bossHealthLowerwear.value });
    syncBossHealthControls(); update(); renderInspector();
  };
  for (const control of [bossHealthEnabled, bossHealthComparison, bossHealthLowerwear]) control.addEventListener('change', applyBossHealthControls);
  syncBossHealthControls();
  battleHeaderControls.append(suppressionTitleLabel, nephronRaidLabel, alternateLabel, bossHealthControls);
  battlePanel.querySelector('.panel-heading')!.append(battleHeaderControls);
  const battle = document.querySelector<HTMLElement>('#battle-settings')!;
  const battlePickers = new Map<string, { picker: HTMLElement; error: HTMLElement }>();
  const renderBattleSettings = () => {
    if (battlePickers.size) {
      for (const [fieldId, { picker, error }] of battlePickers) {
        updatePicker(picker, val(fieldId), true); error.textContent = ''; error.hidden = true;
      }
      return;
    }
    for (const [fieldId, label] of [['Stage.Adapt','關卡適應力'],['Stage.CritRatePenalty','關卡扣致命'],['Stage.BossDEF','Boss防禦']] as const) {
      const catalog = catalogIndex.validationCatalog(fieldId);
      const bossDefense = fieldId === 'Stage.BossDEF';
      const error = document.createElement('span');
      error.className = 'input-hint class-picker-error';
      error.hidden = true;
      error.setAttribute('role', 'alert');
      const picker = createPicker(label, options((catalog?.options ?? []).map(option => String(option.value))), val(fieldId), value => { state.values[fieldId] = value; error.textContent = ''; error.hidden = true; update(); }, {
        sanitize: bossDefense ? value => value : sanitizeUnsignedInteger,
        resolve: bossDefense ? resolveBossDefenseInput : resolveUnsignedInteger,
        onInvalid: () => {
          error.textContent = bossDefense
            ? '請輸入 0 至 100 的數值，最多兩位小數。'
            : '請輸入純數字（非負整數），或從選項中選擇。';
          error.hidden = false;
        },
        onInput: () => { error.textContent = ''; error.hidden = true; },
        allowCharacter: character => /^[0-9]$/.test(character) || (bossDefense && character === '.'),
      });
      if (bossDefense) picker.querySelector('input')!.inputMode = 'decimal';
      battlePickers.set(fieldId, { picker, error });
      const field = document.createElement('div');
      field.append(picker, error);
      battle.append(field);
    }
  };
  renderBattleSettings();
  toggle.addEventListener('change', () => { state.lowerwearAlternativeEnabled = toggle.checked; update(); renderInspector(); });
  // A history entry or import can add, replace or remove a field. Unknown
  // dependencies still use a full inspector refresh, including on first load.
  function restoreEditorFields(before: LoadoutState['values'], after: LoadoutState['values']) {
    let refreshInspector = false;
    const restore = (id: string) => {
      if (id.startsWith('Stage.')) return;
      if (globalBindings.has(id)) globalBindings.get(id)?.();
      else if (stoneBindings.has(id)) stoneBindings.get(id)?.();
      else if (inspectorPickers.has(id)) updatePicker(inspectorPickers.get(id)!, val(id), true);
      else refreshInspector = true;
    };
    for (const key of Object.keys(before)) {
      if (before[key] !== after[key]) restore(key);
    }
    for (const key of Object.keys(after)) {
      if (!Object.hasOwn(before, key)) restore(key);
    }
    return refreshInspector;
  }
  const applyHistorySnapshot = (snapshot: LoadoutState, persistedImport = false) => {
    const { values } = state;
    const averaging = isLowerwearAveraging();
    const alternateAvailable = alternateLowerwearAvailable();
    Object.assign(state, snapshot);
    // Public/legacy samples may omit these settings. A complete snapshot restore
    // must not retain properties that a later import added to the same object.
    for (const key of ['masterBeastSpiritStoneColor', 'petSkillAttackEnabled', 'nutProtectionPotionEnabled', 'nephronRaidEnabled', 'suppressionTitleEnabled', 'classSkillVersions', 'bossHealthCondition'] as const) {
      if (!Object.hasOwn(snapshot, key)) delete (state as Partial<LoadoutState>)[key];
    }
    if (!persistedImport) {
      const cleanedTransforms = normalizeTransformationValues(data.transformations, state.values);
      const clearedEngravings = clearInvalidWeaponEngravingFields(state.values);
      if (clearedEngravings.length) cleanedTransforms.messages.push(`已清除無效或重複的刻印石欄位：${clearedEngravings.join('、')}。`);
      if (cleanedTransforms.messages.length) transferStatus.textContent = cleanedTransforms.messages.join(' ');
      normalizeOptionalEffectValues(state.values, catalogIndex);
    }
    renderClassPicker();
    toggle.checked = state.lowerwearAlternativeEnabled;
    nephronRaidToggle.checked = state.nephronRaidEnabled;
    suppressionTitleToggle.checked = state.suppressionTitleEnabled === true;
    syncBossHealthControls();
    renderBattleSettings();
    renderSkillDamageShare();
    update(true, persistedImport);
    const refreshInspector = restoreEditorFields(values, state.values);
    if (refreshInspector || averaging !== isLowerwearAveraging() || alternateAvailable !== alternateLowerwearAvailable()) {
      renderInspector();
    }
    renderTitleInput();
    globalToggles?.forEach(({ input, key }) => { if (input.checked !== state[key]) input.checked = state[key]; });
    refreshRightIceSelectors();
  };
  const loadTransfer = createTransferLoader();
  const validateProfile = async (profile: {loadout: LoadoutState; baseline?: LoadoutState | null}) => {
      const {invalidLoadoutFields} = await loadTransfer();
      for (const [label, candidate] of [['配置',profile.loadout],['比較基準',profile.baseline]] as const) {
        if (!candidate) continue;
        if (!catalogIndex.activeClasses.some(entry => entry.id === candidate.Job)) throw Error(label + '的職業已無效，原存檔與草稿均保留。');
        const invalidFields = invalidLoadoutFields(candidate, data, catalogIndex);
        const checked = structuredClone(candidate);
        const invalid = [
          ...invalidFields,
          ...clearInvalidAccessoryAppraisals(checked),
          ...clearDuplicateTransformationChoices(checked),
          ...normalizeTransformationValues(data.transformations, checked.values).fields,
          ...clearDuplicateNephronTransformationChoices(checked),
          ...normalizeNephronMagazineSelections(checked.values,catalogIndex).clearedFields,
        ];
        if (invalid.length) throw Error(label + '含無效欄位（' + invalid.join('、') + '）。');
        if (label === '比較基準') {
          const evaluated = evaluateLoadout(data, candidate);
          if (!evaluated.attributes) throw Error('此配置的比較基準無法套用目前資料；請先備份，原草稿未變更。');
        }
      }
    };
  const profilesUi = mountProfileManager({root: battlePanel, draft: profileDraft, readOnly: sampleMode,
    mobileTransferActions, working: () => ({loadout: state, baseline}), validate: validateProfile,
    exportDraft: async snapshot => (await loadTransfer()).exportWorkingLoadout(snapshot),
    readLoadout: async archive => {
      const {readLoadoutArchive} = await loadTransfer();
      const imported = readLoadoutArchive(archive, state, data, catalogIndex);
      const candidate = imported.state;
      if (imported.exact) await validateProfile({loadout: candidate, baseline: imported.baseline});
      else {
        // The v3 decoder also serves recovery tools. Never apply an unresolved
        // equipment hash as an empty slot through the interactive importer.
        const values = archive.values as Record<string, unknown>;
        const unresolved = imported.clearedFields.filter(field => catalogIndex.equipmentMappings.has(field)
          && typeof values[String(codeForFieldId(field))] === 'number');
        if (unresolved.length) throw Error('舊配裝的裝備代碼無法核對（' + unresolved.join('、') + '）。');
        normalizePortraitAwakeningValues(candidate);
        imported.clearedFields.push(...clearDuplicateTransformationChoices(candidate), ...clearDuplicateNephronTransformationChoices(candidate), ...clearInvalidAccessoryAppraisals(candidate));
        normalization.applyWeaponMagicStonePreset(data, candidate, String(candidate.values[data.weaponGrades.settingKey] ?? ''));
        normalizeOptionalEffectValues(candidate.values, catalogIndex);
      }
      return imported;
    },
    applyImport: (candidate, nextBaseline) => {
      if (!sampleMode && !profileDraft.write(candidate, nextBaseline)) throw Error(profileDraft.error);
      if (baseline !== nextBaseline) {
        baseline = nextBaseline && sealBaseline(structuredClone(nextBaseline));
        baselineEvaluationCache.clear();
      }
      applyHistorySnapshot(candidate, true);
    },
    apply: profile => {
      baseline = profile.baseline ? sealBaseline(structuredClone(profile.baseline)) : null;
      baselineEvaluationCache.clear();
      history.reset(profile.loadout);
      applyHistorySnapshot(structuredClone(profile.loadout));
    },
  });
  refreshProfiles = profilesUi.refresh;
  const undo = () => {
    const previous = history.undo();
    if (previous) applyHistorySnapshot(previous);
  };
  const redo = () => {
    const next = history.redo();
    if (next) applyHistorySnapshot(next);
  };
  const restoreBaseline = () => {
    if (!baseline || !baselineIsValid || history.matches(baseline)) return;
    applyHistorySnapshot(structuredClone(baseline));
  };
  const setBaseline = () => {
    try {
      const candidate = baseline && baselineIsValid && configurationStatesEqual(baseline, state)
        ? baseline : sealBaseline(structuredClone(state));
      const changed = candidate !== baseline;
      if (changed) {
        const evaluation = baselineEvaluationCache.get(data, candidate, calculationDataRevision, battleDefense.rate, battleDefense.defenseIgnoreAdditive)!;
        if (!evaluation.attributes) throw evaluation.attributeError;
        baseline = candidate;
        baselineIsValid = true;
      }
      // Keep the draft conflict check even when the existing evaluation is still valid.
      const stored = sampleMode ? false : saveState(candidate, true);
      if (changed) renderResults();
      refreshHistoryControls();
      saveStatus.textContent = stored ? '比較基準已儲存' : '比較基準僅保留至關閉頁面';
    } catch {
      renderResults();
      refreshHistoryControls();
    }
  };
  undoButton.addEventListener('click', undo);
  redoButton.addEventListener('click', redo);
  restoreBaselineButton.addEventListener('click', restoreBaseline);
  baselineButton.addEventListener('click', setBaseline);
  const isEditableHistoryTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    if (target.isContentEditable || target.closest('[contenteditable="true"], [role="textbox"]')) return true;
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
    if (target instanceof HTMLInputElement) return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'color'].includes(target.type);
    return false;
  };
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || document.querySelector('.profile-dialog[open]')) return;
    const action = historyShortcutAction(event, isEditableHistoryTarget(event.target));
    if (action === 'undo' && history.canUndo) { event.preventDefault(); undo(); }
    else if (action === 'redo' && history.canRedo) { event.preventDefault(); redo(); }
  });
  refreshHistoryControls();
  refreshSlots(); renderInspector(); renderTitleInput(); renderBeastAccessories(); renderMasterBeastColorSelector();
  syncGlobalInputs(); syncWeaponStones(); renderRightIceSetSelectors(); renderResults(); refreshHistoryControls();
  if (optimizerApplied) {
    history.record(state);
    const stored = saveState(state);
    saveStatus.textContent = stored
      ? '冰裝穿搭已套用並儲存；可以使用復原返回原配裝。'
      : '冰裝穿搭已套用，但此瀏覽器無法儲存設定。';
    refreshHistoryControls();
  } else if (optimizerApplyMessage) {
    saveStatus.textContent = optimizerApplyMessage;
  }
  disclosurePreferences.restore(document);
}
start().catch(error => { document.querySelector('#app')!.innerHTML = `<section class="error-card"><h1>無法載入工具</h1><p>${h(error instanceof Error ? error.message : error)}</p></section>`; });
