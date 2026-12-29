import { parseClassCombatEffects } from '../calculation/class-effects.ts';
import { equipmentTransferCode } from '../frontend/catalog-index.ts';
import { classCodeIssue } from '../frontend/class-code.ts';
import { coreCatalogFiles, effectValueIssue, readCorePayloads, parseCoreCatalog, parseSkillReferenceCatalog } from '../features/buff-simulator/frontend/data-loader.ts';
import { buildBuffClassData } from '../features/buff-simulator/scripts/class-data.mjs';
import { buildConvertedStats, spiritClassCatalog } from './class-data.mjs';
import { parseGameJson } from './game-json.mjs';
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dataRoot = join(root, "data");
const errors = [];
const require = createRequire(import.meta.url);

function invalidValue(path, value, expected = '有限數字，不加引號或百分號') {
  const actual = typeof value === 'number' ? String(value) : JSON.stringify(value) ?? '缺少欄位';
  errors.push(path + ' 目前為 ' + actual.slice(0, 120) + '，請填入' + expected + '。');
}

async function readDocument(path) {
  return parseGameJson(relative(root, path).replaceAll('\\', '/'), await readFile(path, 'utf8'));
}

function failValidation() {
  console.error('資料檢查發現 ' + errors.length + ' 個問題：');
  for (const error of errors) console.error('- ' + error);
  process.exit(1);
}

async function listJsonFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? listJsonFiles(path) : entry.isFile() && entry.name.endsWith(".json") ? [path] : [];
  }));
  return nested.flat();
}

const files = await listJsonFiles(dataRoot);
const documents = new Map(await Promise.all(files.map(async path => {
  const name = relative(root, path).replaceAll("\\", "/");
  try {
    return [name, await readDocument(path)];
  } catch (error) {
    errors.push(error.message);
    return [name, null];
  }
})));

// No meaningful cross-file checks are possible against a missing document.
if (errors.length) failValidation();

// Each file declares its schema version and required fields together.
// The public example carries its own historical version.
const requiredDocuments = {
  "data/accessory-special-effects.json": [2, "groups"],
  "data/armor-appraisals.json": [2, "options", "slots"],
  "data/atma-effects.json": [2, "activeWhenPieceCountEquals", "rules"],
  "data/attack-parameters.json": [2, "weaponEnhancementFactors"],
  "data/attributes.json": [2, "attributes"],
  "data/chip-slots.json": [1, "slots"],
  "data/circuit-board-rules.json": [2, "statKeyByAttributeName", "inputs"],
  "data/classes.json": [2, "methods", "classes"],
  "data/color-set-effects.json": [2, "settingKey", "options"],
  "data/combat-rate-source-rules.json": [2, "sources"],
  "data/equipment-layout.json": [1, "groups", "slots"],
  "data/equipment/accessories.json": [1, "items"],
  "data/equipment/chips.json": [2, "chips"],
  "data/equipment/left-ice.json": [1, "items"],
  "data/equipment/magic-stones.json": [1, "items"],
  "data/equipment/one-piece-costumes.json": [1, "items"],
  "data/equipment/right-ice-set-effects.json": [2, "selectionFields", "maxSelectedSets", "effects", "series"],
  "data/equipment/right-ice.json": [1, "items"],
  "data/giant-magic-stones.json": [2, "settingKeys", "options"],
  "data/innerwear-rules.json": [2, "baseLevel", "slots", "enhancementStats", "forgingAttack", "forgingBonuses"],
  "data/nephron-armor-rules.json": [2, "dataUpdatedAt", "transformations", "magazines", "levelLabels", "fields"],
  "data/master-beast-effects.json": [2, "armorSpiritStoneSetEffect", "spiritStoneColorSelector", "options", "customAttributeOptions"],
  "data/other-effect-options.json": [2, "consumables", "environments", "titles", "guildFountain", "binaryEffects", "peakOptions"],
  "data/parameters.json": [2, "characterBase", "fixedEffects", "optionalEffects", "conditionalEffects"],
  "data/pet-effects.json": [2, "options"],
  "data/raid-set-effects.json": [2, "sets"],
  "data/resonance-effects.json": [2, "effects"],
  "data/simulator-equipment-mapping.json": [2, "selections", "magicStoneSelections"],
  "data/simulator-input-options.json": [2, "catalogs", "inputs"],
  "data/slots.json": [2, "slots"],
  "data/spirit-record-effects.json": [2, "classSelectors", "defaultMaxedStats", "branchBonuses", "traits"],
  "data/weapon-appraisals.json": [2, "groups"],
  "data/weapon-grade-options.json": [2, "settingKey", "options", "colorGroups"],
  "data/weapon-growth.json": [2, "settingKey", "levels"],
  "data/weapon-transformations.json": [2, "rules", "slots"],
  "data/examples/public-example-2026-09-28.json": [null, "Job", "values", "lowerwearAlternativeEnabled"],
};

for (const [name, [version, ...fields]] of Object.entries(requiredDocuments)) {
  const document = documents.get(name);
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    errors.push(`${name} 必須包含一組以大括號包住的資料。`);
    continue;
  }
  for (const field of ["schemaVersion", ...fields]) {
    if (!(field in document) || document[field] === null) errors.push(`${name} 缺少必要欄位 ${field}。`);
  }
  if (version !== null && document.schemaVersion != null && document.schemaVersion !== version) {
    errors.push(`${name} 不支援的資料結構版本 ${document.schemaVersion}，預期版本 ${version}。`);
  }
  if (typeof document.dataUpdatedAt === "string" && !/^\d{4}-\d{2}-\d{2}$/.test(document.dataUpdatedAt)) {
    errors.push(`${name}: dataUpdatedAt 必須使用 YYYY-MM-DD 格式。`);
  }
}

if (errors.length) failValidation();
const attributes = documents.get("data/attributes.json")?.attributes;
const attributeNames = new Map(Array.isArray(attributes) ? attributes.map(a => [a?.key, a?.name]) : []);
if (!attributes || attributeNames.has(undefined) || attributeNames.size !== attributes.length) errors.push("data/attributes.json: 屬性清單缺少 key 或有重複 key。");

// Resolve names only for errors. Keep the actual JSON path for manual edits.
function statLocation(row, path, key) {
  const sets = documents.get('data/equipment/right-ice-set-effects.json');
  const name = row.name || (row.seriesId && sets?.series?.find?.(s => s?.id === row.seriesId)?.name);
  const slot = row.slotId && documents.get('data/simulator-equipment-mapping.json')?.selections?.find?.(s =>
    s?.slotId === row.slotId && path.startsWith('data/' + s.catalogFile + '.'));
  const part = row.slotId === 'left-ice' ? '左冰整套'
    : slot && documents.get('data/equipment-layout.json')?.slots?.find?.(s => s?.selectionField === slot.selectionField)?.label;
  const tier = row.requiredPieces;
  const pieces = tier && (tier.operator === 'exactly' ? '恰好 ' : '至少 ') + tier.count + ' 件';
  const label = [name, pieces || part, attributeNames.get(key)].filter(Boolean).join(' ');
  return (label ? '「' + label + '」' : '') + path + (key ? '.' + key : '');
}

function validateEntries(value, path) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    // Class IDs also reject case-only duplicates in the roster check below.
    const checkIds = path !== 'data/classes.json.classes' && value.length && value.every(item => item && typeof item === "object" && "id" in item);
    const ids = checkIds ? new Set() : null;
    for (const [index, item] of value.entries()) {
      if (ids) {
        if (typeof item.id !== "string" || !item.id.trim()) errors.push(`${path}[${index}]: 缺少有效 id。`);
        else if (ids.has(item.id)) errors.push(`${path}: id 重複 ${item.id}。`);
        else ids.add(item.id);
      }
      validateEntries(item, `${path}[${index}]`);
    }
    return;
  }
  const equipmentRow = /^data\/equipment\/[^/]+\.json\.(items|effects)\[\d+\]$/.test(path);
  for (const [key, child] of Object.entries(value)) {
    if (equipmentRow && attributeNames.has(key)) {
      errors.push(statLocation(value, path, key) + ' 不會生效。請把這項屬性移到同一筆的 stats 裡。');
    }
    if (key === "stats" || key === "defaultMaxedStats") {
      const label = path + (value.id || value.sourceId ? ' (' + (value.id ?? value.sourceId) + ')' : '') + '.' + key;
      if (!child || typeof child !== 'object' || Array.isArray(child)) {
        invalidValue(statLocation(value, label), child, '屬性名稱與數字組成的物件');
        continue;
      }
      for (const [statKey, amount] of Object.entries(child)) {
        const resonanceCooldown = value.id === 'resonance-cooldown-reduction' && statKey === 'cooldownReductionPct'
          && path.startsWith('data/resonance-effects.json.effects[');
        if (statKey === 'cooldownReductionPct' && equipmentRow && path.startsWith('data/equipment/right-ice')) {
          errors.push(statLocation(value, label) + ' 請把冷卻減少 cooldownReductionPct 移到 stats 外面，與 id 同一層。減少 5% 填 5。');
        } else if (!attributeNames.has(statKey) && !resonanceCooldown && !(key === 'defaultMaxedStats' && statKey === 'cooldownReductionPct')) {
          errors.push(statLocation(value, label) + ' 未定義屬性 ' + statKey + '。');
        }
        if (!Number.isFinite(amount)) invalidValue(statLocation(value, label, statKey), amount);
      }
    } else validateEntries(child, `${path}.${key}`);
  }
}

for (const [name, document] of documents) validateEntries(document, name);

const roster = documents.get('data/classes.json');
const spirit = documents.get('data/spirit-record-effects.json');
const branches = spirit?.branchBonuses?.map(bonus => bonus.name) ?? [];
if (!branches.length || new Set(branches).size !== branches.length) errors.push('賦靈錄支線缺少設定或名稱重複。');

if (!Array.isArray(roster?.classes) || !roster.classes.length) {
  errors.push('data/classes.json: 職業清單不可為空。');
} else {
  const seen = new Map();
  const combatProfiles = Object.create(null);
  for (const [index, row] of roster.classes.entries()) {
    const id = row?.id;
    const issue = classCodeIssue(id);
    if (issue) {
      errors.push('data/classes.json 職業清單第 ' + (index + 1) + ' 筆 id ' + (JSON.stringify(id) ?? '未填') + '。' + issue);
      continue;
    }
    const first = seen.get(id.toUpperCase());
    if (first) {
      errors.push('data/classes.json 職業代碼 id 重複 ' + id + '，請核對第 ' + first + ' 筆和第 ' + (index + 1) + ' 筆。大小寫不同也算重複。');
      continue;
    }
    seen.set(id.toUpperCase(), index + 1);
    combatProfiles[id] = row;
    const path = 'data/classes.json ' + id + '.';
    if (!['physical', 'magical'].includes(row.attackType)) invalidValue(path + 'attackType', row.attackType, '"physical"（物理）或 "magical"（魔法）');
    if (typeof row.active !== 'boolean') invalidValue(path + 'active', row.active, 'true（開放選擇）或 false（停用），不用加引號');
    for (const type of ['physical', 'magical']) {
      const value = row.attackCoefficients?.[type];
      if (!Number.isFinite(value)) invalidValue(path + 'attackCoefficients.' + type + (type === 'physical' ? '（物理攻擊係數）' : '（魔法攻擊係數）'), value);
    }
    for (const key of Object.keys(row)) {
      if (!attributeNames.has(key) || key === 'bossDamagePct' || key === 'multiplicativeCritDamagePct') continue;
      const target = { critDamagePct: 'critDamagePassivePct', critRatePct: 'critRate', extremizationPct: 'extremization' }[key];
      errors.push(path + key + ' 是裝備的「' + attributeNames.get(key) + '」欄位，放在職業上不會生效。' +
        (target ? '請核對同一職業的 ' + target + '，只在該欄填寫。' : '請移除這個欄位，再核對職業加成。'));
    }
    for (const key of ['critDamagePassivePct', 'bossDamagePct']) {
      if (!Number.isFinite(row[key])) invalidValue(path + key + (key === 'bossDamagePct' ? '（首領傷害）' : '（致命傷害）'), row[key], '數字，例如 15% 填 15，不用加引號');
    }
    const products = row.multiplicativeCritDamagePct;
    if (!Array.isArray(products) || !products.every(Number.isFinite)) {
      invalidValue(path + 'multiplicativeCritDamagePct（乘算暴傷）', products, '數字清單，例如 [10, 15]，沒有加成時填 []');
    }
    const { branch, traits } = row.spiritRecord ?? {};
    if (!branches.includes(branch)) invalidValue(path + 'spiritRecord.branch', branch, branches.join('、'));
    if (!Array.isArray(traits) || !traits.every(t => typeof t === 'string' && t.trim()) || new Set(traits).size !== traits.length) {
      invalidValue(path + 'spiritRecord.traits', traits, '不重複的特性名稱陣列');
    }
  }
  try {
    parseClassCombatEffects({ schemaVersion: roster.schemaVersion, methods: roster.methods, classes: combatProfiles });
  } catch (error) {
    errors.push('data/classes.json ' + error.message);
  }
}

const mapping = documents.get("data/simulator-equipment-mapping.json");
if (mapping) {
  const selectionFields = new Set();
  const references = [
    ...(mapping.selections ?? []).map((entry) => ({ ...entry, source: "selections" })),
    ...((mapping.magicStoneSelections?.inputGroups ?? []).map((entry) => ({ ...entry, catalogFile: mapping.magicStoneSelections.catalogFile, slotId: mapping.magicStoneSelections.slotId, source: "magicStoneSelections" }))),
  ];
  for (const entry of references) {
    if (selectionFields.has(entry.selectionField)) errors.push(`data/simulator-equipment-mapping.json: 選擇欄位重複 ${entry.selectionField}。`);
    selectionFields.add(entry.selectionField);
    const catalogPath = `data/${entry.catalogFile}`.replaceAll("\\", "/");
    const catalog = documents.get(catalogPath);
    if (!catalog) errors.push(`data/simulator-equipment-mapping.json: 找不到目錄 ${catalogPath}。`);
    else if (!catalog.items?.some((item) => item.slotId === entry.slotId)) errors.push(`data/simulator-equipment-mapping.json: ${catalogPath} 沒有部位 ${entry.slotId} 的項目。`);
  }

  const transferIds = new Map();
  for (const [, document] of documents) for (const item of document?.items ?? []) {
    if (!item?.id) continue;
    const code = equipmentTransferCode(item.id);
    const previous = transferIds.get(code);
    if (previous && previous !== item.id) errors.push(`數字配裝 ID 碰撞：${previous} 與 ${item.id} 都對應 ${code}。`);
    else transferIds.set(code, item.id);
  }
}

const simulatorOptions = documents.get("data/simulator-input-options.json");
if (simulatorOptions) {
  try { spiritClassCatalog(simulatorOptions, spirit); }
  catch (error) { errors.push('data/simulator-input-options.json ' + error.message); }
  const catalogIds = new Set((simulatorOptions.catalogs ?? []).map((catalog) => catalog.id));
  if (catalogIds.size !== (simulatorOptions.catalogs ?? []).length) errors.push("data/simulator-input-options.json: 選項目錄 id 重複。");
  for (const input of simulatorOptions.inputs ?? []) {
    if (!Array.isArray(input.fieldIds) || input.fieldIds.length === 0 || input.fieldIds.some(fieldId => typeof fieldId !== "string" || !fieldId.trim())) {
      errors.push("data/simulator-input-options.json: fieldIds 必須是非空欄位 ID 陣列。");
    }
    if (!catalogIds.has(input.catalogId)) errors.push(`data/simulator-input-options.json: ${input.fieldIds?.join(" ") ?? "(missing fieldIds)"} 引用不存在的選項目錄 ${input.catalogId}。`);
    if (input.inputType !== "list") errors.push(`data/simulator-input-options.json: ${input.fieldIds?.join(" ") ?? "(missing fieldIds)"} 使用不支援的輸入類型 ${input.inputType}。`);
  }
}

const iceSets = documents.get("data/equipment/right-ice-set-effects.json");
if (iceSets) {
  const rightIce = documents.get("data/equipment/right-ice.json");
  for (const [file, entries] of [['right-ice', rightIce?.items], ['right-ice-set-effects', iceSets.effects]]) {
    for (const entry of entries ?? []) {
      const reduction = entry.cooldownReductionPct;
      if (reduction !== undefined && (!Number.isFinite(reduction) || reduction < 0)) {
        invalidValue('data/equipment/' + file + '.json ' + entry.id + '.cooldownReductionPct', reduction, '非負有限數字');
      }
    }
  }
  const ids = new Set();
  for (const {id, name} of iceSets.series ?? []) {
    if (!id || !name || ids.has(id)) errors.push(`右冰系列缺少名稱或 ID 重複：${id}`);
    ids.add(id);
  }
  for (const file of ["data/equipment/left-ice.json", "data/equipment/right-ice.json"]) {
    const memberships = new Set();
    for (const item of documents.get(file)?.items ?? []) {
      if (!item.seriesId) {
        if (!item.name) errors.push(`${file}：${item.id} 缺少正式名稱或系列`);
        continue;
      }
      const membership = JSON.stringify([item.slotId, item.seriesId]);
      if (!ids.has(item.seriesId) || item.active && memberships.has(membership)) errors.push(`${file}：${item.id} 系列或部位關聯無效`);
      if (item.active) memberships.add(membership);
    }
  }
  const activeTiers = new Set();
  for (const effect of iceSets.effects) {
    const { operator, count } = effect.requiredPieces ?? {};
    if (!ids.has(effect.seriesId)) errors.push(`套效 ${effect.id} 的 seriesId 找不到對應系列。`);
    if (!['exactly', 'atLeast'].includes(operator) || !Number.isSafeInteger(count) || count < 1) {
      errors.push(`套效 ${effect.id} 的 requiredPieces 請填 exactly（恰好）或 atLeast（至少）與正整數件數。`);
    }
    if ('condition' in effect) errors.push(`套效 ${effect.id} 只需填 seriesId 和 requiredPieces，請移除重複的 condition。`);
    if (!effect.active) continue;
    const tier = JSON.stringify([effect.seriesId, count]);
    if (activeTiers.has(tier)) errors.push(`套效 ${effect.id} 與同系列的另一筆套效重複設定了 ${count} 件。`);
    activeTiers.add(tier);
  }
}

const weaponGrades = documents.get("data/weapon-grade-options.json");
if (weaponGrades) {
  const file = 'data/weapon-grade-options.json';
  const grades = Array.isArray(weaponGrades.options) ? weaponGrades.options : [];
  const groups = Array.isArray(weaponGrades.colorGroups) ? weaponGrades.colorGroups : [];
  if (!grades.length) errors.push(file + ' 請在 options 列出武器魔力石等級。');
  for (const grade of grades) {
    if (grade?.stats !== undefined) errors.push(file + '「' + grade.name + '」不必填總和 stats，請只修改各顏色的魔力石。');
  }
  if (groups.length !== 3 || !['red', 'blue', 'yellow'].every(id => groups.some(group => group?.id === id))) {
    errors.push(file + ' 武器魔力石必須有紅、藍、黃三組。');
  }
  const fields = new Set();
  for (const group of groups) {
    if (!group) continue;
    const label = file + '「' + group.name + '」';
    const slots = Array.isArray(group.settingKeys) ? group.settingKeys : [];
    if (slots.length !== 9) errors.push(label + ' 必須有 9 格。');
    for (const field of slots) {
      if (fields.has(field)) errors.push(label + ' 欄位重複 ' + field + '，請核對每格的代碼。');
      fields.add(field);
    }
    const options = Array.isArray(group.options) ? group.options : [];
    for (const grade of grades) {
      const preset = group.presetByGrade?.[grade?.id];
      if (!preset || !options.some(option => option?.id === preset)) {
        invalidValue(label + ' ' + grade?.name + ' 預設 presetByGrade.' + grade?.id, preset, '同一顏色選項的 id');
      }
    }
    for (const grade of Object.keys(group.presetByGrade ?? {})) {
      if (!grades.some(option => option?.id === grade)) errors.push(label + ' 找不到等級 ' + grade + '，請核對 presetByGrade。');
    }
  }
}

// Use the same parser as the Buff runtime; maintenance manifests are not inputs.
try {
  const buffRoot = join(root, 'features', 'buff-simulator', 'data');
  const { classes, classEffects, skillReference } = buildBuffClassData(
    await readDocument(join(buffRoot, 'classes.json')),
    await readDocument(join(buffRoot, 'skill-reference.json')),
  );
  buildConvertedStats(classEffects.classes);
  const payloads = await readCorePayloads(async name => {
    if (name === coreCatalogFiles.classes) return classes;
    if (name === coreCatalogFiles.classEffects) return classEffects;
    return readDocument(join(buffRoot, name));
  });
  for (const role of classEffects.classes) {
    const check = (effects, field) => {
      for (const [key, value] of Object.entries(effects ?? {})) {
        const definition = payloads.effectTypes.find(type => type.key === key);
        const where = 'features/buff-simulator/data/classes.json ' + role.code
          + (definition ? '（' + definition.label + '）' : '') + ' ' + field + '.' + key;
        if (!definition) errors.push(where + ' 未定義此增益，請核對 effect-types.json 的 key。');
        else if (!Number.isFinite(value)) invalidValue(where, value);
        else switch (effectValueIssue(definition, value)) {
          case 'count': invalidValue(where, value, '非負整數'); break;
          case 'ratio': invalidValue(where, value, '0 至 1 的比例，例如 20% 填 0.2'); break;
          case 'negative': invalidValue(where, value, '0 或正數'); break;
        }
      }
    };
    check(role.effects, '一般 effects');
    check(role.challengeEffects, '挑戰 challengeEffects');
    for (const [skill, versions] of Object.entries(role.skillVersions ?? {})) {
      for (const [version, entry] of Object.entries(versions)) {
        const mode = version === 'converted' ? '轉換版 ' : version === 'normal' ? '原版 ' : '';
        check(entry.effects, mode + skill + '.' + version + '.effects');
      }
    }
  }
  if (errors.length) failValidation();
  const catalog = parseCoreCatalog(payloads);
  const gameParameters = documents.get("data/parameters.json");
  const characterBaseCritPct = gameParameters?.characterBase?.critDamagePct;
  if (payloads.calculationParameters.criticalDamage.characterBasePercent !== characterBaseCritPct
    || gameParameters?.critDamageProductBaselinePctToSubtract !== characterBaseCritPct
    || 100 + gameParameters?.critDamageProductBasePct !== characterBaseCritPct) {
    errors.push("隊伍乘算暴傷基底必須與傷害計算機的普通角色暴傷及扣除基準一致。");
  }
  const skills = parseSkillReferenceCatalog(skillReference, catalog.classes);
  // GitHub Pages is case-sensitive, even when the local filesystem is not.
  const icons = new Set((await readdir(join(buffRoot, 'skill-icons'), { withFileTypes: true }))
    .filter(entry => entry.isFile()).map(entry => 'skill-icons/' + entry.name));
  for (const role of skills.roles) for (const skill of role.skills) if (skill.icon) {
    if (!/^skill-icons\/[\w-]+\.png$/.test(skill.icon) || !icons.has(skill.icon)) {
      errors.push(`${role.code}「${skill.name}」找不到有效圖示 ${skill.icon}，請核對檔名、大小寫和 .png 副檔名。`);
    }
  }
} catch (error) {
  errors.push('隊伍增益資料檢查失敗。' + error.message);
  if (error instanceof SyntaxError) failValidation();
}

const typescriptPackagePath = require.resolve("typescript/package.json");
const typescriptPackage = JSON.parse(await readFile(typescriptPackagePath, "utf8"));
const typescriptCompiler = resolve(dirname(typescriptPackagePath), typescriptPackage.bin.tsc);
const contracts = spawnSync(process.execPath, [typescriptCompiler, "--ignoreConfig", "--noEmit", "--strict", "--target", "ES2022", "--module", "ESNext", "--moduleResolution", "Bundler", "--resolveJsonModule", "--allowSyntheticDefaultImports", "--allowImportingTsExtensions", "--skipLibCheck", "scripts/data-contracts.ts"], { cwd: root, encoding: "utf8" });
if (contracts.error) errors.push(`TypeScript 資料合約檢查無法執行：${contracts.error.message}`);
else if (contracts.status !== 0) errors.push(`TypeScript 資料合約檢查失敗：\n${contracts.stdout}${contracts.stderr}`);

if (errors.length) failValidation();
else {
  console.log(`Data validation passed: ${documents.size} JSON files, required structures and types, stat keys, class and catalog references, and numeric equipment-code collisions.`);
}
