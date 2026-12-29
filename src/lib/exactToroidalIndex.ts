// ISIL-1.1 — Copyright (c) 2026 ItsNotAILABS. All Rights Reserved.
/** Exact branch-and-bound for the native degree-profile TMN metric (not semantic embeddings). */
export interface IndexCoordinate {theta:number;phi:number;rho:number;ring:number;beat:number}
export interface IndexWeights {theta:number;phi:number;rho:number;ring:number;beat:number}
export interface ScoredMemoryId {id:string;distance:number}
export interface ExactKnnStats {
  eligibleMemories:number;candidateCells:number;visitedCells:number;distanceEvaluations:number;prunedCells:number
}
export interface ExactKnnResult {results:ScoredMemoryId[];stats:ExactKnnStats}
const WIDTH=30, THETA_MAX=360, PHI_MAX=180, RINGS=12;

export function validateIndexCoordinate(c:IndexCoordinate):void {
  if(!c||!Number.isFinite(c.theta)||c.theta<0||c.theta>=THETA_MAX||
    !Number.isFinite(c.phi)||c.phi<0||c.phi>PHI_MAX||
    !Number.isFinite(c.rho)||c.rho<1||
    !Number.isSafeInteger(c.ring)||c.ring<1||c.ring>RINGS||
    !Number.isSafeInteger(c.beat)||c.beat<0||Object.is(c.beat,-0))
    throw new Error("coordinate outside exact navigator degree profile");
}
function validateRing(r:number):void{
  if(!Number.isSafeInteger(r)||r<1||r>RINGS)throw new Error("invalid ring filter");
}
function cellId(c:IndexCoordinate):number{
  // The native phi endpoint 180 belongs to the final closed cell, where
  // the wrap-aware lower bound recognizes its distance to zero.
  return Math.floor(c.theta/WIDTH)*6+Math.min(5,Math.floor(c.phi/WIDTH));
}
function cmpDistance(a:number,b:number):number{return a<b?-1:a>b?1:0}
export function compareScored(a:ScoredMemoryId,b:ScoredMemoryId):number{
  const d=cmpDistance(a.distance,b.distance);
  // Code unit order, no environment-dependent locale or Infinity-Infinity subtraction.
  return d||(a.id<b.id?-1:a.id>b.id?1:0);
}
interface Entry {id:string;coordinate:IndexCoordinate}
interface Bounds {
  thetaMin:number;thetaMax:number;phiMin:number;phiMax:number;
  rhoMin:number;rhoMax:number;beatMin:number;beatMax:number;ringMask:number
}
function startBounds(c:IndexCoordinate):Bounds{
  return {thetaMin:c.theta,thetaMax:c.theta,phiMin:c.phi,phiMax:c.phi,
    rhoMin:c.rho,rhoMax:c.rho,beatMin:c.beat,beatMax:c.beat,ringMask:1<<(c.ring-1)};
}
function extend(b:Bounds,c:IndexCoordinate):void{
  b.thetaMin=Math.min(b.thetaMin,c.theta);b.thetaMax=Math.max(b.thetaMax,c.theta);
  b.phiMin=Math.min(b.phiMin,c.phi);b.phiMax=Math.max(b.phiMax,c.phi);
  b.rhoMin=Math.min(b.rhoMin,c.rho);b.rhoMax=Math.max(b.rhoMax,c.rho);
  b.beatMin=Math.min(b.beatMin,c.beat);b.beatMax=Math.max(b.beatMax,c.beat);
  b.ringMask|=1<<(c.ring-1);
}
class Bucket{
  readonly entries=new Map<string,Entry>();
  private cached:Bounds|undefined;
  private dirty=false;
  add(e:Entry):void{
    this.entries.set(e.id,e);
    if(!this.dirty){
      if(this.cached)extend(this.cached,e.coordinate);
      else this.cached=startBounds(e.coordinate);
    }
  }
  delete(id:string):void{
    if(this.entries.delete(id))this.dirty=true;
  }
  bounds():Bounds{
    if(this.dirty||!this.cached){
      this.cached=undefined;
      for(const e of this.entries.values()){
        if(this.cached)extend(this.cached,e.coordinate);
        else this.cached=startBounds(e.coordinate);
      }
      this.dirty=false;
    }
    if(!this.cached)throw new Error("empty index bucket");
    return this.cached;
  }
}
class Cell{
  readonly all=new Bucket();
  readonly rings=new Map<number,Bucket>();
  add(e:Entry):void{
    this.all.add(e);
    let b=this.rings.get(e.coordinate.ring);
    if(!b){b=new Bucket();this.rings.set(e.coordinate.ring,b);}
    b.add(e);
  }
  delete(e:Entry):void{
    this.all.delete(e.id);
    const b=this.rings.get(e.coordinate.ring);
    if(!b)throw new Error("index ring invariant");
    b.delete(e.id);
    if(!b.entries.size)this.rings.delete(e.coordinate.ring);
  }
}
function angular(a:number,b:number,max:number):number{
  const diff=Math.abs(a-b);
  return Math.min(diff,max-diff);
}
function circularLower(q:number,lo:number,hi:number,max:number):number{
  // If the anchor is outside the populated angular interval, its circular
  // distance to any point in that interval is at least one endpoint distance.
  return q>=lo&&q<=hi?0:Math.min(angular(q,lo,max),angular(q,hi,max));
}
function linearLower(q:number,lo:number,hi:number):number{
  return q<lo?Math.abs(q-lo):q>hi?Math.abs(q-hi):0;
}
function ringLower(q:number,mask:number):number{
  if(mask&(1<<(q-1)))return 0;
  let min=RINGS;
  for(let r=1;r<=RINGS;r++)if(mask&(1<<(r-1))){
    const d=Math.abs(q-r);min=Math.min(min,d,RINGS-d);
  }
  return min;
}
function lowerBound(q:IndexCoordinate,b:Bounds,w:IndexWeights):number{
  const t=circularLower(q.theta,b.thetaMin,b.thetaMax,THETA_MAX);
  const p=circularLower(q.phi,b.phiMin,b.phiMax,PHI_MAX);
  const r=linearLower(q.rho,b.rhoMin,b.rhoMax);
  const ring=ringLower(q.ring,b.ringMask);
  const beat=linearLower(q.beat,b.beatMin,b.beatMax);
  // Same nonnegative operations/order as native toroidalDistance. Each
  // component is a lower bound, so monotone binary64 operations preserve
  // the bound. Conservatively visit any overflowed bound (distance may be Infinity).
  const d=Math.sqrt(w.theta*t*t+w.phi*p*p+w.rho*r*r+w.ring*ring*ring+w.beat*beat*beat);
  return Number.isFinite(d)?d:0;
}
class TopK{
  private readonly heap:ScoredMemoryId[]=[];
  constructor(private readonly limit:number){}
  get size():number{return this.heap.length}
  get worst():number{return this.heap[0]?.distance??Infinity}
  consider(e:ScoredMemoryId):void{
    if(!this.limit)return;
    const h=this.heap;
    if(h.length<this.limit){
      h.push(e);let i=h.length-1;
      while(i>0){
        const p=Math.floor((i-1)/2);if(compareScored(h[i],h[p])<=0)break;
        [h[i],h[p]]=[h[p],h[i]];i=p;
      }
      return;
    }
    if(compareScored(e,h[0])>=0)return;
    h[0]=e;let i=0;
    for(;;){
      const l=i*2+1,r=l+1;
      if(l>=h.length)break;
      const child=r<h.length&&compareScored(h[r],h[l])>0?r:l;
      if(compareScored(h[child],h[i])<=0)break;
      [h[i],h[child]]=[h[child],h[i]];i=child;
    }
  }
  sorted():ScoredMemoryId[]{return this.heap.slice().sort(compareScored)}
}

/**
 * The metric and weights must be the matching native TMN degree-profile
 * toroidalDistance and DISTANCE_WEIGHTS. Coordinates are stored as immutable
 * copies, with all writes fenced through insert/delete. No arbitrary metric
 * may be substituted while retaining lower-bound claims.
 */
export class ExactToroidalIndex{
  private readonly cells=new Map<number,Cell>();
  private readonly locations=new Map<string,{cell:number;entry:Entry}>();
  private readonly weights:IndexWeights;
  constructor(private readonly distance:(a:IndexCoordinate,b:IndexCoordinate)=>number, weights:IndexWeights){
    this.weights={...weights};
    const w=this.weights;
    if(![w.theta,w.phi,w.rho,w.ring,w.beat].every(x=>Number.isFinite(x)&&x>0))
      throw new Error("invalid native metric weights");
  }
  get size():number{return this.locations.size}
  insert(id:string,coordinate:IndexCoordinate):void{
    if(typeof id!=="string"||!id||id.length>1024||this.locations.has(id))throw new Error("invalid or duplicate index id");
    const copied={theta:coordinate.theta,phi:coordinate.phi,rho:coordinate.rho,ring:coordinate.ring,beat:coordinate.beat};
    validateIndexCoordinate(copied);
    const entry={id,coordinate:Object.freeze(copied)};
    const key=cellId(entry.coordinate);
    let cell=this.cells.get(key);
    if(!cell){cell=new Cell();this.cells.set(key,cell);}
    cell.add(entry);this.locations.set(id,{cell:key,entry});
  }
  delete(id:string):boolean{
    const found=this.locations.get(id);
    if(!found)return false;
    const cell=this.cells.get(found.cell);
    if(!cell)throw new Error("index cell invariant");
    cell.delete(found.entry);this.locations.delete(id);
    if(!cell.all.entries.size)this.cells.delete(found.cell);
    return true;
  }
  search(anchor:IndexCoordinate,k:number,ringFilter?:number):ExactKnnResult{
    // Snapshot once so all bounds and distance calls refer to one query state.
    anchor={theta:anchor.theta,phi:anchor.phi,rho:anchor.rho,ring:anchor.ring,beat:anchor.beat};
    validateIndexCoordinate(anchor);
    if(!Number.isSafeInteger(k)||k<0||Object.is(k,-0))throw new Error("invalid k");
    if(ringFilter!==undefined)validateRing(ringFilter);
    const stats:ExactKnnStats={eligibleMemories:0,candidateCells:0,visitedCells:0,distanceEvaluations:0,prunedCells:0};
    const queue:Array<{key:number;bucket:Bucket;bound:number}>=[];
    for(const [key,cell] of this.cells){
      const bucket=ringFilter===undefined?cell.all:cell.rings.get(ringFilter);
      if(!bucket?.entries.size)continue;
      stats.eligibleMemories+=bucket.entries.size;
      queue.push({key,bucket,bound:k?lowerBound(anchor,bucket.bounds(),this.weights):0});
    }
    stats.candidateCells=queue.length;
    if(!k||!stats.eligibleMemories){stats.prunedCells=queue.length;return {results:[],stats};}
    const limit=Math.min(k,stats.eligibleMemories);
    queue.sort((a,b)=>cmpDistance(a.bound,b.bound)||a.key-b.key);
    const best=new TopK(limit);
    for(const item of queue){
      // Strict inequality is essential: tied distances can have a smaller ID.
      if(best.size===limit&&item.bound>best.worst)break;
      stats.visitedCells++;
      for(const e of item.bucket.entries.values()){
        const d=this.distance(anchor,e.coordinate);
        if(Number.isNaN(d)||d<0)throw new Error("invalid native distance");
        stats.distanceEvaluations++;
        best.consider({id:e.id,distance:d});
      }
    }
    stats.prunedCells=stats.candidateCells-stats.visitedCells;
    return {results:best.sorted(),stats};
  }
}
