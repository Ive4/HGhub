import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { pluginCommand, pluginError, type InstalledPlugin } from "./client";
import type { PluginFailure } from "./protocol";
import { usePluginRequests } from "./usePluginRequests";
import { useHost } from "./HostContext";
import { platform } from "../environment";
import type { ImportKind, Subscription } from "./updateClient";
import { IChevronDown, IFileText, ILink, IList, IRefresh } from "../icons";

interface ImportItem {
  key: string; id: string; name: string; description: string; version: string; source: string;
  installedVersion?: string; error?: PluginFailure; kind?: ImportKind;
}
interface Preview { token: string; name: string; description: string; items: ImportItem[]; updatesOnly: boolean; subscriptions: (Omit<Subscription, "id" | "kind"> & { kind: ImportKind })[] }
interface Outcome { key: string; id: string; plugin?: InstalledPlugin; error?: PluginFailure }
interface UpdateStatus { id: string; status: "current" | "available" | "failed" | "noSource"; error?: PluginFailure }
type ReadKind = ImportKind | "auto";
const importKinds: { kind: ReadKind; label: string }[] = [
  { kind: "auto", label: "自动识别" },
  {
    kind: "hpp",
    label: "HGhub 插件",
  },
  {
    kind: "tvbox",
    label: "TVBox 源",
  },
  {
    kind: "kazumi",
    label: "Kazumi 源",
  },
];
const newer = (next: string, current?: string) => {
  if (!current) return true;
  const a = next.split(".").map(Number), b = current.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return false;
};

export default function PluginDistribution({ plugins, reload }: { plugins: InstalledPlugin[]; reload: () => Promise<void> }) {
  const request = usePluginRequests();
  const host = useHost();
  const [kind, setKind] = useState<ReadKind>("auto");
  const [location, setLocation] = useState(""), [code, setCode] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null), [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [downgrade, setDowngrade] = useState(false), [installOnly, setInstallOnly] = useState(false);
  const [report, setReport] = useState<Outcome[]>([]), [updates, setUpdates] = useState<UpdateStatus[]>([]);
  const [directoryFiles, setDirectoryFiles] = useState<{ name: string; location: string }[]>([]);
  const token = useRef<string | null>(null);
  const previewTitle = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (previewTitle.current?.getClientRects().length) previewTitle.current.focus();
  }, [preview]);
  useEffect(() => () => { if (token.current) void pluginCommand("distribution.discard", { token: token.current }).catch(() => {}); }, []);
  const replacePreview = (next: Preview | null, changedOnly = false) => {
    if (token.current && token.current !== next?.token) void pluginCommand("distribution.discard", { token: token.current }).catch(() => {});
    token.current = next?.token || null; setPreview(next); setSelected(next?.items.filter(i => !i.error && (!changedOnly || newer(i.version, i.installedVersion))).map(i => i.key) || []);
  };
  const selectKind = (next: ReadKind) => {
    setKind(next);
    replacePreview(null);
    setDirectoryFiles([]);
    setError("");
    setReport([]);
    setUpdates([]);
  };
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await work(); } catch (e) { setError(pluginError(e)); }
    finally { setBusy(false); }
  };
  const read = async (input: { locations: string[] } | { content: string }) => {
    if ("locations" in input && !input.locations.length) return;
    replacePreview(null);
    setReport([]); setUpdates([]);
    replacePreview(await request<Preview>("distribution.preview", { kind, ...input }));
  };
  const apply = () => run(async () => {
    if (!preview) return;
    const result = await request<{ items: Outcome[] }>("distribution.apply", { token: preview.token, selected, allowDowngrade: downgrade, installOnly });
    token.current = null; setPreview(null); setReport(result.items); setUpdates([]); await reload();
  });
  const selectedKeys = new Set(selected);
  const available = preview?.items.filter(item => !item.error) ?? [];
  const previewKinds = importKinds.filter(option => preview?.items.some(item => item.kind === option.kind));
  const canPickDirectory = platform === "android" && kind !== "tvbox";
  return <div className="plugin-distribution-grid">
    <section className="hpp-import"><h2><ILink size={18}/>读取来源</h2>
      <label className="hpp-read-kind">来源类型
        <select className="settings-select" value={kind} disabled={busy} onChange={event => {
          const next = importKinds.find(option => option.kind === event.target.value);
          if (next) selectKind(next.kind);
        }}>{importKinds.map(option => <option key={option.kind} value={option.kind}>{option.label}</option>)}</select>
      </label>
      <form className="hpp-distribution-location" onSubmit={e => {
        e.preventDefault();
        if (location.trim() && !busy) void run(() => read({ locations: [location.trim()] }));
      }}>
        <input aria-label="来源地址" placeholder="输入网址、本地路径或分享链接" value={location} onChange={e => setLocation(e.target.value)}
          data-tv-fill-blocked={busy || undefined} />
        <button disabled={busy || !location.trim()}>读取</button>
      </form>
      {busy && <button onClick={() => request.cancelAll()}>取消当前操作</button>}
    </section>
    <section className="plugin-local-import"><h2><IFileText size={18}/>本地文件</h2><div className="hpp-distribution-buttons">
        <button className="primary" disabled={busy} onClick={() => void run(async () => {
          await read({ locations: await invoke<string[]>("pick_plugin_files", { kind: kind === "auto" ? null : kind }) });
        })}>读取文件</button>
        {canPickDirectory && <button disabled={busy} onClick={() => void run(async () => {
          setDirectoryFiles(await invoke<{ name: string; location: string }[]>("pick_plugin_directory"));
        })}>选择列表所在目录</button>}
      </div>
      {canPickDirectory && directoryFiles.length > 0 && <div
        className="hpp-distribution-buttons"
        aria-label="目录中的列表文件"
      >
        {directoryFiles.map(file => <button key={file.location} disabled={busy} onClick={() => void run(async () => {
          await read({ locations: [file.location] });
          setDirectoryFiles([]);
        })}>{file.name}</button>)}
        <button disabled={busy} onClick={() => setDirectoryFiles([])}>关闭目录</button>
      </div>}
      <details><summary data-tv-remote-confirm>粘贴内容<IChevronDown size={16}/></summary>
        <textarea aria-label="来源内容" placeholder="粘贴插件代码、配置、规则或分享链接" spellCheck={false} value={code} onChange={e => setCode(e.target.value)} />
        <button disabled={busy || !code.trim()} onClick={() => void run(() => read({ content: code.trim() }))}>读取内容</button>
      </details>
</section>
    {error && <div className="hpp-error" role="alert">{error}</div>}
    {preview && <section className="hpp-distribution-preview" aria-label="读取预览"><div className="hpp-section-title"><h2 ref={previewTitle} tabIndex={-1}>{preview.name}</h2><span>{preview.items.length} 个条目</span></div>
      {previewKinds.length > 0 && kind === "auto" && <p className="hpp-muted">已识别为 {previewKinds.map(option => option.label).join("、")}</p>}
      {preview.description && <p className="hpp-muted">{preview.description}</p>}
      {preview.subscriptions.map(subscription => {
        const saved = host.updates.subscriptions.some(s => s.location === subscription.location && s.kind === subscription.kind);
        return <button key={subscription.location} disabled={busy || saved} onClick={() => void run(async () => { await request("subscriptions.save", { token: preview.token, location: subscription.location }); await host.refreshUpdates(); })}>{saved ? "已保存订阅" : `保存订阅 · ${subscription.name}`}</button>;
      })}
      {available.length > 0 && <label className="hpp-check"><input type="checkbox" disabled={busy} checked={available.every(item => selectedKeys.has(item.key))} onChange={e => setSelected(e.target.checked ? available.map(item => item.key) : [])} />全选可导入条目</label>}
      <div className="hpp-distribution-items">{preview.items.map(item => <label key={item.key} className="hpp-distribution-item">
        <input type="checkbox" aria-label={`选择 ${item.name}`} checked={selectedKeys.has(item.key)} disabled={busy || !!item.error} onChange={e => setSelected(old => e.target.checked ? [...old, item.key] : old.filter(k => k !== item.key))} />
        <span><strong>{item.name}</strong>{item.kind && <small>{importKinds.find(option => option.kind === item.kind)?.label}</small>}
          {item.id && <small>{item.id} {item.version && `· v${item.version}`}{item.installedVersion && ` · 已安装 v${item.installedVersion}`}</small>}
          {item.description && <small>{item.description}</small>}{item.source && item.source !== item.name && <small>{item.source}</small>}{item.error && <small className="hpp-danger">{item.error.message}</small>}</span>
      </label>)}</div>
      {!preview.updatesOnly && available.length > 0 && <div className="hpp-distribution-buttons">
        <label className="hpp-check"><input type="checkbox" checked={downgrade} disabled={busy} onChange={e => setDowngrade(e.target.checked)} />允许导入更低版本</label>
        <label className="hpp-check"><input type="checkbox" checked={installOnly} disabled={busy} onChange={e => setInstallOnly(e.target.checked)} />仅安装，暂不启用</label>
      </div>}
      <div className="hpp-distribution-buttons"><button className="primary" disabled={busy || !selected.length} onClick={() => void apply()}>{preview.updatesOnly ? "安装所选更新" : "导入所选"}（{selected.length}）</button><button disabled={busy} onClick={() => replacePreview(null)}>关闭预览</button></div>
    </section>}
    {!!report.length && <section className="hpp-distribution-results" aria-label="插件导入结果"><h3>导入结果</h3>{report.map(item => <p key={item.key} className={item.error || item.plugin?.error ? "hpp-danger" : "hpp-muted"}>
      {item.plugin?.meta.name || item.id || "文件"} · {item.error ? item.error.message : item.plugin?.error ? `已安装，初始化失败：${item.plugin.error.message}` : item.plugin?.enabled ? "已安装并启用" : "已安装，未启用"}
    </p>)}</section>}
    {!!updates.length && <section className="hpp-distribution-results" aria-label="插件更新检查结果"><h3>更新检查</h3>{updates.map((item, i) => <p className={item.status === "failed" ? "hpp-danger" : "hpp-muted"} key={item.id + i}>
      {plugins.find(p => p.meta.id === item.id)?.meta.name || item.id} · {item.error?.message || (item.status === "available" ? "有新版本，可在上方选择安装" : item.status === "noSource" ? "没有更新地址" : "已是最新版本")}
    </p>)}</section>}
    <section className="hpp-subscriptions" aria-label="插件订阅"><div className="hpp-section-title"><h2><IList size={18}/>插件订阅</h2><span>{host.updates.subscriptions.length} 个列表</span></div>
      {host.updates.subscriptions.length ? host.updates.subscriptions.map(subscription => <div className="hpp-subscription" key={subscription.id}><div><strong>{subscription.name}</strong><small>{subscription.location}</small>{subscription.description && <p>{subscription.description}</p>}</div>
        <button disabled={busy} onClick={() => void run(async () => { setUpdates([]); setReport([]); replacePreview(await request<Preview>("subscriptions.refresh", { id: subscription.id }), true); })}>刷新订阅 · {subscription.name}</button>
        <button disabled={busy} onClick={() => void run(async () => { await request("subscriptions.remove", { id: subscription.id }); await host.refreshUpdates(); })}>取消订阅 · {subscription.name}</button></div>) : <p className="hpp-muted">远程 HGhub 列表、TVBox 配置和 Kazumi 列表均可保存为订阅。</p>}
    </section>
    <section className="hpp-update-queue" aria-label="插件更新队列"><div className="hpp-section-title"><h2><IRefresh size={18}/>插件更新</h2>
        <button disabled={busy || !plugins.length} onClick={() => void run(async () => {
          setReport([]); const result = await request<{ preview: Preview; statuses: UpdateStatus[] }>("updates.check", { ids: plugins.map(p => p.meta.id) });
          replacePreview(result.preview.items.length ? result.preview : null); if (!result.preview.items.length) void pluginCommand("distribution.discard", { token: result.preview.token });
          setUpdates(result.statuses);
        })}>检查插件更新</button>
    </div>{host.updates.items.map(item => <div className="hpp-subscription" key={item.id}><div><strong>{item.name} · v{item.version}</strong><small>{item.error?.message || ({available:"有新版本",deferred:"等待播放结束后安装",installed:"已更新",current:"已是此版本或更高版本",failed:"更新失败，可重新检查或恢复上一版本"})[item.status]}</small></div>
      {["available","deferred"].includes(item.status)&&<button disabled={busy} onClick={() => void run(async () => { await request("updates.install", { ids: [item.id] }); await host.refreshUpdates(); await reload(); })}>安装更新 · {item.name}</button>}
      <button disabled={busy} onClick={() => void run(async () => { await request("updates.dismiss", { id: item.id }); await host.refreshUpdates(); })}>忽略更新 · {item.name}</button>
    </div>)}</section>
  </div>;
}
