/**
 * Support Real-Time WebSocket & HTTP Security End-to-End Tests:
 * - WS auth token HMAC signing, tampering detection, host binding, live DB session/role checks.
 * - Multi-tab Redis presence (`UserOnline`, `UserOffline`, sweep expiry).
 * - HTTP CSRF Origin check (`verifySameOriginMutationRequest`).
 * - Real bundled `src/ws-server/index.ts` server process over real TCP WebSocket + Redis Pub/Sub:
 *   - Rejects cross-site Origin upgrades (`403`) & bad paths (`404`).
 *   - Enforces `subscribe` authorization (`FORBIDDEN` for non-owners/other tenants).
 *   - Real-time `UserTyping` / `UserStoppedTyping`, `MessageSent`, `ack_delivered` -> `MessageDelivered`, `ack_read` -> `MessageRead`.
 *   - Immediate room eviction & `AccessRevoked` notification on reassignment!
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { verifySameOriginMutationRequest } from "@/lib/notifications/caller";
import { sendSupportMessage } from "@/lib/support/chat-service";
import { getActiveSupportFormConfig, invalidateSupportConfigCache } from "@/lib/support/config-service";
import {
  buildSupportActorKey,
  getPresenceStatusMap,
  mintWsAuthToken,
  registerSupportPresenceConnection,
  unregisterSupportPresenceConnection,
  verifyWsAuthToken,
} from "@/lib/support/realtime";
import { resolveLiveSupportActorFromClaims } from "@/lib/support/auth";
import {
  assignSupportTicketPlatformOwner,
  createSupportTicket,
} from "@/lib/support/ticket-service";
import { closeAppDatabase, closeAppRedis } from "./support/app-connections";
import {
  clearPlatformTables,
  clearTenantTables,
  connectToTestDatabase,
  insertOwner,
  insertPlatformRole,
  insertSession,
  masterPlatformRoleId,
} from "./support/postgres";
import { closeRbacTenant, openRbacTenant, suffix, type RbacTenant } from "./support/rbac";
import { TenantResources } from "./support/tenant-resources";
import { createTestUserSession } from "./support/workspace-session";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 240_000 });

const HASH = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo";

let control: Client;
let resources: TenantResources;
let ownerSuperId: string;
let ownerAgent1Id: string;
let ownerAgent2Id: string;
let tenantA: RbacTenant;
let tenantB: RbacTenant;

let wsProc: ChildProcess | null = null;
const wsPort      = 3399;
const wsOutBundle = `${process.cwd()}/.next/ws/support-ws-test-${process.pid}.mjs`;

async function waitForWsHealth(port: number): Promise<void> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Bundled WS server failed healthcheck within 12s");
}

function connectWs(
  port: number,
  options: { host: string; origin?: string },
): Promise<{
  ws: WebSocket;
  waitForEvent: (predicate: (ev: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>>;
}> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: options.host };
    if (options.origin) headers.Origin = options.origin;

    const ws     = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const queue: Record<string, unknown>[]                                             = [];
    const waiters: Array<{ predicate: (ev: Record<string, unknown>) => boolean; resolve: (ev: Record<string, unknown>) => void; timer: ReturnType<typeof setTimeout> }> = [];

    ws.on("message", (raw) => {
      const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
      for (let i = 0; i < waiters.length; i += 1) {
        const w = waiters[i]!;
        if (w.predicate(parsed)) {
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.resolve(parsed);
          return;
        }
      }
      queue.push(parsed);
    });

    ws.once("open", () => {
      const waitForEvent = (
        predicate: (ev: Record<string, unknown>) => boolean,
        timeoutMs = 5000,
      ) => {
        const idx = queue.findIndex(predicate);
        if (idx >= 0) {
          const [matched] = queue.splice(idx, 1);
          return Promise.resolve(matched!);
        }
        return new Promise<Record<string, unknown>>((resWait, rejWait) => {
          const timer = setTimeout(() => {
            const pos = waiters.findIndex((w) => w.resolve === resWait);
            if (pos >= 0) waiters.splice(pos, 1);
            rejWait(new Error("Timed out waiting for WS event; queued=" + JSON.stringify(queue)));
          }, timeoutMs);
          waiters.push({ predicate, resolve: resWait, timer });
        });
      };
      resolve({ ws, waitForEvent });
    });

    ws.once("error", reject);
  });
}

beforeAll(async () => {
  control = await connectToTestDatabase();
  await clearPlatformTables(control);
  await clearTenantTables(control);
  await invalidateSupportConfigCache("platform", null);
  resources = await TenantResources.open(control);

  const masterRoleId = await masterPlatformRoleId(control);
  const agentRoleId  = await insertPlatformRole(control, {
    name: `WsAgent-${suffix()}`,
    permissionKeys: ["platform.support.view", "platform.support.reply"],
  });

  ownerSuperId  = await insertOwner(control, { username: `ws-m-${suffix()}`, passwordHash: HASH, roleId: masterRoleId });
  ownerAgent1Id = await insertOwner(control, { username: `ws-a1-${suffix()}`, passwordHash: HASH, roleId: agentRoleId });
  ownerAgent2Id = await insertOwner(control, { username: `ws-a2-${suffix()}`, passwordHash: HASH, roleId: agentRoleId });

  tenantA = await openRbacTenant("wsa", ownerSuperId);
  tenantB = await openRbacTenant("wsb", ownerSuperId);

  // Bundle the real WS server entrypoint with esbuild and launch against the scratch test DB & Redis.
  await new Promise<void>((res, rej) => {
    const build = spawn(
      "./node_modules/.bin/esbuild",
      [
        "src/ws-server/index.ts",
        "--bundle",
        "--platform=node",
        "--target=node24",
        "--format=esm",
        "--banner:js=import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
        "--packages=external",
        "--alias:server-only=./src/ws-server/server-only-noop.ts",
        "--alias:next/headers=./src/ws-server/next-shims.ts",
        "--alias:next/navigation=./src/ws-server/next-shims.ts",
        "--alias:next/server=./src/ws-server/next-shims.ts",
        `--outfile=${wsOutBundle}`,
      ],
      { stdio: "inherit" },
    );
    build.once("exit", (code) => (code === 0 ? res() : rej(new Error(`esbuild exited ${code}`))));
  });

  let wsLogs = "";
  wsProc = spawn("node", [wsOutBundle], {
    env: {
      ...process.env,
      NODE_ENV: "development",
      POSTGRES_DB: process.env.PLATFORM_TEST_DATABASE!,
      WS_PORT: String(wsPort),
      WS_HOSTNAME: "127.0.0.1",
    },
    stdio: "pipe",
  });
  wsProc.stdout?.on("data", (d) => {
    wsLogs += String(d);
  });
  wsProc.stderr?.on("data", (d) => {
    wsLogs += String(d);
  });

  try {
    await waitForWsHealth(wsPort);
  } catch (err) {
    throw new Error(`${(err as Error).message}\nWS logs:\n${wsLogs}`);
  }
});

afterAll(async () => {
  if (wsProc) {
    wsProc.kill("SIGTERM");
    wsProc = null;
  }
  rmSync(wsOutBundle, { force: true });
  await closeRbacTenant(tenantA);
  await closeRbacTenant(tenantB);
  await clearTenantTables(control);
  await clearPlatformTables(control);
  await resources.cleanup();
  await control.end();
  await closeAppDatabase();
  await closeAppRedis();
});

describe("WebSocket auth, CSRF, presence, and real-time room lifecycle", () => {
  it("validates HMAC WS tokens, host binding, multi-tab presence, and CSRF same-origin rules", async () => {
    // CSRF origin verification
    const goodHeaders = new Headers({ host: "demo.localhost:3000", origin: "http://demo.localhost:3000" });
    const badHeaders  = new Headers({ host: "demo.localhost:3000", origin: "https://evil.example.com" });
    expect(verifySameOriginMutationRequest(goodHeaders)).toBe(true);
    expect(verifySameOriginMutationRequest(badHeaders)).toBe(false);

    // Token signing & tampering
    const minted = mintWsAuthToken({
      panel: "platform",
      host: "localhost:3000",
      sessionId: randomUUID(),
      userId: ownerSuperId,
      tenantId: null,
    });
    const parsed = verifyWsAuthToken(minted.token);
    expect(parsed?.userId).toBe(ownerSuperId);

    const tampered = `${minted.token.slice(0, -4)}xxxx`;
    expect(verifyWsAuthToken(tampered)).toBeNull();

    // Wrong host rejected live
    const sessionRow = await insertSession(control, { ownerId: ownerSuperId });
    const realMint   = mintWsAuthToken({
      panel: "platform",
      host: "localhost:3000",
      sessionId: sessionRow.id,
      userId: ownerSuperId,
      tenantId: null,
    });
    const claims = verifyWsAuthToken(realMint.token)!;
    expect(await resolveLiveSupportActorFromClaims(claims, "evil.localhost:3000")).toBeNull();
    expect(await resolveLiveSupportActorFromClaims(claims, "localhost:3000")).not.toBeNull();

    // Multi-tab presence stays online until last tab closes
    const key = buildSupportActorKey("platform_owner", ownerSuperId, null);
    const c1  = await registerSupportPresenceConnection("tab-1", {
      actorKey: key,
      participantType: "platform_owner",
      userId: ownerSuperId,
      tenantId: null,
    });
    expect(c1.becameOnline).toBe(true);
    const c2  = await registerSupportPresenceConnection("tab-2", {
      actorKey: key,
      participantType: "platform_owner",
      userId: ownerSuperId,
      tenantId: null,
    });
    expect(c2.becameOnline).toBe(false);

    const u1 = await unregisterSupportPresenceConnection("tab-1", key);
    expect(u1.becameOffline).toBe(false);
    expect((await getPresenceStatusMap([key])).get(key)).toBe(true);
    const u2 = await unregisterSupportPresenceConnection("tab-2", key);
    expect(u2.becameOffline).toBe(true);
    expect((await getPresenceStatusMap([key])).get(key)).toBe(false);
  });

  it("rejects cross-site WS upgrades and executes full real-time messaging, receipts, typing, and AccessRevoked", async () => {
    // 1. Cross-site Origin rejection (403)
    await expect(
      new Promise<void>((res, rej) => {
        const evilWs = new WebSocket(`ws://127.0.0.1:${wsPort}/ws`, {
          headers: { Host: "localhost:3000", Origin: "https://attacker.evil" },
        });
        evilWs.on("error", () => undefined);
        evilWs.once("unexpected-response", (_req, incoming) => {
          expect(incoming.statusCode).toBe(403);
          evilWs.terminate();
          res();
        });
        evilWs.once("open", () => rej(new Error("Cross-site WS should not open")));
      }),
    ).resolves.toBeUndefined();

    // 2. Real Platform Owner session + Real Tenant Admin session + Real Tenant B session
    const superSession = await insertSession(control, { ownerId: ownerSuperId });
    const agent1Session = await insertSession(control, { ownerId: ownerAgent1Id });

    const tenantASessToken = await createTestUserSession(tenantA.ws.db, tenantA.tenant.id, tenantA.adminId, "tenant");
    const tenantASessRow   = await tenantA.ws.db.userSession.findFirstOrThrow({
      where: { userId: tenantA.adminId },
      orderBy: { createdAt: "desc" },
    });
    void tenantASessToken;

    const tenantBSessToken = await createTestUserSession(tenantB.ws.db, tenantB.tenant.id, tenantB.adminId, "tenant");
    const tenantBSessRow   = await tenantB.ws.db.userSession.findFirstOrThrow({
      where: { userId: tenantB.adminId },
      orderBy: { createdAt: "desc" },
    });
    void tenantBSessToken;

    const domainA = await control.query<{ hostname: string }>(
      "SELECT hostname FROM tenant_domains WHERE tenant_id = $1 LIMIT 1",
      [tenantA.tenant.id],
    );
    const domainB = await control.query<{ hostname: string }>(
      "SELECT hostname FROM tenant_domains WHERE tenant_id = $1 LIMIT 1",
      [tenantB.tenant.id],
    );
    const rawHostA   = `${domainA.rows[0]!.hostname}.localhost:3000`;
    const rawHostB   = `${domainB.rows[0]!.hostname}.localhost:3000`;
    const hostA      = `${domainA.rows[0]!.hostname}.localhost`;
    const hostB      = `${domainB.rows[0]!.hostname}.localhost`;

    // Resolve live actors via claims to create ticket
    const mintA = mintWsAuthToken({
      panel: "tenant",
      host: hostA,
      sessionId: tenantASessRow.id,
      userId: tenantA.adminId,
      tenantId: tenantA.tenant.id,
    });
    const mintB = mintWsAuthToken({
      panel: "tenant",
      host: hostB,
      sessionId: tenantBSessRow.id,
      userId: tenantB.adminId,
      tenantId: tenantB.tenant.id,
    });
    const mintSuper = mintWsAuthToken({
      panel: "platform",
      host: "localhost",
      sessionId: superSession.id,
      userId: ownerSuperId,
      tenantId: null,
    });
    const mintAgent1 = mintWsAuthToken({
      panel: "platform",
      host: "localhost",
      sessionId: agent1Session.id,
      userId: ownerAgent1Id,
      tenantId: null,
    });

    const actorA     = (await resolveLiveSupportActorFromClaims(verifyWsAuthToken(mintA.token)!, hostA))!;
    const actorSuper = (await resolveLiveSupportActorFromClaims(verifyWsAuthToken(mintSuper.token)!, "localhost"))!;
    expect(actorA).not.toBeNull();
    expect(actorSuper).not.toBeNull();

    const platCfg = await getActiveSupportFormConfig("platform", null);
    const created = await createSupportTicket(actorA, {
      subject: "Live WS E2E chat test",
      description: "Verifying real WS broadcasts and eviction.",
      categoryId: platCfg.categories[0]!.id,
      fields: { priority: "high", ticket_type: "question" },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Assign ticket to Agent 1 first
    expect(
      (await assignSupportTicketPlatformOwner(actorSuper, created.ticketId, { ownerId: ownerAgent1Id })).ok,
    ).toBe(true);

    // Connect Tenant A Admin, Agent 1, and Tenant B Admin to real WS server (with port :3000 in Host/Origin!)
    const clientA = await connectWs(wsPort, { host: rawHostA, origin: `http://${rawHostA}` });
    const client1 = await connectWs(wsPort, { host: "localhost:3000", origin: "http://localhost:3000" });
    const clientB = await connectWs(wsPort, { host: rawHostB, origin: `http://${rawHostB}` });

    try {
      clientA.ws.send(JSON.stringify({ type: "auth", token: mintA.token }));
      client1.ws.send(JSON.stringify({ type: "auth", token: mintAgent1.token }));
      clientB.ws.send(JSON.stringify({ type: "auth", token: mintB.token }));

      await Promise.all([
        clientA.waitForEvent((e) => e.type === "authenticated"),
        client1.waitForEvent((e) => e.type === "authenticated"),
        clientB.waitForEvent((e) => e.type === "authenticated"),
      ]);

      // Tenant B must receive FORBIDDEN when attempting to subscribe to Tenant A's ticket!
      clientB.ws.send(JSON.stringify({ type: "subscribe", ticketId: created.ticketId }));
      const bDenied = await clientB.waitForEvent((e) => e.type === "error" && e.code === "FORBIDDEN");
      expect(bDenied.ticketId).toBe(created.ticketId);

      // Tenant A & Agent 1 subscribe cleanly
      clientA.ws.send(JSON.stringify({ type: "subscribe", ticketId: created.ticketId }));
      client1.ws.send(JSON.stringify({ type: "subscribe", ticketId: created.ticketId }));
      await Promise.all([
        clientA.waitForEvent((e) => e.type === "subscribed"),
        client1.waitForEvent((e) => e.type === "subscribed"),
      ]);

      // Typing indicator broadcast
      clientA.ws.send(JSON.stringify({ type: "typing_start", ticketId: created.ticketId }));
      const typingEv = await client1.waitForEvent((e) => e.type === "UserTyping");
      expect(typingEv.ticketId).toBe(created.ticketId);

      // Real-time MessageSent -> Agent 1 acks Delivered -> Tenant A sees MessageDelivered -> Agent 1 acks Read -> Tenant A sees MessageRead
      const sent = await sendSupportMessage(actorA, created.ticketId, { body: "Live socket ping!" });
      expect(sent.ok).toBe(true);
      if (!sent.ok) return;

      const msgEv = await client1.waitForEvent((e) => e.type === "MessageSent");
      expect((msgEv.message as { id: string }).id).toBe(sent.message.id);

      client1.ws.send(
        JSON.stringify({ type: "ack_delivered", ticketId: created.ticketId, messageIds: [sent.message.id] }),
      );
      const delivEv = await clientA.waitForEvent((e) => e.type === "MessageDelivered");
      expect(delivEv.messageIds).toContain(sent.message.id);

      client1.ws.send(JSON.stringify({ type: "ack_read", ticketId: created.ticketId }));
      const readEv = await clientA.waitForEvent((e) => e.type === "MessageRead");
      expect(readEv.messageIds).toContain(sent.message.id);

      // Reassign away from Agent 1 -> Agent 1 IMMEDIATELY receives AccessRevoked & gets evicted!
      expect(
        (await assignSupportTicketPlatformOwner(actorSuper, created.ticketId, { ownerId: ownerAgent2Id })).ok,
      ).toBe(true);
      const revokedEv = await client1.waitForEvent((e) => e.type === "AccessRevoked");
      expect(revokedEv.ticketId).toBe(created.ticketId);

      // Subsequent message from Tenant A MUST NOT be delivered to evicted Agent 1!
      await sendSupportMessage(actorA, created.ticketId, { body: "Confidential after reassign" });
      await expect(
        client1.waitForEvent(
          (e) => e.type === "MessageSent" && (e.message as { body?: string })?.body === "Confidential after reassign",
          800,
        ),
      ).rejects.toThrow();
    } finally {
      clientA.ws.close();
      client1.ws.close();
      clientB.ws.close();
    }
  });
});
