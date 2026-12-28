import { useState, useCallback } from 'react';
import { useRoomConnection } from './useRoomConnection';
import { GameShell, GameTopbar, GameAuth, GameButton, useRooms } from '@progamestore/games';

type Piece = 'r' | 'R' | 'b' | 'B' | null;
type Board = Piece[];

type ServerMsg =
  | { type: 'state'; board: Board; turn: string; yourRole: string; opponentConnected: boolean; mustContinue?: number | null; gameOver: { reason: string; winner: string | null } | null }
  | { type: 'move'; from: number; to: number; captures: number[]; board: Board; turn: string; gameOver: { reason: string; winner: string | null } | null; mustContinue?: number }
  | { type: 'opponent_joined' }
  | { type: 'opponent_left' }
  | { type: 'new_game' }
  | { type: 'error'; message: string };

type ClientMsg =
  | { type: 'move'; from: number; to: number }
  | { type: 'resign' }
  | { type: 'new_game' };

function sqFromRowCol(row: number, col: number): number | null {
  if (row < 0 || row > 7 || col < 0 || col > 7) return null;
  if ((row + col) % 2 === 0) return null;
  return row * 4 + Math.floor(col / 2);
}

export default function App() {
  const [roomId, setRoomId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('room'));
  const [receivedState, setReceivedState] = useState(false);
  const [copied, setCopied] = useState(false);
  const [myRole, setMyRole] = useState('');
  const [board, setBoard] = useState<Board>(new Array(32).fill(null));
  const [turn, setTurn] = useState('b');
  const [opponentConnected, setOpponentConnected] = useState(false);
  const [gameOver, setGameOver] = useState<{ reason: string; winner: string | null } | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [mustContinue, setMustContinue] = useState<number | null>(null);
  const [error, setError] = useState('');

  const room = useRooms<ServerMsg, ClientMsg>({ gameId: 'checkers', roomId: null });
  const connection = useRoomConnection<ServerMsg, ClientMsg>(roomId, (msg) => {
      if (msg.type === 'state') {
        setReceivedState(true);
        setBoard(msg.board);
        setTurn(msg.turn);
        setMyRole(msg.yourRole);
        setOpponentConnected(msg.opponentConnected);
        setGameOver(msg.gameOver);
        setMustContinue(msg.mustContinue ?? null);
        setSelected(null);
      }
      if (msg.type === 'move') {
        setBoard(msg.board);
        setTurn(msg.turn);
        setGameOver(msg.gameOver);
        setMustContinue(msg.mustContinue ?? null);
        setSelected(null);
      }
      if (msg.type === 'opponent_joined') setOpponentConnected(true);
      if (msg.type === 'opponent_left') setOpponentConnected(false);
      if (msg.type === 'error') { setError(msg.message); setTimeout(() => setError(''), 2000); }
  });

  const myColor = myRole === 'red' ? 'r' : myRole === 'black' ? 'b' : null;
  const isMyTurn = connection.status === 'connected' && receivedState && opponentConnected && myColor === turn && !gameOver;

  const handleSquareClick = useCallback((sq: number) => {
    if (!isMyTurn) return;

    const piece = board[sq];
    const pieceIsOurs = piece && piece.toLowerCase() === myColor;

    if (mustContinue !== null) {
      // Must continue jumping from mustContinue square
      if (sq === mustContinue) { setSelected(sq); return; }
      if (selected === mustContinue) {
        connection.send({ type: 'move', from: mustContinue, to: sq });
        return;
      }
      setSelected(mustContinue);
      return;
    }

    if (selected === null) {
      if (pieceIsOurs) setSelected(sq);
      return;
    }

    if (sq === selected) { setSelected(null); return; }
    if (pieceIsOurs) { setSelected(sq); return; }

    // Try to move
    connection.send({ type: 'move', from: selected, to: sq });
  }, [isMyTurn, board, myColor, selected, mustContinue, connection]);

  if (!roomId) {
    return (
      <GameShell topbar={<GameTopbar title="Checkers" actions={<GameAuth />} />}>
        <Lobby
          onCreate={async () => { const id = await room.create(); setRoomId(id); }}
          onJoin={setRoomId}
        />
      </GameShell>
    );
  }

  const statusText = gameOver
    ? gameOver.winner === myColor ? 'You win!' : gameOver.winner ? 'You lose' : 'Draw'
    : !opponentConnected ? 'Waiting for opponent...'
    : isMyTurn ? 'Your turn' : "Opponent's turn";

  return (
    <GameShell topbar={<GameTopbar title="Checkers" actions={<GameAuth />} />}>
      <main className="game">
        <div className="status" role="status">
          <strong>{connection.status === 'replaced' ? 'This game is open in another tab' : connection.status === 'reconnecting' ? 'Reconnecting...' : !receivedState || connection.status !== 'connected' ? 'Connecting...' : statusText}</strong>
          {connection.status === 'replaced' && <button onClick={connection.takeBack}>Take seat back</button>}
          {receivedState && connection.status === 'connected' && !opponentConnected && <>
            <span>Invite a friend to play.</span>
            <button className="share" onClick={async () => {
              const url = new URL(window.location.href); url.searchParams.set('room', roomId);
              try { await navigator.clipboard.writeText(url.toString()); setCopied(true); } catch { setError('Could not copy link. Share the room code instead: ' + roomId); }
            }}>{copied ? 'Link copied' : 'Copy invite link'}</button>
            <span>Room code: {roomId}</span>
          </>}
        </div>
        {error && <p role="alert" className="error">{error}</p>}
        {receivedState && <BoardView board={board} selected={selected} flipped={myRole === 'red'} onClick={handleSquareClick} />}
        <div className="game-actions">
          {gameOver && <GameButton variant="primary" onClick={() => connection.send({ type: 'new_game' })}>New Game</GameButton>}
          {!gameOver && opponentConnected && <GameButton variant="ghost" onClick={() => connection.send({ type: 'resign' })}>Resign</GameButton>}
        </div>
      </main>
    </GameShell>
  );
}

function Lobby({ onCreate, onJoin }: { onCreate: () => void; onJoin: (id: string) => void }) {
  const [joinId, setJoinId] = useState('');
  return (
    <div className="lobby">
      <h1 style={{ fontSize: '2rem', fontWeight: 800 }}>Checkers</h1>
      <p style={{ color: 'var(--muted)' }}>Multiplayer checkers on ProGameStore</p>
      <GameButton variant="primary" size="lg" onClick={onCreate}>Create Room</GameButton>
      <div className="join">
        <input aria-label="Room code" value={joinId} onChange={(e) => setJoinId(e.target.value)} placeholder="Room code"
          style={{ padding: '0.5rem', borderRadius: '0.5rem', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)' }} />
        <GameButton variant="secondary" onClick={() => joinId && onJoin(joinId)}>Join</GameButton>
      </div>
    </div>
  );
}

function BoardView({ board, selected, flipped, onClick }: {
  board: Board; selected: number | null; flipped: boolean; onClick: (sq: number) => void;
}) {

  const cells: React.ReactNode[] = [];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const displayRow = flipped ? 7 - row : row;
      const displayCol = flipped ? 7 - col : col;
      const isDark = (displayRow + displayCol) % 2 === 1;
      const sq = isDark ? sqFromRowCol(displayRow, displayCol) : null;
      const piece = sq !== null ? board[sq] : null;
      const isSelected = sq !== null && sq === selected;

      cells.push(
        <button type="button" key={`${row}-${col}`} disabled={sq === null}
          aria-label={sq === null ? 'Light square' : `Square ${sq + 1}${piece ? `, ${piece.toLowerCase() === 'r' ? 'red' : 'black'}${piece === piece.toUpperCase() ? ' king' : ''}` : ', empty'}`}
          onClick={() => sq !== null && onClick(sq)}
          className={`square ${isDark ? 'dark' : 'light'} ${isSelected ? 'selected' : ''}`}>

          {piece && (
            <span className={`piece ${piece.toLowerCase() === 'r' ? 'red' : 'black'}`}>
              {(piece === 'R' || piece === 'B') && 'K'}
            </span>
          )}
        </button>
      );
    }
  }

  return (
    <div className="board" aria-label="Checkers board">
      {cells}
    </div>
  );
}
