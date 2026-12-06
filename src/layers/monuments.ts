import * as THREE from 'three';
import { CONFIG, gpsToUV } from '../config';
import type { Monumento } from '../scene/loadPlastico';
import type { MapFrame } from '../scene/geo';

interface Scaled { m: Monumento; pivot: THREE.Group; natural: number; factor: number; center: THREE.Vector3; height: number; }

/**
 * FASE 4 – Ridimensionamento automatico dei monumenti.
 * Nel plastico i monumenti sono molto ingranditi (visibili da lontano). Avvicinandosi si riducono
 * in proporzione alla distanza fino alla dimensione naturale. Il ridimensionamento parte dalla base
 * (pivot a terra), così il monumento non affonda nel terreno e non fluttua.
 */
/**
 * Sostituisce i monumenti con le versioni a luci cotte (render to texture): luce, ombre e colori
 * sono già nella texture, quindi il materiale non usa le luci della scena.
 */
export async function applyBakedMonuments(layer: MonumentsLayer, url: string) {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const gltf = await new GLTFLoader().loadAsync(url);
  gltf.scene.updateMatrixWorld(true);
  let n = 0;
  for (const it of layer.items) {
    const node = gltf.scene.getObjectByName(it.m.node.name);
    const baked = node?.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh | undefined;
    if (!baked) continue;
    const std = baked.material as THREE.MeshStandardMaterial;
    const map = std.map;
    if (map) { map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8; map.minFilter = THREE.LinearMipmapLinearFilter; map.generateMipmaps = true; }
    const mat = new THREE.MeshBasicMaterial({ map, color: map ? 0xffffff : std.color, fog: true });
    // contrasto del chiaroscuro cotto: le luci si schiariscono, le ombre si scuriscono
    const k = CONFIG.monuments.bakedContrast, b = CONFIG.monuments.bakedBrightness;
    mat.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
        diffuseColor.rgb = clamp((diffuseColor.rgb - 0.25) * ${k.toFixed(3)} + 0.25, 0.0, 1.0) * ${b.toFixed(3)};
        // ombre meno scure: le parti in ombra vengono schiarite, le luci restano invariate
        diffuseColor.rgb = mix(diffuseColor.rgb, sqrt(diffuseColor.rgb) * 0.62, ${CONFIG.monuments.shadowLift.toFixed(3)} * (1.0 - smoothstep(0.05, 0.5, dot(diffuseColor.rgb, vec3(0.333)))));`);
    };
    baked.material = mat;
    baked.name = `${it.m.nome} (luci cotte)`;
    // la trasformazione del file (posizioni quantizzate a 16 bit) è nello spazio del pivot del monumento
    baked.matrixWorld.decompose(baked.position, baked.quaternion, baked.scale);
    it.pivot.remove(it.m.node);
    it.pivot.add(baked);
    n++;
  }
  console.info(`Monumenti con luci cotte: ${n}`);
}

export class MonumentsLayer {
  items: Scaled[] = [];
  /** Ingrandimento extra di tutti i monumenti (es. durante il volo lungo un itinerario). */
  boost = 1;
  /** Giochi: ingrandimento di singoli monumenti (nome → fattore). */
  emphasis = new Map<string, number>();

  constructor(list: Monumento[], parent: THREE.Object3D, getHeight: (x: number, z: number) => number | null, map?: MapFrame) {
    for (const m of list) {
      const box = new THREE.Box3().setFromObject(m.node);
      const base = new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2);
      const pivot = new THREE.Group();
      pivot.name = `Pivot_${m.nome}`;
      pivot.position.copy(base);
      parent.add(pivot);
      pivot.updateMatrixWorld(true);
      pivot.attach(m.node);
      // dopo l'aggancio: il monumento ruota con il pivot
      // rotazione attorno all'asse verticale (gradi), per vedere un monumento di scorcio
      const rot = CONFIG.monuments.rotation[m.nome];
      if (rot) pivot.rotation.y = THREE.MathUtils.degToRad(rot);
      // monumento fuori posto nel modello: sposta il pivot (con il monumento) sul punto corretto
      const ll = CONFIG.monuments.gps[m.nome];
      const fix = map && ll ? gpsToUV(ll[0], ll[1]) : null;
      const center = box.getCenter(new THREE.Vector3());
      if (fix && map) {
        const { x, z } = map.toWorld(fix.u, fix.v);
        center.x += x - base.x; center.z += z - base.z;
        base.x = x; base.z = z;
        pivot.position.x = x; pivot.position.z = z;
        pivot.position.y = getHeight(x, z) ?? base.y;
        base.y = pivot.position.y;
        console.info(`Monumento "${m.nome}" spostato sul punto corretto`);
      }
      const natural = CONFIG.monuments.naturalScale[m.nome] ?? CONFIG.monuments.defaultNaturalScale;

      // Appoggio a terra: quota minima del terreno sotto l'impronta del monumento a scala naturale
      const r = 0.3 * Math.max(box.max.x - box.min.x, box.max.z - box.min.z) * natural * CONFIG.monuments.farScale;
      let ground = Infinity;
      for (let k = 0; k <= 8; k++) {
        const a = (k / 8) * Math.PI * 2, rr = k === 8 ? 0 : r;
        const h = getHeight(base.x + Math.cos(a) * rr, base.z + Math.sin(a) * rr);
        if (h !== null) ground = Math.min(ground, h);
      }
      // appoggia la base del monumento sul terreno: abbassa quelli sospesi e solleva quelli affondati
      if (Number.isFinite(ground) && Math.abs(base.y - ground) > 1) {
        console.info(`Monumento "${m.nome}" ${base.y > ground ? 'abbassato' : 'sollevato'} di ${Math.round(Math.abs(base.y - ground))} m fino al terreno`);
        pivot.position.y = ground - CONFIG.monuments.sink;
      }
      this.items.push({ m, pivot, natural, factor: CONFIG.monuments.sizeFactor[m.nome] ?? 1, center, height: box.max.y - box.min.y });
    }
  }

  /** Riapplica scala naturale e ingrandimenti da CONFIG (dopo una modifica dei parametri). */
  applyConfig() {
    for (const it of this.items) {
      it.natural = CONFIG.monuments.naturalScale[it.m.nome] ?? CONFIG.monuments.defaultNaturalScale;
      it.factor = CONFIG.monuments.sizeFactor[it.m.nome] ?? 1;
    }
  }

  update(camera: THREE.Camera) {
    for (const it of this.items) {
      const d = camera.position.distanceTo(it.pivot.position);
      const target = THREE.MathUtils.clamp(d / CONFIG.monuments.farDistance, it.natural, 1) * CONFIG.monuments.farScale * it.factor * this.boost * (this.emphasis.get(it.m.nome) ?? 1);
      // transizione morbida
      const s = THREE.MathUtils.lerp(it.pivot.scale.x, target, 0.2);
      it.pivot.scale.setScalar(s);
    }
  }

  /** Centro attuale del monumento (dopo il ridimensionamento), per inquadrarlo. */
  focusPoint(i: Scaled) {
    return new THREE.Box3().setFromObject(i.pivot).getCenter(new THREE.Vector3());
  }
}
