import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { pluginError, type InstalledPlugin, type SourceCheck } from "./client";
import { usePluginRequests } from "./usePluginRequests";

export const DEFAULT_SOURCE_CHECK_CONCURRENCY = 8;
export const MAX_SOURCE_CHECK_CONCURRENCY = 32;
export const DEFAULT_SOURCE_CHECK_TIMEOUT = 3;
export const MAX_SOURCE_CHECK_TIMEOUT = 60;

export type SourceCheckScope = { kind: "all" } | { kind: "group"; key: string } | { kind: "plugin"; id: string };

export interface SourceCheckProgress {
  scope: SourceCheckScope;
  activeIds: ReadonlySet<string>;
  total: number;
  completed: number;
  running: boolean;
  stopped: boolean;
  error: string;
}

export const canCheckSource = (plugin: InstalledPlugin) => plugin.enabled && plugin.meta.kind !== "resolver";
export const canScanSource = (plugin: InstalledPlugin) => canCheckSource(plugin) && !plugin.sourceInvalid;

export function useSourceChecks(setPlugins: Dispatch<SetStateAction<InstalledPlugin[]>>, concurrency: number, timeoutSec: number, reload: () => Promise<void>) {
  const request = usePluginRequests();
  const active = useRef<{ stopped: boolean } | null>(null);
  const [progress, setProgress] = useState<SourceCheckProgress | null>(null);

  const run = useCallback(async (plugins: InstalledPlugin[], scope: SourceCheckScope, query?: string) => {
    const targets = plugins.filter(scope.kind === "plugin" ? canCheckSource : canScanSource);
    if (active.current || !targets.length) return;

    const operation = { stopped: false };
    active.current = operation;
    const queue = targets.values();
    const inFlight = new Set<string>();
    let completed = 0;
    let error = "";
    const report = (running: boolean) => setProgress({
      scope, activeIds: new Set(inFlight), total: targets.length, completed, running, stopped: operation.stopped, error,
    });
    const worker = async () => {
      for (const plugin of queue) {
        if (operation.stopped) break;
        const id = plugin.meta.id;
        inFlight.add(id);
        report(true);
        try {
          const result = await request<{ revision: string; check: SourceCheck }>("source.check", { id, query, timeoutSec });
          if (!operation.stopped) setPlugins(old => old.map(p => p.meta.id === id && p.revision === result.revision
            ? { ...p, sourceCheck: result.check } : p));
        } catch (failure) {
          if (!operation.stopped && !(failure && typeof failure === "object" && "code" in failure && failure.code === "CANCELLED")) {
            error ||= plugin.meta.name + " · " + pluginError(failure);
          }
        }
        inFlight.delete(id);
        if (!operation.stopped) completed++;
        report(true);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
    await reload();
    active.current = null;
    report(false);
  }, [concurrency, timeoutSec, reload, request, setPlugins]);

  const stop = useCallback(() => {
    if (!active.current || active.current.stopped) return;
    active.current.stopped = true;
    setProgress(old => old && { ...old, stopped: true });
    request.cancelAll();
  }, [request]);

  return { progress, run, stop };
}
