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
import { MonumentViewer } from './monumentViewer';
import { splitMonument, Puzzle, type Split } from './recomposition';

// ---------- dati dei giochi (public/data/giochi.json, testi modificabili dalla redazione) ----------
export interface TappaCaccia { contenuto: string; indizio: string; rivelazione: string; }
export interface Domanda { domanda: string; risposte: string[]; corretta: number; spiegazione?: string; aiuto?: string; }
export interface TappaItinerario extends Domanda { audio: string; }
/** Domanda a risposta sì/no del gioco sui monumenti. */
export interface DomandaSiNo { domanda: string; risposta: boolean; aiuto?: string; spiegazione?: string; }
export interface MonumentoGioco { nome: string; titolo: string; contenuto?: string; domande?: DomandaSiNo[] | Domanda[]; }
export interface GameData {
  id: string; tipo: 'caccia' | 'itinerario' | 'monumenti' | 'ricomposizione' | string;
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
    else if (g.tipo === 'ricomposizione') this.game = new Recomposer(g, this.d, this.ui, () => this.exit());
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
/** Velocità della bici rispetto al volo normale. */
const CONFIG_BIKE_SPEED = 0.4;

class RouteRider implements Game {
  private bike: Avatar = makeBike();
  private percorso: { itinerario: number; tappe: TappaItinerario[] } | null = null;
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
    // l'avvio del volo lascia visibile solo questo itinerario e le sue icone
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
    this.d.flight.speedFactor = CONFIG_BIKE_SPEED;   // in bici si va più piano: le curve si vedono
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
    const curve = f.path;
    if (!curve) return;
    // la bici sta esattamente sul tracciato e segue ogni curva: posizione e direzione dalla curva del percorso
    const u = THREE.MathUtils.clamp(f.position / f.total, 0, 1);
    const p = curve.getPointAt(u);
    const o = this.bike.obj;
    const ahead = curve.getPointAt(Math.min(1, u + 25 / f.total));
    const behind = curve.getPointAt(Math.max(0, u - 25 / f.total));
    const dx = ahead.x - behind.x, dz = ahead.z - behind.z;
    if (dx * dx + dz * dz > 1) {
      const want = Math.atan2(-dx, -dz);
      let diff = want - o.rotation.y;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      o.rotation.y += diff * (1 - Math.exp(-dt * 14));
    }
    const speed = p.distanceTo(this.lastPos) / Math.max(dt, 1e-3);
    this.lastPos.copy(p);
    o.position.copy(p);
    o.scale.setScalar(screenScale(this.d.camera, p, 0.045));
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
    this.d.flight.speedFactor = 1;
    this.d.flight.onExit = this.savedExit;
    this.d.flight.onEnd = this.savedEnd;
    this.ui.hideCard();
    this.ui.closeScreen();
  }
}

// =====================================================================
// 3. MONUMENT GAME – monumenti 3D isolati su fondo nero, una domanda sì/no alla volta
// =====================================================================
const LEVELS = [
  { key: 'facile', name: 'Facile', mult: 1, helpCost: 5, helps: true },
  { key: 'medio', name: 'Medio', mult: 1.5, helpCost: 15, helps: true },
  { key: 'esperto', name: 'Esperto', mult: 2, helpCost: 0, helps: false },
];

class MonumentMaster implements Game {
  private viewer = new MonumentViewer();
  private level = LEVELS[0];
  private score = 0;
  private streak = 0;
  private rounds: { m: MonumentoGioco; q: DomandaSiNo }[] = [];
  private index = 0;
  private shownMonument = '';

  constructor(private g: GameData, private d: GameDeps, private ui: GameUI, private host: GameHost, private quit: () => void) {
    const levels = el('div', 'g-levels');
    for (const l of LEVELS) {
      const b = button(`${l.name}${l.mult > 1 ? ` ×${l.mult}` : ''}`, l === this.level ? 'on' : '', () => {
        this.level = l;
        levels.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      });
      levels.append(b);
    }
    introScreen(ui, g, [el('div', 'g-label', 'Difficoltà'), levels,
      el('p', 'g-tip', 'Facile: aiuti quasi gratis. Medio: punti ×1,5, gli aiuti costano di più. Esperto: punti doppi, senza aiuti.')],
    () => { ui.closeScreen(); this.begin(); });
  }

  private begin() {
    const list = (this.g.monumenti ?? []).filter((m) => this.d.monuments.items.some((i) => i.m.nome === m.nome));
    this.rounds = shuffle(list).flatMap((m) => ((m.domande ?? []) as DomandaSiNo[]).map((q) => ({ m, q })));
    this.index = 0; this.score = 0; this.streak = 0; this.shownMonument = '';
    this.ui.setScore(0);
    this.ui.root.classList.add('g-mono');
    this.round();
  }

  private get maxScore() { return this.rounds.length * 100 * this.level.mult; }

  private round() {
    this.ui.setProgress(this.index, this.rounds.length);
    if (this.index >= this.rounds.length) {
      this.viewer.hide();
      this.ui.hideCard();
      this.ui.root.classList.remove('g-mono');
      resultScreen(this.ui, this.g, Math.round(this.score), Math.round(this.maxScore), () => { this.ui.closeScreen(); this.begin(); }, this.quit);
      return;
    }
    const { m, q } = this.rounds[this.index];
    if (this.shownMonument !== m.nome) {
      const it = this.d.monuments.items.find((i) => i.m.nome === m.nome)!;
      this.viewer.show(it.pivot);
      this.shownMonument = m.nome;
    }
    let helps = 0;
    const hint = el('p', 'g-hint', '');
    const extra: HTMLElement[] = [];
    if (this.level.helps) {
      const cost = this.level.helpCost;
      const row = el('div', 'g-row g-helps');
      const use = () => { helps++; };
      const cont = this.d.content().items.find((i) => i.c.id === m.contenuto);
      if (cont) row.append(button('📷 Foto', 'ghost small', () => { use(); this.d.openContent(cont.c); }));
      if (q.aiuto) {
        row.append(button('📖 Testo', 'ghost small', () => { use(); hint.textContent = q.aiuto!; }));
        row.append(button('🔊 Ascolta', 'ghost small', () => { use(); this.d.speak(`${m.titolo}. ${q.aiuto}`); }));
      }
      row.append(el('span', 'g-cost', `aiuto −${cost}`));
      extra.push(row, hint);
    }
    const yesno = el('div', 'g-yesno');
    const answer = (v: boolean) => {
      yesno.querySelectorAll('button').forEach((x) => ((x as HTMLButtonElement).disabled = true));
      this.d.stopSpeak();
      const ok = v === q.risposta;
      let pts = 0;
      if (ok) {
        this.streak++;
        pts = Math.max(10, 100 - helps * this.level.helpCost) * this.level.mult + (this.streak >= 3 ? 20 : 0);
        this.score += pts;
        this.ui.setScore(Math.round(this.score));
        this.ui.toast(this.streak >= 3 ? `Esatto! +${Math.round(pts)} · serie di ${this.streak}` : `Esatto! +${Math.round(pts)}`, true);
      } else {
        this.streak = 0;
        this.ui.toast('Sbagliato', false);
      }
      const row = el('div', 'g-row');
      row.append(button(this.index + 1 < this.rounds.length ? 'Avanti' : 'Risultato', 'primary', () => { this.index++; this.round(); }));
      this.ui.showCard(`${m.titolo} · ${ok ? 'risposta esatta' : 'risposta sbagliata'}`,
        el('h3', '', `${q.risposta ? 'Sì' : 'No'}: ${q.spiegazione ?? ''}`), row);
    };
    yesno.append(button('Sì', 'g-yes', () => answer(true)), button('No', 'g-no', () => answer(false)));
    this.ui.showCard(`${m.titolo} · domanda ${this.index + 1} di ${this.rounds.length}`, el('h3', '', q.domanda), yesno, ...extra);
  }

  pick() { return true; }
  update() { /* il visore ha il suo ciclo di disegno */ }

  dispose() {
    this.viewer.hide();
    this.viewer.canvas.remove();
    this.d.stopSpeak();
    this.ui.root.classList.remove('g-mono');
    this.ui.hideCard();
    this.ui.closeScreen();
    void this.host;
  }
}

// =====================================================================
// 4. RECOMPOSITION – monumenti originali scomposti in 4 pezzi da ricomporre
// =====================================================================
const RLEVELS = [
  { key: 'facile', name: 'Facile', mult: 1, rotate: false, helps: true },
  { key: 'medio', name: 'Medio', mult: 1.5, rotate: true, helps: true },
  { key: 'esperto', name: 'Esperto', mult: 2, rotate: true, helps: false },
];
const PREVIEW_COST = 60, PHOTO_COST = 20;
/** Distacco fra i pezzi, in frazione dell'altezza del monumento. */
const GAP = 0.14;

class Recomposer implements Game {
  private viewer = new MonumentViewer();
  private level = RLEVELS[1];
  private list: MonumentoGioco[] = [];
  private index = 0;
  private score = 0;
  private split: Split | null = null;
  private puzzle: Puzzle | null = null;
  private holder = new THREE.Group();
  private selected = -1;
  private moves = 0;
  private helps = 0;
  private solved = false;
  private preview = 0;              // secondi di anteprima della soluzione ancora da mostrare
  private gap = 0;                  // distacco attuale fra i pezzi
  private ray = new THREE.Raycaster();
  private cache = new Map<string, Split>();

  constructor(private g: GameData, private d: GameDeps, private ui: GameUI, private quit: () => void) {
    const levels = el('div', 'g-levels');
    for (const l of RLEVELS) {
      const b = button(`${l.name}${l.mult > 1 ? ` ×${l.mult}` : ''}`, l === this.level ? 'on' : '', () => {
        this.level = l;
        levels.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      });
      levels.append(b);
    }
    introScreen(ui, g, [el('div', 'g-label', 'Difficoltà'), levels,
      el('p', 'g-tip', 'Facile: basta rimettere i pezzi nell\'ordine giusto. Medio: i pezzi sono anche ruotati. Esperto: pezzi ruotati, punti doppi, senza aiuti.')],
    () => { ui.closeScreen(); this.begin(); });
  }

  private begin() {
    this.list = shuffle((this.g.monumenti ?? []).filter((m) => this.d.monuments.items.some((i) => i.m.nome === m.nome)));
    this.index = 0; this.score = 0;
    this.ui.setScore(0);
    this.ui.root.classList.add('g-mono');
    this.round();
  }

  private get maxScore() { return this.list.length * 300 * this.level.mult; }

  private round() {
    this.ui.setProgress(this.index, this.list.length);
    if (this.index >= this.list.length) {
      this.viewer.hide();
      this.ui.hideCard();
      this.ui.root.classList.remove('g-mono');
      resultScreen(this.ui, this.g, Math.round(this.score), Math.round(this.maxScore), () => { this.ui.closeScreen(); this.begin(); }, this.quit);
      return;
    }
    const m = this.list[this.index];
    const it = this.d.monuments.items.find((i) => i.m.nome === m.nome)!;
    // modello originale, senza luci cotte: la luce è quella del visore
    let split = this.cache.get(m.nome);
    if (!split) { split = splitMonument(it.m.node); this.cache.set(m.nome, split); }
    this.split = split;
    this.puzzle = new Puzzle(split, this.level.rotate);
    this.selected = -1; this.moves = 0; this.helps = 0; this.solved = false; this.preview = 0;
    this.gap = split.height * GAP;
    this.holder = new THREE.Group();
    for (const p of split.pieces) { p.group.position.set(0, 0, 0); p.group.rotation.set(0, 0, 0); p.group.scale.setScalar(1); this.holder.add(p.group); this.highlight(split.pieces.indexOf(p), false); }
    this.layout(true);
    const size = split.size.clone();
    size.y = split.height * (1 + GAP * (split.pieces.length - 1));      // pila con i pezzi distanziati
    this.viewer.showObject(this.holder, size);
    this.viewer.onFrame = (dt) => this.animate(dt);
    this.viewer.onTap = (ndc) => this.tap(ndc);
    this.card();
  }

  /** Posizioni e rotazioni di destinazione dei pezzi; instant: senza animazione. */
  private targets() {
    const s = this.split!, pz = this.puzzle!;
    const showSolution = this.preview > 0 || this.solved;
    const gap = showSolution ? 0 : this.gap;
    const out: { y: number; r: number }[] = [];
    let cursor = 0;
    for (let slot = 0; slot < s.pieces.length; slot++) {
      const p = showSolution ? slot : pz.order[slot];
      const piece = s.pieces[p];
      out[p] = { y: showSolution ? 0 : cursor - piece.minY, r: showSolution ? 0 : pz.rot[p] };
      cursor += piece.maxY - piece.minY + gap;
    }
    return out;
  }

  private layout(instant = false) {
    const t = this.targets();
    this.split!.pieces.forEach((p, i) => {
      if (instant) { p.group.position.y = t[i].y; p.group.rotation.y = (t[i].r * Math.PI) / 2; }
    });
  }

  private animate(dt: number) {
    if (!this.split) return;
    if (this.preview > 0) { this.preview -= dt; if (this.preview <= 0) this.card(); }
    const t = this.targets();
    const k = 1 - Math.exp(-dt * 7);
    this.split.pieces.forEach((p, i) => {
      p.group.position.y += (t[i].y - p.group.position.y) * k;
      // la rotazione segue la via più breve verso il quarto di giro richiesto
      const goal = (t[i].r * Math.PI) / 2;
      let diff = goal - p.group.rotation.y;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      p.group.rotation.y += diff * k;
      // il pezzo scelto si allarga appena, per farsi riconoscere
      const sc = i === this.selected ? 1.07 : 1;
      p.group.scale.x += (sc - p.group.scale.x) * k;
      p.group.scale.z += (sc - p.group.scale.z) * k;
    });
  }

  private highlight(i: number, on: boolean) {
    for (const m of this.split!.pieces[i].materials) {
      const e = (m as THREE.MeshStandardMaterial).emissive;
      if (e) e.setHex(on ? 0x9a6400 : 0x000000);
    }
  }

  private tap(ndc: THREE.Vector2) {
    if (!this.split || this.solved || this.preview > 0) return;
    this.ray.setFromCamera(ndc, this.viewer.camera);
    const hit = this.ray.intersectObject(this.holder, true)[0];
    const p = hit ? (hit.object.userData.piece as number) : -1;
    if (p < 0 || p === undefined) { if (this.selected >= 0) this.highlight(this.selected, false); this.selected = -1; this.card(); return; }
    if (this.selected < 0) { this.selected = p; this.highlight(p, true); this.card(); return; }
    if (this.selected === p) {
      if (this.level.rotate) { this.puzzle!.rotate(p); this.moves++; this.check(); }
      return;
    }
    // secondo pezzo: scambio di posto nella pila
    this.highlight(this.selected, false);
    this.puzzle!.swap(this.selected, p);
    this.selected = -1;
    this.moves++;
    this.check();
  }

  private rotateSelected() {
    if (this.selected < 0 || this.solved) return;
    this.puzzle!.rotate(this.selected);
    this.moves++;
    this.check();
  }

  private check() {
    if (!this.puzzle!.solved) { this.card(); return; }
    this.solved = true;
    if (this.selected >= 0) this.highlight(this.selected, false);
    this.selected = -1;
    const m = this.list[this.index];
    const extra = Math.max(0, this.moves - this.puzzle!.minMoves);
    const pts = Math.max(50, 300 - extra * 15 - this.helps) * this.level.mult;
    this.score += pts;
    this.ui.setScore(Math.round(this.score));
    this.ui.toast(`Ricomposto! +${Math.round(pts)}`, true);
    const row = el('div', 'g-row');
    row.append(button(this.index + 1 < this.list.length ? 'Avanti' : 'Risultato', 'primary', () => { this.index++; this.round(); }));
    this.ui.showCard(`${m.titolo} · ricomposto`, el('h3', '', `${m.titolo} è di nuovo intero: ${this.moves} ${this.moves === 1 ? 'mossa' : 'mosse'}.`), row);
  }

  private card() {
    if (this.solved) return;
    const m = this.list[this.index];
    const pz = this.puzzle!;
    const ok = this.split!.pieces.filter((_, i) => pz.pieceOk(i)).length;
    const text = this.selected < 0
      ? 'Tocca un pezzo per sceglierlo, poi tocca il pezzo con cui scambiarlo.'
      : this.level.rotate ? 'Tocca un altro pezzo per scambiarli, oppure ruota quello scelto.' : 'Ora tocca il pezzo con cui scambiarlo.';
    const row = el('div', 'g-row g-helps');
    if (this.level.rotate) {
      const r = button('↻ Ruota', 'small', () => this.rotateSelected());
      r.disabled = this.selected < 0;
      row.append(r);
    }
    if (this.level.helps) {
      row.append(button('👁 Soluzione', 'ghost small', () => { this.helps += PREVIEW_COST; this.preview = 2.2; this.card(); }));
      const cont = this.d.content().items.find((i) => i.c.id === m.contenuto);
      if (cont) row.append(button('📷 Foto', 'ghost small', () => { this.helps += PHOTO_COST; this.d.openContent(cont.c); }));
    }
    const info = el('p', 'g-hint', `${this.preview > 0 ? 'Ecco come dev\'essere…' : `Pezzi a posto: ${ok} di ${this.split!.pieces.length}`} · mosse: ${this.moves}`);
    this.ui.showCard(`${m.titolo} · monumento ${this.index + 1} di ${this.list.length}`, el('h3', '', text), row, info);
  }

  pick() { return true; }
  update() { /* il visore ha il suo ciclo di disegno */ }

  dispose() {
    this.viewer.hide();
    this.viewer.canvas.remove();
    for (const s of this.cache.values()) for (const p of s.pieces) {
      p.group.traverse((o) => { const mesh = o as THREE.Mesh; if (mesh.isMesh) mesh.geometry.dispose(); });
      for (const m of p.materials) m.dispose();
    }
    this.cache.clear();
    this.ui.root.classList.remove('g-mono');
    this.ui.hideCard();
    this.ui.closeScreen();
  }
}
