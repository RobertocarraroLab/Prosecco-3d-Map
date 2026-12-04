import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { ContentLayer, Contenuto } from '../layers/content';
import type { MonumentsLayer } from '../layers/monuments';
import type { RoutesLayer } from '../layers/routes';
import type { RouteFlight } from '../modes/routeFlight';
import { makeDrone, makeBike, makeBeacon, type Avatar } from './avatars';
import { GameUI, el, button, shuffle, badgeFor, best } from './ui';

// ---------- dati dei giochi (public/data/giochi.json, testi modificabili dalla redazione) ----------
export interface TappaCaccia { contenuto: string; indizio: string; rivelazione: string; }
export interface Domanda { domanda: string; risposte: string[]; corretta: number; spiegazione?: string; aiuto?: string; }
export interface TappaItinerario extends Domanda { audio: string; }
export interface MonumentoGioco { nome: string; titolo: string; contenuto?: string; domande: Domanda[]; }
export interface GameData {
  id: string; tipo: 'caccia' | 'itinerario' | 'monumenti' | string;
  titolo: string; sottotitolo?: string; descrizione?: string; avatar?: 'drone' | 'bici';
  immagine?: string | null; abilitato: boolean;
  tappe?: TappaCaccia[];
  percorsi?: { itinerario: number; tappe: TappaItinerario[] }[];
  monumenti?: MonumentoGioco[];
}

export interface GameDeps {
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  scene: THREE.Scene;
  content: () => ContentLayer;
  monuments: MonumentsLayer;
  routes: RoutesLayer;
  flight: RouteFlight;
  flyTo: (pos: THREE.Vector3, target: THREE.Vector3, dur?: number) => void;
  goAerial: (full: boolean) => void;
  startFlight: (id: number) => void;
  openContent: (c: Contenuto) => void;
  hideCard: () => void;
  speak: (text: string) => void;
  stopSpeak: () => void;
}

interface Game { update(dt: number): void; pick(ndc: THREE.Vector2): boolean; dispose(): void; }

/**
 * Gestisce i giochi: un gioco alla volta, con la sua interfaccia e il suo avatar.
 * La meccanica è nel codice; testi, domande e immagini vengono da giochi.json.
 */
export class GameHost {
  private game: Game | null = null;
  readonly ui = new GameUI();
  /** Altezza minima della camera sopra il terreno mentre il gioco è attivo (null: quella normale). */
  minHeight: number | null = null;

  constructor(private d: GameDeps) { this.ui.onExit = () => this.exit(); }

  get active() { return !!this.game; }

  start(g: GameData) {
    this.exit();
    this.d.hideCard();
    this.ui.show(g.titolo);
    if (g.tipo === 'caccia') this.game = new TreasureHunt(g, this.d, this.ui, () => this.exit());
    else if (g.tipo === 'itinerario') this.game = new RouteRider(g, this.d, this.ui, () => this.exit());
    else if (g.tipo === 'monumenti') this.game = new MonumentMaster(g, this.d, this.ui, this, () => this.exit());
    else { this.ui.hide(); return; }
  }

  exit() {
    if (!this.game) return;
    const g = this.game;
    this.game = null;
    g.dispose();
    this.ui.hide();
    this.minHeight = null;
    this.d.goAerial(true);
  }

  update(dt: number) { this.game?.update(dt); }
  pick(ndc: THREE.Vector2) { return this.game ? this.game.pick(ndc) : false; }
}

/** Schermata iniziale comune: titolo, sottotitolo, descrizione, record e pulsante per iniziare. */
function introScreen(ui: GameUI, g: GameData, extra: HTMLElement[], onStart?: () => void) {
  const items: HTMLElement[] = [el('div', 'g-sub', g.sottotitolo ?? ''), el('h2', '', g.titolo)];
  if (g.immagine) { const im = el('img', 'g-cover'); im.src = g.immagine; im.alt = ''; items.push(im); }
  items.push(el('p', '', g.descrizione ?? ''));
  const rec = best(g.id);
  if (rec) items.push(el('div', 'g-best', `Il tuo record: ${rec} punti`));
  items.push(...extra);
  if (onStart) items.push(button('Inizia', 'primary', onStart));
  ui.screen(...items);
}

/** Schermata finale: punti, titolo ottenuto, record. */
function resultScreen(ui: GameUI, g: GameData, score: number, max: number, onAgain: () => void, onExit: () => void) {
  const badge = badgeFor(max ? score / max : 0);
  const prev = best(g.id);
  const rec = best(g.id, score);
  ui.screen(
    el('div', 'g-sub', 'Missione completata'),
    el('div', 'g-badge', badge.icon),
    el('h2', '', badge.name),
    el('p', 'g-final', `${score} punti su ${max}`),
    el('div', 'g-best', score > prev ? 'Nuovo record!' : `Il tuo record: ${rec} punti`),
    el('div', 'g-row', ''),
  );
  const row = ui.root.querySelector('.g-screen .g-row')!;
  row.append(button('Gioca ancora', '', onAgain), button('Torna alla mappa', 'primary', onExit));
}

/** Mantiene l'avatar della stessa dimensione sullo schermo. */
function screenScale(camera: THREE.Camera, p: THREE.Vector3, k: number, min = 20) {
  return Math.max(min, camera.position.distanceTo(p) * k);
}

// =====================================================================
// 1. HIDDEN HILLS QUEST – caccia ai tesori con il drone
// =====================================================================
class TreasureHunt implements Game {
  private drone: Avatar = makeDrone();
  private beacons: THREE.Group[] = [];
  private step = -1;
  private score = 0;
  private wrong = 0;
  private hinted = false;
  private t = 0;
  private targetId = '';
  private candidates: string[] = [];
  private steps: TappaCaccia[];
  private routesVisible: boolean;
  private waiting = true;

  constructor(private g: GameData, private d: GameDeps, private ui: GameUI, private quit: () => void) {
    const ids = new Set(d.content().items.filter((i) => !i.onlyRoute).map((i) => i.c.id));
    this.steps = (g.tappe ?? []).filter((s) => ids.has(s.contenuto));
    this.routesVisible = d.routes.group.visible;
    d.routes.group.visible = false;   // mappa libera: contano i luoghi
    d.scene.add(this.drone.obj);
    this.drone.obj.position.copy(d.controls.target);
    d.goAerial(true);
    introScreen(ui, g, [el('p', 'g-tip', 'Tocca i luoghi che pulsano sulla mappa. Ogni errore costa punti; l\'aiuto evidenzia il luogo giusto.')], () => { ui.closeScreen(); this.next(); });
  }

  private item(id: string) { return this.d.content().items.find((i) => i.c.id === id && !i.onlyRoute); }

  private next() {
    this.clearHighlights();
    this.step++;
    this.ui.setProgress(this.step, this.steps.length);
    if (this.step >= this.steps.length) {
      this.ui.hideCard();
      resultScreen(this.ui, this.g, this.score, this.steps.length * 100, () => { this.step = -1; this.score = 0; this.ui.setScore(0); this.ui.closeScreen(); this.d.goAerial(true); this.next(); }, this.quit);
      return;
    }
    const s = this.steps[this.step];
    this.targetId = s.contenuto;
    this.wrong = 0; this.hinted = false; this.waiting = false;
    // il luogo giusto e alcuni altri pulsano: l'indizio dice quale scegliere
    const others = shuffle(this.d.content().items.filter((i) => !i.onlyRoute && i.c.id !== s.contenuto && i.c.tipo === 'immagine').map((i) => i.c.id)).slice(0, 5);
    this.candidates = shuffle([s.contenuto, ...others]);
    for (const id of this.candidates) {
      const b = makeBeacon();
      b.userData.id = id;
      this.d.scene.add(b);
      this.beacons.push(b);
    }
    const help = button('Aiuto (−30)', 'ghost', () => {
      if (this.hinted) return;
      this.hinted = true;
      this.ui.toast('Il luogo giusto ora pulsa più forte', true);
    });
    this.ui.showCard(`Indizio ${this.step + 1} di ${this.steps.length}`, el('h3', '', s.indizio), el('div', 'g-row', ''));
    this.ui.card.querySelector('.g-row')!.append(help);
    this.d.goAerial(true);
  }

  private clearHighlights() {
    const c = this.d.content();
    c.emphasis.clear();
    this.d.monuments.emphasis.clear();
    for (const b of this.beacons) this.d.scene.remove(b);
    this.beacons = [];
  }

  pick(ndc: THREE.Vector2) {
    if (this.waiting || this.step < 0 || this.step >= this.steps.length) return true;
    const c = this.d.content().pick(ndc, this.d.camera);
    let id = c?.id ?? null;
    if (!id) {
      // tocco vicino a un anello: vale come tocco sul luogo
      const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, this.d.camera);
      const hit = ray.intersectObjects(this.beacons, true)[0];
      let o: THREE.Object3D | null = hit?.object ?? null;
      while (o && !o.userData.id) o = o.parent;
      id = o?.userData.id ?? null;
    }
    if (!id) return true;
    if (id === this.targetId) this.found();
    else {
      this.wrong++;
      this.score = Math.max(0, this.score - 10);
      this.ui.setScore(this.score);
      const title = this.item(id)?.c.titolo ?? '';
      this.ui.toast(`Non è qui${title ? `: ${title}` : ''}`, false);
    }
    return true;
  }

  private found() {
    this.waiting = true;
    const s = this.steps[this.step];
    const it = this.item(s.contenuto)!;
    const pts = Math.max(20, 100 - this.wrong * 25 - (this.hinted ? 30 : 0));
    this.score += pts;
    this.ui.setScore(this.score);
    this.ui.toast(`Trovato! +${pts}`, true);
    this.clearHighlights();
    // il drone vola sul luogo e la camera lo inquadra
    const a = it.anchor().clone();
    const dir = a.clone().sub(this.d.camera.position).setY(0).normalize();
    this.d.flyTo(a.clone().addScaledVector(dir, -9000).add(new THREE.Vector3(0, 6500, 0)), a, 2.2);
    const img = el('img', 'g-reveal');
    img.src = it.c.file; img.alt = it.c.titolo;
    img.addEventListener('click', () => this.d.openContent(it.c));
    const row = el('div', 'g-row');
    row.append(button('Apri la foto', '', () => this.d.openContent(it.c)),
      button(this.step + 1 < this.steps.length ? 'Prossimo indizio' : 'Risultato', 'primary', () => this.next()));
    this.ui.showCard('Tesoro sbloccato', img, el('h3', '', it.c.titolo), s.rivelazione, row);
  }

  update(dt: number) {
    this.t += dt;
    const cam = this.d.camera;
    // pulsazione dei luoghi candidati: icone, monumenti e anelli si ingrandiscono e rimpiccioliscono
    const c = this.d.content();
    this.candidates.forEach((id, k) => {
      if (this.waiting) return;
      const strong = this.hinted && id === this.targetId;
      const dim = this.hinted && id !== this.targetId;
      const p = 1 + (dim ? 0.05 : strong ? 0.75 : 0.35) * (0.5 + 0.5 * Math.sin(this.t * (strong ? 6 : 3.2) + k * 1.3));
      c.emphasis.set(id, p * (strong ? 1.4 : 1));
      const item = this.item(id);
      if (item?.c.poi?.tipo === 'monumento') this.d.monuments.emphasis.set(this.d.monuments.items.find((m) => m.m.nome.toLowerCase() === item.c.poi!.id.toLowerCase())?.m.nome ?? '', 1 + (p - 1) * 0.6);
    });
    for (const b of this.beacons) {
      const item = this.item(b.userData.id);
      if (!item) continue;
      const a = item.anchor();
      b.position.copy(a).add(new THREE.Vector3(0, 15, 0));
      const strong = this.hinted && b.userData.id === this.targetId;
      const dim = this.hinted && b.userData.id !== this.targetId;
      const pulse = 1 + 0.35 * Math.sin(this.t * (strong ? 6 : 3) + b.id);
      b.scale.setScalar(screenScale(cam, a, 0.018) * pulse * (strong ? 1.6 : 1));
      b.visible = !dim;
    }
    // drone: sopra il punto inquadrato, sempre visibile
    const tgt = this.d.controls.target;
    const want = tgt.clone().add(new THREE.Vector3(0, screenScale(cam, tgt, 0.06), 0));
    const prev = this.drone.obj.position.clone();
    this.drone.obj.position.lerp(want, 1 - Math.exp(-dt * 2.5));
    const v = this.drone.obj.position.clone().sub(prev).setY(0);
    if (v.lengthSq() > 1) this.drone.obj.rotation.y = Math.atan2(-v.x, -v.z);
    this.drone.obj.scale.setScalar(screenScale(cam, this.drone.obj.position, 0.022));
    this.drone.animate(dt, 0);
  }

  dispose() {
    this.clearHighlights();
    this.d.scene.remove(this.drone.obj);
    this.d.routes.group.visible = this.routesVisible;
    this.ui.hideCard();
  }
}

// =====================================================================
// 2. ROUTE RIDER – completa l'itinerario in bicicletta
// =====================================================================
class RouteRider implements Game {
  private bike: Avatar = makeBike();
  private percorso: { itinerario: number; tappe: TappaItinerario[] } | null = null;
  private prevVisible = new Map<number, boolean>();
  private done = 0;
  private score = 0;
  private gold: Line2 | null = null;
  private goldMat: LineMaterial | null = null;
  private goldPts = 0;
  private goldTarget = 0;
  private goldNow = 0;
  private lastPos = new THREE.Vector3();
  private finished = false;
  private savedExit: () => void;
  private savedEnd: () => void;

  constructor(private g: GameData, private d: GameDeps, private ui: GameUI, private quit: () => void) {
    this.savedExit = d.flight.onExit;
    this.savedEnd = d.flight.onEnd;
    const list = el('div', 'g-choices');
    for (const p of g.percorsi ?? []) {
      const it = d.routes.itinerari.find((i) => i.data.id === p.itinerario);
      if (!it) continue;
      const b = button('', 'g-choice', () => { ui.closeScreen(); this.begin(p); });
      const sw = el('i', 'g-swatch'); sw.style.background = it.data.colore;
      b.append(sw, el('b', '', it.data.nome), el('span', '', `${p.tappe.length} tappe · ${Math.round((it.runner?.length ?? 0) / 1000)} km`));
      list.append(b);
    }
    introScreen(ui, g, [el('div', 'g-label', 'Scegli il percorso'), list]);
  }

  private begin(p: { itinerario: number; tappe: TappaItinerario[] }) {
    this.percorso = p;
    this.done = 0; this.score = 0; this.finished = false;
    this.ui.setScore(0);
    this.ui.setProgress(0, p.tappe.length);
    // solo l'itinerario del gioco resta visibile
    for (const it of this.d.routes.itinerari) {
      if (!this.prevVisible.has(it.data.id)) this.prevVisible.set(it.data.id, it.visible);
      this.d.routes.setVisible(it.data.id, it.data.id === p.itinerario);
    }
    const it = this.d.routes.itinerari.find((i) => i.data.id === p.itinerario)!;
    // traccia d'oro che si allunga con le tappe completate
    const pts = it.runner!.curve.getSpacedPoints(Math.max(200, Math.round(it.runner!.length / 60)));
    const geo = new LineGeometry();
    geo.setPositions(pts.flatMap((v) => [v.x, v.y + 4, v.z]));
    this.goldMat = new LineMaterial({ color: 0xf2b134, linewidth: 10, worldUnits: false });
    this.d.routes.addMaterial(this.goldMat);
    this.gold = new Line2(geo, this.goldMat);
    this.gold.renderOrder = 2.5;
    this.gold.geometry.instanceCount = 0;
    this.goldPts = pts.length - 1;
    this.goldTarget = 0; this.goldNow = 0;
    this.d.scene.add(this.gold);
    this.d.scene.add(this.bike.obj);

    this.d.flight.onStageEnd = (id) => this.stage(id);
    this.d.flight.onExit = () => this.quit();
    this.d.flight.onEnd = () => this.end();
    this.d.startFlight(p.itinerario);
    this.ui.showCard('In sella!', `Ascolta il racconto di ogni tappa: alla fine arriva una domanda. Rispondi giusto per ripartire.`);
    setTimeout(() => { if (this.done === 0) this.ui.hideCard(); }, 6000);
  }

  private stage(id: string) {
    const p = this.percorso;
    if (!p || this.finished) return;
    const idx = p.tappe.findIndex((t) => t.audio === id);
    if (idx < 0) return;
    const q = p.tappe[idx];
    this.d.flight.hold();
    let tries = 0;
    const answers = shuffle(q.risposte.map((text, i) => ({ text, i })));
    this.ui.question(`Tappa ${idx + 1} di ${p.tappe.length}`, q.domanda, answers, (i, b) => {
      if (i === q.corretta) {
        const pts = tries === 0 ? 100 : tries === 1 ? 50 : 20;
        this.score += pts; this.ui.setScore(this.score);
        this.done++; this.ui.setProgress(this.done, p.tappe.length);
        b.classList.add('ok');
        this.goldTarget = this.d.flight.position / this.d.flight.total;
        this.ui.toast(`Esatto! +${pts}`, true);
        const row = el('div', 'g-row');
        row.append(button('Riparti', 'primary', () => { this.ui.hideCard(); this.d.flight.release(); }));
        this.ui.showCard('Risposta corretta', el('h3', '', q.risposte[q.corretta]), q.spiegazione ?? '', row);
      } else {
        tries++;
        b.classList.add('ko'); b.disabled = true;
        this.ui.toast('Non è così: riprova', false);
      }
    });
  }

  private end() {
    if (this.finished || !this.percorso) return;
    this.finished = true;
    this.goldTarget = 1;
    this.ui.hideCard();
    const max = this.percorso.tappe.length * 100;
    resultScreen(this.ui, this.g, this.score, max, () => { const p = this.percorso!; this.ui.closeScreen(); this.cleanupRun(); this.begin(p); }, this.quit);
  }

  pick() { return false; }   // durante il volo i tocchi sulla mappa restano quelli normali (foto)

  update(dt: number) {
    const f = this.d.flight;
    if (!this.percorso || !f.active) return;
    // bicicletta al posto della sfera
    f.marker.visible = false;
    const p = f.marker.position;
    const o = this.bike.obj;
    const moved = p.clone().sub(this.lastPos).setY(0);
    if (moved.lengthSq() > 0.5) o.rotation.y = Math.atan2(-moved.x, -moved.z);
    const speed = moved.length() / Math.max(dt, 1e-3);
    this.lastPos.copy(p);
    o.position.copy(p).add(new THREE.Vector3(0, -f.marker.scale.x * 0.8, 0));
    o.scale.setScalar(screenScale(this.d.camera, p, 0.05));
    this.bike.animate(dt, speed);
    // traccia d'oro: cresce fino all'ultima tappa completata
    if (this.gold) {
      this.goldNow += (this.goldTarget - this.goldNow) * (1 - Math.exp(-dt * 2));
      this.gold.geometry.instanceCount = Math.floor(this.goldNow * this.goldPts);
    }
  }

  private cleanupRun() {
    if (this.gold) { this.d.scene.remove(this.gold); this.gold.geometry.dispose(); this.gold = null; }
    if (this.goldMat) { this.d.routes.removeMaterial(this.goldMat); this.goldMat.dispose(); this.goldMat = null; }
  }

  dispose() {
    this.cleanupRun();
    this.d.scene.remove(this.bike.obj);
    this.d.flight.onStageEnd = () => {};
    this.d.flight.onExit = this.savedExit;
    this.d.flight.onEnd = this.savedEnd;
    for (const [id, v] of this.prevVisible) this.d.routes.setVisible(id, v);
    this.ui.hideCard();
    this.ui.closeScreen();
  }
}

// =====================================================================
// 3. MONUMENT MASTER – osserva e manipola i monumenti 3D
// =====================================================================
const LEVELS = [
  { key: 'facile', name: 'Facile', options: 3, mult: 1, helps: true },
  { key: 'medio', name: 'Medio', options: 4, mult: 1.5, helps: true },
  { key: 'esperto', name: 'Esperto', options: 4, mult: 2, helps: false },
];

class MonumentMaster implements Game {
  private drone: Avatar = makeDrone();
  private level = LEVELS[0];
  private score = 0;
  private completed = new Set<string>();
  private current: MonumentoGioco | null = null;
  private qIndex = 0;
  private saved: { minDistance: number; mouse: any; touches: any; autoRotate: boolean; speed: number };
  private t = 0;
  private routesVisible = true;

  constructor(private g: GameData, private d: GameDeps, private ui: GameUI, private host: GameHost, private quit: () => void) {
    const c = d.controls;
    this.saved = { minDistance: c.minDistance, mouse: { ...c.mouseButtons }, touches: { ...c.touches }, autoRotate: c.autoRotate, speed: c.autoRotateSpeed };
    d.scene.add(this.drone.obj);
    this.drone.obj.visible = false;
    this.routesVisible = d.routes.group.visible;
    d.routes.group.visible = false;   // i percorsi non coprono i monumenti
    const levels = el('div', 'g-levels');
    for (const l of LEVELS) {
      const b = button(`${l.name}${l.mult > 1 ? ` ×${l.mult}` : ''}`, l === this.level ? 'on' : '', () => {
        this.level = l;
        levels.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      });
      levels.append(b);
    }
    introScreen(ui, g, [el('div', 'g-label', 'Difficoltà'), levels,
      el('p', 'g-tip', 'Facile: 3 risposte e aiuti. Medio: 4 risposte. Esperto: 4 risposte, senza aiuti, punti doppi.')],
    () => { ui.closeScreen(); this.chooser(); });
  }

  private get list() { return (this.g.monumenti ?? []).filter((m) => this.d.monuments.items.some((i) => i.m.nome === m.nome)); }
  private get maxScore() { return this.list.reduce((t, m) => t + m.domande.length * 100 * this.level.mult, 0); }

  /** Elenco dei monumenti da esplorare. */
  private chooser() {
    this.release();
    this.ui.hideCard();
    this.ui.setProgress(this.completed.size, this.list.length);
    if (this.completed.size >= this.list.length) {
      resultScreen(this.ui, this.g, Math.round(this.score), Math.round(this.maxScore), () => { this.completed.clear(); this.score = 0; this.ui.setScore(0); this.ui.closeScreen(); this.chooser(); }, this.quit);
      return;
    }
    const grid = el('div', 'g-choices');
    for (const m of this.list) {
      const ok = this.completed.has(m.nome);
      const b = button('', `g-choice${ok ? ' done' : ''}`, () => { if (!ok) { this.ui.closeScreen(); this.open(m); } });
      const img = this.d.content().items.find((i) => i.c.id === m.contenuto);
      if (img) { const im = el('img'); im.src = img.c.file; im.alt = ''; b.append(im); }
      b.append(el('b', '', m.titolo), el('span', '', ok ? 'Completato ✓' : `${m.domande.length} domande`));
      grid.append(b);
    }
    this.ui.screen(el('div', 'g-sub', `Livello ${this.level.name}`), el('h2', '', 'Scegli un monumento'), grid);
    this.d.goAerial(true);
  }

  private item(m: MonumentoGioco) { return this.d.monuments.items.find((i) => i.m.nome === m.nome)!; }

  /** Avvicina la camera al monumento ingrandito e libera la rotazione. */
  private open(m: MonumentoGioco) {
    this.current = m; this.qIndex = 0;
    this.ui.root.classList.add('g-side');
    const it = this.item(m);
    this.d.monuments.emphasis.clear();
    this.d.monuments.emphasis.set(m.nome, 4);
    const scale = it.natural * 4 * it.factor;
    const h = Math.max(60, it.height * scale);
    const target = it.pivot.position.clone().add(new THREE.Vector3(0, h * 0.45, 0));
    const dist = Math.max(900, h * 6);
    this.d.flyTo(target.clone().add(new THREE.Vector3(0, dist * 0.45, dist)), target, 2.2);
    const c = this.d.controls;
    c.minDistance = Math.max(150, h * 1.2);
    c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    c.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    // dopo l'avvicinamento il modello inizia a ruotare piano, finché l'utente non lo prende in mano
    setTimeout(() => { if (this.current === m) { c.autoRotate = true; c.autoRotateSpeed = 0.8; } }, 2400);
    c.addEventListener('start', this.stopAuto);
    this.host.minHeight = 30;
    this.drone.obj.visible = true;
    this.drone.obj.position.copy(target).add(new THREE.Vector3(h, h, 0));
    this.ask();
  }

  private stopAuto = () => { this.d.controls.autoRotate = false; };

  private release() {
    const c = this.d.controls, s = this.saved;
    c.removeEventListener('start', this.stopAuto);
    c.minDistance = s.minDistance; c.mouseButtons = s.mouse; c.touches = s.touches;
    c.autoRotate = s.autoRotate; c.autoRotateSpeed = s.speed;
    this.host.minHeight = null;
    this.d.monuments.emphasis.clear();
    this.drone.obj.visible = false;
    this.current = null;
    this.ui.root.classList.remove('g-side');
    this.d.stopSpeak();
  }

  private ask() {
    const m = this.current!;
    const q = m.domande[this.qIndex];
    const wrongs = q.risposte.map((text, i) => ({ text, i })).filter((a) => a.i !== q.corretta);
    const opts = shuffle([{ text: q.risposte[q.corretta], i: q.corretta }, ...wrongs.slice(0, this.level.options - 1)]);
    let tries = 0, helps = 0;
    const extra: HTMLElement[] = [];
    if (this.level.helps) {
      const row = el('div', 'g-row g-helps');
      const cont = this.d.content().items.find((i) => i.c.id === m.contenuto);
      if (cont) row.append(button('📷 Foto', 'ghost', () => { helps++; this.d.openContent(cont.c); }));
      if (q.aiuto) {
        row.append(button('📖 Testo', 'ghost', () => { helps++; const p = this.ui.card.querySelector('.g-hint'); if (p) p.textContent = q.aiuto!; }));
        row.append(button('🔊 Ascolta', 'ghost', () => { helps++; this.d.speak(q.aiuto!); }));
      }
      extra.push(row, el('p', 'g-hint', ''));
    }
    extra.push(el('p', 'g-tip', 'Trascina per ruotare il monumento, pizzica o usa la rotella per avvicinarti.'));
    this.ui.question(`${m.titolo} · domanda ${this.qIndex + 1} di ${m.domande.length}`, q.domanda, opts, (i, b) => {
      if (i === q.corretta) {
        const pts = Math.max(10, (100 - tries * 30 - helps * 10)) * this.level.mult;
        this.score += pts; this.ui.setScore(Math.round(this.score));
        b.classList.add('ok');
        this.ui.toast(`Esatto! +${Math.round(pts)}`, true);
        this.qIndex++;
        const last = this.qIndex >= m.domande.length;
        if (last) this.completed.add(m.nome);
        const row = el('div', 'g-row');
        row.append(button(last ? 'Altri monumenti' : 'Prossima domanda', 'primary', () => (last ? this.chooser() : this.ask())));
        this.ui.showCard('Risposta corretta', el('h3', '', q.risposte[q.corretta]), q.aiuto ?? '', row);
      } else {
        tries++;
        b.classList.add('ko'); b.disabled = true;
        this.ui.toast('Non è così: osserva meglio', false);
      }
    }, extra);
  }

  pick() { return true; }   // in questo gioco i tocchi servono a ruotare il modello

  update(dt: number) {
    this.t += dt;
    if (!this.current) return;
    const it = this.item(this.current);
    // il drone gira lentamente attorno al monumento
    const h = Math.max(60, it.height * it.pivot.scale.x);
    const a = this.t * 0.4;
    const c = it.pivot.position;
    this.drone.obj.position.set(c.x + Math.cos(a) * h * 0.9, c.y + h * 1.05, c.z + Math.sin(a) * h * 0.9);
    this.drone.obj.rotation.y = -a;
    this.drone.obj.scale.setScalar(screenScale(this.d.camera, this.drone.obj.position, 0.02, 4));
    this.drone.animate(dt, 0);
  }

  dispose() {
    this.release();
    this.d.routes.group.visible = this.routesVisible;
    this.d.scene.remove(this.drone.obj);
    this.ui.hideCard();
    this.ui.closeScreen();
  }
}
