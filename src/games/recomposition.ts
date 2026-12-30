import * as THREE from 'three';

/**
 * RECOMPOSITION – dal modello originale di un monumento (senza luci cotte) si staccano
 * alcune parti significative (torre, tetto, portale…), riconosciute dal nome delle mesh.
 * Il resto è il corpo centrale, su cui il giocatore deve ricollocarle.
 */
export interface ParteDef { nome: string; match: string; }

export interface Part {
  nome: string;
  group: THREE.Group;
  /** Ingombro della parte al suo posto, nello spazio del monumento (base a 0, asse al centro). */
  box: THREE.Box3;
  home: THREE.Vector3;
  materials: THREE.Material[];
}

export interface Split { body: THREE.Group; parts: Part[]; size: THREE.Vector3; }

export function splitMonument(node: THREE.Object3D, defs: ParteDef[]): Split {
  node.updateMatrixWorld(true);
  const toNode = new THREE.Matrix4().copy(node.matrix).multiply(new THREE.Matrix4().copy(node.matrixWorld).invert());
  const res = defs.map((d) => new RegExp(d.match, 'i'));
  const items: { mesh: THREE.Mesh; m: THREE.Matrix4; part: number }[] = [];
  node.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    // nome della mesh e dei gruppi che la contengono, fino al monumento
    const names: string[] = [];
    for (let p: THREE.Object3D | null = mesh; p && p !== node; p = p.parent) names.push(p.name);
    const part = res.findIndex((r) => names.some((n) => r.test(n)));
    items.push({ mesh, m: new THREE.Matrix4().multiplyMatrices(toNode, mesh.matrixWorld), part });
  });

  // ingombro complessivo: base a quota 0, asse verticale al centro
  const box = new THREE.Box3();
  for (const it of items) {
    if (!it.mesh.geometry.boundingBox) it.mesh.geometry.computeBoundingBox();
    box.union(it.mesh.geometry.boundingBox!.clone().applyMatrix4(it.m));
  }
  const c = box.getCenter(new THREE.Vector3());
  const shift = new THREE.Matrix4().makeTranslation(-c.x, -box.min.y, -c.z);

  const body = new THREE.Group();
  const parts: Part[] = defs.map((d) => ({ nome: d.nome, group: new THREE.Group(), box: new THREE.Box3(), home: new THREE.Vector3(), materials: [] }));
  const clones: Map<THREE.Material, THREE.Material>[] = defs.map(() => new Map());
  for (const it of items) {
    let mat = it.mesh.material as THREE.Material | THREE.Material[];
    if (it.part >= 0) {
      const one = (m: THREE.Material) => {
        let cl = clones[it.part].get(m);
        if (!cl) { cl = m.clone(); clones[it.part].set(m, cl); parts[it.part].materials.push(cl); }
        return cl;
      };
      mat = Array.isArray(mat) ? mat.map(one) : one(mat);
    }
    const mesh = new THREE.Mesh(it.mesh.geometry, mat);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.multiplyMatrices(shift, it.m);
    mesh.userData.part = it.part;
    (it.part >= 0 ? parts[it.part].group : body).add(mesh);
  }
  // ogni parte ruota e si sposta attorno al proprio centro
  for (const p of parts) {
    p.group.updateMatrixWorld(true);
    p.box.setFromObject(p.group);
    p.home.copy(p.box.getCenter(new THREE.Vector3()));
    const back = new THREE.Matrix4().makeTranslation(-p.home.x, -p.home.y, -p.home.z);
    for (const ch of p.group.children) ch.matrix.premultiply(back);
    p.group.position.copy(p.home);
  }
  return { body, parts: parts.filter((p) => p.group.children.length), size: box.getSize(new THREE.Vector3()) };
}
