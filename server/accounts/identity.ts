// Identidade visual estável das contas: cor e sigla (o "short" do badge) derivadas do id/alias da conta, não da
// posição na lista. Adicionar ou remover uma conta não muda a cor nem a sigla das outras (salvo quando duas
// colidem: aí a ordem de desempate é determinística e não depende da posição). Node puro, sem dependências.
import { hash32 } from '../../shared/hash';

/**
 * Paleta de 15 cores bem distintas entre si (ΔE CIELAB >= ~24 entre qualquer par) e legíveis sobre o fundo roxo
 * escuro do Córtex (~#1e1530). As 5 primeiras são as cores históricas das contas; as outras 10 foram escolhidas
 * pelo maior afastamento delas. Também colorem órbitas e nós da cena (client/src/world/neural/scene.ts).
 */
export const ACCOUNT_COLORS = [
  '#f08a3c', // laranja
  '#4aa8e8', // azul
  '#5cc97b', // verde
  '#a77bf3', // roxo
  '#f06fa0', // rosa
  '#f2d34e', // amarelo
  '#35d0c0', // turquesa
  '#e8505b', // vermelho
  '#b5dd4a', // lima
  '#d95be0', // magenta
  '#e6e1f2', // gelo
  '#c4996b', // caramelo
  '#f5b0c8', // rosa-claro
  '#a0a8ff', // lavanda-azulada
  '#8fd3f4', // celeste
] as const;


export interface ColorInput {
  /** Chave estável da conta (o id, ex.: ".claude-rdx"). */
  key: string;
  /** Cor explícita (override): tem prioridade e reserva a cor para as outras. */
  fixed?: string;
}

/**
 * Cor de cada conta, NA MESMA ORDEM de `items`. A cor "de casa" vem do hash da chave; se já estiver em uso, anda
 * para a próxima livre da paleta (ordem de desempate = chave, não a posição). Cores em `taken` (de outras
 * ferramentas) e as explícitas ficam reservadas. Com mais contas que cores, repete a cor de casa.
 */
export function assignAccountColors(items: readonly ColorInput[], taken: Iterable<string> = []): string[] {
  const n = ACCOUNT_COLORS.length;
  const used = new Set<string>([...taken].map((c) => c.toLowerCase()));
  for (const it of items) if (it.fixed) used.add(it.fixed.toLowerCase());
  const out = new Array<string>(items.length);
  items.forEach((it, i) => {
    if (it.fixed) out[i] = it.fixed;
  });
  const order = items.map((_, i) => i).filter((i) => !items[i].fixed);
  order.sort((a, b) => (items[a].key < items[b].key ? -1 : items[a].key > items[b].key ? 1 : a - b));
  for (const i of order) {
    const home = hash32(items[i].key.toLowerCase()) % n;
    let pick = ACCOUNT_COLORS[home];
    for (let k = 0; k < n; k++) {
      const c = ACCOUNT_COLORS[(home + k) % n];
      if (!used.has(c.toLowerCase())) {
        pick = c;
        break;
      }
    }
    used.add(pick.toLowerCase());
    out[i] = pick;
  }
  return out;
}

/** Candidatas de sigla (até 3 caracteres, maiúsculas) para um alias, da melhor para a pior. */
export function shortCandidates(alias: string): string[] {
  const segs = alias
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  if (!segs.length) return [];
  const joined = segs.join('');
  const out: string[] = [joined.slice(0, 3)];
  if (segs.length > 1) {
    out.push(segs.map((s) => s[0]).join('').slice(0, 3));
    out.push(segs[0].slice(0, 2) + segs[segs.length - 1][0]);
  }
  for (let j = 2; j < joined.length; j++) out.push(joined.slice(0, 2) + joined[j]);
  for (let d = 2; d <= 9; d++) out.push(joined.slice(0, 2) + d);
  return [...new Set(out)];
}

export interface ShortInput {
  /** Chave estável da conta (o id). */
  key: string;
  /** Alias da conta (ex.: "rdx"); ausente = sem sigla derivável. */
  alias?: string;
  /** Sigla já decidida (override ou alias de shell): tem prioridade e reserva a sigla. */
  fixed?: string;
}

/**
 * Sigla derivada do alias de cada conta, NA MESMA ORDEM de `items` (undefined = não deu: o chamador usa o
 * fallback). Siglas fixas e as de `taken` ficam reservadas; entre as derivadas, alias mais curto e depois chave
 * decidem quem fica com a sigla ideal (rdx→RDX, fantasy→FAN, fantasy.bak-manual→FBM).
 */
export function assignAliasShorts(items: readonly ShortInput[], taken: Iterable<string> = []): (string | undefined)[] {
  const used = new Set<string>([...taken].map((s) => s.toUpperCase()));
  for (const it of items) if (it.fixed) used.add(it.fixed.toUpperCase());
  const out = new Array<string | undefined>(items.length);
  items.forEach((it, i) => {
    if (it.fixed) out[i] = it.fixed;
  });
  const order = items.map((_, i) => i).filter((i) => !items[i].fixed && items[i].alias);
  order.sort((a, b) => {
    const la = items[a].alias!.length - items[b].alias!.length;
    if (la) return la;
    return items[a].key < items[b].key ? -1 : items[a].key > items[b].key ? 1 : a - b;
  });
  for (const i of order) {
    const pick = shortCandidates(items[i].alias!).find((c) => !used.has(c));
    if (!pick) continue;
    used.add(pick);
    out[i] = pick;
  }
  return out;
}

