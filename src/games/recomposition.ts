import * as THREE from 'three';

/**
 * RECOMPOSITION – scomposizione di un monumento 3D (modello originale, senza luci cotte)
 * in 4 fasce orizzontali. Ogni triangolo va nella fascia del suo baricentro: ricomposti,
 * i pezzi combaciano esattamente.
 */
export interface Piece {
  group: THREE.Group;
  /** Quota minima e massima del pezzo, nello spazio del monumento (base a 0). */
  minY: number; maxY: number;
  /** equivalent[k]: ruotato di k·90° il pezzo ha lo stesso aspetto (k = 0 sempre vero). */
  equivalent: boolean[];
  materials: THREE.Material[];
}

export interface Split { pieces: Piece[]; height: number; size: THREE.Vector3; }

/** Copia gli attributi in float (i modelli compressi hanno attributi interi normalizzati). */
function floatGeometry(src: THREE.BufferGeometry, m: THREE.Matrix4): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv', 'color'] as const) {
    const a = src.getAttribute(name) as THREE.BufferAttribute | undefined;
    if (!a) continue;
    const n = a.count, size = a.itemSize, arr = new Float32Array(n * size);
    for (let i = 0; i < n; i++) {
      arr[i * size] = a.getX(i);
      if (size > 1) arr[i * size + 1] = a.getY(i);
      if (size > 2) arr[i * size + 2] = a.getZ(i);
      if (size > 3) arr[i * size + 3] = a.getW(i);
    }
    g.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  g.applyMatrix4(m);
  if (src.index) g.setIndex(Array.from(src.index.array as ArrayLike<number>));
  return g;
}

export function splitMonument(node: THREE.Object3D, parts = 4): Split {
  node.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
  const keepParent = new THREE.Matrix4().copy(node.matrix);   // orientamento del monumento (in piedi, asse Y verticale)
  const meshes: { geo: THREE.BufferGeometry; mats: THREE.Material[]; groups: { start: number; count: number; mi: number }[] }[] = [];
  node.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const m = new THREE.Matrix4().multiplyMatrices(keepParent, new THREE.Matrix4().multiplyMatrices(inv, mesh.matrixWorld));
    const geo = floatGeometry(mesh.geometry, m);
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const count = geo.index ? geo.index.count : geo.getAttribute('position').count;
    const groups = Array.isArray(mesh.material) && mesh.geometry.groups.length
      ? mesh.geometry.groups.map((gr) => ({ start: gr.start, count: Math.min(gr.count, count - gr.start), mi: gr.materialIndex ?? 0 }))
      : [{ start: 0, count, mi: 0 }];
    meshes.push({ geo, mats, groups });
  });

  // ingombro complessivo: base a quota 0, asse verticale al centro
  const box = new THREE.Box3();
  for (const m of meshes) { m.geo.computeBoundingBox(); box.union(m.geo.boundingBox!); }
  const c = box.getCenter(new THREE.Vector3());
  for (const m of meshes) m.geo.translate(-c.x, -box.min.y, -c.z);
  const size = box.getSize(new THREE.Vector3());
  const H = size.y;

  // quote dei tagli: stesso numero di triangoli per fascia, ma nessuna fascia più sottile del 12%
  const ys: number[] = [];
  const pos = (g: THREE.BufferGeometry) => g.getAttribute('position') as THREE.BufferAttribute;
  const idx = (g: THREE.BufferGeometry, i: number) => (g.index ? g.index.getX(i) : i);
  const cy = (g: THREE.BufferGeometry, t: number) => (pos(g).getY(idx(g, t)) + pos(g).getY(idx(g, t + 1)) + pos(g).getY(idx(g, t + 2))) / 3;
  for (const m of meshes) for (const gr of m.groups) for (let t = gr.start; t + 2 < gr.start + gr.count; t += 3) ys.push(cy(m.geo, t));
  ys.sort((a, b) => a - b);
  const cuts: number[] = [];
  const minBand = H * 0.12;
  for (let k = 1; k < parts; k++) {
    let y = ys[Math.floor((ys.length * k) / parts)] ?? (H * k) / parts;
    const lo = (cuts[k - 2] ?? 0) + minBand, hi = H - minBand * (parts - k);
    cuts.push(THREE.MathUtils.clamp(y, lo, Math.max(lo, hi)));
  }
  const lims = [0, ...cuts, H];

  // taglio vero dei triangoli sui piani orizzontali: le fette hanno bordi netti e combaciano
  const pieces: Piece[] = [];
  for (let p = 0; p < parts; p++) pieces.push({ group: new THREE.Group(), minY: lims[p], maxY: lims[p + 1], equivalent: [true, false, false, false], materials: [] });
  const out = new Map<string, { mat: THREE.Material; band: number; layout: [string, number][]; data: number[] }>();
  type V = number[];
  const clip = (poly: V[], y: number, keepAbove: boolean): V[] => {
    const res: V[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const ina = keepAbove ? a[1] >= y : a[1] <= y, inb = keepAbove ? b[1] >= y : b[1] <= y;
      if (ina) res.push(a);
      if (ina !== inb) { const t = (y - a[1]) / (b[1] - a[1]); res.push(a.map((v, k) => v + (b[k] - v) * t)); }
    }
    return res;
  };
  for (const m of meshes) {
    const layout = (['position', 'normal', 'uv', 'color'] as const).filter((n) => m.geo.getAttribute(n)).map((n) => [n, m.geo.getAttribute(n).itemSize] as [string, number]);
    const vert = (i: number): V => {
      const v: number[] = [];
      for (const [n, sz] of layout) { const at = m.geo.getAttribute(n); v.push(at.getX(i)); if (sz > 1) v.push(at.getY(i)); if (sz > 2) v.push(at.getZ(i)); if (sz > 3) v.push(at.getW(i)); }
      return v;
    };
    for (const gr of m.groups) {
      const src = m.mats[gr.mi] ?? m.mats[0];
      for (let t = gr.start; t + 2 < gr.start + gr.count; t += 3) {
        const tri = [vert(idx(m.geo, t)), vert(idx(m.geo, t + 1)), vert(idx(m.geo, t + 2))];
        const y0 = Math.min(tri[0][1], tri[1][1], tri[2][1]), y1 = Math.max(tri[0][1], tri[1][1], tri[2][1]);
        for (let p = 0; p < parts; p++) {
          const lo = lims[p], hi = lims[p + 1];
          if (y0 > hi || (y1 <= lo && p > 0)) continue;   // un triangolo piatto sul taglio va nella fascia sotto
          let poly = tri;
          if (y0 < lo) poly = clip(poly, lo, true);
          if (y1 > hi) poly = clip(poly, hi, false);
          if (poly.length < 3) continue;
          const key = `${p}|${src.uuid}|${layout.map((l) => l[0]).join()}`;
          let o = out.get(key);
          if (!o) { o = { mat: src, band: p, layout, data: [] }; out.set(key, o); }
          for (let k = 1; k + 1 < poly.length; k++) o.data.push(...poly[0], ...poly[k], ...poly[k + 1]);
        }
      }
    }
  }
  const matClones: Map<THREE.Material, THREE.Material>[] = Array.from({ length: parts }, () => new Map());
  for (const o of out.values()) {
    const stride = o.layout.reduce((s, l) => s + l[1], 0), n = o.data.length / stride;
    const g = new THREE.BufferGeometry();
    let off = 0;
    for (const [name, sz] of o.layout) {
      const arr = new Float32Array(n * sz);
      for (let i = 0; i < n; i++) for (let k = 0; k < sz; k++) arr[i * sz + k] = o.data[i * stride + off + k];
      g.setAttribute(name, new THREE.BufferAttribute(arr, sz));
      off += sz;
    }
    if (g.getAttribute('normal')) { const nn = g.getAttribute('normal'); const v = new THREE.Vector3(); for (let i = 0; i < nn.count; i++) { v.fromBufferAttribute(nn, i).normalize(); nn.setXYZ(i, v.x, v.y, v.z); } }
    else g.computeVertexNormals();
    let mat = matClones[o.band].get(o.mat);
    if (!mat) { mat = o.mat.clone(); mat.side = THREE.DoubleSide; matClones[o.band].set(o.mat, mat); pieces[o.band].materials.push(mat); }
    const mesh = new THREE.Mesh(g, mat);
    mesh.userData.piece = o.band;
    pieces[o.band].group.add(mesh);
  }

  // simmetrie: un pezzo che ruotato di 90°/180° resta uguale non deve contare come sbagliato
  for (const piece of pieces) {
    const pts: THREE.Vector3[] = [];
    piece.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const pa = mesh.geometry.getAttribute('position');
      const step = Math.max(1, Math.floor(pa.count / 600));
      for (let v = 0; v < pa.count; v += step) pts.push(new THREE.Vector3(pa.getX(v), pa.getY(v), pa.getZ(v)));
    });
    if (pts.length < 4) { piece.equivalent = [true, true, true, true]; continue; }
    const b = new THREE.Box3().setFromPoints(pts);
    const diag = b.getSize(new THREE.Vector3()).length();
    const cell = diag * 0.03;
    const grid = new Map<string, THREE.Vector3[]>();
    const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
    for (const v of pts) {
      const k = key(Math.floor(v.x / cell), Math.floor(v.y / cell), Math.floor(v.z / cell));
      (grid.get(k) ?? grid.set(k, []).get(k)!).push(v);
    }
    const nearest = (q: THREE.Vector3) => {
      const gx = Math.floor(q.x / cell), gy = Math.floor(q.y / cell), gz = Math.floor(q.z / cell);
      let best = cell * 2;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++)
        for (const v of grid.get(key(gx + dx, gy + dy, gz + dz)) ?? []) best = Math.min(best, v.distanceTo(q));
      return best;
    };
    for (let k = 1; k < 4; k++) {
      const a = (k * Math.PI) / 2, cs = Math.cos(a), sn = Math.sin(a);
      let sum = 0;
      for (const v of pts) sum += nearest(new THREE.Vector3(v.x * cs + v.z * sn, v.y, -v.x * sn + v.z * cs));
      piece.equivalent[k] = sum / pts.length < diag * 0.012;
    }
  }
  return { pieces, height: H, size };
}

/** Disposizione dei pezzi: ordine nella pila (slot → pezzo) e rotazione di ciascun pezzo (in quarti di giro). */
export class Puzzle {
  order: number[] = [];
  rot: number[] = [];
  constructor(private split: Split, withRotation: boolean) {
    const n = split.pieces.length;
    do {
      this.order = [...Array(n).keys()];
      for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [this.order[i], this.order[j]] = [this.order[j], this.order[i]]; }
      this.rot = split.pieces.map((p) => {
        if (!withRotation) return 0;
        const wrong = [1, 2, 3].filter((k) => !p.equivalent[k]);
        return wrong.length && Math.random() < 0.75 ? wrong[Math.floor(Math.random() * wrong.length)] : 0;
      });
    } while (this.solved || this.order.every((p, s) => p === s));   // almeno uno fuori posto nella pila
  }

  /** Mosse minime: scambi per riordinare + tocchi di rotazione (ogni tocco = 90°). */
  get minMoves() {
    let swaps = 0;
    const seen = new Set<number>();
    for (let i = 0; i < this.order.length; i++) {
      if (seen.has(i)) continue;
      let len = 0, j = i;
      while (!seen.has(j)) { seen.add(j); j = this.order[j]; len++; }
      swaps += len - 1;
    }
    const taps = this.rot.reduce((s, r, p) => {
      let t = 0;
      while (!this.split.pieces[p].equivalent[(r + t) % 4]) t++;
      return s + t;
    }, 0);
    return swaps + taps;
  }

  slotOf(piece: number) { return this.order.indexOf(piece); }
  swap(a: number, b: number) { const sa = this.slotOf(a), sb = this.slotOf(b); this.order[sa] = b; this.order[sb] = a; }
  rotate(piece: number) { this.rot[piece] = (this.rot[piece] + 1) % 4; }
  pieceOk(p: number) { return this.order[p] === p && this.split.pieces[p].equivalent[this.rot[p] % 4]; }
  get solved() { return this.split.pieces.every((_, p) => this.pieceOk(p)); }
}
