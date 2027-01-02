import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Itinerario } from '../layers/routes';
import type { MapFrame } from '../scene/geo';
import { t } from '../ui/i18n';
import { AmbientMusic } from '../audio/ambient';

/**
 * Punto audio lungo un itinerario: quando il volo passa nel raggio parte il commento e il volo rallenta.
 * Con `inizio` il commento parte appena si avvia il volo.
 * Il commento è un file audio (`file`) oppure un testo letto dalla sintesi vocale (`testo`).
 */
export interface AudioPoint {
  id: string; itinerario: number; titolo: string;
  file?: string; testo?: string;
  u: number; v: number; raggio?: number;
  inizio?: boolean;
}

/** Immagine collegata a un punto vicino al percorso: durante il volo compare ingrandita in una finestra. */
export interface FlightImage { id: string; titolo: string; file: string; crediti?: string | null; pos: () => THREE.Vector3 }

/** Smartphone e tablet piccoli: durante il volo l'interfaccia diventa quella di un navigatore. */
export const PHONE_QUERY = '(max-width: 640px), (max-height: 520px) and (orientation: landscape), (pointer: coarse) and (max-width: 1024px)';
const isPhone = () => matchMedia(PHONE_QUERY).matches;

/** Distanza leggibile: metri sotto il chilometro, poi chilometri con una cifra decimale. */
const fmtDist = (m: number) => (m < 950 ? `${Math.max(50, Math.round(m / 50) * 50)} m` : `${(m / 1000).toLocaleString('it-IT', { maximumFractionDigits: 1, minimumFractionDigits: m < 9950 ? 1 : 0 })} km`);

type Speaker = { speak(text: string): Promise<void>; stop(): void };

/** Dizionario di pronuncia (public/data/pronuncia.json): parola → grafia con l'accento, usata solo dalla voce. */
let pronuncia: [RegExp, string][] = [];
fetch('./data/pronuncia.json').then((r) => (r.ok ? r.json() : {})).then((d: Record<string, string>) => {
  pronuncia = Object.entries(d).filter(([k]) => !k.startsWith('_')).map(([k, v]) => [new RegExp(`\\b${k}\\b`, 'g'), v]);
}).catch(() => {});
const perVoce = (text: string) => pronuncia.reduce((t, [re, v]) => t.replace(re, v), text);

/** Frasi brevi: alcuni browser interrompono le letture lunghe e una frase per volta suona più naturale. */
function sentences(text: string): string[] {
  return text.match(/[^.!?;]+[.!?;]*/g)?.map((x) => x.trim()).filter(Boolean) ?? [text];
}

/** Sceglie la voce italiana migliore del browser: prima quelle neurali/naturali, poi Google/Apple di qualità. */
function bestItalianVoice(): SpeechSynthesisVoice | null {
  const vs = speechSynthesis.getVoices().filter((v) => v.lang?.toLowerCase().replace('_', '-').startsWith('it'));
  if (!vs.length) return null;
  const score = (v: SpeechSynthesisVoice) => {
    const n = v.name.toLowerCase();
    let s = 0;
    if (/natural|neural|online/.test(n)) s += 50;          // Edge: Elsa, Isabella, Diego… Online (Natural)
    if (/premium|enhanced|siri/.test(n)) s += 40;          // Safari / macOS: voci scaricate di qualità
    if (/google/.test(n)) s += 30;                         // Chrome: Google italiano
    if (/federica|alice|paola|isabella|elsa|diego|luca/.test(n)) s += 5;
    if (v.lang === 'it-IT') s += 3;
    if (/compact|espeak/.test(n)) s -= 40;
    return s;
  };
  return vs.sort((a, b) => score(b) - score(a))[0];
}

async function browserVoices(): Promise<void> {
  if (speechSynthesis.getVoices().length) return;
  await new Promise<void>((r) => {
    const done = () => r();
    speechSynthesis.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 2500);
  });
}

/** Sintesi vocale: voce Claude dove la pagina la offre, altrimenti la migliore voce italiana del browser; il testo resta a schermo. */
export async function makeSpeaker(): Promise<Speaker | null> {
  const c = (window as any).claude;
  try {
    const tts = c?.use ? await Promise.race([c.use('tts'), new Promise((r) => setTimeout(() => r(null), 5000))]) as any : null;
    if (tts) {
      return {
        // una frase per riga: intonazione più curata e pause naturali tra le frasi
        speak: (text) => tts.speak(sentences(perVoce(text)).map((t) => ({ text: t })), { language: 'it', voice: CONFIG.flight.voice, rate: CONFIG.flight.voiceRate }).then(() => undefined),
        stop: () => { tts.stop().catch(() => {}); },
      };
    }
  } catch { /* nessuna voce Claude in questa vista */ }
  if (!('speechSynthesis' in window)) return null;
  await browserVoices();
  let token = 0;
  return {
    speak: async (text) => {
      const my = ++token;
      speechSynthesis.cancel();
      const voice = bestItalianVoice();
      for (const part of sentences(perVoce(text))) {
        if (my !== token) return;
        await new Promise<void>((res, rej) => {
          const u = new SpeechSynthesisUtterance(part);
          u.lang = voice?.lang ?? 'it-IT';
          if (voice) u.voice = voice;
          u.rate = CONFIG.flight.voiceRate;
          u.pitch = 1;
          u.onend = () => res();
          u.onerror = (e) => (e.error === 'interrupted' || e.error === 'canceled' ? res() : rej(e));
          speechSynthesis.speak(u);
        });
      }
    },
    stop: () => { token++; speechSynthesis.cancel(); },
  };
}

/**
 * Volo lungo un itinerario: la camera sta in alto (CONFIG.flight.height) e guarda il percorso
 * dall'indietro con un'inclinazione di circa 45°. Play/Pausa, velocità, barra di avanzamento,
 * commenti audio geoposizionati.
 */
export class RouteFlight {
  active = false;
  playing = false;
  route: Itinerario | null = null;
  private curve: THREE.CatmullRomCurve3 | null = null;
  private length = 1;
  private s = 0;
  private mul = 1;
  /** Moltiplicatore di velocità impostato dai giochi (1 = normale). */
  speedFactor = 1;
  /** Curva del percorso in volo (per posizionare avatar esattamente sul tracciato). */
  get path() { return this.curve; }
  private v = 0;   // velocità attuale (m/s), che si avvicina con dolcezza a quella richiesta
  private dir = new THREE.Vector3(0, 0, -1);
  private trans: { t: number; p0: THREE.Vector3; q0: THREE.Quaternion } | null = null;
  private audioPts: (AudioPoint & { pos: THREE.Vector3; s: number; done: boolean })[] = [];
  private images: (FlightImage & { s: number })[] = [];
  private shownImages = '';
  private gallery: HTMLDivElement;
  private music = new AmbientMusic();
  /** Tappe aggiunte da fuori (itinerari creati dall'utente): nomi per il navigatore, senza commento. */
  extraAudio: AudioPoint[] = [];
  /** Immagini da mostrare nella finestra durante il volo (fornite dalla pagina). */
  getImages: () => FlightImage[] = () => [];
  onImage: (id: string) => void = () => {};
  private audio: HTMLAudioElement | null = null;
  private speaking = false;
  private speaker: Promise<Speaker | null>;
  private bar: HTMLDivElement;
  private caption: HTMLDivElement;
  /** Navigatore (solo smartphone): in alto la prossima tappa, in basso quanto manca. */
  private navTop: HTMLDivElement;
  private navText = '';
  private navImage: FlightImage | null = null;
  /** Smartphone: foto a tutto schermo del punto che l'audio sta raccontando. */
  private photo: HTMLDivElement;
  private photoTimer = 0;
  private cam: THREE.PerspectiveCamera | null = null;
  private phone = false;
  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();
  /** Sfera colorata nel punto inquadrato dalla camera (sostituisce quella che fa avanti e indietro). */
  marker = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshStandardMaterial({ roughness: 0.35 }));
  onExit: () => void = () => {};
  /** Chiamata quando finisce il commento di una tappa (usata dai giochi per le domande). */
  onStageEnd: (id: string) => void = () => {};
  /** Chiamata a fine itinerario, quando l'ultimo commento è terminato. */
  onEnd: () => void = () => {};
  private endTimer = 0;
  private currentId: string | null = null;
  /** Posizione lungo il percorso (m) e lunghezza totale. */
  get position() { return this.s; }
  get total() { return this.length; }
  /** Ferma il movimento senza chiudere il volo (es. per una domanda del gioco). */
  hold() { this.playing = false; this.renderButton(); }
  release() { this.playing = true; this.music.start(); this.renderButton(); }

  constructor(
    public audioData: AudioPoint[], private map: MapFrame,
    private getHeight: (x: number, z: number) => number | null,
  ) {
    this.speaker = makeSpeaker();
    this.marker.visible = false;
    this.marker.renderOrder = 3;
    // contorno bianco
    this.marker.add(new THREE.Mesh(new THREE.SphereGeometry(1 + CONFIG.flight.markerBorder, 32, 20), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.BackSide })));
    this.caption = document.createElement('div');
    this.caption.id = 'caption';
    this.caption.hidden = true;
    this.caption.setAttribute('aria-live', 'polite');
    this.gallery = document.createElement('div');
    this.gallery.id = 'flightgallery';
    this.gallery.hidden = true;
    this.bar = document.createElement('div');
    this.bar.id = 'flightbar';
    this.bar.hidden = true;
    this.photo = document.createElement('div');
    this.photo.id = 'poi-photo';
    this.photo.hidden = true;
    this.photo.innerHTML = '<img alt=""><div class="cap"></div>';
    this.photo.addEventListener('click', () => this.hidePhoto());   // un tocco la chiude prima
    this.navTop = document.createElement('div');
    this.navTop.id = 'navtop';
    this.navTop.hidden = true;
    this.navTop.innerHTML = `
      <button class="thumb" aria-label="Apri l'immagine"><img alt=""></button>
      <div class="what"><small></small><b></b></div>
      <div class="dist"></div>`;
    this.navTop.querySelector('.thumb')!.addEventListener('click', () => { if (this.navImage) this.onImage(this.navImage.id); });
    this.bar.innerHTML = `
      <button class="pill play"></button>
      <div class="nav"><div class="track"><i></i></div><div class="left"></div></div>
      <div class="info">
        <div class="name"><b class="swatch"></b><span></span></div>
        <input class="progress" type="range" min="0" max="1000" value="0" aria-label="Avanzamento">
        <div class="status" aria-live="polite"></div>
      </div>
      <label class="speed"><span>${t('speed')}</span>
        <select>${CONFIG.flight.speeds.map((v) => `<option value="${v}"${v === 1 ? ' selected' : ''}>${v}×</option>`).join('')}</select>
      </label>
      <button class="pill exit" aria-label="${t('exitFlight')}"><span class="ic">✕</span><span class="lb">${t('exitFlight')}</span></button>`;
    // il testo del commento sta sempre sopra la barra, qualunque sia la sua altezza (su smartphone va a capo)
    if ('ResizeObserver' in window) {
      new ResizeObserver(() => {
        if (!this.bar.hidden) document.documentElement.style.setProperty('--fb-h', `${this.bar.offsetHeight}px`);
      }).observe(this.bar);
    }
    document.body.append(this.caption, this.gallery, this.photo, this.navTop, this.bar);
    this.q('.play').addEventListener('click', () => this.toggle());
    this.q('.exit').addEventListener('click', () => this.onExit());
    this.q<HTMLSelectElement>('select').addEventListener('change', (e) => { this.mul = +(e.target as HTMLSelectElement).value; });
    this.q<HTMLInputElement>('.progress').addEventListener('input', (e) => {
      this.s = (+(e.target as HTMLInputElement).value / 1000) * this.length;
      this.stopAudio();
      for (const a of this.audioPts) a.done = a.s < this.s - 50;
    });
  }

  private q<T extends HTMLElement = HTMLElement>(sel: string) { return this.bar.querySelector(sel) as T; }

  /** Porta la camera sopra la partenza dell'itinerario, pronta per il volo. */
  start(it: Itinerario, camera: THREE.Camera) {
    if (!it.runner) return;
    this.stopAudio();
    this.route = it;
    this.curve = it.runner.curve;
    this.length = it.runner.length;
    if (this.route && this.route !== it && this.route.runner) this.route.runner.mesh.visible = this.route.visible;
    this.s = 0;
    this.active = true;
    this.playing = true;   // parte subito: animazione e commento iniziale
    this.dir.copy(CONFIG.flight.northUp ? new THREE.Vector3(0, 0, -1) : this.direction(0));
    const mat = this.marker.material as THREE.MeshStandardMaterial;
    mat.color.set(it.data.colore); mat.emissive.set(it.data.colore); mat.emissiveIntensity = 0.6;
    this.marker.visible = true;
    it.runner.mesh.visible = false;
    this.trans = { t: 0, p0: camera.position.clone(), q0: camera.quaternion.clone() };
    this.audioPts = [...this.audioData, ...this.extraAudio].filter((a) => a.itinerario === it.data.id).map((a) => {
      const { x, z } = this.map.toWorld(a.u, a.v);
      const pos = new THREE.Vector3(x, this.getHeight(x, z) ?? 0, z);
      return { ...a, pos, s: a.inizio ? 0 : this.sOf(pos), done: false };
    }).sort((a, b) => a.s - b.s);
    // immagini vicine al percorso, nell'ordine in cui si incontrano
    this.images = [];
    for (const im of this.getImages()) {
      const p = im.pos();
      const { s, d } = this.nearest(p);
      if (d <= CONFIG.flight.imageRadius) this.images.push({ ...im, s });
    }
    this.shownImages = '';
    this.gallery.hidden = true;
    this.music.start();
    this.q('.name span').textContent = it.data.nome;
    this.q('.swatch').style.background = it.data.colore;
    const nAudio = this.audioPts.filter((a) => a.file || a.testo).length;
    this.q('.status').textContent = nAudio ? `${nAudio} ${nAudio === 1 ? 'commento' : 'commenti'} audio lungo il percorso`
      : this.audioPts.length ? `${this.audioPts.length} tappe` : '';
    this.bar.hidden = false;
    this.phone = isPhone();
    this.navText = '';
    this.navImage = null;
    this.navTop.hidden = !this.phone;
    (this.q('.track i') as HTMLElement).style.background = it.data.colore;
    this.navTop.style.setProperty('--route', it.data.colore);
    this.renderButton();
  }

  stop() {
    this.active = false;
    this.playing = false;
    this.stopAudio();
    this.music.stop();
    this.bar.hidden = true;
    this.navTop.hidden = true;
    this.gallery.hidden = true;
    this.hidePhoto(true);
    this.shownImages = '';
    this.marker.visible = false;
    if (this.route?.runner) this.route.runner.mesh.visible = this.route.visible;
  }

  toggle() {
    if (this.s >= this.length) { this.s = 0; this.audioPts.forEach((a) => (a.done = false)); this.playing = false; }
    this.playing = !this.playing;
    if (this.playing) this.music.start(); else { this.stopAudio(); this.music.stop(); }
    this.renderButton();
  }

  private renderButton() {
    const label = this.playing ? t('pause') : t('play');
    this.q('.play').innerHTML = `<span class="ic">${this.playing ? '❚❚' : '▶'}</span><span class="lb">${label}</span>`;
    this.q('.play').setAttribute('aria-label', label);
  }

  private stopAudio() {
    this.currentId = null;
    if (this.audio) { this.audio.pause(); this.audio = null; }
    if (this.speaking) { this.speaking = false; this.speaker.then((s) => s?.stop()); }
    this.caption.hidden = true;
    this.music.duck(false);
  }

  private resumeAfterAudio() {
    const id = this.currentId;
    this.currentId = null;
    this.audio = null;
    this.speaking = false;
    this.caption.hidden = true;
    this.music.duck(false);
    // la sfera riparte: la foto si dissolve
    this.hidePhoto();
    if (id) this.onStageEnd(id);
  }

  private async playAudio(a: AudioPoint) {
    this.currentId = a.id;
    this.music.duck(true);
    this.caption.replaceChildren();
    const b = document.createElement('b'); b.textContent = a.titolo;
    const p = document.createElement('p'); p.textContent = a.testo ?? '';
    this.caption.append(b, p);
    this.caption.hidden = false;
    if (this.phone && !a.inizio && (a.file || a.testo)) this.showPhoto(a);
    if (a.file) {
      const el = new Audio(a.file);
      this.audio = el;
      el.addEventListener('ended', () => { if (this.audio === el) this.resumeAfterAudio(); });
      el.play().catch(() => { if (this.audio === el) this.resumeAfterAudio(); });
      return;
    }
    if (!a.testo) { this.resumeAfterAudio(); return; }
    this.speaking = true;
    const sp = await this.speaker;
    const readMs = Math.min(15000, 2500 + a.testo.length * 55);   // tempo di lettura, se non c'è voce
    try {
      if (sp) await sp.speak(a.testo);
      else await new Promise((r) => setTimeout(r, readMs));
    } catch {
      // voce non disponibile o interrotta: il testo resta a schermo per il tempo di lettura
      if (this.speaking) await new Promise((r) => setTimeout(r, readMs));
    }
    if (this.speaking) this.resumeAfterAudio();
  }

  /** Punto del percorso più vicino a p: distanza dalla partenza (s) e distanza dal percorso (d), in metri. */
  private nearest(p: THREE.Vector3) {
    const n = Math.max(400, Math.ceil(this.length / 100));
    let best = 0, bd = Infinity;
    const q = new THREE.Vector3();
    for (let i = 0; i <= n; i++) {
      this.curve!.getPointAt(i / n, q);
      const d = (q.x - p.x) ** 2 + (q.z - p.z) ** 2;
      if (d < bd) { bd = d; best = i / n; }
    }
    return { s: best * this.length, d: Math.sqrt(bd) };
  }
  private sOf(p: THREE.Vector3) { return this.nearest(p).s; }

  /**
   * Smartphone: mentre l'audio racconta un punto e la sfera rallenta, la sua immagine esce dal punto
   * sulla mappa e si apre a tutto schermo; quando la sfera riparte si dissolve.
   */
  private showPhoto(a: AudioPoint & { s?: number }) {
    const at = a.s ?? this.s;
    const near = this.images.filter((im) => Math.abs(im.s - at) <= CONFIG.flight.photoRange)
      .sort((x, y) => Math.abs(x.s - at) - Math.abs(y.s - at))[0];
    if (!near) return;
    clearTimeout(this.photoTimer);
    const el = this.photo, img = el.querySelector('img')!;
    img.src = near.file; img.alt = near.titolo;
    const cap = el.querySelector('.cap')!;
    cap.textContent = near.titolo;
    if (near.crediti) { const sm = document.createElement('small'); sm.textContent = near.crediti; cap.append(sm); }
    // punto di partenza: il punto d'interesse sullo schermo
    let x = innerWidth / 2, y = innerHeight / 2;
    if (this.cam) {
      const p = near.pos().clone().project(this.cam);
      if (p.z < 1) { x = THREE.MathUtils.clamp(((p.x + 1) / 2) * innerWidth, 0, innerWidth); y = THREE.MathUtils.clamp(((1 - p.y) / 2) * innerHeight, 0, innerHeight); }
    }
    el.classList.remove('in', 'out');
    el.style.setProperty('--ox', `${x}px`);
    el.style.setProperty('--oy', `${y}px`);
    el.hidden = false;
    img.decode().catch(() => undefined).then(() => requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!el.hidden && !el.classList.contains('out')) el.classList.add('in');
    })));
  }

  private hidePhoto(now = false) {
    const el = this.photo;
    if (el.hidden) return;
    clearTimeout(this.photoTimer);
    if (now) { el.hidden = true; el.classList.remove('in', 'out'); return; }
    el.classList.add('out');
    this.photoTimer = window.setTimeout(() => { el.hidden = true; el.classList.remove('in', 'out'); }, 1300);
  }

  /** Finestra con le immagini del tratto che si sta sorvolando. */
  private updateGallery() {
    // le immagini compaiono quando la sfera passa accanto al loro punto e spariscono poco dopo
    const B = CONFIG.flight.imageBefore, A = CONFIG.flight.imageAfter;
    let now = this.images.filter((im) => this.s >= im.s - B && this.s <= im.s + A)
      .sort((a, b) => a.s - b.s).slice(0, 3);
    // smartphone: una sola immagine, la più vicina alla sfera
    if (now.length > 1 && matchMedia('(max-width: 640px), (max-height: 520px) and (orientation: landscape), (pointer: coarse) and (max-width: 1024px)').matches)
      now = [now.reduce((a, b) => (Math.abs(b.s - this.s) < Math.abs(a.s - this.s) ? b : a))];
    const key = now.map((i) => i.id).join('|');
    if (key === this.shownImages) return;
    this.shownImages = key;
    if (this.phone) {
      // navigatore: niente finestra delle immagini, solo una miniatura nel riquadro in alto (si apre toccandola)
      this.gallery.hidden = true;
      this.navImage = now[0] ?? null;
      const th = this.navTop.querySelector('.thumb') as HTMLButtonElement;
      th.hidden = !this.navImage;
      if (this.navImage) { const img = th.querySelector('img')!; img.src = this.navImage.file; img.alt = this.navImage.titolo; }
      return;
    }
    if (!now.length) { this.gallery.classList.remove('show'); setTimeout(() => { if (!this.shownImages) this.gallery.hidden = true; }, 400); return; }
    this.gallery.replaceChildren(...now.map((im) => {
      const fig = document.createElement('figure');
      const img = document.createElement('img'); img.src = im.file; img.alt = im.titolo;
      const cap = document.createElement('figcaption'); cap.textContent = im.titolo;
      if (im.crediti) { const sm = document.createElement('small'); sm.textContent = im.crediti; cap.append(sm); }
      fig.append(img, cap);
      fig.addEventListener('click', () => this.onImage(im.id));
      return fig;
    }));
    this.gallery.dataset.n = String(now.length);
    this.gallery.hidden = false;
    requestAnimationFrame(() => this.gallery.classList.add('show'));
  }

  /** Punto del percorso sul terreno alla distanza s dalla partenza. */
  private ground(s: number, out = new THREE.Vector3()) {
    this.curve!.getPointAt(THREE.MathUtils.clamp(s / this.length, 0, 1), out);
    out.y = this.getHeight(out.x, out.z) ?? out.y;
    return out;
  }

  /** Direzione di marcia (orizzontale), media su un tratto per evitare scatti nelle curve. */
  private direction(s: number) {
    const w = CONFIG.flight.directionWindow;
    const a = this.ground(s - w), b = this.ground(s + w);
    const d = b.sub(a).setY(0);
    return d.lengthSq() > 1 ? d.normalize() : this.dir.clone();
  }

  update(dt: number, camera: THREE.PerspectiveCamera) {
    if (!this.active || !this.curve) return;
    this.cam = camera;
    const F = CONFIG.flight;
    if (this.playing) {
      // veloce quando non c'è parlato; durante il commento rallenta molto, senza fermarsi
      const want = (this.audio || this.speaking ? F.speechSpeed : F.speed * this.speedFactor) * this.mul;
      this.v += (want - this.v) * (1 - Math.exp(-dt * 1.5));
      this.s += this.v * dt;
      if (this.s >= this.length) {
        this.s = this.length; this.playing = false; this.renderButton();
        this.q('.status').textContent = t('routeEnd');
        if (!this.audio && !this.speaking) this.music.stop();
        this.endTimer = 0.001;
      }
    }
    if (this.endTimer > 0 && !this.playing) {
      if (!this.audio && !this.speaking) this.endTimer += dt;
      if (this.endTimer > 2) { this.endTimer = 0; this.onEnd(); return; }
    } else this.endTimer = 0;
    this.q<HTMLInputElement>('.progress').value = String(Math.round((this.s / this.length) * 1000));

    // camera alta, arretrata rispetto al punto e rivolta verso di esso a circa 45°
    const target = this.ground(this.s);
    // camera sempre a sud del punto, rivolta a nord: orientamento sud-nord come nella cartografia
    // su smartphone, come in un navigatore, la direzione di marcia è sempre verso l'alto
    if (F.northUp && !this.phone) this.dir.set(0, 0, -1);
    else this.dir.lerp(this.direction(this.s), 1 - Math.exp(-dt * F.turnSmoothing)).setY(0).normalize();
    const pos = target.clone().addScaledVector(this.dir, -F.height * F.backRatio).add(new THREE.Vector3(0, F.height, 0));
    const g = this.getHeight(pos.x, pos.z);
    if (g !== null && pos.y < g + F.minClearance) pos.y = g + F.minClearance;
    // navigatore: la camera guarda un po' più avanti, così la sfera sta nella parte bassa dello schermo
    const look = this.phone ? target.clone().addScaledVector(this.dir, F.height * F.phoneLookAhead) : target;
    this.tmpM.lookAt(pos, look, camera.up);
    this.tmpQ.setFromRotationMatrix(this.tmpM);

    if (this.trans) {
      this.trans.t = Math.min(1, this.trans.t + dt / F.approachSeconds);
      const e = this.trans.t < 0.5 ? 4 * this.trans.t ** 3 : 1 - (-2 * this.trans.t + 2) ** 3 / 2;
      camera.position.lerpVectors(this.trans.p0, pos, e);
      camera.quaternion.slerpQuaternions(this.trans.q0, this.tmpQ, e);
      if (this.trans.t >= 1) this.trans = null;
    } else {
      camera.position.lerp(pos, 1 - Math.exp(-dt * 6));
      camera.quaternion.slerp(this.tmpQ, 1 - Math.exp(-dt * 6));
    }

    // sfera nel punto inquadrato, di dimensione costante sullo schermo
    const r = Math.max(F.markerMinRadius, camera.position.distanceTo(target) * F.markerScreenSize);
    this.marker.position.copy(target).add(new THREE.Vector3(0, r * (1 + CONFIG.flight.markerBorder), 0));
    this.marker.scale.setScalar(r);

    // commenti audio: partono quando il volo arriva al loro punto del percorso (quello d'inizio subito);
    // se un commento è ancora in corso il successivo attende, ma si salta se ormai è troppo indietro
    if (!this.audio && !this.speaking && (this.playing || this.s === 0)) {
      for (const a of this.audioPts) {
        if (a.done) continue;
        if (this.s < a.s - (a.raggio ?? F.audioRadius)) break;
        a.done = true;
        if (this.s <= a.s + F.audioLate) { this.playAudio(a); break; }
      }
    }
    this.updateGallery();
    if (this.phone) this.updateNav();
  }

  /** Navigatore: tappa in corso o prossima tappa con la distanza, e in basso quanto manca all'arrivo. */
  private updateNav() {
    const stages = this.audioPts.filter((a) => !a.inizio);
    const playing = this.currentId ? this.audioPts.find((a) => a.id === this.currentId) : null;
    const next = stages.find((a) => a.s > this.s + 20 && !a.done);
    let kind: string, name: string, dist = '';
    if (playing) { kind = playing.inizio ? '🔊 Introduzione' : '🔊 Ora'; name = playing.inizio ? (this.route?.data.nome ?? playing.titolo) : playing.titolo; }
    else if (next) { kind = 'Prossima tappa'; name = next.titolo; dist = fmtDist(next.s - this.s); }
    else if (this.s < this.length - 20) { kind = 'Verso l\'arrivo'; name = this.route?.data.nome ?? ''; dist = fmtDist(this.length - this.s); }
    else { kind = 'Arrivo'; name = this.route?.data.nome ?? ''; }
    const passed = stages.filter((a) => a.s <= this.s + 20).length;
    const left = this.length - this.s;
    const bottom = left > 20 ? `Mancano ${fmtDist(left)}${stages.length ? ` · tappa ${Math.min(stages.length, passed + (playing && !playing.inizio ? 0 : 1))} di ${stages.length}` : ''}` : 'Arrivato';
    const text = [kind, name, dist, bottom].join('|');
    (this.q('.track i') as HTMLElement).style.width = `${(this.s / this.length) * 100}%`;
    if (text === this.navText) return;
    this.navText = text;
    this.navTop.querySelector('small')!.textContent = kind;
    this.navTop.querySelector('b')!.textContent = name;
    this.navTop.querySelector('.dist')!.textContent = dist;
    this.q('.nav .left').textContent = bottom;
  }
}
