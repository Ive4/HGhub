declare global {
  interface Window {
    HGhubHarmony: { execute(json: string): Promise<string> };
  }
}

export async function invoke<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const reply: { ok: true; value: T } | { ok: false; error: { code: string; message: string } } =
    JSON.parse(await window.HGhubHarmony.execute(JSON.stringify({ name, args })));
  if (!reply.ok) throw reply.error;
  return reply.value;
}

export function isTauri() { return true; }

export async function addPluginListener(plugin: string, event: string, handler: () => void) {
  const name = `${plugin}:${event}`;
  window.addEventListener(name, handler);
  return { unregister: async () => window.removeEventListener(name, handler) };
}
