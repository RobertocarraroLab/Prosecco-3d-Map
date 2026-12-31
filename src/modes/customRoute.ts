import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { CONFIG } from '../config';
import type { MapFrame } from '../scene/geo';
import type { AudioPoint } from './routeFlight';
import type { ItinerarioData } from '../layers/routes';
import { makeCar, type Avatar } from '../games/avatars';

/**
 * CREA IL TUO ITINERARIO – l'utente tocca sulla mappa le tappe e il percorso in auto
 * segue le strade di OpenStreetMap (public/data/strade.json, vedi scripts/prepara_strade.py).
 * Il calcolo del percorso (A*, tempo di guida) avviene tutto nella pagina, senza servizi esterni.
 */

/** Velocità di riferimento per classe di strada (m/s): autostrada, principale, secondaria, terziaria, locale. */
const SPEED = [27.8, 19.4, 16.7, 13.9, 9.7];
const MAXV = 27.8;
export const CUSTOM_ID = 900;
const COLOR = '#ff5a36';

interface Graph {
  x: Float32Array; z: Float32Array; u: Float32Array; v: Float32Array;
  /** Tratti: estremi, punti (in pts da start a start+n), classe, lunghezza. */
  ea: Int32Array; eb: Int32Array; es: Int32Array; en: Int32Array; len: Float32Array; cls: Uint8Array; pts: Int32Array;
  /** Adiacenza: per ogni incrocio, i tratti uscenti (con segno: +e avanti, -(e+1) indietro). */
  adjStart: Int32Array; adj: Int32Array;
  junctions: Int32Array;
}

async function loadGraph(map: MapFrame): Promise<Graph> {
  const j = await fetch('./data/strade.json').then((r) => r.json());
  const bin = Uint8Array.from(atob(j.dati), (c) => c.charCodeAt(0));
  const buf = await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const a = new Int32Array(buf);
  const nn = a[0] / 2, ne = a[1];
  const x = new Float32Array(nn), z = new Float32Array(nn), u = new Float32Array(nn), v = new Float32Array(nn);
  for (let i = 0; i < nn; i++) {
    u[i] = a[2 + 2 * i] / 1e6; v[i] = a[3 + 2 * i] / 1e6;
    const w = map.toWorld(u[i], v[i]); x[i] = w.x; z[i] = w.z;
  }
  const ea = new Int32Array(ne), eb = new Int32Array(ne), es = new Int32Array(ne), en = new Int32Array(ne);
  const len = new Float32Array(ne), cls = new Uint8Array(ne), dirs = new Uint8Array(ne);
  const ptsList: number[] = [];
  let k = 2 + 2 * nn;
  for (let e = 0; e < ne; e++) {
    dirs[e] = a[k]; cls[e] = a[k + 1]; const n = a[k + 2];
    es[e] = ptsList.length; en[e] = n;
    let L = 0;
    for (let i = 0; i < n; i++) {
      const p = a[k + 3 + i]; ptsList.push(p);
      if (i) { const q = a[k + 2 + i]; L += Math.hypot(x[p] - x[q], z[p] - z[q]); }
    }
    ea[e] = a[k + 3]; eb[e] = a[k + 2 + n]; len[e] = L;
    k += 3 + n;
  }
  // adiacenza: 0 = solo all'indietro, 1 = doppio senso, 2 = solo in avanti
  const deg = new Int32Array(nn + 1);
  for (let e = 0; e < ne; e++) { if (dirs[e] >= 1) deg[ea[e]]++; if (dirs[e] <= 1) deg[eb[e]]++; }
  const adjStart = new Int32Array(nn + 1);
  for (let i = 0; i < nn; i++) adjStart[i + 1] = adjStart[i] + deg[i];
  const fill = adjStart.slice(0, nn);
  const adj = new Int32Array(adjStart[nn]);
  for (let e = 0; e < ne; e++) {
    if (dirs[e] >= 1) adj[fill[ea[e]]++] = e;
    if (dirs[e] <= 1) adj[fill[eb[e]]++] = -(e + 1);
  }
  const junc: number[] = [];
  const seen = new Uint8Array(nn);
  for (let e = 0; e < ne; e++) for (const p of [ea[e], eb[e]]) if (!seen[p]) { seen[p] = 1; junc.push(p); }
  return { x, z, u, v, ea, eb, es, en, len, cls, pts: Int32Array.from(ptsList), adjStart, adj, junctions: Int32Array.from(junc) };
}

/** Percorso più rapido in auto fra due incroci (A* sul tempo di guida): sequenza di punti e durata. */
function route(g: Graph, from: number, to: number): { pts: number[]; len: number; time: number } | null {
  const n = g.x.length;
  const cost = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(0);
  const heap: number[] = [], hk: number[] = [];
  const push = (node: number, key: number) => {
    heap.push(node); hk.push(key);
    let i = heap.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (hk[p] <= hk[i]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; [hk[p], hk[i]] = [hk[i], hk[p]]; i = p; }
  };
  const pop = () => {
    const top = heap[0];
    const ln = heap.pop()!, lk = hk.pop()!;
    if (heap.length) {
      heap[0] = ln; hk[0] = lk;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < heap.length && hk[l] < hk[m]) m = l;
        if (r < heap.length && hk[r] < hk[m]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]]; [hk[m], hk[i]] = [hk[i], hk[m]]; i = m;
      }
    }
    return top;
  };
  const h = (i: number) => Math.hypot(g.x[i] - g.x[to], g.z[i] - g.z[to]) / MAXV;
  cost[from] = 0;
  push(from, h(from));
  const done = new Uint8Array(n);
  while (heap.length) {
    const c = pop();
    if (done[c]) continue;
    done[c] = 1;
    if (c === to) break;
    for (let k = g.adjStart[c]; k < g.adjStart[c + 1]; k++) {
      const s = g.adj[k], e = s >= 0 ? s : -s - 1;
      const nb = s >= 0 ? g.eb[e] : g.ea[e];
      const nc = cost[c] + g.len[e] / SPEED[g.cls[e]];
      if (nc < cost[nb]) { cost[nb] = nc; prev[nb] = s >= 0 ? e + 1 : -(e + 1); push(nb, nc + h(nb)); }
    }
  }
  if (!isFinite(cost[to])) return null;
  // ricostruzione: dai tratti percorsi, con i loro punti intermedi nel verso giusto
  const segs: number[][] = [];
  let len = 0;
  for (let c = to; c !== from;) {
    const s = prev[c]; const e = Math.abs(s) - 1;
    const p = Array.from(g.pts.subarray(g.es[e], g.es[e] + g.en[e]));
    if (s < 0) p.reverse();
    segs.push(p); len += g.len[e];
    c = s > 0 ? g.ea[e] : g.eb[e];
  }
  segs.reverse();
  const pts: number[] = [from];
  for (const s of segs) pts.push(...s.slice(1));
  return { pts, len, time: cost[to] };
}

export interface BuilderDeps {
  scene: THREE.Scene;
  map: MapFrame;
  camera: THREE.PerspectiveCamera;
  terrain: THREE.Object3D;
  heightAt: (x: number, z: number) => number | null;
  nameAt: (x: number, z: number) => string | null;
  addLineMaterial: (m: LineMaterial) => void;
  /** Prepara la mappa: statica, senza itinerari predefiniti (true) o com'era prima (false). */
  setScene: (building: boolean) => void;
  /** Avvia il volo sull'itinerario creato. */
  fly: (d: ItinerarioData, stops: AudioPoint[]) => void;
  /** Il volo in corso sull'itinerario creato (per l'automobile): curva, posizione, lunghezza. */
  flight: () => { active: boolean; id: number | null; curve: THREE.Curve<THREE.Vector3> | null; s: number; total: number; hideMarker: () => void };
}

interface Stop { node: number; name: string; sprite: THREE.Sprite; }

export class RouteBuilder {
  active = false;
  private graph: Graph | null = null;
  private loading: Promise<Graph> | null = null;
  private stops: Stop[] = [];
  private legs: ({ pts: number[]; len: number; time: number } | null)[] = [];
  private group = new THREE.Group();
  private line: Line2 | null = null;
  private halo: Line2 | null = null;
  private lineMat: LineMaterial;
  private haloMat: LineMaterial;
  private panel: HTMLDivElement;
  private ray = new THREE.Raycaster();
  private car: Avatar = makeCar();
  private lastCar = new THREE.Vector3();
  private junctionGrid = new Map<string, number[]>();
  private busy = false;

  constructor(private d: BuilderDeps) {
    this.group.name = 'Itinerario_Utente';
    this.group.visible = false;
    d.scene.add(this.group);
    this.car.obj.visible = false;
    d.scene.add(this.car.obj);
    this.lineMat = new LineMaterial({ color: new THREE.Color(COLOR).getHex(), linewidth: 5, worldUnits: false });
    this.haloMat = new LineMaterial({ color: 0xffffff, linewidth: 8, worldUnits: false, depthWrite: false });
    d.addLineMaterial(this.lineMat); d.addLineMaterial(this.haloMat);
    this.panel = document.createElement('div');
    this.panel.id = 'builder';
    this.panel.hidden = true;
    document.body.appendChild(this.panel);
  }

  /** Apre "Crea il tuo itinerario": mappa statica, nessun itinerario predefinito, prima tappa da scegliere. */
  open(keepStops = false) {
    this.active = true;
    if (!keepStops) this.clear();
    this.d.setScene(true);
    this.group.visible = true;
    this.render();
    if (!this.graph) {
      this.loading ??= loadGraph(this.d.map);
      this.loading.then((g) => { this.graph = g; this.indexJunctions(); this.render(); }).catch(() => {
        this.panel.querySelector('h3')!.textContent = 'Non riesco a caricare le strade: riprova più tardi.';
      });
    }
  }

  close() {
    this.active = false;
    this.panel.hidden = true;
    this.group.visible = false;
    this.d.setScene(false);
  }

  private clear() {
    for (const s of this.stops) { this.group.remove(s.sprite); s.sprite.material.map?.dispose(); s.sprite.material.dispose(); }
    this.stops = []; this.legs = [];
    this.drawLine();
  }

  private indexJunctions() {
    const g = this.graph!;
    for (const j of g.junctions) {
      const k = `${Math.floor(g.x[j] / 600)},${Math.floor(g.z[j] / 600)}`;
      (this.junctionGrid.get(k) ?? this.junctionGrid.set(k, []).get(k)!).push(j);
    }
  }

  /** Incrocio stradale più vicino al punto toccato (entro ~2 km). */
  private snap(x: number, z: number) {
    const g = this.graph!;
    const cx = Math.floor(x / 600), cz = Math.floor(z / 600);
    let best = -1, bd = Infinity;
    // si allarga la ricerca finché non si trova un incrocio (celle di 600 m, al massimo ~2,4 km)
    for (let r = 1; r <= 4 && best < 0; r++) {
      for (let i = -r; i <= r; i++) for (let k = -r; k <= r; k++) {
        for (const j of this.junctionGrid.get(`${cx + i},${cz + k}`) ?? []) {
          const d = (g.x[j] - x) ** 2 + (g.z[j] - z) ** 2;
          if (d < bd) { bd = d; best = j; }
        }
      }
    }
    return best;
  }

  /** Tocco sulla mappa mentre si crea l'itinerario: aggiunge una tappa. Restituisce true se il tocco è stato usato. */
  pick(ndc: THREE.Vector2): boolean {
    if (!this.active) return false;
    if (!this.graph || this.busy) return true;
    this.ray.setFromCamera(ndc, this.d.camera);
    const hit = this.ray.intersectObject(this.d.terrain, false)[0];
    if (!hit) return true;
    const node = this.snap(hit.point.x, hit.point.z);
    if (node < 0) { this.flash('Qui non ci sono strade: scegli un punto più vicino a una strada.'); return true; }
    const prev = this.stops[this.stops.length - 1];
    if (prev && prev.node === node) return true;
    let leg = null;
    if (prev) {
      this.busy = true;
      leg = route(this.graph, prev.node, node);
      this.busy = false;
      if (!leg) { this.flash('Non trovo una strada per arrivarci: prova un altro punto.'); return true; }
    }
    const g = this.graph;
    const name = this.d.nameAt(g.x[node], g.z[node]) ?? `Tappa ${this.stops.length + 1}`;
    const sprite = this.pin(this.stops.length + 1);
    sprite.position.set(g.x[node], (this.d.heightAt(g.x[node], g.z[node]) ?? 0) + 40, g.z[node]);
    this.group.add(sprite);
    this.stops.push({ node, name, sprite });
    if (prev) this.legs.push(leg);
    this.drawLine();
    this.render();
    return true;
  }

  private undo() {
    const s = this.stops.pop();
    if (!s) return;
    this.group.remove(s.sprite); s.sprite.material.map?.dispose(); s.sprite.material.dispose();
    this.legs.pop();
    this.drawLine();
    this.render();
  }

  /** Puntina numerata, sempre della stessa dimensione sullo schermo. */
  private pin(n: number) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const x = c.getContext('2d')!;
    x.beginPath(); x.arc(64, 54, 44, 0, Math.PI * 2); x.moveTo(36, 88); x.lineTo(64, 124); x.lineTo(92, 88);
    x.fillStyle = COLOR; x.fill(); x.lineWidth = 8; x.strokeStyle = '#fff'; x.stroke();
    x.fillStyle = '#fff'; x.font = 'bold 50px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(String(n), 64, 56);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, sizeAttenuation: false, depthTest: false }));
    s.center.set(0.5, 0.03);
    s.scale.setScalar(innerWidth < innerHeight ? 0.03 : 0.042);   // più piccola sugli schermi verticali
    s.renderOrder = 20;
    return s;
  }

  /** Percorso completo, in punti del grafo. */
  private fullPath() {
    const out: number[] = [];
    for (const l of this.legs) if (l) out.push(...(out.length ? l.pts.slice(1) : l.pts));
    return out;
  }

  private drawLine() {
    for (const l of [this.line, this.halo]) if (l) { this.group.remove(l); l.geometry.dispose(); }
    this.line = this.halo = null;
    const path = this.fullPath();
    if (path.length < 2 || !this.graph) return;
    const g = this.graph, H = this.d.heightAt, lift = CONFIG.routes.lift, step = CONFIG.routes.step;
    const flat: number[] = [];
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], b = path[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(g.x[b] - g.x[a], g.z[b] - g.z[a]) / step));
      for (let k = 0; k < n; k++) {
        const x = g.x[a] + ((g.x[b] - g.x[a]) * k) / n, z = g.z[a] + ((g.z[b] - g.z[a]) * k) / n;
        flat.push(x, (H(x, z) ?? 0) + lift, z);
      }
    }
    const last = path[path.length - 1];
    flat.push(g.x[last], (H(g.x[last], g.z[last]) ?? 0) + lift, g.z[last]);
    for (const [mat, order] of [[this.haloMat, 1], [this.lineMat, 2]] as const) {
      const geo = new LineGeometry(); geo.setPositions(flat);
      const l = new Line2(geo, mat); l.renderOrder = order; l.computeLineDistances();
      this.group.add(l);
      if (order === 1) this.halo = l; else this.line = l;
    }
  }

  private totals() {
    let len = 0, time = 0;
    for (const l of this.legs) if (l) { len += l.len; time += l.time; }
    return { len, time };
  }

  private flash(msg: string) {
    const p = this.panel.querySelector('.msg') as HTMLElement | null;
    if (!p) return;
    p.textContent = msg; p.classList.add('warn');
    setTimeout(() => { if (p.textContent === msg) { p.classList.remove('warn'); this.render(); } }, 3000);
  }

  private render() {
    if (!this.active) return;
    const n = this.stops.length;
    const { len, time } = this.totals();
    const km = (len / 1000).toLocaleString('it-IT', { maximumFractionDigits: 1 });
    const min = Math.max(1, Math.round(time / 60));
    const dur = min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
    const cta = !this.graph ? 'Carico le strade…' : n === 0 ? 'Scegli la prima tappa' : 'Scegli le tappe successive';
    const sub = !this.graph ? '' : n === 0 ? 'Tocca sulla mappa il punto da cui vuoi partire.'
      : n === 1 ? 'Tocca sulla mappa la prossima tappa: il percorso seguirà le strade.'
      : `${n} tappe · ${km} km · circa ${dur} in auto`;
    this.panel.innerHTML = `
      <div class="k">Crea il tuo itinerario</div>
      <h3></h3>
      <p class="msg"></p>
      <ol class="stops"></ol>
      <div class="row">
        <button class="pill ghost undo"${n ? '' : ' disabled'}>↶ Annulla ultima</button>
        <button class="pill go"${n >= 2 ? '' : ' disabled'}>Crea l'itinerario</button>
        <button class="pill ghost exit" aria-label="Esci">Esci</button>
      </div>
      <small class="src">Strade © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors</small>`;
    this.panel.querySelector('h3')!.textContent = cta;
    this.panel.querySelector('.msg')!.textContent = sub;
    const ol = this.panel.querySelector('.stops')!;
    this.stops.forEach((s, i) => { const li = document.createElement('li'); li.innerHTML = `<b>${i + 1}</b><span></span>`; li.querySelector('span')!.textContent = s.name; ol.append(li); });
    this.panel.querySelector('.undo')!.addEventListener('click', () => this.undo());
    this.panel.querySelector('.go')!.addEventListener('click', () => this.create());
    this.panel.querySelector('.exit')!.addEventListener('click', () => this.close());
    this.panel.hidden = false;
  }

  /** "Crea l'itinerario": percorso in auto lungo le strade, poi il volo con l'automobile. */
  private create() {
    const g = this.graph;
    const path = this.fullPath();
    if (!g || this.stops.length < 2 || path.length < 2) return;
    const chain = path.map((p) => [g.u[p], g.v[p]] as [number, number]);
    const nome = `${this.stops[0].name} → ${this.stops[this.stops.length - 1].name}`;
    const data: ItinerarioData = { id: CUSTOM_ID, nome, colore: COLOR, nodo: '', catene: [chain] };
    const stops: AudioPoint[] = this.stops.map((s, i) => ({
      id: `utente-${i}`, itinerario: CUSTOM_ID, titolo: s.name, u: g.u[s.node], v: g.v[s.node], raggio: 150,
    }));
    this.panel.hidden = true;
    this.group.visible = false;
    this.active = false;
    this.d.fly(data, stops);
  }

  /** Ogni fotogramma: l'automobile percorre l'itinerario creato, al posto della sfera. */
  update(dt: number) {
    const f = this.d.flight();
    const on = f.active && f.id === CUSTOM_ID && !!f.curve;
    this.car.obj.visible = on;
    if (!on) return;
    f.hideMarker();
    const curve = f.curve!;
    const u = THREE.MathUtils.clamp(f.s / f.total, 0, 1);
    const p = curve.getPointAt(u);
    const ahead = curve.getPointAt(Math.min(1, u + 25 / f.total)), behind = curve.getPointAt(Math.max(0, u - 25 / f.total));
    const o = this.car.obj;
    const dx = ahead.x - behind.x, dz = ahead.z - behind.z;
    if (dx * dx + dz * dz > 1) {
      let diff = Math.atan2(-dx, -dz) - o.rotation.y;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      o.rotation.y += diff * (1 - Math.exp(-dt * 14));
    }
    const speed = p.distanceTo(this.lastCar) / Math.max(dt, 1e-3);
    this.lastCar.copy(p);
    o.position.copy(p);
    o.scale.setScalar(Math.max(20, this.d.camera.position.distanceTo(p) * 0.045));
    this.car.animate(dt, speed);
  }

  /** Dopo il volo si torna alla creazione, con le tappe di prima: si può ripartire o modificarle. */
  reopen() { this.open(true); this.drawLine(); }
}
