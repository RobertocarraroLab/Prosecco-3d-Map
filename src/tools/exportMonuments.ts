import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { MonumentsLayer } from '../layers/monuments';
import { CONFIG } from '../config';

/**
 * Solo per uso interno (build con VITE_EXPORT): esporta i monumenti per la cottura delle luci in Blender.
 * Ogni monumento è un nodo con il nome originale; le parti sono unite in due mesh (muri e tetti),
 * con i vertici nello spazio del pivot del monumento (orientato come il mondo, scala del modello).
 */
export async function exportMonuments(monuments: MonumentsLayer): Promise<ArrayBuffer> {
  const out = new THREE.Scene();
  const wall = new THREE.MeshStandardMaterial({ name: 'Muro' });
  const roof = new THREE.MeshStandardMaterial({ name: 'Tetto' });
  const roofHex = new THREE.Color(CONFIG.roofColor).getHexString();
  for (const it of monuments.items) it.pivot.scale.setScalar(1);
  for (const it of monuments.items) {
    const R = it.m.node;
    // spazio del pivot: solo traslazione e scala uniforme, assi orientati come il mondo (nord = -z)
    it.pivot.updateMatrixWorld(true);
    const inv = it.pivot.matrixWorld.clone().invert();
    const parts: Record<'w' | 'r', THREE.BufferGeometry[]> = { w: [], r: [] };
    R.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const g = m.geometry.clone();
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
      // attributi quantizzati (interi normalizzati): prima in float, altrimenti la trasformazione li taglia a ±1
      for (const k of ['position', 'normal']) {
        const a = g.getAttribute(k) as THREE.BufferAttribute | undefined;
        if (!a) continue;
        const f = new Float32Array(a.count * 3);
        for (let i = 0; i < a.count; i++) { f[i * 3] = a.getX(i); f[i * 3 + 1] = a.getY(i); f[i * 3 + 2] = a.getZ(i); }
        g.setAttribute(k, new THREE.BufferAttribute(f, 3));
      }
      g.applyMatrix4(inv.clone().multiply(m.matrixWorld));
      const isRoof = (m.material as THREE.MeshStandardMaterial).color?.getHexString() === roofHex;
      (isRoof ? parts.r : parts.w).push(g.index ? g.toNonIndexed() : g);
    });
    const node = new THREE.Group();
    node.name = R.name;
    if (parts.w.length) { const mw = new THREE.Mesh(mergeGeometries(parts.w), wall); mw.name = `${R.name}__muri`; node.add(mw); }
    if (parts.r.length) { const mr = new THREE.Mesh(mergeGeometries(parts.r), roof); mr.name = `${R.name}__tetti`; node.add(mr); }
    out.add(node);
  }
  return new Promise((res, rej) => new GLTFExporter().parse(out, (r) => res(r as ArrayBuffer), rej, { binary: true }));
}
