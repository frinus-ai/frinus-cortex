// Cartão "Última resposta" da gaveta do agente: a última resposta completa do agente em markdown, o pedido que a
// originou e, embaixo, o que ele faz agora (o antigo "Agora"). Os dados vêm do mesmo stream do terminal (SSE); a
// conversa inteira continua na janela do terminal. Sem stream (sem acesso ao terminal, timelapse, erro), o cartão
// volta a ser só o "Agora".
import type { TerminalEntry } from '../../../shared/types';
import { h, iconButton, setAttr, setHidden, setText, setTitle } from './dom';
import { relativeTime, formatDateTime } from './format';
import { ICONS } from './icons';
import { lastTurn, mergeEntries, type LastTurn } from './lastreply-model';
import { renderMarkdown } from './markdown';
import { parseAppend, parseInit, terminalUrl } from './terminal';
import { tr } from '../../../shared/i18n';

/** EventSource.CLOSED. */
const ES_CLOSED = 2;
/** Distância (px) do fim da resposta a partir da qual o degradê do fim aparece. */
const MORE_PX = 6;

export type FeedState = 'off' | 'connecting' | 'open' | 'failed';

/**
 * Assina a conversa do agente enquanto a gaveta está aberta nele: uma conexão SSE, fechada ao trocar de agente, ao
 * fechar a gaveta ou quando o acesso some. `onChange` avisa quando a última resposta pode ter mudado.
 */
export class LastReplyFeed {
  private source: EventSource | null = null;
  private agentId = '';
  private entries: TerminalEntry[] = [];
  private cached: LastTurn | null = null;
  state: FeedState = 'off';

  constructor(private onChange: () => void) {}

  /** A resposta atual; null enquanto não há conversa carregada (e quando o stream não está de pé). */
  get turn(): LastTurn | null {
    return this.state === 'open' ? this.cached : null;
  }

  /** Liga o stream do agente (idempotente) ou o desliga (`id` vazio ou `enabled` falso). */
  sync(id: string, enabled: boolean): void {
    if (!enabled || !id) {
      this.close();
      return;
    }
    if (this.agentId === id && this.source) return;
    // Stream que falhou para este agente (403/404/429): não insiste a cada quadro; tenta de novo ao reabrir a gaveta.
    if (this.agentId === id && this.state === 'failed') return;
    this.open(id);
  }

  close(): void {
    this.source?.close();
    this.source = null;
    this.agentId = '';
    this.entries = [];
    this.cached = null;
    this.state = 'off';
  }

  private open(id: string): void {
    this.close();
    this.agentId = id;
    this.state = 'connecting';
    let es: EventSource;
    try {
      es = new EventSource(terminalUrl(id));
    } catch {
      this.state = 'failed';
      return;
    }
    this.source = es;
    es.addEventListener('init', (ev) => {
      if (this.source !== es) return;
      const data = parseInit((ev as MessageEvent).data);
      if (!data) return;
      this.entries = mergeEntries([], data.entries);
      this.state = 'open';
      this.refresh();
    });
    es.addEventListener('append', (ev) => {
      if (this.source !== es) return;
      const add = parseAppend((ev as MessageEvent).data);
      if (!add.length) return;
      this.entries = mergeEntries(this.entries, add);
      this.refresh();
    });
    es.addEventListener('error', () => {
      if (this.source !== es) return;
      // Fechado = o servidor recusou (ou o navegador desistiu): cai no "Agora". Senão ele reconecta e manda um novo init.
      if (es.readyState === ES_CLOSED) {
        es.close();
        this.source = null;
        this.state = 'failed';
        this.cached = null;
        this.onChange();
      }
    });
  }

  private refresh(): void {
    this.cached = lastTurn(this.entries);
    this.onChange();
  }
}

// ---------------------------------------------------------------- cartão

export interface ReplyView {
  /** Resposta a mostrar; null = sem stream ou sem resposta ainda (cartão fica como o "Agora"). */
  turn: LastTurn | null;
  working: boolean;
  now: number;
}

export class ReplyCard {
  readonly el: HTMLElement;
  private title: HTMLElement;
  private time: HTMLElement;
  private actions: HTMLElement;
  private request: HTMLElement;
  private requestText: HTMLElement;
  private body: HTMLElement;
  private expandBtn: HTMLButtonElement;
  private expanded = false;
  private key = '';
  private text = '';

  /** `status` = o "Agora" (ícone, texto, tempo, detalhes), que fica na base do cartão. */
  constructor(status: HTMLElement, copyButton: (getText: () => string, label: string) => HTMLButtonElement) {
    this.title = h('h3', { class: 'ui-sec__title', text: tr('Agora') });
    this.time = h('time', { class: 'ui-reply__time' });
    this.expandBtn = iconButton(ICONS.chevronDown, tr('Expandir a resposta'), () => this.setExpanded(!this.expanded), 'ui-icon-btn--sm');
    setAttr(this.expandBtn, 'aria-expanded', 'false');
    this.actions = h('span', { class: 'ui-reply__actions' }, copyButton(() => this.text, tr('Copiar a resposta')), this.expandBtn);
    const head = h('div', { class: 'ui-sec__head ui-reply__head' }, this.title, this.time, this.actions);
    this.requestText = h('span', { class: 'ui-reply__req-text' });
    this.request = h('p', { class: 'ui-reply__req' }, h('span', { class: 'ui-reply__req-label', text: tr('Pedido') }), this.requestText);
    // tabIndex 0: a resposta rola pelo teclado (é uma região com rolagem).
    this.body = h('div', { class: 'ui-reply__body ui-md', tabIndex: 0, attrs: { role: 'region', 'aria-label': tr('Última resposta') } });
    this.body.addEventListener('scroll', () => this.updateFade(), { passive: true });
    this.el = h('section', { class: 'ui-sec ui-reply' }, head, this.request, this.body, h('div', { class: 'ui-reply__status' }, status));
    this.apply(false);
  }

  private setExpanded(on: boolean): void {
    this.expanded = on;
    this.el.classList.toggle('is-expanded', on);
    setAttr(this.expandBtn, 'aria-expanded', String(on));
    this.expandBtn.innerHTML = on ? ICONS.chevronUp : ICONS.chevronDown;
    const label = on ? tr('Recolher a resposta') : tr('Expandir a resposta');
    setAttr(this.expandBtn, 'aria-label', label);
    setTitle(this.expandBtn, label);
    this.updateFade();
  }

  /** Mostra ou esconde as peças da resposta (sem resposta, o cartão é só o "Agora"). */
  private apply(hasReply: boolean): void {
    setHidden(this.body, !hasReply);
    setHidden(this.actions, !hasReply);
    setHidden(this.time, !hasReply);
    this.el.classList.toggle('has-reply', hasReply);
    if (!hasReply) setText(this.title, tr('Agora'));
  }

  render(v: ReplyView): void {
    const t = v.turn;
    const hasReply = !!t?.reply;
    this.apply(hasReply);
    this.el.classList.toggle('is-working', v.working);
    if (!t || !hasReply) {
      setHidden(this.request, true);
      this.key = '';
      this.text = '';
      return;
    }
    setText(this.title, t.pending ? tr('Resposta anterior') : t.partial ? tr('Resposta parcial') : tr('Última resposta'));
    setText(this.time, relativeTime(t.replyAt, v.now));
    setAttr(this.time, 'datetime', new Date(t.replyAt).toISOString());
    setTitle(this.time, formatDateTime(t.replyAt));
    setHidden(this.request, !t.request);
    if (t.request) {
      setText(this.requestText, t.request);
      setTitle(this.request, t.request.length > 240 ? `${t.request.slice(0, 240)}…` : t.request);
    }
    if (t.replyKey !== this.key || t.reply !== this.text) {
      this.key = t.replyKey;
      this.text = t.reply ?? '';
      // Resposta em andamento: remonta o markdown e devolve a rolagem de quem está lendo (sem pular).
      const top = this.body.scrollTop;
      this.body.replaceChildren(renderMarkdown(this.text));
      this.body.scrollTop = top;
    }
    this.updateFade();
  }

  /** O degradê do fim aparece enquanto há mais resposta abaixo. */
  private updateFade(): void {
    const b = this.body;
    const more = b.scrollHeight - b.scrollTop - b.clientHeight > MORE_PX;
    b.classList.toggle('is-more', more);
  }
}
