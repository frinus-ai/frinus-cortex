// Cena "Cérebro" (tema Frinus): a sensação de estar DENTRO de um grande cérebro.
// Não há uma silhueta de cérebro flutuando num fundo vazio — o próprio fundo É tecido
// cerebral, em camadas de profundidade: uma rede de neurônios distante e desfocada, giros
// e sulcos em grande escala, luz volumétrica e pulsos elétricos esparsos que ficam mais
// frequentes quando há agentes trabalhando (o cérebro "acende" com o trabalho).
//
// Sobre esse tecido vivem as REGIÕES (projetos) — áreas do córtex que se iluminam por dentro,
// integradas ao tecido (sem molduras). O Frinus é o núcleo (soma, com a logo legível) de cada
// região e os especialistas são neurônios ligados a ele por axônios de luz. No centro, discreto,
// o núcleo de memória recebe os pulsos âmbar de cada gravação/consulta.
//
// Desenha em coordenadas de mundo (transform da câmera): pan/zoom, enquadramento e picking
// (world/index.ts usa renderer.heads) continuam valendo sem tocar no server/rede/UI.
import type { Camera } from '../camera';
import type { HeadInfo } from '../render/renderer';
import type { Sim } from '../sim/sim';
import type { Character } from '../sim/character';
import type { WorldOptions } from '../api';
import { fanSlots, gridOffsets, relaxCircles, type Body, type FanOpts, type Pt } from './layout';
import { FRINUS_LOGO_WHITE_DATA_URL } from './logo';
import { reducedMotion } from '../render/github-fx';

/** Paleta do conceito (docs/planos/CONCEITO-frinus-cerebro.md). */
const CORTEX = '#0c0a16';
const PURPLE = '#6C3FC4';
const PURPLE_DK = '#5A32A8';
const LAVENDER = '#EFE9FB';
const MIST = '#F7F4FD';
const INK = '#1A1A2E';
const AMBER = '#E8B860';
const GREEN = '#8de0b0';

/** Raio do soma da sessão (Frinus) e do neurônio (especialista/subagente), em px de mundo. */
const SOMA_R = 46;
const NEURON_R = 22;
/** Distância da órbita dos especialistas ao redor da sessão (cresce com o nº de irmãos). */
/** Folga mínima entre somas irmãs (borda a borda) e entre quaisquer corpos no passe final. */
const SOMA_GAP = 28;
const BODY_GAP = 14;
/** Subagentes ativos mostrados por sessão; o excedente vira o selo "+N". */
const MAX_SUBS = 6;
const BADGE_R = 16;
/** Deriva dos neurônios (px) — mínima, só para a cena "respirar". */
const SWAY_X = 4;
const SWAY_Y = 3;
/** Leque dos subagentes: anéis crescentes apontando para fora da sessão. */
const FAN: FanOpts = { r0: SOMA_R + NEURON_R + 40, ringStep: 60, half: 0.75, gap: 2 * NEURON_R + 18 };

interface LocalBody {
  key: string;
  ch?: Character;
  kind: 'soma' | 'neuron' | 'badge' | 'hidden';
  x: number;
  y: number;
  r: number;
  extra?: number;
  anchor?: string;
}

interface RoomPlan {
  room: { id: string; info: { name: string }; seed?: number; slot?: number };
  home: Pt;
  mains: Character[];
  bodies: LocalBody[];
  regionR: number;
  rb: number;
  color: string;
  active: boolean;
  idx: number;
  pos?: Pt;
}

interface MemPulse {
  x0: number;
  y0: number;
  start: number;
  dur: number;
  up: boolean;
  color: string;
}

interface Region {
  x: number;
  y: number;
  r: number;
  color: string;
  name: string;
  seed: number;
  active: boolean;
}

/** Fibra distante do tecido (campo ambiente), em coordenadas normalizadas do viewport. */
interface Fiber {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  cx: number;
  cy: number;
  spd: number;
  off: number;
  amber: boolean;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function rgba(hex: string, a: number): string {
  const h = hex.replace('#', '');
  return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${a})`;
}

function phaseOf(ch: Character): 'work' | 'wait' | 'done' | 'idle' | 'offline' {
  const s = ch.info.status;
  if (s === 'waiting') return 'wait';
  if (s === 'offline') return 'offline';
  if (s === 'done' || ch.mode === 'deliver') return 'done';
  if (s === 'working' || s === 'shell' || ch.mode === 'work') return 'work';
  return 'idle';
}

/** Operação de memória do Frinus na atividade atual (pulso âmbar sobe=gravar, desce=consultar). */
function memOp(ch: Character): 'store' | 'recall' | null {
  const a = ch.info.activity;
  if (!a) return null;
  const tool = a.tool ?? '';
  const txt = a.text ?? '';
  if (/memory_store/i.test(tool) || /Guardando na memória/i.test(txt) || a.icon === '🧠') return 'store';
  if (/memory_search|search_with_attention|memory_get_context/i.test(tool) || /Consultando a memória/i.test(txt)) return 'recall';
  return null;
}

export class NeuralScene {
  private pulses: MemPulse[] = [];
  private memSeen = new Map<string, string>();
  private regions = new Map<string, Region>();
  /** Posições suavizadas (lerp) por corpo; estado das salas; opacidade dos subagentes concluídos. */
  private pos = new Map<string, Pt>();
  private roomPos = new Map<string, { x: number; y: number; r: number }>();
  private fade = new Map<string, number>();
  private badges: { x: number; y: number; n: number; color: string }[] = [];
  private lastNow = 0;
  /** Opacidade do neurônio em desenho (concluído esmaece). */
  private curFade = 1;
  private center = { x: 0, y: 0 };
  private hw = 760;
  private hh = 600;
  private bounds: { x: number; y: number; w: number; h: number } | null = null;
  private logo: HTMLImageElement | null = null;
  private logoReady = false;
  /** Campo neural distante pré-renderizado em baixa resolução (blur barato ao escalar). */
  private far: HTMLCanvasElement | null = null;
  private fibers: Fiber[] = [];
  /** Intensidade de trabalho suavizada (0..1): o cérebro acende quando há agentes trabalhando. */
  private work = 0;

  constructor() {
    if (typeof Image !== 'undefined') {
      const img = new Image();
      img.onload = () => (this.logoReady = true);
      img.src = FRINUS_LOGO_WHITE_DATA_URL;
      this.logo = img;
    }
  }

  getBounds(): { x: number; y: number; w: number; h: number } | null {
    return this.bounds;
  }

  // ---------------------------------------------------------------- layout

  layout(sim: Sim, now: number): void {
    // Aqui não há corredor nem elevador: a coreografia de saída do prédio (andar até o elevador → remove)
    // nunca termina, porque place() reescreve ch.x/ch.y a cada frame. Quem está saindo some na hora
    // (o sim.update seguinte remove e libera os spots); senão a sessão fechada no terminal vira fantasma.
    for (const ch of sim.chars.values()) if (ch.leaving) ch.gone = true;
    this.badges = [];
    const still = reducedMotion();
    const dtMs = this.lastNow ? Math.max(0, now - this.lastNow) : 1e6;
    this.lastNow = now;
    // suavização exponencial (~160 ms): quem entra/sai não faz os outros "pularem"; aba parada = snap
    const k = dtMs > 1500 ? 1 : 1 - Math.exp(-dtMs / 160);
    const rooms = [...sim.rooms.values()].filter((r) => r.present).sort((a, b) => a.slot - b.slot);
    const n = Math.max(1, rooms.length);

    // O "campo" cresce um pouco com o nº de projetos; só serve de guia das órbitas e do enquadramento.
    this.hw = 700 + Math.min(260, n * 42);
    this.hh = this.hw * 0.74;
    this.center = { x: 0, y: 0 };

    const ringRx = this.hw * 0.5;
    const ringRy = this.hh * 0.52;
    const baseR = Math.max(72, Math.min(240, Math.min(this.hw, this.hh) * (n <= 2 ? 0.4 : n <= 4 ? 0.33 : n <= 6 ? 0.27 : 0.22)));

    const all = [...sim.chars.values()].filter((ch) => !ch.gone);
    const byAge = (a: Character, b: Character): number => a.info.startedAt - b.info.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

    // 1) plano local de cada sala (coordenadas relativas ao centro da sala)
    const plans: RoomPlan[] = rooms.map((room, i) => {
      const ang = -Math.PI / 2 + (i / n) * Math.PI * 2 + (n % 2 === 0 ? Math.PI / n : 0);
      const home = n === 1 ? { x: this.center.x, y: this.center.y - this.hh * 0.42 } : { x: this.center.x + Math.cos(ang) * ringRx, y: this.center.y + Math.sin(ang) * ringRy };
      const mains = all.filter((ch) => ch.roomId === room.id && ch.info.kind === 'main').sort(byAge);
      const offs = gridOffsets(mains.length, 2 * SOMA_R + SOMA_GAP);
      const roomDir = this.roomDirection(home, n);
      const bodies: LocalBody[] = [];
      mains.forEach((ch, j) => bodies.push({ key: ch.id, ch, kind: 'soma', x: offs[j].x, y: offs[j].y, r: SOMA_R }));
      const reach = offs.reduce((m, o) => Math.max(m, Math.hypot(o.x, o.y)), 0);
      const regionR = Math.max(baseR, reach + SOMA_R + 26);
      // subagentes ativos, agrupados na sessão-pai (órfãos vão para a 1ª sessão da sala)
      const subsOf = new Map<string, Character[]>();
      for (const ch of all) {
        if (ch.info.kind !== 'sub' || ch.info.status === 'done') continue;
        const pid = ch.info.parentId && mains.some((m) => m.id === ch.info.parentId) ? ch.info.parentId : ch.roomId === room.id ? (mains[0]?.id ?? '') : null;
        if (pid === null) continue;
        (subsOf.get(pid) ?? subsOf.set(pid, []).get(pid)!).push(ch);
      }
      const anchors = mains.length ? mains.map((m, j) => ({ id: m.id, off: offs[j] })) : [{ id: '', off: { x: 0, y: 0 } }];
      for (const an of anchors) {
        const subs = (subsOf.get(an.id) ?? []).sort(byAge);
        if (!subs.length) continue;
        const shown = subs.slice(0, MAX_SUBS);
        const extra = subs.length - shown.length;
        const len = Math.hypot(an.off.x, an.off.y);
        const vx = roomDir.x * (len > 1 ? 0.15 : 1) + (len > 1 ? (an.off.x / len) * 0.85 : 0);
        const vy = roomDir.y * (len > 1 ? 0.15 : 1) + (len > 1 ? (an.off.y / len) * 0.85 : 0);
        const slots = fanSlots(shown.length + (extra > 0 ? 1 : 0), Math.atan2(vy, vx), mains.length > 1 ? { ...FAN, half: 0.6 } : FAN);
        shown.forEach((ch, j) => bodies.push({ key: ch.id, ch, kind: 'neuron', x: an.off.x + slots[j].x, y: an.off.y + slots[j].y, r: NEURON_R }));
        for (const ch of subs.slice(MAX_SUBS)) bodies.push({ key: ch.id, ch, kind: 'hidden', x: an.off.x, y: an.off.y, r: 0 });
        if (extra > 0) {
          const s = slots[shown.length];
          bodies.push({ key: `badge:${an.id}`, kind: 'badge', x: an.off.x + s.x, y: an.off.y + s.y, r: BADGE_R, extra, anchor: an.id });
        }
      }
      const rb = bodies.reduce((m, b) => Math.max(m, Math.hypot(b.x, b.y) + b.r), regionR);
      return { room, home, mains, bodies, regionR, rb, color: this.accountColor(sim, mains[0]) ?? PURPLE, active: mains.some((ch) => phaseOf(ch) === 'work'), idx: i };
    });

    // 2) separa as salas entre si (círculos que englobam sessões + leques) e do núcleo de memória
    const rb: Body[] = plans.map((p) => ({ x: p.home.x, y: p.home.y, r: p.rb, w: 1 }));
    relaxCircles([...rb, { x: this.center.x, y: this.center.y, r: 64, w: 0 }], 60, 24);
    plans.forEach((p, i) => (p.pos = { x: rb[i].x, y: rb[i].y }));

    // 3) corpos absolutos + passe final de separação (rede de segurança)
    const abs: { b: LocalBody; body: Body; plan: RoomPlan }[] = [];
    for (const p of plans) for (const b of p.bodies) if (b.kind !== 'hidden') abs.push({ b, plan: p, body: { x: p.pos!.x + b.x, y: p.pos!.y + b.y, r: b.r, w: b.kind === 'soma' ? 0.2 : 1 } });
    relaxCircles(abs.map((a) => a.body), 24, BODY_GAP);

    // 4) regiões (suavizadas) e posições (suavizadas) -> personagens
    const seen = new Set<string>();
    const pos = (key: string, tx: number, ty: number, from?: Pt): Pt => {
      seen.add(key);
      let p = this.pos.get(key);
      if (!p) this.pos.set(key, (p = { x: from?.x ?? tx, y: from?.y ?? ty }));
      p.x += (tx - p.x) * k;
      p.y += (ty - p.y) * k;
      return p;
    };
    this.regions.clear();
    for (const p of plans) {
      let rs = this.roomPos.get(p.room.id);
      if (!rs) this.roomPos.set(p.room.id, (rs = { x: p.pos!.x, y: p.pos!.y, r: p.regionR }));
      rs.x += (p.pos!.x - rs.x) * k;
      rs.y += (p.pos!.y - rs.y) * k;
      rs.r += (p.regionR - rs.r) * k;
      this.regions.set(p.room.id, { x: rs.x, y: rs.y, r: rs.r, color: p.color, name: p.room.info.name, seed: (p.room.seed ?? p.room.slot ?? p.idx) >>> 0, active: p.active });
    }
    for (const id of [...this.roomPos.keys()]) if (!this.regions.has(id)) this.roomPos.delete(id);

    const parentPos = new Map<string, Pt>();
    for (const a of abs) {
      if (a.b.kind !== 'soma') continue;
      const p = pos(a.b.key, a.body.x, a.body.y);
      parentPos.set(a.b.key, p);
      this.place(a.b.ch!, p.x, p.y, true);
    }
    for (const a of abs) {
      if (a.b.kind === 'soma') continue;
      const anchorId = a.b.kind === 'badge' ? a.b.anchor! : (a.b.ch!.info.parentId ?? '');
      const from = parentPos.get(anchorId) ?? parentPos.get([...parentPos.keys()][0] ?? '');
      const p = pos(a.b.key, a.body.x, a.body.y, from);
      if (a.b.kind === 'badge') {
        this.badges.push({ x: p.x, y: p.y, n: a.b.extra!, color: a.plan.color });
        continue;
      }
      const ch = a.b.ch!;
      const s = ((ch.id.length * 7) % 17) / 17;
      const dx = still ? 0 : Math.sin(now / (1900 + s * 900) + s * 9) * SWAY_X;
      const dy = still ? 0 : Math.cos(now / (2300 + s * 700) + s * 5) * SWAY_Y;
      this.place(ch, p.x + dx, p.y + dy, true);
    }
    // subagentes acima do limite do leque: escondidos (o selo +N os representa)
    for (const p of plans) for (const b of p.bodies) if (b.kind === 'hidden') this.place(b.ch!, 0, 0, false);

    // subagentes concluídos: encolhem/esmaecem no lugar e saem do leque
    for (const ch of all) {
      if (ch.info.kind !== 'sub') continue;
      const done = ch.info.status === 'done';
      const f = this.fade.get(ch.id) ?? 1;
      const nf = f + ((done ? 0 : 1) - f) * (still ? Math.max(k, 0.4) : k * 0.6);
      this.fade.set(ch.id, nf);
      if (!done) continue;
      const parent = ch.info.parentId ? parentPos.get(ch.info.parentId) : undefined;
      const p = this.pos.get(ch.id) ?? parent ?? { x: 0, y: 0 };
      seen.add(ch.id);
      this.pos.set(ch.id, p);
      this.place(ch, p.x, p.y, nf > 0.04);
    }
    for (const key of [...this.pos.keys()]) if (!seen.has(key)) this.pos.delete(key);
    for (const id of [...this.fade.keys()]) if (!sim.chars.has(id)) this.fade.delete(id);

    // enquadramento: o campo-guia, ampliado se o conteúdo (leques/salas) passar dele
    const pad = 70;
    let x0 = this.center.x - this.hw;
    let x1 = this.center.x + this.hw;
    let y0 = this.center.y - this.hh;
    let y1 = this.center.y + this.hh;
    for (const a of abs) {
      x0 = Math.min(x0, a.body.x - a.body.r);
      x1 = Math.max(x1, a.body.x + a.body.r);
      y0 = Math.min(y0, a.body.y - a.body.r);
      y1 = Math.max(y1, a.body.y + a.body.r);
    }
    for (const reg of this.regions.values()) {
      x0 = Math.min(x0, reg.x - reg.r);
      x1 = Math.max(x1, reg.x + reg.r);
      y0 = Math.min(y0, reg.y - reg.r * 1.2);
      y1 = Math.max(y1, reg.y + reg.r);
    }
    this.bounds = { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
  }

  /** Direção (unitária) para onde os leques de uma sala apontam: para fora do centro; nunca por cima do rótulo. */
  private roomDirection(home: Pt, n: number): Pt {
    if (n === 1) return { x: 0, y: 1 };
    let dx = home.x - this.center.x;
    let dy = home.y - this.center.y;
    const d = Math.hypot(dx, dy) || 1;
    dx /= d;
    dy /= d;
    if (dy < -0.55) dy = -0.55;
    if (Math.abs(dx) < 0.35) dx = dx < 0 ? -0.35 : 0.35;
    const m = Math.hypot(dx, dy);
    return { x: dx / m, y: dy / m };
  }

  private place(ch: Character, x: number, y: number, show: boolean): void {
    ch.x = x;
    ch.y = y;
    ch.visible = !ch.gone && show;
    ch.inside = false;
    ch.hiddenUntil = 0;
  }

  private accountColor(sim: Sim, ch: Character | undefined): string | undefined {
    return ch ? sim.accounts.get(ch.info.account)?.color : undefined;
  }

  // ---------------------------------------------------------------- desenho

  draw(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    canvas: HTMLCanvasElement,
    sim: Sim,
    now: number,
    dt: number,
    opts: WorldOptions,
    sel: { agent: string | null; room: string | null; hover: string | null },
    heads: Map<string, HeadInfo>,
  ): void {
    const dark = opts.daylight !== 'day';
    const still = reducedMotion();
    const W = canvas.width;
    const H = canvas.height;

    // intensidade de trabalho (suavizada): quantos agentes estão trabalhando agora
    let working = 0;
    for (const ch of sim.chars.values()) {
      if (ch.gone) continue;
      if (phaseOf(ch) === 'work') working++;
    }
    const target = Math.min(1, working / 3);
    this.work += (target - this.work) * Math.min(1, Math.max(0.03, dt / 500));

    // --- fundo: tecido cerebral imersivo (espaço de tela, com parallax) ---
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = true;
    this.drawTissue(ctx, W, H, camera, now, dark, still);

    // --- mundo: regiões, memória, somas e neurônios ---
    const { scale, ox, oy } = camera.transform();
    ctx.setTransform(scale, 0, 0, scale, ox, oy);

    this.spawnMemPulses(sim, now);
    this.drawRegions(ctx, dark);
    this.drawMemoryCore(ctx, now, still);
    this.drawSynapses(ctx, sim, now, still);
    this.drawMemPulses(ctx, now);

    const drawn = new Set<string>();
    const people = [...sim.chars.values()].filter((ch) => ch.visible && !ch.gone).sort((a, b) => a.y - b.y);
    for (const ch of people) {
      if (ch.info.kind === 'sub') {
        const f = this.fade.get(ch.id) ?? 1;
        if (f < 0.999) {
          // concluído: encolhe e esmaece no próprio lugar
          const sc = 0.45 + 0.55 * f;
          ctx.save();
          ctx.translate(ch.x, ch.y);
          ctx.scale(sc, sc);
          ctx.translate(-ch.x, -ch.y);
          ctx.globalAlpha = f;
          this.curFade = f;
          this.drawNeuron(ctx, sim, ch, now, sel, still);
          this.curFade = 1;
          ctx.restore();
        } else this.drawNeuron(ctx, sim, ch, now, sel, still);
      } else this.drawSoma(ctx, sim, ch, now, sel, dark, still);
      this.markHead(ch, heads);
      drawn.add(ch.id);
    }
    this.drawBadges(ctx, dark);
    for (const [id, h] of heads) if (!drawn.has(id)) h.visible = false;
  }

  /** Selo "+N": subagentes ativos além do limite do leque. */
  private drawBadges(ctx: CanvasRenderingContext2D, dark: boolean): void {
    for (const b of this.badges) {
      ctx.save();
      ctx.fillStyle = rgba(dark ? '#17132a' : '#ffffff', 0.92);
      ctx.strokeStyle = rgba(b.color, 0.9);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(b.x, b.y, BADGE_R, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = dark ? LAVENDER : INK;
      ctx.font = '700 13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`+${b.n}`, b.x, b.y + 0.5);
      ctx.restore();
    }
  }

  // ---------------------------------------------------------------- tecido imersivo (fundo)

  /** Rede neural distante, pré-renderizada em baixa resolução: escalada para cima vira blur barato. */
  private buildFar(): void {
    if (typeof document === 'undefined') return;
    const FW = 460;
    const FH = 300;
    const c = document.createElement('canvas');
    c.width = FW;
    c.height = FH;
    const g = c.getContext('2d');
    if (!g) return;
    let s = 0x1a2e6c3f >>> 0;
    const rnd = (): number => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    const N = 96;
    const nodes = Array.from({ length: N }, () => ({ x: rnd() * FW, y: rnd() * FH }));
    const near = 72;
    g.lineCap = 'round';
    for (let i = 0; i < N; i++) {
      for (let j = i + 1; j < N; j++) {
        const dx = nodes[i].x - nodes[j].x;
        const dy = nodes[i].y - nodes[j].y;
        const d = Math.hypot(dx, dy);
        if (d < near) {
          g.strokeStyle = rgba(i % 5 === 0 ? LAVENDER : PURPLE, (1 - d / near) * 0.28);
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(nodes[i].x, nodes[i].y);
          g.lineTo(nodes[j].x, nodes[j].y);
          g.stroke();
        }
      }
    }
    for (const nd of nodes) {
      const r = 1.6 + rnd() * 2.4;
      const gg = g.createRadialGradient(nd.x, nd.y, 0, nd.x, nd.y, r * 3);
      gg.addColorStop(0, rgba(LAVENDER, 0.6));
      gg.addColorStop(1, rgba(PURPLE, 0));
      g.fillStyle = gg;
      g.beginPath();
      g.arc(nd.x, nd.y, r * 3, 0, Math.PI * 2);
      g.fill();
    }
    this.far = c;
  }

  private buildFibers(): void {
    let s = 0x6c3fc4a1 >>> 0;
    const rnd = (): number => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    this.fibers = Array.from({ length: 14 }, (_, i) => {
      const edge = rnd();
      // fibras preferem as bordas/profundidade (longe do centro de atenção)
      const ax = edge < 0.5 ? rnd() * 0.3 : 0.7 + rnd() * 0.3;
      const ay = rnd();
      const bx = rnd();
      const by = rnd() < 0.5 ? rnd() * 0.25 : 0.75 + rnd() * 0.25;
      return {
        ax,
        ay,
        bx,
        by,
        cx: (ax + bx) / 2 + (rnd() - 0.5) * 0.4,
        cy: (ay + by) / 2 + (rnd() - 0.5) * 0.4,
        spd: 0.6 + rnd() * 0.8,
        off: rnd(),
        amber: i % 7 === 0,
      };
    });
  }

  private drawTissue(ctx: CanvasRenderingContext2D, W: number, H: number, camera: Camera, now: number, dark: boolean, still: boolean): void {
    const camX = camera.x;
    const camY = camera.y;
    const z = camera.zoom * camera.dpr;
    const cx = W / 2;
    const cy = H * 0.46;
    // Respiração do miolo bem contida: o fundo fica quase parado (o destaque é dos agentes).
    const breathe = still ? 0.5 : 0.5 + 0.14 * Math.sin(now / 9000);

    // base opaca + luz volumétrica no miolo (sobe com respiração e com o trabalho)
    ctx.fillStyle = dark ? CORTEX : LAVENDER;
    ctx.fillRect(0, 0, W, H);
    const lift = 0.05 * breathe + this.work * 0.12;
    const base = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(W, H) * 0.78);
    if (dark) {
      base.addColorStop(0, rgba(PURPLE, 0.14 + lift));
      base.addColorStop(0.4, rgba('#1a1430', 0.65));
      base.addColorStop(1, rgba(CORTEX, 0));
    } else {
      base.addColorStop(0, rgba(MIST, 0.6 + lift));
      base.addColorStop(0.5, rgba(LAVENDER, 0.4));
      base.addColorStop(1, rgba(LAVENDER, 0));
    }
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, W, H);

    // camada distante: rede neural desfocada, com parallax lento
    if (!this.far) this.buildFar();
    if (this.far) {
      const cover = Math.max(W, H) * 2.4;
      // Parallax quase nulo e sem deriva: o campo distante fica praticamente imóvel e mais esmaecido.
      const par = 0.03;
      const dx = cx - cover / 2 - camX * z * par;
      const dy = cy - cover / 2 - camY * z * par;
      ctx.save();
      ctx.globalAlpha = dark ? 0.24 : 0.16;
      ctx.drawImage(this.far, dx, dy, cover, cover * (this.far.height / this.far.width));
      ctx.restore();
    }

    // giros/sulcos em grande escala (tecido cortical que transborda a viewport)
    this.drawGyri(ctx, W, H, camX, camY, z, now, dark, still);

    // pulsos elétricos esparsos em fibras distantes (mais frequentes quando há trabalho)
    this.drawAmbient(ctx, W, H, camX, camY, z, now, still);

    // vinheta: aprofunda as bordas e esconde as emendas das camadas
    const vg = ctx.createRadialGradient(cx, cy, Math.min(W, H) * 0.28, cx, cy, Math.max(W, H) * 0.8);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, dark ? 'rgba(4,3,10,0.9)' : 'rgba(60,46,110,0.22)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
  }

  private drawGyri(ctx: CanvasRenderingContext2D, W: number, H: number, camX: number, camY: number, z: number, now: number, dark: boolean, still: boolean): void {
    ctx.save();
    // Parallax quase nulo: os sulcos são estrutura, ficam praticamente parados.
    const par = 0.06;
    ctx.translate(-camX * z * par, -camY * z * par);
    ctx.lineCap = 'round';
    const col = dark ? LAVENDER : PURPLE_DK;
    const rows = 7;
    for (let r = 0; r < rows; r++) {
      const y = (r / (rows - 1)) * (H * 1.4) - H * 0.2;
      const amp = 26 + (r % 3) * 12;
      const phase = r * 1.3;
      // Ondulação mínima e lenta (sem cintilação): o tecido mal se move.
      const wob = still ? 0 : Math.sin(now / 14000 + r) * 2;
      ctx.strokeStyle = rgba(col, dark ? 0.05 : 0.07);
      ctx.lineWidth = 10 + (r % 2) * 6;
      ctx.beginPath();
      let first = true;
      for (let x = -W * 0.3; x <= W * 1.3; x += 24) {
        const yy = y + Math.sin(x / 120 + phase) * amp + wob;
        if (first) {
          ctx.moveTo(x, yy);
          first = false;
        } else ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawAmbient(ctx: CanvasRenderingContext2D, W: number, H: number, camX: number, camY: number, z: number, now: number, still: boolean): void {
    if (!this.fibers.length) this.buildFibers();
    // Pulsos ambiente RAROS: nenhum em repouso; só aparecem como reflexo de trabalho real.
    const active = still ? 0 : Math.min(this.fibers.length, Math.round(this.work * 4));
    ctx.save();
    // Parallax quase nulo: as fibras distantes ficam praticamente paradas.
    const par = 0.08;
    ctx.translate(-camX * z * par, -camY * z * par);
    for (let i = 0; i < this.fibers.length; i++) {
      const f = this.fibers[i];
      const ax = f.ax * W;
      const ay = f.ay * H;
      const bx = f.bx * W;
      const by = f.by * H;
      const cx = f.cx * W;
      const cy = f.cy * H;
      ctx.strokeStyle = rgba(f.amber ? AMBER : PURPLE, 0.06);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(cx, cy, bx, by);
      ctx.stroke();
      if (i < active) {
        const t = (((now / (1900 - this.work * 650)) * f.spd + f.off) % 1 + 1) % 1;
        const px = (1 - t) * (1 - t) * ax + 2 * (1 - t) * t * cx + t * t * bx;
        const py = (1 - t) * (1 - t) * ay + 2 * (1 - t) * t * cy + t * t * by;
        const col = f.amber ? AMBER : LAVENDER;
        const g = ctx.createRadialGradient(px, py, 0, px, py, 5);
        g.addColorStop(0, rgba('#ffffff', 0.8));
        g.addColorStop(0.5, rgba(col, 0.6));
        g.addColorStop(1, rgba(col, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------- regiões (projetos)

  private blobPath(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, seed: number): void {
    const steps = 48;
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      const rr = r * (1 + 0.07 * Math.sin(7 * t + seed) + 0.04 * Math.sin(4 * t + seed * 0.5));
      const px = x + Math.cos(t) * rr;
      const py = y + Math.sin(t) * rr * 0.9;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }

  /** Região = área do córtex que se ilumina por dentro, integrada ao tecido (sem molduras). */
  private drawRegions(ctx: CanvasRenderingContext2D, dark: boolean): void {
    for (const reg of this.regions.values()) {
      ctx.save();
      const boost = reg.active ? 0.1 : 0;
      const g = ctx.createRadialGradient(reg.x, reg.y - reg.r * 0.12, reg.r * 0.12, reg.x, reg.y, reg.r);
      g.addColorStop(0, rgba(reg.color, (dark ? 0.26 : 0.2) + boost));
      g.addColorStop(0.6, rgba(reg.color, (dark ? 0.1 : 0.08) + boost * 0.5));
      g.addColorStop(1, rgba(reg.color, 0));
      ctx.fillStyle = g;
      this.blobPath(ctx, reg.x, reg.y, reg.r, reg.seed);
      ctx.fill();
      // contorno contínuo finíssimo (definição sutil, nunca uma moldura)
      ctx.strokeStyle = rgba(reg.color, dark ? 0.18 : 0.24);
      ctx.lineWidth = 1.25;
      this.blobPath(ctx, reg.x, reg.y, reg.r, reg.seed);
      ctx.stroke();
      ctx.restore();

      this.drawFolderLabel(ctx, reg, dark);
    }
  }

  private drawFolderLabel(ctx: CanvasRenderingContext2D, reg: Region, dark: boolean): void {
    ctx.save();
    ctx.font = '600 14px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(reg.name).width;
    const padX = 11;
    const w = tw + padX * 2 + 14;
    const hh = 23;
    const x = reg.x - w / 2;
    const y = reg.y - reg.r * 0.92 - hh - 2;
    ctx.fillStyle = rgba(dark ? '#17132a' : '#ffffff', dark ? 0.72 : 0.9);
    this.roundRect(ctx, x, y, w, hh, 11);
    ctx.fill();
    ctx.fillStyle = reg.color;
    ctx.beginPath();
    ctx.arc(x + padX + 1, y + hh / 2, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = dark ? rgba(LAVENDER, 0.92) : INK;
    ctx.textAlign = 'left';
    ctx.fillText(reg.name, x + padX + 11, y + hh / 2 + 0.5);
    ctx.restore();
  }

  private roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    const rr = Math.min(r, h / 2, w / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  // ---------------------------------------------------------------- núcleo de memória

  /** Núcleo de memória: um brilho âmbar discreto no centro, integrado ao tecido (recebe os pulsos). */
  private drawMemoryCore(ctx: CanvasRenderingContext2D, now: number, still: boolean): void {
    const { x, y } = this.center;
    // Brilho de repouso bem calmo: pulsa de leve e devagar (recebe os pulsos âmbar do trabalho real).
    const b = still ? 0.6 : 0.5 + 0.18 * Math.sin(now / 6000);
    const R = 76;
    const g = ctx.createRadialGradient(x, y, 0, x, y, R);
    g.addColorStop(0, rgba(AMBER, 0.2 + 0.1 * b));
    g.addColorStop(0.5, rgba(AMBER, 0.06));
    g.addColorStop(1, rgba(AMBER, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, R, 0, Math.PI * 2);
    ctx.fill();
    const g2 = ctx.createRadialGradient(x, y, 0, x, y, 11);
    g2.addColorStop(0, rgba('#fff2d6', 0.6 + 0.2 * b));
    g2.addColorStop(1, rgba(AMBER, 0));
    ctx.fillStyle = g2;
    ctx.beginPath();
    ctx.arc(x, y, 11, 0, Math.PI * 2);
    ctx.fill();
  }

  private spawnMemPulses(sim: Sim, now: number): void {
    for (const ch of sim.chars.values()) {
      if (ch.gone) continue;
      const op = memOp(ch);
      const key = ch.info.activity?.id ?? '';
      if (!op || !key || this.memSeen.get(ch.id) === key) continue;
      this.memSeen.set(ch.id, key);
      const color = sim.accounts.get(ch.info.account)?.color ?? PURPLE;
      this.pulses.push({ x0: ch.x, y0: ch.y, start: now, dur: 1500, up: op === 'store', color });
    }
    if (this.memSeen.size > 200) this.memSeen.clear();
  }

  private drawMemPulses(ctx: CanvasRenderingContext2D, now: number): void {
    ctx.save();
    for (let i = this.pulses.length - 1; i >= 0; i--) {
      const p = this.pulses[i];
      const t = (now - p.start) / p.dur;
      if (t >= 1) {
        this.pulses.splice(i, 1);
        continue;
      }
      const k = p.up ? t : 1 - t;
      const x = lerp(p.x0, this.center.x, k);
      const y = lerp(p.y0, this.center.y, k);
      ctx.strokeStyle = rgba(AMBER, 0.16 * (1 - t));
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(p.x0, p.y0);
      ctx.lineTo(this.center.x, this.center.y);
      ctx.stroke();
      const g = ctx.createRadialGradient(x, y, 0, x, y, 10);
      g.addColorStop(0, rgba('#fff0cf', 0.95));
      g.addColorStop(0.4, rgba(AMBER, 0.8));
      g.addColorStop(1, rgba(AMBER, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, 10, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------- axônios (especialista → Frinus)

  /** Cada especialista projeta um axônio de luz até a soma do Frinus; um sinal percorre quando trabalha. */
  private drawSynapses(ctx: CanvasRenderingContext2D, sim: Sim, now: number, still: boolean): void {
    ctx.save();
    ctx.lineCap = 'round';
    for (const ch of sim.chars.values()) {
      if (ch.info.kind !== 'sub' || ch.gone) continue;
      const parent = ch.info.parentId ? sim.chars.get(ch.info.parentId) : undefined;
      if (!parent || parent.gone || !ch.visible) continue;
      const fd = this.fade.get(ch.id) ?? 1;
      ctx.globalAlpha = fd;
      const color = sim.accounts.get(ch.info.account)?.color ?? PURPLE;
      const toward = Math.atan2(parent.y - ch.y, parent.x - ch.x);
      // sai da borda do neurônio e chega na borda da soma
      const p0 = { x: ch.x + Math.cos(toward) * NEURON_R * 0.9, y: ch.y + Math.sin(toward) * NEURON_R * 0.9 };
      const p2 = { x: parent.x - Math.cos(toward) * SOMA_R * 0.95, y: parent.y - Math.sin(toward) * SOMA_R * 0.95 };
      const mx = (p0.x + p2.x) / 2 + (p2.y - p0.y) * 0.16;
      const my = (p0.y + p2.y) / 2 - (p2.x - p0.x) * 0.16;
      const at = (t: number) => ({
        x: (1 - t) * (1 - t) * p0.x + 2 * (1 - t) * t * mx + t * t * p2.x,
        y: (1 - t) * (1 - t) * p0.y + 2 * (1 - t) * t * my + t * t * p2.y,
      });
      ctx.strokeStyle = rgba(color, 0.42);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.quadraticCurveTo(mx, my, p2.x, p2.y);
      ctx.stroke();
      // bainha de mielina (segmentos claros com nódulos entre eles)
      ctx.strokeStyle = rgba(LAVENDER, 0.3);
      ctx.lineWidth = 4;
      for (let s = 0; s < 4; s++) {
        const t0 = 0.16 + s * 0.17;
        const a = at(t0);
        const b = at(t0 + 0.1);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      // potencial de ação viajando até a soma (quando o especialista trabalha)
      if (!still && phaseOf(ch) === 'work') {
        const t = ((now / 900 + ch.x * 0.0003) % 1 + 1) % 1;
        const p = at(t);
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 6);
        g.addColorStop(0, rgba('#ffffff', 0.9));
        g.addColorStop(0.5, rgba(color, 0.8));
        g.addColorStop(1, rgba(color, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  // ---------------------------------------------------------------- soma (Frinus) e neurônio (especialista)

  private drawSoma(ctx: CanvasRenderingContext2D, sim: Sim, ch: Character, now: number, sel: { agent: string | null; hover: string | null }, dark: boolean, still: boolean): void {
    const acc = sim.accounts.get(ch.info.account);
    const color = acc?.color ?? PURPLE;
    const ph = phaseOf(ch);
    const selected = sel.agent === ch.id;
    const hovered = sel.hover === ch.id;
    const x = ch.x;
    const y = ch.y;

    // estado claro: trabalhando (halo que pulsa devagar), ocioso (parado), precisa de você (âmbar)
    const slow = still ? 0.5 : 0.5 + 0.5 * Math.sin(now / 1500 + x * 0.01);
    const calm = still ? 0.3 : 0.5 + 0.5 * Math.sin(now / 3600 + x * 0.01);
    let haloColor = color;
    let haloAmt: number;
    let bright: number;
    let R = SOMA_R;
    if (ph === 'work') {
      haloAmt = 0.4 + 0.4 * slow;
      bright = 1;
      R = SOMA_R * (1 + 0.05 * slow);
    } else if (ph === 'wait') {
      haloColor = AMBER;
      haloAmt = 0.4 + 0.45 * (still ? 0.5 : Math.abs(Math.sin(now / 620)));
      bright = 0.95;
    } else if (ph === 'done') {
      haloAmt = 0.4;
      bright = 0.9;
    } else if (ph === 'offline') {
      haloAmt = 0.1;
      bright = 0.42;
    } else {
      haloAmt = 0.2 + 0.12 * calm;
      bright = 0.72;
    }

    ctx.save();
    this.drawDendrites(ctx, x, y, color, R, now, ph, still);

    // halo
    const glow = ctx.createRadialGradient(x, y, R * 0.5, x, y, R * (ph === 'work' || ph === 'wait' ? 3 : 2.3));
    glow.addColorStop(0, rgba(haloColor, haloAmt * bright));
    glow.addColorStop(1, rgba(haloColor, 0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, R * 3, 0, Math.PI * 2);
    ctx.fill();

    // corpo do orbe (gradiente na cor da conta → tinta, para a logo branca ressaltar)
    const body = ctx.createRadialGradient(x - R * 0.32, y - R * 0.34, 1, x, y, R);
    body.addColorStop(0, rgba(color, 0.98));
    body.addColorStop(0.7, rgba(color, 0.9));
    body.addColorStop(1, dark ? rgba(INK, 0.96) : rgba(PURPLE_DK, 0.94));
    ctx.globalAlpha = ph === 'offline' ? 0.6 : 1;
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(x, y, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = this.curFade;

    // aro fino na cor da conta
    ctx.strokeStyle = rgba(color, 0.9);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, R, 0, Math.PI * 2);
    ctx.stroke();
    // brilho especular superior (dá volume ao orbe)
    const spec = ctx.createLinearGradient(x, y - R, x, y);
    spec.addColorStop(0, rgba('#ffffff', 0.22));
    spec.addColorStop(1, rgba('#ffffff', 0));
    ctx.fillStyle = spec;
    ctx.beginPath();
    ctx.arc(x, y, R * 0.98, Math.PI, Math.PI * 2);
    ctx.fill();

    // LOGO do Frinus (branca + ∞ lavanda) legível dentro do orbe
    if (this.logoReady && this.logo) {
      const lw = R * 1.62;
      const lh = (lw * this.logo.height) / this.logo.width;
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, R * 0.9, 0, Math.PI * 2);
      ctx.clip();
      ctx.globalAlpha = ph === 'offline' ? 0.55 : 1;
      ctx.drawImage(this.logo, x - lw / 2, y - lh / 2, lw, lh);
      ctx.restore();
    }

    // anéis de estado (discretos)
    if (ph === 'done') {
      const fp = still ? 0.6 : 0.5 + 0.5 * Math.sin(now / 420);
      ctx.strokeStyle = rgba(GREEN, 0.45 + fp * 0.4);
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, R + 6 + fp * 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (ph === 'wait') {
      const blink = still ? 0.7 : 0.4 + 0.6 * Math.abs(Math.sin(now / 620));
      ctx.strokeStyle = rgba(AMBER, blink);
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, R + 8, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (selected || hovered) {
      ctx.strokeStyle = rgba(selected ? MIST : LAVENDER, selected ? 0.95 : 0.6);
      ctx.lineWidth = selected ? 3.5 : 2.5;
      ctx.beginPath();
      ctx.arc(x, y, R + (selected ? 6 : 4), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawNeuron(ctx: CanvasRenderingContext2D, sim: Sim, ch: Character, now: number, sel: { agent: string | null; hover: string | null }, still: boolean): void {
    const color = sim.accounts.get(ch.info.account)?.color ?? PURPLE;
    const ph = phaseOf(ch);
    const selected = sel.agent === ch.id;
    const hovered = sel.hover === ch.id;
    const pulse = still ? 0.5 : 0.5 + 0.5 * Math.sin(now / (ph === 'work' ? 560 : 1900) + ch.y);
    const R = NEURON_R * (1 + 0.1 * pulse);
    const x = ch.x;
    const y = ch.y;
    const parent = ch.info.parentId ? sim.chars.get(ch.info.parentId) : undefined;
    // o axônio vai até a soma do Frinus; os dendritos se abrem para o lado oposto
    const away = parent ? Math.atan2(y - parent.y, x - parent.x) : -Math.PI / 2;
    const seed = (ch.id.charCodeAt(0) || 7) * 0.37 + ch.id.length;
    const alpha = (ph === 'offline' ? 0.45 : 1) * this.curFade;

    ctx.save();
    const glow = ctx.createRadialGradient(x, y, R * 0.3, x, y, R * 3.2);
    glow.addColorStop(0, rgba(color, ph === 'offline' ? 0.16 : ph === 'work' ? 0.5 : 0.4));
    glow.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, R * 3.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = alpha;
    this.drawNeuronDendrites(ctx, x, y, R, away, seed, color, now, ph, still);

    // corpo celular (soma piramidal, contorno levemente irregular)
    const body = ctx.createRadialGradient(x - R * 0.3, y - R * 0.3, 1, x, y, R * 1.1);
    body.addColorStop(0, rgba('#ffffff', 0.55));
    body.addColorStop(0.35, rgba(color, 0.95));
    body.addColorStop(1, rgba(PURPLE_DK, 0.95));
    ctx.fillStyle = body;
    ctx.beginPath();
    const steps = 28;
    for (let k = 0; k <= steps; k++) {
      const t = (k / steps) * Math.PI * 2;
      const lobes = 0.16 * Math.cos(3 * (t - away)) + 0.06 * Math.sin(5 * t + seed);
      const rr = R * (1 + lobes + (still ? 0 : 0.03 * Math.sin(now / 700 + t * 2)));
      const px = x + Math.cos(t) * rr;
      const py = y + Math.sin(t) * rr;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = rgba(color, 0.95);
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // núcleo + nucléolo
    ctx.fillStyle = rgba(INK, 0.5);
    ctx.beginPath();
    ctx.ellipse(x, y, R * 0.42, R * 0.36, away, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = rgba('#fff6ff', 0.9);
    ctx.beginPath();
    ctx.arc(x + R * 0.08, y - R * 0.06, R * 0.14, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;

    if (ph === 'wait') {
      const blink = still ? 0.7 : 0.4 + 0.6 * Math.abs(Math.sin(now / 620));
      ctx.strokeStyle = rgba(AMBER, blink);
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, R + 7, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (ph === 'done') {
      const fp = still ? 0.6 : 0.5 + 0.5 * Math.sin(now / 420);
      ctx.strokeStyle = rgba(GREEN, 0.45 + fp * 0.4);
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, R + 6 + fp * 2, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (selected || hovered) {
      ctx.strokeStyle = rgba(selected ? MIST : LAVENDER, selected ? 0.95 : 0.6);
      ctx.lineWidth = selected ? 3 : 2;
      ctx.beginPath();
      ctx.arc(x, y, R + 5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Árvore dendrítica: troncos que se bifurcam (2 níveis) e terminam em botões; ondulam ao trabalhar. */
  private drawNeuronDendrites(ctx: CanvasRenderingContext2D, x: number, y: number, R: number, away: number, seed: number, color: string, now: number, ph: 'work' | 'wait' | 'done' | 'idle' | 'offline', still: boolean): void {
    const sway = still ? 0 : ph === 'work' ? 0.12 : 0.05;
    const trunks = 5;
    ctx.lineCap = 'round';
    const branch = (x0: number, y0: number, ang: number, len: number, w: number, depth: number, k: number): void => {
      const wob = still ? 0 : Math.sin(now / (ph === 'work' ? 260 : 900) + seed + k * 1.9) * sway;
      const a = ang + wob;
      const x1 = x0 + Math.cos(a) * len;
      const y1 = y0 + Math.sin(a) * len;
      const cx = x0 + Math.cos(a + 0.25) * len * 0.55;
      const cy = y0 + Math.sin(a + 0.25) * len * 0.55;
      ctx.strokeStyle = rgba(color, 0.75 - depth * 0.18);
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(cx, cy, x1, y1);
      ctx.stroke();
      if (depth < 2) {
        const spread = 0.42 + 0.1 * Math.sin(seed + k);
        branch(x1, y1, a - spread, len * 0.62, w * 0.62, depth + 1, k * 2 + 1);
        branch(x1, y1, a + spread, len * 0.55, w * 0.62, depth + 1, k * 2 + 2);
      } else {
        ctx.fillStyle = rgba(color, 0.8);
        ctx.beginPath();
        ctx.arc(x1, y1, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    for (let i = 0; i < trunks; i++) {
      // os troncos se abrem no lado OPOSTO ao axônio (que vai para a soma) — leque de ~250°
      const a = away + ((i / (trunks - 1)) - 0.5) * 4.4 + 0.15 * Math.sin(seed * (i + 1));
      const len = R * (1.05 + 0.35 * ((i * 7 + Math.round(seed)) % 3) / 2);
      branch(x + Math.cos(a) * R * 0.85, y + Math.sin(a) * R * 0.85, a, len, 3.2, 0, i);
    }
  }

  private drawDendrites(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, R: number, now: number, ph: 'work' | 'wait' | 'done' | 'idle' | 'offline', still: boolean): void {
    const n = R > 18 ? 5 : 3;
    const vibrate = !still && ph === 'work' ? Math.sin(now / 90 + x) * 0.16 : 0;
    ctx.strokeStyle = rgba(color, ph === 'offline' ? 0.12 : 0.22);
    ctx.lineWidth = 1.3;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + y * 0.01 + vibrate;
      const len = R * (1.4 + (i % 2) * 0.4);
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * R, y + Math.sin(a) * R);
      ctx.quadraticCurveTo(x + Math.cos(a + 0.3) * len * 0.55, y + Math.sin(a + 0.3) * len * 0.55, x + Math.cos(a) * len, y + Math.sin(a) * len);
      ctx.stroke();
    }
  }

  private markHead(ch: Character, heads: Map<string, HeadInfo>): void {
    let h = heads.get(ch.id);
    if (!h) heads.set(ch.id, (h = { x: 0, y: 0, feetY: 0, visible: false, bx: 0, by: 0, bw: 0, bh: 0, depth: 0 }));
    const R = (ch.info.kind === 'sub' ? NEURON_R + 6 : SOMA_R + 6) + 4;
    h.x = ch.x;
    h.y = ch.y - R;
    h.feetY = ch.y + R;
    h.visible = true;
    h.bx = ch.x - R;
    h.by = ch.y - R;
    h.bw = R * 2;
    h.bh = R * 2;
    h.depth = ch.y;
  }
}
