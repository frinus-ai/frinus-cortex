// Painel "Contribuição" da gaveta do agente (Frinus Córtex): o que o agente somou à memória de longo prazo e ao
// trabalho da sessão, em linguagem de cliente leigo. Sem ranking entre agentes e sem moedas — só os números do
// próprio agente, montados de dados que o cliente já tem (AgentInfo.stats, tasks e as entregas via ctx.deliveries).
import type { AgentInfo } from '../../../shared/types';
import type { UiContext } from './context';
import { h, setAttr, setHidden, setText, setTitle } from './dom';
import { contributionChips, contributionEmpty, type ContributionCounts } from './lastreply-model';
import { formatInt } from './format';
import { tr } from '../../../shared/i18n';

type TileKey = 'memories' | 'searches' | 'specialists' | 'tasks' | 'deliveries';

interface Tile {
  el: HTMLElement;
  value: HTMLElement;
}

/** Um mosaico de contador: ícone, número grande e rótulo. */
function tile(icon: string, label: string, hint: string): Tile {
  const value = h('strong', { class: 'ui-contrib__value' });
  const el = h(
    'div',
    { class: 'ui-contrib__tile', title: hint },
    h('span', { class: 'ui-contrib__icon', attrs: { 'aria-hidden': 'true' }, text: icon }),
    h('div', { class: 'ui-contrib__body' }, value, h('span', { class: 'ui-contrib__label', text: label })),
  );
  return { el, value };
}

export class ContributionSection {
  readonly el: HTMLElement;
  private tiles: Record<TileKey, Tile>;
  private chips: HTMLElement;
  private toggle: HTMLButtonElement;
  private grid: HTMLElement;
  private open = false;

  constructor(private ctx: UiContext) {
    const title = h('h3', { class: 'ui-sec__title', text: tr('Contribuição') });
    this.tiles = {
      memories: tile('🧠', tr('Memórias gravadas'), tr('Fatos e aprendizados que o agente guardou na memória de longo prazo do Frinus.')),
      searches: tile('🔎', tr('Consultas à memória'), tr('Vezes que o agente buscou na memória do Frinus antes de agir.')),
      specialists: tile('👥', tr('Especialistas acionados'), tr('Especialistas do time que o agente acionou para ajudar nesta sessão.')),
      tasks: tile('✅', tr('Tarefas concluídas'), tr('Tarefas da lista do agente já finalizadas nesta sessão.')),
      deliveries: tile('📦', tr('Entregas'), tr('Pedidos que o agente terminou e entregou.')),
    };
    this.grid = h('div', { class: 'ui-contrib__grid', hidden: true }, this.tiles.memories.el, this.tiles.searches.el, this.tiles.specialists.el, this.tiles.tasks.el, this.tiles.deliveries.el);
    // Recolhida por padrão: uma linha de chips; o botão abre os cartões com os rótulos.
    this.chips = h('span', { class: 'ui-contrib__chips' });
    this.toggle = h(
      'button',
      { class: 'ui-contrib__toggle', type: 'button', attrs: { 'aria-expanded': 'false' }, on: { click: () => this.setOpen(!this.open) } },
      this.chips,
      h('span', { class: 'ui-contrib__more', text: tr('detalhes'), attrs: { 'aria-hidden': 'true' } }),
    );
    this.el = h('section', { class: 'ui-sec ui-contrib' }, h('div', { class: 'ui-sec__head' }, title), this.toggle, this.grid);
  }

  private setOpen(open: boolean): void {
    this.open = open;
    setHidden(this.grid, !open);
    setAttr(this.toggle, 'aria-expanded', String(open));
    this.el.classList.toggle('is-open', open);
  }

  counts(a: AgentInfo): ContributionCounts {
    const s = a.stats;
    const mine = (this.ctx.deliveries?.() ?? []).filter((d) => (d.agentId ? d.agentId === a.id : d.sessionId === a.sessionId));
    return {
      memories: s.memoriesStored ?? 0,
      searches: s.memorySearches ?? 0,
      // Delegação a especialistas só faz sentido para a sessão principal (o orquestrador); o especialista não delega.
      specialists: a.kind === 'main' ? s.subagents : 0,
      tasks: a.tasks.filter((t) => t.status === 'completed').length,
      deliveries: mine.length,
    };
  }

  render(a: AgentInfo): void {
    const c = this.counts(a);
    // Tudo zero: nada a mostrar, a seção some (some também o que estava aberto).
    const empty = contributionEmpty(c);
    setHidden(this.el, empty);
    if (empty) return;
    setHidden(this.tiles.specialists.el, a.kind !== 'main');
    setText(this.tiles.memories.value, formatInt(c.memories));
    setText(this.tiles.searches.value, formatInt(c.searches));
    setText(this.tiles.specialists.value, formatInt(c.specialists));
    setText(this.tiles.tasks.value, formatInt(c.tasks));
    setText(this.tiles.deliveries.value, formatInt(c.deliveries));
    setText(this.chips, contributionChips(c, a.kind === 'main'));
    setTitle(this.toggle, this.open ? tr('Recolher a contribuição') : tr('Ver a contribuição por extenso'));
  }
}
