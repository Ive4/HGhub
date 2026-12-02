import { useEffect, useLayoutEffect, useRef } from "react";
import { useStore, type Tab } from "./store";
import { isMobile, isTv } from "./environment";
import { useTvNavigation } from "./tvNavigation";
import { MainNavigation, DesktopTitleBar } from "./components/DesktopChrome";
import ResizeHandles from "./components/ResizeHandles";
import Plugins from "./pages/Plugins";
import { HostProvider, useHost } from "./plugins/HostContext";
import { BrowseFrame, PluginRecommendations, PluginCategory, PluginSearch } from "./plugins/BrowsePages";
import PluginMediaDetail from "./plugins/PluginMediaDetail";
import LibraryPage from "./plugins/LibraryPage";
import ApplicationSettings from "./plugins/ApplicationSettings";
import SectionPage from "./plugins/SectionPage";
import LivePage from "./plugins/LivePage";
import ArticlePage, { ArticleList } from "./plugins/ArticlePage";
import FeedPage from "./plugins/FeedPage";
import type { SourceStart } from "./plugins/sourceMatching";
import { pendingUpdates } from "./plugins/updateClient";
import "./plugins/plugins.css";
import "./plugins/shell.css";
import "./plugins/legacy-adapter.css";
import "./plugins/watch-experience.css";
import "./plugins/refined-pages.css";
import "./components/glass-navigation.css";
import "./components/interaction-motion.css";
import "./styles/android-tv.css";
import ImmersiveHome from "./plugins/ImmersiveHome";
import { runBack } from "./back";
import { animateEntrance, dialogTransform, MOTION_PRESETS, pointerMotion } from "./motion";
import { addPluginListener, invoke } from "@tauri-apps/api/core";
const tabOrder: readonly Tab[] = ["home", "search", "category", "profile"];
export default function App() { return <HostProvider><Application/></HostProvider>; }
function Application() {
  const app=useStore(),host=useHost(),top=app.stack[app.stack.length-1];
  const canvasPage = top?.kind === "media" ? app.stack[app.stack.length - 2] : top;
  const sharedCanvas = !!canvasPage || app.tab !== "home";
  const showMobileNav = isMobile && !isTv && (!top || top.kind === "settings") && !app.fs && !app.clean && !app.watching;
  const motion = MOTION_PRESETS[app.motionLevel];
  const root = useRef<HTMLDivElement>(null);
  useTvNavigation(root);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const mediaOpener = useRef<HTMLButtonElement | null>(null);
  const previousRoute = useRef({ tab: app.tab, top, depth: app.stack.length });
  useLayoutEffect(() => {
    const previous = previousRoute.current;
    const depth = app.stack.length;
    previousRoute.current = { tab: app.tab, top, depth };
    if ((previous.top?.key ?? previous.tab) === (top?.key ?? app.tab)) return;
    if (top?.kind === "media") {
      if (previous.top?.kind !== "media") mediaOpener.current = trigger.current;
      return;
    }
    if (previous.top?.kind === "media") {
      mediaOpener.current?.focus({ preventScroll: true });
      mediaOpener.current = null;
      return;
    }
    const surface = root.current!.querySelector<HTMLElement>("[data-route-surface]");
    if (!surface) return;
    const preset = pointerMotion(surface);
    if (!preset) return;
    const stacked = !!(previous.top || top);
    const direction = stacked ? (depth < previous.depth ? -1 : 1)
      : (tabOrder.indexOf(app.tab) < tabOrder.indexOf(previous.tab) ? -1 : 1);
    const animation = animateEntrance(surface, { preset, effect: "page", direction });
    return () => animation.cancel();
  }, [app.motionLevel, app.tab, app.stack, top]);
  const backRef=useRef(()=>{});
  backRef.current=()=>{if(runBack(10))return;if(app.fs){app.setFs(false);return;}if(document.fullscreenElement){void document.exitFullscreen();return;}if(runBack())return;if(app.stack.length)app.pop();else if(app.tab!=="home")app.setTab("home");else void invoke("plugin:app|exit",{code:0}).catch(()=>{});};
  useEffect(()=>{if(app.platform!=="android")return;let disposed=false;let listener:{unregister:()=>Promise<void>}|undefined;void addPluginListener("app","back-button",()=>backRef.current()).then(l=>{if(disposed)void l.unregister();else listener=l;}).catch(()=>{});return()=>{disposed=true;void listener?.unregister();};},[app.platform]);
  const manage=(focusId?:string)=>{host.clearAuth();app.push({kind:"plugins",focusId});};
  const open=(pluginId:string,mediaId:string)=>app.push({kind:"media",pluginId,mediaId});
  useEffect(()=>{const fn=(e:KeyboardEvent)=>{
    root.current!.dataset.input = "keyboard";
    if(isTv && e.key==="Escape" && !e.defaultPrevented){e.preventDefault();backRef.current();return;}
    const target=e.target as HTMLElement;
    if(e.defaultPrevented||document.querySelector("dialog[open]")||target.closest("input,textarea,select,[contenteditable=true],[role=dialog]"))return;
    if(e.key==="Escape"){if(runBack(10)){e.preventDefault();return;}if(app.fs){e.preventDefault();app.setFs(false);return;}if(document.fullscreenElement){e.preventDefault();void document.exitFullscreen();return;}if(runBack()){e.preventDefault();return;}app.pop();}
    else if(e.key==="/"){e.preventDefault();app.setTab("search");}
    else if(!e.repeat&&e.key==="5")app.openSettings();
    else if(!e.repeat&&["1","2","3","4"].includes(e.key))app.setTab(tabOrder[Number(e.key)-1]);
  };window.addEventListener("keydown",fn);return()=>window.removeEventListener("keydown",fn);},[app.pop,app.setTab,app.openSettings,app.fs]);
  return <div ref={root} className={`absolute inset-0 flex flex-col bg-canvas win-root plat-${app.platform}`} data-shared-canvas={sharedCanvas || undefined} data-card-columns={app.cardColumns || undefined}
    data-tv={isTv || undefined}
    data-motion-level={app.motionLevel}
    onClickCapture={event => {
      event.currentTarget.dataset.input = event.detail > 0 ? "pointer" : "keyboard";
      trigger.current = event.target instanceof Element ? event.target.closest("button") : null;
    }}
    style={{
      "--hg-button-motion": `${motion.button}ms`,
      "--hg-page-motion": `${motion.page}ms`,
      "--hg-dialog-enter": `${motion.dialogEnter}ms`,
      "--hg-dialog-exit": `${motion.dialogExit}ms`,
      "--hg-dialog-opacity": motion.opacity,
      "--hg-dialog-transform": dialogTransform(motion),
      ...(isMobile?{"--sat":"max(env(safe-area-inset-top), 12px)","--sab":"max(env(safe-area-inset-bottom), 16px)"}:{}),
      ...(app.cardColumns?{"--hg-card-cols":app.cardColumns}:{}),
    } as React.CSSProperties}>
    {!isMobile&&!app.watching&&<DesktopTitleBar/>}
    {isTv&&<header className="hg-tv-header" hidden={!!top || app.watching}><span className="hg-tv-brand"><img src="/logo.svg" alt=""/>HGhub</span><MainNavigation tv onManage={()=>manage()}/></header>}
    <div className="relative flex-1 min-h-0 flex"><main className={`relative flex-1 min-w-0 overflow-hidden win-main ${app.watching?"is-watching-main":app.theater?"is-theater-main":""}`}>
      <div className="absolute inset-0" data-route-surface={app.tab==="home"&&!top||undefined} inert={app.tab!=="home"||!!top} hidden={app.tab!=="home"||!!top} style={{bottom:isMobile&&!isTv&&!top&&!app.fs&&!app.clean&&!app.watching?"var(--hg-mobile-dock-space)":0}}>
        <ImmersiveHome active={app.tab==="home"&&!top} open={open} manage={manage} settings={app.openSettings}/>
      </div>
      <div className="absolute inset-0" data-route-surface={app.tab!=="home"&&!top||undefined} inert={!!top} hidden={app.tab==="home"} style={{bottom:isMobile&&!isTv&&!top?"var(--hg-mobile-dock-space)":0}}>{app.tab!=="home"&&(!top||top.kind==="media")&&(app.tab==="category"?<PluginCategory open={open} manage={manage} openContent={(kind,pluginId)=>app.push({kind,pluginId})}/>:app.tab==="search"?<PluginSearch open={open} manage={manage}/>:<LibraryPage open={open} manage={manage}/>)}</div>
      {app.stack.map((page,i)=><div key={page.key} data-route-surface={page===top||undefined} data-tv-scope={isTv&&page===top||undefined} inert={isTv&&page!==top} style={{bottom:showMobileNav && page.kind==="settings" ? "var(--hg-mobile-dock-space)" : undefined}} className={`absolute inset-0 ${page.kind==="media"?"":"bg-bg"} ${i===app.stack.length-1?"z-30":i===app.stack.length-2&&top?.kind==="media"&&!app.watching?"pointer-events-none":"invisible pointer-events-none"}`}>
        {page.kind==="plugins"?<Plugins onBack={app.pop} focusId={page.focusId}/>:page.kind==="settings"?<ApplicationSettings onBack={app.pop} managePlugins={()=>manage()}/>:page.kind==="section"?<SectionRoute {...page} open={open} onBack={app.pop}/>:page.kind==="media"?<MediaPage pluginId={page.pluginId} mediaId={page.mediaId} start={page.start} onBack={app.pop} manage={manage} active={i===app.stack.length-1} onSwitch={(pluginId,mediaId,start)=>app.replace({kind:"media",pluginId,mediaId,start})}/>:<ContentRoute page={page} active={i===app.stack.length-1}/>}
      </div>)}
      {host.authPrompt&&<div className="hpp-global-auth" role="status"><span>{host.authPrompt.message}</span><button onClick={()=>manage(host.authPrompt?.id)}>前往插件登录</button><button onClick={host.clearAuth}>关闭</button></div>}
      {pendingUpdates(host.updates).length>0&&!top&&<div className="hpp-global-updates" role="status"><span>{pendingUpdates(host.updates).length} 个插件有更新{host.updates.policy.autoInstall?"，将在播放结束后安装":""}</span><button onClick={()=>manage()}>查看插件更新</button></div>}
    </main></div>
    {showMobileNav&&<MainNavigation mobile/>}
    {app.platform==="windows"&&<ResizeHandles/>}
  </div>;
}
function ContentRoute({ page, active }: { page: Extract<import("./store").Page, { kind: "live" | "articles" | "article" | "feed" | "recommendations" }>; active: boolean }) {
  const host = useHost(), app = useStore(), plugin = host.sources.find(p => p.meta.id === page.pluginId);
  if (!plugin) return <BrowseFrame title="来源不可用" tools={<button onClick={app.pop}>返回</button>}><p>请重新启用该来源。</p></BrowseFrame>;
  const key = plugin.meta.id + plugin.revision;
  if (page.kind === "recommendations") return <PluginRecommendations key={key} plugin={plugin} open={(pluginId,mediaId)=>app.push({kind:"media",pluginId,mediaId})} openSection={(pluginId,sectionId,title)=>app.push({kind:"section",pluginId,sectionId,title})} onBack={app.pop}/>;
  if (page.kind === "feed") return <FeedPage key={key} plugin={plugin} active={active} onBack={app.pop} openMedia={mediaId => app.push({ kind: "media", pluginId: plugin.meta.id, mediaId })}/>;
  if (page.kind === "live") return <LivePage key={key} plugin={plugin} active={active} onBack={app.pop}/>;
  if (page.kind === "articles") return <ArticleList key={key} plugin={plugin} onBack={app.pop} open={articleId => app.push({ kind: "article", pluginId: plugin.meta.id, articleId })}/>;
  return <ArticlePage key={key + page.articleId} plugin={plugin} articleId={page.articleId} active={active} onBack={app.pop} openMedia={mediaId => app.push({ kind: "media", pluginId: plugin.meta.id, mediaId })}/>;
}
function SectionRoute({pluginId,sectionId,title,open,onBack}:{pluginId:string;sectionId:string;title?:string;open:(pluginId:string,mediaId:string)=>void;onBack:()=>void}) {
  const plugin=useHost().sources.find(p=>p.meta.id===pluginId);
  return plugin?<SectionPage key={pluginId+sectionId+plugin.revision} plugin={plugin} sectionId={sectionId} title={title} open={open} onBack={onBack}/>:<BrowseFrame title="来源不可用" tools={<button onClick={onBack}>返回</button>}><p>请启用该分区的数据源。</p></BrowseFrame>;
}
function MediaPage({pluginId,mediaId,onBack,manage,active,start,onSwitch}: {pluginId:string;mediaId:string;onBack:()=>void;manage:()=>void;active:boolean;start?:SourceStart;onSwitch:(pluginId:string,mediaId:string,start?:SourceStart)=>void}) {
  const host=useHost(),plugin=host.sources.find(p=>p.meta.id===pluginId);
  return plugin?<PluginMediaDetail key={pluginId+mediaId+plugin.revision} plugin={plugin} mediaId={mediaId} onBack={onBack} manage={manage} active={active} start={start} onSwitch={onSwitch}/>:<BrowseFrame title="来源不可用" tools={<button onClick={onBack}>返回</button>}><p>请重新导入或启用该作品的数据源。</p><button onClick={manage}>管理插件</button></BrowseFrame>;
}
