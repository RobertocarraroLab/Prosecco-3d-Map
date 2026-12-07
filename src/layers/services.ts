import * as THREE from 'three';
import { CONFIG, gpsToUV } from '../config';
import type { MapFrame } from '../scene/geo';

/**
 * Alberghi e ristoranti da OpenStreetMap (© OpenStreetMap contributors, licenza ODbL).
 * Dati in public/data/servizi.json, generati da scripts/prepara_servizi.py.
 */
export interface Servizio {
  id: string; tipo: 'albergo' | 'ristorante'; nome: string; lat: number; lon: number;
  categoria?: string; comune?: string; cucina?: string; stelle?: string; sito?: string; telefono?: string;
}

interface Item { s: Servizio; sprite: THREE.Sprite; pos: THREE.Vector3; }

const COLORS = { ristorante: '#C77400', albergo: '#0092DA' } as const;
/** Pixel di diametro per unità di scala di uno sprite a dimensione fissa, rispetto all'altezza della finestra. */
const PX = 2.0;

/** Icona OpenStreetMap dentro un cerchio bianco con bordo colorato, disegnata su canvas. */
async function iconTexture(kind: 'albergo' | 'ristorante') {
  const url = kind === 'albergo' ? './icons/osm-hotel.svg' : './icons/osm-restaurant.svg';
  const img = new Image();
  img.src = url;
  await img.decode();
  const S = 128, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 6, 0, Math.PI * 2);
  g.fillStyle = '#ffffff'; g.fill();
  g.lineWidth = 9; g.strokeStyle = COLORS[kind]; g.stroke();
  const pad = S * 0.27;
  g.drawImage(img, pad, pad, S - 2 * pad, S - 2 * pad);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export class ServicesLayer {
  readonly group = new THREE.Group();
  items: Item[] = [];
  private visible = { albergo: false, ristorante: false };
  /** Durante un itinerario animato: tra quelli accesi dall'utente, si vedono solo questi id (vicini al percorso). */
  only: Set<string> | null = null;
  ready: Promise<void>;

  constructor(list: Servizio[], private map: MapFrame, H: (x: number, z: number) => number | null) {
    this.group.name = 'Servizi_OSM';
    this.ready = (async () => {
      const tex = { albergo: await iconTexture('albergo'), ristorante: await iconTexture('ristorante') };
      const mats = {
        albergo: new THREE.SpriteMaterial({ map: tex.albergo, depthTest: false, sizeAttenuation: false, transparent: true }),
        ristorante: new THREE.SpriteMaterial({ map: tex.ristorante, depthTest: false, sizeAttenuation: false, transparent: true }),
      };
      for (const s of list) {
        const { u, v } = gpsToUV(s.lat, s.lon);
        if (u < 0 || u > 1 || v < 0 || v > 1) continue;
        const p = map.toWorld(u, v);
        const y = H(p.x, p.z);
        if (y === null) continue;
        const pos = new THREE.Vector3(p.x, y + 40, p.z);
        const sprite = new THREE.Sprite(mats[s.tipo]);
        sprite.position.copy(pos);
        sprite.center.set(0.5, 0);
        sprite.renderOrder = 5;
        sprite.visible = false;
        sprite.userData.servizio = s;
        sprite.name = `${s.tipo}: ${s.nome}`;
        this.group.add(sprite);
        this.items.push({ s, sprite, pos });
      }
    })();
  }

  counts() {
    return { albergo: this.items.filter((i) => i.s.tipo === 'albergo').length, ristorante: this.items.filter((i) => i.s.tipo === 'ristorante').length };
  }
  isVisible(k: 'albergo' | 'ristorante') { return this.visible[k]; }
  setVisible(k: 'albergo' | 'ristorante', v: boolean) { this.visible[k] = v; }

  /** Ristoranti vicini a un percorso (lista di punti nel mondo). */
  nearPath(points: THREE.Vector3[], radius: number, tipo: 'albergo' | 'ristorante' = 'ristorante') {
    const r2 = radius * radius;
    return this.items.filter((i) => i.s.tipo === tipo && points.some((p) => (p.x - i.pos.x) ** 2 + (p.z - i.pos.z) ** 2 < r2)).map((i) => i.s.id);
  }

  update(camera: THREE.PerspectiveCamera) {
    const C = CONFIG.services;
    for (const it of this.items) {
      const show = this.visible[it.s.tipo] && (!this.only || this.only.has(it.s.id));
      it.sprite.visible = show;
      if (!show) continue;
      // piccole da lontano, più grandi avvicinandosi (dimensione sullo schermo, non nel mondo)
      const d = camera.position.distanceTo(it.pos);
      const k = THREE.MathUtils.clamp((d - C.nearDistance) / (C.farDistance - C.nearDistance), 0, 1);
      const size = C.sizeNear + (C.sizeFar - C.sizeNear) * k;
      it.sprite.scale.set(size, size, 1);
    }
  }

  /** Icona sotto il puntatore (coordinate normalizzate). */
  pick(ndc: THREE.Vector2, camera: THREE.PerspectiveCamera): Servizio | null {
    const v = new THREE.Vector3();
    let best: Servizio | null = null, bd = Infinity;
    const W = innerWidth, Hh = innerHeight;
    const px = (ndc.x + 1) / 2 * W, py = (1 - ndc.y) / 2 * Hh;
    for (const it of this.items) {
      if (!it.sprite.visible) continue;
      const r = it.sprite.scale.x * Hh * PX / 2;          // raggio dell'icona in pixel
      v.copy(it.pos).project(camera);
      if (v.z > 1) continue;
      const sx = (v.x + 1) / 2 * W, sy = (1 - v.y) / 2 * Hh - r;   // centro dell'icona (ancorata in basso)
      const d = Math.hypot(sx - px, sy - py);
      if (d < r * 1.1 && d < bd) { bd = d; best = it.s; }
    }
    return best;
  }

  dispose() { this.group.removeFromParent(); }
}
