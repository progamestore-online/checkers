// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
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
