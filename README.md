# Checkers

Play signed out by creating a room and sharing its invite link, or join with a room code. Tap a piece and then its destination. The server validates moves, including mandatory captures. A dropped connection retries automatically and reloads the server state.

Requirements: Node 22+ and pnpm 10. Install with `pnpm install`, start with `pnpm dev`, and run `pnpm test`, `pnpm typecheck`, and `pnpm build` to check changes. The Cloudflare Worker in `src/worker.ts` hosts the room protocol; deployment uses `pnpm deploy`.
