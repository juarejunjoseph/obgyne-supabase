import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const root = new URL('../', import.meta.url);
const sync = await readFile(new URL('sync.js', root), 'utf8');
const app = await readFile(new URL('app.js', root), 'utf8');
const inventory = await readFile(new URL('inventory.js', root), 'utf8');
const deleted = { id:'deleted', syncStatus:'synced', syncedAt:'2026-11-03T10:00:00Z' };
const snapshot = { ok:true, completeClinicalSnapshot:true, patients:[] };
function reconcile(result, patients, queue=[], before=patients) {
  const context = vm.createContext({ result, patients, queue, before });
  const start = sync.indexOf('function confirmedPatientsMissingFromSnapshot(');
  vm.runInContext(sync.slice(start, sync.indexOf('async function performDownloadOnlineRecords', start)), context);
  return Array.from(vm.runInContext('confirmedPatientsMissingFromSnapshot(result,patients,queue,before)', context));
}
test('fresh complete snapshots remove confirmed records deleted directly in Supabase', () => {
  assert.deepEqual(reconcile(snapshot,[deleted]),['deleted']);
  assert.deepEqual(reconcile({...snapshot,patients:[deleted]},[deleted]),[]);
});
test('incomplete, failed, or stale hub responses never imply deletion', () => {
  for(const result of [{ok:true,patients:[]},{...snapshot,ok:false},{...snapshot,localHub:true,freshFromSupabase:false}]) {
    assert.deepEqual(reconcile(result,[deleted]),[]);
  }
});
test('unsent patients and patients with unsent clinical work survive reconciliation', () => {
  assert.deepEqual(reconcile(snapshot,[{...deleted,syncStatus:'pending'}]),[]);
  assert.deepEqual(reconcile(snapshot,[deleted],[{payload:{type:'patient',data:{id:'deleted'}}}]),[]);
  assert.deepEqual(reconcile(snapshot,[deleted],[{payload:{type:'chart',data:{patientId:'deleted'}}}]),[]);
  assert.deepEqual(reconcile(snapshot,[deleted],[{payload:{type:'appointment',data:{patientId:'deleted'}}}]),[]);
});
test('admin alerts baseline existing patients, alert once for additions, and ignore edits', () => {
  let patients=[{id:'existing',name:'Existing'}];const store=new Map();
  const context=vm.createContext({getCurrentUser:()=>({id:'admin'}),getPatients:()=>patients,readLocal:(key,fallback)=>store.get(key)??fallback,writeLocal:(key,value)=>store.set(key,JSON.parse(JSON.stringify(value)))});
  const start=app.indexOf('function buildAdminNewPatientNotifications()');
  vm.runInContext(app.slice(start,app.indexOf('function buildNotifications()',start)),context);
  const run=()=>Array.from(vm.runInContext('buildAdminNewPatientNotifications()',context));
  assert.equal(run().length,0);
  patients.push({id:'historical',name:'Old download',createdAt:'2020-01-01T00:00:00Z'});
  assert.equal(run().length,0);
  patients.push({id:'new',name:'New',createdAt:new Date(Date.now()+1000).toISOString()});
  assert.equal(run().length,1);assert.equal(run().length,1);
  patients[0].name='Edited';assert.equal(run().length,1);
  patients=patients.filter(p=>p.id!=='new');assert.equal(run().length,0);
});
test('requested medicines are seeded once with only the supplied directions and no stock quantities', () => {
  const context=vm.createContext({});const start=inventory.indexOf('const RX_CATALOG =');
  vm.runInContext(inventory.slice(start,inventory.indexOf('function rxCatalogMedicineRecord',start)),context);
  const rows=vm.runInContext('RX_CATALOG',context);
  const added=rows.filter(row=>['MED-0174','MED-0175','MED-0176','MED-0177'].includes(row.medicineId));
  assert.equal(added.length,4);assert.equal(new Set(added.map(row=>row.id)).size,4);
  assert.equal(added[1].sig,'Apply to affected area 2x a day for 1 week');
  assert.ok(added.every(row=>row.qty===''));
  assert.ok(added.filter(row=>row.brandName!=='Candibec').every(row=>row.sig===''&&row.route===''));
});

test('a write confirmed while a snapshot is in flight cannot be mistaken for a cloud deletion', () => {
  assert.deepEqual(reconcile(snapshot,[deleted],[],[]),[]);
  assert.deepEqual(reconcile(snapshot,[deleted],[],[{...deleted,syncStatus:'pending'}]),[]);
  assert.deepEqual(reconcile(snapshot,[deleted],[],[{...deleted,syncedAt:'2026-11-03T09:00:00Z'}]),[]);
  assert.deepEqual(reconcile(snapshot,[{...deleted,updatedAt:'new'}],[],[deleted]),[]);
});
