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
//   - Tecla segurada = keydown com `repeat` (o sistema confirmou). Só isso: quem desligou a repetição automática do
//     sistema não ganha espaços contínuos ao segurar (sem gatilho por tempo). Aí manda hold-start, engole as
//     repetições do navegador e manda hold-alive a cada HEARTBEAT_MS.
//   - O batimento só sai se houve repetição REAL do navegador há pouco (REPEAT_FRESH_MS, descontado o tempo que a
//     própria página ficou travada). Sem repetição recente, o keyup se perdeu sem blur (ex.: atalho de captura de tela
//     do sistema): manda hold-end em vez de deixar o servidor repetindo espaço por até 120 s.
//   - hold-end no keyup do espaço, em qualquer outra tecla (o sistema também para de repetir), e em end() (blur,
//     aba escondida, terminal fechado/trocado).
//   - Sem canal de controle (WebSocket fora), nada muda: as repetições do navegador seguem como antes.

import type { HoldKind } from './ptyinput';

/** Batimento enquanto segura; o servidor desiste depois de 1,5 s sem ele (server/pty/hold.ts). */
export const HOLD_HEARTBEAT_MS = 250;
/**
 * O batimento só é renovado se a última repetição do navegador veio há menos disto. A repetição do sistema é de ~30 ms
 * (GNOME) a ~80 ms (Windows); 1 s cobre folgado uma página lenta sem deixar espaço "preso" por muito tempo.
 */
export const HOLD_REPEAT_FRESH_MS = 1_000;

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
  repeatFreshMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (h: ReturnType<typeof setTimeout>) => void;
}

/** O que fazer com o evento: deixar o xterm tratar, ou engolir (e cancelar o padrão do navegador). */
export type HoldVerdict = 'pass' | 'swallow';

const isPlainSpace = (e: HoldKeyEvent): boolean => e.key === ' ' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !e.isComposing;

export class SpaceHold {
  private down = false;
  private active = false;
  private beatTimer: ReturnType<typeof setTimeout> | null = null;
  /** Quando chegou a última repetição real do navegador, e quando o batimento agendado deveria disparar. */
  private lastRepeatAt = 0;
  private beatDueAt = 0;
  private readonly heartbeatMs: number;
  private readonly repeatFreshMs: number;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (h: ReturnType<typeof setTimeout>) => void;

  constructor(private readonly deps: SpaceHoldDeps) {
    this.heartbeatMs = deps.heartbeatMs ?? HOLD_HEARTBEAT_MS;
    this.repeatFreshMs = deps.repeatFreshMs ?? HOLD_REPEAT_FRESH_MS;
    this.now = deps.now ?? (() => performance.now());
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
      return 'pass';
    }
    // Repetição do sistema: a tecla está segurada.
    this.down = true;
    this.lastRepeatAt = this.now();
    if (this.active) return 'swallow';
    return this.begin() ? 'swallow' : 'pass';
  }

  /** Solta (keyup, blur, aba escondida, terminal fechado). Sem hold ativo, só limpa o estado. */
  end(): void {
    this.down = false;
    if (!this.active) return;
    this.stopLocal();
    this.deps.send('end');
  }

  private begin(): boolean {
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
    this.beatDueAt = this.now() + this.heartbeatMs;
    this.beatTimer = this.setTimer(() => {
      this.beatTimer = null;
      if (!this.active) return;
      // Página travada: o batimento disparou atrasado e as repetições do navegador ainda estão na fila. Esse atraso
      // não conta contra a tecla.
      const now = this.now();
      const lag = Math.max(0, now - this.beatDueAt);
      if (now - this.lastRepeatAt - lag > this.repeatFreshMs) {
        // Sem repetição real recente: o keyup se perdeu (sem blur). Solta em vez de renovar.
        this.end();
        return;
      }
      if (!this.deps.send('alive')) {
        this.down = false;
        this.stopLocal();
        return;
      }
      this.scheduleBeat();
    }, this.heartbeatMs);
  }
}

// ---------------------------------------------------------------- ligação com a página (ptypane)

/** O mínimo de um EventTarget (testável sem DOM). */
export interface HoldEventTarget {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

/** Perdeu o foco com o espaço segurado: o keyup não vai chegar ao terminal, então solta já. Devolve o desligar. */
export function releaseHoldOnBlur(hold: Pick<SpaceHold, 'end'>, el: HoldEventTarget | undefined): () => void {
  if (!el) return () => {};
  const onBlur = (): void => hold.end();
  el.addEventListener('blur', onBlur);
  return () => el.removeEventListener('blur', onBlur);
}

/** Aba escondida (troca de aba, janela minimizada): solta. Devolve o desligar. */
export function releaseHoldOnHidden(hold: Pick<SpaceHold, 'end'>, doc: HoldEventTarget & { readonly visibilityState: string }): () => void {
  const onVisibility = (): void => {
    if (doc.visibilityState !== 'visible') hold.end();
  };
  doc.addEventListener('visibilitychange', onVisibility);
  return () => doc.removeEventListener('visibilitychange', onVisibility);
}
