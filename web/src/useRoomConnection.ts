import { useCallback, useEffect, useRef, useState } from 'react';

type Status = 'idle' | 'connecting' | 'connected' | 'reconnecting';
export function useRoomConnection<TServer, TClient>(roomId: string | null, onMessage: (message: TServer) => void) {
  const [status, setStatus] = useState<Status>('idle');
  const socket = useRef<WebSocket | null>(null);
  const handler = useRef(onMessage);
  useEffect(() => { handler.current = onMessage; }, [onMessage]);
  useEffect(() => {
    if (!roomId) { setStatus('idle'); return; }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    let connectedOnce = false;
    const storageKey = `checkers-seat:${roomId}`;
    let seatToken: string | null = null;
    try { seatToken = sessionStorage.getItem(storageKey); } catch {}
    const connect = () => {
      if (stopped) return;
      setStatus(connectedOnce ? 'reconnecting' : 'connecting');
      const ws = new WebSocket(`${window.location.origin.replace(/^http/, 'ws')}/api/rooms/${encodeURIComponent(roomId)}/ws`);
      socket.current = ws;
      ws.addEventListener('open', () => { if (!stopped) { connectedOnce = true; delay = 1000; ws.send(JSON.stringify({ type: 'join', ...(seatToken ? { seatToken } : {}) })); } });
      ws.addEventListener('message', event => { if (!stopped) { try { const message = JSON.parse(event.data) as TServer & { type?: string; seatToken?: string; yourRole?: string }; if (message.type === 'state' && typeof message.seatToken === 'string' && (message.yourRole === 'black' || message.yourRole === 'red')) { seatToken = message.seatToken; try { sessionStorage.setItem(storageKey, seatToken); } catch {} } handler.current(message); setStatus('connected'); } catch { /* Ignore invalid messages. */ } } });
      ws.addEventListener('close', event => {
        if (stopped) return;
        socket.current = null;
        if (event.code === 4001) { stopped = true; setStatus('idle'); return; }
        setStatus('reconnecting');
        timer = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 30000);
      });
    };
    connect();
    return () => { stopped = true; clearTimeout(timer); socket.current?.close(1000); socket.current = null; };
  }, [roomId]);
  const send = useCallback((message: TClient) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(message));
  }, []);
  return { status, send };
}
