import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm';
import { JSDOM, VirtualConsole } from 'jsdom';
import { buildBuffClassData } from '../scripts/class-data.mjs';

const buildRoot = new URL('../dist/', import.meta.url);
const sourceRoot = new URL('../', import.meta.url);
const readSource = async path => JSON.parse(await readFile(new URL('data/' + path, sourceRoot), 'utf8'));
const generated = buildBuffClassData(await readSource('classes.json'), await readSource('skill-reference.json'));
export function sourceData(path) {
  const doc = { 'classes.json': generated.classes, 'class-effects.json': generated.classEffects,
    'skill-reference.json': generated.skillReference }[path];
  return doc ? structuredClone(doc) : readSource(path);
}
export const storageKey = 'buff-team-simulator.state.v1';
export const disclosureStorageKey = 'buff-team-simulator.disclosures.v1';

// Instrument only the in-memory test copy. Production modules have no counters.
function countFunction(source, name) {
  const pattern = new RegExp(`(function ${name}\\([^)]*\\)\\s*\\{)`);
  assert.match(source, pattern, `instrumentation must find ${name}`);
  return source.replace(pattern, `$1 globalThis.__calls.${name}++;`);
}

export async function boot({ saved = null, savedDisclosures = null, storageThrows = false, compiled = false, production = false, fetchSkill, fetchCore, mapData = (_, value) => value } = {}) {
  // Run the real source without rebuilding during incremental work; compiled verifies release output.
  const root = production ? new URL('../site-dist/', import.meta.url) : compiled ? buildRoot : sourceRoot;
  const failures = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => failures.push(error.message));
  const html = production ? await readFile(new URL('index.html', root), 'utf8') : '<!doctype html><main id="app"></main>';
  const dom = new JSDOM(html, {
    url: 'https://test.example/buff-simulator/',
    virtualConsole,
  });
  const { window } = dom;
  const calls = Object.fromEntries(['calculateTeam', 'calculateChallenge', 'updateResults',
    'updateSkillReference', 'saveCurrentInputs', 'shell', 'storage', 'resultWrites', 'skillWrites',
    'memberScans', 'resultPatches', 'skillPatches', 'resolveSavedMembers', 'resolveSavedOptions'].map(name => [name, 0]));
  const teamResults = [];
  const requests = [];
  const tick = () => new Promise(resolve => window.setTimeout(resolve, 0));
  const savedValues = new Map(saved === null ? [] : [[storageKey, typeof saved === 'string' ? saved : JSON.stringify(saved)]]);
  if (savedDisclosures !== null) savedValues.set(disclosureStorageKey,
    typeof savedDisclosures === 'string' ? savedDisclosures : JSON.stringify(savedDisclosures));
  Object.defineProperty(window, 'localStorage', { value: {
    getItem: key => savedValues.get(key) ?? null,
    removeItem(key) {
      calls.storage++;
      if (storageThrows) throw new Error('Storage unavailable');
      savedValues.delete(key);
    },
    setItem(key, value) {
      calls.storage++;
      if (storageThrows) throw new Error('Storage unavailable');
      savedValues.set(key, value);
    },
  } });
  Object.defineProperty(window.document, 'baseURI', { value: 'https://test.example/buff-simulator/' });
  const descriptor = Object.getOwnPropertyDescriptor(window.Element.prototype, 'innerHTML');
  Object.defineProperty(window.Element.prototype, 'innerHTML', {
    ...descriptor,
    set(value) {
      if (this.id === 'results') calls.resultWrites++;
      if (this.hasAttribute('data-skill-results')) calls.skillWrites++;
      descriptor.set.call(this, value);
    },
  });
  for (const owner of [window.Document.prototype, window.Element.prototype]) {
    const query = owner.querySelectorAll;
    owner.querySelectorAll = function(selector) {
      if (selector.includes('[data-member]')) calls.memberScans++;
      return query.call(this, selector);
    };
  }
  const context = createContext({ window, document: window.document, URL,
    HTMLInputElement: window.HTMLInputElement, HTMLSelectElement: window.HTMLSelectElement, console: { error: (...args) => failures.push(args) },
    __calls: calls, __teamResults: teamResults,
    fetch: async url => {
      const path = new URL(String(url)).pathname.split('/data/')[1];
      requests.push(path);
      const response = { ok: true, json: async () => mapData(path, root === sourceRoot
        ? await sourceData(path) : JSON.parse(await readFile(new URL(`data/${path}`, root), 'utf8'))) };
      return /^skill-reference[.-]/.test(path) ? (fetchSkill ? fetchSkill(response) : response) : (fetchCore ? fetchCore(path, response, window) : response);
    },
  });
  const modules = new Map();
  async function moduleFor(url) {
    if (modules.has(url.href)) return modules.get(url.href);
    let source = await readFile(url, 'utf8');
    if (url.pathname.endsWith('.json')) {
      const value = JSON.parse(source);
      const module = new SyntheticModule(['default'], function () { this.setExport('default', value); }, { context, identifier: url.href });
      modules.set(url.href, module);
      return module;
    }
    if (!compiled && !production) source = stripTypeScriptTypes(source);
    if (!production && /\/frontend\/main\.(js|ts)$/.test(url.pathname)) {
      for (const name of ['updateResults', 'updateSkillReference', 'saveCurrentInputs', 'shell']) source = countFunction(source, name);
      // Record each complete set of results delivered to the UI, including
      // a reused route. Engine invocations are counted independently below.
      source = source.replace(/(function displayResults\([^)]*\)\s*\{)/, `$1
        if (cards.length) globalThis.__calls.resultPatches++;
        globalThis.__teamResults.push(...JSON.parse(JSON.stringify(teams)));`);
      source = source.replace('start().catch(', 'globalThis.__startup = start().catch(');
      source += '\nexport const __pendingSkills = () => skillReferenceRequest;';
    }
    if (!production && /\/calculation\/engine\.(js|ts)$/.test(url.pathname)) {
      for (const name of ['calculateTeam', 'calculateChallenge']) source = countFunction(source, name);
    }
    if (!production && /\/frontend\/saved-state\.(js|ts)$/.test(url.pathname)) {
      for (const name of ['resolveSavedMembers', 'resolveSavedOptions']) source = countFunction(source, name);
    }
    const module = new SourceTextModule(source, { context, identifier: url.href });
    modules.set(url.href, module);
    return module;
  }
  const manifest = production ? JSON.parse(await readFile(new URL('asset-manifest.json', root), 'utf8')) : null;
  const entry = await moduleFor(new URL(production ? manifest.entry : `frontend/main.${compiled ? 'js' : 'ts'}`, root));
  await entry.link((specifier, parent) => moduleFor(new URL(specifier, parent.identifier)));
  await entry.evaluate();
  await context.__startup;
  if (production) {
    for (let i = 0; i < 100 && !window.document.querySelector('#results'); i++) await tick();
    assert.ok(window.document.querySelector('#results'), 'production core initialization completes');
  }
  assert.deepEqual(failures, [], 'the actual entry must start successfully');
  // jsdom queues the same initial details toggle events that browsers can queue.
  await tick();
  const app = window.document.querySelector('#app');
  // Count actual in-place changes separately from replacing the whole list.
  const skillChanges = new window.MutationObserver(() => {});
  skillChanges.observe(app.querySelector('[data-skill-results]'), { childList: true, subtree: true });
  return {
    window, app, calls, teamResults, requests,
    query: selector => { const node = app.querySelector(selector); assert.ok(node, selector); return node; },
    reset() { for (const key of Object.keys(calls)) calls[key] = 0; teamResults.length = 0; },
    event(node, type = 'input', options = {}) {
      const EventType = type.startsWith('composition') ? window.CompositionEvent : type === 'input' ? window.InputEvent : window.Event;
      skillChanges.takeRecords();
      const writes = calls.skillWrites;
      node.dispatchEvent(new EventType(type, { bubbles: true, ...options }));
      if (skillChanges.takeRecords().length && writes === calls.skillWrites) calls.skillPatches++;
    },
    clickMode(value) { app.querySelector(`[data-mode="${value}"]`).click(); },
    setSkillsOpen(value) {
      const panel = app.querySelector('.skill-reference');
      panel.open = value;
      panel.dispatchEvent(new window.Event('toggle'));
    },
    async settleSkills() {
      if (production) {
        for (let i = 0; i < 100 && app.querySelector('[data-skill-results]')?.getAttribute('aria-busy') === 'true'; i++) await tick();
      } else await entry.namespace.__pendingSkills();
      await tick();
    },
    async openSkills() { this.setSkillsOpen(true); await this.settleSkills(); },
    saved: () => savedValues.has(storageKey) ? JSON.parse(savedValues.get(storageKey)) : null,
    savedDisclosures: () => savedValues.has(disclosureStorageKey) ? JSON.parse(savedValues.get(disclosureStorageKey)) : null,
    close() { skillChanges.disconnect(); dom.window.close(); assert.deepEqual(failures, [], 'no event handler may throw'); },
  };
}

export const fixturesUrl = new URL('./baseline-fixtures.json', import.meta.url);
