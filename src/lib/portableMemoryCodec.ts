// ISIL-1.1 — Copyright (c) 2026 ItsNotAILABS. All Rights Reserved.
/** TMN portable lossless memory frames v1. No compression or authentication claim. */
export const NAV_DEGREES = 1 as const;
export const ENGINE_RADIANS = 2 as const;
export type SourceProfile = typeof NAV_DEGREES | typeof ENGINE_RADIANS;
export const MAX_FRAME = 4 * 1024 * 1024;
const MAX_ITEMS = 65536, MAX_DEPTH = 32, HEADER = 42, U64_MAX = (1n << 64n) - 1n;
const I64_MIN = -(1n << 63n), I64_MAX = (1n << 63n) - 1n;
const UTF8 = new TextEncoder(), TEXT = new TextDecoder("utf-8", {fatal:true, ignoreBOM:true});
export type Portable = null | boolean | number | bigint | string | Uint8Array | Portable[] |
  {[key: string]: Portable};
export interface WireCoordinate {theta:number; phi:number; rho:number; ring:number; beat:bigint}
export interface PortableMemory {profile:SourceProfile; coordinate:WireCoordinate; payload:Portable}

function fail(reason:string):never { throw new Error(reason); }
function f64(v:unknown):number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fail("expected finite binary64");
  return v;
}
function uint(v:unknown, max:number):number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || Object.is(v,-0) || v < 0 || v > max)
    return fail("unsigned integer out of range");
  return v;
}
function u64(v:unknown):bigint {
  if (typeof v !== "bigint" || v < 0n || v > U64_MAX) return fail("unsigned integer out of range");
  return v;
}
function plain(v:unknown):v is Record<string,unknown> {
  if (v === null || typeof v !== "object") return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}
function exactKeys(v:unknown, expected:string[]):v is Record<string,unknown> {
  if (!plain(v)) return false;
  const keys = Reflect.ownKeys(v);
  return keys.length === expected.length && expected.every(k=>keys.includes(k)) &&
    keys.every(k=>typeof k === "string" && Object.getOwnPropertyDescriptor(v,k)?.enumerable &&
      "value" in Object.getOwnPropertyDescriptor(v,k)!);
}
function coordinates(p:unknown, c:WireCoordinate, checkShape=true):void {
  if (p !== NAV_DEGREES && p !== ENGINE_RADIANS) fail("unknown source profile");
  if (checkShape&&!exactKeys(c,["theta","phi","rho","ring","beat"])) fail("coordinate shape");
  const t=f64(c.theta), f=f64(c.phi), r=f64(c.rho), ring=uint(c.ring,12);
  u64(c.beat);
  const valid=p===NAV_DEGREES
    ? t>=0 && t<360 && f>=0 && f<=180 && r>=1 && ring>=1 && ring<=12
    : t>=0 && t<=2*Math.PI && f>=0 && f<=2*Math.PI && r>=0 && r<=1 && ring<=11;
  if(!valid) fail("coordinate outside source profile");
}
function utf8(s:string):Uint8Array {
  if (s.length > MAX_FRAME) fail("text too large");
  const raw=UTF8.encode(s);
  if(raw.length>MAX_FRAME || (/[\uD800-\uDFFF]/.test(s)&&TEXT.decode(raw)!==s)) fail("invalid or oversized Unicode text");
  return raw;
}
function compare(a:Uint8Array,b:Uint8Array):number {
  const n=Math.min(a.length,b.length);
  for(let i=0;i<n;i++) if(a[i]!==b[i])return a[i]-b[i];
  return a.length-b.length;
}

class Writer {
  buf=new Uint8Array(128);
  view=new DataView(this.buf.buffer);
  pos=0; nodes=0;
  reserve(n:number):void {
    if(n>MAX_FRAME-HEADER-this.pos) fail("frame too large");
    const need=this.pos+n;
    if(need>this.buf.length){
      const next=new Uint8Array(Math.min(MAX_FRAME-HEADER,Math.max(need,this.buf.length*2)));
      next.set(this.buf.subarray(0,this.pos)); this.buf=next; this.view=new DataView(next.buffer);
    }
  }
  put(raw:Uint8Array):void {this.reserve(raw.length);this.buf.set(raw,this.pos);this.pos+=raw.length;}
  byte(v:number):void {this.reserve(1);this.buf[this.pos++]=v;}
  varuint(v:bigint):void {
    u64(v);
    while(v>=128n){this.byte(Number(v&127n)|128);v>>=7n;}
    this.byte(Number(v));
  }
  length(n:number):void{
    if(!Number.isSafeInteger(n)||n<0||n>MAX_FRAME)fail("length out of range");
    while(n>=128){this.byte((n&127)|128);n>>>=7;}this.byte(n);
  }
  sized(raw:Uint8Array):void{this.length(raw.length);this.put(raw);}
  value(v:unknown,depth=0):void{
    if(++this.nodes>MAX_ITEMS||depth>MAX_DEPTH)fail("payload complexity");
    if(v===null){this.byte(0);return;}
    if(typeof v==="boolean"){this.byte(v?2:1);return;}
    if(typeof v==="number"){
      this.byte(3);this.reserve(8);this.view.setFloat64(this.pos,f64(v),false);this.pos+=8;return;
    }
    if(typeof v==="bigint"){
      if(v<I64_MIN||v>I64_MAX)fail("signed integer out of range");
      this.byte(4);this.varuint((v<<1n)^(v>>63n));return;
    }
    if(typeof v==="string"){this.byte(5);this.sized(utf8(v));return;}
    if(v instanceof Uint8Array && Object.getPrototypeOf(v)===Uint8Array.prototype){
      this.byte(6);this.sized(v);return;
    }
    if(Array.isArray(v)){
      if(v.length>MAX_ITEMS||Reflect.ownKeys(v).length!==v.length+1)fail("array shape or complexity");
      this.byte(7);this.length(v.length);
      for(let i=0;i<v.length;i++){
        const d=Object.getOwnPropertyDescriptor(v,String(i));
        if(!d||!d.enumerable||!("value" in d))fail("sparse/accessor array");
        this.value(d.value,depth+1);
      }
      return;
    }
    if(plain(v)){
      const keys=Reflect.ownKeys(v);
      if(keys.length>MAX_ITEMS)fail("payload complexity");
      let total=0;
      const pairs=keys.map(k=>{
        if(typeof k!=="string")return fail("symbol map key");
        const d=Object.getOwnPropertyDescriptor(v,k)!;
        if(!d.enumerable||!("value" in d))fail("unsupported map property");
        const raw=utf8(k);
        total+=raw.length;if(total>MAX_FRAME)fail("map keys too large");
        return {raw,value:d.value as unknown};
      }).sort((a,b)=>compare(a.raw,b.raw));
      this.byte(8);this.length(pairs.length);
      for(const item of pairs){this.sized(item.raw);this.value(item.value,depth+1);}
      return;
    }
    fail("unsupported portable payload type");
  }
}

class Reader{
  pos=0;nodes=0;readonly view:DataView;
  constructor(readonly raw:Uint8Array){this.view=new DataView(raw.buffer,raw.byteOffset,raw.byteLength);}
  take(n:number):Uint8Array{
    if(n<0||n>this.raw.length-this.pos)fail("truncated payload");
    const start=this.pos;this.pos+=n;return this.raw.subarray(start,this.pos);
  }
  byte():number{return this.take(1)[0];}
  varuint():bigint{
    let v=0n;
    for(let n=0;n<10;n++){
      const b=this.byte();
      if(n===9&&b>1)fail("varuint overflow");
      v|=BigInt(b&127)<<BigInt(7*n);
      if(b<128){if(n&&b===0)fail("noncanonical varuint");return v;}
    }
    return fail("varuint overflow");
  }
  length(max=MAX_FRAME):number{
    let n=0,shift=0;
    for(let i=0;i<4;i++){
      const b=this.byte();n+=(b&127)*2**shift;shift+=7;
      if(n>max)fail("length out of range");
      if(b<128){if(i&&b===0)fail("noncanonical varuint");return n;}
    }
    return fail("length overflow");
  }
  sized():Uint8Array{return this.take(this.length());}
  value(depth=0):Portable{
    if(++this.nodes>MAX_ITEMS||depth>MAX_DEPTH)fail("payload complexity");
    switch(this.byte()){
      case 0:return null;
      case 1:return false;
      case 2:return true;
      case 3:{const i=this.pos;this.take(8);return f64(this.view.getFloat64(i,false));}
      case 4:{const v=this.varuint();return (v>>1n)^-(v&1n);}
      case 5:return TEXT.decode(this.sized());
      case 6:return Uint8Array.from(this.sized());
      case 7:{
        const n=this.length(MAX_ITEMS);if(n>this.raw.length-this.pos)fail("truncated array");
        const result:Portable[]=[];for(let i=0;i<n;i++)result.push(this.value(depth+1));return result;
      }
      case 8:{
        const n=this.length(MAX_ITEMS);if(n*2>this.raw.length-this.pos)fail("truncated map");
        let previous:Uint8Array|undefined;
        const result:{[key:string]:Portable}={};
        for(let i=0;i<n;i++){
          const raw=this.sized();
          if(previous&&compare(raw,previous)<=0)fail("duplicate or unsorted map key");
          previous=raw;
          // Define an own data property: even "__proto__" is data, never a prototype mutation.
          Object.defineProperty(result,TEXT.decode(raw),{value:this.value(depth+1),
            enumerable:true,configurable:true,writable:true});
        }
        return result;
      }
      default:return fail("unknown payload tag");
    }
  }
}

export function encodeMemory(profile:SourceProfile,coordinate:WireCoordinate,payload:unknown):Uint8Array{
  coordinates(profile,coordinate);
  const w=new Writer();w.value(payload);
  const frame=new Uint8Array(HEADER+w.pos),view=new DataView(frame.buffer);
  frame.set([84,77,78,49]);frame[4]=profile;
  view.setFloat64(5,coordinate.theta,false);view.setFloat64(13,coordinate.phi,false);
  view.setFloat64(21,coordinate.rho,false);frame[29]=coordinate.ring;
  view.setBigUint64(30,coordinate.beat,false);view.setUint32(38,w.pos,false);
  frame.set(w.buf.subarray(0,w.pos),HEADER);return frame;
}

/** Fixed-header index projection. Does NOT validate the payload or any provenance proof.
 * Use only for tentative indexing, or frames validated in an earlier trusted ingestion step.
 */
export function inspectMemoryHeader(frame:Uint8Array):{
  profile:SourceProfile;coordinate:WireCoordinate;payloadBytes:number;payloadValidated:false
}{
  if(!(frame instanceof Uint8Array)||frame.length<=HEADER||frame.length>MAX_FRAME)fail("frame size");
  const view=new DataView(frame.buffer,frame.byteOffset,frame.byteLength);
  if(view.getUint32(0,false)!==0x544d4e31||view.getUint32(38,false)!==frame.length-HEADER)
    fail("frame magic or length");
  const profile=frame[4] as SourceProfile;
  const coordinate:WireCoordinate={theta:view.getFloat64(5,false),phi:view.getFloat64(13,false),
    rho:view.getFloat64(21,false),ring:frame[29],beat:view.getBigUint64(30,false)};
  coordinates(profile,coordinate,false);
  return {profile,coordinate,payloadBytes:frame.length-HEADER,payloadValidated:false};
}

export function decodeMemory(frame:Uint8Array):PortableMemory{
  const {profile,coordinate}=inspectMemoryHeader(frame);
  const reader=new Reader(frame.subarray(HEADER));const payload=reader.value();
  if(reader.pos!==reader.raw.length)fail("trailing payload");
  return {profile,coordinate,payload};
}

/** Structural type of the original navigator's live entry. No original math is changed. */
export interface NavigatorMemory{
  id:string;content:string;summary:string;coordinates:{theta:number;phi:number;rho:number;ring:number;beat:number};
  tags:string[];metadata:Record<string,unknown>;createdAt:string;accessCount:number;resonanceScore:number;
}
const entryKeys=["id","content","summary","tags","metadata","createdAt","accessCount","resonanceScore"];
function navigatorPayload(p:unknown):asserts p is Omit<NavigatorMemory,"coordinates">{
  if(!exactKeys(p,entryKeys))fail("navigator record shape");
  for(const k of ["id","content","summary","createdAt"])if(typeof p[k]!=="string")fail("navigator text field");
  if(!Array.isArray(p.tags)||!plain(p.metadata))fail("navigator metadata");
  if(p.tags.length>MAX_ITEMS||Reflect.ownKeys(p.tags).length!==p.tags.length+1)fail("navigator tags");
  for(let i=0;i<p.tags.length;i++){
    const d=Object.getOwnPropertyDescriptor(p.tags,String(i));
    if(!d||!d.enumerable||!("value" in d)||typeof d.value!=="string")fail("navigator tags");
  }
  uint(p.accessCount,Number.MAX_SAFE_INTEGER);f64(p.resonanceScore);
}
export function encodeNavigatorMemory(entry:NavigatorMemory):Uint8Array{
  if(!exactKeys(entry,[...entryKeys,"coordinates"]))fail("navigator entry shape");
  const {coordinates:coord,...payload}=entry;
  if(!exactKeys(coord,["theta","phi","rho","ring","beat"]))fail("coordinate shape");
  navigatorPayload(payload);
  const beat=BigInt(uint(coord.beat,Number.MAX_SAFE_INTEGER));
  return encodeMemory(NAV_DEGREES,{...coord,beat},payload);
}
export function decodeNavigatorMemory(frame:Uint8Array):NavigatorMemory{
  const {profile,coordinate,payload}=decodeMemory(frame);
  if(profile!==NAV_DEGREES)fail("wrong source profile");
  if(coordinate.beat>BigInt(Number.MAX_SAFE_INTEGER))fail("unsafe navigator beat");
  const fields:unknown=payload;
  navigatorPayload(fields);
  return {...fields,coordinates:{...coordinate,beat:Number(coordinate.beat)}};
}
