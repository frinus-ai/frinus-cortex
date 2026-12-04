// Espaço segurado gerado no SERVIDOR (o "segurar espaço" do /voice do Claude Code em modo hold).
//
// Um terminal não recebe "keyup": o Claude Code deduz que o espaço continua segurado só pelo RITMO das repetições
// automáticas que chegam ao pty. Constantes lidas no binário do Claude Code 2.1.336:
//   - ativação (atalho de espaço puro): Wn=5 espaços seguidos, cada um a menos de Ot=120 ms do anterior;
//   - gravando: cada espaço rearma a soltura de q=200 ms (150 + 50); 200 ms sem espaço = "soltou" = fim da gravação;
//   - X=600 ms: se nenhuma repetição chegar depois de a gravação começar, a soltura é armada assim mesmo.
// No Córtex as repetições nasciam no navegador e passavam pela thread principal da página (cena, xterm de várias
// janelas, medidor de nível do próprio /voice). Qualquer travada acima de 200 ms encerrava a gravação. Aqui o
// navegador só avisa "segurou" (hold-start), "ainda segurando" (hold-alive, batimento) e "soltou" (hold-end), e o
// servidor, que não desenha nada, escreve os espaços no pty num ritmo fixo.
//
// Valores (ver também o PR):
//   - REPEAT_MS = 33: ~30/s, o mesmo ritmo da repetição do sistema (GNOME: 30 ms). Fica 3,6x abaixo do Ot=120 da
//     ativação e 6x abaixo do q=200 da soltura; o jitter do Node medido na v0.2.8 foi de no máximo 42 ms.
//   - START_DELAY_MS = 0: o cliente só manda hold-start quando o próprio sistema já confirmou a tecla segurada (1ª
//     repetição, ~500 ms depois do toque) ou depois do limiar dele sem repetição. Esperar mais aqui só atrasaria a
//     gravação. O X=600 não se aplica: ele conta a partir do INÍCIO da gravação, que só acontece depois do 5º espaço
//     seguido (~132 ms após o hold-start), e daí em diante os espaços continuam a cada 33 ms.
//   - STALE_MS = 1500: sem batimento por 1,5 s, para sozinho. O batimento (a cada 250 ms) é um timer do próprio
//     navegador, então uma travada de T ms abre um buraco de T + 250 ms: a página pode travar até ~1,25 s sem cortar
//     a gravação (antes: 200 ms). Com 1 s, uma travada de 800 ms já soltava (medido). Uma aba que morreu de vez deixa
//     no máximo 1,5 s de espaço repetido (e o fim do WebSocket solta na hora).
//   - MAX_MS = 120_000: teto absoluto de uma tecla segurada, mesmo com batimento (conta desde o hold-start, inclusive
//     depois de um batimento religar a repetição que o watchdog tinha parado).
//
// Quem solta é o CLIENTE (hold-end no keyup, em outra tecla, blur...). O servidor NÃO para ao ver outra entrada no
// pty: por esse canal passam também mouse e roda (o Claude Code liga o rastreio de mouse em tela cheia), aviso de
// foco e respostas do terminal; parar ali cortava a gravação ao mexer o mouse. O cliente manda hold-end antes da
// tecla seguinte, na ordem e pelo mesmo WebSocket.
import { errMsg, log } from '../log';
import { tr } from '../../shared/i18n';

export const HOLD_REPEAT_MS = 33;
export const HOLD_START_DELAY_MS = 0;
export const HOLD_STALE_MS = 1_500;
export const HOLD_MAX_MS = 120_000;

export const HOLD_KINDS = ['start', 'alive', 'end'] as const;
export type HoldKind = (typeof HOLD_KINDS)[number];

export function parseHoldKind(v: unknown): HoldKind | undefined {
  return typeof v === 'string' && (HOLD_KINDS as readonly string[]).includes(v) ? (v as HoldKind) : undefined;
}

/** Por que a repetição parou (diagnóstico/testes). */
export type HoldStopReason = 'end' | 'stale' | 'max' | 'exit' | 'error';

export interface SpaceRepeaterOptions {
  repeatMs?: number;
  startDelayMs?: number;
  staleMs?: number;
  maxMs?: number;
  now?: () => number;
  onStop?: (reason: HoldStopReason) => void;
}

/**
 * Repetidor de espaço de UM pty. Um único timer por vez (o atraso inicial e depois o intervalo, nunca os dois);
 * `stop()` sempre o limpa. O watchdog roda dentro do próprio tique: sem timer extra.
 */
export class SpaceRepeater {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private startedAt = 0;
  private lastAlive = 0;
  private running = false;
  /** Por que parou da última vez: só um 'stale' (watchdog) pode ser religado por batimento. */
  private lastStop: HoldStopReason | null = null;
  private readonly repeatMs: number;
  private readonly startDelayMs: number;
  private readonly staleMs: number;
  private readonly maxMs: number;
  private readonly now: () => number;

  constructor(
    private readonly write: (data: string) => void,
    private readonly o: SpaceRepeaterOptions = {},
  ) {
    this.repeatMs = o.repeatMs ?? HOLD_REPEAT_MS;
    this.startDelayMs = o.startDelayMs ?? HOLD_START_DELAY_MS;
    this.staleMs = o.staleMs ?? HOLD_STALE_MS;
    this.maxMs = o.maxMs ?? HOLD_MAX_MS;
    this.now = o.now ?? Date.now;
  }

  get active(): boolean {
    return this.running;
  }

  handle(kind: HoldKind): void {
    if (kind === 'start') this.start();
    else if (kind === 'alive') this.alive();
    else this.stop('end');
  }

  /** Começa a repetir (já repetindo = vale como batimento). */
  start(): void {
    if (this.running) return this.alive();
    this.begin(this.now());
  }

  /**
   * Batimento: renova o prazo. Se o watchdog tinha parado (página travada além de STALE_MS) e o cliente segue
   * segurando, o batimento religa a repetição (idempotente, mesmo efeito de start), mantendo o início original para o
   * teto. Depois de end/max/exit/error não religa: só um hold-start novo.
   */
  alive(): void {
    if (this.running) {
      this.lastAlive = this.now();
      return;
    }
    if (this.lastStop === 'stale') this.begin(this.startedAt);
  }

  private begin(startedAt: number): void {
    this.running = true;
    this.lastStop = null;
    this.startedAt = startedAt;
    this.lastAlive = this.now();
    if (this.startDelayMs > 0) {
      this.timer = setTimeout(() => {
        this.timer = null;
        if (this.running) this.tickAndSchedule();
      }, this.startDelayMs);
    } else {
      this.tickAndSchedule();
    }
  }

  stop(reason: HoldStopReason): void {
    if (this.timer) {
      clearTimeout(this.timer);
      clearInterval(this.timer);
      this.timer = null;
    }
    if (!this.running) {
      // end explícito depois do watchdog: nada mais religa por batimento.
      if (reason !== 'stale') this.lastStop = reason;
      return;
    }
    this.running = false;
    this.lastStop = reason;
    this.o.onStop?.(reason);
  }

  private tickAndSchedule(): void {
    if (!this.tick()) return;
    this.timer = setInterval(() => void this.tick(), this.repeatMs);
  }

  /** Um espaço, se ainda vale. false = parou. */
  private tick(): boolean {
    if (!this.running) return false;
    const now = this.now();
    if (now - this.startedAt >= this.maxMs) {
      this.stop('max');
      return false;
    }
    if (now - this.lastAlive > this.staleMs) {
      this.stop('stale');
      return false;
    }
    try {
      this.write(' ');
    } catch (err) {
      log.warnOnce(`pty-hold:${errMsg(err)}`, tr('Espaço segurado: falha ao escrever no terminal: {0}', [errMsg(err)]));
      this.stop('error');
      return false;
    }
    return true;
  }
}
