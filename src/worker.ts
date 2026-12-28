import { DurableObject } from 'cloudflare:workers';

const ID_RE = /^[a-z0-9]{6,12}$/;

function randomId(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}

// --- Checkers Engine ---
// 8x8 board, 32 playable dark squares.
// Pieces: 'r'=red, 'R'=red king, 'b'=black, 'B'=black king, null=empty.
// Black starts top (rows 0-2), red starts bottom (rows 5-7). Black moves first.

type Piece = 'r' | 'R' | 'b' | 'B' | null;
type Board = Piece[];
type Color = 'r' | 'b';

function initialBoard(): Board {
  const board: Board = new Array(32).fill(null);
  for (let i = 0; i < 12; i++) board[i] = 'b';
  for (let i = 20; i < 32; i++) board[i] = 'r';
  return board;
}

function getRow(sq: number): number { return Math.floor(sq / 4); }
function getCol(sq: number): number {
  const row = getRow(sq);
  return (sq % 4) * 2 + (row % 2 === 0 ? 1 : 0);
}
function sqFromRowCol(row: number, col: number): number | null {
  if (row < 0 || row > 7 || col < 0 || col > 7) return null;
  if ((row + col) % 2 === 0) return null;
  return row * 4 + Math.floor(col / 2);
}

function pieceColor(p: Piece): Color | null {
  if (!p) return null;
  return p.toLowerCase() === 'r' ? 'r' : 'b';
}
function isKing(p: Piece): boolean { return p === 'R' || p === 'B'; }

interface Move { from: number; to: number; captures: number[]; }

function getMoves(board: Board, sq: number): Move[] {
  const piece = board[sq];
  if (!piece) return [];
  const color = pieceColor(piece)!;
  const king = isKing(piece);
  const row = getRow(sq);
  const col = getCol(sq);

  const dirs: [number, number][] = [];
  if (color === 'b' || king) dirs.push([1, -1], [1, 1]);
  if (color === 'r' || king) dirs.push([-1, -1], [-1, 1]);

  const moves: Move[] = [];
  for (const [dr, dc] of dirs) {
    const nr = row + dr;
    const nc = col + dc;
    const target = sqFromRowCol(nr, nc);
    if (target === null) continue;
    if (!board[target]) {
      moves.push({ from: sq, to: target, captures: [] });
    } else if (pieceColor(board[target]) !== color) {
      const jr = nr + dr;
      const jc = nc + dc;
      const jumpTarget = sqFromRowCol(jr, jc);
      if (jumpTarget !== null && !board[jumpTarget]) {
        moves.push({ from: sq, to: jumpTarget, captures: [target] });
      }
    }
  }
  return moves;
}

function getAllMoves(board: Board, color: Color): Move[] {
  const allMoves: Move[] = [];
  for (let sq = 0; sq < 32; sq++) {
    if (pieceColor(board[sq]) !== color) continue;
    allMoves.push(...getMoves(board, sq));
  }
  const jumps = allMoves.filter(m => m.captures.length > 0);
  return jumps.length > 0 ? jumps : allMoves;
}

function applyMove(board: Board, move: Move): Board {
  const b = [...board];
  b[move.to] = b[move.from];
  b[move.from] = null;
  for (const c of move.captures) b[c] = null;
  if (b[move.to] === 'b' && getRow(move.to) === 7) b[move.to] = 'B';
  if (b[move.to] === 'r' && getRow(move.to) === 0) b[move.to] = 'R';
  return b;
}

function checkGameOver(board: Board, turn: Color): { reason: string; winner: string | null } | null {
  if (getAllMoves(board, turn).length === 0) {
    return { reason: 'no moves', winner: turn === 'r' ? 'b' : 'r' };
  }
  return null;
}

// --- Durable Object ---

type PlayerRole = 'red' | 'black' | 'spectator';

interface Player { ws: WebSocket; role: PlayerRole; }

export class GameDO extends DurableObject {
  players: Player[] = [];
  spectators = new Set<WebSocket>();
  board: Board = initialBoard();
  turn: Color = 'b';
  gameOver: { reason: string; winner: string | null } | null = null;
  mustContinue: number | null = null;

  seats: Partial<Record<'black' | 'red', { hash: string; disconnectedAt: number | null }>> = {};
  ready: Promise<void>;
  joinQueue: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<{ board: Board; turn: Color; gameOver: { reason: string; winner: string | null } | null; mustContinue?: number | null }>('game');
      if (saved) { this.board = saved.board; this.turn = saved.turn; this.gameOver = saved.gameOver; this.mustContinue = saved.mustContinue ?? null; }
      this.seats = await ctx.storage.get('seats') ?? {};
      for (const seat of Object.values(this.seats)) if (seat && seat.disconnectedAt === null) seat.disconnectedAt = Date.now();
      await ctx.storage.put('seats', this.seats);
    });
  }

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected websocket', { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = pair;
    server.accept();

    let joined = false;
    let closed = false;
    const join = (token?: string) => {
      if (joined || closed) return;
      joined = true;
      clearTimeout(legacyTimer);
      this.joinQueue = this.joinQueue.then(async () => {
        await this.ready;
        if (!closed) await this.join(server, token, () => closed);
      }).catch(() => { try { server.close(1011, 'Unable to join'); } catch {} });
    };
    const legacyTimer = setTimeout(() => join(), 500);
    server.addEventListener('message', (e) => {
      if (!joined) {
        try {
          const msg = JSON.parse(e.data as string);
          if (msg.type === 'join') { join(typeof msg.seatToken === 'string' ? msg.seatToken : undefined); return; }
        } catch {}
        join();
      }
      this.joinQueue = this.joinQueue.then(() => this.onMessage(server, e.data as string)).catch(() => { try { server.close(1011, 'Unable to process message'); } catch {} });
    });
    const close = () => { closed = true; clearTimeout(legacyTimer); this.onClose(server); };
    server.addEventListener('close', close);
    server.addEventListener('error', close);
    return new Response(null, { status: 101, webSocket: client });
  }

  async join(ws: WebSocket, token: string | undefined, isClosed: () => boolean): Promise<void> {
    const roles = ['black', 'red'] as const;
    const hash = token && /^[0-9a-f]{64}$/.test(token) ? await this.hashToken(token) : null;
    if (isClosed()) return;
    const returning = roles.find(role => hash && this.seats[role]?.hash === hash);
    const role: PlayerRole = returning ?? roles.find(role => !this.players.some(p => p.role === role) &&
      (!this.seats[role] || (this.seats[role]!.disconnectedAt !== null && Date.now() - this.seats[role]!.disconnectedAt! >= 60000))) ?? 'spectator';
    let seatToken: string | undefined;
    if (role !== 'spectator') {
      seatToken = returning ? token : Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
      const tokenHash = await this.hashToken(seatToken!);
      if (isClosed()) return;
      const old = this.players.find(p => p.role === role);
      if (old) { this.players = this.players.filter(p => p !== old); try { old.ws.close(4001, 'Seat taken over'); } catch {} }
      this.seats[role] = { hash: tokenHash, disconnectedAt: null };
      await this.ctx.storage.put('seats', this.seats);
      if (isClosed()) { this.seats[role]!.disconnectedAt = Date.now(); await this.ctx.storage.put('seats', this.seats); return; }
      this.players.push({ ws, role });
      if (!old) this.broadcast({ type: 'opponent_joined' }, ws);
    }
    if (role === 'spectator') this.spectators.add(ws);
    this.send(ws, { type: 'state', board: this.board, turn: this.turn, yourRole: role,
      opponentConnected: this.players.length === 2, gameOver: this.gameOver, mustContinue: this.mustContinue, ...(seatToken ? { seatToken } : {}) });
  }

  async hashToken(token: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  }

  async persist(): Promise<void> {
    await this.ctx.storage.put('game', { board: this.board, turn: this.turn, gameOver: this.gameOver, mustContinue: this.mustContinue });
  }

  async onMessage(ws: WebSocket, data: string): Promise<void> {
    let msg: { type: string; from?: number; to?: number };
    try { msg = JSON.parse(data); } catch { return; }

    const player = this.players.find(p => p.ws === ws);
    if (!player || player.role === 'spectator') return;
    const playerColor: Color = player.role === 'red' ? 'r' : 'b';

    if (msg.type === 'move' && typeof msg.from === 'number' && typeof msg.to === 'number') {
      if (this.gameOver) return this.send(ws, { type: 'error', message: 'Game is over' });
      if (this.turn !== playerColor) return this.send(ws, { type: 'error', message: 'Not your turn' });

      const legal = this.mustContinue === null ? getAllMoves(this.board, playerColor) : getMoves(this.board, this.mustContinue).filter(m => m.captures.length > 0);
      const move = legal.find(m => m.from === msg.from && m.to === msg.to);
      if (!move) return this.send(ws, { type: 'error', message: 'Illegal move' });

      const wasKing = isKing(this.board[move.from]);
      this.board = applyMove(this.board, move);
      const crowned = !wasKing && isKing(this.board[move.to]);

      // Multi-jump: if this was a capture, check for continuation jumps from landing square
      if (move.captures.length > 0 && !crowned) {
        const continuations = getMoves(this.board, move.to).filter(m => m.captures.length > 0);
        if (continuations.length > 0) {
          this.mustContinue = move.to;
          await this.persist();
          this.broadcast({
            type: 'move', from: move.from, to: move.to, captures: move.captures,
            board: this.board, turn: this.turn, gameOver: null, mustContinue: move.to,
          });
          return;
        }
      }

      this.mustContinue = null;
      this.turn = this.turn === 'r' ? 'b' : 'r';
      this.gameOver = checkGameOver(this.board, this.turn);
      await this.persist();
      this.broadcast({
        type: 'move', from: move.from, to: move.to, captures: move.captures,
        board: this.board, turn: this.turn, gameOver: this.gameOver,
      });
      return;
    }

    if (msg.type === 'resign') {
      if (this.gameOver) return;
      this.mustContinue = null;
      this.gameOver = { reason: 'resigned', winner: playerColor === 'r' ? 'b' : 'r' };
      await this.persist();
      this.broadcast({ type: 'move', board: this.board, turn: this.turn, gameOver: this.gameOver });
      return;
    }

    if (msg.type === 'new_game') {
      this.board = initialBoard();
      this.turn = 'b';
      this.gameOver = null;
      this.mustContinue = null;
      await this.persist();
      for (const p of [...this.players, ...Array.from(this.spectators, ws => ({ ws, role: 'spectator' as const }))]) {
        this.send(p.ws, {
          type: 'state', board: this.board, turn: this.turn,
          yourRole: p.role, opponentConnected: this.players.length === 2, gameOver: null,
        });
      }
    }
  }

  onClose(ws: WebSocket): void {
    if (this.spectators.delete(ws)) return;
    const player = this.players.find(p => p.ws === ws);
    if (!player || player.role === 'spectator') return;
    this.players = this.players.filter(p => p.ws !== ws);
    const seat = this.seats[player.role];
    if (seat) { seat.disconnectedAt = Date.now(); void this.ctx.storage.put('seats', this.seats); }
    this.broadcast({ type: 'opponent_left' });
  }

  send(ws: WebSocket, msg: Record<string, unknown>): void {
    try { ws.send(JSON.stringify(msg)); } catch {}
  }

  broadcast(msg: Record<string, unknown>, except?: WebSocket): void {
    for (const p of this.players) {
      if (p.ws !== except) this.send(p.ws, msg);
    }
    for (const ws of this.spectators) if (ws !== except) this.send(ws, msg);
  }
}

// --- Worker ---
interface Env {
  GAME: DurableObjectNamespace;
  ASSETS: Fetcher;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);

    // Preserve the existing API's CORS behavior.
    const corsHeaders: Record<string, string> = {
      'Access-Control-Allow-Origin': req.headers.get('Origin') || '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
    if (req.method === 'OPTIONS' && (url.pathname === '/api/rooms/new' || /^\/api\/rooms\/[a-z0-9-]+\/ws$/.test(url.pathname))) return new Response(null, { status: 204, headers: corsHeaders });

    if (url.pathname === '/api/rooms/new') {
      if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      return Response.json({ roomId: randomId() }, { headers: corsHeaders });
    }

    const wsMatch = url.pathname.match(/^\/api\/rooms\/([a-z0-9-]+)\/ws$/);
    if (wsMatch) {
      const id = wsMatch[1];
      if (!ID_RE.test(id)) return new Response('Invalid room id', { status: 400 });
      const doId = env.GAME.idFromName(id);
      const obj = env.GAME.get(doId);
      return obj.fetch(req);
    }

    return new Response('Not found', { status: 404 });
  },
};
