import { t } from './i18n';
import type { Itinerario } from '../layers/routes';

export interface GiocoTop { id: string; titolo: string; abilitato: boolean }

/**
 * Pulsanti in alto a sinistra: "Itinerari animati" (lista con mostra/nascondi e avvio del volo) e "Game".
 * Ogni pulsante apre un pannello a tendina sotto di sé.
 */
export class TopBar {
  readonly el = document.createElement('nav');
  private routesBtn: HTMLButtonElement;
  private gameBtn: HTMLButtonElement;
  private panel = document.createElement('div');
  private open: 'routes' | 'game' | null = null;
  private itinerari: Itinerario[] = [];
  private giochi: GiocoTop[] = [];
  private active: number | null = null;
  onFly: (id: number) => void = () => {};
  onToggle: (id: number, visible: boolean) => void = () => {};
  onGame: (g: GiocoTop) => void = () => {};

  constructor() {
    this.el.className = 'top-left topbar';
    this.el.innerHTML = `<div class="seg">
      <button class="pill" data-k="routes" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 18a2 2 0 1 0 0 .1zM19 6a2 2 0 1 0 0 .1zM6.5 17.5C10 14 7 10 12 9s5-2 5.5-2.5l1 1c-.8.8-2 1.8-6.2 2.6S11 15 7.5 18.5z"/></svg><span>${t('routes')}</span></button>
      <button class="pill" data-k="game" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 8h10a5 5 0 0 1 0 10c-1.6 0-2.4-1-3-2h-4c-.6 1-1.4 2-3 2A5 5 0 0 1 7 8zm0 3v1.5H5.5v1H7V15h1v-1.5h1.5v-1H8V11zm9 .5a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8zm2 2a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8z"/></svg><span>${t('game')}</span></button>
    </div>`;
    this.panel.className = 'topbar-panel';
    this.panel.hidden = true;
    this.el.appendChild(this.panel);
    this.routesBtn = this.el.querySelector('[data-k="routes"]')!;
    this.gameBtn = this.el.querySelector('[data-k="game"]')!;
    this.routesBtn.addEventListener('click', () => this.toggle('routes'));
    this.gameBtn.addEventListener('click', () => this.toggle('game'));
    document.addEventListener('pointerdown', (e) => { if (this.open && !this.el.contains(e.target as Node)) this.close(); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape') this.close(); });
  }

  setRoutes(itinerari: Itinerario[]) { this.itinerari = itinerari; if (this.open === 'routes') this.render(); }
  setGames(giochi: GiocoTop[]) { this.giochi = giochi; if (this.open === 'game') this.render(); }
  mark(id: number | null) { this.active = id; if (this.open === 'routes') this.render(); }

  private toggle(k: 'routes' | 'game') { if (this.open === k) this.close(); else { this.open = k; this.render(); } }
  close() {
    this.open = null;
    this.panel.hidden = true;
    this.routesBtn.setAttribute('aria-expanded', 'false');
    this.gameBtn.setAttribute('aria-expanded', 'false');
  }

  private render() {
    this.routesBtn.setAttribute('aria-expanded', String(this.open === 'routes'));
    this.gameBtn.setAttribute('aria-expanded', String(this.open === 'game'));
    this.panel.replaceChildren();
    this.panel.hidden = false;
    this.panel.dataset.k = this.open!;
    if (this.open === 'routes') {
      for (const it of this.itinerari) {
        const row = document.createElement('div');
        row.className = 'route-row' + (this.active === it.data.id ? ' on' : '');
        row.innerHTML = `<label class="vis" title="${t('showHide')}"><input type="checkbox"><b class="swatch"></b></label>
          <span class="name"></span><button class="play" title="${t('fly')}" aria-label="${t('fly')}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></button>`;
        (row.querySelector('.swatch') as HTMLElement).style.background = it.data.colore;
        row.querySelector('.name')!.textContent = it.data.nome;
        const cb = row.querySelector('input')!;
        cb.checked = it.visible;
        cb.addEventListener('change', () => { this.onToggle(it.data.id, cb.checked); row.classList.toggle('off', !cb.checked); });
        row.classList.toggle('off', !it.visible);
        const fly = () => { this.close(); this.onFly(it.data.id); };
        row.querySelector('.play')!.addEventListener('click', fly);
        row.querySelector('.name')!.addEventListener('click', fly);
        this.panel.appendChild(row);
      }
    } else {
      const enabled = this.giochi.filter((g) => g.abilitato);
      if (!enabled.length) {
        const p = document.createElement('p'); p.className = 'soon'; p.textContent = t('gameSoon');
        this.panel.appendChild(p);
      }
      for (const g of enabled) {
        const b = document.createElement('button'); b.className = 'game-row'; b.textContent = g.titolo;
        b.addEventListener('click', () => { this.close(); this.onGame(g); });
        this.panel.appendChild(b);
      }
    }
  }
}
