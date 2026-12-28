// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from './App';

vi.mock('@progamestore/games', () => ({
  GameShell: ({ topbar, children }: { topbar: React.ReactNode; children: React.ReactNode }) => <>{topbar}{children}</>,
  GameTopbar: () => <header>Checkers</header>, GameAuth: () => null,
  GameButton: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => <button onClick={onClick}>{children}</button>,
  useRooms: () => ({ create: async () => 'abc123' }),
}));
class Socket extends EventTarget {
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = 0;
  constructor(public url: string) { super(); Socket.instances.push(this); }
  send = vi.fn(); close = vi.fn();
  open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
  drop() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  message(data: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })); }
}
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); Socket.instances = []; history.replaceState(null, '', '/'); });
it('waits for the first state, displays pieces and invite, and reconnects after a drop', () => {
  vi.useFakeTimers(); vi.stubGlobal('WebSocket', Socket); history.replaceState(null, '', '/?room=abc123');
  render(<App />);
  expect(screen.getByText('Connecting...')).toBeTruthy();
  expect(screen.queryByLabelText('Checkers board')).toBeNull();
  act(() => Socket.instances[0].open());
  expect(screen.getByText('Connecting...')).toBeTruthy();
  act(() => Socket.instances[0].message({ type:'state', board:[...Array(12).fill('b'), ...Array(8).fill(null), ...Array(12).fill('r')], turn:'b', yourRole:'black', opponentConnected:false, gameOver:null }));
  expect(screen.getByText('Waiting for opponent...')).toBeTruthy();
  expect(screen.getByText('Copy invite link')).toBeTruthy();
  expect(screen.getAllByLabelText(/Square \d+, (black|red)/)).toHaveLength(24);
  act(() => Socket.instances[0].drop());
  expect(screen.getByText('Reconnecting...')).toBeTruthy();
  act(() => vi.advanceTimersByTime(1000));
  expect(Socket.instances).toHaveLength(2);
  act(() => Socket.instances[1].open());
  act(() => Socket.instances[1].drop());
  cleanup(); act(() => vi.advanceTimersByTime(30000));
  expect(Socket.instances).toHaveLength(2);
});

it('lets a replaced tab take its seat back without automatically reconnecting', () => {
  vi.useFakeTimers(); vi.stubGlobal('WebSocket', Socket); history.replaceState(null, '', '/?room=abc123');
  render(<App />);
  act(() => Socket.instances[0].open());
  act(() => Socket.instances[0].message({ type: 'state', board: Array(32).fill(null), turn: 'b', yourRole: 'black', opponentConnected: true, gameOver: null, seatToken: 'token' }));
  act(() => Socket.instances[0].dispatchEvent(new CloseEvent('close', { code: 4001 })));
  expect(screen.getByText('This game is open in another tab')).toBeTruthy();
  act(() => vi.advanceTimersByTime(30000));
  expect(Socket.instances).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: /take.*back/i }));
  expect(Socket.instances).toHaveLength(2);
  act(() => Socket.instances[1].open());
  expect(JSON.parse(Socket.instances[1].send.mock.calls[0][0])).toEqual({ type: 'join', seatToken: 'token' });
});

it('shows the crowned piece and opponent turn after the server ends the turn', () => {
  vi.stubGlobal('WebSocket', Socket); history.replaceState(null, '', '/?room=abc123');
  render(<App />); act(() => Socket.instances[0].open());
  const board = Array(32).fill(null); board[21] = 'b'; board[25] = 'r'; board[26] = 'r'; board[0] = 'r';
  act(() => Socket.instances[0].message({ type: 'state', board, turn: 'b', yourRole: 'black', opponentConnected: true, gameOver: null }));
  const crowned = [...board]; crowned[21] = null; crowned[25] = null; crowned[30] = 'B';
  act(() => Socket.instances[0].message({ type: 'move', from: 21, to: 30, captures: [25], board: crowned, turn: 'r', gameOver: null }));
  expect(screen.getByLabelText('Square 31, black king')).toBeTruthy();
  expect(screen.getByText("Opponent's turn")).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Square 31, black king'));
  fireEvent.click(screen.getByLabelText('Square 24, empty'));
  expect(Socket.instances[0].send).toHaveBeenCalledTimes(1);
});
