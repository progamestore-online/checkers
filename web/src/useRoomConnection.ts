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
    const connect = () => {
      if (stopped) return;
      setStatus(connectedOnce ? 'reconnecting' : 'connecting');
      const ws = new WebSocket(`${window.location.origin.replace(/^http/, 'ws')}/api/rooms/${encodeURIComponent(roomId)}/ws`);
      socket.current = ws;
      ws.addEventListener('open', () => { if (!stopped) { connectedOnce = true; delay = 1000; } });
      ws.addEventListener('message', event => { if (!stopped) { try { handler.current(JSON.parse(event.data) as TServer); setStatus('connected'); } catch { /* Ignore invalid messages. */ } } });
      ws.addEventListener('close', () => {
        if (stopped) return;
        socket.current = null;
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
