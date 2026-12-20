import { migrateStoredBossDefense } from './boss-defense-migration.ts';
import { attributePercent, mountDamageBasis, damageBasisMarkup } from './damage-basis-ui.ts';
import { damageDraftJournalKey, damageDraftKey } from './damage-basis-state.ts';
import { initializeSkillSelections } from '../calculation/class-skill-definitions.ts';
import { GREEN_CONTROL_BUFF_COMPONENTS, SUPPORT_MAGAZINE_LEVELS, normalizeSupportMagazineLevel, supportMagazineBonus, supportMagazineLevelKey } from '../calculation/support-magazines.ts';
import { calculateBeneficiaryDefenseGain } from '../calculation/defense.ts';
import { normalizeMemberSkillVersions, parseSavedSimulatorState, resolveSavedMembers, resolveTeamClass, TEAM_STATE_KEY, type SavedSimulatorState, type TeamKey, type TeamSkillVersions } from './saved-state.ts';
import { calculateChallenge, calculateTeam } from "../calculation/engine.ts";
import { calculateControlTimes } from "../calculation/control-time.ts";
import type { DamageAdditiveSource, DamageBase, EffectKey, SelectedMember, SelectedOption, SkillReferenceCatalog, TeamMode } from "../calculation/types.ts";
import { resolveLoadoutOption } from "../calculation/options.ts";
import { supportRankLabel } from "./formatters.ts";
import { loadCoreCatalog, loadSkillReferenceCatalog, type CoreCatalog } from "./data-loader.ts";

function getAppRoot(): HTMLElement {
  const root = document.querySelector<HTMLElement>("#app");
  if (!root) throw new Error("App root is missing");
  return root;
}
const app = getAppRoot();

let catalog: CoreCatalog;
let skillReference: SkillReferenceCatalog | null = null;
let skillReferenceRequest: Promise<void> | null = null;
let mode: TeamMode = "single";
const membersByTeam: Record<TeamKey, string[]> = { single: [], first: [], second: [] };
let classSkillVersionsByTeam: TeamSkillVersions = {};
let classSkillVersionPreferences: Record<string, boolean> = {};
let damageBasis: DamageBase | undefined;
let optionsByTeam: Record<string, Record<string, boolean | number>> = { single: {}, first: {}, second: {} };
let bossReductions: Partial<Record<TeamMode, number>> = {};
let optionDisclosureOpen: Partial<Record<TeamKey, boolean>> = {};
let skillReferenceOpen = false;
let firstShell = true;
let resultDisclosureOpen: Record<string, boolean> = {};
let lastPersistedState: string | null = null;
let inputValues = new WeakMap<HTMLInputElement | HTMLSelectElement, string>();
const composingInputs = new WeakSet<HTMLInputElement>();

// The app root survives shell rebuilds; install composition listeners only once.
app.addEventListener("compositionstart", event => {
  if (event.target instanceof HTMLInputElement) composingInputs.add(event.target);
});
app.addEventListener("compositionend", event => {
  if (event.target instanceof HTMLInputElement) composingInputs.delete(event.target);
  syncInputs(event);
});

const STORAGE_KEY = TEAM_STATE_KEY;
const DISCLOSURE_STORAGE_KEY = "buff-team-simulator.disclosures.v1";

function captureDisclosures(): void {
  skillReferenceOpen = app.querySelector<HTMLDetailsElement>(".skill-reference")?.open ?? skillReferenceOpen;
  app.querySelectorAll<HTMLElement>("#results .result-card").forEach((card, index) => {
    for (const kind of ["control-times", "calculation-details"] as const) {
      const detail = card.querySelector<HTMLDetailsElement>(`details.${kind}`);
      if (detail) resultDisclosureOpen[`${mode}:${index}:${kind}`] = detail.open;
    }
  });
}

function restoreDisclosures(): void {
  try {
    const saved = JSON.parse(window.localStorage.getItem(DISCLOSURE_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return;
    if (typeof saved.skillReferenceOpen === 'boolean') skillReferenceOpen = saved.skillReferenceOpen;
    const results = saved.resultDisclosureOpen;
    if (results && typeof results === 'object' && !Array.isArray(results)) {
      for (const [key, value] of Object.entries(results)) {
        if (/^(single|challenge):[012]:(control-times|calculation-details)$/.test(key) && typeof value === 'boolean') {
          resultDisclosureOpen[key] = value;
        }
      }
    }
  } catch { /* Invalid or unavailable storage keeps the existing defaults. */ }
}

function persistDisclosures(): void {
  captureDisclosures();
  try { window.localStorage.setItem(DISCLOSURE_STORAGE_KEY, JSON.stringify({ skillReferenceOpen, resultDisclosureOpen })); }
  catch { /* Disclosure controls still work without persistent storage. */ }
}

window.addEventListener('pagehide', persistDisclosures);
app.addEventListener('toggle', event => {
  const detail = event.target;
  if (!(detail instanceof window.HTMLDetailsElement) || !detail.isConnected) return;
  const card = detail.closest<HTMLElement>('#results .result-card');
  if (!card) return;
  const kind = detail.classList.contains('control-times') ? 'control-times'
    : detail.classList.contains('calculation-details') ? 'calculation-details' : null;
  if (!kind) return;
  const index = [...app.querySelectorAll('#results .result-card')].indexOf(card);
  if (index >= 0) resultDisclosureOpen[`${mode}:${index}:${kind}`] = detail.open;
}, true);

function applyResultDisclosures(): void {
  app.querySelectorAll<HTMLElement>("#results .result-card").forEach((card, index) => {
    for (const kind of ["control-times", "calculation-details"] as const) {
      const saved = resultDisclosureOpen[`${mode}:${index}:${kind}`];
      const detail = card.querySelector<HTMLDetailsElement>(`details.${kind}`);
      if (detail && typeof saved === 'boolean') detail.open = saved;
    }
  });
}

function restoreSavedState(): void {
  try {
    const saved = parseSavedSimulatorState(window.localStorage.getItem(STORAGE_KEY), catalog);
    if (!saved) return;
    mode = saved.mode;
    for (const team of ['single', 'first', 'second'] as const) {
      membersByTeam[team] = saved.membersByTeam[team] ?? [];
      optionsByTeam[team] = saved.optionsByTeam[team] ?? {};
      if (typeof saved.optionDisclosureOpen[team] === 'boolean') optionDisclosureOpen[team] = saved.optionDisclosureOpen[team];
    }
    bossReductions = saved.bossReductions;
    classSkillVersionsByTeam = saved.classSkillVersionsByTeam ?? {};
    classSkillVersionPreferences = saved.classSkillVersionPreferences ?? {};
    damageBasis = saved.damageBasis;
  } catch {
    // Storage may be disabled or contain invalid JSON; keep the default simulator state.
  }
}

function persistSavedState(): boolean {
  const saved: SavedSimulatorState = { version: 1, mode, membersByTeam, optionsByTeam, bossReductions, optionDisclosureOpen,
    ...(Object.keys(classSkillVersionsByTeam).length ? { classSkillVersionsByTeam } : {}),
    ...(Object.keys(classSkillVersionPreferences).length ? { classSkillVersionPreferences } : {}),
    ...(damageBasis ? { damageBasis } : {}) };
  const serialized = JSON.stringify(saved);
  if (serialized === lastPersistedState) return true;
  try {
    window.localStorage.setItem(STORAGE_KEY, serialized);
    lastPersistedState = serialized;
    return true;
  } catch {
    // Manual settings remain usable when browser storage is unavailable or full.
    return false;
  }
}

function uniqueSupportCodes(): string[] {
  return catalog.classes.filter((record) => record.uniquenessGroup === "green-control").map((record) => record.code);
}

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
}[char] ?? char));

const asPercent = (value: number): string => `${(value * 100).toFixed(2)}%`;
const asMultiplier = (value: number): string => `${value.toFixed(4)}×`;
function optionsFor(team: string): SelectedOption[] {
  return catalog.loadoutOptions.map((definition) => {
    if (definition.userInput?.kind === 'support-magazine') {
      const selected = app.querySelector<HTMLInputElement>(`[data-option="${definition.id}"][data-team="${team}"]`)?.checked ?? optionsByTeam[team]?.[definition.id] === true;
      const level = app.querySelector<HTMLSelectElement>(`[data-magazine-level="${definition.id}"][data-team="${team}"]`)?.value;
      return resolveLoadoutOption(definition, catalog.parameters, selected, level === undefined ? optionsByTeam[team]?.[supportMagazineLevelKey(definition.id)] : Number(level));
    }
    const parameterName = definition.userInput?.kind === "percentage" ? definition.userInput.parameter : undefined;
    if (parameterName) {
      const input = document.querySelector<HTMLInputElement>(`[data-option-value="${definition.id}"][data-team="${team}"]`);
      const savedValue = optionsByTeam[team]?.[definition.id];
      const valuePercent = Number(input?.value ?? savedValue ?? catalog.parameters[parameterName] * 100);
      const parameters = { ...catalog.parameters, [parameterName]: (Number.isFinite(valuePercent) ? valuePercent : 0) / 100 };
      return resolveLoadoutOption(definition, parameters, true);
    }
    if (definition.presentation === "background") return resolveLoadoutOption(definition, catalog.parameters, true);
    const selector = document.querySelector<HTMLInputElement>(`[data-option="${definition.id}"][data-team="${team}"]`);
    const savedSelection = optionsByTeam[team]?.[definition.id];
    return resolveLoadoutOption(definition, catalog.parameters,
      selector?.checked ?? (typeof savedSelection === "boolean" ? savedSelection : definition.defaultSelected));
  });
}

function membersFor(team: TeamKey): SelectedMember[] {
  return resolveSavedMembers(catalog, membersByTeam[team], mode, classSkillVersionsByTeam[team]);
}

function invalidMemberEntries(): string[] {
  const teams = mode === "single" ? ["single"] as const : ["first", "second"] as const;
  return teams.flatMap((team) => [...app.querySelectorAll<HTMLInputElement>(`[data-member][data-team="${team}"]`)]
    .filter(input => input.value.trim() && !resolveTeamClass(catalog, input.value))
    .map((input) => `${input.getAttribute("aria-label")}: ${input.value.trim()}`));
}

function invalidMemberNote(): string {
  const invalid = invalidMemberEntries();
  return invalid.length
    ? `<p class="validation-note" role="status">尚未辨識，暫不計入：${invalid.map(escapeHtml).join("、")}</p>`
    : "";
}

function emptyRosterNote(count: number): string {
  return count === 0
    ? '<p class="roster-note" role="status">尚未選擇職業；以下結果仍包含目前啟用的配置效果。</p>'
    : "";
}
function bossControl(): string {
  const defaultValue = mode === "single"
    ? catalog.parameters.bossDamageReduction
    : catalog.parameters.challengeBreakCoefficient;
  const value = bossReductions[mode] ?? defaultValue;
  return '<label class="boss-control"><span>Boss 減傷率</span><span class="percent-input"><input id="boss-reduction" type="number" min="0" max="99.99" step="0.01" value="' + (value * 100).toFixed(2) + '" inputmode="decimal" aria-label="Boss 減傷率"><span>%</span></span></label>';
}
function optionPanel(team: string): string {
  const valueOptions = catalog.loadoutOptions.filter((option) => option.userInput?.kind === "percentage");
  const toggleOptions = catalog.loadoutOptions.filter((option) => !option.userInput && option.presentation !== "background");
  const backgroundOptions = catalog.loadoutOptions.filter((option) => option.presentation === "background");
  const valueEditors = valueOptions.map((option) => {
    if (option.userInput?.kind !== 'percentage') return '';
    const parameterName = option.userInput.parameter;
    const value = optionsByTeam[team]?.[option.id] ?? Number((catalog.parameters[parameterName] * 100).toFixed(6));
    return `<label class="option-editor"><span class="option-editor-heading"><strong>${escapeHtml(option.label)}</strong><small>${escapeHtml(option.userInput.helpText)}</small></span><span class="option-editor-input"><input type="number" min="0" step="0.1" inputmode="decimal" data-option-value="${escapeHtml(option.id)}" data-team="${team}" value="${Number(value)}" aria-label="${escapeHtml(option.label)}百分比"><span>%</span></span></label>`;
  }).join("");
  const toggles = toggleOptions.map((option) => {
    const checked = optionsByTeam[team]?.[option.id] ?? option.defaultSelected;
    return `<label class="option-chip"><input type="checkbox" data-option="${escapeHtml(option.id)}" data-team="${team}" ${checked ? "checked" : ""}><span>${escapeHtml(option.label)}</span></label>`;
  }).join("");
  const magazines = catalog.loadoutOptions.filter(option => option.userInput?.kind === 'support-magazine').map(option => {
    const level = normalizeSupportMagazineLevel(optionsByTeam[team]?.[supportMagazineLevelKey(option.id)]);
    const checked = optionsByTeam[team]?.[option.id] === true;
    return `<div class="option-chip support-magazine" data-support-magazine="${escapeHtml(option.id)}" data-team="${team}"><label class="option-editor-heading"><span class="support-magazine-title"><input type="checkbox" data-option="${escapeHtml(option.id)}" data-team="${team}" ${checked ? 'checked' : ''}><strong>${escapeHtml(option.label)}</strong></span><small data-magazine-info></small></label><select data-magazine-level="${escapeHtml(option.id)}" data-team="${team}" aria-label="${escapeHtml(option.label)}等級" ${checked ? '' : 'disabled'}>${SUPPORT_MAGAZINE_LEVELS.map(value => `<option value="${value}"${value === level ? ' selected' : ''}>Lv.${value}</option>`).join('')}</select></div>`;
  }).join('');
  const backgroundNote = backgroundOptions.length
    ? `<p class="background-option-note"><strong>已預設納入：</strong>${backgroundOptions.map((option) => escapeHtml(option.label)).join("、")}。這些常見來源會直接計入隊伍結果，不需另外勾選。</p>`
    : "";
  return `<div class="loadout-controls">${valueEditors ? `<div class="option-editors">${valueEditors}</div>` : ""}${backgroundNote}${toggles ? `<div class="option-list">${toggles}</div>` : ""}${magazines ? `<div class="option-editors support-magazines">${magazines}</div>` : ''}</div>`;
}

function syncSupportMagazineControls(): void {
  const teams = mode === 'single' ? ['single'] : ['first', 'second'];
  for (const team of teams) {
    for (const row of app.querySelectorAll<HTMLElement>(`[data-support-magazine][data-team="${team}"]`)) {
      const definition = catalog.loadoutOptions.find(option => option.id === row.dataset.supportMagazine)!;
      if (definition.userInput?.kind !== 'support-magazine') continue;
      const checked = row.querySelector<HTMLInputElement>('input')!.checked, select = row.querySelector<HTMLSelectElement>('select')!;
      select.disabled = !checked;
      const component = GREEN_CONTROL_BUFF_COMPONENTS[definition.userInput.target];
      row.querySelector('[data-magazine-info]')!.textContent = `${component.label} +${(supportMagazineBonus(Number(select.value)) * 100).toFixed(1)}%`;
    }
  }
}

function skillReferencePanel(): string {
  return `<details class="panel skill-reference" ${firstShell && skillReferenceOpen ? "open" : ""}>
    <summary><strong>技能效果參照</strong></summary>
    <div class="skill-search-controls">
      <label><span class="sr-only">搜尋已選職業的技能</span><input data-skill-query type="search" placeholder="搜尋技能或效果"></label>
    </div>
    <div data-skill-results class="skill-results" aria-live="polite"></div>
  </details>`;
}

function updateSkillReference(): void {
  if (!skillReference || !app.querySelector<HTMLDetailsElement>(".skill-reference")?.open) return;
  const results = app.querySelector<HTMLElement>("[data-skill-results]");
  if (!results) return;
  const query = app.querySelector<HTMLInputElement>("[data-skill-query]")?.value.trim().toLocaleLowerCase() ?? "";
  const teams = mode === "single" ? ["single"] as const : ["first", "second"] as const;
  const selectedCodes = new Set(teams.flatMap((team) => membersFor(team).map((member) => member.classCode)));
  const hasSelection = selectedCodes.size > 0;
  const matches = skillReference.roles.map((role) => {
    const className = catalog.classes.find((record) => record.code === role.code)?.name ?? role.code;
    const skills = role.skills.filter((skill) => (!hasSelection || selectedCodes.has(role.code)) &&
      (!query || `${role.code} ${className} ${skill.name} ${skill.category} ${skill.description}`.toLocaleLowerCase().includes(query)));
    const roleLabel = className === role.code ? role.code : `${role.code} · ${className}`;
    return { role, roleLabel, skills };
  }).filter(({ skills }) => skills.length > 0);
  results.innerHTML = matches.length
    ? matches.map(({ roleLabel, skills }) => `<article class="skill-result">
      <header class="skill-role-heading"><strong>${escapeHtml(roleLabel)}</strong><span>${skills.length} 項技能</span></header>
      <div class="skill-role-skills">${skills.map((skill) => {
        const icon = skill.icon ? new URL(`data/${skill.icon}`, document.baseURI).href : "";
        return `<section class="skill-entry">${icon ? `<img src="${escapeHtml(icon)}" alt="" loading="lazy">` : `<span class="skill-icon-placeholder" aria-hidden="true"></span>`}<div class="skill-result-copy"><header><strong>${escapeHtml(skill.name)}</strong><span>${escapeHtml(skill.category || "未標示類型")}</span></header><p>${skill.description.split(/\r?\n/).map(escapeHtml).join("<br>")}</p></div></section>`;
      }).join("")}</div>
    </article>`).join("")
    : `<p class="skill-empty">沒有符合的技能。</p>`;
}

function showSkillReferenceStatus(failed: boolean): void {
  if (!app.querySelector<HTMLDetailsElement>(".skill-reference")?.open) return;
  const results = app.querySelector<HTMLElement>("[data-skill-results]");
  if (!results) return;
  results.setAttribute("aria-busy", String(!failed));
  results.innerHTML = failed
    ? `<p class="skill-empty" role="alert">技能參照載入失敗，請重試。</p><button type="button" data-skill-retry>重新載入</button>`
    : `<p class="skill-empty" role="status">正在載入技能參照…</p>`;
  results.querySelector<HTMLButtonElement>("[data-skill-retry]")?.addEventListener("click", ensureSkillReference);
}

function ensureSkillReference(): void {
  if (!app.querySelector<HTMLDetailsElement>(".skill-reference")?.open) return;
  if (skillReference) {
    updateSkillReference();
    return;
  }
  if (skillReferenceRequest) return;
  showSkillReferenceStatus(false);
  skillReferenceRequest = (async () => {
    try {
      skillReference = await loadSkillReferenceCatalog(new URL("data/", document.baseURI), catalog.classes);
      // Read the current panel, roster and query after loading; shell() may have replaced them.
      updateSkillReference();
    } catch {
      skillReference = null;
      showSkillReferenceStatus(true);
    } finally {
      skillReferenceRequest = null;
      app.querySelector<HTMLElement>("[data-skill-results]")?.removeAttribute("aria-busy");
    }
  })();
}

function memberSkillControls(classCode: string, team: TeamKey, index: number): string {
  const selections = classSkillVersionsByTeam[team]?.[index];
  return (catalog.classSkillVersions.get(classCode) ?? []).map(option => {
    const checked = selections?.[option.id] === true;
    return `<label><input type="checkbox" data-member-skill-version="${escapeHtml(option.id)}" ${checked ? 'checked' : ''}>${escapeHtml(option.label)}</label>`;
  }).join('');
}

function memberSlot(team: TeamKey, title: string, index: number): string {
  const value = membersByTeam[team][index] ?? '';
  const classCode = resolveTeamClass(catalog, value)?.code ?? '';
  const label = `${title}隊員 ${index + 1}`;
  return `<div class="member-slot" role="group" aria-label="${label}">
    <label class="member-slot-field"><span class="slot-index">${String(index + 1).padStart(2, "0")}</span><input data-member data-team="${team}" data-member-index="${index}" list="class-list" autocomplete="off" value="${escapeHtml(value)}" placeholder="輸入代碼" aria-label="${label}"></label>
    <div class="member-skill-versions" data-class-code="${escapeHtml(classCode)}">${memberSkillControls(classCode, team, index)}</div>
  </div>`;
}

function syncMemberSkillControls(input: HTMLInputElement): void {
  const team = input.dataset.team as TeamKey;
  const index = Number(input.dataset.memberIndex);
  const record = resolveTeamClass(catalog, input.value);
  const teamSelections = classSkillVersionsByTeam[team];
  // Incomplete text edits may temporarily stop matching a class.
  if (teamSelections && (record || !input.value.trim())) {
    const valid = normalizeMemberSkillVersions(catalog, record, teamSelections[index]);
    if (valid) teamSelections[index] = valid;
    else delete teamSelections[index];
    if (!Object.keys(teamSelections).length) delete classSkillVersionsByTeam[team];
  }
  const root = input.closest('.member-slot')!.querySelector<HTMLElement>('.member-skill-versions')!;
  const classCode = record?.code ?? '';
  if (root.dataset.classCode === classCode) return;
  root.dataset.classCode = classCode;
  const initialized = initializeSkillSelections(catalog.classSkillVersions.get(classCode) ?? [], classSkillVersionPreferences,
    classSkillVersionsByTeam[team]?.[index]);
  if (initialized) (classSkillVersionsByTeam[team] ??= {})[index] = initialized;
  root.innerHTML = memberSkillControls(classCode, team, index);
}

function teamPanel(team: TeamKey, title: string, memberCount: number): string {
  return `<section class="panel team-panel">
    <div class="panel-heading"><div><h2>${title}</h2></div></div>
    <div class="member-grid">${Array.from({ length: memberCount }, (_, index) => memberSlot(team, title, index)).join("")}</div>
    <details class="option-disclosure" data-team="${team}" ${optionDisclosureOpen[team] ? "open" : ""}><summary>配置效果<small class="option-count"></small></summary>${optionPanel(team)}</details>
  </section>`;
}

function inputValue(input: HTMLInputElement | HTMLSelectElement): string {
  if (input instanceof HTMLInputElement && input.type === "checkbox") return String(input.checked);
  if (input instanceof HTMLInputElement && input.type === "number") return `${Number(input.value)}:${input.validity.badInput}`;
  if (input.hasAttribute("data-skill-query")) return input.value.trim().toLocaleLowerCase();
  return input.value;
}

function syncInputs(event: Event): void {
  const input = event.target;
  if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement) || (input instanceof HTMLInputElement && composingInputs.has(input)) || (event as InputEvent).isComposing) return;
  if (input instanceof HTMLSelectElement && input.hasAttribute('data-magazine-level')) input.value = String(normalizeSupportMagazineLevel(Number(input.value)));
  const isSearch = input.hasAttribute("data-skill-query");
  const isMember = input.hasAttribute("data-member");
  const memberSkill = input.dataset.memberSkillVersion;
  if (!isSearch && !isMember && !memberSkill && !input.hasAttribute("data-option") && !input.hasAttribute("data-option-value") && !input.hasAttribute("data-magazine-level") && input.id !== "boss-reduction") return;
  const value = inputValue(input);
  if (inputValues.get(input) === value) return;
  inputValues.set(input, value);
  if (isSearch) {
    updateSkillReference();
    return;
  }
  if (input instanceof HTMLInputElement) {
    if (isMember) syncMemberSkillControls(input);
    if (memberSkill) {
      const member = input.closest('.member-slot')!.querySelector<HTMLInputElement>('[data-member]')!;
      const team = member.dataset.team as TeamKey;
      const index = Number(member.dataset.memberIndex);
      const slots = classSkillVersionsByTeam[team] ??= {};
      (slots[index] ??= {})[memberSkill] = input.checked;
      classSkillVersionPreferences[memberSkill] = input.checked;
    }
  }
  saveCurrentInputs();
  const saved = persistSavedState();
  const skillWarning = app.querySelector<HTMLElement>('[data-skill-save-warning]')!;
  if (saved || memberSkill) skillWarning.hidden = saved;
  syncSupportMagazineControls();
  updateResults();
  if (isMember) updateSkillReference();
}

function saveDamageBasis(next: DamageBase): boolean {
  damageBasis = next;
  const saved = persistSavedState();
  updateResults();
  return saved;
}

function shell(): void {
  app.innerHTML = `<section class="site-tool-intro" aria-labelledby="buff-intro-title">
    <div class="site-tool-intro-body">
      <h1 id="buff-intro-title">隊伍增益模擬</h1>
      <p class="site-tool-summary">輸入職業代碼，查看分路與同場增益。傷害計算機可引用已儲存隊伍的破防效果。</p>
    </div>
    <div class="team-mode-control">
      <div class="mode-switch" role="tablist" aria-label="隊伍模式">
        <button type="button" id="buff-mode-single" data-mode="single" role="tab" aria-controls="buff-mode-panel" aria-selected="${mode === "single"}" tabindex="${mode === "single" ? 0 : -1}">單隊 <small>6 人</small></button>
        <button type="button" id="buff-mode-challenge" data-mode="challenge" role="tab" aria-controls="buff-mode-panel" aria-selected="${mode === "challenge"}" tabindex="${mode === "challenge" ? 0 : -1}">挑戰雙隊 <small>4 + 4</small></button>
      </div>
    </div>
  </section>
  <div id="buff-mode-panel" role="tabpanel" aria-labelledby="buff-mode-${mode}">
  ${damageBasisMarkup}
  <div id="buff-configuration" class="section-label configuration-heading site-inpage-target" tabindex="-1" role="region" aria-label="隊伍配置">
    <div class="buff-configuration-nav"><strong><span class="configuration-mark" aria-hidden="true"></span>隊伍配置</strong><a class="site-inpage-link" href="#buff-results" data-buff-jump>查看增益結果</a></div>
    ${bossControl()}
  </div>
  ${mode === "single" ? `<div class="workspace single-workspace">${teamPanel("single", "單隊配置", 6)}</div>` : `<div class="workspace challenge-workspace">${teamPanel("first", "第一隊", 4)}${teamPanel("second", "第二隊", 4)}</div>`}
  <p class="validation-note" data-skill-save-warning role="status" hidden>技能轉換偏好僅保留於此頁，無法儲存。</p>
  <datalist id="class-list">${catalog.classes.filter((record) => record.enabled).map((record) => `<option value="${escapeHtml(record.code)}">${escapeHtml(record.name)}</option>`).join("")}</datalist>
  <section id="buff-results" class="site-inpage-target" tabindex="-1" aria-label="隊伍增益結果">
    <a class="site-inpage-link" href="#buff-configuration">返回隊伍配置</a>
    <div id="results" aria-live="polite"></div>
  </section>
  </div>
  ${skillReferencePanel()}`;
  mountDamageBasis(app.querySelector<HTMLElement>('[data-damage-basis]')!, damageBasis ?? catalog.damageBase, saveDamageBasis);
  const skillPanel = app.querySelector<HTMLDetailsElement>(".skill-reference")!;
  let skillPanelOpen = skillPanel.open;
  skillPanel.addEventListener("toggle", () => {
    if (skillPanel.open === skillPanelOpen) return;
    skillPanelOpen = skillPanel.open;
    skillReferenceOpen = skillPanel.open;
    if (skillPanel.open) {
      if (skillReferenceRequest) showSkillReferenceStatus(false);
      ensureSkillReference();
    } else {
      skillPanel.querySelector("[data-skill-results]")?.replaceChildren();
    }
  });
  app.querySelectorAll<HTMLDetailsElement>(".option-disclosure").forEach((disclosure) => disclosure.addEventListener("toggle", () => {
    const team = disclosure.dataset.team as TeamKey | undefined;
    if (team && Boolean(optionDisclosureOpen[team]) !== disclosure.open) {
      optionDisclosureOpen[team] = disclosure.open;
      persistSavedState();
    }
  }));
  const modeTabs = [...app.querySelectorAll<HTMLButtonElement>("[data-mode]")];
  modeTabs.forEach((button) => button.addEventListener("click", () => {
    const nextMode = button.dataset.mode as TeamMode;
    if (nextMode === mode) return;
    const hadFocus = document.activeElement === button;
    saveCurrentInputs();
    captureDisclosures();
    mode = nextMode;
    persistSavedState();
    shell();
    if (hadFocus) app.querySelector<HTMLButtonElement>(`[data-mode="${nextMode}"]`)?.focus();
  }));
  modeTabs[0].parentElement!.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const current = modeTabs.findIndex(tab => tab === event.target);
    if (current < 0) return;
    event.preventDefault();
    const offset = event.key === "ArrowLeft" ? -1 : 1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? modeTabs.length - 1
      : (current + offset + modeTabs.length) % modeTabs.length;
    modeTabs[next].focus();
    modeTabs[next].click();
  });
  syncSupportMagazineControls();
  inputValues = new WeakMap();
  app.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select").forEach(input => inputValues.set(input, inputValue(input)));
  app.oninput = syncInputs;
  app.onchange = syncInputs;
  updateResults();
  updateSkillReference();
  if (skillPanel.open) ensureSkillReference();
  firstShell = false;
}

function saveCurrentInputs(): void {
  const teams = mode === "single" ? ["single"] as const : ["first", "second"] as const;
  for (const team of teams) {
    membersByTeam[team] = [...app.querySelectorAll<HTMLInputElement>(`[data-member][data-team="${team}"]`)].map((input) => input.value);
    const previous = optionsByTeam[team];
    optionsByTeam[team] = {
      ...Object.fromEntries([...app.querySelectorAll<HTMLInputElement>(`[data-option][data-team="${team}"]`)].map((input) => [input.dataset.option ?? "", input.checked])),
      ...Object.fromEntries([...app.querySelectorAll<HTMLInputElement>(`[data-option-value][data-team="${team}"]`)].map((input) => [input.dataset.optionValue ?? "", Number(input.value)])),
    };
    for (const definition of catalog.loadoutOptions.filter(option => option.userInput?.kind === 'support-magazine')) {
      const levelKey = supportMagazineLevelKey(definition.id);
      const level = normalizeSupportMagazineLevel(Number(app.querySelector<HTMLSelectElement>(`[data-magazine-level="${definition.id}"][data-team="${team}"]`)?.value));
      if (optionsByTeam[team][definition.id] === true || level !== 1 || Object.hasOwn(previous, definition.id) || Object.hasOwn(previous, levelKey)) optionsByTeam[team][levelKey] = level;
      else delete optionsByTeam[team][definition.id];
    }
  }
  const bossInput = app.querySelector<HTMLInputElement>("#boss-reduction");
  const value = Number(bossInput?.value) / 100;
  if (bossInput && Number.isFinite(value) && value >= 0 && value < 1) bossReductions[mode] = value;
}

function metric(label: string, value: string, emphasis = false): string {
  return `<div class="metric ${emphasis ? "metric-emphasis" : ""}"><span>${label}</span><strong>${value}</strong></div>`;
}

function formatEffectValue(key: EffectKey, value: number, definitions: Map<EffectKey, CoreCatalog["effectTypes"][number]>): string {
  const unit = definitions.get(key)?.unit;
  if (unit === "extra-seconds-per-second") return `${value.toFixed(2)} 秒／秒`;
  if (unit === "seconds") return `${value.toFixed(2)} 秒`;
  if (unit === "resistance-points") return `${value.toFixed(2)} 點`;
  if (unit === "count") return `${value} 次`;
  return asPercent(value);
}

function formatResultValue(key: EffectKey, value: number | string, definitions: Map<EffectKey, CoreCatalog["effectTypes"][number]>): string {
  if (typeof value === "string") return supportRankLabel(value, key, catalog.parameters.superArmorRankLabels);
  if (key === "buff" || key === "debuff") return asMultiplier(value);
  return formatEffectValue(key, value, definitions);
}

function damageSourceLabel(source: string): string {
  const id = source.startsWith('loadout:') ? source.slice('loadout:'.length) : source;
  return catalog.loadoutOptions.find(option => option.id === id)?.label ?? id;
}

function additiveLabel(source: DamageAdditiveSource): string {
  return source.id.startsWith('loadout:') ? damageSourceLabel(source.id) : source.label;
}

function damageBaseDetails(result: ReturnType<typeof calculateTeam>) {
  const details = result.damageBuff;
  if (!details) return { additive: '', rest: '' };
  const row = (label: string, expression: string, value: string) =>
    `<div class="detail-row"><span>${escapeHtml(label)}</span><code>${escapeHtml(expression)}</code><b>${escapeHtml(value)}</b></div>`;
  const channel = (key: 'critDamageAdditive' | 'bossDamageAdditive', label: string, points: number, factor: number, denominator: number) => {
    const sources = details.sources.filter(source => source.key === key).map(source =>
      additiveLabel(source) + ' +' + attributePercent(source.value * 100));
    return row(label, (sources.length ? sources.join(' ＋ ') + '；' : '')
      + '(' + attributePercent(denominator) + ' ＋ ' + attributePercent(points) + ') ÷ ' + attributePercent(denominator), asMultiplier(factor));
  };
  const product = details.productSources.length ? row('基礎乘算暴傷',
    details.productSources.map(({ label, value }) => damageSourceLabel(label) + ' +' + attributePercent(value * 100)).join(' × ')
      + '；共同乘積 ' + asMultiplier(details.critProduct),
    '+' + attributePercent(details.critProductPoints) + '（百分點）') : '';
  const crit = details.productSources.length ? row('致命傷害合計換算',
    '(' + attributePercent(details.base.critDamagePct) + ' ＋ ' + attributePercent(details.critPoints) + ' ＋ '
      + attributePercent(details.critProductPoints) + ') ÷ ' + attributePercent(details.base.critDamagePct),
    asMultiplier(details.critFactor)) : '';
  const legacy = details.legacySources.length ? row('歷史合成增幅（固定）',
    details.legacySources.map(source => damageSourceLabel(source.label) + ' +' + attributePercent(source.value * 100)).join(' × '),
    asMultiplier(details.legacySources.reduce((total, source) => total * (1 + source.value), 1))) : '';
  return {
    additive: channel('critDamageAdditive', '致命傷害加算', details.critPoints,
      (details.base.critDamagePct + details.critPoints) / details.base.critDamagePct, details.base.critDamagePct)
      + channel('bossDamageAdditive', 'Boss 傷害加算', details.bossPoints, details.bossFactor, 100 + details.base.bossDamagePct),
    rest: product + crit + legacy + row('Buff 合計', '獨立乘算 × 致命傷害合計換算 × Boss 傷害加算（含適用的歷史係數）', asMultiplier(result.buffMultiplier)),
  };
}

function detailList(result: ReturnType<typeof calculateTeam>): string {
  const magazineRows = (result.supportMagazineDetails ?? []).map(detail => {
    const label = catalog.loadoutOptions.find(option => option.id === detail.optionId)?.label ?? detail.optionId;
    const component = GREEN_CONTROL_BUFF_COMPONENTS[detail.target].label;
    return `<div class="detail-row"><span>${escapeHtml(label)} Lv.${detail.level} · ${escapeHtml(detail.classCode)}</span><code>${escapeHtml(component)} ${asPercent(detail.baseValue)} → ${asPercent(detail.effectiveValue)}</code><b>+${((detail.effectiveValue - detail.baseValue) * 100).toFixed(1)}%</b></div>`;
  }).join('');
  const definitions = new Map(catalog.effectTypes.map((definition) => [definition.key, definition]));
  const damageDetails = damageBaseDetails(result);
  return `<details class="calculation-details"><summary>展開計算明細</summary><div class="detail-grid">${result.breakdown.map((entry) => {
    const inputs = entry.values.filter((value) => value !== 0);
    let expression = "無來源";
    if (inputs.length && entry.aggregation === "sum") {
      expression = inputs.map((value) => formatEffectValue(entry.key, value, definitions)).join(" + ");
    } else if (inputs.length && entry.aggregation === "remaining-product") {
      expression = `1 − (${inputs.map((value) => asPercent(1 - value)).join(" × ")})`;
    } else if (inputs.length && entry.aggregation === "rank") {
      expression = inputs.map((value) => formatEffectValue(entry.key, value, definitions)).join(" + ");
    } else if (inputs.length) {
      const factors = inputs.map((value) => `(1 + ${formatEffectValue(entry.key, value, definitions)})`).join(" × ");
      expression = entry.aggregation === "capped-multiply"
        ? `MIN(${asPercent(catalog.parameters.actionSpeedCap)}, ${factors} − 1)`
        : factors;
    }
    const isAttack = entry.key === 'buff' && result.damageBuff;
    return `<div class="detail-row"><span>${isAttack ? 'Buff增幅' : escapeHtml(definitions.get(entry.key)?.label ?? entry.key)}</span><code>${escapeHtml(expression)}</code><b>${escapeHtml(formatResultValue(entry.key, isAttack ? result.damageBuff!.attackFactor : entry.result, definitions))}</b></div>${isAttack ? damageDetails.additive : ''}`;
  }).join("")}${damageDetails.rest}${magazineRows}</div></details>`;
}

type BeneficiaryDefense = { rates: number[]; source: 'loadout' | 'empty' };
let beneficiary: BeneficiaryDefense | null = null, beneficiaryRaw: string | null | undefined;
let beneficiaryPending = false, beneficiaryError = '';
function ensureBeneficiaryDefense(): void {
  let raw: string | null = null;
  try { raw = window.localStorage.getItem('dab-loadout-v1'); } catch { /* Missing homepage data means zero equipment ignore. */ }
  if (beneficiaryPending || raw === beneficiaryRaw) return;
  beneficiaryRaw = raw; beneficiaryError = '';
  const moduleUrl = document.querySelector<HTMLMetaElement>('meta[name="beneficiary-defense-url"]')?.content;
  const dataUrl = document.querySelector<HTMLMetaElement>('meta[name="beneficiary-data-url"]')?.content;
  if (!raw || !moduleUrl || !dataUrl) { beneficiary = { rates: [0], source: 'empty' }; return; }
  beneficiary = null; beneficiaryPending = true;
  const expected = raw;
  void (async () => {
    try {
      const module = await import(new URL(moduleUrl, document.baseURI).href) as { readBeneficiaryDefense(url: string, raw: string): Promise<BeneficiaryDefense> };
      beneficiary = await module.readBeneficiaryDefense(new URL(dataUrl, document.baseURI).href, expected);
    } catch { beneficiaryError = '無法取得首頁面板，本項效益目前無法評估。'; }
    finally { beneficiaryPending = false; updateResults(); }
  })();
}
function beneficiaryDefenseNote(result: ReturnType<typeof calculateTeam>): string {
  if (!result.defenseIgnoreAdditive) return '';
  ensureBeneficiaryDefense();
  const boss = Number(app.querySelector<HTMLInputElement>('#boss-reduction')?.value ?? 0) / 100;
  let detail = beneficiaryError || '正在讀取首頁面板…';
  if (beneficiary) {
    try {
      const gains = beneficiary.rates.map(rate => calculateBeneficiaryDefenseGain(rate, result.defenseIgnoreAdditive!, result.defenseBreak, boss));
      detail = `${beneficiary.source === 'empty' ? '無首頁面板，以裝備無視防禦 0% 試算' : '引用傷害計算機配裝的裝備無視防禦 ' + beneficiary.rates.map(asPercent).join('／')}；本項相對提升 ${gains.map(asPercent).join('／')}。`;
    } catch (error) { detail = error instanceof Error ? error.message : '本項效益無法評估'; }
  }
  return `<p class="roster-note">裝備無視防禦加算 +${asPercent(result.defenseIgnoreAdditive)}。${escapeHtml(detail)}此項獨立表示，上方增益未包含此條。</p>`;
}
window.addEventListener('storage', event => {
  if (event.key === damageDraftKey || event.key === damageDraftJournalKey || event.key === null) {
    beneficiaryRaw = undefined;
    updateResults();
  }
});
window.addEventListener('pageshow', () => { if (catalog && beneficiaryRaw !== undefined) updateResults(); });

function damagePanel(title: string, result: ReturnType<typeof calculateTeam>, count: number, capacity: number): string {
  const controlTimes = calculateControlTimes(result.resistanceReduction, catalog.parameters.controlTime);
  const netIncrease = result.totalDamageMultiplier - 1;
  return `<article class="result-card">
    <div class="result-heading"><div class="result-title"><h3>${title}</h3><small class="result-source">${count ? "已選職業" : "僅配置效果"} · ${count}/${capacity} 人</small></div><div class="total-multiplier"><span>基礎輸出</span><strong>${asPercent(result.totalDamageMultiplier)}</strong><small>傷害是原本的 ${result.totalDamageMultiplier.toFixed(2)} 倍</small></div></div>
    <section class="metric-section damage-section"><div class="metric-section-heading"><span>01</span><div><strong>傷害增幅</strong></div></div><div class="metric-grid primary-grid">
      ${metric("Buff 增幅", asPercent(result.buffIncrease))}
      ${metric("Debuff 增幅", asPercent(result.debuffIncrease))}
      ${metric("破防", asPercent(result.defenseBreak))}
      ${metric("破防增幅", asPercent(result.defenseBreakDamageIncrease))}
    </div></section>
    <section class="metric-section support-section"><div class="metric-section-heading"><span>02</span><div><strong>隊伍支援</strong></div></div><div class="support-grid">
      ${metric("護盾", asPercent(result.shield))}
      ${metric("降攻", asPercent(result.attackReduction))}
      ${metric("冷卻加速", `${(1 + result.cooldownAcceleration).toFixed(2)} 倍`)}
      ${metric("減少冷卻", `${result.cooldownReductionSeconds.toFixed(2)} 秒`)}
      ${metric("降抗", result.resistanceReduction.toFixed(2))}
      ${metric("每秒回魔", asPercent(result.mpRecoveryPerSecond))}
      ${metric("乘算動速", asPercent(result.actionSpeedMultiplicative))}
      ${metric("遞減動速", asPercent(result.actionSpeedDiminishing))}
      ${metric("扛吼／擋傷", supportRankLabel(result.roarBlock))}
      ${metric("消火／解Debuff", supportRankLabel(result.debuffCleanse))}
      ${metric("霸體", supportRankLabel(result.superArmor, "superArmor", catalog.parameters.superArmorRankLabels))}
    </div></section>${beneficiaryDefenseNote(result)}<details class="control-times"><summary><span>控場時間預估</span><small>查看各類控場秒數</small></summary>
      <div class="control-time-grid">${controlTimes.map((entry) => `<div><span>${escapeHtml(entry.label)}</span><strong>${entry.seconds.toFixed(2)} 秒</strong></div>`).join("")}</div>
      <p>各類控場時間 = MIN(${catalog.parameters.controlTime.capSeconds} 秒, ${result.resistanceReduction.toFixed(2)} 點 × ${catalog.parameters.controlTime.secondsPerResistancePoint} × 類別係數)。</p>
    </details>${detailList(result)}
  </article>`;
}
function updateResults(): void {
  const results = app.querySelector<HTMLElement>("#results");
  if (!results || !catalog) return;
  captureDisclosures();
  for (const panel of app.querySelectorAll('.option-disclosure')) {
    const checked = panel.querySelectorAll('[data-option]:checked').length;
    panel.querySelector('.option-count')!.textContent = `已勾選 ${checked} 項`;
  }
  const damageBase = damageBasis ?? catalog.damageBase;
  try {
    if (mode === "single") {
      const bossInput = app.querySelector<HTMLInputElement>("#boss-reduction");
      const bossDamageReduction = Number(bossInput?.value ?? catalog.parameters.bossDamageReduction * 100) / 100;
      if (!(bossDamageReduction >= 0 && bossDamageReduction < 1)) {
        results.innerHTML = `<p class="validation-note">Boss 減傷率請輸入 0%（含）至 100%（不含）。</p>`;
        return;
      }
      const members = membersFor("single");
      const result = calculateTeam({
        mode: "single", damageBase,
        members,
        options: optionsFor("single"),
        defense: { bossDamageReduction },
        uniqueClassCodes: uniqueSupportCodes(),
        actionSpeedCap: catalog.parameters.actionSpeedCap,
      });
      results.innerHTML = `${invalidMemberNote()}${emptyRosterNote(members.length)}<div class="results-heading"><div class="section-label"><strong>隊伍效益</strong></div></div>${damagePanel("單隊結果", result, members.length, 6)}`;
      applyResultDisclosures();
      return;
    }

    const bossInput = app.querySelector<HTMLInputElement>("#boss-reduction");
    const bossDamageReduction = Number(bossInput?.value ?? catalog.parameters.challengeBreakCoefficient * 100) / 100;
    if (!(bossDamageReduction >= 0 && bossDamageReduction < 1)) {
      results.innerHTML = '<p class="validation-note">Boss 減傷率請輸入 0%（含）至 100%（不含）。</p>';
      return;
    }
    const first = membersFor("first"), second = membersFor("second");
    const count = first.length + second.length;
    const challenge = calculateChallenge({
      damageBase,
      firstTeam: { members: first, options: optionsFor("first") },
      secondTeam: { members: second, options: optionsFor("second") },
      defense: { challengeBreakCoefficient: bossDamageReduction },
      uniqueClassCodes: uniqueSupportCodes(),
      actionSpeedCap: catalog.parameters.actionSpeedCap,
    });
    results.innerHTML = `${invalidMemberNote()}${emptyRosterNote(count)}<div class="results-heading"><div class="section-label"><strong>分路與八人同場</strong></div><span class="result-context">同場重複效果只計一次</span></div><div class="result-stack">${damagePanel("第一隊・分路", challenge.firstTeam, first.length, 4)}${damagePanel("第二隊・分路", challenge.secondTeam, second.length, 4)}${damagePanel("八人同場", challenge.sharedArena, count, 8)}</div>`;
    applyResultDisclosures();
  } catch (error) {
    results.innerHTML = '<p class="validation-note" role="status">' + escapeHtml(error instanceof Error ? error.message : '無法計算隊伍結果。') + '</p>';
  }
}

async function start(): Promise<void> {
  catalog = await loadCoreCatalog(new URL("data/", document.baseURI));
  for (const team of ["single", "first", "second"] as const) {
    optionsByTeam[team] = Object.fromEntries(catalog.loadoutOptions.filter(option => option.userInput?.kind !== 'support-magazine').map((option) => {
      if (option.userInput?.kind === "percentage") {
        return [option.id, Number((catalog.parameters[option.userInput.parameter] * 100).toFixed(6))];
      }
      return [option.id, option.defaultSelected];
    }));
    membersByTeam[team] = Array(team === "single" ? 6 : 4).fill("");
  }
  migrateStoredBossDefense();
  restoreSavedState();
  restoreDisclosures();
  shell();
}

start().catch((error: unknown) => {
  console.error("Unable to start Buff simulator", error);
  app.innerHTML = `<section class="error-card"><h1>無法載入試算資料</h1><p>${escapeHtml(error instanceof Error ? error.message : String(error))}</p></section>`;
});

