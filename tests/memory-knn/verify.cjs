"use strict";
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),assert=require("node:assert/strict");
const nt=require("node:test");
const {performance}=require("node:perf_hooks");
const root=path.resolve(__dirname,"../..");
const ts=require(process.env.TMN_TYPESCRIPT || "typescript");
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"tmn-knn-"));
const files=["src/lib/portableMemoryCodec.ts","src/lib/exactToroidalIndex.ts","src/lib/toroidalMemoryNavigator.ts",
  "src/lib/sovereign-id.ts","src/lib/kernelCompression.ts","src/__tests__/toroidalMemoryNavigator.test.ts"];
for(const file of files){
  const code=fs.readFileSync(path.join(root,file),"utf8");
  const output=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText;
  const to=path.join(tmp,file.replace(/\.ts$/,".js"));fs.mkdirSync(path.dirname(to),{recursive:true});fs.writeFileSync(to,output);
}
nt.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const {ToroidalMemoryNavigator,toroidalDistance}=require(path.join(tmp,"src/lib/toroidalMemoryNavigator.js"));
const codec=require(path.join(tmp,"src/lib/portableMemoryCodec.js"));
const exact=()=>new ToroidalMemoryNavigator({knnMode:"exact"});
const C=(theta=0,phi=0,rho=1,ring=1,beat=0)=>({theta,phi,rho,ring,beat});
const record=(id,coordinates,metadata={})=>({id,coordinates,content:"memory "+id,summary:id,tags:["test"],
  metadata,createdAt:"2026-01-01T00:00:00.000Z",accessCount:0,resonanceScore:0.618});
const importRecord=(nav,id,c)=>nav.restorePortableMemory(codec.encodeNavigatorMemory(record(id,c)));
const ids=rows=>rows.map(x=>x.id);
const compare=(a,b)=>(a.d<b.d?-1:a.d>b.d?1:a.m.id<b.m.id?-1:a.m.id>b.m.id?1:0);
function brute(rows,q,k,ring){
  return rows.filter(m=>ring===undefined||m.coordinates.ring===ring)
      .map(m=>({m,d:toroidalDistance(q,m.coordinates)})).sort(compare).slice(0,k).map(x=>x.m);
}
function same(nav,rows,q,k,ring){
  const truth=brute(rows,q,k,ring);
  const {memories,stats}=nav.knnExactWithStats(q,k,ring);
  assert.deepStrictEqual(ids(memories),ids(truth));
  assert.deepStrictEqual(memories.map(m=>toroidalDistance(q,m.coordinates)),truth.map(m=>toroidalDistance(q,m.coordinates)));
  const eligible=rows.filter(m=>ring===undefined||m.coordinates.ring===ring).length;
  assert.equal(stats.eligibleMemories,eligible);
  assert(stats.distanceEvaluations<=eligible&&stats.prunedCells>=0);
  return {truth,stats};
}

// Execute the untouched original 68 Jest-style test declarations with Node's
// actual test lifecycle. Only the exact assertion subset those declarations use
// is mapped to node:assert; this is explicitly not a full repository Jest run.
let originalDeclared=0;
Object.assign(global,{
  describe:nt.describe,beforeEach:nt.beforeEach,afterEach:nt.afterEach,
  test:(name,fn)=>{originalDeclared++;return nt.test(name,fn)},
  expect:actual=>({
    toBe:expected=>assert.strictEqual(actual,expected),
    toEqual:expected=>assert.deepStrictEqual(actual,expected),
    toBeDefined:()=>assert.notStrictEqual(actual,undefined),
    toBeNull:()=>assert.strictEqual(actual,null),
    toBeCloseTo:(expected,digits=2)=>assert(Math.abs(actual-expected)<0.5*10**(-digits)),
    toBeGreaterThan:expected=>assert(actual>expected),
    toBeGreaterThanOrEqual:expected=>assert(actual>=expected),
    toBeLessThan:expected=>assert(actual<expected),
    toBeLessThanOrEqual:expected=>assert(actual<=expected),
    toContain:expected=>assert(actual.includes(expected)),
    not:{toBe:expected=>assert.notStrictEqual(actual,expected),toBeNull:()=>assert.notStrictEqual(actual,null)}
  })
});
require(path.join(tmp,"src/__tests__/toroidalMemoryNavigator.test.js"));
assert.equal(originalDeclared,68);

nt.test("reproduce original ring-filter and nonangular nearest-neighbor misses",()=>{
  const legacy=new ToroidalMemoryNavigator(),nav=exact(),rows=[];
  function add(c){
    const m=legacy.store("native fixture",{coordinateOverrides:c});rows.push(m);
    nav.restorePortableMemory(codec.encodeNavigatorMemory(m));return m;
  }
  for(let i=0;i<6;i++)add(C(i,0,1,2,0));
  for(const t of [90,120,150])add(C(t,0,1,1,0));
  assert.equal(legacy.knn(C(),3,1).length,0);
  assert.equal(nav.knn(C(),3,1).length,3);
  same(nav,rows,C(),3,1);

  const depthLegacy=new ToroidalMemoryNavigator(),depthNav=exact(),depthRows=[];
  function depth(c){
    const m=depthLegacy.store("depth fixture",{coordinateOverrides:c});depthRows.push(m);
    depthNav.restorePortableMemory(codec.encodeNavigatorMemory(m));return m;
  }
  for(let i=0;i<4;i++)depth(C(i,0,1000+i,1,50000));
  const trueA=depth(C(90,0,1,1,0)),trueB=depth(C(95,0,1,1,0));
  assert(!ids(depthLegacy.knn(C(),2)).includes(trueA.id));
  assert.deepStrictEqual(ids(depthNav.knn(C(),2)),[trueA.id,trueB.id]);
  same(depthNav,depthRows,C(),2);
});

nt.test("degree seams, strict tie order, extreme finite values and exact top-k limits",()=>{
  const nav=exact(),rows=[];
  rows.push(importRecord(nav,"z-last",C(0,180,1,12,0)));
  rows.push(importRecord(nav,"a-first",C(-0,0,1,12,0)));
  rows.push(importRecord(nav,"edge",C(359.99999999999994,179.99999999999997,1,12,0)));
  rows.push(importRecord(nav,"huge-z",C(10,10,Number.MAX_VALUE,1,Number.MAX_SAFE_INTEGER-1)));
  rows.push(importRecord(nav,"huge-a",C(100,100,Number.MAX_VALUE,2,Number.MAX_SAFE_INTEGER-1)));
  assert.deepStrictEqual(ids(nav.knn(C(0,0,1,12,0),2)),["a-first","z-last"]);
  for(const q of [C(),C(359.99999999999994,180,1,12,0),C(0,180,Number.MAX_VALUE,1,Number.MAX_SAFE_INTEGER)]){
    for(const k of [0,1,2,100])for(const ring of [undefined,1,12])same(nav,rows,q,k,ring);
  }
  assert.throws(()=>nav.knn(C(),-1));assert.throws(()=>nav.knn(C(),1.1));
  assert.throws(()=>nav.knn(C(),2,13));assert.throws(()=>nav.knn(C(360),1));
  assert.throws(()=>nav.knn(C(0,0,0),1));assert.throws(()=>nav.knn(C(0,0,1,1,NaN),1));
});

nt.test("strict body restore, duplicate/profile/overflow fences, identity and geometry immutability",()=>{
  const nav=exact(),frame=codec.encodeNavigatorMemory(record("restore",C(12.123456789,180,2,4,29),{n:-0,raw:new Uint8Array([0,255])}));
  const malformed=frame.slice();malformed[42]=255;
  assert.equal(codec.inspectMemoryHeader(malformed).payloadValidated,false);
  assert.throws(()=>nav.restorePortableMemory(malformed));
  const wrong=codec.encodeMemory(codec.ENGINE_RADIANS,{theta:0,phi:0,rho:0,ring:0,beat:0n},null);
  assert.throws(()=>nav.restorePortableMemory(wrong));
  const overflow=codec.encodeMemory(codec.NAV_DEGREES,{theta:0,phi:0,rho:1,ring:1,beat:9007199254740992n},null);
  assert.throws(()=>nav.restorePortableMemory(overflow));
  assert.equal(nav.stats().indexSize,0);assert.equal(nav.beat,0);
  const m=nav.restorePortableMemory(frame);assert.equal(m.coordinates.beat,29);assert.equal(nav.beat,30);
  assert(Object.is(m.metadata.n,-0));assert.deepStrictEqual(m.metadata.raw,new Uint8Array([0,255]));
  assert.equal(Buffer.from(codec.encodeNavigatorMemory(m)).toString("hex"),Buffer.from(frame).toString("hex"));
  assert.throws(()=>nav.restorePortableMemory(frame));assert.equal(nav.stats().totalMemories,1);
  assert.throws(()=>{m.coordinates.theta=45});assert.throws(()=>{m.coordinates=C()});assert.throws(()=>{m.id="replacement"});
  nav.get(m.id);assert.equal(m.accessCount,1);assert.equal(nav.knn(m.coordinates,1)[0].id,m.id);
  assert.equal(m.accessCount,2);
  const updated=nav.update(m.id,"new content after restore");
  assert(updated.coordinates.beat>29);assert.equal(updated.id,m.id);
  assert.equal(nav.knn(updated.coordinates,1)[0].id,updated.id);
  assert.equal(nav.delete(updated.id),true);assert.equal(nav.knn(C(),1).length,0);
  assert.equal(nav.stats().indexSize,0);
  const exhausted=exact();
  importRecord(exhausted,"last",C(0,0,1,1,Number.MAX_SAFE_INTEGER));
  assert.equal(exhausted.beat,Number.MAX_SAFE_INTEGER);
  assert.throws(()=>exhausted.store("no unsafe beat"));
  assert.throws(()=>exhausted.update("last","no unsafe beat"));
  assert.equal(exhausted.knn(C(),1)[0].id,"last");
  const access=exact(),ok=importRecord(access,"a-ok",C()),capped=access.restorePortableMemory(
    codec.encodeNavigatorMemory({...record("z-capped",C()),accessCount:Number.MAX_SAFE_INTEGER}));
  assert.throws(()=>access.get(capped.id));assert.throws(()=>access.knn(C(),2));
  assert.equal(capped.accessCount,Number.MAX_SAFE_INTEGER);assert.equal(ok.accessCount,0);
  // A local anchor is sampled once; later getter values cannot silently change bounds.
  const sample=exact();importRecord(sample,"sample",C(10,20));let calls=0;
  const moving={...C(10,20),get theta(){calls++;return calls===1?10:300}};
  assert.equal(sample.knn(moving,1)[0].id,"sample");assert.equal(calls,1);
  const normal=new ToroidalMemoryNavigator();
  const n=normal.store("legacy unchanged");
  n.coordinates.theta=42;assert.equal(n.coordinates.theta,42);
  assert.throws(()=>normal.knnExact(C(),1));assert.throws(()=>normal.restorePortableMemory(frame));
});

nt.test("bounds repair after deletion of extrema, reinsertion and same-cell updates",()=>{
  const nav=exact(),rows=[];
  for(let i=0;i<30;i++)rows.push(importRecord(nav,"stable-"+String(i).padStart(2,"0"),C(i/2,i/2,1+i,1,i*10)));
  for(let i=0;i<12;i++)rows.push(importRecord(nav,"far-"+i,C(90+i,90,1+i,2,i*10)));
  same(nav,rows,C(4,4,15,1,120),10);
  const removed=rows.splice(0,1)[0];assert(nav.delete(removed.id));
  const last=rows.splice(28,1)[0];assert(nav.delete(last.id));
  for(let i=0;i<15;i++){
    const index=i;
    const m=nav.update(rows[index].id,"updated "+"depth ".repeat(i));
    rows[index]=m;
  }
  const re=importRecord(nav,removed.id,C(179,180,1,12,0));rows.push(re);
  for(const c of [C(),C(5,5,1,1,0),C(90,90,3,2,50),C(180,0,1,12,0)])
    for(const ring of [undefined,1,2,12])same(nav,rows,c,9,ring);
});

function rng(seed){
  let a=seed>>>0;return ()=>{a=(a+0x6d2b79f5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);
    t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296};
}
const wrap=(x,max)=>((x%max)+max)%max;
function sampleCoordinates(count){
  const r=rng(0x153154);const result=[];
  for(let i=0;i<count;i++){
    const ring=1+Math.floor(r()*12);
    if(i%3===0)result.push(C(r()*360,r()*180,1+r()*25,ring,Math.floor(r()*300)));
    else if(i%3===1)result.push(C(r()*360,r()*180,1+r()*2500,ring,Math.floor(r()*20000)));
    else result.push(C(r()<.5?r()*3:360-r()*3,r()<.5?r()*3:180-r()*3,1+r()*6,ring,Math.floor(r()*50)));
  }
  return result;
}
function queries(rows,count,seed=0x153155){
  const r=rng(seed);const result=[];
  for(let i=0;i<count;i++){
    const ring=1+Math.floor(r()*12),k=1+Math.floor(r()*24);
    const p=rows[Math.floor(r()*rows.length)].coordinates;
    const q=i%3===0?C(r()*360,r()*180,1+r()*300,ring,Math.floor(r()*3000)):
      i%3===1?C(wrap(p.theta+(r()-.5)*24,360),wrap(p.phi+(r()-.5)*24,180),p.rho,p.ring,p.beat):
      C(r()<.5?r()*0.001:360-r()*0.001,r()<.5?r()*0.001:180-r()*0.001,1+r()*10,ring,Math.floor(r()*100));
    result.push({q,k,ring:i%4===0?undefined:(i%4===1?p.ring:undefined)});
  }
  return result;
}
function elapsed(fn){const t=performance.now();const result=fn();return {ms:performance.now()-t,result}}
function timing(fn,qs){
  const sample=qs.slice(0,20);for(const q of sample)fn(q);
  const batches=[],times=[];
  for(let rep=0;rep<3;rep++){
    const t=performance.now();
    for(const q of qs){const start=performance.now();fn(q);if(rep===2)times.push(performance.now()-start)}
    batches.push(performance.now()-t);
  }
  batches.sort((a,b)=>a-b);times.sort((a,b)=>a-b);
  return {batch_median_ms:Number(batches[1].toFixed(3)),query_p95_ms:Number(times[Math.floor(.95*(times.length-1))].toFixed(4))};
}
function population(n){
  const coordinates=sampleCoordinates(n);
  const legacy=new ToroidalMemoryNavigator();
  const legacyBuild=elapsed(()=>coordinates.map((c,i)=>legacy.store("fixture-"+i,{coordinateOverrides:c})));
  const rows=legacyBuild.result;
  const frames=rows.map(codec.encodeNavigatorMemory);
  const nav=exact();
  const restoreBuild=elapsed(()=>frames.forEach(f=>nav.restorePortableMemory(f)));
  const direct=exact();
  const directBuild=elapsed(()=>coordinates.forEach((c,i)=>direct.store("fixture-"+i,{coordinateOverrides:c})));
  assert.equal(direct.stats().totalMemories,n);
  const qs=queries(rows,240);const first=qs[0];
  const coldExact=elapsed(()=>nav.knn(first.q,first.k,first.ring));
  const coldBrute=elapsed(()=>brute(rows,first.q,first.k,first.ring));
  assert.deepStrictEqual(ids(coldExact.result),ids(coldBrute.result));
  let recall=0,underfill=0,eligible=0,evaluations=0,pruned=0;
  for(const query of qs){
    const {q,k,ring}=query,{truth,stats}=same(nav,rows,q,k,ring);
    const approx=legacy.knn(q,k,ring);
    const truthIds=new Set(ids(truth));
    recall+=truth.length?approx.filter(m=>truthIds.has(m.id)).length/truth.length:1;
    if(approx.length<truth.length)underfill++;
    eligible+=stats.eligibleMemories;evaluations+=stats.distanceEvaluations;pruned+=stats.prunedCells;
  }
  const exactTiming=timing(x=>nav.knn(x.q,x.k,x.ring),qs);
  const bruteTiming=timing(x=>brute(rows,x.q,x.k,x.ring),qs);
  const approxTiming=timing(x=>legacy.knn(x.q,x.k,x.ring),qs);
  // Separate mutated holdout, with insert/update/delete effects after cached bounds.
  const mutated=rows.slice();
  for(let i=0;i<25;i++){
    const ix=i*3;mutated[ix]=nav.update(mutated[ix].id,"new depth "+"word ".repeat(i));
  }
  for(let i=0;i<25;i++){const removed=mutated.splice(mutated.length-1,1)[0];assert(nav.delete(removed.id));}
  for(let i=0;i<10;i++)mutated.push(importRecord(nav,"new-"+i,C(i/1000,180,1,1,i)));
  for(const x of queries(mutated,80,0x153156))same(nav,mutated,x.q,x.k,x.ring);
  return {records:n,holdout_queries:qs.length,mutated_queries:80,exact_matches:qs.length+80,
    approximate_mean_recall:Number((recall/qs.length).toFixed(6)),approximate_underfill_queries:underfill,
    exact_distance_evaluations:evaluations,brute_eligible_evaluations:eligible,pruned_cells:pruned,
    legacy_native_build_ms:Number(legacyBuild.ms.toFixed(3)),exact_native_build_ms:Number(directBuild.ms.toFixed(3)),
    exact_validated_restore_ms:Number(restoreBuild.ms.toFixed(3)),
    cold_exact_query_ms:Number(coldExact.ms.toFixed(4)),cold_full_scan_query_ms:Number(coldBrute.ms.toFixed(4)),
    exact:exactTiming,full_scan_sort:bruteTiming,legacy_approximate:approxTiming};
}
nt.test("fixed 1k and 10k mixed-population holdout: exact parity and measurable native work",()=>{
  const results=[population(1000),population(10000)];
  const receipt={schema:"tmn-exact-knn/1",recorded_at:new Date().toISOString(),node:process.version,
    typescript:ts.version,original_test_declarations:originalDeclared,original_runner:"node:test with exact assertion subset (not Jest)",
    seeded_correctness_queries:results.reduce((n,x)=>n+x.exact_matches,0),results};
  console.log("TMN_KNN_RECEIPT "+JSON.stringify(receipt));
});
