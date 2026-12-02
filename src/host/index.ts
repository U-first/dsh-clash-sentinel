/**
 * Cordis Host plugin entry for dsh-clash-sentinel.
 * Supports true hot-plug mount/unmount with dependency-scoped teardown
 * and zero residual handles, sockets, SSE streams, or timers on dispose.
 */

import {
  CREDENTIAL_KEY_SECRET,
  PACKAGE_ID,
  STORAGE_DOMAIN,
} from "../shared/presets.js";
import type { SentinelConfig } from "../shared/models.js";
import type { PersistedEngineState } from "../engine/cache.js";
import { SentinelService } from "../engine/service.js";
import { registerSentinelCommands, type DshCommandsService } from "./commands.js";
import {
  registerSentinelRoutes,
  type ConnectionServiceLike,
  type CordisHostScopeLike,
  type DshWebServer,
} from "./routes.js";
import { registerSentinelTools, type DshToolsService } from "./tools.js";

interface StorageHandle {
  get?<T>(key: string): Promise<T | undefined> | T | undefined;
  set?(key: string, value: unknown): Promise<void> | void;
}

interface StorageDomainService {
  open?(spec: { name: string }): Promise<StorageHandle> | StorageHandle;
}

interface CredentialsService {
  get?(key: string): Promise<string | null | undefined> | string | null | undefined;
  set?(key: string, value: string): Promise<void> | void;
  delete?(key: string): Promise<void> | void;
}

type DisposableHandle = (() => void) | { dispose?: () => void } | void;

export interface HostContext extends CordisHostScopeLike {
  webServer?: DshWebServer;
  storageDomain?: StorageDomainService;
  credentials?: CredentialsService;
  tools?: DshToolsService;
  commands?: DshCommandsService;
  inject?: (deps: string[], callback: (scoped: HostContext) => void) => DisposableHandle;
  on?: (event: string, listener: () => void) => (() => void) | void;
}

export const name = PACKAGE_ID;

export const inject = {
  webServer: { required: false },
  storageDomain: { required: false },
  credentials: { required: false },
  tools: { required: false },
  commands: { required: false },
};

function releaseHandle(handle: DisposableHandle): void {
  if (!handle) return;
  try {
    if (typeof handle === "function") {
      handle();
    } else if (typeof handle.dispose === "function") {
      handle.dispose();
    }
  } catch {
    // ignore teardown race
  }
}

export async function apply(ctx: HostContext): Promise<void> {
  let rootDisposed = false;
  const disposers: Array<() => void> = [];
  let service: SentinelService | null = null;

  const cleanupAll = () => {
    if (rootDisposed) return;
    rootDisposed = true;
    while (disposers.length > 0) {
      const dispose = disposers.pop();
      if (dispose) releaseHandle(dispose);
    }
    service?.dispose();
    service = null;
  };

  ctx.on?.("dispose", cleanupAll);

  let storage: StorageHandle | undefined;
  try {
    if (ctx.storageDomain?.open) {
      storage = await ctx.storageDomain.open({ name: STORAGE_DOMAIN });
    }
  } catch {
    storage = undefined;
  }
  if (rootDisposed) return;

  let savedConfig: Partial<SentinelConfig> | undefined;
  let savedState: Partial<PersistedEngineState> | undefined;
  let savedSecret: string | undefined;

  try {
    [savedConfig, savedState] = await Promise.all([
      storage?.get?.<Partial<SentinelConfig>>("config"),
      storage?.get?.<Partial<PersistedEngineState>>("state"),
    ]);
  } catch {
    // start with defaults if storage read fails
  }
  if (rootDisposed) return;

  try {
    const rawSecret = await ctx.credentials?.get?.(CREDENTIAL_KEY_SECRET);
    if (typeof rawSecret === "string" && rawSecret.trim()) {
      savedSecret = rawSecret.trim();
    }
  } catch {
    savedSecret = undefined;
  }
  if (rootDisposed) return;

  const activeService = new SentinelService({
    config: savedConfig,
    state: savedState,
    controllerSecret: savedSecret,
    persistence: {
      saveConfig: async (cfg) => {
        if (!rootDisposed) await storage?.set?.("config", cfg);
      },
      saveState: async (st) => {
        if (!rootDisposed) await storage?.set?.("state", st);
      },
      saveSecret: async (secret) => {
        if (rootDisposed || !ctx.credentials) return;
        if (secret) {
          await ctx.credentials.set?.(CREDENTIAL_KEY_SECRET, secret);
        } else {
          await ctx.credentials.delete?.(CREDENTIAL_KEY_SECRET);
        }
      },
    },
  });
  service = activeService;

  const bindService = <K extends "webServer" | "tools" | "commands">(
    key: K,
    mount: (scoped: HostContext) => () => void,
  ) => {
    if (typeof ctx.inject === "function") {
      try {
        const injectHandle = ctx.inject([key], (scoped) => {
          if (rootDisposed) return;
          const unmount = mount(scoped);
          if (typeof scoped.on === "function") {
            scoped.on("dispose", unmount);
          } else {
            disposers.push(unmount);
          }
        });
        if (injectHandle) {
          disposers.push(() => releaseHandle(injectHandle));
        }
        return;
      } catch {
        // fall back to direct mounting
      }
    }
    if (ctx[key]) {
      disposers.push(mount(ctx));
    }
  };

  // Capture the connection.authentication-scoped context when present (DSH >= 0.2.3)
  // so `connection.admit()` can verify browser credentials without Cordis throwing
  // an undeclared-property error; older hosts fall back to `ctx.get("connection")`.
  let gateCtx: HostContext | undefined;
  if (typeof ctx.inject === "function") {
    try {
      const gateHandle = ctx.inject(["connection", "connection.authentication"], (loginCtx) => {
        if (rootDisposed) return;
        gateCtx = loginCtx;
        const clear = () => {
          if (gateCtx === loginCtx) gateCtx = undefined;
        };
        if (typeof loginCtx.on === "function") {
          loginCtx.on("dispose", clear);
        } else {
          disposers.push(clear);
        }
      });
      if (gateHandle) {
        disposers.push(() => releaseHandle(gateHandle));
      }
    } catch {
      // older DSH host without connection.authentication service
    }
  }

  const getConnection = (): ConnectionServiceLike | undefined => {
    try {
      return ((gateCtx ?? ctx).get?.("connection") as ConnectionServiceLike | undefined) ?? undefined;
    } catch {
      return undefined;
    }
  };

  bindService("webServer", (scoped) =>
    scoped.webServer
      ? registerSentinelRoutes(scoped.webServer, activeService, scoped, { getConnection })
      : () => {},
  );
  bindService("tools", (scoped) => registerSentinelTools(scoped.tools, activeService));
  bindService("commands", (scoped) => registerSentinelCommands(scoped.commands, activeService));

  void activeService.refreshController();
}
