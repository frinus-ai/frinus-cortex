// Modelo puro do cartão "Última resposta" da gaveta do agente (ui/lastreply.ts): a partir das entradas da conversa
// (o mesmo stream do terminal), acha o último pedido e a última resposta completa do agente. Sem DOM: testado em
// lastreply-model.test.ts.
import type { TerminalEntry } from '../../../shared/types';
import { entryKey } from './terminal';

/** Entradas guardadas para achar a resposta (as mais antigas saem; a resposta é sempre do fim da conversa). */
export const LAST_REPLY_ENTRIES = 300;

export interface LastTurn {
  /** Texto do último pedido do usuário (o que abriu o turno da resposta, ou um pedido mais novo ainda sem resposta). */
  request: string | null;
  /** Última resposta: os blocos de texto do agente que vieram juntos, na ordem, separados por linha em branco. */
  reply: string | null;
  /** Quando o último bloco da resposta chegou. */
  replyAt: number;
  /** Chave estável da resposta (muda quando entra um bloco novo): evita remontar o markdown à toa. */
  replyKey: string;
  /** Depois da resposta o agente seguiu com ferramentas: é um texto intermediário, a resposta final ainda vem. */
  partial: boolean;
  /** Há um pedido mais novo que a resposta mostrada (o agente ainda não respondeu a ele). */
  pending: boolean;
}

const EMPTY: LastTurn = { request: null, reply: null, replyAt: 0, replyKey: '', partial: false, pending: false };

/**
 * Último pedido e última resposta. A resposta é a sequência final de blocos `assistant` da conversa: pensamentos e
 * eventos do sistema no meio não a quebram; uma ferramenta (ou resultado) sim — o que vem antes dela era passo
 * intermediário. Se o fim da conversa é uma ferramenta, vale o último texto antes dela (`partial`). Pedido mais novo
 * que a resposta (`pending`): a resposta anterior continua à mostra e o pedido novo aparece como pedido atual.
 */
export function lastTurn(entries: readonly TerminalEntry[]): LastTurn {
  let end = -1; // índice do último bloco `assistant`
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].kind === 'assistant') {
      end = i;
      break;
    }
  }
  let lastUser = '';
  let lastUserIdx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.kind === 'user') {
      lastUser = e.text;
      lastUserIdx = i;
      break;
    }
  }
  if (end < 0) return lastUserIdx < 0 ? EMPTY : { ...EMPTY, request: lastUser.trim() || null, pending: true };

  // Volta pelos blocos consecutivos de texto (ignorando pensamento/sistema) até uma ferramenta, resultado ou pedido.
  const parts: TerminalEntry[] = [];
  let start = end;
  for (let i = end; i >= 0; i--) {
    const e = entries[i];
    if (e.kind === 'assistant') {
      parts.unshift(e);
      start = i;
    } else if (e.kind === 'tool' || e.kind === 'result' || e.kind === 'user') break;
  }
  const partial = entries.slice(end + 1).some((e) => e.kind === 'tool' || e.kind === 'result');
  const pending = lastUserIdx > end;
  // O pedido que abriu o turno da resposta (o último `user` antes dela), ou o mais novo se ainda não foi respondido.
  let request: string | null = null;
  const from = pending ? lastUserIdx : start;
  for (let i = from; i >= 0; i--) {
    const e = entries[i];
    if (e.kind === 'user') {
      request = e.text.trim() || null;
      break;
    }
  }
  const texts = parts.map((e) => (e.kind === 'assistant' ? e.text.trim() : '')).filter(Boolean);
  const last = parts[parts.length - 1];
  return {
    request,
    reply: texts.length ? texts.join('\n\n') : null,
    replyAt: last?.at ?? 0,
    replyKey: parts.map((e) => entryKey(e)).join('|'),
    partial,
    pending,
  };
}

/** Junta um lote ao que já se tem (sem repetir entradas) e mantém só as últimas `limit`. */
export function mergeEntries(current: readonly TerminalEntry[], incoming: readonly TerminalEntry[], limit = LAST_REPLY_ENTRIES): TerminalEntry[] {
  const seen = new Set(current.map(entryKey));
  const out = current.slice();
  for (const e of incoming) {
    const k = entryKey(e);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out.length > limit ? out.slice(out.length - limit) : out;
}

// ---------------------------------------------------------------- contribuição

export interface ContributionCounts {
  memories: number;
  searches: number;
  specialists: number;
  tasks: number;
  deliveries: number;
}

/** Tudo zero: a seção Contribuição fica oculta (nada a mostrar). */
export function contributionEmpty(c: ContributionCounts): boolean {
  return c.memories + c.searches + c.specialists + c.tasks + c.deliveries === 0;
}

/** Linha compacta de chips: "🧠 3 · 🔎 12 · 👥 1 · ✅ 4 · 📦 0" (especialistas só entram quando `showSpecialists`). */
export function contributionChips(c: ContributionCounts, showSpecialists: boolean): string {
  const parts = [`🧠 ${c.memories}`, `🔎 ${c.searches}`];
  if (showSpecialists) parts.push(`👥 ${c.specialists}`);
  parts.push(`✅ ${c.tasks}`, `📦 ${c.deliveries}`);
  return parts.join(' · ');
}
