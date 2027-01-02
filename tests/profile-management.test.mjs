import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { ProfileDraft, recoverProfileDraft, draftAssociationKey, draftJournalKey } from '../dist/frontend/profile-draft.js';
import { LoadoutProfiles, profilesKey, exportProfileBackup, parseProfileBackup, snapshot } from '../dist/frontend/loadout-profiles.js';
import { profileFilename } from '../dist/frontend/loadout-profiles-ui.js';
import { LoadoutHistory } from '../dist/frontend/history.js';
import { parseState, parseStateValue } from '../dist/frontend/state.js';
import { uiPage, stateA, enter } from './ui-update-harness.mjs';
// Use the real homepage's current normalization, rather than obsolete fields in the public sample.
const initialPage=await uiPage(stateA,null,{globals:{crypto:webcrypto}});
const original=parseState(initialPage.dom.window.localStorage.getItem('dab-loadout-v1'));
initialPage.close();
const other={...structuredClone(original),Job:'KE'};
const ok=r=>{assert.equal(r.ok,true,r.error?.message);return r.value;};
function fixture() {
 const map=new Map([['dab-loadout-v1',JSON.stringify(original)],['dab-baseline-v1',JSON.stringify(original)]]);
 const storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
 return {map,storage,draft:new ProfileDraft(()=>storage)};
}
function libraryFixture() {
 const f=fixture(),lib=new LoadoutProfiles(()=>f.storage);ok(lib.reload());
 const a=ok(lib.createProfile('角色 A',original,original)),b=ok(lib.createProfile('角色 B',other,null));
 return {...f,lib,a,b};
}
test('first visit migrates existing Boss defenses only once across profiles, draft, baseline and both team modes',()=>{
 const map=new Map();
 const storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
 const loadout={...original,values:{...original.values,'Stage.BossDEF':'83.94'}};
 const baseline={...original,values:{...original.values,'Stage.BossDEF':96.01}};
 const team='buff-team-simulator.state.v1', library='damage-calculator.profiles.v1';
 const before=new Map([
  ['dab-loadout-v1',JSON.stringify(loadout)],['dab-baseline-v1',JSON.stringify(baseline)],
  [library,JSON.stringify({schemaVersion:1,profiles:[{loadout,baseline}]})],
  [team,JSON.stringify({version:1,bossReductions:{single:83.94/100,challenge:0.9601}})]
 ]);
 const setOldValues=()=>before.forEach((raw,key)=>map.set(key,raw));
 setOldValues();
 new ProfileDraft(()=>storage);
 const read=key=>JSON.parse(map.get(key));
 const [profile]=read(library).profiles;
 for(const state of [read('dab-loadout-v1'),profile.loadout]) assert.equal(state.values['Stage.BossDEF'],'83.91');
 for(const state of [read('dab-baseline-v1'),profile.baseline]) assert.equal(state.values['Stage.BossDEF'],95.86);
 assert.deepEqual(read(team).bossReductions,{single:0.8391,challenge:0.9586});
 setOldValues();
 new ProfileDraft(()=>storage);
 before.forEach((raw,key)=>assert.equal(map.get(key),raw));
});
test('a concurrent change during snapshot validation cannot become the new write baseline',()=>{
 const {map,draft}=fixture();
 const newer=JSON.stringify({...original,Job:'FB'});
 const candidate={...other,get values(){
  // Simulate the other tab writing between the start of save and the journal.
  map.set('dab-loadout-v1',newer);
  return other.values;
 }};
 const before=new Map(map);
 assert.equal(draft.loadoutRaw,before.get('dab-loadout-v1'));
 assert.equal(draft.baselineRaw,before.get('dab-baseline-v1'));
 assert.equal(draft.write(candidate,null,'B'),false);
 assert.match(draft.error,/其他分頁/);
 assert.deepEqual(map,before.set('dab-loadout-v1',newer));
 assert.equal(draft.conflicted,true);
});
test('讀取草稿可正規化，嚴格存檔保留文字及空白，兩者都不修改來源',()=>{
 const key='Resonance.Adapt.Points';
 const input={...original,values:{[key]:'007','Resonance.BossDMG.Points':''}};
 const saved=snapshot(input);
 assert.deepEqual(saved.values,input.values);
 assert.notEqual(saved.values,input.values);
 const parsed=parseStateValue(input);
 assert.deepEqual(parsed.values,{[key]:7});
 assert.deepEqual(parseState(JSON.stringify(input)),parsed);
 assert.equal(input.values[key],'007');
 for(const [field,value] of [[key,101],[key,'2.5'],['unknown',''],['Stage.Adapt',Number.MAX_SAFE_INTEGER+1]]){
  assert.throws(()=>snapshot({...input,values:{[field]:value}}),/無效欄位/);
 }
 const bad={...input,values:JSON.parse('{"__proto__":"bad","Resonance.Adapt.Points":101,"Stage.Adapt":10}')};
 assert.deepEqual(parseState(JSON.stringify(bad)).values,{'Stage.Adapt':10});
 const previous={...input,values:{'MasterBeast.Head.CustomAttribute':'所有技能冷卻','MasterBeast.Head.CustomValue':'6.5'}};
 assert.throws(()=>snapshot(previous),/CustomValue/);
 assert.deepEqual(snapshot(previous,{readPreviousHeadCooldown:true}).values,{'MasterBeast.Head.CustomAttribute':'所有技能冷卻'});
 assert.equal(previous.values['MasterBeast.Head.CustomValue'],'6.5');
});
test('草稿等量替換欄位仍會重新排序並驗證，只寫入有變動的儲存項目',()=>{
 const {storage,draft}=fixture();
 const input={...original,values:{'Stage.CritRatePenalty':12,'Stage.BossDEF':'83.91'}};
 assert.equal(draft.write(input,null,'A'),true);
 const writes=[],set=storage.setItem,remove=storage.removeItem;
 storage.setItem=(key,value)=>{writes.push(key);set(key,value);};
 storage.removeItem=key=>{writes.push(key);remove(key);};
 delete input.values['Stage.CritRatePenalty'];
 input.values['Stage.Adapt']=90;
 assert.equal(draft.write(input,null,'A'),true);
 assert.deepEqual(writes,[draftJournalKey,'dab-loadout-v1',draftJournalKey]);
 const saved=JSON.parse(draft.loadoutRaw);
 assert.deepEqual(saved.values,input.values);
 assert.deepEqual(Object.keys(saved.values),['Stage.Adapt','Stage.BossDEF']);
 input.values['Stage.Adapt']=NaN;
 assert.equal(draft.write(input,null,'A'),false);
 assert.deepEqual(JSON.parse(draft.loadoutRaw),saved);
 assert.equal(writes.length,3);
});
test('draft association survives reopening without loading saved profile over unsaved edits',()=>{
 const {storage,map,draft}=fixture();assert.equal(draft.write(other,null,'A'),true);
 const again=new ProfileDraft(()=>storage);assert.equal(again.profileId,'A');assert.equal(JSON.parse(map.get('dab-loadout-v1')).Job,'KE');assert.equal(map.has('dab-baseline-v1'),false);assert.equal(map.has(draftJournalKey),false);
});
for(const key of [draftJournalKey,'dab-loadout-v1','dab-baseline-v1',draftAssociationKey])test('failed write rolls back complete workspace: '+key,()=>{
 const {storage,map,draft}=fixture(),before=new Map(map);let once=true;const set=storage.setItem,remove=storage.removeItem;
 storage.setItem=(k,v)=>{if(k===key&&once){once=false;throw Error('quota');}return set(k,v);};
 storage.removeItem=k=>{if(k===key&&once){once=false;throw Error('quota');}return remove(k);};
 assert.equal(draft.write(other,null,'B'),false);assert.deepEqual(map,before);assert.equal(draft.profileId,null);
});
test('unrecoverable write failure retains journal and blocks more writes until recovery',()=>{
 const {map,storage,draft}=fixture();const set=storage.setItem;let fail=false;
 storage.setItem=(k,v)=>{if(k===draftAssociationKey)fail=true;if(fail)throw Error('blocked');return set(k,v);};
 assert.equal(draft.write(other,other,'B'),false);assert.equal(map.has(draftJournalKey),true);
 storage.setItem=set;assert.match(recoverProfileDraft(storage),/恢復/);assert.equal(JSON.parse(map.get('dab-loadout-v1')).Job,original.Job);
});
test('interrupted switch rolls back; complete switch finishes; newer foreign draft is never overwritten',()=>{
 for(const state of ['partial','complete','foreign']){
  const {map,storage}=fixture();const keys=['dab-loadout-v1','dab-baseline-v1',draftAssociationKey];
  const before=keys.map(k=>storage.getItem(k)),after=[JSON.stringify(other),null,JSON.stringify({schemaVersion:1,profileId:'B'})];
  map.set(draftJournalKey,JSON.stringify({before,after}));map.set(keys[0],after[0]);
  if(state==='complete'){map.delete(keys[1]);map.set(keys[2],after[2]);}
  if(state==='foreign'){map.set(keys[0],JSON.stringify({...other,Job:'TB'}));assert.throws(()=>recoverProfileDraft(storage));assert.equal(JSON.parse(map.get(keys[0])).Job,'TB');}
  else{recoverProfileDraft(storage);assert.deepEqual(keys.map(k=>storage.getItem(k)),state==='partial'?before:after);}
 }
});
test('stale working tab rejects writes and reopens the latest association',()=>{
 const {map,storage,draft}=fixture();const second=new ProfileDraft(()=>storage);assert.equal(second.write(other,null,'B'),true);
 const before=new Map(map);assert.equal(draft.write(original,original,'A'),false);assert.deepEqual(map,before);
 assert.equal(draft.write(original,original,'A'),false);assert.equal(new ProfileDraft(()=>storage).profileId,'B');
});
test('blocked storage and sample mode never clear user data',()=>{
 const blocked=new ProfileDraft(()=>{throw Error('blocked');});assert.equal(blocked.write(original,null),false);
 const {storage,map}=fixture();const before=new Map(map);const sample=new ProfileDraft(()=>storage,true);assert.equal(sample.write(other,null,'sample'),false);assert.deepEqual(map,before);
});
test('backup preserves complete formal loadouts, baselines, IDs and timestamps',()=>{
 const {lib}=libraryFixture(),store=ok(lib.getStore());assert.deepEqual(parseProfileBackup(exportProfileBackup(store)),store);
});
test('merge resolves both ID and Unicode name conflicts; replace is a single validated operation',()=>{
 const {lib,a,b}=libraryFixture(),backup=ok(lib.getStore());const merged=ok(lib.restoreProfiles(backup,'merge'));
 assert.equal(merged.profiles.length,4);assert.equal(new Set(merged.profiles.map(p=>p.id)).size,4);assert.equal(new Set(merged.profiles.map(p=>p.name)).size,4);assert.deepEqual(merged.profiles[2].loadout,a.loadout);
 assert.deepEqual(ok(lib.restoreProfiles(backup,'replace')).profiles,[a,b]);
});
test('匯入配置會隔離來源與共用快照，重複匯入仍檢查最新內容', () => {
  for (const mode of ['merge', 'replace']) {
    const {lib, map} = libraryFixture();
    const source = ok(lib.getStore());
    const state = source.profiles[0].loadout;
    state.classSkillVersions = {'FP.FatalShotConverted':false};
    state.bossHealthCondition = {enabled:true, comparison:'below', lowerwear:'lowerwearB'};
    source.profiles[0].baseline = source.profiles[1].loadout = state;
    const original = structuredClone(source);
    assert.equal(ok(lib.importProfiles(source, mode)), undefined);
    assert.deepEqual(source, original);
    const saved = ok(lib.getStore());
    const [first, second] = saved.profiles.slice(-2);
    assert.notEqual(first.loadout.values, second.loadout.values);
    assert.notEqual(first.loadout.classSkillVersions, first.baseline.classSkillVersions);
    assert.notEqual(first.loadout.bossHealthCondition, second.loadout.bossHealthCondition);
    state.values['Resonance.Adapt.Points'] = '101';
    state.classSkillVersions['FP.FatalShotConverted'] = true;
    state.bossHealthCondition.enabled = false;
    const before = new Map(map);
    assert.equal(lib.importProfiles(source, mode).error.code, 'invalid-data');
    assert.deepEqual(map, before);
    assert.deepEqual(ok(lib.getStore()), saved);
  }
});
for(const raw of ['{','{}','{"format":"wrong","version":1}','x'.repeat(5*1024*1024+1)])test('bad backup is rejected without changing stored library: '+raw.slice(0,15),()=>{
 const {lib,map}=libraryFixture(),before=new Map(map);assert.throws(()=>parseProfileBackup(raw));assert.deepEqual(map,before);
});
test('backup restore failure and cross-tab conflict preserve library and working keys',()=>{
 const {lib,map,storage}=libraryFixture(),store=ok(lib.getStore()),before=new Map(map);storage.setItem=()=>{throw Error('full');};assert.equal(lib.restoreProfiles(store,'replace').ok,false);assert.deepEqual(map,before);
 map.set(profilesKey,JSON.stringify({...store,activeProfileId:store.profiles[0].id}));assert.equal(lib.restoreProfiles(store,'merge').error.code,'conflict');
});
test('history reset isolates characters and baseline switching is not an undo step',()=>{
 const history=new LoadoutHistory(original);history.record({...original,Job:'TB'});history.undo();assert.equal(history.canRedo,true);
 history.reset(other);assert.equal(history.canUndo,false);assert.equal(history.canRedo,false);assert.equal(history.matches(other),true);assert.equal(history.retainedSnapshots,1);
});
const flush=()=>new Promise(r=>setTimeout(r,5));
async function pageFor({linked=true,draftState=original,baseline=original,extra={},sample=false}={}){
 const {lib,a,b}=libraryFixture();const storage={ [profilesKey]:JSON.stringify(ok(lib.getStore())),...(linked?{[draftAssociationKey]:JSON.stringify({schemaVersion:1,profileId:a.id})}:{}),...extra};
 const page=await uiPage(draftState,baseline,{storage,globals:{crypto:webcrypto},...(sample?{url:'https://loadout.test/?sample=public-example-2026-09-28'}:{})});
 return {...page,a,b,doc:page.dom.window.document,storage:page.dom.window.localStorage};
}
async function settle(page){for(let i=0;i<400;i++){await flush();if(page.doc.querySelector('.profile-dialog')||page.doc.querySelector('#profile-manager').getAttribute('aria-busy')!=='true')return;}throw Error('UI did not settle');}
async function click(page,id){page.doc.querySelector('#'+id).click();await settle(page);}
async function choose(page,label){const b=[...page.doc.querySelectorAll('.profile-dialog button')].find(b=>b.textContent===label);assert.ok(b,label);b.click();await settle(page);}
function chips(page) { return [...page.doc.querySelectorAll('[data-profile-id]')]; }
function activeChip(page) { return chips(page).find(chip => chip.getAttribute('aria-pressed') === 'true'); }
async function switchTo(page,id) {
  const chip = chips(page).find(button => button.dataset.profileId === id);
  assert.ok(chip, id);
  chip.click();
  await settle(page);
}
function saved(page){return JSON.parse(page.storage.getItem(profilesKey));}
function working(page){return JSON.parse(page.storage.getItem('dab-loadout-v1'));}
function name(page,value){page.doc.querySelector('#profile-name').value=value;}
function manage(page,id) {
  const toggle = page.doc.querySelector('#profile-manage');
  if (toggle.getAttribute('aria-expanded') === 'false') toggle.click();
  const target = [...page.doc.querySelectorAll('[data-manage-id]')].find(button => button.dataset.manageId === id);
  assert.ok(target, id);
  target.click();
}

test('first-time empty library keeps unnamed legacy draft and creates no formal save',async()=>{
 const p=await pageFor({linked:false,extra:{[profilesKey]:JSON.stringify({schemaVersion:1,profiles:[],activeProfileId:null})}});try{assert.match(p.doc.querySelector('#profile-current').textContent,/未命名/);assert.equal(saved(p).profiles.length,0);assert.equal(working(p).Job,original.Job);}finally{p.close();}
});
test('save as saves the current draft, associates it and leaves the original formal save intact',async()=>{
 const p=await pageFor({draftState:other});try{await click(p,'profile-save-as');name(p,'團本配置');await choose(p,'儲存');assert.equal(saved(p).profiles.length,3);assert.equal(saved(p).profiles[0].loadout.Job,original.Job);assert.equal(saved(p).profiles[2].loadout.Job,'KE');assert.equal(JSON.parse(p.storage.getItem(draftAssociationKey)).profileId,saved(p).profiles[2].id);assert.match(p.doc.querySelector('#profile-current').textContent,/團本配置.*已儲存/);}finally{p.close();}
});
test('rename validates in-place, preserves input and never recalculates or resets history',async()=>{
 const p=await pageFor();try{manage(p,p.a.id);await click(p,'profile-rename');p.runtime.resetCounts();name(p,'角色 B');await choose(p,'確認');assert.ok(p.doc.querySelector('.profile-dialog'));assert.equal(p.doc.querySelector('#profile-name').value,'角色 B');name(p,'我的主力');await choose(p,'確認');assert.equal(saved(p).profiles[0].name,'我的主力');assert.equal(p.runtime.counts.renderResults??0,0);assert.equal(p.doc.querySelector('#undo').disabled,true);}finally{p.close();}
});
test('duplicate uses formal saved snapshot, preserving unsaved canvas and baseline',async()=>{
 const p=await pageFor({draftState:other});try{manage(p,p.a.id);await click(p,'profile-duplicate');assert.equal(saved(p).profiles[2].loadout.Job,original.Job);assert.equal(saved(p).profiles[2].name,'角色 A（副本）');assert.equal(working(p).Job,'KE');assert.match(p.doc.querySelector('#profile-current').textContent,/未儲存/);}finally{p.close();}
});
for(const choice of ['取消','放棄修改並切換','儲存並切換'])test('dirty switching: '+choice,async()=>{
 const changed=structuredClone(original);changed.values['Stage.BossDEF']='50';const p=await pageFor({draftState:changed});try{
  await switchTo(p,p.b.id);assert.ok(p.doc.querySelector('.profile-dialog'));await choose(p,choice);
  assert.equal(working(p).Job,choice==='取消'?original.Job:'KE');assert.equal(saved(p).profiles[0].loadout.values['Stage.BossDEF'],choice==='儲存並切換'?'50':original.values['Stage.BossDEF']);
  if(choice!=='取消'){assert.equal(p.storage.getItem('dab-baseline-v1'),null);assert.equal(p.doc.querySelector('#undo').disabled,true);assert.equal(p.doc.querySelector('#redo').disabled,true);}
 }finally{p.close();}
});
test('baseline-only changes are dirty and independent baselines restore A -> B -> A',async()=>{
 const p=await pageFor({baseline:other});try{assert.match(p.doc.querySelector('#profile-current').textContent,/未儲存/);await switchTo(p,p.b.id);await choose(p,'放棄修改並切換');assert.equal(p.storage.getItem('dab-baseline-v1'),null);await switchTo(p,p.a.id);assert.equal(JSON.parse(p.storage.getItem('dab-baseline-v1')).Job,original.Job);assert.match(p.doc.querySelector('#profile-current').textContent,/已儲存/);}finally{p.close();}
});
test('edits changed back become saved; save and rename do not add history steps',async()=>{
 const p=await pageFor();try{await enter(p,'Boss防禦','50');assert.match(p.doc.querySelector('#profile-current').textContent,/未儲存/);await click(p,'undo');assert.match(p.doc.querySelector('#profile-current').textContent,/已儲存/);const before=p.doc.querySelector('#undo').disabled;await click(p,'profile-save');assert.equal(p.doc.querySelector('#undo').disabled,before);}finally{p.close();}
});
test('save failure stops switching and preserves history, baseline and draft',async()=>{
 const p=await pageFor();try{await enter(p,'Boss防禦','50');const state=p.storage.getItem('dab-loadout-v1'),base=p.storage.getItem('dab-baseline-v1');const prototype=Object.getPrototypeOf(p.storage),set=prototype.setItem;prototype.setItem=function(k,v){if(k===profilesKey)throw Error('quota');return set.call(this,k,v);};
  await switchTo(p,p.b.id);await choose(p,'儲存並切換');assert.equal(p.storage.getItem('dab-loadout-v1'),state);assert.equal(p.storage.getItem('dab-baseline-v1'),base);assert.equal(p.doc.querySelector('#undo').disabled,false);assert.match(p.doc.querySelector('#profile-message').textContent,/無法保存/);
 }finally{p.close();}
});
test('delete active and final profiles keeps current workspace and baseline',async()=>{
 const p=await pageFor();try{const before=p.storage.getItem('dab-loadout-v1'),base=p.storage.getItem('dab-baseline-v1');manage(p,p.a.id);await click(p,'profile-delete');await choose(p,'確認刪除');assert.match(p.doc.querySelector('#profile-current').textContent,/未命名/);assert.equal(p.storage.getItem('dab-loadout-v1'),before);assert.equal(p.storage.getItem('dab-baseline-v1'),base);manage(p,p.b.id);await click(p,'profile-delete');await choose(p,'確認刪除');assert.equal(saved(p).profiles.length,0);}finally{p.close();}
});
test('reopening restores dirty draft and its association; missing profile detaches safely',async()=>{
 const p=await pageFor({draftState:other});try{assert.equal(working(p).Job,'KE');assert.match(p.doc.querySelector('#profile-current').textContent,/角色 A.*未儲存/);}finally{p.close();}
 const missing=await pageFor({draftState:other,extra:{[draftAssociationKey]:JSON.stringify({schemaVersion:1,profileId:'missing'})}});try{assert.equal(working(missing).Job,'KE');assert.match(missing.doc.querySelector('#profile-current').textContent,/未命名/);assert.equal(JSON.parse(missing.storage.getItem(draftAssociationKey)).profileId,null);}finally{missing.close();}
});
test('library cross-tab conflict is shown and target is not partially applied',async()=>{
 const p=await pageFor();try{const store=saved(p);store.profiles=store.profiles.filter(v=>v.id!==p.b.id);p.storage.setItem(profilesKey,JSON.stringify(store));await switchTo(p,p.b.id);assert.equal(working(p).Job,original.Job);assert.match(p.doc.querySelector('#profile-message').textContent,/更新/);}finally{p.close();}
});
test('sample mode disables every profile write control and preserves storage',async()=>{
 const p=await pageFor({sample:true});try{assert.deepEqual([...p.doc.querySelectorAll('#profile-manager button:enabled')].map(b=>b.id),['profile-restore']);assert.equal(saved(p).profiles.length,2);assert.match(p.doc.querySelector('#profile-message').textContent,/範例/);}finally{p.close();}
});

test('numeric picker strings equal existing numeric fields without rewriting stored profile',async()=>{
 const p=await pageFor();try{await enter(p,'關卡適應力','50');await enter(p,'關卡適應力',String(original.values['Stage.Adapt']));assert.match(p.doc.querySelector('#profile-current').textContent,/已儲存/);assert.deepEqual(saved(p).profiles[0].loadout,original);}finally{p.close();}
});

test('restore preview can cancel, merge collision copies, and replace without loading the canvas',async()=>{
 const p=await pageFor();try{
  const before=p.storage.getItem('dab-loadout-v1'),base=p.storage.getItem('dab-baseline-v1');
  const formal=saved(p);
  for(const state of [formal.profiles[0].loadout,formal.profiles[0].baseline]){
    for(const field of ['Accessory.FaceBottom.Appraisal.1','Accessory.FaceBottom.Appraisal.2','Accessory.FaceBottom.Appraisal.3','Accessory.Ring1.Appraisal.1','Accessory.Ring1.Appraisal.2']) state.values[field]='appraisal-neutral';
    state.values['Stage.Adapt']='0';
    state.values['Stage.CritRatePenalty']='';
  }
  const json=exportProfileBackup(formal);const input=p.doc.querySelector('#profile-backup-file');
  async function upload(){Object.defineProperty(input,'files',{configurable:true,value:[{size:json.length,text:async()=>json}]});input.dispatchEvent(new p.dom.window.Event('change'));await settle(p);}
  await upload();assert.ok(p.doc.querySelector('.profile-dialog'),p.doc.querySelector('#profile-message').textContent);assert.match(p.doc.querySelector('.profile-dialog').textContent,/2 筆/);await choose(p,'取消');assert.equal(saved(p).profiles.length,2);
  await upload();await choose(p,'匯入至存檔區');assert.equal(saved(p).profiles.length,4);assert.equal(new Set(saved(p).profiles.map(p=>p.id)).size,4);
  await upload();await choose(p,'完整取代');assert.deepEqual(saved(p).profiles,formal.profiles);assert.equal(p.storage.getItem('dab-loadout-v1'),before);assert.equal(p.storage.getItem('dab-baseline-v1'),base);assert.match(p.doc.querySelector('#profile-current').textContent,/未命名/);
 }finally{p.close();}
});
test('malformed import and invalid current-game target preserve entire workspace and history',async()=>{
 const p=await pageFor();try{
  await enter(p,'關卡適應力','50');const before=p.storage.getItem('dab-loadout-v1'),base=p.storage.getItem('dab-baseline-v1'),store=p.storage.getItem(profilesKey);
  const input=p.doc.querySelector('#profile-backup-file');Object.defineProperty(input,'files',{value:[{size:1,text:async()=>'{'}]});input.dispatchEvent(new p.dom.window.Event('change'));await settle(p);
  assert.equal(p.storage.getItem(profilesKey),store);assert.match(p.doc.querySelector('#profile-message').textContent,/無效|有效/);
  const changed=saved(p);changed.profiles[1].loadout.values['Stage.BossDEF']='corrupted';p.storage.setItem(profilesKey,JSON.stringify(changed));p.dom.window.dispatchEvent(new p.dom.window.StorageEvent('storage',{key:profilesKey}));await switchTo(p,p.b.id);
  assert.match(p.doc.querySelector('#profile-message').textContent,/無效/);assert.equal(p.storage.getItem('dab-loadout-v1'),before);assert.equal(p.storage.getItem('dab-baseline-v1'),base);assert.equal(p.doc.querySelector('#undo').disabled,false);
 }finally{p.close();}
});
test('switch persistence failure preserves active association, working baseline and undo branch',async()=>{
 const p=await pageFor();try{
  await enter(p,'關卡適應力','50');const before=p.storage.getItem('dab-loadout-v1'),base=p.storage.getItem('dab-baseline-v1'),association=p.storage.getItem(draftAssociationKey);
  const proto=Object.getPrototypeOf(p.storage),set=proto.setItem;let once=true;proto.setItem=function(k,v){if(k===draftAssociationKey&&once){once=false;throw Error('quota');}return set.call(this,k,v);};
  await switchTo(p,p.b.id);await choose(p,'放棄修改並切換');assert.equal(p.storage.getItem('dab-loadout-v1'),before);assert.equal(p.storage.getItem('dab-baseline-v1'),base);assert.equal(p.storage.getItem(draftAssociationKey),association);assert.equal(p.doc.querySelector('#undo').disabled,false);assert.match(p.doc.querySelector('#profile-current').textContent,/角色 A/);
 }finally{p.close();}
});
test('cross-tab workspace change blocks autosave and explains how to preserve the local canvas',async()=>{
 const p=await pageFor();try{
  const before=p.storage.getItem(profilesKey);p.storage.setItem('dab-loadout-v1',JSON.stringify(other));p.dom.window.dispatchEvent(new p.dom.window.StorageEvent('storage',{key:'dab-loadout-v1'}));
  await enter(p,'關卡適應力','50');assert.equal(working(p).Job,'KE');assert.match(p.doc.querySelector('#profile-message').textContent,/其他分頁/);
  assert.equal(p.doc.querySelector('#profile-reload,#profile-takeover'),null);assert.match(p.doc.querySelector('#profile-message').textContent,/匯出.*重新整理/);assert.equal(working(p).values['Stage.Adapt'],other.values['Stage.Adapt']);assert.equal(p.storage.getItem(profilesKey),before);
 }finally{p.close();}
});
test('cancelled switch preserves undo/redo, successful switch blocks Ctrl+Z across characters',async()=>{
 const p=await pageFor();try{
  await enter(p,'關卡適應力','50');await switchTo(p,p.b.id);await choose(p,'取消');assert.equal(p.doc.querySelector('#undo').disabled,false);
  await switchTo(p,p.b.id);await choose(p,'放棄修改並切換');p.doc.body.dispatchEvent(new p.dom.window.KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true}));assert.equal(working(p).Job,'KE');assert.equal(p.doc.querySelector('#undo').disabled,true);
 }finally{p.close();}
});
test('same-class loadouts and conditional settings switch without changing global battle environment',async()=>{
 const p=await pageFor();try{
  const store=saved(p);const target=store.profiles[1];target.loadout.Job=original.Job;target.loadout.lowerwearAlternativeEnabled=true;target.loadout.bossHealthCondition={enabled:true,comparison:'below',lowerwear:'lowerwearB'};target.loadout.masterBeastSpiritStoneColor='綠';target.loadout.petSkillAttackEnabled=false;
  p.storage.setItem(profilesKey,JSON.stringify(store));const defense=p.storage.getItem('damage-calculator.battle-defense.v1');p.dom.window.dispatchEvent(new p.dom.window.StorageEvent('storage',{key:profilesKey}));await switchTo(p,p.b.id);
  assert.deepEqual(working(p).bossHealthCondition,target.loadout.bossHealthCondition);assert.equal(working(p).masterBeastSpiritStoneColor,'綠');assert.equal(working(p).petSkillAttackEnabled,false);assert.equal(p.storage.getItem('damage-calculator.battle-defense.v1'),defense);
 }finally{p.close();}
});
test('unrelated deletion leaves active draft, baseline and history intact',async()=>{
 const p=await pageFor();try{await enter(p,'關卡適應力','50');const before=p.storage.getItem('dab-loadout-v1');manage(p,p.b.id);await click(p,'profile-delete');await choose(p,'確認刪除');assert.equal(p.storage.getItem('dab-loadout-v1'),before);assert.equal(p.doc.querySelector('#undo').disabled,false);assert.match(p.doc.querySelector('#profile-current').textContent,/角色 A.*未儲存/);}finally{p.close();}
});

test('dialog cancel returns keyboard focus after the triggering control is re-enabled',async()=>{
 const p=await pageFor();try{manage(p,p.a.id);const trigger=p.doc.querySelector('#profile-rename');trigger.focus();await click(p,'profile-rename');assert.equal(p.doc.activeElement,p.doc.querySelector('#profile-name'));p.doc.querySelector('.profile-dialog').dispatchEvent(new p.dom.window.Event('cancel',{cancelable:true}));await settle(p);assert.equal(trigger.disabled,false);assert.equal(p.doc.activeElement,trigger);}finally{p.close();}
});

for (const count of [0, 1]) test('exported library restores unchanged: ' + count + ' profile(s)', () => {
  const { lib, a, b } = libraryFixture();
  ok(lib.deleteProfile(b.id));
  if (count === 0) ok(lib.deleteProfile(a.id));
  const store = ok(lib.getStore());
  const backup = parseProfileBackup(exportProfileBackup(store));
  const target = libraryFixture();
  assert.deepEqual(ok(target.lib.restoreProfiles(backup, 'replace')).profiles, store.profiles);
});

test('failed full replacement restores the association and keeps working data', () => {
  const { lib, draft, map, storage, a } = libraryFixture();
  assert.equal(draft.write(other, original, a.id), true);
  const before = new Map(map);
  const backup = parseProfileBackup(exportProfileBackup(ok(lib.getStore())));
  const write = storage.setItem;
  storage.setItem = (key, value) => {
    if (key === profilesKey) throw new DOMException('full', 'QuotaExceededError');
    return write(key, value);
  };
  assert.throws(() => draft.replaceLibrary(() => {
    const result = lib.restoreProfiles(backup, 'replace');
    if (!result.ok) throw Error(result.error.message);
  }), /空間不足/);
  assert.deepEqual(map, before);
  assert.equal(draft.profileId, a.id);
  assert.equal(draft.conflicted, false);
});

test('overflowing JSON number cannot turn into an absent baseline during validation', () => {
  const { lib, map } = libraryFixture();
  const before = new Map(map);
  const json = JSON.stringify({format:'damage-calculator-profiles',version:1,library:ok(lib.getStore())}).replace('"baseline":null','"baseline":1e999');
  assert.match(json, /1e999/);
  assert.throws(() => parseProfileBackup(json), /非有限/);
  assert.deepEqual(map, before);
});

import { exportNamedProfile } from '../dist/frontend/loadout-profiles.js';
import { encodeSingle, decodeSingle, parseArchiveJson } from '../dist/frontend/loadout-archive.js';
import { FIELD_ID_TO_CODE } from '../dist/frontend/field-ids.js';

test('unnamed profiles fill the smallest gap without renaming existing or overwriting duplicates', () => {
  const {lib} = libraryFixture();
  const created = ['', '  ', '', ''].map(name => ok(lib.createProfile(name, original)));
  assert.deepEqual(created.map(p => p.name), ['未命名','未命名1','未命名2','未命名3']);
  ok(lib.deleteProfile(created[2].id));
  assert.equal(ok(lib.renameProfile(created[3].id, ' ')).name, '未命名2');
  assert.equal(ok(lib.saveProfile(created[1].id, other)).name, '未命名1');
  assert.equal(lib.createProfile('未命名',original).error.code,'duplicate-name');
});

test('shared archive preserves types, omitted fields, baseline deltas and independent records', () => {
  const {lib} = libraryFixture();
  const store = ok(lib.getStore());
  const a = store.profiles[0];
  a.loadout.values['Stage.Adapt'] = 0;
  a.loadout.values['Stage.CritRatePenalty'] = '5';
  a.loadout.values['Accessory.FaceBottom.Appraisal.1'] = '無關傷害';
  delete a.loadout.values['Accessory.FaceBottom.Appraisal.2'];
  a.baseline = structuredClone(a.loadout);
  a.baseline.values['Stage.Adapt'] = '0';
  a.baseline.values['Stage.CritRatePenalty'] = 5;
  a.baseline.values['Accessory.FaceBottom.Appraisal.2'] = '無關傷害';
  delete a.baseline.values['Accessory.FaceBottom.Appraisal.1'];
  const b = store.profiles[1];
  b.loadout = {...a.loadout, values:Object.fromEntries(Object.entries(a.loadout.values).reverse())};
  b.baseline = null;
  const archive = JSON.parse(exportProfileBackup(store));
  assert.equal(archive.snapshots.length, 2);
  assert.equal(archive.snapshots[1].base, 0);
  ok(lib.restoreProfiles(store, 'replace'));
  const saved = JSON.parse(lib.exportBackup().json);
  assert.deepEqual({...saved, updatedAt:archive.updatedAt}, archive);
  const single = lib.exportBackup(a.id);
  assert.equal(single.name, a.name);
  assert.deepEqual(parseProfileBackup(single.json).profiles, [a]);
  assert.deepEqual(ok(lib.getStore()), store);
  assert.throws(() => lib.exportBackup('missing'), /找不到指定配置/);
  assert.deepEqual(parseProfileBackup(JSON.stringify(archive)), store);
  const restored = parseProfileBackup(JSON.stringify(archive));
  restored.profiles[0].loadout.values['Stage.Adapt'] = 90;
  assert.equal(restored.profiles[1].loadout.values['Stage.Adapt'], 0);
  assert.deepEqual(decodeSingle(JSON.parse(encodeSingle(a.loadout))), a.loadout);
  assert.deepEqual(parseProfileBackup(exportNamedProfile(a)).profiles, [a]);
  delete a.baseline;
  assert.equal(Object.hasOwn(parseProfileBackup(exportNamedProfile(a)).profiles[0], 'baseline'), false);
});

for (const [message, corrupt] of [
  ['container version', a => a.version++],
  ['field mapping version', a => a.fieldMapVersion++],
  ['value encoding version', a => a.valueCodecVersion++],
  ['unknown field ID', a => a.snapshots[0].values['999999'] = 0],
  ['invalid dictionary reference', a => a.snapshots[0].values['1'] = [a.strings.length]],
  ['duplicate dictionary entry', a => a.strings.push(a.strings[0])],
  ['invalid snapshot reference', a => a.profiles[0].loadout = -1],
  ['duplicate profile ID', a => a.profiles[1].id = a.profiles[0].id],
  ['duplicate profile name', a => a.profiles[1].name = a.profiles[0].name],
]) test('reject damaged archive: ' + message, () => {
  const {lib, map} = libraryFixture(), before = new Map(map);
  const archive = JSON.parse(exportProfileBackup(ok(lib.getStore())));
  corrupt(archive);
  assert.throws(() => parseProfileBackup(JSON.stringify(archive)));
  assert.deepEqual(map, before);
});

test('unsafe numbers are rejected before copying or stringifying the input', () => {
  for (const value of ['1e999','-1e999','9007199254740992','NaN','Infinity'])
    assert.throws(() => parseArchiveJson('{"value":'+value+'}'));
  assert.equal(parseArchiveJson('{"value":"0.002"}').value, '0.002');
});

test('匯入前檢查巢狀物件與陣列，保留同名文字內容', () => {
  for (const key of ['__proto__','constructor','prototype']) {
    assert.throws(() => parseArchiveJson('{"nested":[[{"' + key + '":0}]]}'), /欄位名稱/);
    assert.deepEqual(parseArchiveJson(JSON.stringify({names:[key]})), {names:[key]});
  }
  assert.throws(() => parseArchiveJson('{"nested":[{"a":[1e999]}]}'), /非有限/);
  assert.throws(() => parseArchiveJson('{"nested":[9007199254740992]}'), /安全範圍/);
});

test('explicit unrelated appraisals survive legacy decode, restart and a second export; absent fields stay absent', async () => {
  const keys = ['Accessory.FaceBottom.Appraisal.1','Accessory.FaceBottom.Appraisal.2','Accessory.FaceBottom.Appraisal.3','Accessory.Ring1.Appraisal.1','Accessory.Ring1.Appraisal.2'];
  const { gameData } = await import('./loadout-evaluation-harness.mjs');
  const p = await pageFor();
  let reopened;
  try {
    const transfer = await p.runtime.load('frontend/loadout-transfer.ts');
    const json = JSON.parse(transfer.serializeLoadout(original,gameData).json);
    for (const key of keys) json.values[FIELD_ID_TO_CODE[key]] = '無關傷害';
    await p.importJson(JSON.stringify(json));
    reopened = await pageFor({draftState:working(p)});
    const restored = decodeSingle(await reopened.exportJson());
    for (const key of keys) assert.equal(restored.values[key], 'appraisal-neutral');
    assert.doesNotMatch(reopened.doc.querySelector('#transfer-status').textContent,/鑑定選項/);
    delete json.values[FIELD_ID_TO_CODE[keys[0]]];
    json.values[FIELD_ID_TO_CODE[keys[1]]] = '非法鑑定值';
    await p.importJson(JSON.stringify(json));
    assert.equal(Object.hasOwn(working(p).values,keys[0]),false);
    assert.match(p.doc.querySelector('#profile-message').textContent,/已留空/);
  } finally { reopened?.close(); p.close(); }
});

test('import as a new profile preserves existing draft, baseline, history and association', async () => {
  const p = await pageFor();
  try {
    const before = [...['dab-loadout-v1','dab-baseline-v1',draftAssociationKey]].map(k=>p.storage.getItem(k));
    const from = {...p.b, name:'匯入的角色', baseline:original};
    const input=p.doc.querySelector('#profile-backup-file');
    Object.defineProperty(input,'files',{value:[{text:async()=>exportNamedProfile(from)}]});
    input.dispatchEvent(new p.dom.window.Event('change'));
    await settle(p);
    assert.doesNotMatch(p.doc.querySelector('dialog').textContent,/完整取代/);
    await choose(p,'匯入至存檔區');
    const created = saved(p).profiles.at(-1);
    assert.equal(created.name,from.name); assert.notEqual(created.id,from.id);
    assert.deepEqual(created.loadout,from.loadout); assert.deepEqual(created.baseline,from.baseline);
    assert.deepEqual(['dab-loadout-v1','dab-baseline-v1',draftAssociationKey].map(k=>p.storage.getItem(k)),before);
    assert.equal(p.doc.querySelector('#undo').disabled,true);
  } finally {p.close();}
});

test('collapse preserves draft and baseline and reopens according to the saved preference', async () => {
  const p = await pageFor();
  try {
    const panel = p.doc.querySelector('#profile-manager');
    assert.equal(panel.tagName, 'DETAILS');
    assert.equal(panel.querySelector(':scope > summary h2').textContent, '我的角色與配裝');
    const before = [...['dab-loadout-v1','dab-baseline-v1',profilesKey]].map(k => p.storage.getItem(k));
    panel.open = false;
    panel.dispatchEvent(new p.dom.window.Event('toggle'));
    assert.equal(JSON.parse(p.storage.getItem('damage-calculator.disclosures.v1'))['loadout-profiles'],false);
    assert.deepEqual(['dab-loadout-v1','dab-baseline-v1',profilesKey].map(k => p.storage.getItem(k)),before);
    const second = await pageFor({extra:{'damage-calculator.disclosures.v1':p.storage.getItem('damage-calculator.disclosures.v1')}});
    try { assert.equal(second.doc.querySelector('#profile-manager').open,false); }
    finally {second.close();}
  } finally {p.close();}
});

test('failed canvas import preserves the workbook, association and history before repaint', async () => {
  const p = await pageFor();
  try {
    const before = [profilesKey,'dab-loadout-v1','dab-baseline-v1',draftAssociationKey].map(k=>p.storage.getItem(k));
    const json = encodeSingle(other);
    const proto = Object.getPrototypeOf(p.storage), set = proto.setItem;
    proto.setItem = function(k,v) {
      if (k === draftJournalKey) throw new DOMException('full','QuotaExceededError');
      return set.call(this,k,v);
    };
    const input = p.doc.querySelector('#profile-backup-file');
    Object.defineProperty(input,'files',{value:[{text:async()=>json}]});
    input.dispatchEvent(new p.dom.window.Event('change'));
    for (let i=0;i<200&&!p.doc.querySelector('dialog');i++) await flush();
    await choose(p,'套用至當前配裝');
    assert.match(p.doc.querySelector('#profile-message').textContent,/匯入失敗/);
    assert.deepEqual([profilesKey,'dab-loadout-v1','dab-baseline-v1',draftAssociationKey].map(k=>p.storage.getItem(k)),before);
    assert.equal(p.doc.querySelector('#undo').disabled,true);
  } finally {p.close();}
});

test('saving an active character from a stale working tab leaves both saved versions intact', async () => {
  const p = await pageFor();
  try {
    const library = p.storage.getItem(profilesKey);
    const incoming = JSON.stringify(other);
    p.storage.setItem('dab-loadout-v1',incoming);
    await click(p,'profile-save');
    assert.match(p.doc.querySelector('#profile-message').textContent,/其他分頁/);
    assert.equal(p.storage.getItem(profilesKey),library);
    assert.equal(p.storage.getItem('dab-loadout-v1'),incoming);
  } finally {p.close();}
});

test('empty library offers direct save and creates one selected, automatically named chip', async () => {
  const p = await pageFor({linked:false, extra:{[profilesKey]:JSON.stringify({schemaVersion:1,profiles:[],activeProfileId:null})}});
  try {
    assert.equal(chips(p).length, 0);
    assert.match(p.doc.querySelector('.profile-empty').textContent, /尚無/);
    assert.equal(p.doc.querySelector('#profile-manager select'), null);
    await click(p, 'profile-save');
    await choose(p, '儲存');
    assert.deepEqual(chips(p).map(button => button.textContent), ['未命名']);
    assert.equal(activeChip(p).dataset.profileId, saved(p).profiles[0].id);
    assert.equal(p.doc.querySelector('.profile-empty').hidden, true);
  } finally { p.close(); }
});

test('profile manager orders actions, plain saved names and the management accordion', async () => {
  const page = await pageFor();
  try {
    const panel = page.doc.querySelector('#profile-manager');
    const actions = [...panel.querySelectorAll('.profile-actions button:not([hidden])')];
    assert.deepEqual(actions.map(button => button.textContent), ['儲存', '另存為新配置', '匯入配置', '匯出配置']);
    const management = panel.querySelector('#profile-manage');
    assert.equal(management.tagName, 'BUTTON');
    assert.equal(management.textContent, '管理已儲存配置');
    assert.equal(panel.querySelector('h3'), null);
    const firstChip = chips(page)[0];
    const { DOCUMENT_POSITION_FOLLOWING } = page.dom.window.Node;
    assert.ok(actions.at(-1).compareDocumentPosition(firstChip) & DOCUMENT_POSITION_FOLLOWING);
    assert.ok(firstChip.compareDocumentPosition(management) & DOCUMENT_POSITION_FOLLOWING);
    const pressed = activeChip(page);
    assert.equal(pressed.dataset.profileId, page.a.id);
    assert.equal(pressed.getAttribute('aria-pressed'), 'true');
    for (const chip of panel.querySelectorAll('.profile-chip')) {
      assert.equal(chip.children.length, 1);
      assert.ok(chip.firstElementChild.matches('.profile-chip-label'));
      assert.equal(chip.textContent, chip.title);
    }
    const body = panel.querySelector('#profile-management');
    assert.equal(body.previousElementSibling, management);
    assert.equal(body.getAttribute('aria-labelledby'), management.id);
    assert.equal(management.getAttribute('aria-controls'), body.id);
    assert.equal(management.querySelector('.profile-manage-arrow').getAttribute('aria-hidden'), 'true');
    assert.equal(management.getAttribute('aria-expanded'), 'false');
    assert.equal(body.hidden, true);
    assert.equal(body.querySelectorAll('[data-manage-id]').length, 0);
    management.click();
    assert.deepEqual([...body.querySelectorAll('[data-manage-id]')].map(b => b.dataset.manageId),
      chips(page).map(b => b.dataset.profileId));
    assert.equal(management.getAttribute('aria-expanded'), 'true');
    assert.equal(body.hidden, false);
    assert.equal(page.doc.activeElement.dataset.manageId, page.a.id);
    management.click();
    assert.equal(management.getAttribute('aria-expanded'), 'false');
    assert.equal(body.hidden, true);
    assert.equal(body.querySelectorAll('[data-manage-id]').length, 0);
    assert.equal(page.doc.activeElement, management);
  } finally { page.close(); }
});

test('management accordion keeps page-local state and restores focus after Escape', async () => {
  const page = await pageFor();
  try {
    const panel = page.doc.querySelector('#profile-manager');
    const summary = panel.querySelector('summary');
    const header = panel.querySelector('#profile-manage');
    const region = panel.querySelector('#profile-management');
    const keys = [profilesKey, 'dab-loadout-v1', 'dab-baseline-v1', draftAssociationKey];
    const before = keys.map(key => page.storage.getItem(key));

    header.click();
    summary.click();
    assert.equal(panel.open, false);
    assert.equal(header.getAttribute('aria-expanded'), 'true');
    summary.click();
    assert.equal(panel.open, true);
    assert.equal(region.hidden, false);

    const action = region.querySelector('#profile-rename');
    action.focus();
    action.dispatchEvent(new page.dom.window.KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
    assert.equal(region.hidden, true);
    assert.equal(page.doc.activeElement, header);
    assert.deepEqual(keys.map(key => page.storage.getItem(key)), before);

    header.click();
    const reloaded = await pageFor({extra:{
      'damage-calculator.disclosures.v1': page.storage.getItem('damage-calculator.disclosures.v1'),
    }});
    try {
      assert.equal(reloaded.doc.querySelector('#profile-manager').open, true);
      assert.equal(reloaded.doc.querySelector('#profile-management').hidden, true);
    } finally { reloaded.close(); }
  } finally { page.close(); }
});

test('download filenames use local wall time, retain Unicode and sanitize only the filename', () => {
  const am = new Date(2026,11,13,6,36);
  assert.equal(profileFilename('DaB測試',am),'DaB測試 12-13 0636.json');
  assert.equal(profileFilename('  團本 備份.JSON.json. ',am),'團本 備份 12-13 0636.json');
  assert.equal(profileFilename('CON',am),'_CON 12-13 0636.json');
  assert.equal(profileFilename('lpt9.log',am),'_lpt9.log 12-13 0636.json');
  assert.equal(profileFilename('... ',am),'未命名 12-13 0636.json');
  assert.doesNotMatch(profileFilename('../測試\\:*?"<>|\0',am),/[<>:"/\\|?*\x00-\x1f]/);
  assert.ok(Buffer.byteLength(profileFilename('🍀'.repeat(500),am))<=255);
  assert.equal(profileFilename('甲',new Date(2026,11,31,23,59)),'甲 12-31 2359.json');
  assert.equal(profileFilename('甲',new Date(2027,0,1,0,1)),'甲 01-01 0001.json');
  // Local clock at 00:01 in Taipei, regardless of the CI runner's timezone.
  const local = new Date('2026-12-31T16:01Z');
  Object.assign(local,{getMonth:()=>0,getDate:()=>1,getHours:()=>0,getMinutes:()=>1});
  assert.equal(profileFilename('跨年',local),'跨年 01-01 0001.json');
});

test('JSON shortcut exports a chosen save or the canvas without switching or opening management', async () => {
  const page = await pageFor({draftState:other});
  try {
    const names = [];
    page.dom.window.HTMLAnchorElement.prototype.click = function () { names.push(this.download); };
    const before = saved(page);
    const open = async () => {
      await click(page, 'profile-export-json');
      const select = page.doc.querySelector('.profile-dialog select');
      assert.equal(select.value, page.a.id);
      assert.equal(page.doc.activeElement, select);
      return select;
    };
    await open();
    await choose(page, '取消');
    assert.equal(names.length, 0);
    (await open()).value = page.b.id;
    await choose(page, '匯出');
    assert.match(names[0], /^角色 B /);
    (await open()).value = '';
    await choose(page, '匯出');
    assert.match(names[1], /^當前配置 /);
    assert.equal(names.length, 2);
    assert.ok(page.doc.querySelector('#profile-management').hidden);
    assert.equal(activeChip(page).dataset.profileId, page.a.id);
    assert.deepEqual(saved(page), before);
  } finally { page.close(); }
});

async function selectExportSource(page, value) {
  await click(page, 'profile-export-json');
  const source = page.doc.querySelector('dialog select');
  source.value = value;
  source.dispatchEvent(new page.dom.window.Event('change', {bubbles:true}));
}

test('one export entry covers individual saves and the library separately from management', async () => {
  const page = await pageFor();
  try {
    const names = [];
    page.dom.window.HTMLAnchorElement.prototype.click = function () { names.push(this.download); };
    manage(page, page.b.id);
    assert.equal(page.doc.querySelector('#profile-export, #profile-backup'), null);
    await selectExportSource(page, page.b.id);
    assert.ok(page.doc.querySelector('#profile-name').hidden);
    await choose(page, '匯出');
    assert.equal(activeChip(page).dataset.profileId, page.a.id);
    await selectExportSource(page, '全部配置');
    assert.equal(names.length, 1);
    await choose(page, '匯出');
    assert.equal(names.length, 2);
    assert.match(names[0], /^角色 B \d{2}-\d{2} \d{4}\.json$/);
    assert.match(names[1], /^全部配置 \d{2}-\d{2} \d{4}\.json$/);
  } finally { page.close(); }
});

test('whole-library naming protects drafts, cancels without a download and checks for changes at confirmation', async () => {
  const page = await pageFor({draftState:other});
  try {
    const names = [];
    page.dom.window.HTMLAnchorElement.prototype.click = function () { names.push(this.download); };
    manage(page,page.b.id);
    const before = page.storage.getItem(profilesKey);
    for (const choice of ['取消','匯出']) {
      await selectExportSource(page, '全部配置');
      assert.match(page.doc.querySelector('dialog').textContent,/未儲存草稿不包含/);
      assert.equal(page.doc.activeElement.id,'profile-name');
      name(page,'團本備份');
      await choose(page,choice);
      assert.equal(names.length,choice==='取消'?0:1);
      assert.equal(page.storage.getItem(profilesKey),before);
    }
    assert.match(names[0],/^團本備份 \d{2}-\d{2} \d{4}\.json$/);
    await selectExportSource(page, '全部配置');
    const changed=saved(page);
    changed.profiles[0].name='另一分頁';
    page.storage.setItem(profilesKey,JSON.stringify(changed));
    await choose(page,'匯出');
    assert.equal(names.length,1);
    assert.deepEqual(saved(page),changed);
    assert.equal(page.doc.querySelector('#profile-export-draft').hidden,false);
  } finally { page.close(); }
});

test('draft recovery exports the live page after a real conflict without modifying foreign storage', async () => {
  const page = await pageFor();
  try {
    assert.equal(page.doc.querySelector('#profile-export-draft').hidden,true);
    await enter(page,'Boss防禦','50');
    const ours=working(page);
    page.storage.setItem('dab-loadout-v1',JSON.stringify(other));
    page.dom.window.dispatchEvent(new page.dom.window.StorageEvent('storage',{key:'dab-loadout-v1'}));
    await settle(page); // Let initial disclosure preference events finish before comparing storage.
    const before={...page.storage};
    assert.equal(page.doc.querySelector('#profile-export-draft').hidden,false);
    assert.deepEqual(decodeSingle(await page.exportJson()),ours);
    assert.deepEqual({...page.storage},before);
    assert.equal(page.doc.querySelector('#undo').disabled,false);
  } finally { page.close(); }
});

test('a legacy single loadout can be saved separately without inventing a baseline or replacing the draft',async()=>{
  const page=await pageFor();
  try {
    const input=page.doc.querySelector('#profile-backup-file');
    const before=['dab-loadout-v1','dab-baseline-v1',draftAssociationKey].map(k=>page.storage.getItem(k));
    Object.defineProperty(input,'files',{value:[{text:async()=>encodeSingle(other)}]});
    input.dispatchEvent(new page.dom.window.Event('change'));
    await settle(page);
    assert.doesNotMatch(page.doc.querySelector('dialog').textContent,/完整取代/);
    await choose(page,'匯入至存檔區');
    name(page,'同角色實驗');
    await choose(page,'新增');
    const savedCopy=saved(page).profiles.at(-1);
    assert.deepEqual(savedCopy.loadout,other);
    assert.equal(savedCopy.name,'同角色實驗');
    assert.equal(Object.hasOwn(savedCopy,'baseline'),false);
    assert.deepEqual(['dab-loadout-v1','dab-baseline-v1',draftAssociationKey].map(k=>page.storage.getItem(k)),before);
  } finally {page.close();}
});

test('unified import rejects invalid formats and oversized files, cancellation and intervening edits win',async()=>{
  const page=await pageFor();
  try {
    const input=page.doc.querySelector('#profile-backup-file');
    const upload = (text,size=1) => {
      Object.defineProperty(input,'files',{configurable:true,value:[{text,size}]});
      input.dispatchEvent(new page.dom.window.Event('change'));
    };
    await settle(page); // Let initial disclosure preference events finish before comparing storage.
    const before={...page.storage};
    for(const raw of [{format:'unknown'}, {format:'damage-calculator-loadout',formatVersion:99},
      {format:'damage-calculator-profile',version:99},{format:'damage-calculator-profiles',version:99},null]){
      upload(async()=>JSON.stringify(raw),raw?1:5*1024*1024+1);
      await settle(page);
      assert.match(page.doc.querySelector('#profile-message').textContent,raw?/匯入失敗/:/5 MB/);
      assert.equal(page.doc.querySelector('dialog'),null);
      assert.deepEqual({...page.storage},before);
    }
    const {gameData} = await import('./loadout-evaluation-harness.mjs');
    const transfer = await page.runtime.load('frontend/loadout-transfer.ts');
    const legacy = JSON.parse(transfer.serializeLoadout(original, gameData).json);
    const code = FIELD_ID_TO_CODE['Right.Ice.Support'];
    assert.equal(typeof legacy.values[code], 'number');
    legacy.values[code] = (legacy.values[code] + 1) >>> 0;
    upload(async()=>JSON.stringify(legacy));
    await settle(page);
    assert.match(page.doc.querySelector('#profile-message').textContent,/裝備代碼無法核對.*Right\.Ice\.Support/);
    assert.equal(page.doc.querySelector('dialog'),null);
    assert.deepEqual({...page.storage},before);
    let release;
    upload(()=>new Promise(resolve=>{release=resolve;}));
    input.dispatchEvent(new page.dom.window.Event('cancel'));
    release(encodeSingle(other));
    await settle(page);
    assert.equal(page.doc.querySelector('dialog'),null);
    assert.deepEqual({...page.storage},before);
    upload(()=>new Promise(resolve=>{release=resolve;}));
    await enter(page,'Boss防禦','50');
    release(encodeSingle(other));
    await settle(page);
    assert.equal(page.doc.querySelector('dialog'),null);
    assert.match(page.doc.querySelector('#profile-message').textContent,/草稿已變更/);
    assert.equal(working(page).values['Stage.BossDEF'],'50');
  } finally {page.close();}
});

test('配置面板預設收合時只更新狀態，首次展開才建立跨分頁更新後的切換按鈕', async () => {
  const p = await pageFor({extra:{'damage-calculator.disclosures.v1':JSON.stringify({'loadout-profiles':false})}});
  try {
    const panel = p.doc.querySelector('#profile-manager');
    assert.equal(panel.open, false);
    assert.equal(panel.querySelector('#profile-current').textContent, p.a.name + ' · 已儲存');
    assert.equal(chips(p).length, 0);
    const updated = saved(p);
    updated.profiles[1].name = '另一分頁的新名稱';
    p.storage.setItem(profilesKey, JSON.stringify(updated));
    p.dom.window.dispatchEvent(new p.dom.window.StorageEvent('storage', {key:profilesKey}));
    assert.equal(chips(p).length, 0);
    panel.querySelector('summary').click();
    await flush();
    assert.deepEqual(chips(p).map(button => button.textContent), [p.a.name, '另一分頁的新名稱']);
    assert.equal(activeChip(p).dataset.profileId, p.a.id);
    assert.ok(chips(p).every(button => !button.disabled));
    assert.equal(panel.querySelectorAll('[data-manage-id]').length, 0);
    await switchTo(p, p.b.id);
    assert.equal(activeChip(p).dataset.profileId, p.b.id);
  } finally { p.close(); }
});

test('chip navigation renders 30 named profiles in store order with a unique active button', async () => {
  const {lib, a, b} = libraryFixture();
  const profiles = ok(lib.getStore()).profiles;
  const fullName = '長名稱'.repeat(13) + '甲';
  ok(lib.renameProfile(b.id, fullName));
  for (let i = 0; i < 28; i++) ok(lib.createProfile('配置 ' + i, original, original));
  const bank = ok(lib.getStore());
  const p = await pageFor({extra:{[profilesKey]:JSON.stringify(bank),[draftAssociationKey]:JSON.stringify({schemaVersion:1,profileId:a.id})}});
  try {
    const buttons = chips(p);
    assert.equal(buttons.length, 30);
    assert.deepEqual(buttons.map(chip => chip.textContent), bank.profiles.map(profile => profile.name));
    assert.equal(buttons[0].textContent, profiles[0].name);
    assert.equal(buttons[1].title, fullName);
    assert.equal(buttons[1].querySelector('.profile-chip-label').textContent, fullName);
    assert.ok(buttons.every(button => button.tagName === 'BUTTON' && button.tabIndex === 0 && !button.disabled));
    assert.equal(activeChip(p), buttons[0]);
    const mutations = new p.dom.window.MutationObserver(() => {});
    mutations.observe(p.doc.querySelector('#profile-manager'), { attributes: true, childList: true, subtree: true });
    buttons[0].focus();
    buttons[0].click();
    assert.equal(mutations.takeRecords().length, 0, '重選目前配置無需停用按鈕或更新清單');
    assert.equal(p.doc.activeElement, buttons[0]);
    mutations.disconnect();

    const last = bank.profiles.at(-1);
    await switchTo(p, last.id);
    assert.equal(activeChip(p).dataset.profileId, last.id);
    assert.equal(chips(p).filter(button => button.getAttribute('aria-pressed') === 'true').length, 1);
    assert.equal(p.doc.activeElement, buttons.at(-1));

    const panel = p.doc.querySelector('#profile-manager');
    panel.querySelector('summary').click();
    assert.equal(panel.open, false);
    panel.querySelector('summary').click();
    assert.equal(panel.open, true);
    assert.equal(activeChip(p).dataset.profileId, last.id);

    const reopened = await pageFor({draftState:working(p), extra:{
      [profilesKey]:p.storage.getItem(profilesKey), [draftAssociationKey]:p.storage.getItem(draftAssociationKey),
    }});
    try { assert.equal(activeChip(reopened).dataset.profileId, last.id); }
    finally { reopened.close(); }
  } finally { p.close(); }
});

test('cancelled or rejected chip switch preserves the selected profile and returns focus to the activated button', async () => {
  const p = await pageFor({draftState:other});
  try {
    await switchTo(p, p.b.id);
    assert.equal(activeChip(p).dataset.profileId, p.a.id);
    await choose(p, '取消');
    assert.equal(activeChip(p).dataset.profileId, p.a.id);
    assert.equal(p.doc.activeElement.dataset.profileId, p.b.id);

    const store = saved(p);
    store.profiles[1].loadout.values['Stage.BossDEF'] = 'corrupted';
    p.storage.setItem(profilesKey,JSON.stringify(store));
    p.dom.window.dispatchEvent(new p.dom.window.StorageEvent('storage',{key:profilesKey}));
    await switchTo(p, p.b.id);
    assert.equal(activeChip(p).dataset.profileId, p.a.id);
    assert.equal(p.doc.activeElement.dataset.profileId, p.b.id);
    assert.match(p.doc.querySelector('#profile-message').textContent, /無效/);
  } finally { p.close(); }
});

test('切換確認期間另一分頁修改目標數值，即使名稱與時間相同也保留草稿', async () => {
  const p = await pageFor({ draftState: other });
  try {
    const before = working(p);
    await switchTo(p, p.b.id);
    const store = saved(p);
    const target = store.profiles.find(profile => profile.id === p.b.id);
    target.loadout.values['Stage.BossDEF'] = '56.12';
    p.storage.setItem(profilesKey, JSON.stringify(store));
    await choose(p, '放棄修改並切換');
    assert.match(p.doc.querySelector('#profile-message').textContent, /切換目標已變更/);
    assert.equal(activeChip(p).dataset.profileId, p.a.id);
    assert.deepEqual(working(p), before);
    assert.deepEqual(saved(p), store);
  } finally { p.close(); }
});

test('management targets a saved profile without switching and refreshes chips after each change', async () => {
  const p = await pageFor();
  try {
    manage(p,p.b.id);
    assert.equal(activeChip(p).dataset.profileId,p.a.id);
    await click(p,'profile-rename');
    name(p,p.a.name);
    await choose(p,'確認');
    assert.ok(p.doc.querySelector('.profile-dialog [role="alert"]').textContent);
    assert.equal(chips(p)[1].textContent,p.b.name);
    name(p,'已重新命名');
    await choose(p,'確認');
    assert.equal(chips(p)[1].textContent,'已重新命名');
    await click(p,'profile-delete');
    await choose(p,'確認刪除');
    assert.deepEqual(chips(p).map(button => button.dataset.profileId),[p.a.id]);

    await click(p,'profile-save-as');
    await choose(p,'儲存');
    assert.equal(chips(p)[1].textContent,'未命名');
    assert.equal(activeChip(p),chips(p)[1]);
    const stableId = activeChip(p).dataset.profileId;
    await click(p,'profile-save');
    assert.equal(chips(p).length,2);
    assert.equal(activeChip(p).dataset.profileId,stableId);
  } finally { p.close(); }
});

test('draft edits and undo update the badge without rewriting saved profile buttons', async () => {
  const p = await pageFor();
  try {
    const mutations = [];
    const observer = new p.dom.window.MutationObserver(records => mutations.push(...records));
    const buttons = p.doc.querySelectorAll('[data-profile-id], [data-manage-id]');
    for (const button of buttons) observer.observe(button, {attributes:true});
    await enter(p,'Boss防禦','50');
    assert.match(p.doc.querySelector('#profile-current').textContent,/未儲存/);
    await click(p,'undo');
    assert.match(p.doc.querySelector('#profile-current').textContent,/已儲存/);
    observer.disconnect();
    assert.equal(mutations.length,0);
    assert.equal(activeChip(p),buttons[0]);
  } finally { p.close(); }
});

test('背景分頁合併配置清單更新，草稿衝突立即提示且不被覆蓋', async () => {
  const p = await pageFor();
  try {
    const { window } = p.dom;
    let visibility = 'hidden';
    Object.defineProperty(p.doc, 'visibilityState', {get: () => visibility});
    const notify = key => window.dispatchEvent(new window.StorageEvent('storage', {key}));
    const updated = saved(p);
    const second = chips(p)[1];
    for (const name of ['第一次改名', '最後一次改名']) {
      updated.profiles[1].name = name;
      p.storage.setItem(profilesKey, JSON.stringify(updated));
      notify(profilesKey);
      assert.equal(second.textContent, p.b.name);
    }
    p.storage.setItem(draftAssociationKey, JSON.stringify({schemaVersion:1,profileId:p.b.id}));
    notify(draftAssociationKey);
    const message = p.doc.querySelector('#profile-message');
    assert.match(message.textContent, /其他分頁已更新共用草稿/);
    visibility = 'visible';
    p.doc.dispatchEvent(new window.Event('visibilitychange'));
    assert.equal(second.textContent, '最後一次改名');
    assert.equal(activeChip(p).dataset.profileId, p.a.id);
    assert.match(message.textContent, /其他分頁已更新共用草稿/);
    assert.equal(p.doc.querySelector('#profile-export-draft').hidden, false);
  } finally { p.close(); }
});

test('safe cross-tab refresh updates a renamed chip and preserves its focus, conflicts retain current selection', async () => {
  const p = await pageFor();
  try {
    const [first, second] = chips(p);
    second.focus();
    const updated = saved(p);
    updated.profiles[1].name = '其他分頁另存名稱';
    p.storage.setItem(profilesKey,JSON.stringify(updated));
    p.dom.window.dispatchEvent(new p.dom.window.StorageEvent('storage',{key:profilesKey}));
    assert.equal(chips(p)[0], first);
    assert.equal(chips(p)[1], second);
    assert.equal(chips(p)[1].textContent,updated.profiles[1].name);
    assert.equal(p.doc.activeElement,chips(p)[1]);

    updated.profiles[0].name = '其他分頁修改目前配置';
    p.storage.setItem(profilesKey,JSON.stringify(updated));
    p.dom.window.dispatchEvent(new p.dom.window.StorageEvent('storage',{key:profilesKey}));
    await switchTo(p,p.b.id);
    assert.equal(activeChip(p).dataset.profileId,p.a.id);
    assert.equal(activeChip(p).textContent,p.a.name);
    assert.match(p.doc.querySelector('#profile-message').textContent,/其他分頁/);
  } finally { p.close(); }
});
