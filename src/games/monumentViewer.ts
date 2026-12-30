import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/**
 * Visore a tutto schermo per i monumenti: il modello 3D isolato, grande, al centro su fondo nero.
 * Ruota da solo; l'utente può girarlo e avvicinarlo con dito o mouse.
 */
export class MonumentViewer {
  readonly canvas = document.createElement('canvas');
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100000);
  private controls: OrbitControls;
  private model: THREE.Object3D | null = null;
  private raf = 0;
  private last = 0;
  private resumeTimer = 0;
  /** Quota dello schermo lasciata libera in basso per la domanda (0–1). */
  bottomInset = 0.22;

  constructor() {
    this.canvas.id = 'monument-viewer';
    this.canvas.hidden = true;
    document.body.appendChild(this.canvas);
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.scene.background = new THREE.Color(0x000000);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x303030, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(1, 1.6, 1.2);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xf2d29a, 0.9);
    rim.position.set(-1.2, 0.8, -1);
    this.scene.add(rim);
    // piano d'appoggio appena visibile, dà profondità senza distrarre
    const floor = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshBasicMaterial({ color: 0x1a1a1a }));
    floor.rotation.x = -Math.PI / 2;
    floor.name = 'floor';
    this.scene.add(floor);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.enablePan = false;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 1.6;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    // quando l'utente lo prende in mano la rotazione si ferma, poi riparte da sola
    this.controls.addEventListener('start', () => { this.controls.autoRotate = false; clearTimeout(this.resumeTimer); });
    this.controls.addEventListener('end', () => { this.resumeTimer = window.setTimeout(() => (this.controls.autoRotate = true), 4000); });
    addEventListener('resize', () => this.resize());
    let down: { x: number; y: number; t: number } | null = null;
    this.canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
    this.canvas.addEventListener('pointerup', (e) => {
      if (!down || !this.onTap) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), dt = performance.now() - down.t;
      down = null;
      if (moved < 8 && dt < 600) {
        const r = this.canvas.getBoundingClientRect();
        this.onTap(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1));
      }
    });
  }

  /** Chiamata a ogni fotogramma (animazioni dei giochi). */
  onFrame: ((dt: number) => void) | null = null;
  /** Tocco o clic senza trascinamento, in coordinate normalizzate (-1…1). */
  onTap: ((ndc: THREE.Vector2) => void) | null = null;

  /** Mostra una copia del monumento (l'originale resta sulla mappa). */
  show(source: THREE.Object3D) {
    const m = source.clone(true);
    m.position.set(0, 0, 0);
    m.scale.setScalar(1);
    m.visible = true;
    const holder = new THREE.Group();
    holder.add(m);
    m.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(m);
    const size = box.getSize(new THREE.Vector3());
    const c = box.getCenter(new THREE.Vector3());
    m.position.set(-c.x, -box.min.y, -c.z);       // base a terra, centrato
    this.showObject(holder, size);
  }

  /** Mostra un oggetto già pronto (base a quota 0, centrato); size: ingombro da inquadrare. */
  showObject(holder: THREE.Object3D, size: THREE.Vector3, floorRadius?: number) {
    if (this.model) this.scene.remove(this.model);
    this.model = holder;
    this.scene.add(holder);
    const r = floorRadius ?? Math.max(size.x, size.z) * 0.5;
    const floor = this.scene.getObjectByName('floor')!;
    floor.scale.setScalar(r * 1.5);
    this.size.copy(size);
    this.canvas.hidden = false;
    this.resize();
    this.fit();
    this.controls.autoRotate = true;
    if (!this.raf) { this.last = performance.now(); this.loop(); }
  }

  private size = new THREE.Vector3(1, 1, 1);
  private freeFrac = 0.6;

  /** Inquadra il modello il più grande possibile: conta l'altezza e l'ingombro mentre ruota. */
  private fit() {
    const t = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const free = this.freeFrac;                                   // parte verticale libera (domanda e barra in alto)
    const spin = Math.hypot(this.size.x, this.size.z);            // ingombro orizzontale mentre gira
    const dH = (this.size.y * 0.5) / (t * free * 0.82) + spin * 0.35;
    const dW = (spin * 0.5) / (t * this.camera.aspect * 0.92) + spin * 0.5;
    const d = Math.max(dH, dW);
    this.controls.target.set(0, this.size.y * 0.45, 0);
    const dir = this.camera.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-6 || !this.fitted) dir.set(0, 0.32, 1);
    this.camera.position.copy(this.controls.target).add(dir.normalize().multiplyScalar(d));
    this.controls.minDistance = d * 0.3;
    this.controls.maxDistance = d * 2.2;
    this.camera.near = d / 200; this.camera.far = d * 20;
    this.camera.updateProjectionMatrix();
    this.fitted = true;
  }
  private fitted = false;

  hide() {
    this.fitted = false;
    this.onFrame = null;
    this.onTap = null;
    this.canvas.hidden = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.model) { this.scene.remove(this.model); this.model = null; }
  }

  get visible() { return !this.canvas.hidden; }

  private resize() {
    const w = innerWidth, h = innerHeight;
    this.bottomInset = w < 640 ? 0.3 : 0.26;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // il monumento sta al centro della parte libera, tra la barra del gioco in alto e la domanda in basso
    const top = 140, bottom = h * this.bottomInset;
    this.freeFrac = Math.max(0.3, (h - top - bottom) / h);
    this.camera.setViewOffset(w, h, 0, h / 2 - (top + h - bottom) / 2, w, h);
    this.camera.updateProjectionMatrix();
    if (this.fitted) this.fit();
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.onFrame?.(dt);
    this.controls.update(dt);
    this.renderer.render(this.scene, this.camera);
  };
}
