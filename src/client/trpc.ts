import { createTRPCClient, createWSClient, wsLink } from "@trpc/client";
import type { AppRouter } from "smart-service";

/**
 * WebSocket URL for the smart-service tRPC server.
 *
 * In dev, smart-service writes its port to public/ws-port.txt (8080, 8081, …).
 * We poll that file briefly so `bun run dev` can start both processes in parallel.
 *
 * In production: talk to the deployed server.
 */
async function resolveWsUrl(): Promise<string> {
  if (!import.meta.env.DEV) {
    return "wss://smart-sim.pathfinding.ai";
  }

  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const res = await fetch(
        `${import.meta.env.BASE_URL}ws-port.txt?${Date.now()}`
      );
      if (res.ok) {
        const port = (await res.text()).trim();
        if (port) return `ws://localhost:${port}`;
      }
    } catch {
      // visualiser may start before smart-service writes ws-port.txt
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  console.warn(
    "[trpc] ws-port.txt not found — is smart-service running? Falling back to 8080."
  );
  return "ws://localhost:8080";
}

const wsUrl = await resolveWsUrl();
console.log(`[trpc] connecting to ${wsUrl}`);

const wsClient = createWSClient({ url: wsUrl });

export const client = createTRPCClient<AppRouter>({
  links: [
    wsLink({
      client: wsClient,
    }),
  ],
});
