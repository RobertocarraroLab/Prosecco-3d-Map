/** Interfaccia dei giochi: barra in alto (titolo, punteggio, avanzamento), scheda della missione, schermate e messaggi. */

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

export function button(label: string, cls = '', onClick?: () => void) {
  const b = el('button', `g-btn ${cls}`.trim(), label);
  b.type = 'button';
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

export class GameUI {
  readonly root = el('div');
  private hud = el('div', 'g-hud');
  private title = el('div', 'g-title');
  private score = el('div', 'g-score');
  private dots = el('div', 'g-dots');
  readonly card = el('div', 'g-card');
  private screenEl = el('div', 'g-screen');
  private toastEl = el('div', 'g-toast');
  onExit: () => void = () => {};

  constructor() {
    this.root.id = 'game';
    this.root.hidden = true;
    const exit = button('✕', 'g-exit', () => this.onExit());
    exit.setAttribute('aria-label', 'Esci dal gioco');
    const left = el('div', 'g-left');
    left.append(this.title, this.dots);
    this.hud.append(left, this.score, exit);
    this.card.hidden = true;
    this.screenEl.hidden = true;
    this.root.append(this.hud, this.card, this.screenEl, this.toastEl);
    document.body.appendChild(this.root);
  }

  show(title: string) { this.root.hidden = false; this.title.textContent = title; this.setScore(0); this.setProgress(0, 0); }
  hide() { this.root.hidden = true; this.card.hidden = true; this.screenEl.hidden = true; }

  setScore(n: number) { this.score.innerHTML = ''; this.score.append(el('b', '', String(n)), el('span', '', ' punti')); }

  setProgress(done: number, total: number) {
    this.dots.replaceChildren();
    for (let i = 0; i < total; i++) this.dots.append(el('i', i < done ? 'on' : i === done ? 'now' : ''));
  }

  /** Scheda in basso: titolo breve, testo e pulsanti. */
  showCard(kicker: string, ...content: (HTMLElement | string)[]) {
    this.card.replaceChildren(el('div', 'g-kicker', kicker));
    for (const c of content) this.card.append(typeof c === 'string' ? el('p', '', c) : c);
    this.card.hidden = false;
    this.card.classList.remove('pop'); void this.card.offsetWidth; this.card.classList.add('pop');
  }
  hideCard() { this.card.hidden = true; }

  /** Schermata a tutto schermo (inizio, scelta, risultato). */
  screen(...content: HTMLElement[]) {
    this.screenEl.replaceChildren(el('div', 'g-panel'));
    (this.screenEl.firstChild as HTMLElement).append(...content);
    this.screenEl.hidden = false;
  }
  closeScreen() { this.screenEl.hidden = true; }

  toast(text: string, ok: boolean) {
    this.toastEl.textContent = text;
    this.toastEl.className = `g-toast show ${ok ? 'ok' : 'ko'}`;
    clearTimeout((this.toastEl as any)._t);
    (this.toastEl as any)._t = setTimeout(() => (this.toastEl.className = 'g-toast'), 1800);
  }

  /** Domanda a scelta multipla: chiama onAnswer con l'indice originale della risposta. */
  question(kicker: string, text: string, answers: { text: string; i: number }[], onAnswer: (i: number, b: HTMLButtonElement) => void, extra: HTMLElement[] = []) {
    const list = el('div', 'g-answers');
    for (const a of answers) {
      const b = button(a.text, 'g-answer');
      b.addEventListener('click', () => onAnswer(a.i, b));
      list.append(b);
    }
    this.showCard(kicker, el('h3', '', text), list, ...extra);
  }
}

/** Mescola una copia dell'array. */
export function shuffle<T>(a: T[]): T[] {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; }
  return r;
}

/** Titolo ottenuto in base alla percentuale di punti. */
export function badgeFor(ratio: number) {
  if (ratio >= 0.9) return { name: 'Leggenda delle Colline', icon: '🏆' };
  if (ratio >= 0.7) return { name: 'Guida esperta', icon: '🥇' };
  if (ratio >= 0.45) return { name: 'Esploratore', icon: '🥈' };
  return { name: 'Viaggiatore curioso', icon: '🥉' };
}

/** Miglior punteggio salvato su questo dispositivo. */
export function best(id: string, score?: number): number {
  try {
    const k = `game-best-${id}`;
    const prev = Number(localStorage.getItem(k) ?? 0);
    if (score !== undefined && score > prev) { localStorage.setItem(k, String(score)); return score; }
    return prev;
  } catch { return score ?? 0; }
}
