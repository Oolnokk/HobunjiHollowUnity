// House balconies: author-time face generation shared with the exported piece renderer.
// The top deck is a reachable support; only its exposed footprint edges receive rails.
(function (global) {
  'use strict';
  if (global.HouseBalconies) return;
  const number = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const cellKey = (x, y) => x + ',' + y;
  const valid = cell => Number.isInteger(cell?.x) && Number.isInteger(cell?.y);

  function normalize(piece) {
    const tile = Math.max(.05, number(piece?.tileSize, 1)); // Used for every face and perimeter measurement.
    const ground = number(piece?.base?.groundY, 0); // Bottom datum of the owning building.
    const wallTop = ground + Math.max(.05, number(piece?.base?.height, 1.4)); // Wall-height mode resolves here, not at runtime from an unrelated roof.
    return (Array.isArray(piece?.balconies) ? piece.balconies : []).map((entry, index) => {
      const cells = [...new Map((entry?.cells || []).filter(valid).map(c => [cellKey(c.x, c.y), {x:c.x,y:c.y}])).values()]; // Deduplicated authored footprint.
      const height = entry?.heightMode === 'wall' ? wallTop : number(entry?.height, wallTop); // Deck top in piece-local Y.
      return {
        id: String(entry?.id || 'balcony_' + index), cells, height, tile,
        deckThickness: Math.max(.08, Math.min(.6, number(entry?.deckThickness, Math.max(.08, tile * .12)))), // Optional deck depth fits rounded log courses.
        railHeight: Math.max(.25, Math.min(2, number(entry?.railHeight, .46))),
        railings: entry?.railings !== false,
        tower: entry?.tower === true, // Walls from the building's wall top up to the deck, so it rises through the roof.
        wallTop,
        style: entry?.style === 'tankan' ? 'tankan' : 'timber', // Tankan: the forts' stone parapet, boarded deck and timber canopy.
        access: entry?.access || null, // A furniture/interior interaction handles the climb; the deck does not create a ground stair.
      };
    }).filter(entry => entry.cells.length);
  }

  function generateFaces(piece) {
    const balconies = normalize(piece);
    const faces = [];
    let nextId = 1;
    const grid = Math.max(1, number(piece?.gridSize, 18)); // Converts painted grid cells to local geometry coordinates.
    const cellRect = (x, y, tile) => ({
      x0: (x-grid/2)*tile, x1: (x+1-grid/2)*tile,
      z0: (y-grid/2)*tile, z1: (y+1-grid/2)*tile
    });
    function face(tag, vertices, detail) {
      faces.push(Object.assign({ id:'balcony_generated_'+nextId++, tag, v:vertices,
        balconyGenerated:true, color:null }, detail || {}));
    }
    function box(x0, x1, y0, y1, z0, z1, type, id) {
      const p = (x,y,z) => [x,y,z], detail = {extensionType:'balcony',balconyId:id,extensionFace:type};
      face('railing', [p(x0,y1,z0),p(x1,y1,z0),p(x1,y1,z1),p(x0,y1,z1)], detail);
      face('railing', [p(x0,y0,z1),p(x1,y0,z1),p(x1,y0,z0),p(x0,y0,z0)], detail);
      face('railing', [p(x0,y0,z0),p(x1,y0,z0),p(x1,y1,z0),p(x0,y1,z0)], detail);
      face('railing', [p(x1,y0,z0),p(x1,y0,z1),p(x1,y1,z1),p(x1,y1,z0)], detail);
      face('railing', [p(x1,y0,z1),p(x0,y0,z1),p(x0,y1,z1),p(x1,y1,z1)], detail);
      face('railing', [p(x0,y0,z1),p(x0,y0,z0),p(x0,y1,z0),p(x0,y1,z1)], detail);
    }
    for (const balcony of balconies) {
      const occupied = new Set(balcony.cells.map(c=>cellKey(c.x,c.y))); // Neighbor test for open deck edges and rail placement.
      const boundary = [];
      const y = balcony.height, thickness = balcony.deckThickness; // Preserve the walkable surface; fit only its underside.
      const tankan = balcony.style==='tankan';
      for (const cell of balcony.cells) {
        const r = cellRect(cell.x,cell.y,balcony.tile);
        const meta = {extensionType:'balcony',balconyId:balcony.id,extensionFace:'top',sourceTile:{x:cell.x,y:cell.y}};
        face('balcony',[ [r.x0,y,r.z1],[r.x1,y,r.z1],[r.x1,y,r.z0],[r.x0,y,r.z0] ],tankan?{...meta,hidden:true}:meta); // Boards replace it in the game; it still carries walkers.
        face('balcony',[ [r.x0,y-thickness,r.z0],[r.x1,y-thickness,r.z0],[r.x1,y-thickness,r.z1],[r.x0,y-thickness,r.z1] ],
          {...meta,extensionFace:'underside'});
        for (const [dx,dz,side] of [[0,-1,'north'],[0,1,'south'],[-1,0,'west'],[1,0,'east']]) {
          if (occupied.has(cellKey(cell.x+dx,cell.y+dz))) continue;
          let a,b;
          if (side==='north') { a=[r.x0,r.z0]; b=[r.x1,r.z0]; }
          if (side==='south') { a=[r.x0,r.z1]; b=[r.x1,r.z1]; }
          if (side==='west') { a=[r.x0,r.z0]; b=[r.x0,r.z1]; }
          if (side==='east') { a=[r.x1,r.z0]; b=[r.x1,r.z1]; }
          face('balcony',[[a[0],y-thickness,a[1]],[b[0],y-thickness,b[1]],[b[0],y,b[1]],[a[0],y,a[1]]],
            {...meta,extensionFace:side});
          boundary.push({side,a,b});
        }
      }
      const hatch=balcony.access?.openingTile; // Interior ladder's ceiling cap projects onto this exterior roof tile.
      if(valid(hatch) && occupied.has(cellKey(hatch.x,hatch.y))){
        const r=cellRect(hatch.x,hatch.y,balcony.tile),inset=balcony.tile*.08;
        face('doorOpening',[[r.x0+inset,y+.006,r.z1-inset],[r.x1-inset,y+.006,r.z1-inset],
          [r.x1-inset,y+.006,r.z0+inset],[r.x0+inset,y+.006,r.z0+inset]],
          {extensionType:'balcony',balconyId:balcony.id,extensionFace:'hatch',sourceTile:{x:hatch.x,y:hatch.y}});
      }
      const shaftTop = y - thickness;
      const towerRuns = balcony.tower && shaftTop > balcony.wallTop + .01;
      if (!balcony.railings && !towerRuns && !tankan) continue;
      // Merge collinear neighboring exposed edges into one beam per straight run.
      const runs = [];
      for (const side of ['north','south','west','east']) {
        const edges = boundary.filter(e=>e.side===side).map(e=>{
          const horizontal=side==='north'||side==='south';
          return {fixed:horizontal?e.a[1]:e.a[0],lo:horizontal?e.a[0]:e.a[1],hi:horizontal?e.b[0]:e.b[1],horizontal};
        }).sort((a,b)=>a.fixed-b.fixed||a.lo-b.lo);
        for (const e of edges) {
          const last = runs[runs.length-1];
          if(last?.side===side && last.fixed===e.fixed && Math.abs(last.hi-e.lo)<.00001) last.hi=e.hi;
          else runs.push({...e,side});
        }
      }
      if (towerRuns) {
        // Timber decks overhang their wall bricks; Tankan masonry meets the deck edge and batters outward below.
        const inset = tankan ? 0 : balcony.tile*.14;
        const flare = tankan ? balcony.tile*.25 : 0; // Same batter as the ruined forts.
        for (const run of runs) {
          const horizontal = run.side==='north'||run.side==='south';
          const out = run.side==='north'||run.side==='west' ? -1 : 1;
          // A run end turns inward at an outer corner and outward at an inner (L-shaped) one.
          const cornerShift = (at, along) => {
            const i = Math.round(at/balcony.tile + grid/2) - (along<0 ? 1 : 0);
            const j = Math.round(run.fixed/balcony.tile + grid/2) - (out<0 ? 1 : 0);
            return occupied.has(horizontal?cellKey(i,j):cellKey(j,i)) ? -inset : inset;
          };
          const lo = run.lo+cornerShift(run.lo,-1), hi = run.hi-cornerShift(run.hi,1), fixed = run.fixed-out*inset;
          // Outward-facing winding, matching authored walls: bottom-right, top-right, top-left, bottom-left.
          const [right,left] = run.side==='south'||run.side==='west' ? [hi,lo] : [lo,hi];
          const at = (d,h) => horizontal ? [d,h,fixed] : [fixed,h,d];
          const foot = d => { // Ground end of the batter: out from the wall, and along it at corners.
            const along = d + (d===lo?-flare:flare), across = fixed + out*flare;
            return horizontal ? [along,balcony.wallTop,across] : [across,balcony.wallTop,along];
          };
          face('wall',[foot(right),at(right,shaftTop),at(left,shaftTop),foot(left)],
            {extensionType:'balcony',balconyId:balcony.id,extensionFace:'tower_'+run.side});
        }
      }
      if (tankan) {
        // The forts' parapet height, but corbelled out past the deck: on a 2x2 tower an
        // inboard one leaves almost nowhere to stand once the bricks protrude.
        const high = balcony.tile*.45, inside = balcony.tile*.14, outside = balcony.tile*.36;
        // Masonry from the deck underside, so the boarded edge is faced in stone.
        const base = y - thickness, top = y + high;
        for (const run of runs) {
          const horizontal = run.side==='north'||run.side==='south';
          const out = run.side==='north'||run.side==='west' ? -1 : 1;
          const edge = run.fixed + out*outside, inner = run.fixed + out*inside;
          const at = (d,h,f) => horizontal ? [d,h,f] : [f,h,d];
          const faceFrom = reach => run.side==='south'||run.side==='west' ? [run.hi+reach,run.lo-reach] : [run.lo-reach,run.hi+reach];
          const [right,left] = faceFrom(outside), [innerRight,innerLeft] = faceFrom(inside); // Lengths close the corners.
          const detail = {extensionType:'balcony',balconyId:balcony.id,extensionFace:'parapet_'+run.side};
          const quad = (f,from,to,low,up) => [at(from,low,f),at(from,up,f),at(to,up,f),at(to,low,f)];
          face('wall',quad(edge,right,left,base,top),detail);
          face('wall',quad(inner,innerLeft,innerRight,y,top),detail);
          face('wall',[at(left,top,edge),at(right,top,edge),at(innerRight,top,inner),at(innerLeft,top,inner)],detail); // Cap stones.
          const stop = run.fixed; // Walkers stop at the deck edge.
          face('railing',quad(stop,run.side==='south'||run.side==='west'?run.lo:run.hi,run.side==='south'||run.side==='west'?run.hi:run.lo,y,top),{...detail,hidden:true});
        }
        continue;
      }
      if (!balcony.railings) continue;
      const rail = Math.max(.055,balcony.tile*.09);
      const top = y+balcony.railHeight, mid = y+balcony.railHeight*.53;
      const postPositions = new Set(); // Avoid duplicated corner posts where two runs meet.
      for (const run of runs) {
        const half=rail/2;
        if (run.horizontal) {
          box(run.lo,run.hi,top-rail,top,run.fixed-half,run.fixed+half,'rail',balcony.id);
          box(run.lo,run.hi,mid-rail/2,mid+rail/2,run.fixed-half,run.fixed+half,'rail',balcony.id);
        } else {
          box(run.fixed-half,run.fixed+half,top-rail,top,run.lo,run.hi,'rail',balcony.id);
          box(run.fixed-half,run.fixed+half,mid-rail/2,mid+rail/2,run.lo,run.hi,'rail',balcony.id);
        }
        for(const distance of [run.lo,run.hi]){
          const x=run.horizontal?distance:run.fixed, z=run.horizontal?run.fixed:distance;
          postPositions.add(x+','+z);
        }
      }
      for(const entry of postPositions){
        const [x,z]=entry.split(',').map(Number),half=rail*.7;
        box(x-half,x+half,y,top,z-half,z+half,'post',balcony.id);
      }
    }
    return faces;
  }

  // Game-only dressing for Tankan balconies: the ruined forts' boarded deck and
  // their timber-framed shingle canopy, kept whole. Built in piece-local space.
  function decorate(THREE, piece, transformPoint) {
    const group = new THREE.Group(); group.name = 'TankanBalconyDressing';
    for (const balcony of normalize(piece)) {
      if (balcony.style!=='tankan') continue;
      const half = Math.max(1, number(piece?.gridSize, 18))/2;
      const xs = balcony.cells.map(c=>c.x), ys = balcony.cells.map(c=>c.y); // Canopy and deck assume a rectangle.
      const x0 = Math.min(...xs)-half, x1 = Math.max(...xs)+1-half, z0 = Math.min(...ys)-half, z1 = Math.max(...ys)+1-half;
      const y = balcony.height, t = balcony.tile;
      if (global.JuryRiggedWalls) group.add(global.JuryRiggedWalls.buildGroup(THREE,
        [{id:balcony.id+'_deck',corners:[[x0*t,y-.035,z1*t],[x1*t,y-.035,z1*t],[x1*t,y-.035,z0*t],[x0*t,y-.035,z0*t]]}],
        {seed:1, decks:true, jitter:.12}));
      if (global.RuinedFortCanopy && global.HousePieces?.roofPlan && t===1) group.add(global.RuinedFortCanopy.build(THREE,
        [{id:balcony.id,col:x0,row:z0,w:x1-x0,h:z1-z0,top:y,tilt:{sx:0,sz:0,cx:0,cz:0}}], ()=>.5, {intact:true, postHeight:1.8, roofHeight:.7, shingleLength:.75})); // Lower than a fort's: a town watchtower.
    }
    const o = transformPoint([0,0,0]), ex = transformPoint([1,0,0]), ez = transformPoint([0,0,1]); // Rigid placement of the owning house.
    group.matrix.set(ex[0]-o[0],0,ez[0]-o[0],o[0], 0,1,0,o[1], ex[2]-o[2],0,ez[2]-o[2],o[2], 0,0,0,1);
    group.matrixAutoUpdate = false;
    return group;
  }

  function regenerate(piece) {
    if (!piece?.base || !Array.isArray(piece.base.faces)) return piece;
    const source = piece.base.faces.filter(face=>!face.balconyGenerated
      && !(piece.roof?.style==='flat-balcony' && (face.tag==='roof' || face.roofRidgeCap))); // Preserve non-roof walls, doors, entry tunnels, wraparound porches.
    piece.base.faces = source.concat(generateFaces(piece));
    return piece;
  }

  global.HouseBalconies = Object.freeze({normalize,generateFaces,regenerate,decorate});
})(typeof window !== 'undefined' ? window : globalThis);
