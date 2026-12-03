import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { pluginCommand, pluginError, type InstalledPlugin } from "./client";
import type { PluginFailure } from "./protocol";
import { usePluginRequests } from "./usePluginRequests";
import { useHost } from "./HostContext";
import { platform } from "../environment";
import { registerBackHandler } from "../back";
import type { ImportKind, Subscription } from "./updateClient";
import { IChevronDown, IFileText, ILink, IList, IRefresh } from "../icons";

interface ImportItem {
  key: string; id: string; name: string; description: string; version: string; source: string;
  installedVersion?: string; error?: PluginFailure; kind?: ImportKind;
}
interface Preview { token: string; name: string; description: string; items: ImportItem[]; updatesOnly: boolean; subscriptions: (Omit<Subscription, "id" | "kind"> & { kind: ImportKind })[] }
interface Outcome { key: string; id: string; plugin?: InstalledPlugin; error?: PluginFailure }
interface ImportProgress { total: number; completed: number; failed: number; currentName: string }
type ImportRun = ImportProgress & (
  { stage: "running" | "stopping"; progressError?: string }
  | { stage: "complete"; cancelled: number; installed: number }
);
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
  { kind: "miru", label: "Miru 扩展" },
];
const newer = (next: string, current?: string) => {
  if (!current) return true;
  const a = next.split(".").map(Number), b = current.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return false;
};

function ImportProgressDialog({ progress, onStop, onClose, onViewInstalled }: {
  progress: ImportRun; onStop: () => void; onClose: () => void; onViewInstalled: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const complete = progress.stage === "complete";
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    return () => node.close();
  }, []);
  const onBack = complete ? onClose : onStop;
  useEffect(() => registerBackHandler(() => { onBack(); return true; }, 30), [onBack]);
  return <dialog ref={dialog} className="hpp-import-dialog" aria-labelledby="hpp-import-dialog-title"
    onCancel={event => { event.preventDefault(); onBack(); }}>
    <h2 id="hpp-import-dialog-title">导入进度</h2>
    <progress aria-label="插件导入进度" max={progress.total} value={progress.completed}/>
    <div role="status">
      <p>已处理 {progress.completed} / {progress.total}</p>
      <p className="hpp-muted">成功 {progress.completed - progress.failed} · 失败 {progress.failed}
        {complete && progress.cancelled > 0 && ` · 已取消 ${progress.cancelled}`}</p>
    </div>
    {!complete && <p className="hpp-muted">{progress.stage === "stopping" ? "正在取消…" : progress.progressError
      ? `暂时无法读取进度 · ${progress.progressError}` : progress.currentName ? `正在导入 ${progress.currentName}` : "准备导入…"}</p>}
    <div className="hpp-distribution-buttons">
      {complete ? <>
        <button type="button" onClick={onClose}>查看结果</button>
        {progress.installed > 0 && <button type="button" className="primary" onClick={onViewInstalled}>查看已安装</button>}
      </> : <button type="button" disabled={progress.stage === "stopping"} onClick={onStop}>取消导入</button>}
    </div>
  </dialog>;
}

export default function PluginDistribution({ plugins, reload, onImported, onViewInstalled }: {
  plugins: InstalledPlugin[]; reload: () => Promise<void>;
  onImported: (items: InstalledPlugin[]) => void; onViewInstalled: () => void;
}) {
  const request = usePluginRequests();
  const host = useHost();
  const [kind, setKind] = useState<ReadKind>("auto");
  const [location, setLocation] = useState(""), [code, setCode] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null), [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [downgrade, setDowngrade] = useState(false), [installOnly, setInstallOnly] = useState(false);
  const [report, setReport] = useState<Outcome[]>([]), [updates, setUpdates] = useState<UpdateStatus[]>([]);
  const [importRun, setImportRun] = useState<ImportRun | null>(null);
  const [directoryFiles, setDirectoryFiles] = useState<{ name: string; location: string }[]>([]);
  const token = useRef<string | null>(null);
  const previewTitle = useRef<HTMLHeadingElement>(null);
  const resultsTitle = useRef<HTMLHeadingElement>(null);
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
    const requestId = crypto.randomUUID();
    const showProgress = selected.length > 1;
    if (showProgress) setImportRun({ stage: "running", total: selected.length, completed: 0, failed: 0, currentName: "" });
    let polling = true;
    const pollProgress = async () => {
      try {
        const next = await pluginCommand<ImportProgress | null>("distribution.progress", { requestId });
        if (polling && next) setImportRun(old => old && old.stage !== "complete" ? { ...old, ...next, progressError: undefined } : old);
      } catch (e) {
        if (polling) setImportRun(old => old && old.stage !== "complete" ? { ...old, progressError: pluginError(e) } : old);
      }
      if (polling) timer = window.setTimeout(pollProgress, 350);
    };
    let timer = showProgress ? window.setTimeout(pollProgress, 250) : undefined;
    try {
      const result = await request<{ items: Outcome[] }>("distribution.apply", { token: preview.token, selected, allowDowngrade: downgrade, installOnly }, requestId);
      const installed = result.items.flatMap(item => item.plugin ? [item.plugin] : []);
      host.publishInstalled(installed);
      if (installed.length) onImported(installed);
      const cancelled = result.items.filter(item => item.error?.code === "CANCELLED").length;
      const failed = result.items.filter(item => item.plugin?.error || (item.error && item.error.code !== "CANCELLED")).length;
      token.current = null; setPreview(null); setReport(result.items); setUpdates([]);
      if (showProgress) setImportRun({ stage: "complete", total: result.items.length, completed: result.items.length - cancelled, failed,
        cancelled, installed: installed.length, currentName: "" });
    } catch (e) {
      setImportRun(null);
      throw e;
    } finally {
      polling = false;
      window.clearTimeout(timer);
    }
  });
  const saveSubscriptions = (previewToken: string, locations: string[]) => run(async () => {
    await request("subscriptions.save", { token: previewToken, locations });
    await host.refreshUpdates();
  });
  const locations = [...new Set(location.split(/\r?\n/).map(line => line.trim()).filter(Boolean))];
  const subscriptions = preview?.subscriptions.map(subscription => {
    const url = new URL(subscription.location);
    url.hash = "";
    const saved = host.updates.subscriptions.some(s => s.location === url.href && s.kind === subscription.kind);
    return { ...subscription, saved };
  }) ?? [];
  const unsavedLocations = subscriptions.filter(subscription => !subscription.saved).map(subscription => subscription.location);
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
        if (locations.length && !busy) void run(() => read({ locations }));
      }}>
        <textarea aria-label="来源地址" placeholder="每行一个网址、本地路径或分享链接" rows={3} spellCheck={false}
          value={location} onChange={e => setLocation(e.target.value)}
          data-tv-fill-blocked={busy || undefined} />
        <button disabled={busy || !locations.length}>读取</button>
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
      {subscriptions.length > 0 && <div className="hpp-distribution-buttons">
        {unsavedLocations.length > 1 && <button disabled={busy} onClick={() => void saveSubscriptions(preview.token, unsavedLocations)}>保存全部订阅（{unsavedLocations.length}）</button>}
        {subscriptions.map(subscription => <button key={subscription.location} disabled={busy || subscription.saved}
          onClick={() => void saveSubscriptions(preview.token, [subscription.location])}>
          {subscription.saved ? "已保存订阅" : "保存订阅"} · {subscription.name}
        </button>)}
      </div>}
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
    {!!report.length && <section className="hpp-distribution-results" aria-label="插件导入结果"><h3 ref={resultsTitle} tabIndex={-1}>导入结果</h3>{report.map(item => <p key={item.key} className={item.error || item.plugin?.error ? "hpp-danger" : "hpp-muted"}>
      {item.plugin?.meta.name || item.id || "文件"} · {item.error ? item.error.message : item.plugin?.error ? `已安装，初始化失败：${item.plugin.error.message}` : item.plugin?.enabled ? "已安装并启用" : "已安装，未启用"}
    </p>)}</section>}
    {!!updates.length && <section className="hpp-distribution-results" aria-label="插件更新检查结果"><h3>更新检查</h3>{updates.map((item, i) => <p className={item.status === "failed" ? "hpp-danger" : "hpp-muted"} key={item.id + i}>
      {plugins.find(p => p.meta.id === item.id)?.meta.name || item.id} · {item.error?.message || (item.status === "available" ? "有新版本，可在上方选择安装" : item.status === "noSource" ? "没有更新地址" : "已是最新版本")}
    </p>)}</section>}
    <section className="hpp-subscriptions" aria-label="插件订阅"><div className="hpp-section-title"><h2><IList size={18}/>插件订阅</h2><span>{host.updates.subscriptions.length} 个列表</span></div>
      {host.updates.subscriptions.length ? host.updates.subscriptions.map(subscription => <div className="hpp-subscription" key={subscription.id}><div><strong>{subscription.name}</strong><small>{subscription.location}</small>{subscription.description && <p>{subscription.description}</p>}</div>
        <button disabled={busy} onClick={() => void run(async () => { setUpdates([]); setReport([]); replacePreview(await request<Preview>("subscriptions.refresh", { id: subscription.id }), true); })}>刷新订阅 · {subscription.name}</button>
        <button disabled={busy} onClick={() => void run(async () => { await request("subscriptions.remove", { id: subscription.id }); await host.refreshUpdates(); })}>取消订阅 · {subscription.name}</button></div>) : <p className="hpp-muted">远程来源列表可在导入预览中保存为订阅。</p>}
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
    {importRun && <ImportProgressDialog progress={importRun} onStop={() => {
      if (importRun.stage !== "running") return;
      setImportRun({ ...importRun, stage: "stopping" });
      request.cancelAll();
    }} onClose={() => {
      setImportRun(null);
      window.requestAnimationFrame(() => resultsTitle.current?.focus());
    }} onViewInstalled={() => { setImportRun(null); onViewInstalled(); }}/>}
  </div>;
}
