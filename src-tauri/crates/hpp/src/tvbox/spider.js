function createSpider(hg, bridge) {
  const { key, ext, flags } = site.spider;
  const compat = spiderHost(hg, bridge);
  let exported, instance, initialization;
  let base = site.api;

  async function initialize(signal) {
    if (!exported) {
      try {
        const module = bridge.load(site.api);
        await module.ready;
        signal.throwIfAborted();
        exported = module.exports;
        base = module.url;
      } catch (error) {
        if (error instanceof hg.PluginError) throw error;
        if (error instanceof SyntaxError) {
          throw new hg.PluginError("UPSTREAM_CHANGED", "TVBox JS Spider 脚本语法无效", { details: error.message });
        }
        throw new hg.PluginError("UPSTREAM_ERROR", "TVBox JS Spider 模块加载失败", { details: error?.message });
      }
    }
    const legacy = typeof exported.__jsEvalReturn === "function";
    const entry = exported.default ?? exported.__jsEvalReturn ?? globalThis.__JS_SPIDER__ ?? exported;
    if (legacy) globalThis.req = compat.http;
    const spider = typeof entry === "function"
      ? /^class\b/.test(Function.prototype.toString.call(entry)) ? new entry() : entry()
      : entry;
    const modern = typeof spider?.detailContent === "function";
    if (typeof (modern ? spider.detailContent : spider?.detail) !== "function"
        || typeof (modern ? spider.playerContent : spider?.play) !== "function") {
      throw new hg.PluginError("UPSTREAM_CHANGED", "TVBox JS Spider 缺少详情或播放入口");
    }
    let config = ext ?? "";
    if (modern) config = typeof config === "string" ? config : JSON.stringify(config);
    else {
      if (typeof config === "string" && /^\s*[\[{]/.test(config)) {
        try { config = JSON.parse(config); } catch { /* drpy2 can also take rule code */ }
      }
      if (legacy) config = { stype: 3, skey: key, ext: config };
    }
    await spider.init?.(config);
    signal.throwIfAborted();
    return { spider, modern };
  }

  async function initializeInScope() {
    const { signal } = bridge.scope();
    let abort;
    const cancelled = new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort);
    });
    try {
      return await Promise.race([initialize(signal), cancelled]);
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  async function ready() {
    if (instance) return instance;
    if (!initialization) initialization = initializeInScope();
    const pending = initialization;
    try {
      instance = await pending;
      return instance;
    } finally {
      if (initialization === pending) initialization = undefined;
    }
  }

  async function invoke(modernName, legacyName, args = [], legacyArgs = args) {
    const { spider, modern } = await ready();
    const name = modern ? modernName : legacyName;
    const method = spider[name];
    if (typeof method !== "function") throw new hg.PluginError("UNSUPPORTED", `TVBox JS Spider 没有 ${name} 入口`);
    let data = await method.apply(spider, modern ? args : legacyArgs);
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        throw new hg.PluginError("UPSTREAM_CHANGED", `TVBox JS Spider ${name} 返回了无效 JSON`);
      }
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new hg.PluginError("UPSTREAM_CHANGED", `TVBox JS Spider ${name} 缺少结果`);
    }
    return { data, base };
  }

  function emptyList(result) {
    if (Object.keys(result.data).length === 0) result.data = { list: [] };
    return result;
  }

  const home = () => invoke("homeContent", "home", [false]);
  return {
    home,
    async recommendations() {
      const { spider, modern } = await ready();
      const hasRecommendations = typeof spider[modern ? "homeVideoContent" : "homeVod"] === "function";
      const result = await (hasRecommendations ? invoke("homeVideoContent", "homeVod") : home());
      return { ...result, data: { list: result.data.list ?? [] } };
    },
    async category(id, page) { return emptyList(await invoke("categoryContent", "category", [id, page, false, {}])); },
    async search(query, page) { return emptyList(await invoke("searchContent", "search", [query, false, page])); },
    async detail(id) { return emptyList(await invoke("detailContent", "detail", [[id]], [id])); },
    async play(flag, id) {
      const { data, base } = await invoke("playerContent", "play", [flag, id, flags]);
      const url = resourceUrl(data.url, base);
      if (!url) throw new hg.PluginError("UNSUPPORTED", "TVBox JS Spider 播放结果需要 HTTP(S) 地址");
      let headers = data.header ?? data.headers;
      if (typeof headers === "string") {
        try {
          headers = JSON.parse(headers);
        } catch {
          throw new hg.PluginError("UPSTREAM_CHANGED", "TVBox JS Spider 返回了无效的播放请求头");
        }
      }
      const format = data.format === "hls" || /mpegurl/i.test(text(data.type)) ? "hls" : mediaFormat(url);
      const direct = ![1, "1", true].includes(data.jx) && (format || [0, "0", false].includes(data.parse));
      const stream = { url: url.href, headers: headers ?? undefined };
      return { streams: [direct ? { ...stream, format: format || "progressive" } : { ...stream, kind: "page" }] };
    },
  };
}
