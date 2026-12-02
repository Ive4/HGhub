import { useEffect, useRef, useState } from "react";
import { pluginCommand, pluginError } from "./client";
import { useHost } from "./HostContext";

type Credentials = { url: string; username: string; password: string };
type SyncMode = "merge" | "overwrite";
interface UploadDraft {
  token: string;
  exists: boolean;
  addedGroups: number;
  keptGroups: number;
}
interface DownloadPreview {
  token: string;
  enabled: { id: string; name: string; enabled: boolean }[];
  groups: { name: string; enabled: boolean }[];
  settings: { id: string; name: string; count: number }[];
  subscriptions: string[];
  updatedSubscriptions?: string[];
  removedSubscriptions: string[];
  missing: string[];
  orderChanged: boolean;
}
type Preview = ({ kind: "upload"; mode: SyncMode } & Omit<UploadDraft, "exists">) | ({ kind: "download" } & DownloadPreview);
const operationLabels = {
  test: "正在测试连接…",
  prepare: "正在检查远端备份…",
  upload: "正在上传配置…",
  download: "正在拉取配置…",
  apply: "正在应用配置…",
};
const connectionKey = "hpp.webdav.connection";
const nutstoreRoot = "https://dav.jianguoyun.com/dav/";
const defaultDirectory = nutstoreRoot + "HGhub/";

function readCredentials(): Credentials {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(connectionKey) ?? "null");
    if (saved && typeof saved === "object" && "url" in saved && "username" in saved
      && typeof saved.url === "string" && typeof saved.username === "string") {
      return { url: saved.url, username: saved.username, password: "" };
    }
  } catch { /* WebDAV remains usable for this session when local storage is unavailable. */ }
  return { url: defaultDirectory, username: "", password: "" };
}

function discard(token: string) {
  void pluginCommand("sync.discard", { token }).catch(() => {});
}

export default function PluginConfigSync({ busy, setBusy }: { busy: boolean; setBusy: (busy: boolean) => void }) {
  const { prefs, setPluginOrder } = useHost();
  const [credentials, setCredentials] = useState(readCredentials);
  const [connected, setConnected] = useState(false);
  const [mode, setMode] = useState<SyncMode>("merge");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [operation, setOperation] = useState<keyof typeof operationLabels | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const mounted = useRef(true);
  const token = useRef<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const previewTitle = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    mounted.current = true;
    title.current?.focus();
    return () => {
      mounted.current = false;
      if (token.current) discard(token.current);
    };
  }, []);
  useEffect(() => { if (preview) previewTitle.current?.focus(); }, [preview]);

  function showPreview(next: Preview) {
    if (!mounted.current) {
      discard(next.token);
      return;
    }
    token.current = next.token;
    setPreview(next);
  }

  function clearPreview() {
    token.current = null;
    setPreview(null);
  }

  function discardPreview() {
    if (token.current) discard(token.current);
    clearPreview();
  }

  function cancelPreview() {
    discardPreview();
    title.current?.focus();
  }

  function changeCredential(key: keyof Credentials, value: string) {
    discardPreview();
    setCredentials(old => ({ ...old, [key]: value }));
    setConnected(false);
    setNotice("");
    setError("");
  }

  function changeMode(next: SyncMode) {
    discardPreview();
    setMode(next);
    setNotice("");
    setError("");
  }

  async function run(next: keyof typeof operationLabels, work: () => Promise<void>) {
    setBusy(true);
    setOperation(next);
    setNotice("");
    setError("");
    try { await work(); }
    catch (e) { setError(pluginError(e)); }
    finally {
      setOperation(null);
      setBusy(false);
    }
  }

  const connection = { ...credentials, url: credentials.url.trim() };
  const usesNutstore = connection.url.startsWith(nutstoreRoot);
  const testConnection = () => run("test", async () => {
    setConnected(false);
    await pluginCommand("sync.test", { ...connection, createDirectory: connection.url === defaultDirectory });
    setConnected(true);
    try {
      localStorage.setItem(connectionKey, JSON.stringify({ url: connection.url, username: connection.username }));
      setNotice("连接成功");
    } catch { setNotice("连接成功。此设备无法保存 WebDAV 目录和用户名。"); }
  });

  async function upload(draftToken: string) {
    setOperation("upload");
    await pluginCommand("sync.upload", { token: draftToken });
    setNotice("已上传本机插件配置");
  }

  const startUpload = () => run("prepare", async () => {
    const { exists, ...draft } = await pluginCommand<UploadDraft>("sync.upload.prepare", { ...connection, order: prefs.order, mode });
    if (exists) {
      showPreview({ kind: "upload", mode, ...draft });
    } else {
      await upload(draft.token);
    }
  });

  const download = () => run("download", async () => {
    const draft = await pluginCommand<DownloadPreview>("sync.download", { ...connection, order: prefs.order, mode });
    showPreview({ ...draft, kind: "download" });
  });

  const hasChanges = preview?.kind === "download" && (
    preview.orderChanged || [preview.enabled, preview.groups, preview.settings, preview.subscriptions, preview.updatedSubscriptions, preview.removedSubscriptions]
      .some(changes => !!changes?.length)
  );
  const canTransfer = connected && !busy && !preview;

  return <section id="plugin-config-sync" className="plugin-config-sync" aria-label="WebDAV 同步">
    <h2 ref={title} tabIndex={-1}>WebDAV 同步</h2>
    <form autoComplete="off" onSubmit={event => { event.preventDefault(); if (!busy && !preview && connection.url) void testConnection(); }}>
      <label>WebDAV 地址<input type="url" placeholder={defaultDirectory} value={credentials.url} disabled={busy} required
        onChange={event => changeCredential("url", event.target.value)}/></label>
      <label>{usesNutstore ? "坚果云账号邮箱" : "WebDAV 账号"}<input type={usesNutstore ? "email" : "text"} value={credentials.username}
        disabled={busy} required={usesNutstore} onChange={event => changeCredential("username", event.target.value)}/></label>
      <label>{usesNutstore ? "坚果云第三方应用密码" : "WebDAV 密码"}<input type="password" value={credentials.password}
        disabled={busy} required={usesNutstore} onChange={event => changeCredential("password", event.target.value)}/></label>
      <fieldset className="hpp-import-type plugin-sync-mode" disabled={busy} aria-describedby="plugin-sync-mode-description">
        <legend>同步方式</legend>
        <label><input type="radio" name="webdav-sync-mode" value="merge" checked={mode === "merge"} onChange={() => changeMode("merge")}/>合并</label>
        <label><input type="radio" name="webdav-sync-mode" value="overwrite" checked={mode === "overwrite"} onChange={() => changeMode("overwrite")}/>覆盖</label>
        <p id="plugin-sync-mode-description">{mode === "merge"
          ? "保留两端独有的配置。同一项上传时以本机为准，应用拉取结果时以远端为准。"
          : "上传会替换远端备份。应用拉取结果会覆盖本机匹配的配置，并移除备份未包含的可同步订阅。"}</p>
      </fieldset>
      <div className="hpp-distribution-buttons">
        <button type="submit" disabled={busy || !!preview || !connection.url}>测试连接</button>
        <button type="button" disabled={!canTransfer} onClick={() => void startUpload()}>上传本机配置</button>
        <button type="button" className="primary" disabled={!canTransfer} onClick={() => void download()}>拉取配置并预览</button>
      </div>
    </form>
    {error && <p className="hpp-error" role="alert">{error}</p>}
    <p role="status">{operation ? operationLabels[operation] : notice || (connected ? "连接成功" : error ? "" : "待测试连接")}</p>
    {preview?.kind === "upload" && <div className="plugin-sync-preview">
      <h3 ref={previewTitle} tabIndex={-1}>{preview.mode === "merge" ? "合并到远端" : "覆盖远端配置"}</h3>
      <p>{preview.mode === "merge" ? "将本机插件配置合并到远端备份。同一项以本机为准。"
        : "用刚刚准备的本机插件配置替换 WebDAV 备份。远端独有的插件组将从备份中移除。"}</p>
      {preview.mode === "merge" && preview.addedGroups + preview.keptGroups > 0 && <ul>
        {preview.addedGroups > 0 && <li>新增 {preview.addedGroups} 个本机插件组</li>}
        {preview.keptGroups > 0 && <li>保留 {preview.keptGroups} 个远端独有插件组</li>}
      </ul>}
      <div className="hpp-distribution-buttons">
        <button type="button" className="primary" disabled={busy} onClick={() => {
          clearPreview();
          void run("upload", () => upload(preview.token));
        }}>确认上传</button>
        <button type="button" disabled={busy} onClick={cancelPreview}>取消</button>
      </div>
    </div>}
    {preview?.kind === "download" && <div className="plugin-sync-preview">
      <h3 ref={previewTitle} tabIndex={-1}>应用前预览</h3>
      {hasChanges ? <ul>
        {preview.groups.map((group, index) => <li key={index}>{group.enabled ? "启用" : "停用"}插件组 · {group.name}</li>)}
        {preview.enabled.map(plugin => <li key={"enabled-" + plugin.id}>{plugin.enabled ? "启用" : "停用"}插件 · {plugin.name}</li>)}
        {preview.settings.map(plugin => <li key={"settings-" + plugin.id}>更新 {plugin.name} 的 {plugin.count} 项设置</li>)}
        {preview.subscriptions.map(url => <li key={"add-" + url}>新增订阅 · {url}</li>)}
        {preview.updatedSubscriptions?.map(url => <li key={"update-" + url}>更新订阅类型 · {url}</li>)}
        {preview.removedSubscriptions.map(url => <li key={"remove-" + url}>移除订阅 · {url}</li>)}
        {preview.orderChanged && <li>调整插件顺序</li>}
      </ul> : <p>没有可应用的变更。</p>}
      {!!preview.missing.length && <>
        <p>本机未安装的插件 · {preview.missing.join("、")}</p>
        <p>手动安装这些插件后，可以再次拉取配置。</p>
      </>}
      <div className="hpp-distribution-buttons">
        <button type="button" className="primary" disabled={busy || !hasChanges} onClick={() => {
          clearPreview();
          void run("apply", async () => {
            const previousOrder = prefs.order;
            const { order } = await pluginCommand<{ order?: string[] }>("sync.apply", { token: preview.token, order: previousOrder });
            if (order) setPluginOrder(previousOrder, order);
            setNotice("已应用远端插件配置");
          });
        }}>应用到本机</button>
        <button type="button" disabled={busy} onClick={cancelPreview}>取消</button>
      </div>
    </div>}
    <details open>
      <summary>同步范围</summary>
      <p>插件组和单项开关、插件顺序、不含凭据或查询参数的远程订阅地址，以及可同步的开关、数字和选项类插件设置。</p>
    </details>
  </section>;
}
