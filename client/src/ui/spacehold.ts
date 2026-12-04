// Espaço segurado no terminal interativo (/voice do Claude Code em modo hold).
//
// O Claude Code não recebe "keyup" de um terminal: deduz "segurando" pelo ritmo das repetições do espaço e considera
// a tecla solta depois de 200 ms sem repetição. As repetições do navegador passam pela thread principal da página (a
// mesma da cena, do xterm de cada janela e do medidor de nível do /voice) e chegavam atrasadas, então a gravação
// parava sozinha. Aqui o navegador só diz o que ele sabe de verdade: segurou, ainda está segurando, soltou. Quem
// repete o espaço no ritmo certo é o servidor (server/pty/hold.ts).
//
// Regras:
//   - O 1º espaço (o toque) segue normal, pelo xterm. Espaço de digitação não muda nada.
//   - Tecla segurada = keydown com `repeat` (o sistema já confirmou) ou, em sistemas sem repetição, espaço sem keyup
//     depois de FALLBACK_MS. Aí manda hold-start, engole as repetições do navegador e manda hold-alive a cada
//     HEARTBEAT_MS.
//   - hold-end no keyup do espaço, em qualquer outra tecla (o sistema também para de repetir), e em end() (blur,
//     aba escondida, terminal fechado/trocado).
//   - Sem canal de controle (WebSocket fora), nada muda: as repetições do navegador seguem como antes.

import type { HoldKind } from './ptyinput';

/** Batimento enquanto segura; o servidor desiste depois de 1,5 s sem ele (server/pty/hold.ts). */
export const HOLD_HEARTBEAT_MS = 250;
/** Sem nenhuma repetição do sistema: espaço sem keyup por este tempo conta como segurado (repetição do GNOME: 500 ms). */
export const HOLD_FALLBACK_MS = 600;

/** O que usamos de um KeyboardEvent (testável sem DOM). */
export interface HoldKeyEvent {
  type: string;
  key: string;
  repeat: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
}

export interface SpaceHoldDeps {
  /** Manda o controle ao servidor; false = sem canal agora. */
  send: (kind: HoldKind) => boolean;
  /** Avisado quando o estado "segurando" muda (classe CSS, cena cedendo quadros). */
  onChange?: (holding: boolean) => void;
  heartbeatMs?: number;
  fallbackMs?: number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (h: ReturnType<typeof setTimeout>) => void;
}

/** O que fazer com o evento: deixar o xterm tratar, ou engolir (e cancelar o padrão do navegador). */
export type HoldVerdict = 'pass' | 'swallow';

const isPlainSpace = (e: HoldKeyEvent): boolean => e.key === ' ' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !e.isComposing;

export class SpaceHold {
  private down = false;
  private active = false;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private beatTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly heartbeatMs: number;
  private readonly fallbackMs: number;
  private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (h: ReturnType<typeof setTimeout>) => void;

  constructor(private readonly deps: SpaceHoldDeps) {
    this.heartbeatMs = deps.heartbeatMs ?? HOLD_HEARTBEAT_MS;
    this.fallbackMs = deps.fallbackMs ?? HOLD_FALLBACK_MS;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h));
  }

  get holding(): boolean {
    return this.active;
  }

  /** Chamado para cada keydown/keypress/keyup que o xterm vê (attachCustomKeyEventHandler). */
  onKey(e: HoldKeyEvent): HoldVerdict {
    if (e.type === 'keyup') {
      if (e.key === ' ') this.end();
      return 'pass';
    }
    if (e.type !== 'keydown' && e.type !== 'keypress') return 'pass';
    if (!isPlainSpace(e)) {
      // Outra tecla (ou espaço com modificador) com o espaço segurado: o sistema também para de repetir o espaço.
      if (e.type === 'keydown' && (this.down || this.active)) this.end();
      return 'pass';
    }
    // keypress do espaço: segue a decisão do keydown (que já cancelou o padrão quando engoliu).
    if (e.type === 'keypress') return this.active ? 'swallow' : 'pass';
    if (!e.repeat) {
      // Toque: vai normal. Um "keydown" novo com hold ativo = perdemos o keyup (foco trocou etc.): solta antes.
      if (this.active) this.end();
      this.down = true;
      this.armFallback();
      return 'pass';
    }
    // Repetição do sistema: a tecla está segurada.
    this.down = true;
    if (this.active) return 'swallow';
    return this.begin() ? 'swallow' : 'pass';
  }

  /** Solta (keyup, blur, aba escondida, terminal fechado). Sem hold ativo, só limpa o estado. */
  end(): void {
    this.down = false;
    this.clearFallback();
    if (!this.active) return;
    this.stopLocal();
    this.deps.send('end');
  }

  private begin(): boolean {
    this.clearFallback();
    if (!this.deps.send('start')) return false;
    this.active = true;
    this.scheduleBeat();
    this.deps.onChange?.(true);
    return true;
  }

  /** Para sem avisar o servidor (o canal caiu; o watchdog de lá para sozinho). */
  private stopLocal(): void {
    this.active = false;
    if (this.beatTimer) {
      this.clearTimer(this.beatTimer);
      this.beatTimer = null;
    }
    this.deps.onChange?.(false);
  }

  private scheduleBeat(): void {
    this.beatTimer = this.setTimer(() => {
      this.beatTimer = null;
      if (!this.active) return;
      if (!this.deps.send('alive')) {
        this.down = false;
        this.stopLocal();
        return;
      }
      this.scheduleBeat();
    }, this.heartbeatMs);
  }

  private armFallback(): void {
    this.clearFallback();
    this.fallbackTimer = this.setTimer(() => {
      this.fallbackTimer = null;
      if (this.down && !this.active) this.begin();
    }, this.fallbackMs);
  }

  private clearFallback(): void {
    if (this.fallbackTimer) {
      this.clearTimer(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }
}
