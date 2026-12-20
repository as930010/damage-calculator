import { parseClassCombatEffects } from '../calculation/class-effects.ts';
import { parseCoreCatalog, parseSkillReferenceCatalog } from '../features/buff-simulator/frontend/data-loader.ts';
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
  const text = await readFile(path, 'utf8');
  try { return JSON.parse(text); }
  catch (error) {
    const file = relative(root, path).replaceAll('\\', '/');
    throw new Error(file + ' 無法解析 JSON，請檢查引號、逗號與括號。' + error.message);
  }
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
const documents = new Map();
for (const path of files) {
  const name = relative(root, path).replaceAll("\\", "/");
  try {
    documents.set(name, await readDocument(path));
  } catch (error) {
    errors.push(error.message);
  }
}

const requiredFields = {
  "data/accessory-special-effects.json": ["schemaVersion", "groups"],
  "data/armor-appraisals.json": ["schemaVersion", "options", "slots"],
  "data/atma-effects.json": ["schemaVersion", "activeWhenPieceCountEquals", "rules"],
  "data/attack-parameters.json": ["schemaVersion", "classes", "weaponEnhancementFactors"],
  "data/attributes.json": ["schemaVersion", "attributes"],
  "data/chip-slots.json": ["schemaVersion", "slots"],
  "data/circuit-board-rules.json": ["schemaVersion", "statKeyByAttributeName", "inputs"],
  "data/class-combat-effects.json": ["schemaVersion", "methods", "classes"],
  "data/class-damage-passives.json": ["schemaVersion", "critDamagePctByClass", "bossDamagePctByClass", "multiplicativeCritDamagePctByClass"],
  "data/classes.json": ["schemaVersion", "classes"],
  "data/color-set-effects.json": ["schemaVersion", "settingKey", "options"],
  "data/combat-rate-source-rules.json": ["schemaVersion", "sources"],
  "data/equipment-layout.json": ["schemaVersion", "groups", "slots"],
  "data/equipment/accessories.json": ["schemaVersion", "items"],
  "data/equipment/chips.json": ["schemaVersion", "chips"],
  "data/equipment/left-ice.json": ["schemaVersion", "items"],
  "data/equipment/magic-stones.json": ["schemaVersion", "items"],
  "data/equipment/one-piece-costumes.json": ["schemaVersion", "items"],
  "data/equipment/right-ice-set-effects.json": ["schemaVersion", "selectionFields", "maxSelectedSets", "effects", "series"],
  "data/equipment/right-ice.json": ["schemaVersion", "items"],
  "data/giant-magic-stones.json": ["schemaVersion", "settingKeys", "options"],
  "data/innerwear-rules.json": ["schemaVersion", "baseLevel", "slots", "enhancementStats", "forgingAttack", "forgingBonuses"],
  "data/nephron-armor-rules.json": ["schemaVersion", "dataUpdatedAt", "transformations", "magazines", "levelLabels", "fields"],
  "data/master-beast-effects.json": ["schemaVersion", "armorSpiritStoneSetEffect", "spiritStoneColorSelector", "options", "customAttributeOptions"],
  "data/other-effect-options.json": ["schemaVersion", "consumables", "environments", "titles", "guildFountain", "binaryEffects", "peakOptions"],
  "data/parameters.json": ["schemaVersion", "characterBase", "fixedEffects", "optionalEffects", "conditionalEffects"],
  "data/pet-effects.json": ["schemaVersion", "options"],
  "data/raid-set-effects.json": ["schemaVersion", "sets"],
  "data/resonance-effects.json": ["schemaVersion", "effects"],
  "data/simulator-equipment-mapping.json": ["schemaVersion", "selections", "magicStoneSelections"],
  "data/simulator-input-options.json": ["schemaVersion", "catalogs", "inputs"],
  "data/slots.json": ["schemaVersion", "slots"],
  "data/spirit-record-effects.json": ["schemaVersion", "classSelectors", "defaultMaxedStats", "branchBonuses", "traits"],
  "data/weapon-appraisals.json": ["schemaVersion", "groups"],
  "data/weapon-grade-options.json": ["schemaVersion", "settingKey", "options", "colorGroups"],
  "data/weapon-growth.json": ["schemaVersion", "settingKey", "levels"],
  "data/weapon-transformations.json": ["schemaVersion", "rules", "slots"],
  "data/examples/public-example-2026-09-28.json": ["schemaVersion", "Job", "values", "lowerwearAlternativeEnabled"],
};

for (const [name, fields] of Object.entries(requiredFields)) {
  const document = documents.get(name);
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    errors.push(`${name}: 根節點必須是 JSON 物件。`);
    continue;
  }
  for (const field of fields) {
    if (!(field in document) || document[field] === null) errors.push(`${name}: 缺少必要欄位 ${field}。`);
  }
  const schemaVersion2Files = new Set([
    "data/accessory-special-effects.json", "data/armor-appraisals.json", "data/atma-effects.json",
    "data/attack-parameters.json", "data/attributes.json", "data/circuit-board-rules.json",
    "data/class-combat-effects.json", "data/class-damage-passives.json", "data/classes.json",
    "data/color-set-effects.json", "data/combat-rate-source-rules.json", "data/equipment/chips.json",
    "data/equipment/right-ice-set-effects.json", "data/giant-magic-stones.json", "data/innerwear-rules.json",
    "data/master-beast-effects.json", "data/nephron-armor-rules.json", "data/other-effect-options.json",
    "data/parameters.json", "data/resonance-effects.json", "data/simulator-equipment-mapping.json",
    "data/pet-effects.json", "data/raid-set-effects.json", "data/simulator-input-options.json",
    "data/slots.json", "data/spirit-record-effects.json", "data/weapon-appraisals.json",
    "data/weapon-grade-options.json", "data/weapon-growth.json", "data/weapon-transformations.json",
  ]);
  const supportedSchemaVersion = schemaVersion2Files.has(name) ? 2 : 1;
  if (name.startsWith("data/") && !name.startsWith("data/examples/") && document.schemaVersion !== supportedSchemaVersion) {
    errors.push(`${name}: 不支援的資料結構版本 ${document.schemaVersion}，預期版本 ${supportedSchemaVersion}。`);
  }
  if (typeof document.dataUpdatedAt === "string" && !/^\d{4}-\d{2}-\d{2}$/.test(document.dataUpdatedAt)) {
    errors.push(`${name}: dataUpdatedAt 必須使用 YYYY-MM-DD 格式。`);
  }
}

const attributes = documents.get("data/attributes.json")?.attributes;
const attributeKeys = new Set(Array.isArray(attributes) ? attributes.map((attribute) => attribute.key) : []);
if (!attributes || attributeKeys.size !== attributes.length) errors.push("data/attributes.json: 屬性清單缺少 key 或有重複 key。");

function validateStats(value, path) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((child, index) => validateStats(child, `${path}[${index}]`));
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === "stats" || key === "defaultMaxedStats") {
      const label = path + (value.id || value.sourceId ? ' (' + (value.id ?? value.sourceId) + ')' : '') + '.' + key;
      if (!child || typeof child !== 'object' || Array.isArray(child)) {
        invalidValue(label, child, '屬性名稱與數字組成的物件');
        continue;
      }
      for (const [statKey, amount] of Object.entries(child)) {
        const resonanceCooldown = value.id === 'resonance-cooldown-reduction' && statKey === 'cooldownReductionPct'
          && path.startsWith('data/resonance-effects.json.effects[');
        if (!attributeKeys.has(statKey) && !resonanceCooldown && !(key === 'defaultMaxedStats' && statKey === 'cooldownReductionPct')) errors.push(label + ' 未定義屬性 ' + statKey + '。');
        if (typeof amount !== "number" || !Number.isFinite(amount)) invalidValue(label + '.' + statKey, amount);
      }
    } else validateStats(child, `${path}.${key}`);
  }
}

for (const [name, document] of documents) {
  validateStats(document, name);
  if (!document || typeof document !== "object") continue;
  const visitArrays = (value, path) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      const itemsWithIds = value.filter((item) => item && typeof item === "object" && "id" in item);
      if (itemsWithIds.length === value.length && value.length) {
        const ids = new Set();
        for (const [index, item] of value.entries()) {
          if (typeof item.id !== "string" || !item.id.trim()) errors.push(`${path}[${index}]: 缺少有效 id。`);
          else if (ids.has(item.id)) errors.push(`${path}: id 重複 ${item.id}。`);
          else ids.add(item.id);
        }
      }
      value.forEach((child, index) => visitArrays(child, `${path}[${index}]`));
      return;
    }
    for (const [key, child] of Object.entries(value)) visitArrays(child, `${path}.${key}`);
  };
  visitArrays(document, name);
}

const classes = documents.get("data/classes.json")?.classes;
const classIds = new Set(Array.isArray(classes) ? classes.map((entry) => entry.id) : []);
if (!Array.isArray(classes) || classIds.size !== classes.length) errors.push("data/classes.json: 職業清單缺少 id 或有重複 id。");

for (const classId of classIds) {
  for (const file of ["data/attack-parameters.json", "data/class-combat-effects.json", "data/class-damage-passives.json"]) {
    const document = documents.get(file);
    const section = file === "data/attack-parameters.json" ? document?.classes
      : file === "data/class-combat-effects.json" ? document?.classes
        : document?.critDamagePctByClass;
    if (!section || !(classId in section)) errors.push(`${file}: 缺少職業 ${classId} 的資料。`);
  }
}

// Class selection and branch eligibility must describe the same complete roster.
const spirit = documents.get('data/spirit-record-effects.json');
const spiritClasses = spirit?.classSelectors?.classes;
if (Array.isArray(spiritClasses) && Array.isArray(spirit?.branchBonuses)) {
  const codes = spiritClasses.map(entry => entry.classCode);
  if (new Set(codes).size !== codes.length || codes.length !== classIds.size || codes.some(code => !classIds.has(code))) errors.push('賦靈錄職業選項必須完整且不重複地涵蓋所有職業。');
  const branches = spirit.branchBonuses.map(bonus => bonus.name);
  if (new Set(branches).size !== branches.length || spiritClasses.some(entry => !branches.includes(entry.branch))) errors.push('賦靈錄支線名稱重複或職業支線未定義。');
  for (const bonus of spirit.branchBonuses) {
    const expected = spiritClasses.filter(entry => entry.branch === bonus.name).map(entry => entry.classCode);
    const actual = bonus.eligibleClasses;
    if (!Array.isArray(actual) || new Set(actual).size !== actual.length || actual.length !== expected.length || expected.some(code => !actual.includes(code))) errors.push('賦靈錄加成 ' + bonus.name + ' 的適用職業與職業選項支線不一致。');
  }
}

const combatFile = 'data/class-combat-effects.json';
const combat = documents.get(combatFile);
if (combat) {
  try { parseClassCombatEffects(combat); }
  catch (error) {
    const field = error.message.split(' ')[0];
    const keys = field.replace(/\[(\d+)\]/g, '.$1').split('.');
    const value = keys.reduce((obj, key) => obj?.[key], combat);
    if (field.endsWith('.valuePct')) invalidValue(combatFile + ' ' + field, value);
    else errors.push(combatFile + ' 請檢查職業、效果 ID 與計算方式。' + error.message);
  }
  for (const id of Object.keys(combat.classes ?? {})) {
    if (!classIds.has(id)) errors.push(combatFile + ' 包含未知職業 ' + id + '。');
  }
}

const classDamagePassives = documents.get("data/class-damage-passives.json");
if (classDamagePassives) {
  for (const field of ["critDamagePctByClass", "bossDamagePctByClass"]) {
    const section = classDamagePassives[field];
    if (!section || typeof section !== "object" || Array.isArray(section)) {
      errors.push("data/class-damage-passives.json: " + field + " 必須是物件。");
      continue;
    }
    for (const classId of classIds) if (!(classId in section)) errors.push("data/class-damage-passives.json: " + field + " 缺少職業 " + classId + "。");
    for (const [classId, value] of Object.entries(section)) {
      if (!classIds.has(classId)) errors.push("data/class-damage-passives.json: " + field + " 包含未知職業 " + classId + "。");
      if (typeof value !== "number" || !Number.isFinite(value)) invalidValue('data/class-damage-passives.json ' + field + '.' + classId, value);
    }
  }
  const multiplicative = classDamagePassives.multiplicativeCritDamagePctByClass;
  if (!multiplicative || typeof multiplicative !== "object" || Array.isArray(multiplicative)) {
    errors.push("data/class-damage-passives.json: multiplicativeCritDamagePctByClass 必須是物件。");
  } else {
    for (const classId of classIds) if (!(classId in multiplicative)) errors.push("data/class-damage-passives.json: multiplicativeCritDamagePctByClass 缺少職業 " + classId + "。");
    for (const [classId, values] of Object.entries(multiplicative)) {
      if (!classIds.has(classId)) errors.push("data/class-damage-passives.json: multiplicativeCritDamagePctByClass 包含未知職業 " + classId + "。");
      if (!Array.isArray(values) || values.some(value => typeof value !== "number" || !Number.isFinite(value))) {
        invalidValue('data/class-damage-passives.json multiplicativeCritDamagePctByClass.' + classId, values, '數字陣列，例如 [10, 15] 或 []');
      }
    }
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

  const hash32 = (value) => {
    let hash = 2166136261;
    for (const byte of new TextEncoder().encode(value)) hash = Math.imul(hash ^ byte, 16777619);
    return hash >>> 0;
  };
  const transferIds = new Map();
  for (const [, document] of documents) for (const item of document?.items ?? []) {
    if (!item?.id) continue;
    const code = hash32(item.id);
    const previous = transferIds.get(code);
    if (previous && previous !== item.id) errors.push(`數字配裝 ID 碰撞：${previous} 與 ${item.id} 都對應 ${code}。`);
    else transferIds.set(code, item.id);
  }
}

const simulatorOptions = documents.get("data/simulator-input-options.json");
if (simulatorOptions) {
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
  for (const effect of iceSets.effects) {
    if (!ids.has(effect.seriesId) || effect.seriesId !== effect.condition?.seriesId
      || effect.requiredPieces.count !== effect.condition.count || effect.requiredPieces.operator !== effect.condition.operator)
      errors.push(`套效 ${effect.id} 的系列或件數條件不一致`);
  }
}

const weaponGrades = documents.get("data/weapon-grade-options.json");
if (weaponGrades) {
  const gradesById = new Map((weaponGrades.options ?? []).map(option => [option.id, option]));
  const groups = weaponGrades.colorGroups ?? [];
  if (groups.length !== 3) errors.push("data/weapon-grade-options.json: 武器魔力石必須有紅、藍、黃三組。");
  const allFields = groups.flatMap(group => group.settingKeys ?? []);
  if (allFields.length !== 27 || new Set(allFields).size !== 27) errors.push("data/weapon-grade-options.json: 三色魔力石必須各有 9 個不重複欄位。");
  for (const grade of gradesById.keys()) {
    const totals = {};
    for (const group of groups) {
      if ((group.settingKeys ?? []).length !== 9) errors.push(`data/weapon-grade-options.json: ${group.name} 必須有 9 格。`);
      const option = group.options?.find(entry => entry.id === group.presetByGrade?.[grade]);
      if (!option) { errors.push(`data/weapon-grade-options.json: ${grade} 缺少 ${group.name} 預設。`); continue; }
      for (const [stat, value] of Object.entries(option.stats ?? {})) totals[stat] = (totals[stat] ?? 0) + value * 9;
    }
    const aggregate = gradesById.get(grade)?.stats ?? {};
    for (const stat of new Set([...Object.keys(totals), ...Object.keys(aggregate)])) {
      const expected = totals[stat], actual = aggregate[stat];
      if (!Number.isFinite(expected) || !Number.isFinite(actual) ||
          Math.abs(expected - actual) > Number.EPSILON * 8 * Math.max(1, Math.abs(expected), Math.abs(actual))) {
        invalidValue('data/weapon-grade-options.json ' + grade + '.stats.' + stat, actual, '與三色預設加總一致的數字（' + expected + '）');
      }
    }
  }
}

// Use the same parser as the Buff runtime; maintenance manifests are not inputs.
try {
  const buffRoot = join(root, 'features', 'buff-simulator', 'data');
  const payloads = Object.fromEntries(await Promise.all(Object.entries({classes:'classes',classEffects:'class-effects',effectTypes:'effect-types',loadoutOptions:'loadout-options',calculationParameters:'calculation-parameters'})
    .map(async ([key,name]) => [key, await readDocument(join(buffRoot, name+'.json'))])));
  for (const role of payloads.classEffects.classes ?? []) {
    const check = (effects, field) => {
      for (const [key, value] of Object.entries(effects ?? {})) {
        const where = 'features/buff-simulator/data/class-effects.json ' + role.code + '.' + field + '.' + key;
        const definition = payloads.effectTypes.find(type => type.key === key);
        if (!definition) errors.push(where + ' 未定義此增益，請核對 effect-types.json 的 key。');
        else if (!Number.isFinite(value)) invalidValue(where, value);
        else if (definition.unit === 'count' && (!Number.isInteger(value) || value < 0)) invalidValue(where, value, '非負整數');
        else if (['defenseBreak', 'shield', 'defenseIgnoreAdditive'].includes(key) && (value < 0 || value > 1)) {
          invalidValue(where, value, '0 至 1 的比例，例如 20% 填 0.2');
        }
      }
    };
    check(role.effects, 'effects');
    check(role.challengeEffects, 'challengeEffects');
    for (const [skill, versions] of Object.entries(role.skillVersions ?? {})) {
      for (const [version, entry] of Object.entries(versions)) check(entry.effects, skill + '.' + version + '.effects');
    }
  }
  const catalog = parseCoreCatalog(payloads);
  const gameParameters = documents.get("data/parameters.json");
  const characterBaseCritPct = gameParameters?.characterBase?.critDamagePct;
  if (payloads.calculationParameters.criticalDamage.characterBasePercent !== characterBaseCritPct
    || gameParameters?.critDamageProductBaselinePctToSubtract !== characterBaseCritPct
    || 100 + gameParameters?.critDamageProductBasePct !== characterBaseCritPct) {
    errors.push("隊伍乘算暴傷基底必須與傷害計算機的普通角色暴傷及扣除基準一致。");
  }
  const skills = parseSkillReferenceCatalog(await readDocument(join(buffRoot, 'skill-reference.json')), catalog.classes);
  for (const role of skills.roles) for (const skill of role.skills) if (skill.icon) {
    if (!/^skill-icons\/[\w-]+\.png$/.test(skill.icon)) throw new Error('Invalid skill icon path');
    await readFile(join(buffRoot, skill.icon));
  }
} catch (error) { errors.push(`Buff 資料檢查失敗：${error.message}`); }

const typescriptPackagePath = require.resolve("typescript/package.json");
const typescriptPackage = JSON.parse(await readFile(typescriptPackagePath, "utf8"));
const typescriptCompiler = resolve(dirname(typescriptPackagePath), typescriptPackage.bin.tsc);
const contracts = spawnSync(process.execPath, [typescriptCompiler, "--ignoreConfig", "--noEmit", "--strict", "--target", "ES2022", "--module", "ESNext", "--moduleResolution", "Bundler", "--resolveJsonModule", "--allowSyntheticDefaultImports", "--allowImportingTsExtensions", "--skipLibCheck", "scripts/data-contracts.ts"], { cwd: root, encoding: "utf8" });
if (contracts.error) errors.push(`TypeScript 資料合約檢查無法執行：${contracts.error.message}`);
else if (contracts.status !== 0) errors.push(`TypeScript 資料合約檢查失敗：\n${contracts.stdout}${contracts.stderr}`);

if (errors.length) {
  console.error(`資料檢查發現 ${errors.length} 個問題：`);
  for (const error of errors) console.error(`- ${error}`);
  process.exitCode = 1;
} else {
  console.log(`Data validation passed: ${documents.size} JSON files, required structures and types, stat keys, class and catalog references, and numeric equipment-code collisions.`);
}
