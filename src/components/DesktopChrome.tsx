import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore, type Tab } from "../store";
import { IPin, IClose, IGrid, IHome, IUser, IMinus, IRestore, ISearch, ISettings, ISquare } from "../icons";

const appWindow = () => getCurrentWindow();

export function PlaybackWindowActions() {
  const { platform, desktopTvMode } = useStore();
  const [pinned, setPinned] = useState(false), [pending, setPending] = useState(false), [error, setError] = useState("");
  useEffect(() => { let live = true; void appWindow().isAlwaysOnTop().then(v => { if(live) setPinned(v); }).catch(()=>{}); return()=>{live=false;}; }, []);
  const togglePin = async () => { setPending(true); setError(""); try { await appWindow().setAlwaysOnTop(!pinned); setPinned(!pinned); } catch { setError("窗口置顶设置失败，请重试"); } finally { setPending(false); } };
  return <div className="win-caption-buttons hg-watch-window-actions" data-tv-local={desktopTvMode || undefined}>
    {error&&<span role="status" className="hg-window-error">{error}</span>}
    <button aria-label={pinned?"取消窗口置顶":"窗口置顶"} aria-pressed={pinned} disabled={pending} onClick={()=>void togglePin()}><IPin size={17}/></button>
    {platform !== "macos" && <>
    <button aria-label="最小化" onClick={() => appWindow().minimize().catch(() => {})}><IMinus size={16}/></button>
    <button aria-label="最大化或还原" onClick={() => appWindow().toggleMaximize().catch(() => {})}><ISquare size={14}/></button>
    <button className="win-close" aria-label="关闭窗口" onClick={() => appWindow().close().catch(() => {})}><IClose size={17}/></button></>}
  </div>;
}

export function DesktopTitleBar() {
  const { tab, stack, theater, platform, desktopTvMode } = useStore();
  const overVideo = tab === "home" && !stack.length;
  const [maxed, setMaxed] = useState(false);
  /* macOS 原生全屏：红绿灯被系统隐藏，标题栏左侧 84px 让位要收回（见 index.css） */
  const [nativeFs, setNativeFs] = useState(false);

  useEffect(() => {
    let un: (() => void) | undefined;
    const sync = () => {
      appWindow().isMaximized().then(setMaxed).catch(() => {});
      appWindow().isFullscreen().then(setNativeFs).catch(() => {});
    };
    sync();
    appWindow().onResized(sync)
      .then((f: () => void) => { un = f; }).catch(() => {});
    return () => { un?.(); };
  }, []);

  return (
    <header className={`win-titlebar hg-titlebar ${overVideo ? "hg-titlebar-overlay" : ""} ${nativeFs ? "is-native-fs" : ""}`} data-tauri-drag-region
      onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest("button")) appWindow().toggleMaximize().catch(() => {}); }}>
      {!theater && <MainNavigation/>}
      {/* macOS 用系统自带的红绿灯（titleBarStyle: Overlay），不画自绘按钮 */}
      {platform !== "macos" && (
        <div className="win-caption-buttons" data-tv-local={desktopTvMode || undefined}>
          <button aria-label="最小化" onClick={() => appWindow().minimize().catch(() => {})}><IMinus size={15} strokeWidth={1.5} /></button>
          <button aria-label={maxed ? "还原" : "最大化"} onClick={() => appWindow().toggleMaximize().catch(() => {})}>
            {maxed ? <IRestore size={14} strokeWidth={1.5} /> : <ISquare size={14} strokeWidth={1.5} />}
          </button>
          <button className="win-close" aria-label="关闭" onClick={() => appWindow().close().catch(() => {})}><IClose size={16} strokeWidth={1.5} /></button>
        </div>
      )}
    </header>
  );
}

const destinations: { key: Tab | "settings"; label: string; Icon: typeof IHome }[] = [
  { key: "home", label: "首页", Icon: IHome },
  { key: "search", label: "搜索", Icon: ISearch },
  { key: "category", label: "分类", Icon: IGrid },
  { key: "profile", label: "我的", Icon: IUser },
  { key: "settings", label: "设置", Icon: ISettings },
];

export function MainNavigation({ mobile = false, tv = false, onManage }: {
  mobile?: boolean; tv?: boolean; onManage?: () => void;
}) {
  const { tab, stack, setTab, openSettings } = useStore();
  const active = stack.some(page => page.kind === "settings") ? "settings" : tab;
  return <nav aria-label="主导航" className={tv ? "hg-tv-nav" : mobile ? "hg-main-nav hg-tabbar" : "hg-main-nav hg-desktop-nav"}>
    {destinations.filter(({ key }) => !tv || key !== "settings").map(({ key, label, Icon }) =>
      <button key={key} aria-label={label} title={label}
        aria-current={active === key ? "page" : undefined}
        onClick={() => key === "settings" ? openSettings() : setTab(key)}>
        {tv ? label : <Icon size={21} aria-hidden="true"/>}
      </button>
    )}
    {tv && <><button onClick={onManage}>插件中心</button><button aria-label="设置" onClick={openSettings}><ISettings size={20}/></button></>}
  </nav>;
}
