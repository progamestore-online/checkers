import { afterEach, expect, it, vi } from 'vitest';
vi.mock('cloudflare:workers', () => ({ DurableObject: class { ctx: unknown; constructor(ctx: unknown) { this.ctx = ctx; } } }));
import { GameDO } from '../../src/worker';

class Socket extends EventTarget {
  peer!: Socket; messages: any[] = []; closed?: number;
  accept() {} send(data: string) { this.peer.messages.push(JSON.parse(data)); }
  message(data: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })); }
  close(code = 1000) { this.closed = code; this.dispatchEvent(new Event('close')); }
}
const pairs: Pair[] = [];
class Pair { 0 = new Socket(); 1 = new Socket(); *[Symbol.iterator]() { yield this[0]; yield this[1]; } constructor() { this[0].peer = this[1]; this[1].peer = this[0]; pairs.push(this); } }
function setup() {
  const values = new Map<string, unknown>();
  const storage = { get: vi.fn(async (key: string) => values.get(key)), put: vi.fn(async (key: string, value: unknown) => { values.set(key, structuredClone(value)); }) };
  const ctx = { storage, blockConcurrencyWhile: (fn: () => Promise<void>) => fn() };
  return { game: new GameDO(ctx as never, {} as never), ctx, values };
}
async function connect(game: GameDO, token?: string) {
  await game.fetch(new Request('https://example.com', { headers: { Upgrade: 'websocket' } }));
  const pair = pairs.at(-1)!;
  pair[1].message({ type: 'join', ...(token ? { seatToken: token } : {}) });
  await vi.waitFor(() => expect(pair[0].messages.some(m => m.type === 'state')).toBe(true));
  return { client: pair[0], server: pair[1], state: pair[0].messages.find(m => m.type === 'state')! };
}
const NativeResponse = globalThis.Response;
vi.stubGlobal('WebSocketPair', Pair);
vi.stubGlobal('Response', class extends NativeResponse { constructor(body: BodyInit | null, init: ResponseInit) { super(body, { ...init, status: init.status === 101 ? 200 : init.status }); } });
afterEach(() => { pairs.length = 0; vi.restoreAllMocks(); });

it('reserves and reclaims seats, including takeover of a live socket', async () => {
  const { game, values } = setup();
  const black = await connect(game); const red = await connect(game);
  expect(black.state.yourRole).toBe('black'); expect(red.state.yourRole).toBe('red');
  expect(black.state.seatToken).toMatch(/^[0-9a-f]{64}$/);
  const takeover = await connect(game, black.state.seatToken);
  expect(takeover.state.yourRole).toBe('black'); expect(black.server.closed).toBe(4001);
  takeover.server.close();
  expect((await connect(game)).state.yourRole).toBe('spectator');
  expect((await connect(game, black.state.seatToken)).state.yourRole).toBe('black');
  expect(JSON.stringify([...values])).not.toContain(black.state.seatToken);
  expect(JSON.stringify(red.client.messages)).not.toContain(black.state.seatToken);
});

it('sends moves, results and new games to spectators without allowing them to move', async () => {
  const { game } = setup();
  const black = await connect(game); await connect(game); const spectator = await connect(game);
  expect(spectator.state.yourRole).toBe('spectator');
  spectator.server.message({ type: 'move', from: 8, to: 12 });
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(game.board[8]).toBe('b');
  black.server.message({ type: 'move', from: 8, to: 12 });
  await vi.waitFor(() => expect(spectator.client.messages.some(m => m.type === 'move' && m.from === 8)).toBe(true));
  black.server.message({ type: 'resign' });
  await vi.waitFor(() => expect(spectator.client.messages.some(m => m.gameOver?.reason === 'resigned')).toBe(true));
  black.server.message({ type: 'new_game' });
  await vi.waitFor(() => expect(spectator.client.messages.filter(m => m.type === 'state').length).toBe(2));
});
it('restores the board, turn and result after a room restart', async () => {
  const first = setup(); const black = await connect(first.game); await connect(first.game);
  black.server.message({ type: 'move', from: 8, to: 12 });
  await vi.waitFor(() => expect(first.game.turn).toBe('r'));
  black.server.message({ type: 'resign' });
  await vi.waitFor(() => expect(first.game.gameOver?.reason).toBe('resigned'));
  const restored = new GameDO(first.ctx as never, {} as never);
  const visitor = await connect(restored);
  expect(visitor.state.board[12]).toBe('b'); expect(visitor.state.board[8]).toBeNull();
  expect(visitor.state.turn).toBe('r'); expect(visitor.state.gameOver.reason).toBe('resigned');
});
it('requires the same piece to continue a multi-jump after restart', async () => {
  const first = setup(); const black = await connect(first.game); await connect(first.game);
  first.game.board = Array(32).fill(null); first.game.board[9] = 'b'; first.game.board[8] = 'b';
  first.game.board[14] = 'r'; first.game.board[23] = 'r'; first.game.board[13] = 'r';
  black.server.message({ type: 'move', from: 9, to: 18 });
  await vi.waitFor(() => expect(black.client.messages.some(m => m.mustContinue === 18)).toBe(true));
  const restored = new GameDO(first.ctx as never, {} as never);
  const resumed = await connect(restored, black.state.seatToken);
  expect(resumed.state.mustContinue).toBe(18);
  resumed.server.message({ type: 'move', from: 8, to: 17 });
  await vi.waitFor(() => expect(resumed.client.messages.some(m => m.message === 'Illegal move')).toBe(true));
  expect(restored.board[8]).toBe('b');
  resumed.server.message({ type: 'move', from: 18, to: 27 });
  await vi.waitFor(() => expect(restored.board[27]).toBe('b'));
});

it('does not announce a live seat takeover as an opponent joining', async () => {
  const { game } = setup();
  const black = await connect(game); const red = await connect(game);
  red.client.messages.length = 0;
  await connect(game, black.state.seatToken);
  expect(red.client.messages.filter(m => m.type === 'opponent_joined')).toHaveLength(0);
});

it('ends a turn when a capture crowns a man despite a king jump being available', async () => {
  const { game } = setup(); const black = await connect(game); await connect(game);
  game.board = Array(32).fill(null); game.board[21] = 'b'; game.board[25] = 'r'; game.board[26] = 'r'; game.board[0] = 'r';
  black.server.message({ type: 'move', from: 21, to: 30 });
  await vi.waitFor(() => expect(black.client.messages.some(m => m.type === 'move')).toBe(true));
  const move = black.client.messages.find(m => m.type === 'move');
  expect(move.board[30]).toBe('B'); expect(move.turn).toBe('r');
  expect(move.mustContinue ?? null).toBeNull(); expect(game.mustContinue).toBeNull();
});
