import { useRef, useState } from "react";
import { pluginError, type InstalledPlugin } from "./client";
import type { PluginFailure } from "./protocol";
import { usePluginRequests } from "./usePluginRequests";

type ImportSelection = { token: string; selected: string[]; allowDowngrade: boolean; installOnly: boolean };
type ImportOutcome = { key: string; id: string; plugin?: InstalledPlugin; error?: PluginFailure };
export type ActiveImport = { stage: "running"; id: string; total: number; stopping: boolean };
export type ImportResult =
  | { stage: "complete"; id: string; items: ImportOutcome[]; installed: InstalledPlugin[]; succeeded: number; failed: number; cancelled: number }
  | { stage: "failed"; id: string; message: string };

export function usePluginImport(publishInstalled: (plugins: InstalledPlugin[]) => void) {
  const request = usePluginRequests();
  const active = useRef(false);
  const [task, setTask] = useState<ActiveImport | ImportResult | null>(null);

  const apply = async (selection: ImportSelection, id: string) => {
    try {
      const { items } = await request<{ items: ImportOutcome[] }>("distribution.apply", selection, id);
      const installed = items.flatMap(item => item.plugin ? [item.plugin] : []);
      const cancelled = items.filter(item => item.error?.code === "CANCELLED").length;
      const failed = items.filter(item => item.plugin?.error || (item.error && item.error.code !== "CANCELLED")).length;
      publishInstalled(installed);
      setTask({ stage: "complete", id, items, installed, succeeded: items.length - failed - cancelled, failed, cancelled });
    } catch (error) {
      setTask({ stage: "failed", id, message: pluginError(error) });
    } finally {
      active.current = false;
    }
  };

  const start = (selection: ImportSelection) => {
    if (active.current) return false;
    active.current = true;
    const id = crypto.randomUUID();
    setTask({ stage: "running", id, total: selection.selected.length, stopping: false });
    void apply(selection, id);
    return true;
  };
  const cancel = () => {
    if (task?.stage !== "running" || task.stopping) return;
    setTask({ ...task, stopping: true });
    request.cancelAll();
  };
  return {
    start, cancel,
    running: task?.stage === "running" ? task : null,
    result: task?.stage === "running" ? null : task,
  };
}
