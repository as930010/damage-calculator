import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { LoadoutProfiles, profilesKey, parseProfileStore, isProfileDirty, snapshot } from '../dist/frontend/loadout-profiles.js';
import { parseState } from '../dist/frontend/state.js';
import { LoadoutHistory } from '../dist/frontend/history.js';
const original = parseState(await readFile(new URL('../data/examples/public-example-2026-09-28.json', import.meta.url),'utf8'));
const ok = result => { assert.equal(result.ok,true, result.error?.message); return result.value; };
function setup() {
  const map = new Map([['dab-loadout-v1','draft'],['dab-baseline-v1','baseline'],['buff-team-simulator.state.v1','team']]);
  const storage = {getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,value)};
  const manager = new LoadoutProfiles(()=>storage);
  ok(manager.reload());
  return {map,storage,manager};
}
test('initial library is empty and has no startup persistence or legacy migration',()=>{
  const {manager,map}=setup();assert.deepEqual(ok(manager.getStore()),{schemaVersion:1,profiles:[],activeProfileId:null});assert.equal(map.has(profilesKey),false);
  assert.equal(map.get('dab-loadout-v1'),'draft');assert.equal(map.get('dab-baseline-v1'),'baseline');
});
test('complete state and baseline round-trip with independent profiles for multiple jobs',()=>{
  const {manager,storage}=setup();
  for(const Job of ['DaB','TB','LA','DN']){
    const state=structuredClone(original);state.Job=Job;
    state.bossHealthCondition={enabled:true,comparison:'below',lowerwear:'lowerwearB'};
    state.classSkillVersions={'FP.FatalShotConverted':false,'DN.FieldPowerConverted':Job==='DN'};
    state.lowerwearAlternativeEnabled=true;state.petSkillAttackEnabled=false;state.nephronRaidEnabled=true;
    state.nutProtectionPotionEnabled=true;state.masterBeastSpiritStoneColor='綠';
    state.values['Stage.BossDEF']='';
    const profile=ok(manager.createProfile(Job,state,state));
    assert.deepEqual(profile.loadout,state);assert.deepEqual(profile.baseline,state);
    state.values['Stage.BossDEF']='1';assert.equal(ok(manager.getProfile(profile.id)).loadout.values['Stage.BossDEF'],'');
  }
  const restored=new LoadoutProfiles(()=>storage);assert.deepEqual(ok(restored.reload()),ok(manager.getStore()));
  const full=ok(manager.getStore());assert.ok(Object.keys(full.profiles[0].loadout.values).length>100);
  const labels=ok(restored.listProfiles());
  assert.deepEqual(labels, full.profiles.map(({id,name})=>({id,name})));
  labels[0].name='僅修改清單副本';
  assert.deepEqual(ok(restored.getStore()),full);
});
test('相同欄位順序的配置仍逐欄驗證，獨立保留數字文字與空白', () => {
  const { manager, storage } = setup();
  const field = 'Resonance.Adapt.Points';
  const state = { ...original, values: { [field]: '007', 'Stage.Adapt': '' } };
  ok(manager.createProfile('A', state));
  ok(manager.createProfile('B', state));
  const raw = storage.getItem(profilesKey);
  const [first, second] = parseProfileStore(raw).profiles;
  assert.deepEqual(second.loadout.values, state.values);
  second.loadout.values[field] = 9;
  assert.equal(first.loadout.values[field], '007');
  assert.equal(parseProfileStore(raw).profiles[1].loadout.values[field], '007');
  const invalid = JSON.parse(raw);
  invalid.profiles[1].loadout.values[field] = '101';
  assert.throws(() => parseProfileStore(JSON.stringify(invalid)), /無效欄位/);
  invalid.profiles[1].loadout.values = { [field]: '007', unknown: '' };
  assert.throws(() => parseProfileStore(JSON.stringify(invalid)), /無效欄位/);
  assert.equal(storage.getItem(profilesKey), raw);
});

test('交替讀取兩種欄位排列時保留固定順序，錯誤值仍被拒絕且不修改來源', () => {
  const { manager, storage } = setup();
  const field = 'Resonance.Adapt.Points';
  const loadout = { ...original, values: { 'Stage.Adapt': '95', [field]: '007' } };
  const baseline = { ...original, values: { 'Stage.BossDEF': '71.92', 'Stage.Adapt': 95 } };
  for (const name of ['A', 'B', 'C']) ok(manager.createProfile(name, loadout, baseline));
  const raw = storage.getItem(profilesKey);
  const library = JSON.parse(raw);
  library.profiles[1].loadout.values = { ...loadout.values };
  const parsed = parseProfileStore(JSON.stringify(library));
  assert.equal(JSON.stringify(parsed), raw);
  parsed.profiles[1].baseline.values['Stage.Adapt'] = 0;
  assert.equal(parsed.profiles[2].baseline.values['Stage.Adapt'], 95);
  library.profiles[2].loadout.values[field] = '101';
  assert.throws(() => parseProfileStore(JSON.stringify(library)), /無效欄位/);
  assert.equal(storage.getItem(profilesKey), raw);
});

test('大型配置更換欄位時只保留自身欄位、依名稱排序並拒絕未知欄位', () => {
  snapshot(original);
  const values = Object.fromEntries(Object.entries(original.values).reverse());
  delete values['Stage.Adapt'];
  Object.setPrototypeOf(values, { 'Stage.Adapt': 77 });
  Object.defineProperty(values, 'Stage.BossDEF', { enumerable: false, value: 98 });
  const restored = snapshot({ ...original, values });
  assert.deepEqual(Object.keys(restored.values), Object.keys(values).sort((a, b) => a.localeCompare(b)));
  assert.notEqual(restored.values, values);
  const invalid = { ...values, 'unknown.z': 1, 'unknown.a': 2 };
  assert.throws(() => snapshot({ ...original, values: invalid }), /unknown\.a/);
  assert.throws(() => snapshot({ ...original, values: { ...values, 'Stage.Adapt': 95, 'Resonance.Adapt.Points': 101 } }),
    /Resonance\.Adapt\.Points/);
});

test('相鄰配置共用文字時不混用欄位、型別與負零', () => {
  const { manager, storage } = setup();
  const state = values => ({ ...original, values });
  const text = state({ 'Stage.Adapt': '95', 'Stage.BossDEF': '71.92' });
  const numeric = state({ 'Stage.BossDEF': '71.92', 'Stage.Adapt': 95, 'Stage.CritRatePenalty': 0 });
  ok(manager.createProfile('A', text, numeric));
  ok(manager.createProfile('B', text));
  const raw = storage.getItem(profilesKey).replace('"Stage.CritRatePenalty":0', '"Stage.CritRatePenalty":-0');
  const [first, second] = parseProfileStore(raw).profiles;
  assert.deepEqual(first.baseline.values, numeric.values);
  assert.deepEqual(second.loadout.values, text.values);
  first.baseline.values['Stage.BossDEF'] = '';
  second.loadout.values['Stage.Adapt'] = 1;
  assert.deepEqual(first.loadout.values, text.values);
  assert.equal(second.loadout.values['Stage.BossDEF'], '71.92');
});

test('配置設定接受不同欄位順序，拒絕多餘、缺少或會被自動修正的欄位', () => {
  const { manager, map } = setup();
  const state = { ...original,
    classSkillVersions: { 'DN.FieldPowerConverted': true, 'FP.FatalShotConverted': false },
    bossHealthCondition: { lowerwear: 'lowerwearB', comparison: 'below', enabled: true },
  };
  const profile = ok(manager.createProfile('條件', state));
  const raw = map.get(profilesKey);
  const saved = parseProfileStore(raw).profiles[0];
  assert.equal(isProfileDirty(saved, state), false);
  state.bossHealthCondition.enabled = false;
  assert.equal(isProfileDirty(saved, state), true);
  assert.equal(profile.loadout.bossHealthCondition.enabled, true);
  for (const patch of [
    { classSkillVersions: { ...state.classSkillVersions, unknown: true } },
    { classSkillVersions: { 'DN.FieldPowerConverted': 1 } },
    { bossHealthCondition: { comparison: 'below', lowerwear: 'lowerwearA' } },
    { bossHealthCondition: { ...state.bossHealthCondition, comparison: 'invalid' } },
    { bossHealthCondition: [] },
    { transcendenceSkillDamageSharePct: 10.123 },
    { extra: null },
  ]) {
    const invalid = JSON.parse(raw);
    Object.assign(invalid.profiles[0].loadout, patch);
    assert.throws(() => parseProfileStore(JSON.stringify(invalid)), /無效/);
  }
  assert.equal(map.get(profilesKey), raw);
});

test('explicit unrelated choices and blank registered fields survive internal snapshots',async()=>{
  const {manager}=setup();const data=JSON.parse(await readFile(new URL('../dist/data/game-data.json',import.meta.url),'utf8'));
  const state=structuredClone(original);
  for(const armor of data.nephronArmor.fields) for(const field of armor.transformFields){state.values[field.attributeField]='無關傷害';state.values[field.valueField]='';}
  const p=ok(manager.createProfile('空白與無關傷害',state));assert.deepEqual(ok(manager.getProfile(p.id)).loadout,state);
});
test('unchanged profile saves and normalized names preserve timestamps without bypassing conflicts',()=>{
  const {manager,storage,map}=setup();
  const a=ok(manager.createProfile('A',original,original));
  const set=storage.setItem;let writes=0;
  storage.setItem=(key,value)=>{writes++;set(key,value);};
  assert.deepEqual(ok(manager.saveProfile(a.id,original,original)),a);
  const reordered = {...original,values:Object.fromEntries(Object.entries(original.values).reverse())};
  assert.deepEqual(ok(manager.saveProfile(a.id,reordered,reordered)),a);
  assert.deepEqual(ok(manager.renameProfile(a.id,' A ')),a);
  assert.equal(writes,0);
  const changed=ok(manager.saveProfile(a.id,original,null));
  assert.equal(changed.baseline,null);
  assert.deepEqual(ok(manager.saveProfile(a.id,original)),changed);
  assert.equal(writes,1);
  map.delete(profilesKey);
  assert.equal(manager.saveProfile(a.id,original,null).error.code,'conflict');
  assert.equal(manager.renameProfile(a.id,'A').error.code,'conflict');
  assert.equal(writes,1);
});
test('rename validates trimmed Unicode length, duplicates and stable identity',()=>{
  const {manager}=setup();const a=ok(manager.createProfile(' A ',original));const b=ok(manager.createProfile('B',original));
  for(const name of ['字'.repeat(41), 'B']){assert.equal(manager.renameProfile(a.id,name).ok,false);assert.equal(ok(manager.getProfile(a.id)).name,'A');}
  const renamed=ok(manager.renameProfile(a.id,' 🌳'.trim().repeat(40)));
  assert.equal(renamed.id,a.id);assert.deepEqual(renamed.loadout,a.loadout);assert.equal(renamed.createdAt,a.createdAt);assert.deepEqual(ok(manager.getProfile(b.id)),b);
});
test('duplicate copies saved state and baseline with unique bounded names and deep isolation',()=>{
  const {manager}=setup();const a=ok(manager.createProfile('字'.repeat(40),original,original));
  const b=ok(manager.duplicateProfile(a.id)),c=ok(manager.duplicateProfile(a.id));
  assert.notEqual(a.id,b.id);assert.notEqual(b.name,c.name);assert.ok(Array.from(b.name).length<=40);assert.match(c.name,/副本 2/);
  assert.deepEqual(b.loadout,a.loadout);assert.deepEqual(b.baseline,a.baseline);
  const [source,copy] = ok(manager.getStore()).profiles;
  assert.notEqual(source.loadout.values,copy.loadout.values);
  assert.notEqual(source.baseline.values,copy.baseline.values);
  b.loadout.values['Stage.BossDEF']=0;b.baseline.values['Stage.BossDEF']=0;
  ok(manager.saveProfile(b.id,b.loadout,b.baseline));assert.deepEqual(ok(manager.getProfile(a.id)),a);
});
test('save targets one profile, retains metadata and defines explicit baseline removal',()=>{
  const {manager}=setup();const a=ok(manager.createProfile('A',original,original)),b=ok(manager.createProfile('B',original));
  const current=structuredClone(original);current.values['Stage.BossDEF']=0;
  const updated=ok(manager.saveProfile(a.id,current));assert.equal(updated.name,a.name);assert.equal(updated.createdAt,a.createdAt);assert.deepEqual(updated.baseline,original);assert.deepEqual(ok(manager.getProfile(b.id)),b);
  assert.equal(ok(manager.saveProfile(a.id,current,null)).baseline,null);
  updated.loadout.values['Stage.BossDEF']=100;assert.equal(ok(manager.getProfile(a.id)).loadout.values['Stage.BossDEF'],0);
});
test('deleting associated and last profiles clears association and preserves draft and history',()=>{
  const {manager,storage,map}=setup();const history=new LoadoutHistory(original);const changed=structuredClone(original);changed.Job='TB';history.record(changed);
  const a=ok(manager.createProfile('A',original)),b=ok(manager.createProfile('B',original));const saved=ok(manager.getStore());saved.activeProfileId=a.id;storage.setItem(profilesKey,JSON.stringify(saved));ok(manager.reload());
  ok(manager.deleteProfile(b.id));ok(manager.deleteProfile(a.id));assert.deepEqual(ok(manager.getStore()),{schemaVersion:1,profiles:[],activeProfileId:null});
  assert.equal(map.get('dab-loadout-v1'),'draft');assert.equal(map.get('dab-baseline-v1'),'baseline');assert.equal(map.get('buff-team-simulator.state.v1'),'team');assert.deepEqual(history.undo(),original);assert.deepEqual(history.redo(),changed);
  assert.equal(manager.deleteProfile('missing').error.code,'not-found');assert.equal(manager.getProfile('missing').error.code,'not-found');
});
test('picker text matches saved numbers without losing the original types, blanks or baseline',()=>{
  const {manager}=setup();
  const withDefense = value => ({...original,values:{...original.values,'Stage.BossDEF':value}});
  const profile = ok(manager.createProfile('A',withDefense(0),withDefense(83.95)));
  assert.equal(isProfileDirty(profile,withDefense('0'),withDefense('83.95')),false);
  assert.equal(isProfileDirty(profile,withDefense(''),withDefense('83.95')),true);
  assert.equal(isProfileDirty(profile,withDefense('0'),withDefense('83.950')),true);
  assert.equal(ok(manager.getProfile(profile.id)).loadout.values['Stage.BossDEF'],0);
  const edited = ok(manager.saveProfile(profile.id,withDefense('0')));
  assert.equal(edited.loadout.values['Stage.BossDEF'],'0');
  assert.equal(edited.baseline.values['Stage.BossDEF'],83.95);
});
test('dirty comparison ignores key order but detects every state property and baseline',()=>{
  const {manager}=setup();const p=ok(manager.createProfile('A',original,original));const reversed=Object.fromEntries(Object.entries(original).reverse());reversed.values=Object.fromEntries(Object.entries(original.values).reverse());assert.equal(isProfileDirty(p,reversed,original),false);
  const other=structuredClone(original);other.values['Stage.BossDEF']=0;assert.equal(isProfileDirty(p,other),true);assert.equal(isProfileDirty(p,original,other),true);assert.equal(isProfileDirty(p,original,null),true);assert.equal(isProfileDirty(p,original),true);
  assert.deepEqual(ok(manager.profileStatus(p.id,reversed,original)),{name:'A',dirty:false});
  assert.deepEqual(ok(manager.profileStatus(p.id,other,original)),{name:'A',dirty:true});
  assert.deepEqual(ok(manager.profileStatus(p.id,original,other)),{name:'A',dirty:true});
  assert.equal(manager.profileStatus('missing',original,null).error.code,'not-found');
  for(const key of ['lowerwearAlternativeEnabled','petSkillAttackEnabled','nephronRaidEnabled','nutProtectionPotionEnabled']){const changed=structuredClone(original);changed[key]=!changed[key];assert.equal(isProfileDirty(p,changed),true);}
});
for(const action of ['createProfile','renameProfile','duplicateProfile','deleteProfile','saveProfile'])test(action+' storage failure preserves previous memory and persisted contents',()=>{
  const {manager,storage,map}=setup();const a=ok(manager.createProfile('A',original));const before=ok(manager.getStore()),raw=map.get(profilesKey);
  storage.setItem=()=>{const error=new Error('Full');error.name='QuotaExceededError';throw error;};
  const args={createProfile:['B',original],renameProfile:[a.id,'B'],duplicateProfile:[a.id],deleteProfile:[a.id],saveProfile:[a.id,original,null]};
  const result=manager[action](...args[action]);assert.equal(result.error.code,'quota-exceeded');assert.deepEqual(ok(manager.getStore()),before);assert.equal(map.get(profilesKey),raw);
});
test('invalid JSON, schema, duplicates and incomplete states are reported without overwriting data',()=>{
  const {manager,map,storage}=setup();const a=ok(manager.createProfile('A',original));const valid=ok(manager.getStore());
  for(const raw of ['{',JSON.stringify({...valid,schemaVersion:2}),JSON.stringify({...valid,profiles:[a,a]}),JSON.stringify({...valid,activeProfileId:'missing'}),JSON.stringify({...valid,profiles:[{...a,loadout:{schemaVersion:3,Job:'TB',values:{}}}]})]){map.set(profilesKey,raw);assert.equal(new LoadoutProfiles(()=>storage).reload().ok,false);assert.equal(map.get(profilesKey),raw);}
  for(const value of [NaN,Infinity,Number.MAX_SAFE_INTEGER+1,null,{},true]){const state=structuredClone(original);state.values['Stage.BossDEF']=value;assert.equal(manager.createProfile('invalid',state).ok,false);}
});
test('unavailable storage and sample read-only manager return explicit errors',()=>{
  const blocked=new LoadoutProfiles(()=>{throw Error('Blocked');});assert.equal(blocked.reload().error.code,'read-failed');assert.equal(blocked.createProfile('A',original).error.code,'not-loaded');
  const {storage,map}=setup();const sample=new LoadoutProfiles(()=>storage,true);ok(sample.reload());assert.equal(sample.createProfile('sample',original).error.code,'read-only');assert.equal(map.has(profilesKey),false);
});
test('stale tabs and writes interleaving with persistence report conflicts without blind retry',()=>{
  const {manager,storage,map}=setup();const second=new LoadoutProfiles(()=>storage);ok(second.reload());ok(manager.createProfile('A',original));assert.equal(second.createProfile('B',original).error.code,'conflict');assert.equal(ok(second.getStore()).profiles.length,0);
  ok(second.reload());ok(second.createProfile('B',original));assert.equal(manager.renameProfile(ok(manager.getStore()).profiles[0].id,'X').error.code,'conflict');
  ok(manager.reload());const before=ok(manager.getStore());const external=JSON.stringify({...before,activeProfileId:before.profiles[0].id});storage.setItem=()=>map.set(profilesKey,external);assert.equal(manager.createProfile('C',original).error.code,'conflict');assert.deepEqual(ok(manager.getStore()),before);
});
