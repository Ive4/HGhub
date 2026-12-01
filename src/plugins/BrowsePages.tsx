import { isMobile } from "../environment";
import { useEffect, useMemo, useRef, useState } from "react";
import { useHost } from "./HostContext";
import { pluginError, type InstalledPlugin } from "./client";
import { usePluginRequests } from "./usePluginRequests";
import type { Category, Filter, FilterOption, MediaItem, Page, Section } from "./protocol";
import MediaCards from "./MediaCards";
import type { OpenSection } from "./SectionPage";
import { mergeSearch, type SearchHit } from "./searchModel";
import { PageLoadMore, usePagedPlugin } from "./usePagedPlugin";
import SearchPosters from "./SearchPosters";
import CategorySourcePicker from "./CategorySourcePicker";
import SourceStrip from "./SourceStrip";
import { SourceCheckLabel, SourceTypeLabel, sourceType } from "./sourceGroups";
import { IGrid, IChevR, ISearch, IClose, ISettings, IFireF, IFileText, IList, ITheater } from "../icons";
import "./discovery.css";

// Cache fulfilled metadata only. A view owns its in-flight request and may cancel it.
const categoryTrees = new Map<string, { revision: string; tree: Category[] }>();

export type OpenMedia = (pluginId:string,mediaId:string)=>void;
export function BrowseFrame({title,children,tools,className=""}:{title:string;children:React.ReactNode;tools?:React.ReactNode;className?:string}) {
  return <div className={`hpp-page ${className}`}><header className="hpp-header"><div><h1>{title}</h1></div><div className="hpp-header-tools">{tools}</div></header><div className="hpp-scroll"><div className="hpp-content">{children}</div></div></div>;
}
export function Notice({error}:{error:string}){return error?<p role="alert" className="hpp-error">{error}</p>:null;}
export function EmptySources({manage}:{manage:()=>void}) {return <div className="hpp-empty"><h2>从一个插件开始</h2><p>导入你选择的数据源，发现影视、短剧与更多内容。</p><button className="primary" onClick={manage}>管理插件</button></div>;}
function Scope({kind,plugins}:{kind:"home"|"search";plugins:InstalledPlugin[]}) {
  const {prefs,setPrefs}=useHost(),mode=kind==="home"?prefs.homeMode:prefs.searchMode,ids=kind==="home"?prefs.homeIds:prefs.searchIds;
  const update=(mode:string,ids:string[])=>setPrefs(kind==="home"?{homeMode:mode as typeof prefs.homeMode,homeIds:ids}:{searchMode:mode as typeof prefs.searchMode,searchIds:ids});
  return <div className="hpp-scope"><div className="refined-scope-segments" aria-label="搜索范围"><span>搜索范围</span>{([["all","综合"],["single","单个来源"],["multiple","多个来源"]] as const).map(([value,label])=><button key={value} aria-pressed={mode===value} onClick={()=>update(value,ids.length?ids:plugins.slice(0,1).map(p=>p.meta.id))}>{label}</button>)}</div><label className="refined-scope-select">{kind==="home"?"首页来源":"搜索范围"}<select aria-label={kind==="home"?"首页来源":"搜索范围"} value={mode} onChange={e=>update(e.target.value,ids.length?ids:plugins.slice(0,1).map(p=>p.meta.id))}><option value="all">综合</option><option value="single">单个插件</option><option value="multiple">多个插件</option></select></label>{mode!=="all"&&plugins.map(p=>{const checked=ids.includes(p.meta.id);return <label key={p.meta.id} className={checked?"hpp-scope-option is-checked":"hpp-scope-option"}><input type={mode==="single"?"radio":"checkbox"} name={`${kind}-scope`} checked={checked} onChange={e=>update(mode,mode==="single"?[p.meta.id]:e.target.checked?[...ids,p.meta.id]:ids.filter(id=>id!==p.meta.id))}/>{p.meta.name}</label>;})}</div>;
}
export function PluginRecommendations({plugin,open,openSection,onBack}:{plugin:InstalledPlugin;open:OpenMedia;openSection:OpenSection;onBack:()=>void}) {
  const [refresh,setRefresh]=useState(0);
  return <BrowseFrame className="cinema-content-page" title={plugin.meta.name + " · 推荐分区"} tools={<><button onClick={()=>setRefresh(n=>n+1)}>刷新推荐</button><button onClick={onBack}>返回</button></>}><HomeSource plugin={plugin} open={open} openSection={openSection} refreshToken={refresh}/></BrowseFrame>;
}
function HomeSource({plugin:p,open,openSection,refreshToken}:{plugin:InstalledPlugin;open:OpenMedia;openSection:OpenSection;refreshToken:number}) {
  const list=usePagedPlugin<Section>({plugin:p,method:"home.getSections",limit:20}),lastRefresh=useRef(refreshToken);
  const sections=list.page?.items.filter(s=>s.items.length>0) ?? [];
  useEffect(()=>{if(lastRefresh.current!==refreshToken){lastRefresh.current=refreshToken;list.refresh();}},[refreshToken]);
  return <section className="hpp-home-source" aria-label={p.meta.name+"的推荐"}><Notice error={list.error||list.warning}/>{list.error&&<button onClick={list.retry}>重试 {p.meta.name}</button>}{list.busy&&!list.page&&<div className="hpp-skeleton" aria-label="正在加载推荐"/>}
    {sections.map(s=><HomeSection key={s.id} plugin={p} section={s} open={open} openSection={openSection}/>)}
    {list.page && !sections.length && !list.page.next && !list.busy && !list.error && <p className="cinema-content-state">暂无推荐作品。</p>}
    {list.page?.next&&<PageLoadMore next={list.page.next} busy={list.busy} error={list.error} more={list.more} label={"更多推荐分区 · "+p.meta.name}/>}
  </section>;
}
function HomeSection({plugin:p,section:s,open,openSection}:{plugin:InstalledPlugin;section:Section;open:OpenMedia;openSection:OpenSection}) {
  return <section className={`hpp-section hpp-layout-${s.layout}`}><div className="hpp-section-title"><h2>{s.title||"推荐"}<small>{p.meta.name}</small></h2>{s.more&&p.methods.includes("home.listSection")&&<button onClick={()=>openSection(p.meta.id,s.id,s.title)}>查看更多</button>}</div><MediaCards pluginId={p.meta.id} items={s.items} landscape={s.layout==="banner"||s.imageAspect==="landscape"} open={i=>open(p.meta.id,i.id)}/></section>;
}
export function FilterControls({filters,values,change}:{filters:Filter[];values:Record<string,string[]>;change:(v:Record<string,string[]>)=>void}) {
  return <div className="hpp-filters browse-filters">{filters.map(f=><fieldset key={f.id}><legend>{f.label}</legend>{f.options.map(o=>{const checked=(values[f.id]||[]).includes(o.id);return <label key={o.id} className={checked?"is-checked":undefined}><input type={f.multiple?"checkbox":"radio"} name={`filter-${f.id}`} checked={checked} onChange={e=>change({...values,[f.id]:f.multiple?e.target.checked?[...(values[f.id]||[]),o.id]:(values[f.id]||[]).filter(id=>id!==o.id):[o.id]})}/>{o.label}</label>;})}<button type="button" aria-pressed={!values[f.id]?.length} onClick={()=>change({...values,[f.id]:[]})}>不限</button></fieldset>)}</div>;
}
export function PluginCategory({ open, manage, openContent }: {
  open: OpenMedia;
  manage: () => void;
  openContent?: (kind: "live" | "articles" | "feed" | "recommendations", pluginId: string) => void;
}) {
  const { sources, sourceChecks } = useHost();
  const [selected, setSelected] = useState("");
  const [showUnavailable, setShowUnavailable] = useState(false);
  const categoryChoices = useRef(new Map<string, string>());
  const { available, usable } = useMemo(() => {
    const available = sources.filter(p => ["catalog.getCategories", "home.getSections", "live.resolve", "articles.list", "feed.list"]
      .some(method => p.methods.includes(method)));
    return { available, usable: available.filter(p => p.sourceCheck?.state !== "unavailable") };
  }, [sources]);
  const visible = showUnavailable ? available : usable;
  const current = visible.find(p => p.meta.id === selected) || visible[0];
  const currentId = current?.meta.id || "";
  useEffect(() => { setSelected(currentId); }, [currentId]);

  return <div className={"hpp-page hpp-category-page refined-page discovery-page" + (isMobile ? " refined-mobile" : "")}>
    <header className="shrink-0 px-4 pb-2" style={{ paddingTop: "calc(var(--sat,0px) + 14px)" }}>
      <h1 className="text-[24px] font-bold text-on leading-none">分类</h1>
    </header>
    {available.length > 0 && <CategorySourcePicker plugins={visible} selectedId={currentId}
      unavailableCount={available.length - usable.length} showUnavailable={showUnavailable}
      onVisibility={setShowUnavailable} onSelect={setSelected}/>}
    <div className="hpp-scroll"><div className="hpp-content">
      {!current ? available.length > 0
        ? <p className="hpp-muted">当前来源均已失效。点放大镜打开「显示失效源」，选择后可复测。</p>
        : <EmptySources manage={manage}/>
        : current.sourceCheck?.state === "unavailable" ? <div className="source-check-detail">
          <div><SourceCheckLabel check={current.sourceCheck}/><p>{current.sourceCheck.reason}</p></div>
          <button disabled={sourceChecks.progress?.running} onClick={() => void sourceChecks.run([current], { kind: "plugin", id: current.meta.id })}>
            {sourceChecks.progress?.running ? "检测进行中" : "复测来源"}
          </button>
          {sourceChecks.progress?.error && <Notice error={sourceChecks.progress.error}/>}
        </div> : <>
          {openContent && <nav className="hpp-content-entries" aria-label="其他内容">
            {([["recommendations", "home.getSections", "推荐分区", IGrid], ["live", "live.resolve", "直播", ITheater], ["articles", "articles.list", "图文", IFileText], ["feed", "feed.list", "信息流", IList]] as const)
              .filter(([, method]) => current.methods.includes(method)).map(([kind, , label, Icon]) =>
                <button key={kind} aria-label={label + " · " + current.meta.name} onClick={() => openContent(kind, current.meta.id)}>
                  <span className="category-entry-icon"><Icon size={18}/></span><strong>{label}</strong><IChevR size={16}/>
                </button>)}
          </nav>}
          {current.methods.includes("catalog.getCategories") ? <CategorySource key={currentId + current.revision}
            plugin={current} open={open} initialCategory={categoryChoices.current.get(currentId)}
            remember={id => categoryChoices.current.set(currentId, id)}/>
            : <p className="hpp-muted">选择上方内容入口开始浏览。</p>}
        </>}
    </div></div>
  </div>;
}

function CategorySource({ plugin, open, initialCategory, remember }: {
  plugin: InstalledPlugin;
  open: OpenMedia;
  initialCategory?: string;
  remember: (id: string) => void;
}) {
  const request = usePluginRequests();
  const [tree, setTree] = useState<Category[] | null>(null);
  const [selected, setSelected] = useState(initialCategory);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setError("");
    const cached = categoryTrees.get(plugin.meta.id);
    const load = cached?.revision === plugin.revision ? Promise.resolve(cached.tree)
      : request<Category[]>("call", { id: plugin.meta.id, method: "catalog.getCategories", args: {} });
    void load.then(result => {
      if (live) {
        categoryTrees.set(plugin.meta.id, { revision: plugin.revision, tree: result });
        setTree(result);
      }
    }).catch(failure => { if (live) setError(pluginError(failure)); });
    return () => { live = false; request.cancelAll(); };
  }, [plugin.meta.id, plugin.revision, request, attempt]);

  if (error) return <><Notice error={error}/><button onClick={() => setAttempt(n => n + 1)}>重试分类</button></>;
  if (!tree) return <div className="hpp-skeleton" aria-label="正在加载分类"/>;
  if (!tree.length) return <p className="hpp-muted">片源暂未提供分类内容。</p>;

  const root = tree.find(category => category.id === selected || category.children?.some(child => child.id === selected)) || tree[0];
  const active = root.children?.find(child => child.id === selected) || root.children?.[0] || root;
  const select = (category: Category) => { setSelected(category.id); remember(category.id); };
  return <div className="refined-category-layout">
    <aside className="refined-category-directory category-directory">
      <h2>分类目录</h2>
      <nav aria-label="分类目录">{tree.map(category => <button key={category.id}
        aria-pressed={root.id === category.id} onClick={() => select(category.children?.[0] || category)}>
        {category.label}
      </button>)}</nav>
    </aside>
    <div className="refined-category-results">
      {!!root.children?.length && <nav className="hpp-category-tree category-children" aria-label="子分类">
        {root.children.map(child => <button key={child.id} aria-pressed={active.id === child.id}
          className={active.id === child.id ? "selected" : ""} onClick={() => select(child)}>{child.label}</button>)}
      </nav>}
      <CategoryListing key={active.id} category={active} plugin={plugin} open={open}/>
    </div>
  </div>;
}

function CategoryListing({ category, plugin, open }: { category: Category; plugin: InstalledPlugin; open: OpenMedia }) {
  const metadata = usePluginRequests();
  const [filters, setFilters] = useState(category.filters || []);
  const [sorts, setSorts] = useState(category.sorts || []);
  const [values, setValues] = useState<Record<string, string[]>>({});
  const [sort, setSort] = useState("");
  const list = usePagedPlugin<MediaItem>({
    plugin, method: "catalog.list", args: { categoryId: category.id, filters: values, sort: sort || undefined },
  });
  useEffect(() => {
    if (!plugin.methods.includes("catalog.getFilters")) return;
    let live = true;
    void metadata<{ filters?: Filter[]; sorts?: FilterOption[] }>("call", {
      id: plugin.meta.id, method: "catalog.getFilters", args: { categoryId: category.id },
    }).then(result => { if (live) { setFilters(result.filters || []); setSorts(result.sorts || []); } }).catch(() => {});
    return () => { live = false; };
  }, [category.id, plugin.meta.id, metadata, plugin.methods]);
  return <section className="category-listing" aria-label={category.label}>
    <h2>{category.label}</h2>
    <FilterControls filters={filters} values={values} change={setValues}/>
    {!!sorts.length && <label>排序 <select aria-label="分类排序" value={sort} onChange={e => setSort(e.target.value)}>
      <option value="">默认</option>{sorts.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
    </select></label>}
    <Notice error={list.error || list.warning}/>
    {list.error && <button onClick={list.retry}>重试分类</button>}
    {list.busy && !list.page ? <div className="hpp-skeleton" aria-label="正在加载内容"/>
      : <MediaCards pluginId={plugin.meta.id} items={list.page?.items || []} open={item => open(plugin.meta.id, item.id)}/>}
    {!list.busy && !list.error && !list.page?.items.length && <p className="hpp-muted">暂无内容</p>}
    <PageLoadMore next={list.page?.next} busy={list.busy} error={list.error} more={list.more}/>
  </section>;
}
export function PluginSearch({open,manage}:{open:OpenMedia;manage:()=>void}) {
  const {sources,prefs}=useHost(),request=usePluginRequests(),metadata=usePluginRequests(),suggestRequest=usePluginRequests(),[query,setQuery]=useState(""),[submitted,setSubmitted]=useState(""),[pages,setPages]=useState<Record<string,Page<MediaItem>>>({}),[errors,setErrors]=useState<Record<string,string>>({}),[busy,setBusy]=useState<Record<string,boolean>>({}),[tab,setTab]=useState("all"),[choice,setChoice]=useState<SearchHit[]|null>(null),[suggest,setSuggest]=useState<string[]>([]),[trending,setTrending]=useState<Record<string,string[]>>({}),[filters,setFilters]=useState<Filter[]>([]),[values,setValues]=useState<Record<string,string[]>>({}),epoch=useRef(0);
  const locks=useRef(new Map<string,number>()), consumed=useRef(new Map<string,Set<string>>()), failedCursors=useRef(new Map<string,string|undefined>()), searchFilters=useRef<Record<string,string[]>>({});
  const [warnings,setWarnings]=useState<Record<string,string>>({});
  const [viewMode,setViewMode]=useState<"grid"|"detail">("grid");
  const [showScope,setShowScope]=useState(!isMobile),inputRef=useRef<HTMLInputElement>(null);
  const [history,setHistory]=useState<string[]>(()=>{try{const saved=JSON.parse(localStorage.getItem("hpp.searchHistory")||"[]");return Array.isArray(saved)?[...new Set<string>(saved.filter((v:unknown):v is string=>typeof v==="string"&&!!v.trim()))].slice(0,20):[];}catch{return [];}});
  useEffect(()=>{try{localStorage.setItem("hpp.searchHistory",JSON.stringify(history));}catch{/* Search remains usable if storage is unavailable. */}},[history]);
  useEffect(()=>{if(!/Android|iPhone|iPad/i.test(navigator.userAgent))inputRef.current?.focus();},[]);

  const available=sources.filter(p=>p.methods.includes("search.search")),chosen=prefs.searchMode==="all"?available:prefs.searchIds.flatMap(id=>available.find(p=>p.meta.id===id)||[]).slice(0,prefs.searchMode==="single"?1:undefined),ids=chosen.map(p=>p.meta.id+p.revision).join("|");
  const searchSources = Object.fromEntries(chosen.map(plugin => [plugin.meta.id, plugin]));
  useEffect(()=>{let live=true;setTrending({});for(const p of chosen)if(p.methods.includes("search.trending"))void metadata<string[]>("call",{id:p.meta.id,method:"search.trending",args:{}}).then(r=>{if(live)setTrending(old=>({...old,[p.meta.id]:r}));}).catch(()=>{});return()=>{live=false;};},[ids]);
  useEffect(()=>{let live=true;setFilters([]);setValues({});const p=prefs.searchMode==="single"?chosen[0]:undefined;if(p?.methods.includes("search.getFilters"))void metadata<Filter[]>("call",{id:p.meta.id,method:"search.getFilters",args:{}}).then(r=>{if(live)setFilters(r);}).catch(()=>{});return()=>{live=false;};},[ids,prefs.searchMode]);
  useEffect(()=>{let live=true;setSuggest([]);const p=prefs.searchMode==="single"?chosen[0]:undefined;const timer=window.setTimeout(()=>{if(query.trim()&&p?.methods.includes("search.suggest"))void suggestRequest<string[]>("call",{id:p.meta.id,method:"search.suggest",args:{query}}).then(r=>{if(live)setSuggest(r);}).catch(()=>{});},300);return()=>{live=false;clearTimeout(timer);suggestRequest.cancelAll();};},[query,ids,prefs.searchMode]);
  useEffect(()=>{request.cancelAll();epoch.current++;setPages({});setErrors({});setBusy({});setSubmitted("");setTab(prefs.searchMode==="all"?"all":chosen[0]?.meta.id||"");return()=>{epoch.current++;request.cancelAll();};},[ids,prefs.searchMode]);
  const load=async(p:InstalledPlugin,q:string,n:number,cursor?:string)=>{
    if(n!==epoch.current||locks.current.get(p.meta.id)===n||cursor!==undefined&&consumed.current.get(p.meta.id)?.has(cursor))return;
    locks.current.set(p.meta.id,n);failedCursors.current.set(p.meta.id,cursor);
    setBusy(old=>({...old,[p.meta.id]:true}));setErrors(old=>({...old,[p.meta.id]:""}));
    try{
      const r=await request<Page<MediaItem>>("call",{id:p.meta.id,method:"search.search",args:{query:q,filters:searchFilters.current,cursor,limit:40}});
      if(n!==epoch.current)return;
      const seen=cursor===undefined?new Set<string>():consumed.current.get(p.meta.id)||new Set<string>();
      if(cursor!==undefined)seen.add(cursor);consumed.current.set(p.meta.id,seen);
      const repeated=!!r.next&&seen.has(r.next);
      setWarnings(old=>({...old,[p.meta.id]:repeated?"来源返回了重复分页游标，已停止继续加载。":""}));
      setPages(old=>{
        const previous=cursor===undefined?[]:old[p.meta.id]?.items||[],ids=new Set(previous.map(i=>i.id));
        return {...old,[p.meta.id]:{...r,next:repeated?null:r.next,items:[...previous,...r.items.filter(i=>{if(ids.has(i.id))return false;ids.add(i.id);return true;})]}};
      });
    }catch(e){if(n===epoch.current&&(e as {code?:string}).code!=="CANCELLED")setErrors(old=>({...old,[p.meta.id]:pluginError(e)}));}
    finally{if(locks.current.get(p.meta.id)===n)locks.current.delete(p.meta.id);if(n===epoch.current)setBusy(old=>({...old,[p.meta.id]:false}));}
  };
  const search=(q=query)=>{q=q.trim();if(!q||!chosen.length)return;setQuery(q);setHistory(old=>[q,...old.filter(h=>h!==q)].slice(0,20));request.cancelAll();const n=++epoch.current;locks.current.clear();consumed.current.clear();failedCursors.current.clear();searchFilters.current=values;setSubmitted(q);setPages({});setErrors({});setWarnings({});setBusy({});setChoice(null);setSuggest([]);for(const p of chosen)void load(p,q,n);};
  useEffect(()=>{if(submitted)search(submitted);},[JSON.stringify(values)]);
  const hits=chosen.flatMap(p=>(pages[p.meta.id]?.items||[]).map(item=>({pluginId:p.meta.id,item}))),groups=mergeSearch(hits);
  const visibleGroups=tab==="all"?groups:hits.filter(h=>h.pluginId===tab).map(h=>[h]);
  const activeSources=tab==="all"?chosen:chosen.filter(p=>p.meta.id===tab);
  const loading=activeSources.some(p=>busy[p.meta.id]);
  const clear=()=>{request.cancelAll();suggestRequest.cancelAll();epoch.current++;setQuery("");setSubmitted("");setPages({});setErrors({});setWarnings({});setBusy({});setChoice(null);setSuggest([]);inputRef.current?.focus();};
  const openGroup=(group:SearchHit[])=>group.length>1?setChoice(group):open(group[0].pluginId,group[0].item.id);
  return <div className={"refined-page refined-search discovery-page legacy-search-page absolute inset-0 bg-bg flex flex-col"+(isMobile?" refined-mobile":"")}>
    <header className="refined-search-heading"><h1>搜索</h1></header>
    <div className="refined-search-console shrink-0 px-4 pb-3 flex items-center gap-2.5" style={{paddingTop:"calc(var(--sat, 0px) + 12px)"}}>
      <form className="hpp-search legacy-search-form flex-1 flex items-center gap-2 h-11 rounded-(--r-ctl) bg-s3 px-3.5 focus-within:bg-s4 transition-colors" onSubmit={e=>{e.preventDefault();search();inputRef.current?.blur();}}>
        <button type="submit" aria-label="搜索" disabled={!query.trim()||!chosen.length} className="text-mut shrink-0 pressable"><ISearch size={17}/></button>
        <input ref={inputRef} aria-label="搜索所有插件" placeholder="搜索作品、作者、题材…" value={query} onChange={e=>setQuery(e.target.value)} className="flex-1 min-w-0 bg-transparent text-[13.5px] text-on placeholder-dim outline-none"/>
        {query&&<button type="button" aria-label="清除搜索" onClick={clear} className="w-5 h-5 rounded-full bg-s4 flex items-center justify-center text-mut pressable"><IClose size={11}/></button>}
        <button className="refined-search-submit" type="submit" disabled={!query.trim()||!chosen.length}>搜索片源</button>
      </form>
      <button type="button" aria-label="搜索来源与筛选" aria-expanded={showScope} onClick={()=>setShowScope(v=>!v)} className="w-11 h-11 shrink-0 rounded-(--r-sm) flex items-center justify-center bg-primary text-on-primary pressable elev-2"><ISettings size={19}/></button>
    </div>
    {isMobile&&<button className="search-scope-trigger" aria-expanded={showScope} onClick={()=>setShowScope(v=>!v)}><ISettings size={15}/><span>搜索范围</span><strong>{prefs.searchMode==="all"?"综合 · 全部 "+chosen.length+" 个来源":"已选 "+chosen.length+" 个来源"}</strong><IChevR size={14}/></button>}
    <div className={"refined-search-scroll flex-1 min-h-0 scroll-y px-4 pb-6"+(showScope?" scope-open":"")}>
      <div className={`legacy-search-options refined-scope ${showScope?"is-open":""}`}><Scope kind="search" plugins={available}/><FilterControls filters={filters} values={values} change={setValues}/><button onClick={manage} className="text-primary text-xs pressable">管理插件</button></div>
      <div className="refined-search-results">
      {!!suggest.length&&query!==submitted&&<div className="flex flex-wrap gap-2 mb-3" aria-label="搜索建议">{suggest.map(s=><button className="px-3 h-8 rounded-(--r-ctl) bg-s3 text-xs text-on pressable" key={s} onClick={()=>search(s)}>{s}</button>)}</div>}
      {!submitted?<div className="refined-search-idle"><div className="refined-search-recents">
        {!!history.length&&<section className="mt-1 a-rise" aria-label="搜索历史">
          <div className="flex items-center justify-between"><span className="text-[13px] font-bold text-on">搜索历史</span><button onClick={()=>setHistory([])} className="text-[11px] text-dim pressable">清空</button></div>
          <div className="flex flex-wrap gap-2 mt-2.5">{history.map(h=><button key={h} onClick={()=>search(h)} className="px-3.5 h-8 rounded-(--r-ctl) bg-s3 text-[12px] text-on/80 pressable">{h}</button>)}</div>
        </section>}
        {chosen.filter(p=>trending[p.meta.id]?.length).map(p=><section key={p.meta.id} className="mt-5 rounded-(--r-md) bg-s2 p-3.5 a-rise"><div className="flex items-center justify-between gap-2"><span className="flex items-center gap-1.5 text-[13px] font-semibold text-on/90"><IFireF size={15} className="text-primary"/>热门搜索</span><span className="text-[11px] text-mut">{p.meta.name}</span></div><div className="flex flex-wrap gap-2 mt-3">{trending[p.meta.id].map(s=><button key={s} onClick={()=>search(s)} className="px-3 h-7 rounded-(--r-ctl) bg-s3 text-[12px] text-on/85 pressable">{s}</button>)}</div></section>)}
        </div><aside className="refined-search-sources"><div className="refined-section-heading"><h2>参与搜索的来源</h2><button onClick={manage}>管理插件<IChevR size={14}/></button></div><div className="refined-source-list">{chosen.map(p=><div className="refined-source-row" key={p.meta.id}><span className="refined-glyph">{p.meta.name.slice(0,1)}</span><span><strong>{p.meta.name}</strong><small>v{p.meta.version}</small></span><span className="refined-source-check">✓</span></div>)}</div>
        {!available.length?<EmptySources manage={manage}/>:<p className="text-[11.5px] text-dim leading-relaxed mt-6">{chosen.length?"输入关键词后按回车搜索，也可以点搜索历史或热门词直接查看。":"请在右上角选择搜索片源。"}</p>}
      </aside></div>:<>
        {chosen.length > 1 && <SourceStrip label="搜索结果来源" selectedId={tab}
          items={[{ id: "all", label: "全部" }, ...chosen.map(plugin => {
            const id = plugin.meta.id;
            return { id, label: plugin.meta.name, detail: "· " + (busy[id] ? "加载中" : (pages[id]?.items.length ?? 0)) };
          })]}
          onSelect={id => { setTab(id); setChoice(null); }}/>}
        <div className="refined-results-toolbar"><div className="text-[11.5px] text-mut mt-1 mb-2.5" aria-live="polite">「{submitted}」共 <span className="text-primary font-bold">{visibleGroups.length}</span> 条结果{loading?" · 搜索中…":""}</div><div className="refined-view-toggle" aria-label="结果显示方式"><button aria-pressed={viewMode==="grid"} onClick={()=>setViewMode("grid")}>海报网格</button><button aria-pressed={viewMode==="detail"} onClick={()=>setViewMode("detail")}>详细卡片</button></div></div>
        {choice?<div className="hpp-source-choice legacy-search-options"><div className="flex items-center justify-between mb-3"><h2 className="text-sm font-bold">选择内容来源</h2><button onClick={()=>setChoice(null)} className="text-primary text-xs">返回搜索</button></div>{choice.map(h=>{
          const plugin = searchSources[h.pluginId];
          return plugin && <button className="search-source-choice" key={h.pluginId+h.item.id} onClick={()=>open(h.pluginId,h.item.id)}>
            <span>{plugin.meta.name} · {h.item.title}</span><SourceTypeLabel type={sourceType(plugin)}/>
          </button>;
        })}</div>:
          <SearchPosters viewMode={viewMode} groups={visibleGroups} plugins={searchSources} open={openGroup}/>}
        {!visibleGroups.length&&(loading?<div className="flex justify-center py-12"><div className="w-8 h-8 spinner" aria-label="正在搜索"/></div>:<div className="py-12 text-center text-mut"><ISearch size={26} className="mx-auto mb-3"/><p className="text-sm">没有找到相关内容</p><p className="text-xs text-dim mt-2">换个关键词或片源试试</p></div>)}
        {activeSources.map(p=><section key={p.meta.id}><Notice error={errors[p.meta.id]||warnings[p.meta.id]||""}/>{errors[p.meta.id]&&<button className="text-primary text-xs py-3" onClick={()=>void load(p,submitted,epoch.current,failedCursors.current.get(p.meta.id))}>{tab==="all"?`重试 ${p.meta.name}`:"重试搜索"}</button>}{pages[p.meta.id]?.next&&<PageLoadMore next={pages[p.meta.id].next} busy={!!busy[p.meta.id]} error={errors[p.meta.id]||""} more={()=>void load(p,submitted,epoch.current,pages[p.meta.id].next||undefined)} label={`加载更多 · ${p.meta.name}`}/>}</section>)}
      </>}</div>
    </div>
  </div>;
}
