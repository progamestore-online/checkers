import { expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));

it('routes API requests to the game and other paths to assets', async () => {
  const worker = (await import('../../src/worker')).default;
  const assetFetch = vi.fn(async () => new Response('asset'));
  const gameFetch = vi.fn(async () => new Response('game'));
  const env = {
    ASSETS: { fetch: assetFetch },
    GAME: { idFromName: vi.fn(() => 'id'), get: vi.fn(() => ({ fetch: gameFetch })) },
  } as never;
  const assetRequest = new Request('https://example.com/g/room');
  expect(await (await worker.fetch(assetRequest, env)).text()).toBe('asset');
  expect(assetFetch).toHaveBeenCalledWith(assetRequest);
  expect((await worker.fetch(new Request('https://example.com/api/unknown'), env)).status).toBe(404);
  expect((await worker.fetch(new Request('https://example.com/api/unknown', { method: 'OPTIONS' }), env)).status).toBe(404);
  expect((await worker.fetch(new Request('https://example.com/api/rooms/new', { method: 'POST' }), env)).status).toBe(200);
  expect(await (await worker.fetch(new Request('https://example.com/api/rooms/abcdef/ws'), env)).text()).toBe('game');
  expect(gameFetch).toHaveBeenCalledOnce();
  expect(assetFetch).toHaveBeenCalledOnce();
});
