import { migrateStoredBossDefense } from './boss-defense-migration.ts';
import { attributePercent, mountDamageBasis, damageBasisMarkup, loadCalculatorBridge, type BeneficiaryDefense } from './damage-basis-ui.ts';
import { DISCLOSURE_STORAGE_KEY, readCommittedDraft, refreshWhenVisible, shouldReadDraft } from './storage-keys.ts';
import { initializeSkillSelections } from '../calculation/class-skill-definitions.ts';
import { GREEN_CONTROL_BUFF_COMPONENTS, SUPPORT_MAGAZINE_LEVELS, normalizeSupportMagazineLevel, supportMagazineBonus, supportMagazineLevelKey } from '../calculation/support-magazines.ts';
import { calculateBeneficiaryDefenseGain } from '../calculation/defense.ts';
import { normalizeMemberSkillVersions, parseSavedSimulatorState, resolveSavedMembers, resolveSavedOptions, resolveTeamClass, TEAM_STATE_KEY, type SavedSimulatorState, type TeamKey, type TeamSkillVersions } from './saved-state.ts';
import { calculateChallenge, calculateTeam, type RouteCalculator } from "../calculation/engine.ts";
import { calculateControlTimes } from "../calculation/control-time.ts";
import type { ClassSkillReference, DamageAdditiveSource, DamageBase, EffectKey, SelectedMember, SelectedOption, SkillReferenceCatalog, SkillReferenceEntry, TeamMode } from "../calculation/types.ts";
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
let renderedSkillFilter = '';
let skillView: { panel: HTMLDetailsElement; search: HTMLInputElement; results: HTMLElement };
type SkillMatches = Map<ClassSkillReference, ClassSkillReference['skills']>;
const cardSkills: SkillMatches = new Map();
const skillCards = new Map<ClassSkillReference, Element>();
const skillRows = new Map<SkillReferenceEntry, Element>();
const resultDisclosureOpen: Record<string, boolean> = {};
let resultDisclosuresChanged = false;
let lastPersistedState: string | null = null;
const inputValues = new WeakMap<HTMLInputElement | HTMLSelectElement, string>();
const composingInputs = new WeakSet<HTMLInputElement>();

// The app root survives shell rebuilds; install composition listeners only once.
app.addEventListener("compositionstart", event => {
  if (event.target instanceof HTMLInputElement) composingInputs.add(event.target);
});
app.addEventListener("compositionend", event => {
  if (event.target instanceof HTMLInputElement) composingInputs.delete(event.target);
  syncInputs(event);
});

// 切換模式或離頁時，最後一次 toggle 事件可能還沒送達。
function captureDisclosures(): void {
  for (const card of cards) card.captureDisclosures();
}

function restoreDisclosures(): void {
  try {
    const raw = window.localStorage.getItem(DISCLOSURE_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Record<string, unknown>;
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
  const open = skillView.panel.open;
  if (!resultDisclosuresChanged && open === skillReferenceOpen) return;
  try {
    window.localStorage.setItem(DISCLOSURE_STORAGE_KEY, JSON.stringify({ skillReferenceOpen: open, resultDisclosureOpen }));
    skillReferenceOpen = open;
    resultDisclosuresChanged = false;
  }
  catch { /* Disclosure controls still work without persistent storage. */ }
}

type TeamResult = ReturnType<typeof calculateTeam>;

// The mode panel owns only its two most recent route results. Reuse requires
// equality of the complete engine input, including shared defense and damage.
const routes = new Map<string, { key: string; result: TeamResult }>();
const calculateRoute: RouteCalculator = (input, route) => {
  const key = JSON.stringify(input);
  const previous = routes.get(route);
  if (previous?.key === key) return previous.result;
  const result = calculateTeam(input);
  routes.set(route, { key, result });
  return result;
};

function bindBreakdown(card: HTMLElement, index: number, kind: 'control-times' | 'calculation-details') {
  const key = `${mode}:${index}:${kind}`;
  const detail = card.querySelector<HTMLDetailsElement>(`details.${kind}`)!;
  const summary = detail.querySelector('summary')!;
  let current: TeamResult;
  let grid: HTMLElement | undefined;
  function capture() {
    if (resultDisclosureOpen[key] === detail.open) return;
    resultDisclosureOpen[key] = detail.open;
    resultDisclosuresChanged = true;
  }
  function sync(changed = false) {
    if (!detail.isConnected) return;
    capture();
    if (!detail.open) {
      grid = undefined;
      while (summary.nextSibling) summary.nextSibling.remove();
      return;
    }
    if (!changed && summary.nextSibling) return;
    if (kind === 'control-times') {
      while (summary.nextSibling) summary.nextSibling.remove();
      detail.insertAdjacentHTML('beforeend', controlTimeDetails(current));
    } else {
      if (!grid) {
        grid = document.createElement('div');
        grid.className = 'detail-grid';
        detail.append(grid);
      }
      updateDetailRows(grid, current);
    }
  }
  detail.addEventListener('toggle', () => sync());
  detail.open = Boolean(resultDisclosureOpen[key]);
  function update(result: TeamResult) {
    if (current === result) return;
    const unchanged = kind === 'control-times' && current?.resistanceReduction === result.resistanceReduction;
    current = result;
    if (unchanged) return;
    sync(true);
  }
  return { capture, update };
}

function initializeTeamSettings(): void {
  let saved: SavedSimulatorState | null = null;
  try {
    saved = parseSavedSimulatorState(window.localStorage.getItem(TEAM_STATE_KEY), catalog);
  } catch { /* 儲存空間停用或存檔無法解析時使用預設值。 */ }
  if (!saved) {
    // 三組設定的預設值相同，開啟後各自修改。
    const defaults = Object.fromEntries(catalog.loadoutOptions
      .filter(option => option.userInput?.kind !== 'support-magazine')
      .map(option => [option.id, option.userInput?.kind === 'percentage'
        ? Number((catalog.parameters[option.userInput.parameter] * 100).toFixed(6))
        : option.defaultSelected]));
    for (const team of ['single', 'first', 'second'] as const) {
      membersByTeam[team] = Array(team === 'single' ? 6 : 4).fill('');
      optionsByTeam[team] = { ...defaults };
    }
    return;
  }
  mode = saved.mode;
  for (const team of ['single', 'first', 'second'] as const) {
    membersByTeam[team] = saved.membersByTeam[team] ?? [];
    optionsByTeam[team] = saved.optionsByTeam[team] ?? {};
  }
  optionDisclosureOpen = saved.optionDisclosureOpen;
  bossReductions = saved.bossReductions;
  classSkillVersionsByTeam = saved.classSkillVersionsByTeam ?? {};
  classSkillVersionPreferences = saved.classSkillVersionPreferences ?? {};
  damageBasis = saved.damageBasis;
}

function persistSavedState(): boolean {
  const saved: SavedSimulatorState = { version: 1, mode, membersByTeam, optionsByTeam, bossReductions, optionDisclosureOpen,
    ...(Object.keys(classSkillVersionsByTeam).length ? { classSkillVersionsByTeam } : {}),
    ...(Object.keys(classSkillVersionPreferences).length ? { classSkillVersionPreferences } : {}),
    ...(damageBasis ? { damageBasis } : {}) };
  const serialized = JSON.stringify(saved);
  if (serialized === lastPersistedState) return true;
  try {
    window.localStorage.setItem(TEAM_STATE_KEY, serialized);
    lastPersistedState = serialized;
    return true;
  } catch {
    // Manual settings remain usable when browser storage is unavailable or full.
    return false;
  }
}

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
}[char] ?? char));

const asPercent = (value: number): string => `${(value * 100).toFixed(2)}%`;
const asMultiplier = (value: number): string => `${value.toFixed(4)}×`;
// A mode owns at most two sets of sources. Boss and damage basis edits only
// affect the calculations, so keep the parsed roster and equipment separate.
function sourcesFor(team: TeamKey) {
  const cached = controls.sources[team] ??= {};
  const members = cached.members ??= resolveSavedMembers(catalog, membersByTeam[team], mode, classSkillVersionsByTeam[team]);
  const options = cached.options ??= resolveSavedOptions(catalog, optionsByTeam[team]);
  return { members, options };
}

function invalidMemberNote(): string {
  if (controls.memberNote !== undefined) return controls.memberNote;
  const invalid: string[] = [];
  for (const { team, members } of controls.teams) {
    membersByTeam[team].forEach((name, index) => {
      const value = name.trim();
      if (value && !resolveTeamClass(catalog, value)) invalid.push(`${members[index].getAttribute("aria-label")}: ${value}`);
    });
  }
  return controls.memberNote = invalid.length
    ? `<p class="validation-note" role="status">尚未辨識，暫不計入：${invalid.map(escapeHtml).join("、")}</p>`
    : "";
}

function emptyRosterNote(count: number): string {
  return count === 0
    ? '<p class="roster-note" role="status">尚未選擇職業；以下結果仍包含目前啟用的配置效果。</p>'
    : "";
}
function magazineInfo(label: string, level: number): string {
  return `${label} +${(supportMagazineBonus(level) * 100).toFixed(1)}%`;
}

function optionPanel(team: TeamKey): string {
  const settings = optionsByTeam[team];
  const backgroundLabels: string[] = [];
  let valueEditors = '', toggles = '', magazines = '';
  for (const option of catalog.loadoutOptions) {
    const label = escapeHtml(option.label);
    if (option.presentation === 'background') backgroundLabels.push(label);
    const id = escapeHtml(option.id);
    const setting = settings[option.id];
    if (option.userInput?.kind === 'percentage') {
      const value = setting ?? Number((catalog.parameters[option.userInput.parameter] * 100).toFixed(6));
      valueEditors += `<label class="option-editor"><span class="option-editor-heading"><strong>${label}</strong><small>${escapeHtml(option.userInput.helpText)}</small></span><span class="option-editor-input"><input type="number" min="0" step="0.1" inputmode="decimal" data-option-value="${id}" data-team="${team}" value="${Number(value)}" aria-label="${label}百分比"><span>%</span></span></label>`;
    } else if (option.userInput?.kind === 'support-magazine') {
      const level = normalizeSupportMagazineLevel(settings[supportMagazineLevelKey(option.id)]);
      const checked = setting === true;
      const info = magazineInfo(GREEN_CONTROL_BUFF_COMPONENTS[option.userInput.target].label, level);
      magazines += `<div class="option-chip support-magazine" data-support-magazine="${id}" data-team="${team}"><label class="option-editor-heading"><span class="support-magazine-title"><input type="checkbox" data-option="${id}" data-team="${team}" ${checked ? 'checked' : ''}><strong>${label}</strong></span><small data-magazine-info>${escapeHtml(info)}</small></label><select data-magazine-level="${id}" data-team="${team}" aria-label="${label}等級" ${checked ? '' : 'disabled'}>${SUPPORT_MAGAZINE_LEVELS.map(value => `<option value="${value}"${value === level ? ' selected' : ''}>Lv.${value}</option>`).join('')}</select></div>`;
    } else if (!option.userInput && option.presentation !== 'background') {
      const checked = setting ?? option.defaultSelected;
      toggles += `<label class="option-chip"><input type="checkbox" data-option="${id}" data-team="${team}" ${checked ? "checked" : ""}><span>${label}</span></label>`;
    }
  }
  const backgroundNote = backgroundLabels.length
    ? `<p class="background-option-note"><strong>已預設納入：</strong>${backgroundLabels.join("、")}。這些常見來源會直接計入隊伍結果，不需另外勾選。</p>`
    : "";
  return `<div class="loadout-controls">${valueEditors ? `<div class="option-editors">${valueEditors}</div>` : ""}${backgroundNote}${toggles ? `<div class="option-list">${toggles}</div>` : ""}${magazines ? `<div class="option-editors support-magazines">${magazines}</div>` : ''}</div>`;
}

function rememberInput(input: HTMLInputElement | HTMLSelectElement) {
  inputValues.set(input, inputValue(input));
}

function optionControls(disclosure: HTMLDetailsElement) {
  const percentages = [];
  const toggles = [];
  const magazines = [];
  for (const input of disclosure.getElementsByTagName('input')) {
    rememberInput(input);
    if (input.hasAttribute('data-option-value')) {
      percentages.push({ input, id: input.dataset.optionValue! });
      continue;
    }
    const id = input.dataset.option!;
    const definition = catalog.optionsById.get(id)!;
    if (definition.userInput?.kind !== 'support-magazine') {
      toggles.push({ input, id });
      continue;
    }
    const row = input.closest('[data-support-magazine]')!;
    const select = row.querySelector('select')!;
    rememberInput(select);
    magazines.push({
      id, levelKey: supportMagazineLevelKey(id),
      label: GREEN_CONTROL_BUFF_COMPONENTS[definition.userInput.target].label,
      check: input, select,
      info: row.querySelector('[data-magazine-info]')!,
    });
  }
  return { toggles, percentages, magazines };
}

function optionCount(team: TeamKey): string {
  const settings = optionsByTeam[team];
  let checked = 0;
  for (const option of catalog.loadoutOptions) {
    if (option.presentation !== 'background' && settings[option.id] === true) checked++;
  }
  return `已勾選 ${checked} 項`;
}

function teamControls(panel: HTMLElement) {
  const disclosure = panel.querySelector<HTMLDetailsElement>('.option-disclosure')!;
  const team = disclosure.dataset.team as TeamKey;
  const count = disclosure.querySelector('.option-count')!;
  const members: HTMLInputElement[] = [];
  for (const input of panel.querySelector('.member-grid')!.getElementsByTagName('input')) {
    rememberInput(input);
    if (input.hasAttribute('data-member')) members.push(input);
  }
  let fields = disclosure.open ? optionControls(disclosure) : undefined;
  function syncOptions(changed: HTMLInputElement | HTMLSelectElement) {
    if (!fields) return;
    if (changed instanceof HTMLInputElement) writeText(count, optionCount(team));
    for (const { check, select, info, label } of fields.magazines) {
      if (changed !== check && changed !== select) continue;
      if (select.disabled === check.checked) select.disabled = !check.checked;
      writeText(info, magazineInfo(label, Number(select.value)));
      break;
    }
  }
  function mountOptions() {
    if (fields) return;
    disclosure.insertAdjacentHTML('beforeend', optionPanel(team));
    fields = optionControls(disclosure);
  }
  if (!fields) disclosure.querySelector('summary')!.addEventListener('focus', mountOptions, { once: true });
  disclosure.addEventListener('toggle', () => {
    if (!disclosure.isConnected) return;
    if (disclosure.open) mountOptions();
    if (Boolean(optionDisclosureOpen[team]) !== disclosure.open) {
      optionDisclosureOpen[team] = disclosure.open;
      persistSavedState();
    }
  });
  function canReuse() {
    // 組字中或未送出變更的值已由切換前的儲存流程接手，回來時重新依存檔建立欄位。
    if (members.some(input => composingInputs.has(input) || inputValues.get(input) !== input.value)) return false;
    if (disclosure.open !== Boolean(optionDisclosureOpen[team])) return false;
    if (!fields) return true;
    // 只保留仍展開的選項。空白、未完成的小數等輸入須依原本規則重新格式化。
    return disclosure.open
      && fields.percentages.every(({ input }) => input.value === String(Number(input.value)) && inputValues.get(input) === inputValue(input))
      && fields.toggles.every(({ input }) => inputValues.get(input) === inputValue(input))
      && fields.magazines.every(({ check, select }) => inputValues.get(check) === inputValue(check) && inputValues.get(select) === select.value);
  }
  return { panel, team, members, get fields() { return fields; }, syncOptions, canReuse };
}
let controls: {
  teams: ReturnType<typeof teamControls>[];
  memberNote?: string;
  sources: Partial<Record<TeamKey, { members?: SelectedMember[]; options?: SelectedOption[] }>>;
  results: HTMLElement;
  boss: HTMLInputElement;
  skillWarning: HTMLElement;
};

function skillReferencePanel(): string {
  return `<details class="panel skill-reference" ${skillReferenceOpen ? "open" : ""}>
    <summary><strong>技能效果參照</strong></summary>
    <div class="skill-search-controls">
      <label><span class="sr-only">搜尋已選職業的技能</span><input data-skill-query type="search" placeholder="搜尋技能或效果"></label>
    </div>
    <div data-skill-results class="skill-results" aria-live="polite"></div>
  </details>`;
}

function updateSkillReference(): void {
  if (!skillReference || !skillView.panel.open) return;
  const { search, results } = skillView;
  const query = search.value.trim().toLocaleLowerCase();
  const teams = mode === "single" ? ["single"] as const : ["first", "second"] as const;
  // The list depends on the unique resolved classes, not partial codes, slots or skill variants.
  const selectedCodes = new Set<string>();
  for (const team of teams) for (const value of membersByTeam[team]) {
    const record = resolveTeamClass(catalog, value);
    if (record) selectedCodes.add(record.code);
  }
  const filter = JSON.stringify([query, ...Array.from(selectedCodes).sort()]);
  if (renderedSkillFilter === filter) return;
  const matches: SkillMatches = new Map();
  for (const role of skillReference.roles) {
    if (selectedCodes.size && !selectedCodes.has(role.code)) {
      // 選定職業後，搜尋只會用到隊內技能，釋放其餘職業的卡片與圖示。
      if (skillCards.delete(role)) {
        cardSkills.delete(role);
        for (const skill of role.skills) skillRows.delete(skill);
      }
      continue;
    }
    const skills = !query ? role.skills : role.skills.filter(skill =>
      skillSearchText(role, skill).includes(query));
    if (skills.length) matches.set(role, skills);
  }
  if (matches.size) {
    patchSkillCards(results, matches);
  } else if (!results.firstElementChild?.classList.contains('skill-empty') || !renderedSkillFilter) {
    results.innerHTML = '<p class="skill-empty">沒有符合的技能。</p>';
  }
  renderedSkillFilter = filter;
}

const skillNames = new Map<string, string>();
const searchText = new Map<SkillReferenceEntry, string>();
function skillSearchText(role: ClassSkillReference, skill: SkillReferenceEntry) {
  let text = searchText.get(skill);
  if (text === undefined) {
    text = `${role.code} ${skillNames.get(role.code) ?? role.code} ${skill.name} ${skill.category} ${skill.description}`.toLocaleLowerCase();
    searchText.set(skill, text);
  }
  return text;
}

// 職業與技能的順序都固定。保留符合的節點，清除搜尋時再放回暫時移除的節點。
// 收合面板或切換隊伍模式時，clearSkills 會一併清空這些節點。
function patchInOrder<T>(root: Element, next: T[], nodes: Map<T, Element>, render: (item: T) => string) {
  if (!nodes.size) {
    root.innerHTML = next.map(render).join('');
    let child = root.firstElementChild;
    for (const item of next) {
      nodes.set(item, child!);
      child = child!.nextElementSibling;
    }
    return;
  }
  let cursor = root.firstElementChild;
  function removeUntil(stop: Element | null) {
    while (cursor && cursor !== stop) {
      const skipped = cursor;
      cursor = skipped.nextElementSibling;
      skipped.remove();
    }
  }
  for (const item of next) {
    const node = nodes.get(item);
    if (!node) {
      if (cursor) cursor.insertAdjacentHTML('beforebegin', render(item));
      else root.insertAdjacentHTML('beforeend', render(item));
      nodes.set(item, (cursor ? cursor.previousElementSibling : root.lastElementChild)!);
    } else if (!node.parentElement) {
      root.insertBefore(node, cursor);
    } else {
      removeUntil(node);
      cursor = node.nextElementSibling;
    }
  }
  removeUntil(null);
}

function skillEntry(skill: SkillReferenceEntry) {
  const lines = skill.description.split(/\r?\n/);
  const icon = skill.icon ? new URL(`data/${skill.icon}`, document.baseURI).href : "";
  return `<section class="skill-entry">${icon ? `<img src="${escapeHtml(icon)}" alt="" loading="lazy">` : `<span class="skill-icon-placeholder" aria-hidden="true"></span>`}<div class="skill-result-copy"><header><strong>${escapeHtml(skill.name)}</strong><span>${escapeHtml(skill.category || "未標示類型")}</span></header><p>${lines.map(escapeHtml).join("<br>")}</p></div></section>`;
}

function skillCardSize(skills: SkillReferenceEntry[]) {
  let lines = skills.length;
  for (const skill of skills) lines += skill.description.match(/\n/g)?.length ?? 0;
  return `--skill-count:${skills.length};--skill-lines:${lines}`;
}

function patchSkillCards(results: HTMLElement, matches: SkillMatches) {
  patchInOrder(results, [...matches.keys()], skillCards, role => {
    const skills = matches.get(role)!;
    cardSkills.set(role, skills);
    const className = skillNames.get(role.code) ?? role.code;
    const roleLabel = className === role.code ? role.code : `${role.code} · ${className}`;
    return `<article class="skill-result" style="${skillCardSize(skills)}">
      <header class="skill-role-heading"><strong>${escapeHtml(roleLabel)}</strong><span>${skills.length} 項技能</span></header>
      <div class="skill-role-skills">${skills.map(skillEntry).join('')}</div>
    </article>`;
  });
  for (const [role, skills] of matches) {
    const previous = cardSkills.get(role)!;
    if (skills === previous || (skills.length === previous.length && skills.every((skill, i) => skill === previous[i]))) continue;
    const card = skillCards.get(role)!;
    const list = card.querySelector('.skill-role-skills')!;
    if (!skillRows.has(previous[0])) {
      previous.forEach((skill, i) => skillRows.set(skill, list.children[i]));
    }
    patchInOrder(list, skills, skillRows, skillEntry);
    cardSkills.set(role, skills);
    card.setAttribute('style', skillCardSize(skills));
    writeText(card.querySelector('.skill-role-heading span')!, `${skills.length} 項技能`);
  }
}

function showSkillReferenceStatus(failed: boolean): void {
  if (!skillView.panel.open) return;
  const { results } = skillView;
  results.setAttribute("aria-busy", String(!failed));
  results.innerHTML = failed
    ? `<p class="skill-empty" role="alert">技能參照載入失敗，請重試。</p><button type="button" data-skill-retry>重新載入</button>`
    : `<p class="skill-empty" role="status">正在載入技能參照…</p>`;
  results.querySelector<HTMLButtonElement>("[data-skill-retry]")?.addEventListener("click", ensureSkillReference);
}

function ensureSkillReference(): void {
  if (!skillView.panel.open) return;
  if (skillReference) {
    updateSkillReference();
    return;
  }
  if (skillReferenceRequest) return;
  showSkillReferenceStatus(false);
  skillReferenceRequest = (async () => {
    try {
      skillReference = await loadSkillReferenceCatalog(new URL("data/", document.baseURI), catalog.classes);
      for (const { code, name } of catalog.classes) if (code !== name) skillNames.set(code, name);
      // The user may have switched teams or changed the query during loading.
      updateSkillReference();
    } catch {
      skillReference = null;
      showSkillReferenceStatus(true);
    } finally {
      skillReferenceRequest = null;
      skillView.results.removeAttribute("aria-busy");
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
    <details class="option-disclosure" data-team="${team}" ${optionDisclosureOpen[team] ? "open" : ""}><summary>配置效果<small class="option-count">${optionCount(team)}</small></summary>${optionDisclosureOpen[team] ? optionPanel(team) : ''}</details>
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
      const cached = controls.sources[team];
      if (cached) cached.members = undefined;
    }
  }
  saveCurrentInputs(input);
  const saved = persistSavedState();
  if (saved || memberSkill) controls.skillWarning.hidden = saved;
  if (input.hasAttribute('data-option') || input.hasAttribute('data-magazine-level')) {
    controls.teams.find(item => item.team === input.dataset.team)?.syncOptions(input);
  }
  updateResults();
  if (isMember) updateSkillReference();
}

function saveDamageBasis(next: DamageBase): boolean {
  const previous = damageBasis ?? catalog.damageBase;
  damageBasis = next;
  const saved = persistSavedState();
  if (previous.critDamagePct !== next.critDamagePct || previous.bossDamagePct !== next.bossDamagePct) updateResults();
  return saved;
}

function mountSimulator(): void {
  app.innerHTML = `<section class="site-tool-intro" aria-labelledby="buff-intro-title">
    <div class="site-tool-intro-body">
      <h1 id="buff-intro-title">隊伍增益模擬</h1>
      <p class="site-tool-summary">輸入職業代碼，查看分路與同場增益。傷害計算機可引用已儲存隊伍的破防效果。</p>
    </div>
    <div class="team-mode-control">
      <div class="mode-switch" role="tablist" aria-label="隊伍模式">
        <button type="button" id="buff-mode-single" data-mode="single" role="tab" aria-controls="buff-mode-panel">單隊 <small>6 人</small></button>
        <button type="button" id="buff-mode-challenge" data-mode="challenge" role="tab" aria-controls="buff-mode-panel">挑戰雙隊 <small>4 + 4</small></button>
      </div>
    </div>
  </section>
  <div id="buff-mode-panel" role="tabpanel">
    ${damageBasisMarkup}
    <div id="buff-configuration" class="section-label configuration-heading site-inpage-target" tabindex="-1" role="region" aria-label="隊伍配置">
      <div class="buff-configuration-nav"><strong><span class="configuration-mark" aria-hidden="true"></span>隊伍配置</strong><a class="site-inpage-link" href="#buff-results" data-buff-jump>查看增益結果</a></div>
      <label class="boss-control"><span>Boss 減傷率</span><span class="percent-input"><input id="boss-reduction" type="number" min="0" max="99.99" step="0.01" inputmode="decimal" aria-label="Boss 減傷率"><span>%</span></span></label>
    </div>
    <div class="workspace"></div>
    <p class="validation-note" data-skill-save-warning role="status" hidden>技能轉換偏好僅保留於此頁，無法儲存。</p>
    <section id="buff-results" class="site-inpage-target" tabindex="-1" aria-label="隊伍增益結果">
      <a class="site-inpage-link" href="#buff-configuration">返回隊伍配置</a>
      <div id="results" aria-live="polite"></div>
    </section>
  </div>
  <datalist id="class-list"></datalist>
  ${skillReferencePanel()}`;
  // 單隊和雙隊共用同一份職業建議，第一次操作隊員欄位時才填入。
  function prepareClasses(event: Event) {
    if (!(event.target instanceof HTMLInputElement) || !event.target.hasAttribute('data-member')) return;
    app.removeEventListener('pointerdown', prepareClasses, true);
    app.removeEventListener('focus', prepareClasses, true);
    app.querySelector('#class-list')!.innerHTML = catalog.classes.filter(record => record.enabled)
      .map(record => `<option value="${escapeHtml(record.code)}">${escapeHtml(record.name)}</option>`).join('');
  }
  app.addEventListener('pointerdown', prepareClasses, true);
  app.addEventListener('focus', prepareClasses, true);
  const skillPanel = app.querySelector<HTMLDetailsElement>(".skill-reference")!;
  const search = skillPanel.querySelector<HTMLInputElement>("[data-skill-query]")!;
  skillView = { panel: skillPanel, search, results: skillPanel.querySelector<HTMLElement>("[data-skill-results]")! };
  const clearSkills = () => {
    renderedSkillFilter = '';
    cardSkills.clear();
    skillCards.clear();
    skillRows.clear();
    searchText.clear();
    skillView.results.replaceChildren();
  };
  let skillPanelOpen = skillPanel.open;
  skillPanel.addEventListener("toggle", () => {
    if (skillPanel.open === skillPanelOpen) return;
    skillPanelOpen = skillPanel.open;
    if (skillPanel.open) {
      if (skillReferenceRequest) showSkillReferenceStatus(false);
      ensureSkillReference();
    } else clearSkills();
  });
  const modeTabs = [...app.querySelectorAll<HTMLButtonElement>("[data-mode]")];
  const panel = app.querySelector<HTMLElement>('#buff-mode-panel')!;
  const workspace = panel.querySelector<HTMLElement>('.workspace')!;
  const boss = panel.querySelector<HTMLInputElement>('#boss-reduction')!;
  const resetDamageBasis = mountDamageBasis(panel.querySelector<HTMLElement>('[data-damage-basis]')!,
    damageBasis ?? catalog.damageBase, saveDamageBasis);
  controls = {
    teams: [], sources: {}, boss,
    results: panel.querySelector<HTMLElement>('#results')!,
    skillWarning: panel.querySelector<HTMLElement>('[data-skill-save-warning]')!,
  };

  // 來回比對時只短暫保留上一模式的隊員與選項，不保留其計算結果。
  let previousTeams: typeof controls.teams | undefined;
  let releaseTimer: number | undefined;
  function releaseTeams() {
    if (!previousTeams) return;
    previousTeams = undefined;
    window.clearTimeout(releaseTimer);
    releaseTimer = undefined;
  }
  window.addEventListener('pagehide', releaseTeams);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') releaseTeams();
  });
  function switchTeams() {
    const reuse = previousTeams;
    releaseTeams();
    if (controls.teams.length && document.visibilityState !== 'hidden' && controls.teams.every(team => team.canReuse())) {
      previousTeams = controls.teams;
      releaseTimer = window.setTimeout(releaseTeams, 15_000);
    }
    workspace.className = 'workspace ' + mode + '-workspace';
    if (reuse) {
      workspace.replaceChildren(...reuse.map(team => team.panel));
      return reuse;
    }
    workspace.innerHTML = mode === 'single' ? teamPanel('single', '單隊配置', 6)
      : teamPanel('first', '第一隊', 4) + teamPanel('second', '第二隊', 4);
    return Array.from(workspace.children, panel => teamControls(panel as HTMLElement));
  }

  function shell(): void {
    cards = [];
    routes.clear();
    panel.setAttribute('aria-labelledby', 'buff-mode-' + mode);
    for (const tab of modeTabs) {
      const selected = tab.dataset.mode === mode;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    const defaultValue = mode === 'single' ? catalog.parameters.bossDamageReduction : catalog.parameters.challengeBreakCoefficient;
    boss.defaultValue = boss.value = ((bossReductions[mode] ?? defaultValue) * 100).toFixed(2);
    composingInputs.delete(boss);
    rememberInput(boss);
    controls.teams = switchTeams();
    controls.sources = {};
    controls.memberNote = undefined;
    if (!controls.skillWarning.hidden) controls.skillWarning.hidden = true;
    updateResults();
    updateSkillReference();
  }

  modeTabs.forEach((button) => button.addEventListener("click", () => {
    const nextMode = button.dataset.mode as TeamMode;
    if (nextMode === mode) return;
    saveCurrentInputs();
    captureDisclosures();
    mode = nextMode;
    resetDamageBasis();
    persistSavedState();
    // A new mode starts with a closed, empty reference, even during a pending request.
    skillPanelOpen = skillPanel.open = false;
    composingInputs.delete(search);
    search.value = '';
    inputValues.set(search, '');
    clearSkills();
    shell();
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
  app.oninput = syncInputs;
  app.onchange = syncInputs;
  inputValues.set(search, '');
  shell();
  if (skillPanel.open) ensureSkillReference();
}

// 一般編輯只讀事件來源。切換模式前才收齊畫面上的值，包含尚未結束的中文輸入。
function saveCurrentInputs(changed?: HTMLInputElement | HTMLSelectElement): void {
  const changedTeam = changed?.dataset.team;
  for (const { team, members, fields } of controls.teams) {
    if (changed && changedTeam !== team) continue;
    const cached = controls.sources[team];
    for (let i = 0; i < members.length; i++) {
      if (changed && changed !== members[i]) continue;
      const value = members[i].value;
      if (membersByTeam[team][i] === value) continue;
      membersByTeam[team][i] = value;
      controls.memberNote = undefined;
      if (cached) cached.members = undefined;
    }
    if (!fields) continue;
    const { toggles, percentages, magazines } = fields;
    const options = optionsByTeam[team];
    const set = (id: string, value: boolean | number) => {
      if (options[id] === value) return;
      options[id] = value;
      if (cached) cached.options = undefined;
    };
    for (const { id, input } of toggles) {
      if (!changed || changed === input) set(id, input.checked);
    }
    for (const { id, input } of percentages) {
      if (!changed || changed === input) set(id, Number(input.value));
    }
    for (const { id, levelKey, select, check } of magazines) {
      if (changed && changed !== check && changed !== select) continue;
      const level = normalizeSupportMagazineLevel(Number(select.value));
      if (check.checked || level !== 1 || Object.hasOwn(options, id) || Object.hasOwn(options, levelKey)) {
        set(id, check.checked);
        set(levelKey, level);
      }
    }
  }
  const value = Number(controls.boss.value) / 100;
  if (Number.isFinite(value) && value >= 0 && value < 1) bossReductions[mode] = value;
}

function formatEffectValue(key: EffectKey, value: number): string {
  const unit = catalog.effectsByKey.get(key)?.unit;
  if (unit === "extra-seconds-per-second") return `${value.toFixed(2)} 秒／秒`;
  if (unit === "seconds") return `${value.toFixed(2)} 秒`;
  if (unit === "resistance-points") return `${value.toFixed(2)} 點`;
  if (unit === "count") return `${value} 次`;
  return asPercent(value);
}

function formatResultValue(key: EffectKey, value: number | string): string {
  if (typeof value === "string") return supportRankLabel(value, key, catalog.parameters.superArmorRankLabels);
  if (key === "buff" || key === "debuff") return asMultiplier(value);
  return formatEffectValue(key, value);
}

function damageSourceLabel(source: string): string {
  const id = source.startsWith('loadout:') ? source.slice('loadout:'.length) : source;
  return catalog.optionsById.get(id)?.label ?? id;
}

function additiveLabel(source: DamageAdditiveSource): string {
  return source.id.startsWith('loadout:') ? damageSourceLabel(source.id) : source.label;
}

type DetailRow = [label: string, expression: string, value: string];
function damageBaseDetails(result: TeamResult) {
  const details = result.damageBuff;
  if (!details) return;
  const channel = (key: 'critDamageAdditive' | 'bossDamageAdditive', label: string, points: number, factor: number, denominator: number): DetailRow => {
    const sources = details.sources.filter(source => source.key === key).map(source =>
      additiveLabel(source) + ' +' + attributePercent(source.value * 100));
    const base = attributePercent(denominator);
    return [label, (sources.length ? sources.join(' ＋ ') + '；' : '')
      + '(' + base + ' ＋ ' + attributePercent(points) + ') ÷ ' + base, asMultiplier(factor)];
  };
  const rest: DetailRow[] = [];
  if (details.productSources.length) {
    rest.push(['基礎乘算暴傷',
      details.productSources.map(({ label, value }) => damageSourceLabel(label) + ' +' + attributePercent(value * 100)).join(' × ')
        + '；共同乘積 ' + asMultiplier(details.critProduct),
      '+' + attributePercent(details.critProductPoints) + '（百分點）']);
    rest.push(['致命傷害合計換算',
      '(' + attributePercent(details.base.critDamagePct) + ' ＋ ' + attributePercent(details.critPoints) + ' ＋ '
        + attributePercent(details.critProductPoints) + ') ÷ ' + attributePercent(details.base.critDamagePct),
      asMultiplier(details.critFactor)]);
  }
  if (details.legacySources.length) rest.push(['歷史合成增幅（固定）',
    details.legacySources.map(source => damageSourceLabel(source.label) + ' +' + attributePercent(source.value * 100)).join(' × '),
    asMultiplier(details.legacySources.reduce((total, source) => total * (1 + source.value), 1))]);
  rest.push(['Buff 合計', '獨立乘算 × 致命傷害合計換算 × Boss 傷害加算（含適用的歷史係數）', asMultiplier(result.buffMultiplier)]);
  return {
    additive: [
      channel('critDamageAdditive', '致命傷害加算', details.critPoints,
        (details.base.critDamagePct + details.critPoints) / details.base.critDamagePct, details.base.critDamagePct),
      channel('bossDamageAdditive', 'Boss 傷害加算', details.bossPoints, details.bossFactor, 100 + details.base.bossDamagePct),
    ], rest,
  };
}

function updateDetailRows(grid: HTMLElement, result: TeamResult) {
  let index = 0;
  function writeRow([label, expression, value]: DetailRow) {
    let row = grid.children[index++];
    if (!row) {
      row = document.createElement('div');
      row.className = 'detail-row';
      row.append(document.createElement('span'), document.createElement('code'), document.createElement('b'));
      grid.append(row);
    }
    writeText(row.children[0], label);
    writeText(row.children[1], expression);
    writeText(row.children[2], value);
  }
  const damageDetails = damageBaseDetails(result);
  for (const entry of result.breakdown) {
    const inputs = entry.values.filter((value) => value !== 0);
    let expression = "無來源";
    if (inputs.length && (entry.aggregation === "sum" || entry.aggregation === "rank")) {
      expression = inputs.map((value) => formatEffectValue(entry.key, value)).join(" + ");
    } else if (inputs.length && entry.aggregation === "remaining-product") {
      expression = `1 − (${inputs.map((value) => asPercent(1 - value)).join(" × ")})`;
    } else if (inputs.length) {
      const factors = inputs.map((value) => `(1 + ${formatEffectValue(entry.key, value)})`).join(" × ");
      expression = entry.aggregation === "capped-multiply"
        ? `MIN(${asPercent(catalog.parameters.actionSpeedCap)}, ${factors} − 1)`
        : factors;
    }
    const isAttack = entry.key === 'buff' && result.damageBuff;
    writeRow([isAttack ? 'Buff增幅' : catalog.effectsByKey.get(entry.key)?.label ?? entry.key,
      expression, formatResultValue(entry.key, isAttack ? result.damageBuff!.attackFactor : entry.result)]);
    if (isAttack) damageDetails?.additive.forEach(writeRow);
  }
  damageDetails?.rest.forEach(writeRow);
  for (const detail of result.supportMagazineDetails ?? []) {
    const label = catalog.optionsById.get(detail.optionId)?.label ?? detail.optionId;
    const component = GREEN_CONTROL_BUFF_COMPONENTS[detail.target].label;
    writeRow([`${label} Lv.${detail.level} · ${detail.classCode}`,
      `${component} ${asPercent(detail.baseValue)} → ${asPercent(detail.effectiveValue)}`,
      `+${((detail.effectiveValue - detail.baseValue) * 100).toFixed(1)}%`]);
  }
  while (grid.childElementCount > index) grid.lastElementChild!.remove();
}

let beneficiary: BeneficiaryDefense | null = null, beneficiaryRaw: string | null | undefined;
let beneficiaryPending = false, beneficiaryError = '';

// Only this note depends on the homepage. Never run the team engine for a draft event.
function refreshDefenseNotes(changedResults = false): void {
  if (!cards.some(card => card.hasDefense())) {
    beneficiaryRaw = undefined;
    beneficiary = null;
    return;
  }
  let raw: string | null = null;
  try {
    const draft = readCommittedDraft(window.localStorage);
    if (draft === undefined) {
      // A local team edit still needs the last committed rates during the switch.
      if (changedResults) for (const card of cards) card.updateNote();
      return;
    }
    raw = draft;
  } catch { /* Missing homepage data means zero equipment ignore. */ }
  if (raw !== beneficiaryRaw) {
    beneficiaryRaw = raw;
    beneficiaryError = '';
    beneficiary = raw ? null : { rates: [0], source: 'empty' };
    changedResults = true;
  }
  if (raw && !beneficiary && !beneficiaryPending && !beneficiaryError) void readDefense(raw);
  if (changedResults) for (const card of cards) card.updateNote();
}
async function readDefense(expected: string) {
  beneficiaryPending = true;
  try {
    const calculator = await loadCalculatorBridge();
    if (expected !== beneficiaryRaw) return;
    const loaded: BeneficiaryDefense = calculator
      ? await calculator.bridge.readBeneficiaryDefense(calculator.dataUrl, expected)
      : { rates: [0], source: 'empty' };
    if (expected === beneficiaryRaw) beneficiary = loaded;
  } catch {
    if (expected === beneficiaryRaw) beneficiaryError = '無法取得首頁面板，本項效益目前無法評估。';
  } finally {
    beneficiaryPending = false;
    // A more recent draft may have arrived while the module or data was loading.
    refreshDefenseNotes(true);
  }
}
function beneficiaryDefenseNote(result: TeamResult, boss: number): string {
  if (!result.defenseIgnoreAdditive) return '';
  let detail = beneficiaryError || '正在讀取首頁面板…';
  if (beneficiary) {
    try {
      const gains = beneficiary.rates.map(rate => calculateBeneficiaryDefenseGain(rate, result.defenseIgnoreAdditive!, result.defenseBreak, boss));
      detail = `${beneficiary.source === 'empty' ? '無首頁面板，以裝備無視防禦 0% 試算' : '引用傷害計算機配裝的裝備無視防禦 ' + beneficiary.rates.map(asPercent).join('／')}；本項相對提升 ${gains.map(asPercent).join('／')}。`;
    } catch (error) { detail = error instanceof Error ? error.message : '本項效益無法評估'; }
  }
  return `裝備無視防禦加算 +${asPercent(result.defenseIgnoreAdditive)}。${detail}此項獨立表示，上方增益未包含此條。`;
}
const syncDefenseNotes = refreshWhenVisible(() => refreshDefenseNotes());
window.addEventListener('storage', event => {
  if (shouldReadDraft(event, beneficiaryRaw)) syncDefenseNotes();
});
window.addEventListener('pageshow', event => {
  if (event.persisted === false && beneficiaryRaw && !beneficiaryError) return;
  if (beneficiaryError) beneficiaryRaw = undefined;
  syncDefenseNotes();
});

function controlTimeDetails(result: TeamResult): string {
  const controlTimes = calculateControlTimes(result.resistanceReduction, catalog.parameters.controlTime);
  return `
      <div class="control-time-grid">${controlTimes.map((entry) => `<div><span>${escapeHtml(entry.label)}</span><strong>${entry.seconds.toFixed(2)} 秒</strong></div>`).join("")}</div>
      <p>各類控場時間 = MIN(${catalog.parameters.controlTime.capSeconds} 秒, ${result.resistanceReduction.toFixed(2)} 點 × ${catalog.parameters.controlTime.secondsPerResistancePoint} × 類別係數)。</p>
    `;
}

type Metric = [label: string, format: (result: TeamResult) => string];
const damageMetrics: Metric[] = [
  ['Buff 增幅', result => asPercent(result.buffIncrease)],
  ['Debuff 增幅', result => asPercent(result.debuffIncrease)],
  ['破防', result => asPercent(result.defenseBreak)],
  ['破防增幅', result => asPercent(result.defenseBreakDamageIncrease)],
];
const supportMetrics: Metric[] = [
  ['護盾', result => asPercent(result.shield)],
  ['降攻', result => asPercent(result.attackReduction)],
  ['冷卻加速', result => `${(1 + result.cooldownAcceleration).toFixed(2)} 倍`],
  ['減少冷卻', result => `${result.cooldownReductionSeconds.toFixed(2)} 秒`],
  ['降抗', result => result.resistanceReduction.toFixed(2)],
  ['每秒回魔', result => asPercent(result.mpRecoveryPerSecond)],
  ['乘算動速', result => asPercent(result.actionSpeedMultiplicative)],
  ['遞減動速', result => asPercent(result.actionSpeedDiminishing)],
  ['扛吼／擋傷', result => supportRankLabel(result.roarBlock)],
  ['消火／解Debuff', result => supportRankLabel(result.debuffCleanse)],
  ['霸體', result => supportRankLabel(result.superArmor, "superArmor", catalog.parameters.superArmorRankLabels)],
];
function metricMarkup(metrics: Metric[]) {
  return metrics.map(([label]) => `<div class="metric "><span>${label}</span><strong></strong></div>`).join('\n      ');
}

function damagePanel(title: string): string {
  return `<article class="result-card">
    <div class="result-heading"><div class="result-title"><h3>${title}</h3><small class="result-source"></small></div><div class="total-multiplier"><span>基礎輸出</span><strong></strong><small></small></div></div>
    <section class="metric-section damage-section"><div class="metric-section-heading"><span>01</span><div><strong>傷害增幅</strong></div></div><div class="metric-grid primary-grid">
      ${metricMarkup(damageMetrics)}
    </div></section>
    <section class="metric-section support-section"><div class="metric-section-heading"><span>02</span><div><strong>隊伍支援</strong></div></div><div class="support-grid">
      ${metricMarkup(supportMetrics)}
    </div></section><details class="control-times"><summary><span>控場時間預估</span><small>查看各類控場秒數</small></summary></details><details class="calculation-details"><summary>展開計算明細</summary></details>
  </article>`;
}

function writeText(node: Element, value: string) {
  if (node.textContent !== value) node.textContent = value;
}

function bindResultCard(card: HTMLElement, index: number) {
  const capacity = mode === 'single' ? 6 : index === 2 ? 8 : 4;
  const source = card.querySelector('.result-source')!;
  const multiplier = card.querySelector('.total-multiplier strong')!;
  const explanation = card.querySelector('.total-multiplier small')!;
  const values = card.querySelectorAll('.metric strong');
  const metrics = [...damageMetrics, ...supportMetrics];
  const control = bindBreakdown(card, index, 'control-times');
  const calculation = bindBreakdown(card, index, 'calculation-details');
  let note: HTMLParagraphElement | undefined;
  let boss = 0, noteChanged = false;
  let shownBeneficiary: BeneficiaryDefense | null = null;
  let shownError = '';
  let current: TeamResult;
  function updateNote() {
    if (!current.defenseIgnoreAdditive) {
      note?.remove();
      note = undefined;
      shownBeneficiary = null;
      return;
    }
    if (!noteChanged && shownBeneficiary === beneficiary && shownError === beneficiaryError) return;
    if (!note) {
      note = document.createElement('p');
      note.className = 'roster-note';
      card.querySelector('.control-times')!.before(note);
    }
    writeText(note, beneficiaryDefenseNote(current, boss));
    shownBeneficiary = beneficiary;
    shownError = beneficiaryError;
    noteChanged = false;
  }
  function update(result: TeamResult, count: number, reduction: number) {
    if (result === current && boss === reduction) return;
    noteChanged = noteChanged || boss !== reduction || current?.defenseBreak !== result.defenseBreak
      || current?.defenseIgnoreAdditive !== result.defenseIgnoreAdditive;
    current = result;
    boss = reduction;
    if (note && !result.defenseIgnoreAdditive) updateNote();
    writeText(source, `${count ? "已選職業" : "僅配置效果"} · ${count}/${capacity} 人`);
    writeText(multiplier, asPercent(result.totalDamageMultiplier));
    writeText(explanation, `傷害是原本的 ${result.totalDamageMultiplier.toFixed(2)} 倍`);
    metrics.forEach(([, format], i) => writeText(values[i], format(result)));
    control.update(result);
    calculation.update(result);
  }
  function captureDisclosures() {
    control.capture();
    calculation.capture();
  }
  return { update, updateNote, captureDisclosures, hasDefense: () => Boolean(current.defenseIgnoreAdditive) };
}

let cards: ReturnType<typeof bindResultCard>[] = [];
let displayedNotices = '';
function displayResults(results: HTMLElement, teams: TeamResult[], counts: number[], boss: number) {
  const notices = invalidMemberNote() + emptyRosterNote(counts[counts.length - 1]);
  if (!cards.length) {
    results.innerHTML = notices + (mode === 'single'
      ? `<div class="results-heading"><div class="section-label"><strong>隊伍效益</strong></div></div>${damagePanel("單隊結果")}`
      : `<div class="results-heading"><div class="section-label"><strong>分路與八人同場</strong></div><span class="result-context">同場重複效果只計一次</span></div><div class="result-stack">${damagePanel("第一隊・分路")}${damagePanel("第二隊・分路")}${damagePanel("八人同場")}</div>`);
    cards = [...results.querySelectorAll<HTMLElement>('.result-card')].map(bindResultCard);
  } else if (displayedNotices !== notices) {
    while (results.firstElementChild?.matches('.validation-note, .roster-note')) results.firstElementChild.remove();
    if (notices) results.insertAdjacentHTML('afterbegin', notices);
  }
  displayedNotices = notices;
  cards.forEach((card, index) => card.update(teams[index], counts[index], boss));
  refreshDefenseNotes(true);
}

function updateResults(): void {
  const { results, boss } = controls;
  const damageBase = damageBasis ?? catalog.damageBase;
  try {
    const bossDamageReduction = Number(boss.value) / 100;
    if (!(bossDamageReduction >= 0 && bossDamageReduction < 1)) {
      captureDisclosures();
      cards = [];
      results.innerHTML = '<p class="validation-note">Boss 減傷率請輸入 0%（含）至 100%（不含）。</p>';
      return;
    }
    if (mode === "single") {
      const { members, options } = sourcesFor("single");
      const result = calculateTeam({
        mode: "single", damageBase,
        members,
        options,
        defense: { bossDamageReduction },
        uniqueClassCodes: catalog.uniqueClassCodes,
        actionSpeedCap: catalog.parameters.actionSpeedCap,
      });
      displayResults(results, [result], [members.length], bossDamageReduction);
      return;
    }

    const firstTeam = sourcesFor("first"), secondTeam = sourcesFor("second");
    const firstCount = firstTeam.members.length, secondCount = secondTeam.members.length;
    const challenge = calculateChallenge({
      damageBase,
      firstTeam, secondTeam,
      defense: { challengeBreakCoefficient: bossDamageReduction },
      uniqueClassCodes: catalog.uniqueClassCodes,
      actionSpeedCap: catalog.parameters.actionSpeedCap,
    }, calculateRoute);
    displayResults(results, [challenge.firstTeam, challenge.secondTeam, challenge.sharedArena], [firstCount, secondCount, firstCount + secondCount], bossDamageReduction);
  } catch (error) {
    captureDisclosures();
    cards = [];
    results.innerHTML = '<p class="validation-note" role="status">' + escapeHtml(error instanceof Error ? error.message : '無法計算隊伍結果。') + '</p>';
  }
}

async function start(): Promise<void> {
  catalog = await loadCoreCatalog(new URL("data/", document.baseURI));
  migrateStoredBossDefense();
  initializeTeamSettings();
  restoreDisclosures();
  mountSimulator();
  window.addEventListener('pagehide', persistDisclosures);
}

start().catch((error: unknown) => {
  console.error("Unable to start Buff simulator", error);
  app.innerHTML = `<section class="error-card"><h1>無法載入試算資料</h1><p>${escapeHtml(error instanceof Error ? error.message : String(error))}</p></section>`;
});

