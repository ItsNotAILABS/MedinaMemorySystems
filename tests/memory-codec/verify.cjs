"use strict";
const fs=require("node:fs"), path=require("node:path"),os=require("node:os"),assert=require("node:assert/strict");
const {performance}=require("node:perf_hooks"),crypto=require("node:crypto");
const root=path.resolve(__dirname,"../..");
const ts=require(process.env.TMN_TYPESCRIPT || "typescript");
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"tmn1-js-"));
try{
  for(const f of ["portableMemoryCodec","toroidalMemoryNavigator","sovereign-id","kernelCompression","exactToroidalIndex"]){
    const source=fs.readFileSync(path.join(root,"src/lib",f+".ts"),"utf8");
    const out=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}});
    fs.writeFileSync(path.join(tmp,f+".js"),out.outputText);
  }
  const codec=require(path.join(tmp,"portableMemoryCodec.js"));
  const {ToroidalMemoryNavigator,toroidalDistance}=require(path.join(tmp,"toroidalMemoryNavigator.js"));
  const input=JSON.parse(fs.readFileSync(0,"utf8"));
  const fhex=n=>{const b=Buffer.alloc(8);b.writeDoubleBE(n);return b.toString("hex")};
  const f64=s=>Buffer.from(s,"hex").readDoubleBE();
  function tag(v){
    if(v===null)return ["n"];
    if(typeof v==="boolean")return ["b",v];
    if(typeof v==="number")return ["f",fhex(v)];
    if(typeof v==="bigint")return ["i",v.toString()];
    if(typeof v==="string")return ["s",v];
    if(v instanceof Uint8Array)return ["y",Buffer.from(v).toString("hex")];
    if(Array.isArray(v))return ["a",v.map(tag)];
    return ["m",Object.keys(v).sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b))).map(k=>[k,tag(v[k])])];
  }
  function untag(t){
    switch(t[0]){
      case "n":return null;case "b":return t[1];case "f":return f64(t[1]);case "i":return BigInt(t[1]);
      case "s":return t[1];case "y":return Uint8Array.from(Buffer.from(t[1],"hex"));
      case "a":return t[1].map(untag);
      case "m":{const o={};for(const [k,v] of t[1])Object.defineProperty(o,k,{value:untag(v),
        configurable:true,writable:true,enumerable:true});return o;}
      default:throw Error("tag");
    }
  }
  function cfrom(c){return {theta:f64(c[0]),phi:f64(c[1]),rho:f64(c[2]),ring:c[3],beat:BigInt(c[4])}}
  function ctag(c){return [fhex(c.theta),fhex(c.phi),fhex(c.rho),c.ring,c.beat.toString()]}
  const hash=crypto.createHash("sha256");
  for(const row of input.vectors){
    const frame=codec.encodeMemory(row.profile,cfrom(row.coordinate),untag(row.payload));
    const actual=Buffer.from(frame).toString("hex");
    assert.equal(actual,row.frame,row.label);
    hash.update(frame);
    const decoded=codec.decodeMemory(Uint8Array.from(Buffer.from(row.frame,"hex")));
    assert.equal(decoded.profile,row.profile);assert.deepEqual(ctag(decoded.coordinate),row.coordinate);
    assert.deepEqual(tag(decoded.payload),row.payload);
    assert.equal(Buffer.from(codec.encodeMemory(decoded.profile,decoded.coordinate,decoded.payload)).toString("hex"),row.frame);
  }
  assert.equal(hash.digest("hex"),input.vector_digest);
  for(const row of input.invalid)assert.throws(()=>codec.decodeMemory(Uint8Array.from(Buffer.from(row.frame,"hex"))),undefined,row.label);
  const badPayload=Uint8Array.from(Buffer.from(input.invalid.find(x=>x.label==="unknown-tag").frame,"hex"));
  assert.equal(codec.inspectMemoryHeader(badPayload).payloadValidated,false);
  // Original exact navigator behavior, not a substitute engine.
  const nav=new ToroidalMemoryNavigator();
  const a=nav.store("memory rho — café",{summary:"original",tags:["alpha","\uFEFFbeat"],
    metadata:{nested:{ratio:Math.PI,negativeZero:-0},note:"𓂀",blob:new Uint8Array([0,255])},
    coordinateOverrides:{theta:12.1234567891234,phi:180,rho:1.123456789876,ring:7,beat:9}});
  nav.get(a.id);
  const updated=nav.update(a.id,"memory changed",{verified:true});
  const result=codec.decodeNavigatorMemory(codec.encodeNavigatorMemory(updated));
  assert.deepStrictEqual(result,updated);
  assert.equal(toroidalDistance(updated.coordinates,result.coordinates),0);
  assert(Object.is(result.metadata.nested.negativeZero,-0));
  assert.throws(()=>codec.decodeNavigatorMemory(codec.encodeMemory(codec.ENGINE_RADIANS,{theta:0,phi:0,rho:0,ring:0,beat:0n},null)));
  const unsafe=codec.encodeMemory(codec.NAV_DEGREES,{...updated.coordinates,beat:9007199254740992n},{});
  assert.throws(()=>codec.decodeNavigatorMemory(unsafe));
  assert.throws(()=>codec.encodeNavigatorMemory({...updated,coordinates:{...updated.coordinates,beat:9007199254740992}}));
  const coord={theta:0,phi:0,rho:1,ring:1,beat:0n};
  for(const unsupported of [NaN,Infinity,undefined,()=>{},new Date(),2n**63n,"\uD800",new Array(3),new Map()]){
    assert.throws(()=>codec.encodeMemory(codec.NAV_DEGREES,coord,unsupported));
  }
  const getter={};Object.defineProperty(getter,"x",{get(){throw Error("getter was invoked")},enumerable:true});
  assert.throws(()=>codec.encodeMemory(codec.NAV_DEGREES,coord,getter),/unsupported map property/);
  const cycle={};cycle.x=cycle;assert.throws(()=>codec.encodeMemory(codec.NAV_DEGREES,coord,cycle));
  assert.throws(()=>codec.encodeMemory(codec.NAV_DEGREES,coord,new Uint8Array(codec.MAX_FRAME)));
  assert.throws(()=>codec.decodeMemory(new Uint8Array(codec.MAX_FRAME+1)));
  const nativeRows=[];const benchNav=new ToroidalMemoryNavigator();
  for(let i=0;i<input.bench_count;i++)nativeRows.push(benchNav.store("memory "+i+" "+("data ".repeat(i%16)),{
    tags:["memory","sample"],summary:"checkpoint "+i,metadata:{index:i,weight:Math.PI/(i+1)}}));
  const frames=nativeRows.map(codec.encodeNavigatorMemory);
  const json=nativeRows.map(r=>JSON.stringify({profile:codec.NAV_DEGREES,memory:r}));
  const legacy=nativeRows.map(r=>JSON.stringify(r));
  for(let i=0;i<json.length;i++){
    assert.equal(Buffer.from(codec.encodeNavigatorMemory(JSON.parse(json[i]).memory)).toString("hex"),Buffer.from(frames[i]).toString("hex"));
  }
  function median(fn){
    fn();const times=[];
    for(let k=0;k<5;k++){const t=performance.now();fn();times.push(performance.now()-t);}
    return Number(times.sort((a,b)=>a-b)[2].toFixed(3));
  }
  const sumBytes=a=>a.reduce((n,x)=>n+(typeof x==="string"?Buffer.byteLength(x):x.length),0);
  const bench={count:nativeRows.length,codec_bytes:sumBytes(frames),exact_json_bytes:sumBytes(json),native_json_bytes:sumBytes(legacy),
    codec_encode_ms:median(()=>nativeRows.map(codec.encodeNavigatorMemory)),
    codec_decode_ms:median(()=>frames.map(codec.decodeNavigatorMemory)),
    exact_json_encode_ms:median(()=>nativeRows.map(r=>JSON.stringify({profile:codec.NAV_DEGREES,memory:r}))),
    exact_json_decode_ms:median(()=>json.map(s=>JSON.parse(s))),
    native_json_encode_ms:median(()=>nativeRows.map(r=>JSON.stringify(r))),
    native_json_decode_ms:median(()=>legacy.map(s=>JSON.parse(s))),
    codec_fixed_header_scan_ms:median(()=>frames.map(codec.inspectMemoryHeader)),
    exact_json_coordinate_scan_ms:median(()=>json.map(s=>JSON.parse(s).memory.coordinates))};
  console.log(JSON.stringify({ok:true,vectors:input.vectors.length,invalid:input.invalid.length,original_navigator:true,
    vector_digest:input.vector_digest,node:process.version,typescript:ts.version,benchmark:bench}));
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
