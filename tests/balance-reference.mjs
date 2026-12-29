// Fixed examples, expected damage, rankings and DOM snapshots need reproducible inputs.
// The live data tests import the current catalog directly. Never load this file in the app.
import { readFile } from 'node:fs/promises';
import { GAME_DATA_FILES } from '../dist/frontend/data.js';
import { publicGameData } from '../scripts/public-game-data.mjs';
import { buildConvertedStats } from '../scripts/class-data.mjs';
import balance from './fixtures/balance-v6.03.09.json' with { type: 'json' };
import passives from './fixtures/class-damage-passives-v6.03.09.json' with { type: 'json' };

const reference = { ...balance, 'class-damage-passives.json': passives };
const historicalClasses = { classCombatEffects: 'class-combat-effects.json', classDamagePassives: 'class-damage-passives.json' };
export async function readReferenceJson(path) {
  if (Object.values(historicalClasses).includes(path)) return referenceDocument(path);
  return referenceDocument(path, JSON.parse(await readFile(new URL('../data/' + path, import.meta.url), 'utf8')));
}

export function referenceDocument(path, current) {
  const key = path.replace(/^data\//, '');
  if (path === 'dist/data/game-data.json') return referenceGameData(current);
  if (key === 'classes.json') {
    const classes = current.classes.filter(row => Object.hasOwn(passives.critDamagePctByClass, row.id));
    return { ...current, classes: classes.map(row => ({ ...row, name: row.id })),
      convertedSkillStats: buildConvertedStats(balance['buff/class-effects.json'].classes) };
  }
  if (!Object.hasOwn(reference, key)) return current;
  const snapshot = structuredClone(reference[key]);
  // Arrays are complete historical lists. Object spread would turn them into numeric keys.
  if (Array.isArray(snapshot)) return snapshot;
  return { ...current, ...snapshot };
}

export function referenceGameData(current) {
  const data = structuredClone(current);
  for (const [key, path] of Object.entries({ ...GAME_DATA_FILES, ...historicalClasses })) {
    if (key === 'classes' || Object.hasOwn(reference, path)) data[key] = publicGameData(referenceDocument(path, data[key]));
  }
  for (const path of Object.keys(data.catalogs)) {
    if (Object.hasOwn(reference, path)) data.catalogs[path] = publicGameData(reference[path]);
  }
  return data;
}

// Pair historical effects and skills with the roster from the same snapshot.
const buffClassIds = new Set(balance['buff/class-effects.json'].classes.map(row => row.classId));
export function referenceBuff(file, current) {
  const name = file.split('/').at(-1).split('.')[0];
  if (name === 'classes') return current.filter(row => buffClassIds.has(row.id));
  return referenceDocument('buff/' + name + '.json', current);
}
