import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ICpu, IBack, IPlus, IChevR } from "../icons";
import { pluginError, type InstalledPlugin } from "../plugins/client";
import type { Endpoint, Setting } from "../plugins/protocol";
import { usePluginRequests } from "../plugins/usePluginRequests";
import PluginForms from "../plugins/PluginForms";
import PluginDistribution from "../plugins/PluginDistribution";
import PluginConfigSync from "../plugins/PluginConfigSync";
import { useHost } from "../plugins/HostContext";
import { isMobile } from "../environment";
import { registerBackHandler } from "../back";
import "../plugins/cinema-management.css";
import { movedBefore } from "../plugins/HomeArrangement";
import { filterGroup, groupPlugins, SourceCheckLabel, sourceCheckLabels, SourceTypeLabel, sourceType, type SourceGroup } from "../plugins/sourceGroups";
import { canCheckSource, type SourceCheckProgress, type SourceCheckScope } from "../plugins/useSourceChecks";

type DetailSelection = Exclude<SourceCheckScope, { kind: "all" }>;

const statuses: Record<InstalledPlugin["status"], string> = { ready: "已就绪", unloaded: "待加载", failed: "运行失败", incompatible: "不兼容", disabled: "已停用" };
function ErrorMessage({ error }: { error: string }) { return error ? <div className="hpp-error" role="alert">{error}</div> : null; }
function SourceAddress({ address }: { address: string }) {
  const [message, setMessage] = useState("");
  const value = useRef<HTMLElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setMessage("已复制");
    } catch {
      const text = value.current;
      const selection = window.getSelection();
      if (!text || !selection) return;
      const range = document.createRange();
      range.selectNodeContents(text);
      selection.removeAllRanges();
      selection.addRange(range);
      setMessage("地址已选中");
    }
  }
  return <div className="source-address"><code ref={value} title={address}>{address}</code>
    <button type="button" onClick={() => void copy()}>{message || "复制地址"}</button>
  </div>;
}

function SourceCheckProgressView({ progress }: { progress: SourceCheckProgress }) {
  const { completed, total, running, stopped, activeIds, error } = progress;
  const label = running ? (stopped ? "正在停止 · 已检测" : "已检测") : (stopped ? "已停止 · 已检测" : "检测完成");
  return <div className="source-detail-progress">
    <div className="source-detail-progress-status" role="status">
      <strong>{label} {completed} / {total}</strong>
      {running && <span>正在检测 {activeIds.size} 个</span>}
    </div>
    {running && <progress aria-label="检测进度" max={total} value={completed}/>}
    <ErrorMessage error={error}/>
  </div>;
}

function SourceCheckAction({ scope, plugins, label, disabled, ownProgress }: {
  scope: DetailSelection; plugins: InstalledPlugin[]; label: string; disabled: boolean; ownProgress: SourceCheckProgress | null;
}) {
  const { sourceChecks: { progress, run, stop } } = useHost();
  if (ownProgress?.running) {
    return <button type="button" disabled={ownProgress.stopped} onClick={stop}
      aria-label={scope.kind === "group" ? "停止检测此组" : "停止检测此来源"}>
      {ownProgress.stopped ? "正在停止" : "停止检测"}
    </button>;
  }
  return <button type="button" className="primary" disabled={disabled || progress?.running}
    onClick={() => void run(plugins, scope)}>{label}</button>;
}

function SourceGroupDetail({ group, onSelectPlugin, onClose }: {
  group: SourceGroup; onSelectPlugin: (id: string) => void; onClose: () => void;
}) {
  const { sourceChecks: { progress } } = useHost();
  const ownProgress = progress?.scope.kind === "group" && progress.scope.key === group.key ? progress : null;
  const counts = { available: 0, review: 0, unavailable: 0, unchecked: 0 };
  const labels = { ...sourceCheckLabels, unchecked: "未检测" };
  const eligible = group.plugins.filter(canCheckSource);
  for (const plugin of eligible) counts[plugin.sourceCheck?.state ?? "unchecked"]++;

  return <section className="source-group-detail" aria-label="分组详情">
    <header className="source-group-detail-header">
      <div>
        <h2>{group.name}</h2>
        <p><SourceTypeLabel type={group.type}/> {group.plugins.length} 个插件 · {eligible.length} 个可检测</p>
      </div>
      <div className="source-group-detail-actions">
        <SourceCheckAction scope={{ kind: "group", key: group.key }} plugins={group.plugins} label="检测此组"
          disabled={!eligible.length} ownProgress={ownProgress}/>
        {!isMobile && <button type="button" onClick={onClose}>收起</button>}
      </div>
    </header>
    {group.address && <SourceAddress key={group.address} address={group.address}/>}
    {ownProgress && <SourceCheckProgressView progress={ownProgress}/>}
    <dl className="source-group-check-summary">
      {(["available", "review", "unavailable", "unchecked"] as const).map(state =>
        <div key={state}>
          <dt>{labels[state]}</dt>
          <dd className="source-check-label" data-state={state}>{counts[state]}</dd>
        </div>
      )}
    </dl>
    <h3>组内插件</h3>
    <ul className="source-group-detail-members">
      {group.plugins.map(plugin => <li key={plugin.meta.id}>
        <button type="button" onClick={() => onSelectPlugin(plugin.meta.id)}>
          <span className="source-group-member-name">{plugin.meta.name}</span>
          {progress?.activeIds.has(plugin.meta.id) ? <span className="source-check-label" data-state="running">检测中</span>
            : !plugin.enabled ? <span className="hpp-muted">已停用</span>
            : plugin.meta.kind === "resolver" ? <span className="hpp-muted">解析器</span>
            : plugin.sourceCheck ? <SourceCheckLabel check={plugin.sourceCheck}/>
            : <span className="hpp-muted">未检测</span>}
          <IChevR size={14}/>
        </button>
      </li>)}
    </ul>
  </section>;
}

export default function Plugins({onBack,focusId}: {onBack:()=>void;focusId?:string}) {
  const host=useHost();
  const plugins=host.plugins.filter(p=>host.prefs.mature||!p.meta.mature);
  return <div className={`hpp-page hpp-plugins-page refined-page cinema-management${isMobile ? " refined-mobile" : ""}`}><ErrorMessage error={host.error}/><PluginManagement plugins={plugins} reload={host.reload} focusId={focusId} onBack={onBack}/></div>;
}
function PluginManagement({ plugins, reload, focusId = "", onBack }: { plugins: InstalledPlugin[]; reload: () => Promise<void>; focusId?: string; onBack: () => void }) {
  const request = usePluginRequests();
  const { plugins: installedPlugins, prefs, setPrefs, sourceChecks } = useHost();
  const drag = useRef<{ id: string; kind: "source" | "resolver"; pointerId: number; startY: number; y: number; timer: number; active: boolean; targetId: string; after: boolean } | null>(null);
  const [dragging, setDragging] = useState<{ id: string; offsetY: number } | null>(null), [dropTarget, setDropTarget] = useState<{ id: string; edge: "before" | "after" } | null>(null);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<DetailSelection | null>(focusId ? { kind: "plugin", id: focusId } : null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [tab, setTab] = useState<"installed" | "import">("installed");
  useEffect(() => { if (focusId) { setSelection({ kind: "plugin", id: focusId }); setSyncOpen(false); setTab("installed"); } }, [focusId]);
  const perform = async (action: string, params: Record<string, unknown>) => { setBusy(true); setError(""); try { await request(action, params); await reload(); } catch (e) { setError(pluginError(e)); } finally { setBusy(false); } };
  const [filter,setFilter]=useState("");
  const [kindFilter,setKindFilter]=useState("all");
  const [expanded, setExpanded] = useState<Record<string, number>>({});
  const orderedPlugins = useMemo(() => [...plugins].sort((a,b) => {
    const ai=prefs.order.indexOf(a.meta.id), bi=prefs.order.indexOf(b.meta.id);
    return (ai<0?Number.MAX_SAFE_INTEGER:ai)-(bi<0?Number.MAX_SAFE_INTEGER:bi);
  }), [plugins,prefs.order]);
  const orderIds = (kind: "source" | "resolver") => installedPlugins
    .filter(p => (p.meta.kind === "resolver" ? "resolver" : "source") === kind)
    .map(p => p.meta.id)
    .sort((a,b) => {
      const ai=prefs.order.indexOf(a), bi=prefs.order.indexOf(b);
      return (ai<0?Number.MAX_SAFE_INTEGER:ai)-(bi<0?Number.MAX_SAFE_INTEGER:bi);
    });
  const commitOrder = (kind: "source" | "resolver", from: string, target: string, after: boolean) => {
    if (busy) return;
    const ids=orderIds(kind);
    let reordered=movedBefore(ids,from,target);
    if(after&&from!==target){reordered=reordered.filter(id=>id!==from);reordered.splice(reordered.indexOf(target)+1,0,from);}
    const sourceIds=kind==="source"?reordered:orderIds("source");
    const resolverIds=kind==="resolver"?reordered:orderIds("resolver");
    const installedIds=new Set(installedPlugins.map(p=>p.meta.id));
    setPrefs({order:[...sourceIds,...resolverIds,...prefs.order.filter(id=>!installedIds.has(id))]});
  };
  const clearDrag = () => {
    const current=drag.current;
    if(current)window.clearTimeout(current.timer);
    drag.current=null;setDragging(null);setDropTarget(null);
  };
  const beginDrag = (e: ReactPointerEvent<HTMLButtonElement>, id: string, kind: "source" | "resolver") => {
    if(e.button!==0||busy)return;
    e.preventDefault();
    const current={id,kind,pointerId:e.pointerId,startY:e.clientY,y:e.clientY,timer:0,active:false,targetId:id,after:false};
    drag.current=current;
    e.currentTarget.setPointerCapture(e.pointerId);
    current.timer=window.setTimeout(()=>{current.active=true;setDragging({id,offsetY:0});},280);
  };
  const moveDrag = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const current=drag.current;
    if(!current||current.pointerId!==e.pointerId)return;
    current.y=e.clientY;
    if(!current.active){
      if(Math.abs(e.clientY-current.startY)>8){window.clearTimeout(current.timer);drag.current=null;}
      return;
    }
    e.preventDefault();
    setDragging({id:current.id,offsetY:e.clientY-current.startY});
    const target=document.elementsFromPoint(e.clientX,e.clientY).map(element=>element.closest<HTMLElement>("[data-plugin-id]")).find(element=>element&&element.dataset.pluginId!==current.id&&element.dataset.pluginKind===current.kind);
    if(!target?.dataset.pluginId){current.targetId=current.id;current.after=false;setDropTarget(null);return;}
    const rect=target.getBoundingClientRect();
    current.targetId=target.dataset.pluginId;
    current.after=e.clientY>rect.top+rect.height/2;
    setDropTarget({id:current.targetId,edge:current.after?"after":"before"});
  };
  const endDrag = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const current=drag.current;
    if(current&&current.pointerId===e.pointerId&&current.active)commitOrder(current.kind,current.id,current.targetId,current.after);
    clearDrag();
  };
  const keyMove = (id: string, kind: "source" | "resolver", direction: -1 | 1) => {
    const ids=orderIds(kind), index=ids.indexOf(id), target=ids[index+direction];
    if(target)commitOrder(kind,id,target,direction<0);
  };
  const groups = useMemo(() => groupPlugins(orderedPlugins), [orderedPlugins]);
  const selectedPlugin = !syncOpen && selection?.kind === "plugin" ? plugins.find(p => p.meta.id === selection.id) : undefined;
  const selectedGroup = !syncOpen && selection?.kind === "group" ? groups.find(g => g.key === selection.key) : undefined;
  const parentGroup = selectedPlugin && groups.find(g => g.address && g.plugins.includes(selectedPlugin));
  const detailOpen = !!(selectedPlugin || selectedGroup || syncOpen);
  const showMobileDetail = isMobile && tab === "installed" && detailOpen;
  const closeDetail = () => syncOpen ? setSyncOpen(false) : setSelection(null);
  useEffect(() => {
    if (showMobileDetail) return registerBackHandler(() => { closeDetail(); return true; }, 20);
  }, [showMobileDetail, syncOpen]);
  const selectPlugin = (id: string) => { setSyncOpen(false); setSelection({ kind: "plugin", id }); };
  const selectGroup = (group: SourceGroup) => {
    setSyncOpen(false);
    setSelection({ kind: "group", key: group.key });
    setExpanded(old => old[group.key] ? old : { ...old, [group.key]: 20 });
  };
  const query = filter.trim().toLocaleLowerCase();
  const matchingGroups = groups.flatMap(group => {
    const matches = filterGroup(group, query, plugin => kindFilter === "all" || (plugin.meta.kind === "resolver" ? "resolver" : "source") === kindFilter);
    return matches.length ? [{ group, matches }] : [];
  });
  const checkable = orderedPlugins.filter(canCheckSource);
  const checkCounts = { available: 0, review: 0, unavailable: 0 };
  checkable.forEach(p => { if (p.sourceCheck) checkCounts[p.sourceCheck.state]++; });
  const progress = sourceChecks.progress;
  const pluginProgress = progress?.scope.kind === "plugin" && progress.scope.id === selectedPlugin?.meta.id ? progress : null;
  const checkSummary = checkCounts.available + checkCounts.review + checkCounts.unavailable > 0
    ? `${checkCounts.available} 可浏览 · ${checkCounts.review} 待复测 · ${checkCounts.unavailable} 失效`
    : "抽查来源目录和首屏内容";

  function renderPlugin(p: InstalledPlugin, showType: boolean) {
    const kind = p.meta.kind === "resolver" ? "resolver" : "source";
    const check = p.enabled && p.status === "ready" ? p.sourceCheck : undefined;
    const checking = progress?.activeIds.has(p.meta.id);
    const configuredEnabled = p.configuredEnabled ?? p.enabled;
    return <article data-plugin-id={p.meta.id} data-plugin-kind={kind} className={`hpp-plugin ${selectedPlugin?.meta.id===p.meta.id?"is-selected":""} ${dragging?.id===p.meta.id?"is-dragging":""} ${dropTarget?.id===p.meta.id?`is-drop-${dropTarget.edge}`:""}`} style={dragging?.id===p.meta.id?({"--plugin-drag-y":`${dragging.offsetY}px`} as CSSProperties):undefined} key={p.meta.id}>
      <button className="hpp-plugin-heading plugin-select" aria-label={"查看 "+p.meta.name+" 的设置与日志"} aria-pressed={selectedPlugin?.meta.id===p.meta.id} onClick={() => selectPlugin(p.meta.id)}>
        {showType && <span className="hpp-plugin-icon refined-glyph">{p.meta.name.slice(0,1)}</span>}
        <div><h3 title={p.meta.name}>{p.meta.name}</h3><p className="source-plugin-meta">
          {checking ? <span className="source-check-label" data-state="running">检测中</span>
            : check ? <SourceCheckLabel check={check}/> : <span>v{p.meta.version} · {kind==="resolver"?"解析器":"内容源"}</span>}
          {p.groupEnabled === false && configuredEnabled && <span className="hpp-muted">随组停用</span>}
          {showType && <SourceTypeLabel type={sourceType(p)}/>}
          {!check && !checking && <span className={`plugin-source-status ${p.status}`}>{statuses[p.status]}</span>}
        </p></div>
      </button>
      <button type="button" className="plugin-enable-switch" role="switch" aria-checked={configuredEnabled} aria-label={"启用 "+p.meta.name} disabled={busy} onClick={()=>void perform("enable",{id:p.meta.id,enabled:!configuredEnabled})}><span/></button>
      <button className="plugin-reorder-handle" aria-label={`长按拖动 ${p.meta.name} 排序`} title="长按拖动排序；键盘可用上下方向键" disabled={busy} onPointerDown={e=>beginDrag(e,p.meta.id,kind)} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={clearDrag} onLostPointerCapture={clearDrag} onKeyDown={e=>{if(e.key==="ArrowUp"||e.key==="ArrowDown"){e.preventDefault();keyMove(p.meta.id,kind,e.key==="ArrowUp"?-1:1);}}}>⠿</button>
    </article>;
  }
  return <><header className="hpp-header cinema-management-header"><button className="cinema-management-back" aria-label="返回" onClick={showMobileDetail ? closeDetail : onBack}><IBack size={20}/></button><h1>{showMobileDetail ? selectedPlugin?.meta.name ?? selectedGroup?.name ?? "插件中心" : "插件中心"}</h1>{isMobile&&!showMobileDetail&&tab==="installed"&&<button className="plugin-mobile-import" aria-label="导入插件" onClick={()=>setTab("import")}><IPlus size={22}/></button>}</header><nav className="hpp-provider-tabs" aria-label="插件中心分栏" hidden={showMobileDetail}>
    <div className="plugin-management-segments">
      <button aria-pressed={tab === "installed"} onClick={() => setTab("installed")}>{isMobile?`已安装 ${plugins.length}`:`已安装插件 (${plugins.length})`}</button>
      <button aria-pressed={tab === "import"} onClick={() => setTab("import")}>{isMobile?"导入与订阅":"导入与列表订阅"}</button>
    </div>
    <button className="primary plugin-quick-import" onClick={()=>{setTab("import");requestAnimationFrame(()=>document.querySelector<HTMLInputElement>(".hpp-distribution-location input")?.focus());}}><IPlus size={15}/>快速导入</button>
  </nav><div className="hpp-scroll"><div className="hpp-content">
    <div hidden={tab !== "import"} className="plugin-import-layout"><PluginDistribution plugins={plugins} reload={reload} /></div>
    <div hidden={tab !== "installed"}>
    <div className={`refined-plugin-workspace${detailOpen ? " has-selection" : ""}`}><div className="refined-plugin-list">
    <div className="source-management-tools">
      <div className="source-scan"><button type="button" className="primary" disabled={progress?.running ? progress.stopped : !checkable.length}
        onClick={() => progress?.running ? sourceChecks.stop() : void sourceChecks.run(checkable, { kind: "all" })}>
        {progress?.running ? progress.stopped ? "正在停止" : "停止检测" : "一键检测"}
      </button>
      {progress?.running && <progress aria-label="来源检测进度" max={progress.total} value={progress.completed}/>}
      <button type="button" className="plugin-sync-trigger" aria-expanded={syncOpen} aria-controls={syncOpen ? "plugin-config-sync" : undefined} onClick={() => setSyncOpen(open => !open)}>WebDAV 同步</button>
      </div>
      <p className="source-scan-summary" role="status">{progress?.running ? `已检测 ${progress.completed} / ${progress.total} · 正在检测 ${progress.activeIds.size} 个` : (progress?.stopped ? "已停止 · " : "") + checkSummary}</p>
      {progress?.error && <ErrorMessage error={progress.error}/>}
      <input className="refined-plugin-filter" type="search" aria-label="查找来源或订阅" placeholder="查找来源或订阅" value={filter} onChange={e=>setFilter(e.target.value)}/>
    </div>
    <nav className="plugin-kind-tabs" aria-label="插件类型">{[["all","全部"],["source","内容源"],["resolver","解析器"]].map(([id,label])=><button key={id} aria-pressed={kindFilter===id} onClick={()=>setKindFilter(id)}>{label} <small>{plugins.filter(p=>id==="all"||(p.meta.kind==="resolver"?"resolver":"source")===id).length}</small></button>)}</nav>
    <ErrorMessage error={error} />

    {!plugins.length && <div className="hpp-empty"><ICpu size={40}/><h2>还没有安装插件</h2><p>导入数据源开始观看，或添加解析器拓展播放能力。</p><button className="primary" onClick={() => setTab("import")}>导入插件</button></div>}
    {!!plugins.length && !matchingGroups.length && <p className="hpp-muted">没有匹配的来源或订阅。</p>}
    <div className="hpp-installed source-roster">{matchingGroups.map(({ group, matches }) => {
      const [plugin] = group.plugins;
      if (!group.address) {
        const address = plugin.origin?.location;
        return <div className="source-roster-entry" key={group.key}>{renderPlugin(plugin, true)}{address && <SourceAddress address={address}/>}</div>;
      }
      const open = !!query || !!expanded[group.key];
      const visible = expanded[group.key] || 20;
      const groupEnabled = plugin.groupEnabled ?? true;
      const enabled = group.plugins.filter(p => p.enabled).length;
      const unavailable = group.plugins.filter(p => p.enabled && p.sourceCheck?.state === "unavailable").length;
      return <section className="source-roster-entry" key={group.key}>
        <div className="source-group-header">
          <button type="button" className="source-group-heading" aria-label={group.name} aria-pressed={selectedGroup?.key === group.key}
            onClick={() => selectGroup(group)}>
            <strong title={group.name}>{group.name}</strong>
            <span className="source-group-total"><SourceTypeLabel type={group.type}/>
              {groupEnabled ? `${enabled} / ${group.plugins.length} 已启用${unavailable ? ` · ${unavailable} 失效` : ""}` : "整组已停用"}
            </span>
          </button>
          <button type="button" className="source-group-expand" aria-expanded={open} disabled={!!query}
            aria-label={`${open ? "收起" : "展开"} ${group.name}`}
            onClick={() => setExpanded(old => ({ ...old, [group.key]: open ? 0 : 20 }))}><IChevR size={14}/></button>
          <button type="button" className="plugin-enable-switch" role="switch" aria-checked={groupEnabled} aria-label={`启用 ${group.name} 插件组`} disabled={busy}
            onClick={() => void perform("groups.enable", { id: plugin.meta.id, enabled: !groupEnabled })}><span/></button>
        </div>
        <SourceAddress address={group.address}/>
        {open && <div className="source-group-members">{matches.slice(0, visible).map(p => renderPlugin(p, false))}
          {matches.length > visible && <button className="source-more" onClick={() => setExpanded(old => ({ ...old, [group.key]: visible + 20 }))}>显示更多（{visible} / {matches.length}）</button>}
        </div>}
      </section>;
    })}</div>
    </div><aside className="refined-plugin-detail">{syncOpen ? <PluginConfigSync busy={busy} setBusy={setBusy}/>
      : selectedGroup ? <SourceGroupDetail group={selectedGroup} onSelectPlugin={selectPlugin} onClose={closeDetail}/>
      : selectedPlugin ? <section aria-label="插件详情">
      <div className="plugin-overview"><span className="refined-glyph">{selectedPlugin.meta.name.slice(0,1)}</span><div>
        <h2>{selectedPlugin.meta.name} <small>v{selectedPlugin.meta.version}</small></h2>
        <p>{selectedPlugin.meta.id} · {statuses[selectedPlugin.status]} <SourceTypeLabel type={sourceType(selectedPlugin)}/></p>
        <p>{selectedPlugin.meta.description}</p>
        {parentGroup ? <button type="button" className="source-parent-group" aria-label={`查看分组 ${parentGroup.name}`}
          onClick={() => selectGroup(parentGroup)}>{parentGroup.name}</button>
          : <small>{selectedPlugin.origin?.manifestName||selectedPlugin.source||"粘贴代码"}</small>}
      </div><button type="button" onClick={closeDetail}>收起</button></div>
      <ErrorMessage error={selectedPlugin.error?.message||""}/>
      {selectedPlugin.meta.kind !== "resolver" && <>
        <div className="source-check-detail">
          <div>
            <h3>来源检测</h3>
            {!selectedPlugin.enabled ? <p>启用插件后可检测</p>
              : progress?.activeIds.has(selectedPlugin.meta.id) ? <span className="source-check-label" data-state="running">检测中</span>
              : selectedPlugin.sourceCheck ? <SourceCheckLabel check={selectedPlugin.sourceCheck}/> : <span className="hpp-muted">未检测</span>}
            {selectedPlugin.enabled && selectedPlugin.sourceCheck?.reason && <p>{selectedPlugin.sourceCheck.reason}</p>}
          </div>
          <SourceCheckAction scope={{ kind: "plugin", id: selectedPlugin.meta.id }} plugins={[selectedPlugin]}
            label={selectedPlugin.sourceCheck ? "复测来源" : "检测来源"} disabled={!canCheckSource(selectedPlugin)} ownProgress={pluginProgress}/>
        </div>
        {pluginProgress && <SourceCheckProgressView progress={pluginProgress}/>}
      </>}
      <PluginOptions key={selectedPlugin.meta.id+selectedPlugin.revision} plugin={selectedPlugin} reload={reload}>
        <section className="plugin-maintenance"><h3>版本维护</h3>{selectedPlugin.enabled&&selectedPlugin.status!=="ready"&&<button disabled={busy} onClick={()=>void perform("retry",{id:selectedPlugin.meta.id})}>重试初始化</button>}{selectedPlugin.canRestore&&<button disabled={busy} onClick={()=>void perform("restore",{id:selectedPlugin.meta.id})}>恢复上一可用版本</button>}<button onClick={()=>setTab("import")}>插件更新与订阅</button><button className="danger" disabled={busy} onClick={()=>{if(window.confirm("移除「"+selectedPlugin.meta.name+"」及其本地存储与 Cookie？"))void perform("remove",{id:selectedPlugin.meta.id});}}>移除插件</button></section>
      </PluginOptions>
    </section> : <div className="hpp-empty"><ICpu size={32}/><h2>插件详情</h2><p>从左侧选择插件或分组。</p></div>}</aside></div>
    </div>
  </div></div></>;
}

function PluginOptions({ plugin: p, reload, children }: { plugin: InstalledPlugin; reload: () => Promise<void>; children?: ReactNode }) {
  const request = usePluginRequests();
  const [settings, setSettings] = useState<Record<string, unknown>>({}), [endpoints, setEndpoints] = useState<Endpoint[]>([]), [logs, setLogs] = useState<unknown[]>([]), [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [probes, setProbes] = useState<{id:string;url:string;ok:boolean;latencyMs:number;status?:number;error?:string}[]>([]);
  const [settingsLoaded, setSettingsLoaded] = useState(false), [notice, setNotice] = useState("");
  const canUseEndpoints = p.enabled && p.methods.includes("endpoints.list");
  useEffect(() => {
    void request<Record<string, unknown>>("settings.get", { id: p.meta.id }).then(values => { setSettings(values); setSettingsLoaded(true); }).catch(e => setError(pluginError(e)));
  }, [p.meta.id]);
  useEffect(() => {
    if (canUseEndpoints) void request<Endpoint[]>("endpoint.list", { id: p.meta.id, refresh: false }).then(setEndpoints).catch(e => setError(pluginError(e)));
  }, [p.meta.id, canUseEndpoints, request]);
  const update = async (action: string, data: Record<string, unknown>) => {
    setBusy(true); setError(""); setNotice(""); try { await request(action, { id: p.meta.id, ...data }); await reload(); setNotice("设置已保存"); } catch (e) { setError(pluginError(e)); } finally { setBusy(false); }
  };
  return <div className="hpp-options"><ErrorMessage error={error} />
    <div className="plugin-forms-column"><PluginForms plugin={p} /></div><div className="plugin-options-column">
    {p.meta.settings?.map(s => <div className="hpp-setting" key={s.key}><label htmlFor={`setting-${s.key}`}>{s.label}<small>{s.description}</small></label><SettingInput setting={s} value={settings[s.key]} disabled={busy || !settingsLoaded} onChange={v => setSettings(old => ({ ...old, [s.key]: v }))} /><button disabled={busy || !settingsLoaded} onClick={() => void update("settings.set", { key: s.key, value: settings[s.key] })}>保存</button></div>)}
    {notice && <p role="status" className="hpp-muted">{notice}</p>}
    {canUseEndpoints && !!endpoints.length && <label className="hpp-setting">站点线路<select value={p.endpoint?.id || ""} disabled={busy} onChange={e => void update("endpoint.set", { endpointId: e.target.value })}>{endpoints.map(e => <option value={e.id} key={e.id}>{e.label || e.id} · {e.url}</option>)}</select></label>}
    {canUseEndpoints && <div className="hpp-distribution-buttons"><button disabled={busy} onClick={() => {
      setBusy(true); setError(""); void request<Endpoint[]>("endpoint.list", {id:p.meta.id,refresh:true}).then(async r=>{setEndpoints(r);setProbes([]);await reload();}).catch(e=>setError(pluginError(e))).finally(()=>setBusy(false));
    }}>刷新站点线路</button><button disabled={busy} onClick={() => {
      setBusy(true);setError("");void request<typeof probes>("endpoint.probe", {id:p.meta.id}).then(setProbes).catch(e=>setError(pluginError(e))).finally(()=>setBusy(false));
    }}>探测站点线路</button></div>}
    {!!probes.length && <ul className="hpp-probes">{probes.map(result=><li key={result.id}>{endpoints.find(e=>e.id===result.id)?.label||result.id} · {result.ok?`可达 · ${result.latencyMs} ms`:result.error||`HTTP ${result.status}`}</li>)}</ul>}
    <button onClick={() => void request<unknown[]>("logs", { id: p.meta.id }).then(setLogs).catch(e => setError(pluginError(e)))}>读取运行日志</button>
    {!!logs.length && <pre className="hpp-logs">{logs.map(x => JSON.stringify(x)).join("\n")}</pre>}{children}</div>
  </div>;
}
function SettingInput({ setting: s, value, disabled, onChange }: { setting: Setting; value: unknown; disabled: boolean; onChange: (v: unknown) => void }) {
  const id = `setting-${s.key}`;
  if (s.type === "switch") return <input id={id} type="checkbox" disabled={disabled} checked={value === true} onChange={e => onChange(e.target.checked)} />;
  if (s.type === "select") return <select id={id} disabled={disabled} value={String(value ?? "")} onChange={e => onChange(e.target.value)}>{s.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
  return <input id={id} type={s.type === "number" ? "number" : s.type === "password" ? "password" : "text"} disabled={disabled} placeholder={s.placeholder} min={s.min} max={s.max} value={String(value ?? "")} onChange={e => onChange(s.type === "number" ? Number(e.target.value) : e.target.value)} />;
}
