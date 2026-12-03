// Terminal interativo: janela flutuante com o Claude Code rodando de verdade (pty no servidor, xterm.js aqui).
// Ao contrário do terminal ao vivo (ui/terminal.ts, que mostra a conversa), aqui dá para digitar, responder e encerrar.
// Sessão aberta noutro terminal (ex.: Windows Terminal) abre primeiro no terminal ao vivo, com "Assumir daqui";
// esta janela só mostra o aviso de "em outro terminal" quando o terminal ao vivo está desligado. As abas trocam
// entre os agentes do mesmo projeto dentro da mesma janela. Várias janelas podem ficar abertas ao mesmo tempo
// (PtyWindows): cada uma com o seu terminal, movível e maximizável; a clicada vem para a frente.
// As teclas não vazam para os atalhos do escritório (T, P, M, Esc...): Esc, por exemplo, interrompe o Claude.
// Fechar a janela não encerra a sessão; "Encerrar" encerra (e a janela fecha sozinha logo depois).
import type { AgentInfo, PtyInfo } from '../../../shared/types';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setHidden, setText } from './dom';
import { ICONS } from './icons';
import { maximizeButton, Movable } from './movable';
import { closePty, createPty, stopAgent, takeoverAgent } from './ptyapi';
import type { PtyPane } from './ptypane';
import { TermActions } from './termactions';
import { TermTabs } from './termtabs';
import { createAccountChip, updateAccountChip } from './widgets';
import { tr } from '../../../shared/i18n';

/** O que a gaveta e os atalhos usam do terminal interativo. */
export interface PtyControl {
  /** Recurso ligado (fora do Docker, com node-pty e acesso local). */
  readonly enabled: boolean;
  /** Por que está desligado. */
  readonly reason: string;
  /** Terminal interativo rodando deste agente. */
  ptyOf(agentId: string): PtyInfo | undefined;
  /** Agente aberto na janela (com pty ou aberto noutro terminal). */
  readonly agentId: string | null;
  readonly isOpen: boolean;
  /** Abre a janela no agente: o pty dele ou, se a sessão roda noutro terminal, a oferta de assumir. */
  openAgent(agentId: string): void;
  close(): void;
  takeover(agentId: string): Promise<void>;
  newSession(cwd: string, account?: string): Promise<void>;
  stop(agentId: string): Promise<void>;
}

/** Depois que o Claude Code encerra, a janela mostra "encerrado" por um instante e fecha sozinha. */
export const AUTO_CLOSE_MS = 1_500;

/** Quantas janelas de terminal podem ficar abertas; passando disso, a mais antiga (no uso) é reaproveitada. */
export const MAX_PTY_WINDOWS = 6;

/** Deslocamento de cada janela nova em relação à anterior (px), para uma não esconder a outra por inteiro. */
const CASCADE_PX = 32;

/** O que a janela pede ao gerenciador das janelas. */
interface PtyWindowHost {
  /** Aba clicada: outro agente do projeto (já aberto noutra janela vem para a frente). */
  pick(win: PtyWindow, agentId: string): void;
  /** A janela foi clicada ou recebeu o foco. */
  raise(win: PtyWindow): void;
  /** A janela apareceu mostrando este agente. */
  shown(win: PtyWindow, agentId: string): void;
  /** A janela fechou. */
  closed(win: PtyWindow): void;
}

/** Uma janela de terminal interativo. */
export class PtyWindow implements PtyControl {
  readonly el: HTMLElement;
  private pane: PtyPane | null = null;
  private loading: Promise<PtyPane> | null = null;
  private info: PtyInfo | null = null;
  /** Agente aberto noutro terminal (sem pty aqui), mostrado com "Assumir daqui". */
  private external: string | null = null;
  private screen: HTMLElement;
  private away: HTMLElement;
  private awayTitle: HTMLElement;
  private nameEl: HTMLElement;
  private accEl: HTMLElement;
  private roomEl: HTMLElement;
  private stateEl: HTMLElement;
  private actions: TermActions;
  private tabs: TermTabs;
  private movable: Movable;
  /** Vez em que veio para a frente (a mais antiga é a reaproveitada quando já há janelas demais). */
  lastUsed = 0;
  /** Agente a selecionar quando aparecer no snapshot (sessão recém-aberta ou assumida). */
  private pendingSelect: string | null = null;
  /** Fechamento automático agendado (sessão encerrada). */
  private autoClose: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private ctx: UiContext,
    private host: PtyWindowHost,
    /** Posição da janela na pilha: 0 usa o lugar guardado de sempre; as outras, um lugar próprio cada. */
    readonly slot: number,
  ) {
    const icon = h('span', { class: 'ui-term__icon', attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = ICONS.terminal;
    this.accEl = createAccountChip('sm');
    this.nameEl = h('strong', { class: 'ui-term__name' });
    this.roomEl = h('span', { class: 'ui-term__room' });
    this.stateEl = h('span', { class: 'ui-pty__state', role: 'status' });
    this.actions = new TermActions(ctx, this, false, async () => {
      if (this.info) await closePty(this.info.id);
    });
    this.tabs = new TermTabs(ctx, (id) => this.host.pick(this, id));
    const close = iconButton(ICONS.close, tr('Fechar a janela (a sessão continua rodando)'), () => this.close(), 'ui-icon-btn--sm ui-term__close');
    const bar = h(
      'div',
      { class: 'ui-term__bar' },
      icon,
      h('span', { class: 'ui-term__kind', text: tr('terminal') }),
      h('div', { class: 'ui-term__who' }, this.accEl, this.nameEl, this.roomEl),
      this.stateEl,
      h('span', { class: 'ui-pty__live', text: tr('interativo') }),
      this.actions.el,
      maximizeButton(() => this.movable, () => {
        this.host.raise(this);
        requestAnimationFrame(() => this.pane?.refit(true));
      }),
      close,
    );
    this.screen = h('div', { class: 'ui-pty__body' });
    this.awayTitle = h('p', { class: 'ui-pty__away-title' });
    this.away = h(
      'div',
      { class: 'ui-pty__away', hidden: true },
      h('strong', { text: tr('Esta sessão está aberta em outro terminal') }),
      this.awayTitle,
      h('p', { class: 'ui-muted', text: tr('Use "Assumir daqui" (no topo) para encerrar lá e continuar a mesma conversa nesta janela, podendo digitar.') }),
    );
    this.el = h('section', { class: 'ui-term ui-pty', role: 'dialog', hidden: true, tabIndex: -1, attrs: { 'aria-label': tr('Terminal') } }, bar, this.tabs.el, this.screen, this.away);
    // Teclas digitadas no terminal são do Claude Code, não dos atalhos do escritório.
    this.el.addEventListener('keydown', (e) => e.stopPropagation());
    this.movable = new Movable(this.el, bar, { key: slot === 0 ? 'habblaud.move.term' : `habblaud.move.term.${slot}`, enabled: () => !ctx.isNarrow(), onMove: () => this.pane?.refit(true) });
    this.el.addEventListener('keyup', (e) => e.stopPropagation());
    // Clicar (ou focar com Tab) numa janela a traz para a frente das outras.
    this.el.addEventListener('pointerdown', () => this.host.raise(this), true);
    this.el.addEventListener('focusin', () => this.host.raise(this));
  }

  get movableBox(): Movable {
    return this.movable;
  }


  get enabled(): boolean {
    return !!this.ctx.store.snapshot?.meta.pty?.enabled && !this.ctx.store.replaying;
  }

  get reason(): string {
    if (this.ctx.store.replaying) return tr('Sem terminal no timelapse');
    return this.ctx.store.snapshot?.meta.pty?.reason ?? tr('Terminal interativo desligado');
  }

  get isOpen(): boolean {
    return this.info !== null || this.external !== null;
  }

  get agentId(): string | null {
    return this.info?.agentId ?? this.external;
  }

  ptyOf(agentId: string): PtyInfo | undefined {
    return this.ctx.store.snapshot?.ptys?.find((p) => p.agentId === agentId && p.exitedAt === undefined);
  }

  openAgent(agentId: string): void {
    const p = this.ptyOf(agentId);
    if (p) return this.showPty(p);
    this.cancelAutoClose();
    this.pane?.detach();
    this.info = null;
    this.external = agentId;
    this.reveal();
    this.render();
    this.ctx.invalidate();
  }

  close(): void {
    this.cancelAutoClose();
    if (!this.isOpen) return;
    this.pane?.detach();
    this.info = null;
    this.external = null;
    if (this.movable.maximized) this.movable.toggleMaximize(false);
    this.el.hidden = true;
    this.host.closed(this);
    this.ctx.invalidate();
  }

  async takeover(agentId: string): Promise<void> {
    const p = await takeoverAgent(agentId);
    if (p) this.showPty(p, true);
  }

  async newSession(cwd: string, account?: string, mode?: string): Promise<void> {
    const p = await createPty(cwd, account, mode);
    if (p) this.showPty(p, true);
  }

  async stop(agentId: string): Promise<void> {
    await stopAgent(agentId);
    this.ctx.announce(tr('Sessão encerrada.'));
  }

  render(): void {
    if (this.external) return this.renderExternal(this.external);
    const info = this.info;
    if (!info) return;
    // A lista do snapshot traz o estado mais novo (encerrado, código de saída).
    const fresh = this.ctx.store.snapshot?.ptys?.find((p) => p.id === info.id);
    if (fresh) this.info = fresh;
    const cur = this.info ?? info;
    const agent: AgentInfo | undefined = this.ctx.agent(cur.agentId);
    if (agent && this.pendingSelect === cur.agentId) {
      this.pendingSelect = null;
      this.ctx.select({ type: 'agent', id: agent.id });
    }
    setText(this.nameEl, agent?.name ?? 'Claude Code');
    updateAccountChip(this.accEl, this.ctx.account(cur.account), cur.account);
    setText(this.roomEl, agent?.title ?? cur.cwd);
    const ended = cur.exitedAt !== undefined;
    if (ended) this.scheduleAutoClose(cur.id);
    setText(this.stateEl, ended ? tr('encerrado') : agent ? '' : cur.resumed ? tr('retomando…') : tr('iniciando…'));
    this.actions.withTakeover = false;
    this.actions.render(ended ? null : (agent ?? null));
    this.tabs.render(agent ? agent.id : null);
    this.setMode(false);
  }

  /** Sessão aberta noutro terminal: quem é, do que se trata e o "Assumir daqui". */
  private renderExternal(id: string): void {
    // Assumida (por aqui ou por outra aba do navegador): vira o terminal de verdade.
    const own = this.ptyOf(id);
    if (own) return this.showPty(own);
    const agent = this.ctx.agent(id);
    setText(this.nameEl, agent?.name ?? tr('Agente'));
    if (agent) updateAccountChip(this.accEl, this.ctx.account(agent.account), agent.account);
    const room = agent ? this.ctx.store.room(agent.roomId) : undefined;
    setText(this.roomEl, room?.name ?? '');
    setText(this.stateEl, agent ? tr('em outro terminal') : tr('saiu do córtex'));
    setText(this.awayTitle, agent?.title ?? '');
    setHidden(this.awayTitle, !agent?.title);
    this.actions.withTakeover = true;
    this.actions.render(agent ?? null);
    this.tabs.render(agent ? id : null);
    this.setMode(true);
  }

  private scheduleAutoClose(ptyId: string): void {
    if (this.autoClose) return;
    this.autoClose = setTimeout(() => {
      this.autoClose = null;
      // Ainda é a mesma sessão encerrada na janela (o usuário não trocou de aba nem abriu outra).
      if (this.info?.id === ptyId && this.info.exitedAt !== undefined) this.close();
    }, AUTO_CLOSE_MS);
  }

  private cancelAutoClose(): void {
    if (this.autoClose) clearTimeout(this.autoClose);
    this.autoClose = null;
  }

  private setMode(away: boolean): void {
    setHidden(this.away, !away);
    setHidden(this.screen, away);
    this.el.classList.toggle('is-away', away);
  }

  private reveal(): void {
    if (this.el.hidden) this.movable.restore();
    this.el.hidden = false;
    const id = this.agentId;
    if (id) this.host.shown(this, id);
    this.host.raise(this);
  }

  /** Traz o foco para o terminal (ao vir para a frente pelo botão ou pela aba de outra janela). */
  focus(): void {
    if (this.pane && this.info) this.pane.focus();
    else this.el.focus();
  }

  /** Mostra o pty nesta janela (`fresh` = sessão recém-criada: seleciona o agente quando ele aparecer). */
  showPty(p: PtyInfo, fresh = false): void {
    this.cancelAutoClose();
    this.info = p;
    this.external = null;
    if (fresh) this.pendingSelect = p.agentId;
    this.reveal();
    this.render();
    void this.ensurePane().then((pane) => {
      if (this.info?.id !== p.id) return;
      pane.attach(p.id);
      requestAnimationFrame(() => {
        pane.refit(true);
        pane.focus();
      });
    });
    this.ctx.invalidate();
  }

  private ensurePane(): Promise<PtyPane> {
    if (this.pane) return Promise.resolve(this.pane);
    this.loading ??= import('./ptypane').then(({ PtyPane }) => {
      this.pane = new PtyPane(() => this.ctx.invalidate());
      this.screen.append(this.pane.el);
      return this.pane;
    });
    return this.loading;
  }
}

/**
 * As janelas de terminal interativo. Abrir o terminal de um agente que ainda não tem janela abre uma nova (as outras
 * continuam abertas); o de um agente que já tem janela traz essa janela para a frente. "Fechar" e o agente aberto
 * (`agentId`) valem para a janela da frente.
 */
export class PtyPanel implements UiComponent, PtyControl {
  /** Contêiner das janelas (não ocupa espaço: cada janela se posiciona sozinha). */
  readonly el: HTMLElement;
  private wins: PtyWindow[] = [];
  private front: PtyWindow | null = null;
  private clock = 0;
  /** Avisado quando uma janela aparece mostrando o agente (o terminal ao vivo dele fecha). */
  onShow: ((agentId: string) => void) | null = null;
  private readonly host: PtyWindowHost;

  constructor(private ctx: UiContext) {
    this.el = h('div', { class: 'ui-pty-stack' });
    this.host = {
      pick: (win, id) => this.pick(win, id),
      raise: (win) => this.raise(win),
      shown: (_win, id) => this.onShow?.(id),
      closed: (win) => {
        win.el.classList.remove('is-front');
        if (this.front === win) {
          this.front = null;
          const next = this.openWindows().sort((a, b) => b.lastUsed - a.lastUsed)[0];
          if (next) this.raise(next);
        }
      },
    };
  }

  get enabled(): boolean {
    return !!this.ctx.store.snapshot?.meta.pty?.enabled && !this.ctx.store.replaying;
  }

  get reason(): string {
    if (this.ctx.store.replaying) return tr('Sem terminal no timelapse');
    return this.ctx.store.snapshot?.meta.pty?.reason ?? tr('Terminal interativo desligado');
  }

  get isOpen(): boolean {
    return this.openWindows().length > 0;
  }

  /** Agente da janela da frente. */
  get agentId(): string | null {
    return this.front?.isOpen ? this.front.agentId : null;
  }

  /** Há uma janela aberta com este agente? */
  isOpenFor(agentId: string): boolean {
    return !!this.windowOf(agentId);
  }

  ptyOf(agentId: string): PtyInfo | undefined {
    return this.ctx.store.snapshot?.ptys?.find((p) => p.agentId === agentId && p.exitedAt === undefined);
  }

  /** Abre o agente: a janela dele, se já existe; senão uma janela nova. */
  openAgent(agentId: string): void {
    const own = this.windowOf(agentId);
    if (own) return this.bringToFront(own);
    // Tela estreita: as janelas ocupariam o mesmo lugar, uma escondendo a outra; continua uma só, como antes.
    if (this.ctx.isNarrow()) return this.switchTo(agentId);
    this.freeWindow().openAgent(agentId);
  }

  /** Troca a janela da frente para o agente (clique no nome dele); sem janela aberta, abre uma. */
  switchTo(agentId: string): void {
    const own = this.windowOf(agentId);
    if (own) return this.bringToFront(own);
    const win = this.front?.isOpen ? this.front : this.freeWindow();
    win.openAgent(agentId);
  }

  /** Fecha a janela da frente. */
  close(): void {
    if (this.front?.isOpen) this.front.close();
  }

  /** Fecha a janela deste agente. */
  closeAgent(agentId: string): void {
    this.windowOf(agentId)?.close();
  }

  closeAll(): void {
    for (const w of this.openWindows()) w.close();
  }

  async takeover(agentId: string): Promise<void> {
    // A janela que já mostra a sessão "em outro terminal" vira o terminal de verdade; senão, uma janela nova.
    const win = this.windowOf(agentId) ?? this.target();
    await win.takeover(agentId);
  }

  async newSession(cwd: string, account?: string, mode?: string): Promise<void> {
    const p = await createPty(cwd, account, mode);
    if (p) this.target().showPty(p, true);
  }

  async stop(agentId: string): Promise<void> {
    await stopAgent(agentId);
    this.ctx.announce(tr('Sessão encerrada.'));
  }

  render(): void {
    for (const w of this.wins) if (w.isOpen) w.render();
  }

  private openWindows(): PtyWindow[] {
    return this.wins.filter((w) => w.isOpen);
  }

  private windowOf(agentId: string): PtyWindow | undefined {
    return this.wins.find((w) => w.isOpen && w.agentId === agentId);
  }

  /** Aba clicada numa janela: o agente já aberto noutra vem para a frente; senão a própria janela troca para ele. */
  private pick(win: PtyWindow, agentId: string): void {
    const own = this.windowOf(agentId);
    if (own && own !== win) return this.bringToFront(own);
    const readOnly = !!this.ctx.store.snapshot?.meta.terminal && !this.ctx.store.replaying;
    if (this.ptyOf(agentId) || (this.enabled && !readOnly && this.ctx.agent(agentId)?.kind === 'main')) win.openAgent(agentId);
    else this.ctx.terminals?.open(agentId);
  }

  private bringToFront(win: PtyWindow): void {
    this.raise(win);
    requestAnimationFrame(() => win.focus());
  }

  private raise(win: PtyWindow): void {
    win.lastUsed = ++this.clock;
    if (this.front === win) return;
    this.front?.el.classList.remove('is-front');
    this.front = win;
    win.el.classList.add('is-front');
    this.ctx.invalidate();
  }

  /** Onde abrir uma sessão nova: janela livre; em tela estreita, a da frente (uma janela só). */
  private target(): PtyWindow {
    return this.ctx.isNarrow() && this.front?.isOpen ? this.front : this.freeWindow();
  }

  /** Uma janela fechada para reaproveitar, uma nova ou, no limite, a usada há mais tempo. */
  private freeWindow(): PtyWindow {
    const idle = this.wins.filter((w) => !w.isOpen).sort((a, b) => a.slot - b.slot)[0];
    if (idle) return idle;
    if (this.wins.length < MAX_PTY_WINDOWS) {
      const slot = this.wins.length;
      const win = new PtyWindow(this.ctx, this.host, slot);
      this.wins.push(win);
      this.el.append(win.el);
      if (slot > 0) this.cascade(win);
      return win;
    }
    return [...this.wins].sort((a, b) => a.lastUsed - b.lastUsed)[0];
  }

  /** Janela nova sem lugar guardado: abre deslocada da janela da frente (ou da primeira), para as duas aparecerem. */
  private cascade(win: PtyWindow): void {
    if (win.movableBox.floating || this.ctx.isNarrow()) return;
    const ref = (this.front?.isOpen ? this.front : this.wins[0]).el;
    const wasHidden = ref.hidden;
    ref.hidden = false;
    const r = ref.getBoundingClientRect();
    ref.hidden = wasHidden;
    if (!r.width || !r.height) return;
    win.movableBox.place({ x: r.left + CASCADE_PX, y: r.top + CASCADE_PX, w: r.width, h: r.height });
  }
}
