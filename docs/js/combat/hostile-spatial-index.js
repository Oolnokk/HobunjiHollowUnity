// Exact, adaptive broadphase for gameplay-coordinate targeting. No frame callback; native Set membership is authoritative.
// Only ordinary mutable actor x/y data properties are observed. Geometry-based queries must keep their exact collision source.
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.HostileSpatialIndex=api;
})(typeof window!=='undefined'?window:globalThis,function createHostileSpatialIndex() {
  'use strict';
  const START_SIZE=48, STOP_SIZE=24; // Hysteresis: small rosters are cheaper to scan and do not need coordinate observers.
  const HOT_FRAMES=4, COOL_FRAMES=12, RETRY_FRAMES=120; // Sustained demand/retirement hysteresis.
  const hotQueries=size=>size<96?32:16; // Conservative synthetic crossover with additional actor position reads.
  const minSavedScans=size=>size<96?28:14; // Keep the grid only while it saves this many roster-equivalent visits per frame.
  const compareOrder=(a,b)=>a.order-b.order; // Shared comparator for native Set insertion-order parity.
  let current=null,enabled=false,forced=false; // Persisted settings may be applied before the game constructs its roster.
  class SpatialRoster extends Set {
    constructor(cellSize, adaptive) {
      super();
      if (!(cellSize>0) || !Number.isFinite(cellSize)) throw new RangeError('Invalid spatial cell size');
      this.cellSize=cellSize; // Gameplay pixels, shared by all center-based consumers.
      this.enabled=enabled; this.forced=forced; this.adaptive=adaptive; this.active=false;
      this.frameQueries=0; this.frameSavedVisits=0; this.hotFrames=0; this.coolFrames=0; this.retryFrames=0; // Constant-size workload history; no recurring actor scan.
      this.rows=new Map(); // X cell -> Y cell -> actor records; no string keys or per-movement allocations inside a cell.
      this.records=new Map(); // Membership/registration order; the native Set remains authoritative.
      this.unknown=new Set(); // Unobservable, invalid or nonnumeric positions always fail open.
      this.serial=0;
      this.stats={queries:0,indexedQueries:0,linearQueries:0,candidatesReturned:0,linearEquivalent:0,cellMoves:0,activations:0,deactivations:0};
    }
    add(actor) {
      if (!this.active) return super.add(actor); // Native Set fast path while the experiment is disabled or idle.
      if (this.has(actor)) return this;
      super.add(actor);
      this.track(actor);
      return this;
    }
    delete(actor) {
      if (!super.delete(actor)) return false;
      if (this.active) {
        this.untrack(actor);
        if (this.size<=STOP_SIZE) { this.deactivate();this.resetDemand(); }
      }
      return true;
    }
    clear() {
      this.deactivate();
      this.resetDemand();
      super.clear();
    }
    setEnabled(value) {
      this.enabled=value!==false;
      if (!this.enabled) { this.deactivate(); this.resetDemand(); }
      return this.enabled;
    }
    setForced(value) {
      const next=value===true; // Persisted settings may be reapplied without changing the actual mode.
      if (this.forced===next) return next;
      this.forced=next;
      if (!this.forced && this.adaptive) { this.deactivate(); this.resetDemand(); }
      return this.forced;
    }
    resetDemand() {
      this.frameQueries=0;this.frameSavedVisits=0;this.hotFrames=0;this.coolFrames=0;this.retryFrames=0;
    }
    advanceFrame() {
      if (!this.enabled || !this.adaptive || this.forced) return;
      if (this.retryFrames>0) this.retryFrames--;
      if (this.active) {
        this.coolFrames=this.frameSavedVisits<this.size*minSavedScans(this.size)?this.coolFrames+1:0;
        if (this.coolFrames>=COOL_FRAMES) {
          this.deactivate();this.resetDemand();this.retryFrames=RETRY_FRAMES;
        }
      } else {
        this.hotFrames=this.frameQueries>=hotQueries(this.size)&&this.size>=START_SIZE&&!this.retryFrames?Math.min(HOT_FRAMES,this.hotFrames+1):0;
      }
      this.frameQueries=0;this.frameSavedVisits=0;
    }
    activate() {
      if (this.active || !this.enabled) return;
      this.active=true;
      this.stats.activations++;
      for (const actor of this) this.track(actor);
    }
    deactivate() {
      if (!this.active) return;
      for (const actor of this.records.keys()) this.untrack(actor);
      this.rows.clear(); this.unknown.clear(); this.serial=0;
      this.active=false; this.stats.deactivations++;
    }
    track(actor) {
      const record={actor,order:++this.serial,owner:null,bucket:null,cx:0,cy:0}; // One record per registered actor, retired with Set membership.
      this.records.set(actor,record);
      if (!actor || typeof actor!=='object') { this.unknown.add(record); return; }
      let xDesc,yDesc; // Read only ordinary own coordinate descriptors; unusual objects fail open.
      try { xDesc=Object.getOwnPropertyDescriptor(actor,'x');yDesc=Object.getOwnPropertyDescriptor(actor,'y'); }
      catch (_) { this.unknown.add(record);return; }
      // Do not wrap inherited, readonly, existing accessor or nonconfigurable coordinates.
      if (!xDesc?.configurable || !xDesc.writable || !yDesc?.configurable || !yDesc.writable) {
        this.unknown.add(record); return;
      }
      record.x=xDesc.value; record.y=yDesc.value; record.xDesc=xDesc; record.yDesc=yDesc;
      record.getX=function(){return record.x;};
      record.getY=function(){return record.y;};
      record.setX=function(value){
        record.x=value;
        const owner=record.owner;
        if (owner && (!record.bucket || typeof value!=='number' || !(value>=record.minX&&value<record.maxX))) owner.relocate(record);
      };
      record.setY=function(value){
        record.y=value;
        const owner=record.owner;
        if (owner && (!record.bucket || typeof value!=='number' || !(value>=record.minY&&value<record.maxY))) owner.relocate(record);
      };
      try {
        Object.defineProperties(actor,{
          x:{configurable:true,enumerable:xDesc.enumerable,get:record.getX,set:record.setX},
          y:{configurable:true,enumerable:yDesc.enumerable,get:record.getY,set:record.setY},
        });
        record.owner=this;
        this.relocate(record);
      } catch (_) {
        // A special actor/proxy may reject the descriptor change. Restore any installed observer and include it unconditionally.
        this.restoreCoordinates(record);
        this.unknown.add(record);
      }
    }
    restoreCoordinates(record) {
      record.owner=null;
      const actor=record.actor;
      if (!actor || !record.xDesc) return;
      for (const key of ['x','y']) {
        let descriptor; // Proxies that reject descriptor inspection stay on the conservative fallback.
        try { descriptor=Object.getOwnPropertyDescriptor(actor,key); } catch (_) { continue; }
        const getter=key==='x'?record.getX:record.getY;
        const setter=key==='x'?record.setX:record.setY;
        if (descriptor?.get!==getter || descriptor?.set!==setter || !descriptor.configurable) continue;
        try { Object.defineProperty(actor,key,{...(key==='x'?record.xDesc:record.yDesc),value:record[key]}); }
        catch (_) { /* A retired observer is inert even if a special actor rejects restoration. */ }
      }
    }
    untrack(actor) {
      const record=this.records.get(actor);
      if (!record) return;
      this.removeBucket(record);
      this.unknown.delete(record);
      this.restoreCoordinates(record);
      this.records.delete(actor);
    }
    removeBucket(record) {
      const bucket=record.bucket;
      if (!bucket) return;
      bucket.delete(record); record.bucket=null;
      if (!bucket.size) {
        const row=this.rows.get(record.cx);
        row?.delete(record.cy);
        if (row && !row.size) this.rows.delete(record.cx);
      }
    }
    relocate(record) {
      const size=this.cellSize;
      if (!Number.isFinite(record.x)||!Number.isFinite(record.y)) {
        this.removeBucket(record);this.unknown.add(record);return;
      }
      const cx=Math.floor(record.x/size),cy=Math.floor(record.y/size);
      if (!Number.isSafeInteger(cx)||!Number.isSafeInteger(cy)) {
        this.removeBucket(record); this.unknown.add(record); return;
      }
      if (record.bucket && record.cx===cx && record.cy===cy) return;
      if (record.bucket) this.stats.cellMoves++;
      this.removeBucket(record); this.unknown.delete(record);
      let row=this.rows.get(cx);
      if (!row) { row=new Map(); this.rows.set(cx,row); }
      let bucket=row.get(cy);
      if (!bucket) { bucket=new Set(); row.set(cy,bucket); }
      record.cx=cx; record.cy=cy; record.bucket=bucket;
      record.minX=cx*size; record.maxX=(cx+1)*size;
      record.minY=cy*size; record.maxY=(cy+1)*size;
      bucket.add(record);
    }
    linear() {
      this.stats.linearQueries++;
      this.stats.candidatesReturned+=this.size;
      return this;
    }
    querySquare(x,y,radius) {
      this.stats.queries++;
      this.stats.linearEquivalent+=this.size;
      if (!this.enabled || (!this.active && this.size<START_SIZE) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius<0) return this.linear();
      // Guard floating-point boundary rounding; the consumers still own exact circle/cone tests.
      const margin=4*Number.EPSILON*Math.max(1,Math.abs(x),Math.abs(y),radius),size=this.cellSize;
      const x0=Math.floor((x-radius-margin)/size),x1=Math.floor((x+radius+margin)/size);
      const y0=Math.floor((y-radius-margin)/size),y1=Math.floor((y+radius+margin)/size);
      if (!Number.isSafeInteger(x0)||!Number.isSafeInteger(x1)||!Number.isSafeInteger(y0)||!Number.isSafeInteger(y1) || (x1-x0+1)*(y1-y0+1)>this.size/2) return this.linear();
      if(this.adaptive&&!this.forced){
        this.frameQueries++;
        if(!this.active&&(this.hotFrames<HOT_FRAMES||this.retryFrames>0))return this.linear();
      }
      if (!this.active) this.activate();
      // Dense/unobservable populations are still cheaper as a native scan.
      if (this.unknown.size>this.size/2) return this.linear();
      const candidates=[]; // Caller-owned snapshot; nested targeting queries cannot overwrite it.
      for (let cx=x0;cx<=x1;cx++) {
        const row=this.rows.get(cx);
        if (!row) continue;
        for (let cy=y0;cy<=y1;cy++) {
          const bucket=row.get(cy);
          if (bucket) for (const record of bucket) candidates.push(record);
          if (candidates.length+this.unknown.size>this.size/2) return this.linear();
        }
      }
      for (const record of this.unknown) candidates.push(record);
      if(candidates.length>1)candidates.sort(compareOrder); // Same native Set insertion order, including exact tie-breaking.
      this.stats.indexedQueries++;
      if(this.adaptive&&!this.forced)this.frameSavedVisits+=this.size-candidates.length;
      this.stats.candidatesReturned+=candidates.length;
      // Convert the owned snapshot in place; no second array or per-query map callback.
      for(let i=0;i<candidates.length;i++)candidates[i]=candidates[i].actor;
      return candidates;
    }
    snapshot() {
      return {enabled:this.enabled,forced:this.forced,adaptive:this.adaptive,active:this.active,hotFrames:this.hotFrames,coolFrames:this.coolFrames,retryFrames:this.retryFrames,activationQueries:hotQueries(this.size),minSavedScans:minSavedScans(this.size),actors:this.size,tracked:this.records.size-this.unknown.size,unknown:this.unknown.size,columns:this.rows.size,cellSize:this.cellSize,...this.stats};
    }
  }
  return Object.freeze({
    createRoster(cellSize,{adaptive=true}={}) { current=new SpatialRoster(cellSize,adaptive); return current; },
    isEnabled() { return enabled; },
    setEnabled(value) { enabled=value!==false;current?.setEnabled(enabled);return enabled; },
    isForced() { return forced; },
    setForced(value) { forced=value===true;current?.setForced(forced);return forced; },
    debugSnapshot() { return current?.snapshot() || null; },
  });
});
