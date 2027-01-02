import { headCooldownStoneAttribute, headCooldownStoneRolls } from '../calculation/equipment-effects.ts';
import { RESONANCE_INPUT_MAX_POINTS } from '../calculation/resonance-input.ts';
import { cooldownDescription } from './right-ice-cooldown.ts';
import { catalogIdentity, catalogLabel, assertCatalogSelections, rightIceDisplayGroup } from './catalog-identity.ts';
import { ProfileDraft } from './profile-draft.ts';
import { mountProfileManager } from './loadout-profiles-ui.ts';
import { equipmentProgress, equipmentProgressFields, equipmentProgressChoiceFields } from './equipment-progress.ts';
import { beastSkillParticipates, beastSkills, beastSkillValueChoices, readBeastSkillSelection } from '../calculation/beast-armor-skill.ts';
import { beastAccessoryStatus } from './beast-accessory-status.ts';
import { beastFields } from './beast-accessory-fields.ts';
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
import { createResultCardsView, createDamageFormula, type StatCardContent } from './result-cards-view.ts';
import { sourceLabel as resolveSourceLabel } from './source-labels.ts';
import { createScoreSummary, renderEquipmentDamageSummary, renderFinalDamageNumber, updateDamageNumber } from './damage-summary-view.ts';
import { initializeSkillSelections } from '../features/buff-simulator/calculation/class-skill-definitions.ts';
import { getClassSkillVersionOptions, isClassSkillVersionEnabled, normalizeClassSkillVersions } from '../calculation/class-skill-versions.ts';
import { type AccessoryEffectOption } from '../calculation/equipment-effects.ts';
import { loadGameData, readJson, escapeHtml as h, formatNumber as fmt } from './data.ts';
import { parseStateValue, readState, readBaseline, resolveBossDefenseInput, normalizePortraitAwakeningValues as normalizePortraitValues, normalizeTranscendenceSkillDamageShare, type LoadoutState } from './state.ts';
import { upgradeCatalogState } from './legacy-catalog.ts';
import { codeForFieldId } from './field-lookup.ts';
import { createTransferLoader } from './loadout-transfer-loader.ts';
import { normalizeOptionalEffectValues, normalizeEquipmentEdit, isUnrelatedEffectValue, normalizeNephronMagazineSelections, normalizeBossHealthCondition, DEFAULT_BOSS_HEALTH_CONDITION } from './state.ts';
import { equipmentDefenseRates, evaluateLoadout as evaluateLoadoutBase, projectDamage as projectDamageBase } from './projection.ts';
import { updateLoadoutDefense } from '../calculation/loadout-engine.ts';
import { createBattleDefenseStore } from './battle-defense-state.ts';
import { refreshWhenVisible } from '../features/buff-simulator/frontend/storage-keys.ts';
import { createBattleDefenseEditor } from './battle-defense-ui.ts';
import { createBaselineEvaluationCache } from './baseline-evaluation.ts';
import { createAttributeEquivalencePanel } from './attribute-equivalence-ui.ts';
import { createDisclosurePreferences } from './disclosure-preferences.ts';
import { compareLoadoutResults } from './calculation-comparison.ts';
import { renderCalculationComparisonHtml } from './calculation-comparison-view.ts';
import { createPicker, updatePicker, replacePickerOptions, disposePickers, type PickerOption } from './picker.ts';
import { circuitBoardRowsField, circuitBoardView, readCircuitBoardRows, serializeCircuitBoardRows, normalizeCircuitPercentage } from './circuit-board-rows.ts';
import { renderSlotContent, updateSlotState, renderEquipmentHeading, createEditorSection, attributeValueGrid, statusLabels } from './equipment-workspace.ts';
import { createCatalogIndexScope } from './catalog-index.ts';
import { canonicalizeNumber, preventScientificNotation } from './numeric-input.ts';
import { classCodeInput } from './class-code.ts';
import { resolveUnsignedInteger, sanitizeUnsignedInteger } from './direct-input.ts';
import { configurationStatesEqual, historyShortcutAction, LoadoutHistory, sealBaseline } from './history.ts';
import { takeIceOptimizerHandoff, type IceOptimizerHandoff } from './ice-optimizer-handoff.ts';

async function start() {
  const sampleId = new URLSearchParams(location.search).get('sample');
  if (sampleId !== null && !/^[a-z0-9-]+$/.test(sampleId)) throw new RangeError('驗算範例名稱無效。');
  const sampleMode = sampleId !== null;
  const [data, sample] = sampleMode
    ? await Promise.all([loadGameData(), readJson<LoadoutState>(`examples/${sampleId}.json`)])
    : [await loadGameData()] as const;
  const visibleNumberFormatter = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 3 });
  const twoDecimalFormatter = new Intl.NumberFormat('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const battleDefense = createBattleDefenseStore(window);
  const evaluateLoadout = (game: typeof data, loadout: LoadoutState, rates = true, input = false, reuseEquipment = false) =>
    evaluateLoadoutBase(game, loadout, rates, input, battleDefense.rate, battleDefense.defenseIgnoreAdditive,
      reuseEquipment ? battleSource : undefined);
  const projectDamage = (game: typeof data, loadout: LoadoutState) => projectDamageBase(game, loadout, battleDefense.rate, battleDefense.defenseIgnoreAdditive);
  // This page loads GameData once. Controls/import/history change state, never this data.
  // A future in-session data/parameter refresh must replace this revision token.
  const calculationDataRevision = Symbol('loaded-game-data');
  const catalogIndex = createCatalogIndexScope().get(data, calculationDataRevision);
  const spiritClassInput = classCodeInput(catalogIndex.spiritClassCodes);
  const baselineEvaluationCache = createBaselineEvaluationCache();
  const profileDraft = new ProfileDraft(undefined, sampleMode);
  let refreshProfiles = () => {};
  const savedLoadoutAtStartup = profileDraft.loadoutRaw;
  const initialState = sampleMode
    ? parseStateValue(sample)
    : readState(catalogIndex.activeClasses[0]?.id ?? 'DaB', savedLoadoutAtStartup);
  if (!initialState) throw Error('範例配裝格式無效。');
  const state = sampleMode ? upgradeCatalogState(initialState, 'in-place') : initialState;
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
  const startupTransformationValues = normalizeTransformationValues(data.transformations, state.values, catalogIndex.transformationRules);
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
  const beastAccessorySlots = [
    { id: 'headwear', label: '頭飾', icon: 'hair', ...beastFields.head },
    { id: 'armor', label: '盔甲', icon: 'upper', ...beastFields.armor },
    { id: 'necklace', label: '項鍊', icon: 'necklace', ...beastFields.necklace },
    { id: 'ring-one', label: '指環 1', icon: 'ring', ...beastFields.ring1 },
    { id: 'ring-two', label: '指環 2', icon: 'ring', ...beastFields.ring2 },
  ] as const;
  let selectedBeastSlotId: typeof beastAccessorySlots[number]['id'] | null = null;
  const app = document.querySelector<HTMLElement>('#app')!;
  const workbench = document.querySelector<HTMLTemplateElement>('#workbench-template')!.content;
  workbench.getElementById('right-ice-limit')!.textContent = `最多選擇 ${data.rightIceSets.maxSelectedSets} 套`;
  app.replaceChildren(workbench);
  const disclosurePreferences = createDisclosurePreferences(document);
  const comparisonLabel = document.getElementById('comparison-label')!;
  const defenseEditor = createBattleDefenseEditor(battleDefense, new URL('./buff-simulator/', document.baseURI),
    disclosurePreferences.preferredOpen);
  defenseEditor.root.id = 'battle-defense-context';
  const battlePanel = app.querySelector<HTMLElement>('.battle-panel')!;
  battlePanel.after(defenseEditor.root);
  const saveStatus = battlePanel.querySelector<HTMLElement>('#save-status')!;
  const transferStatus = battlePanel.querySelector<HTMLElement>('#transfer-status')!;
  battleDefense.subscribeCalculation(refreshWhenVisible(() => {
    // 設定持續同步，但切回分頁時只需計算與畫面不同的最終數值。
    const shown = battleSource?.comparisonInput;
    if (shown && (shown.externalDefenseBreakRate ?? 0) === battleDefense.rate
      && (shown.defenseIgnoreAdditive ?? 0) === battleDefense.defenseIgnoreAdditive) return;
    renderResults('defense');
  }));
  const attributeEquivalence = createAttributeEquivalencePanel(data.attributes.attributes, {
    damage: visibleNumberFormatter, gain: twoDecimalFormatter,
  });
  const resultsDisclosure = app.querySelector<HTMLDetailsElement>('.results-panel')!;
  resultsDisclosure.after(attributeEquivalence.root);
  const benefitShortcut = app.querySelector<HTMLButtonElement>('.benefit-shortcut')!;
  const benefit = mountAttributeBenefit(data.attributes.attributes, benefitShortcut,
    () => JSON.stringify([state, battleDefense.rate, battleDefense.defenseIgnoreAdditive]));
  const canvasScroll = app.querySelector<HTMLElement>('.canvas-scroll')!;
  const canvasNav = app.querySelector<HTMLElement>('.canvas-navigation')!;
  for (const button of canvasNav.querySelectorAll('button')) {
    button.addEventListener('click', () => {
      const travel = canvasScroll.scrollWidth - canvasScroll.clientWidth;
      canvasScroll.scrollTo({ left: travel * Number(button.dataset.position),
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    });
  }
  const skillShareControl = createSkillShareControl(
    () => state.transcendenceSkillDamageSharePct,
    value => { state.transcendenceSkillDamageSharePct = value; },
    () => update('battle'),
  );
  battlePanel.querySelector('.character-settings')!.append(skillShareControl.root);
  const renderSkillDamageShare = skillShareControl.render;
  const inspectorPanel = document.querySelector<HTMLElement>('#inspector')!;
  let activeSlotButton: HTMLButtonElement | undefined;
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
    if (mobileInspectorQuery.matches || !toolbarActions.contains(document.activeElement)) activeSlotButton?.focus();
    if (mobileInspectorQuery.matches) {
      disposeInspector();
      inspectorPanel.replaceChildren();
    }
  };
  const openInspector = (previous?: HTMLButtonElement) => {
    if (!mobileInspectorQuery.matches) return renderInspector(previous);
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
    releasePreviousInspector();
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
  if (mobileInspectorQuery.matches) placeActions();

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
  // 固定選項隨本頁的遊戲資料共用。涉及其他部位的排除條件仍在展開時判斷。
  let weaponEnhancements: readonly PickerOption[] | undefined;
  let armorEnhancements: readonly PickerOption[] | undefined;
  let forgingChoices: readonly PickerOption[] | undefined;
  let weaponAttributes: readonly PickerOption[] | undefined;
  let nephronAttributes: readonly PickerOption[] | undefined;
  let magazineOptions: readonly PickerOption[] | undefined;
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
    const lowerwearAttributes = new Set(circuitBoardView(state.values, lowerwear)
      .map(row => row.attribute).filter(attribute => conditionalAttributes.has(attribute)));
    return circuitBoardView(state.values, alternative)
      .find(row => lowerwearAttributes.has(row.attribute))?.attribute ?? null;
  };
  const circuitAttributeOptions = (slot: (typeof data.circuits.inputs)[number], rows: ReturnType<typeof readCircuitBoardRows>, rowIndex: number) => {
    if (!isLowerwearAveraging() || (slot.slot !== "lowerwear" && slot.slot !== "lowerwearAlternative")) return options(slot.attributeOptions);
    const peerSlot = slot.slot === "lowerwear" ? "lowerwearAlternative" : "lowerwear";
    const peer = data.circuits.inputs.find(entry => entry.slot === peerSlot);
    const conditionalAttributes = new Set(["強者%", "排熱%"]);
    const peerAttributes = new Set(peer
      ? circuitBoardView(state.values, peer).map(row => row.attribute)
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
    const prior = preserveDetails && target.firstElementChild ? new Map([...target.querySelectorAll<HTMLDetailsElement>('details')]
      .map(detail => [detailKey(detail), detail.open] as const)) : null;
    target.innerHTML = html; renderedHtml.set(target, html);
    if (html.includes('<details')) disclosurePreferences.restore(target);
    if (prior?.size) target.querySelectorAll<HTMLDetailsElement>('details').forEach(detail => {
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
  const pantsFields = [...new Set(pants.flatMap(slot => equipmentProgressFields(slot, catalogIndex)))];
  const slotViews = data.layout.slots.map(slot => {
    const isPants = pants.includes(slot);
    const dependencies = isPants ? pantsFields : equipmentProgressFields(slot, catalogIndex);
    const hasBadge = slot.group === 'rightIce' || slot.group === 'iceWeapon';
    return { slot, fields: dependencies, isPants, hasBadge, badge: undefined as number | undefined,
      button: null as HTMLButtonElement | null, displayed: new Array<string | number | undefined>(dependencies.length) };
  });
  let displayedAveraging: boolean, displayedAlternate: boolean;
  const lowerwearViews = slotViews.filter(view => view.isPants || view.slot.enabledBy);
  function refreshSlots(candidates = slotViews) {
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
    const changed = candidates.filter(({ slot, fields, button, isPants, displayed, hasBadge, badge }) => !button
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
  // 沿用各格的完成度欄位。共用左冰及互相影響的下衣都可能對應多格。
  function equipmentViewsByField() {
    const slots = new Map<string, typeof slotViews>();
    for (const view of slotViews) {
      const single = [view];
      for (const id of view.fields) {
        const prior = slots.get(id);
        slots.set(id, prior ? [...prior, view] : single);
      }
    }
    const badges = slotViews.filter(view => view.hasBadge);
    for (const id of data.rightIceSets.selectionFields) slots.set(id, badges);
    // 切換防具或彈匣可能清除其他部位的重複彈匣。
    const armor = slotViews.filter(view => view.slot.innerwearId);
    for (const part of data.nephronArmor.fields) {
      const slot = catalogIndex.innerwearById(part.slotId);
      if (slot) slots.set(slot.typeField, armor);
      slots.set(part.magazineField, armor);
      slots.set(part.magazineLevelField, armor);
    }
    const beasts = new Map<string, typeof beastViews[number]>();
    for (const view of beastViews) for (const id of view.fields) beasts.set(id, view);
    return { slots, beasts };
  }
  let equipmentViews: ReturnType<typeof equipmentViewsByField> | undefined;
  const refreshEquipmentUi = (fieldId?: string) => {
    if (fieldId !== undefined) {
      equipmentViews ??= equipmentViewsByField();
      const slots = equipmentViews.slots.get(fieldId);
      if (slots) refreshSlots(slots);
      const beast = equipmentViews.beasts.get(fieldId);
      if (beast) renderBeastAccessories([beast]);
      if (fieldId === 'MasterBeast.OverallPotential') renderMasterBeastColorSelector();
      return;
    }
    refreshSlots();
    const changed = beastViews.filter(({ fields, displayed }) => fields.some((id, i) => displayed[i] !== state.values[id]));
    if (changed.length) renderBeastAccessories(changed);
    if (displayedColor !== state.masterBeastSpiritStoneColor || displayedPotential !== val('MasterBeast.OverallPotential')) renderMasterBeastColorSelector();
  };
  // 全域設定與武器魔力石都由配裝還原，收合後可釋放欄位。
  function deferredEditor(panel: HTMLDetailsElement, render: () => void, release: () => void) {
    disclosurePreferences.restore(panel);
    let mounted = false;
    const sync = (event?: Event) => {
      if (event && !panel.isConnected) return;
      if (!panel.open) {
        if (mounted) {
          release();
          mounted = false;
        }
      } else if (!mounted || !event) {
        render();
        mounted = true;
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
  // Imports are already persisted. Preserve the first edit's normalization even
  // if the user edits a stage field before opening any equipment controls.
  let importedEquipment = false;
  const update = (change: 'equipment' | 'effects' | 'battle' | 'lowerwear' | 'restore' | { fieldId: string; inactiveEffect?: boolean } = 'equipment', persistedImport = false) => {
    releasePreviousInspector();
    const editedField = typeof change === 'object' && !importedEquipment ? change.fieldId : undefined;
    if (editedField !== undefined) {
      normalizeEquipmentEdit(state.values, catalogIndex, editedField);
    } else if (!persistedImport && (importedEquipment || change === 'equipment' || change === 'restore')) {
      const magazines = normalizeNephronMagazineSelections(state.values, catalogIndex);
      const effects = normalizeOptionalEffectValues(state.values, catalogIndex);
      if (change !== 'restore' && (magazines.changed || effects)) change = 'equipment';
    }
    importedEquipment = persistedImport;
    const changed = history.record(state);
    if (!changed && change !== 'restore') {
      refreshHistoryControls();
      return;
    }
    // Imports report completion (including dropped fields) in the profile manager.
    saveStatus.textContent = persistedImport ? '' : sampleMode ? '驗算範例模式：本頁調整不儲存'
      : saveState(state) ? '已儲存於此裝置' : '此瀏覽器無法儲存設定';
    if (change === 'lowerwear') refreshSlots(lowerwearViews);
    else if (change !== 'battle' && change !== 'effects') refreshEquipmentUi(editedField);
    // 匯入後首次整理、上次計算失敗或效果開始／停止生效時仍要重算。
    if (typeof change !== 'object' || !change.inactiveEffect || !editedField || !battleSource?.damage) {
      renderResults(change === 'battle' ? 'battle' : 'full');
    }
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
  let inspectorPickers = new Map<string, HTMLElement>();
  function setFieldDisabled(picker: HTMLElement, disabled: boolean, hint: string, placeholder = '搜尋或選擇…') {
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
    input.placeholder = disabled ? hint : placeholder;
  }
  const field = (parent: HTMLElement, label: string, fieldId: string, choices: readonly PickerOption[], syncDependents?: () => void, disabled = false, disabledHint = '請先選擇屬性') => {
    const beastSkill = beastSkills.find(skill => skill.effect === fieldId || skill.value === fieldId);
    const engraving = weaponEngravingSlots.find(slot => slot.effectField === fieldId || slot.valueField === fieldId);
    // 舊聖獸配裝未設定勾選時仍採計有效數值。刻印石則須勾選，且強化檔位也算有效值。
    const inactive = beastSkill ? () => val(beastSkill.enabled) === '0' || !Number(val(beastSkill.value))
      : engraving ? () => val(engraving.enabledField) !== '1' || !val(engraving.valueField)
      : undefined;
    const picker = createPicker(label, choices, val(fieldId), value => {
      if (syncDependents && val(fieldId) === value) return;
      const wasInactive = inactive?.();
      const transformSlot = data.transformations.slots.find(slot => slot.choiceField === fieldId);
      if (transformSlot && state.values[fieldId] === UNRELATED_TRANSFORMATION && value !== UNRELATED_TRANSFORMATION) {
        delete state.values[transformSlot.valueField];
      }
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
        const validRolls = catalogIndex.resolveFieldChoices(rollField, { [fieldId]: value });
        if (!validRolls?.some(roll => String(roll) === val(rollField))) delete state.values[rollField];
      }
      state.values[fieldId] = value;
      if (engraving?.effectField === fieldId) clearInvalidWeaponEngravingFields(state.values);
      if (transformSlot) {
        const cleaned = normalizeTransformationValues(data.transformations, state.values, catalogIndex.transformationRules);
        if (cleaned.messages.length) transferStatus.textContent = cleaned.messages.join(' ');
      }
      for (const armor of data.nephronArmor.fields) {
        const transform = armor.transformFields.find(entry => entry.attributeField === fieldId);
        if (transform) delete state.values[transform.valueField];
        if (armor.magazineField === fieldId) delete state.values[armor.magazineLevelField];
      }
      const accessory = data.accessoryEffects.groups.find(group => group.selectionField === fieldId);
      let clearedOtherSlot = false;
      if (accessory) {
        const cleared = clearInvalidAccessoryAppraisals(state);
        if (cleared.length) {
          clearedOtherSlot = cleared.some(id => !accessory.inputFields.includes(id));
          transferStatus.textContent = `已清除不符合目前裝備的鑑定選項（${cleared.length} 個欄位）。`;
        }
      }
      update(clearedOtherSlot ? 'equipment' : { fieldId, inactiveEffect: wasInactive && inactive?.() });
      if (rightIceFields.has(fieldId)) refreshRightIceSelectors();
      syncDependents?.();
    }, undefined, fieldId.startsWith('MasterBeast.') || progressChoices.has(fieldId));
    picker.dataset.fieldId = fieldId;
    if (!syncDependents && !disabled && !selectedBeastSlotId && equipmentProgressFields(selected, catalogIndex).includes(fieldId)) {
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
          update({ fieldId });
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
                update({ fieldId });
              });
              input.addEventListener('blur', () => {
                if (input.value === '') input.value = lastValidValue;
                input.setAttribute('aria-invalid', 'false');
              });
            } else if (editableDecimal) {
              const isDecimalDraft = (value: string) => /^\d*(?:\.\d*)?$/.test(value);
              const isCompleteDecimal = (value: string) => /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value);
              const isAllowedNumber = (value: number) => {
                const minimum = constraints?.min;
                const maximum = constraints?.max;
                const step = typeof constraints?.step === 'number' ? constraints.step : undefined;
                if (!Number.isFinite(value) || (minimum !== undefined && value < minimum - 1e-9) || (maximum !== undefined && value > maximum + 1e-9)) return false;
                if (step === undefined) return true;
                const stepIndex = (value - (minimum ?? 0)) / step;
                return Math.abs(stepIndex - Math.round(stepIndex)) <= 1e-8;
              };
              const formatEditableDecimal = (value: number) => String(canonicalizeNumber(value));
              const storeEditableDecimal = (value: number) => canonicalizeNumber(percentage ? value / 100 : value);
              const savedDecimal = () => val(fieldId) === '' ? '' : formatEditableDecimal(Number(val(fieldId)) * (percentage ? 100 : 1));
              const saveDecimal = (value: number | '') => {
                const stored = value === '' ? '' : storeEditableDecimal(value);
                if (state.values[fieldId] === stored) return;
                state.values[fieldId] = stored;
                update({ fieldId });
              };
              const isValidInsertion = (inserted: string) => {
                const start = input.selectionStart ?? input.value.length;
                const end = input.selectionEnd ?? start;
                return isDecimalDraft(input.value.slice(0, start) + inserted + input.value.slice(end));
              };
              const commitDecimal = () => {
                const raw = input.value;
                if (raw === '') {
                  input.setAttribute('aria-invalid', 'false');
                  return;
                }
                const normalized = raw.startsWith('.') ? `0${raw}` : raw;
                const parsed = Number(normalized);
                if (!isCompleteDecimal(normalized) || normalized.endsWith('.') || !isAllowedNumber(parsed)) {
                  input.value = savedDecimal();
                  input.setAttribute('aria-invalid', 'true');
                  return;
                }
                input.value = formatEditableDecimal(parsed);
                input.setAttribute('aria-invalid', 'false');
                saveDecimal(parsed);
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
                  saveDecimal('');
                  return;
                }
                if (!isCompleteDecimal(raw) || raw.endsWith('.')) return;
                const parsed = Number(raw);
                if (!isAllowedNumber(parsed)) {
                  input.setAttribute('aria-invalid', 'true');
                  return;
                }
                saveDecimal(parsed);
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
                  update({ fieldId });
                  return;
                }
                if (input.value !== '' && constraints?.min !== undefined && Number(input.value) < constraints.min) {
                  input.value = val(fieldId) === '' ? '' : String(Number(val(fieldId)) * (percentage ? 100 : 1));
                  return;
                }
                if (!input.validity.valid) return;
                state.values[fieldId] = input.value === '' ? '' : Number(input.value) / (percentage ? 100 : 1);
                update({ fieldId });
              });
            }
    wrapper.append(input); parent.append(wrapper);
    return input;
  };
  // 部位編輯區可能有未送出的草稿，只延後首次建立。建立時已讀取展開偏好，不必再搜尋子區塊。
  const waitingSections = new WeakMap<HTMLDetailsElement, () => void>();
  inspectorPanel.addEventListener('toggle', event => {
    const panel = event.target;
    if (!(panel instanceof HTMLDetailsElement) || !panel.open) return;
    const mount = waitingSections.get(panel);
    if (!mount) return;
    waitingSections.delete(panel);
    mount();
  }, true);
  function editorSection(parent: HTMLElement, label: string, render: (body: HTMLElement) => void, open = false, preferenceLabel = label) {
    const key = `inspector:${selectedBeastSlotId ?? selected.id}:${preferenceLabel}`;
    const expanded = disclosurePreferences.preferredOpen(key, open);
    const body = createEditorSection(parent, label, key, expanded);
    if (expanded) render(body);
    else waitingSections.set(body.parentElement as HTMLDetailsElement, () => render(body));
  }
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
      update({ fieldId });
    });
    toggle.append(input, caption);
    parent.append(toggle);
  };
  function globalToggle(key: 'petSkillAttackEnabled' | 'nutProtectionPotionEnabled', caption: string) {
    const label = document.createElement('label');
    label.className = 'pet-skill-toggle';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.addEventListener('change', () => { state[key] = input.checked; update('effects'); });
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
        update('effects');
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
        update({ fieldId });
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
    const previous = activeSlotButton;
    if (previous === button) {
      // 手機關閉後仍會選中原部位，再次點選時要重新開啟編輯區。
      if (!mobileInspectorQuery.matches && inspectorPanel.childElementCount) return;
    } else {
      previous?.classList.remove('selected');
      previous?.setAttribute('aria-pressed', 'false');
      activeSlotButton = button;
      button.classList.add('selected');
      button.setAttribute('aria-pressed', 'true');
    }
    openInspector(previous);
  }
  function positionBeastAccessories(root: HTMLElement) {
    const rightIceEarring = data.layout.slots.find(slot => slot.selectionField === 'Right.Ice.Earring');
    const rightIceNecklace = data.layout.slots.find(slot => slot.selectionField === 'Right.Ice.Necklace');
    const rightIceSupport = data.layout.slots.find(slot => slot.selectionField === 'Right.Ice.Support');
    const accessoryWeapon = data.layout.slots.find(slot => slot.selectionField === 'Accessory.WeaponAccessory');
    const accessoryRingOne = data.layout.slots.find(slot => slot.selectionField === 'Accessory.Ring1');
    const accessoryRingTwo = data.layout.slots.find(slot => slot.selectionField === 'Accessory.Ring2');
    if (rightIceEarring && rightIceNecklace && rightIceSupport && accessoryWeapon && accessoryRingOne && accessoryRingTwo) {
      const rightIceToAccessoryGap = accessoryWeapon.x - rightIceSupport.x;
      const beastCenterX = rightIceEarring.x - rightIceToAccessoryGap;
      const beastRingStep = accessoryRingTwo.x - accessoryRingOne.x;
      const ringOneX = beastCenterX - beastRingStep;
      const canvas = root.closest<HTMLElement>('.equipment-canvas')!;
      canvas.style.setProperty('--beast-accessory-center-x', `${beastCenterX}%`);
      canvas.style.setProperty('--beast-ring-one-x', `${ringOneX}%`);
      canvas.style.setProperty('--beast-ring-two-x', `${beastCenterX}%`);
    }
  }
  function renderBeastAccessories(views = beastViews) {
    const root = document.getElementById('beast-accessory-fields')!;
    if (!beastButtons.size) positionBeastAccessories(root);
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
  // 聖獸技能與刻印石的「無關傷害」都顯示 0，存檔仍各自沿用原有規則。
  function effectRoll(grid: HTMLElement, effectField: string, valueField: string, label: string,
    choicesFor: (effect: string) => PickerOption[], emptyHint: string, unrelatedHint: string) {
    let picker: HTMLElement;
    return () => {
      const effect = val(effectField);
      const unrelated = effect === 'unrelated';
      const choices = unrelated ? [] : choicesFor(effect);
      const hint = unrelated ? unrelatedHint : emptyHint;
      if (!picker) {
        picker = field(grid, '數值', valueField, choices, undefined, !choices.length, hint);
        picker.querySelector('input')!.setAttribute('aria-label', label);
        if (unrelated) updatePicker(picker, '0', true);
      } else {
        replacePickerOptions(picker, choices, unrelated ? '0' : val(valueField));
        setFieldDisabled(picker, !choices.length, hint);
      }
      if (!choices.length) picker.querySelector<HTMLButtonElement>('.picker-clear')!.hidden = true;
    };
  }
  function renderBeastInspector(panel: HTMLElement) {
    const slot = beastAccessorySlots.find(candidate => candidate.id === selectedBeastSlotId)!;
    panel.innerHTML = renderEquipmentHeading('聖獸飾品', slot.label, slot.icon, '', '', true);
    editorSection(panel, '固定效果', fixed => {
      if (slot.fixedFields) slot.fixedFields.forEach((fieldId, index) => field(
        fixed,
        `固定效果 ${index + 1}`,
        fieldId,
        validationChoices(fieldId),
      ));
      else fixed.insertAdjacentHTML('beforeend', `<p class="panel-note">${h(slot.label)}的鑑定效果與傷害無關，無需設定。</p>`);
    }, true);

    editorSection(panel, '精靈石', stone => {
      if (slot.stoneFields && slot.stoneCategory) {
        const [attributeField, valueField] = slot.stoneFields;
        const stoneGrid = attributeValueGrid(stone);
        const rolls = () => slot.stoneCategory === 'head' && val(attributeField) === headCooldownStoneAttribute
          ? headCooldownStoneChoices : validationChoices(valueField, true);
        const disabled = () => !val(attributeField) || val(attributeField) === '無關傷害';
        field(stoneGrid, '精靈石屬性', attributeField, options(data.masterBeast.customAttributeOptions[slot.stoneCategory]), () => {
          replacePickerOptions(roll, rolls(), val(valueField));
          setFieldDisabled(roll, disabled(), '請先選擇屬性');
        });
        const roll = field(stoneGrid, '精靈石數值（%）', valueField, rolls(), undefined, disabled());
      } else {
        stone.insertAdjacentHTML('beforeend', `<p class="panel-note">盔甲精靈石的個別屬性不影響傷害，無需設定。精靈石套裝增幅 ${fmt(data.masterBeast.armorSpiritStoneSetEffect.multiplicativeDamagePct)}% 已預設套用。</p>`);
      }
    }, true);

    editorSection(panel, '迷鏡變換', mirrorArea => {
      const mirrorGrid = attributeValueGrid(mirrorArea, 'beast-mirror-grid');
      const mirrorOptions = options(data.masterBeast.customAttributeOptions.mirror);
      const rules = data.masterBeast.mirrorValueRules;
      slot.mirrorFields.forEach(([attributeField, valueField], index) => {
        const initialAttribute = val(attributeField);
        const initialRule = rules.byAttribute[initialAttribute] ?? rules.default;
        const limits = { min: 0, max: initialRule.maxPct, step: initialRule.stepPct };
        field(mirrorGrid, '迷鏡變換屬性', attributeField, mirrorOptions, syncMirror);
        const input = numeric(mirrorGrid, '數值(%)', valueField, true, limits, false, true);
        input.setAttribute('aria-label', `迷鏡變換 ${index + 1} 數值(%)`);
        const setDisabled = (disabled: boolean) => setFieldDisabled(input.parentElement!, disabled, '此屬性無需數值', '請填寫數值');
        if (initialAttribute === '無關傷害') setDisabled(true);
        function syncMirror() {
          const attribute = val(attributeField);
          const rule = rules.byAttribute[attribute] ?? rules.default;
          limits.max = rule.maxPct;
          limits.step = rule.stepPct;
          input.max = String(limits.max);
          input.step = String(limits.step);
          input.value = val(valueField) === '' ? '' : String(canonicalizeNumber(Number(val(valueField)) * 100));
          input.removeAttribute('aria-invalid');
          setDisabled(attribute === '無關傷害');
        }
      });
    }, true, '迷鏡效果');

    const skill = beastSkills.find(candidate => candidate.slotId === slot.id);
    if (skill) editorSection(panel, '聖獸技能', area => {
      const row = document.createElement('div');
      row.className = 'skill-participation-row';
      area.append(row);
      const checked = beastSkillParticipates(skill, readBeastSkillSelection(skill, state.values));
      appendParticipationToggle(row, skill.enabled, '該聖獸技能是否參與計算', slot.label, checked);
      const grid = attributeValueGrid(row);
      const syncRoll = effectRoll(grid, skill.effect, skill.value, `${slot.label} 聖獸技能數值`,
        effect => beastSkillValueChoices(skill, effect).map(value => ({ value: String(value), label: `${value}%` })),
        '先選技能屬性', '此屬性無需數值');
      field(grid, '技能屬性', skill.effect, skill.effects.map(({ id, label }) => ({ value: id, label })), syncRoll);
      syncRoll();
    }, true);
  }
  function renderSlots(slots: typeof slotViews) {
    const container = document.getElementById('slots')!;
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
      const entry = slot.selectionField ? catalogIndex.equipmentEntry(slot.selectionField, configured) : undefined;
      const series = identity.series.get(entry?.item?.seriesId ?? '');
      const item = slot.weapon ? catalogLabel(data, weaponTypeField, selectedWeapon(state.values)) : entry?.label ?? '';
      const selectedItemName = isIceEquipment ? series?.abbreviation === 'full' ? item : series?.abbreviation === 'suffix' ? item.slice(-2) : item.slice(0, 2) : '';
      const rightIceEffectIndex = view.hasBadge ? rightIceSetEffectIndexes.get(series?.id ?? '') : undefined;
      view.badge = rightIceEffectIndex;
      const rightIceSetHint = rightIceEffectIndex ? `；屬於套效 ${rightIceEffectIndex}` : '';
      const inactive = !!slot.enabledBy && !alternateLowerwearAvailable();
      const progress = inactive ? 'empty' : equipmentProgress(slot, state, catalogIndex, entry);
      const pressed = !selectedBeastSlotId && selected.id === slot.id;
      if (pressed) activeSlotButton = button;
      toggleClass(button, 'inactive', inactive);
      toggleClass(button, 'right-ice-effect-1', rightIceEffectIndex === 1);
      toggleClass(button, 'right-ice-effect-2', rightIceEffectIndex === 2);
      toggleClass(button, 'right-ice-effect-3', rightIceEffectIndex === 3);
      const description = [group.name + ' ' + slot.label, item, slot.weapon ? configured : '', inactive ? '未啟用' : statusLabels[progress]].filter(Boolean).join(' · ') + rightIceSetHint;
      updateSlotState(button, progress, pressed, description);
      writeHtml(button, renderSlotContent(null, slot.label, selectedItemName, progress, rightIceEffectIndex));
    }
  }
  // 桌機快速比對兩個部位時，只短暫保留上一個未操作的面板，避免沿用輸入草稿或展開中的選單。
  let previousInspector: {
    button: HTMLButtonElement; nodes: ChildNode[]; pickers: typeof inspectorPickers; timer: number;
  } | undefined;
  let inspectorTouched = false;
  function takePreviousInspector() {
    const previous = previousInspector;
    if (previous) {
      window.clearTimeout(previous.timer);
      previousInspector = undefined;
    }
    return previous;
  }
  function releasePreviousInspector() {
    const previous = takePreviousInspector();
    if (!previous) return;
    for (const node of previous.nodes) if (node instanceof HTMLElement) disposePickers(node);
  }
  function touchInspector() {
    inspectorTouched = true;
    releasePreviousInspector();
  }
  for (const type of ['focus', 'pointerdown', 'click', 'input', 'change', 'keydown']) {
    inspectorPanel.addEventListener(type, touchInspector, true);
  }
  window.addEventListener('pagehide', releasePreviousInspector);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') releasePreviousInspector();
  });
  function disposeInspector() {
    inspectorPickers.clear();
    circuitEditor?.dispose();
    circuitEditor = undefined;
    disposePickers(inspectorPanel);
  }
  function renderInspector(previousButton?: HTMLButtonElement) {
    // On phones the empty inspector is only a host until a slot is opened.
    if (mobileInspectorQuery.matches && !inspectorPanel.childElementCount && !document.body.classList.contains('mobile-inspector-open')) return;
    const reuse = previousButton && previousInspector?.button === activeSlotButton ? takePreviousInspector() : undefined;
    if (!reuse) releasePreviousInspector();
    if (previousButton && !inspectorTouched && !circuitEditor && document.visibilityState === 'visible') {
      previousInspector = {
        button: previousButton, nodes: [...inspectorPanel.childNodes], pickers: inspectorPickers,
        timer: window.setTimeout(releasePreviousInspector, 10_000),
      };
      if (!reuse) inspectorPickers = new Map();
    } else disposeInspector();
    inspectorTouched = false;
    if (reuse) {
      inspectorPickers = reuse.pickers;
      inspectorPanel.replaceChildren(...reuse.nodes);
      return;
    }
    const content = document.createElement('div');
    if (selectedBeastSlotId) renderBeastInspector(content);
    else renderEquipmentInspector(content);
    inspectorPanel.replaceChildren(...content.childNodes);
  }
  // 變換和刻印石各自判斷互斥規則。改一列時，其他列只更新可選屬性。
  function exclusiveFields(available: (id: string) => readonly PickerOption[]) {
    const pickers = new Map<string, HTMLElement>();
    return (grid: HTMLElement, label: string, id: string, syncRoll: () => void) => {
      const picker = field(grid, label, id, available(id), () => {
        for (const [other, control] of pickers) {
          if (other !== id) replacePickerOptions(control, available(other), val(other));
        }
        syncRoll();
      });
      pickers.set(id, picker);
    };
  }
  function transformationFields(ids: string[], attributes: readonly PickerOption[]) {
    return exclusiveFields(id => attributes.filter(option => option.value === UNRELATED_TRANSFORMATION
      || !ids.some(other => other !== id && val(other) === option.value)));
  }
  function renderEquipmentInspector(panel: HTMLElement) {
    const group = data.layout.groups.find(group => group.id === selected.group)!;
    const innerwearSlot = selected.innerwearId ? catalogIndex.innerwearById(selected.innerwearId) : undefined;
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
      update({ fieldId: innerwearSlot.typeField }); renderInspector();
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
      const mapping = catalogIndex.equipmentMapping(selectionField)!;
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
      const appraisalGroup = isAccessory ? data.accessoryEffects.groups.find(entry => entry.selectionField === selectionField) : undefined;
      const picker = field(panel, selected.sharedSelection ? '左冰套裝（五部位共用）' : '選擇裝備', selectionField, choices, isAccessory ? syncAccessory : undefined);
      let accessoryNodes: Element[] = [];
      function syncAccessory() {
        for (const node of accessoryNodes) {
          if (node instanceof HTMLDetailsElement) {
            disclosurePreferences.remember(node);
            disposePickers(node);
            for (const id of appraisalGroup?.inputFields ?? []) inspectorPickers.delete(id);
          }
          node.remove();
        }
        const panel = document.createElement('div');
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
            const effectCount = appraisal.effectCount;
            editorSection(panel, '飾品鑑定', appraisalArea => {
              const itemOptions = appraisalGroup.optionsByEquipmentId?.[selectedItem.id] ?? appraisalGroup.options;
              const choices: PickerOption[] = itemOptions.map((option: AccessoryEffectOption) => ({ value: option.id, label: option.name }));
              appraisalGroup.inputFields.slice(0, effectCount).forEach((fieldId, index) => field(appraisalArea, `鑑定效果 ${index + 1}`, fieldId, choices));
            }, true);
          } else if (appraisal.canAppraise) {
            panel.insertAdjacentHTML('beforeend', '<p class="input-warning">此飾品的鑑定效果條數資料不正確，請檢查裝備 JSON。</p>');
          }
        }
        accessoryNodes = [...panel.children];
        picker.after(...accessoryNodes);
      }
      if (isAccessory) syncAccessory();
    }
    if (innerwearSlot) {
      armorEnhancements ??= options(Object.keys(data.innerwear.enhancementStats).map(level => 'Lv.' + level));
      forgingChoices ??= options(Object.keys(data.innerwear.forgingAttack));
      field(panel, '強化', innerwearSlot.enhancementField, armorEnhancements);
      field(panel, '鍛造', innerwearSlot.forgingField, forgingChoices);
      if (innerwearType === '內布隆') {
        const nephronField = data.nephronArmor.fields.find(entry => entry.slotId === innerwearSlot.id)!;
        editorSection(panel, '屬性變換', transformationArea => {
          const transformationGrid = attributeValueGrid(transformationArea, 'nephron-transformation-grid');
          const attributes = nephronAttributes ??= data.nephronArmor.transformations.map(entry => ({
            value: entry.name, label: entry.name.replace('（依強化等級）', '(×強化)'),
          }));
          const addAttribute = transformationFields(nephronField.transformFields.map(entry => entry.attributeField), attributes);
          nephronField.transformFields.forEach(({ attributeField, valueField }, index) => {
            const label = '變換 ' + (index + 1);
            addAttribute(transformationGrid, label + ' 屬性', attributeField, syncRoll);
            let roll: HTMLElement;
            function syncRoll() {
              const name = val(attributeField);
              const tiers = data.nephronArmor.transformations.find(entry => entry.name === name)?.tierValuesPct ?? [];
              const choices = tiers.map(value => ({ value: String(value / 100), label: value + '%' }));
              const hint = name === '無關傷害' ? '此屬性無需數值' : '請先選擇屬性';
              if (!roll) roll = field(transformationGrid, label + ' 數值（%）', valueField, choices, undefined, !tiers.length, hint);
              else {
                replacePickerOptions(roll, choices, name === '無關傷害' ? '0' : val(valueField));
                setFieldDisabled(roll, !tiers.length, hint);
              }
            }
            syncRoll();
          });
        }, true);

        editorSection(panel, '彈匣', magazineArea => {
          const magazineGrid = attributeValueGrid(magazineArea, 'nephron-magazine-grid');
          const otherMagazineIds = new Set<string>();
          for (const entry of data.nephronArmor.fields) {
            if (entry.slotId === nephronField.slotId) continue;
            const armor = catalogIndex.innerwearById(entry.slotId);
            if (armor && val(armor.typeField) === '內布隆') {
              const id = val(entry.magazineField);
              if (id) otherMagazineIds.add(id);
            }
          }
          const selectedMagazine = val(nephronField.magazineField);
          magazineOptions ??= data.nephronArmor.magazines.map(magazine => {
            const attributeName = (key: string) => key === 'multiplicativeDamagePct'
              ? '乘算%' : data.attributes.attributes.find(attribute => attribute.key === key)?.name ?? key;
            const levelKeys = [magazine.levelStatKey ?? magazine.statKey, ...(magazine.additionalLevelStatKeys ?? [])];
            const detail = magazine.id === 'combat-type-iii' ? '強烈、超越技傷%' : [
              ...levelKeys.filter((key): key is NonNullable<typeof key> => !!key).map(attributeName),
              ...Object.entries(magazine.baseStats ?? {}).map(([key, value]) => `${attributeName(key).replace(/%$/, '')}${fmt(value)}%`),
            ].join(' · ') || (magazine.otherEffects ?? []).join('；');
            return { value: magazine.id, label: magazine.name, detail };
          });
          const magazineChoices = otherMagazineIds.size
            ? magazineOptions.filter(option => !otherMagazineIds.has(option.value) || option.value === selectedMagazine)
            : magazineOptions;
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
            if (!levelPicker) levelPicker = field(magazineGrid, '彈匣等級', nephronField.magazineLevelField, choices, undefined, disabled, hint);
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
        }, true);
      }
    }
    if (selected.weapon) {
      weaponEnhancements ??= options(Object.keys(data.attack.weaponEnhancementFactors).map(level => `Lv.${level}`));
      field(panel, '武器強化', 'Weapon.ENHC', weaponEnhancements);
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
    const stoneFields = selected.stoneFields;
    if (stoneFields?.length) editorSection(panel, '魔法石', area => {
      const visibleStoneFields = innerwearSlot && innerwearType === "百億" ? stoneFields.slice(0, 4) : stoneFields;
      for (const [index, fieldId] of visibleStoneFields.entries()) {
        const mapping = catalogIndex.equipmentMapping(fieldId)!;
        field(area, `魔法石 ${index + 1}`, fieldId, magicStoneChoices(mapping));
      }
    }, true);
    const armorId = selected.innerwearId;
    if (armorId) {
      const isLowerwear = armorId === "lowerwear" || armorId === "lowerwearAlternative";
      if (innerwearType !== "內布隆") editorSection(panel, '鑑定', area => {
        const appraisal = data.appraisals.slots.find(slot => slot.id === armorId)!;
        const choices = data.appraisals.options.map(option => ({ value: option.id, label: option.name }));
        appraisal.inputFields.forEach((fieldId, i) => field(area, `鑑定 ${i + 1}`, fieldId, choices));
      });
      editorSection(panel, '電路板', board => {
        const circuit = data.circuits.inputs.find(slot => slot.slot === armorId)!;
        const readRows = () => readCircuitBoardRows(state.values, circuit.attributeField, circuit.valueField);
        circuitEditor = mountCircuitBoardEditor(board, circuit.attributeOptions, readRows, rows => {
          state.values[circuitBoardRowsField(circuit.attributeField)] = serializeCircuitBoardRows(rows);
          state.values[circuit.attributeField] = rows[0].attribute;
          state.values[circuit.valueField] = normalizeCircuitPercentage(rows[0].percentageValue);
          update({ fieldId: circuit.attributeField });
        }, (rows, index) => circuitAttributeOptions(circuit, rows, index));
        const conditionalCircuitConflict = isLowerwear && lowerwearConditionalCircuitConflict();
        if (!conditionalCircuitConflict) return;
        const warning = document.createElement("p");
        warning.className = "input-warning";
        warning.textContent = "下衣與強/排褲不可同時選擇「" + conditionalCircuitConflict + "」。請讓兩套配置分別使用「強者%」與「排熱%」，以符合 Boss 體力切換條件。";
        board.append(warning);
      });
      editorSection(panel, '芯片與芯片調校', chipArea => {
        const chip = data.chipSlots.slots.find(slot => slot.id === armorId)!;
        const chipGrid = attributeValueGrid(chipArea);
        let tuning: HTMLElement;
        let warning: HTMLElement | undefined;
        const syncTuning = () => {
          const attribute = val(chip.attributeField);
          const chosen = data.chips.chips.find(entry => entry.id === attribute);
          const choices = chosen?.tuningLevels.map(level => ({
            value: level.level,
            label: level.level,
            detail: `${fmt(level.value)}%`,
          })) ?? [];
            if (!tuning) tuning = field(chipGrid, '芯片調校等級', chip.tuningField, choices, undefined, !attribute);
          else {
            replacePickerOptions(tuning, choices, val(chip.tuningField));
            setFieldDisabled(tuning, !attribute, '請先選擇屬性');
          }
          if (!isLowerwear) return;
          warning?.remove();
          const conflict = lowerwearConditionalChipConflict();
          if (!conflict) return;
          warning = document.createElement("p");
          warning.className = "input-warning";
          warning.textContent = "下衣與強/排褲不可同時使用「" + conflict + "」芯片。請讓兩套配置分別使用「強者%」與「排熱%」，以符合 Boss 體力切換條件。";
          chipArea.append(warning);
        };
        field(chipGrid, '芯片屬性', chip.attributeField, chipAttributeOptions(chip), syncTuning);
        syncTuning();
      });
    }
    if (selected.weapon) {
      editorSection(panel, '武器鑑定', appraisal => {
        Object.values(data.weaponAppraisals.groups).forEach((group, i) => field(appraisal, `鑑定 ${i + 1}`, group.settingKey,
          group.options.map(option => ({ value: option.id, label: option.name }))));
      });
      if (weapon === defaultWeapon) editorSection(panel, '武器變換', transform => {
        const transformationGrid = attributeValueGrid(transform, 'weapon-transformation-grid');
        const { slots, rules } = data.transformations;
        const attributes = weaponAttributes ??= [
          ...rules.map(rule => ({ value: rule.choice, label: rule.label })),
          { value: UNRELATED_TRANSFORMATION, label: UNRELATED_TRANSFORMATION },
        ];
        const addAttribute = transformationFields(slots.map(slot => slot.choiceField), attributes);
        slots.forEach(({ choiceField, valueField }, i) => {
          const label = `變換 ${i + 1}`;
          addAttribute(transformationGrid, label, choiceField, syncRoll);
          let picker: HTMLElement;
          function syncRoll() {
            const name = val(choiceField);
            const rule = catalogIndex.transformationRules.get(name);
            const choices = rule ? transformationRolls(rule).map(roll => ({
              value: String(roll / rule.valueMultiplier), label: String(roll) + (rule.valueMultiplier === 1 ? ' 級' : '%'),
            })) : [];
            const raw = state.values[valueField];
            const chosen = rule && raw !== undefined ? choices.find(option => Math.abs((Number(option.value) - Number(raw)) * rule.valueMultiplier) <= 1e-8) : undefined;
            const display = name === UNRELATED_TRANSFORMATION ? '0' : chosen?.value ?? '';
            if (!picker) {
              picker = createPicker(label + ' 數值', choices, display, value => {
                if (value === '') delete state.values[valueField];
                else state.values[valueField] = Number(value);
                update({ fieldId: valueField });
              });
              picker.dataset.fieldId = valueField;
              picker.querySelector('label')!.textContent = '數值';
              transformationGrid.append(picker);
            } else replacePickerOptions(picker, choices, display);
            picker.querySelector('input')!.disabled = !rule;
            picker.querySelector<HTMLButtonElement>('.picker-clear')!.hidden = !rule || display === '';
          }
          syncRoll();
        });
      });
      editorSection(panel, '刻印石', renderWeaponEngravings);
    }
  }
  function renderWeaponEngravings(engraving: HTMLElement) {
    const participationLabel = '該刻印石是否參與計算';
    const addEffect = exclusiveFields(fieldId => availableWeaponEngravingEffects(state.values, fieldId)
      .map(({ id, label }) => ({ value: id, label })));
    for (const { line, enabledField, effectField, valueField } of weaponEngravingSlots) {
      const label = `刻印石 ${line}`;
      const row = document.createElement('div');
      row.className = 'weapon-engraving-row skill-participation-row';
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', label);
      appendParticipationToggle(row, enabledField, participationLabel, label, val(enabledField) === '1');
      const grid = attributeValueGrid(row);
      const syncRoll = effectRoll(grid, effectField, valueField, `${label} 數值`,
        effect => (weaponEngravingEffect(effect)?.values ?? []).map(value => ({ value, label: weaponEngravingValueLabel(value) })),
        '請先選擇效果', '無需選擇數值');
      addEffect(grid, '效果', effectField, syncRoll);
      syncRoll();
      engraving.append(row);
    }
  }
  const inspection = document.querySelector<HTMLDetailsElement>('.calculation-inspection-panel')!;
  const openInspection = () => {
    resultsDisclosure.open = true;
    inspection.open = true;
    // 先補上驗算區上方的卡片，讓瀏覽器能定位到正確的錨點。
    syncResultsVisibility();
  };
  app.querySelector('a[href="#damage-detail-heading"]')!.addEventListener('click', openInspection);
  const comparison = inspection.querySelector<HTMLElement>('#calculation-comparison')!;
  const inspectionVisible = () => resultsDisclosure.open && inspection.open;
  const formula = createDamageFormula(document.getElementById('calculation-details')!, sourceLabel, visibleNumberFormatter,
    disclosurePreferences.preferredOpen('formula-detail', false), inspectionVisible);
  // 直接使用目前配裝與基準快取已有的結果，驗算展開才逐項比對。
  type DamageResult = ReturnType<typeof projectDamage>['result'];
  function displayComparison(current: DamageResult, reference: DamageResult) {
    if (!inspectionVisible()) {
      if (comparison.hasChildNodes()) writeHtml(comparison, '');
      return;
    }
    writeHtml(comparison, renderCalculationComparisonHtml(compareLoadoutResults(current, reference),
      catalogIndex.classById(state.Job)?.attackType, visibleNumberFormatter), true);
  }
  function syncInspection() {
    formula.syncVisibility();
    const current = battleSource?.damage?.result;
    const reference = cardReference?.damage?.result;
    if (current && reference && inspectionVisible() !== comparison.hasChildNodes()) {
      displayComparison(current, reference);
    }
  }
  inspection.addEventListener('toggle', syncInspection);
  resultsDisclosure.addEventListener('toggle', syncResultsVisibility);
  function renderCalculationComparison(
    currentResult: DamageResult | undefined,
    baselineResult: DamageResult | undefined,
  ) {
    if (!currentResult) {
      writeHtml(comparison, '<p>目前配裝的輸入尚未完成或無法計算，修正後即可與比較基準對照。</p>', true);
      return;
    }
    if (!baselineResult) {
      writeHtml(comparison, `<p>${baseline ? '已設定的比較基準目前無法計算，請重新設定基準。' : '先點選「設為比較基準」保存目前配置，表格就會比較基準與目前配裝。'}</p>`, true);
      return;
    }
    displayComparison(currentResult, baselineResult);
  }
  const statsTarget = resultsDisclosure.querySelector<HTMLElement>('#results')!;
  const equipmentDamageSummary = document.getElementById('equipment-damage-summary')!;
  const updateScore = createScoreSummary(damageToolbar, data.colorSetEffects, visibleNumberFormatter, twoDecimalFormatter, writeHtml);
  const damageTarget = document.getElementById('damage-result')!;
  // 評分只顯示在工具列，驗算一律讀原配置的傷害。
  let damageNumbers: { summary: Element; final: Element } | undefined;
  const cardContents = new Map<string, StatCardContent>();
  const cardList = { layout: [] as string[] };
  type CardView = { card: HTMLDetailsElement; summary: Element; body: Element };
  const cardViews = new Map<string, CardView>();
  type Evaluation = ReturnType<typeof evaluateLoadoutBase>;
  let cardResult: Evaluation | undefined;
  let cardReference: Evaluation | null = null;
  let renderResultCards: ReturnType<typeof createResultCardsView> | undefined;
  function clearCardViews() {
    for (const [key, { card }] of cardViews) {
      // 快速收合時，子卡片的 toggle 事件可能還沒送出。
      if (card.open !== disclosurePreferences.preferredOpen(key, false)) disclosurePreferences.remember(card);
    }
    cardViews.clear();
  }
  function releaseCards() {
    clearCardViews();
    cardContents.clear();
    cardList.layout = [];
    renderResultCards = undefined;
    statsTarget.replaceChildren();
    renderedHtml.delete(statsTarget);
  }
  function showCards(current: Evaluation) {
    renderResultCards ??= createResultCardsView(data, visibleNumberFormatter, catalogIndex.classById, calculationIssue);
    cardContents.clear();
    syncCards(renderResultCards(state, baseline, current, cardReference, cardContents, cardList));
  }
  function syncResultsVisibility() {
    if (!resultsDisclosure.open) {
      if (cardViews.size) releaseCards();
    } else if (!cardViews.size && cardResult) {
      showCards(cardResult);
    }
    syncInspection();
  }
  function syncCardDetails({ card, body }: CardView, content: StatCardContent) {
    if (card.open) writeHtml(body, content.body());
    else if (body.hasChildNodes()) writeHtml(body, '');
  }
  function syncCard(key: string, view: CardView) {
    const content = cardContents.get(key)!;
    writeHtml(view.summary, content.summary);
    syncCardDetails(view, content);
  }
  function syncCards(html: string) {
    // 選項改變時沿用已掛載的卡片。待補輸入與可計算狀態切換後才需要重新定位。
    if (!html) {
      for (const [key, view] of cardViews) syncCard(key, view);
      return;
    }
    clearCardViews();
    // 建立索引時一併恢復展開偏好，避免反覆掃描整份清單。
    statsTarget.innerHTML = html;
    renderedHtml.delete(statsTarget);
    for (const card of statsTarget.querySelectorAll<HTMLDetailsElement>('details[data-disclosure-key]')) {
      const key = card.getAttribute('data-disclosure-key')!;
      const content = cardContents.get(key)!;
      const view = { card, summary: card.firstElementChild!, body: card.lastElementChild! };
      cardViews.set(key, view);
      renderedHtml.set(view.summary, content.summary);
      if (disclosurePreferences.preferredOpen(key, false)) {
        card.open = true;
        syncCardDetails(view, content);
      }
    }
  }
  statsTarget.addEventListener('toggle', event => {
    if (!resultsDisclosure.open || !(event.target instanceof HTMLDetailsElement)) return;
    const key = event.target.dataset.disclosureKey ?? '';
    const view = cardViews.get(key);
    // 恢復偏好或更新數值時，明細可能已經在原生 toggle 送達前完成同步。
    if (view?.card === event.target && view.card.open !== view.body.hasChildNodes()) {
      syncCardDetails(view, cardContents.get(key)!);
    }
  }, true);
  // Only the stage, skill weighting and external defense controls can reuse equipment.
  let battleSource: Evaluation | undefined;
  function updateDefense() {
    const previous = battleSource;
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
  function renderResults(change: 'full' | 'defense' | 'battle' = 'full') {
    const target = statsTarget;
    const previous = battleSource?.damage?.result;
    const currentEvaluation = (change === 'defense' ? updateDefense() : undefined)
      ?? evaluateLoadout(data, state, true, true, change === 'battle');
    battleSource = undefined;
    const currentDamage = currentEvaluation.damage;
    const updated = currentDamage && previous && currentDamage.result.attributes === previous.attributes ? currentDamage : null;
    const comparisonInput = 'comparisonInput' in currentEvaluation ? currentEvaluation.comparisonInput : undefined;
    benefit.update(comparisonInput, currentDamage?.result);
    attributeEquivalence.update(comparisonInput, currentDamage?.result);
    if (!updated) defenseEditor.setEquipment(equipmentDefenseRates(currentEvaluation));
    const damageCalculationError = currentEvaluation.damageError;
    const baselineEvaluation = baselineEvaluationCache.get(data, baseline, calculationDataRevision, battleDefense.rate, battleDefense.defenseIgnoreAdditive);
    const baselineDamage = baselineEvaluation?.damage ?? null;
    const { score, baselineScore } = updateScore(currentDamage?.result, baselineDamage?.result);
    const baselineAttributes = baselineEvaluation?.attributes ?? null;
    baselineIsValid = baselineAttributes !== null;
    if (!currentDamage) renderCalculationComparison(undefined, baselineDamage?.result);
    if (baseline || score === undefined) damageNumbers = undefined;
    if (damageNumbers && currentDamage && score !== undefined) {
      const { summary, final } = damageNumbers;
      const { finalDamage } = currentDamage.result;
      if (score === finalDamage.finalDamage) updateDamageNumber(score, visibleNumberFormatter, summary, final);
      else {
        updateDamageNumber(score, visibleNumberFormatter, summary);
        updateDamageNumber(finalDamage.finalDamage, visibleNumberFormatter, final);
      }
      renderedHtml.delete(equipmentDamageSummary);
      renderedHtml.delete(damageTarget);
    } else {
      writeHtml(equipmentDamageSummary, renderEquipmentDamageSummary(score, baselineScore, visibleNumberFormatter, twoDecimalFormatter));
    }
    try {
      if (!currentEvaluation.attributes) throw currentEvaluation.attributeError;
      const fullRefresh = !updated || !!cardReference?.damage !== !!baselineDamage;
      // 收合時只沿用最新結果。保留計算所需的輸入，不讓卡片持有多餘的準備資料。
      cardResult = { ...currentEvaluation, comparisonPreparation: undefined };
      cardReference = baselineEvaluation;
      if (fullRefresh) {
        const label = baselineAttributes ? '' : baseline ? '比較基準已不適用目前資料，請重新設定' : '可儲存目前配置作為比較基準';
        if (comparisonLabel.textContent !== label) comparisonLabel.textContent = label;
      }
      if (!resultsDisclosure.open) {
        if (cardViews.size) releaseCards();
        else if (statsTarget.hasChildNodes()) writeHtml(statsTarget, '');
      } else if (fullRefresh || !renderResultCards) {
        showCards(cardResult);
      } else if (updated.result.combatRates !== previous?.combatRates) {
        const key = 'combat:critRate';
        renderResultCards(state, baseline, cardResult, cardReference, cardContents, { only: key });
        syncCard(key, cardViews.get(key)!);
      }
      try {
        if (!currentDamage) throw damageCalculationError;
        const { result } = currentDamage;
        renderCalculationComparison(result, baselineDamage?.result);
        if (!damageNumbers) {
          writeHtml(damageTarget, `<div class="final-damage"><span>理論傷害</span><strong>${renderFinalDamageNumber(result.finalDamage.finalDamage, visibleNumberFormatter)}</strong></div>`);
          if (!baseline && score !== undefined) {
            damageNumbers = { summary: equipmentDamageSummary.querySelector('.damage-integer')!,
              final: damageTarget.querySelector('.final-damage .damage-integer')! };
          }
        }
        formula.update(result, !!updated);
        battleSource = cardResult;
      } catch (error) {
        damageNumbers = undefined;
        writeHtml(damageTarget, `<p class="input-warning">尚未計算：${h(calculationIssue(error))}請完成後再試。</p>`, true);
        formula.update();
      }
    } catch (error) {
      damageNumbers = undefined;
      cardResult = undefined;
      cardReference = null;
      if (renderResultCards) releaseCards();
      const message = h(calculationIssue(error));
      writeHtml(target, `<p class="input-warning" role="status">${message}</p>`, true);
      writeHtml(damageTarget, `<p class="input-warning">尚未計算：${message}</p>`);
      formula.update();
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
          update('effects');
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
      error.textContent = ''; error.hidden = true; renderClassSkillVersions(); update('effects');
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
  suppressionTitleToggle.addEventListener('change', () => { state.suppressionTitleEnabled = suppressionTitleToggle.checked; update('effects'); });
  suppressionTitleLabel.append(suppressionTitleToggle, document.createTextNode('擁有『制壓』稱號'));
  const nephronRaidLabel = document.createElement('label');
  nephronRaidLabel.className = 'toggle';
  const nephronRaidToggle = document.createElement('input');
  nephronRaidToggle.id = 'nephron-raid-enabled';
  nephronRaidToggle.type = 'checkbox';
  nephronRaidToggle.checked = state.nephronRaidEnabled;
  nephronRaidToggle.addEventListener('change', () => { state.nephronRaidEnabled = nephronRaidToggle.checked; update('effects'); });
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
  function updateLowerwearMode() {
    // 體力門檻只改變傷害。下衣平均會影響電路板與芯片，強／排褲的啟用狀態另影響可編輯性。
    const averagingChanged = displayedAveraging !== isLowerwearAveraging();
    const availabilityChanged = displayedAlternate !== alternateLowerwearAvailable();
    update(averagingChanged || availabilityChanged ? 'lowerwear' : 'effects');
    if (!selectedBeastSlotId && ((averagingChanged && pants.includes(selected)) || (availabilityChanged && selected.enabledBy))) {
      renderInspector();
    }
  }
  const applyBossHealthControls = () => {
    state.bossHealthCondition = normalizeBossHealthCondition({ enabled: bossHealthEnabled.checked,
      comparison: bossHealthComparison.value, lowerwear: bossHealthLowerwear.value });
    syncBossHealthControls();
    updateLowerwearMode();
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
      const picker = createPicker(label, options((catalog?.options ?? []).map(option => String(option.value))), val(fieldId), value => {
        error.textContent = ''; error.hidden = true;
        if (state.values[fieldId] === value) return;
        state.values[fieldId] = value;
        update('battle');
      }, {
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
  toggle.addEventListener('change', () => { state.lowerwearAlternativeEnabled = toggle.checked; updateLowerwearMode(); });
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
    update('restore', persistedImport);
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
    preferredOpen: disclosurePreferences.preferredOpen,
    mobileTransferActions, working: () => ({loadout: state, baseline}), validate: validateProfile,
    loadTransfer,
    readLoadout: async archive => {
      const {readLoadoutArchive} = await loadTransfer();
      const imported = readLoadoutArchive(archive, state, data, catalogIndex);
      const candidate = imported.state;
      if (imported.exact) await validateProfile({loadout: candidate, baseline: imported.baseline});
      else {
        // The v3 decoder also serves recovery tools. Never apply an unresolved
        // equipment hash as an empty slot through the interactive importer.
        const values = archive.values as Record<string, unknown>;
        const unresolved = imported.clearedFields.filter(field => catalogIndex.equipmentMapping(field)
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
  syncGlobalInputs(); syncWeaponStones(); renderRightIceSetSelectors();
  // 先恢復整區偏好，屬性卡片由首次繪製時自行套用，收合時不建立。
  disclosurePreferences.restore(document);
  renderResults(); refreshHistoryControls();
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
  if (location.hash === '#damage-detail-heading') openInspection();
}
start().catch(error => { document.querySelector('#app')!.innerHTML = `<section class="error-card"><h1>無法載入工具</h1><p>${h(error instanceof Error ? error.message : error)}</p></section>`; });
