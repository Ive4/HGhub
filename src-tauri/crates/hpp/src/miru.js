function setupMiru(config, crypto) {
  const { name, package: packageName, webSite } = JSON.parse(config);
  const calls = new WeakMap();
  const settings = new Map();
  let hg;
  let activeSignal;

  function callState() {
    const signal = activeSignal();
    let state = calls.get(signal);
    if (!state) {
      state = { documents: new Map(), fragments: new Map(), responseUrl: webSite };
      calls.set(signal, state);
    }
    return state;
  }

  function headers(values) {
    return Object.fromEntries(Object.entries(values ?? {})
      .filter(([, value]) => typeof value === "string")
      .map(([key, value]) => [key.toLowerCase(), value]));
  }

  function httpUrl(input, base = webSite) {
    if (typeof input !== "string" || !input.trim() || input.length > 8192 || /[\x00-\x1f\x7f]/.test(input)) return;
    try {
      const url = new URL(input, base);
      if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password && url.href.length <= 8192) return url;
    } catch (error) {
      if (error.code !== "INVALID_ARGUMENT") throw error;
    }
  }

  function requestUrl(input, base, query) {
    if (typeof input !== "string") throw new hg.PluginError("INVALID_ARGUMENT", "Miru 请求地址必须为文本");
    const target = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(input) ? input
      : input === "" || /^[?&#]/.test(input) ? base + input
      : `${base.replace(/\/+$/, "")}/${input.replace(/^\/+/, "")}`;
    const url = httpUrl(target, base || webSite);
    if (!url) throw new hg.PluginError("INVALID_ARGUMENT", "Miru 请求需要有效的 HTTP(S) 地址");
    for (const [key, value] of Object.entries(query ?? {})) {
      for (const part of Array.isArray(value) ? value : [value]) {
        if (part != null) url.searchParams.append(key, String(part));
      }
    }
    return url.href;
  }

  async function fetchResponse(url, options, payload, responseType) {
    if (!hg) throw new Error("Miru requests require an active extension call");
    const state = callState();
    const requestHeaders = headers(options.headers);
    const base = requestHeaders["miru-url"] ?? webSite;
    delete requestHeaders["miru-url"];
    const method = (options.method ?? "GET").toUpperCase();
    const body = payload == null || typeof payload === "string" || payload instanceof Uint8Array ? payload ?? undefined
      : requestHeaders["content-type"]?.includes("application/x-www-form-urlencoded") ? new URLSearchParams(payload).toString()
      : { json: payload };
    const response = await hg.http.fetch({
      url: requestUrl(url, base, options.queryParameters), method, body, headers: requestHeaders, responseType,
      signal: options.signal, redirect: options.redirect, credentials: options.credentials,
    });
    state.responseUrl = response.url;
    return response;
  }

  async function fetch(input, options = {}) {
    const { data, headers: responseHeaders, ok, status, url } = await fetchResponse(String(input), options, options.body, "bytes");
    return {
      ok, status, url,
      headers: { get: key => responseHeaders[key.toLowerCase()] ?? null, has: key => Object.hasOwn(responseHeaders, key.toLowerCase()) },
      text: async () => new TextDecoder().decode(data),
      json: async () => JSON.parse(new TextDecoder().decode(data)),
      arrayBuffer: async () => data.slice().buffer,
    };
  }

  function document(content) {
    const state = callState();
    const cached = state.fragments.get(content) ?? state.documents.get(content);
    if (cached) return cached;
    const node = hg.html.parse(content);
    state.documents.set(content, node);
    return node;
  }

  function outerHtml(node) {
    if (!node) return "";
    const html = node.outerHtml();
    callState().fragments.set(html, node);
    return html;
  }

  function first(content, selector) {
    const node = document(content);
    return !selector || node.matches(selector) ? node : node.first(selector);
  }

  class Element {
    #node;
    #content;
    constructor(node, content) {
      this.#node = node;
      this.#content = content;
    }
    get content() { return this.#content ?? this.outerHTML; }
    get text() { return this.#node?.rawText() ?? ""; }
    get outerHTML() { return outerHtml(this.#node); }
    get innerHTML() { return this.#node?.html() ?? ""; }
    async querySelector(selector) {
      const node = this.#node;
      return new Element(node?.matches(selector) ? node : node?.first(selector), this.outerHTML);
    }
    async getAttributeText(attr) { return this.#node?.attr(attr) ?? null; }
    async removeSelector(selector) {
      if (!this.#node) return this;
      const tag = this.#node.tag;
      const copy = hg.html.parse(this.outerHTML);
      this.#node = tag === "#document" ? copy : copy.first(tag);
      this.#node?.remove(selector);
      this.#content = undefined;
      return this;
    }
  }

  class Extension {
    package = packageName;
    name = name;

    async request(input, options = {}) {
      const url = typeof input === "string" ? input : input?.url;
      const request = typeof input === "string" ? options ?? {} : input ?? {};
      const response = await fetchResponse(url, request, request.data ?? request.body, "text");
      if (!response.ok) {
        throw new hg.PluginError("UPSTREAM_ERROR", `Miru 接口返回 HTTP ${response.status}`, { details: { status: response.status } });
      }
      try { return JSON.parse(response.data); } catch { return response.data; }
    }

    querySelector(content, selector) { return new Element(first(content, selector), content); }
    async querySelectorAll(content, selector) {
      const node = document(content);
      const matches = node.select(selector);
      if (node.matches(selector)) matches.unshift(node);
      return matches.map(match => new Element(match));
    }
    async getAttributeText(content, selector, attr) { return first(content, selector)?.attr(attr) ?? null; }

    queryXPath(content, selector) {
      const root = { handle: document(content) };
      if (root.handle.tag !== "#document") {
        root.children = [{ handle: root.handle, index: 0, parent: root }];
      }
      const nodes = xpath(root, compileXPath(hg, selector, selector, "Miru"));
      const node = nodes[0]?.handle;
      const attribute = selector.trim().match(/\/@([\w:-]+)$/)?.[1];
      return {
        get attr() { return attribute ? node?.attr(attribute) ?? "" : ""; },
        get attrs() { return node?.attrs() ?? {}; },
        get text() { return node?.rawText() ?? ""; },
        get outerHTML() { return outerHtml(node); },
        get allHTML() { return nodes.map(({ handle }) => outerHtml(handle)); },
      };
    }

    async registerSetting(setting) {
      const { key, title, type, defaultValue, value, options } = setting;
      if (typeof key !== "string" || !key || key.length > 64 || !["input", "toggle", "radio"].includes(type)) {
        throw new hg.PluginError("INVALID_ARGUMENT", "Miru 设置需要有效的 key 和类型");
      }
      settings.set(key, { title, type, value: String(value ?? defaultValue ?? ""), options });
    }
    async getSetting(key) {
      const saved = await hg.storage.get("miru.settings");
      return saved && Object.hasOwn(saved, key) ? saved[key] : settings.get(key)?.value;
    }
  }

  function adapt(ExtensionType) {
    if (!(ExtensionType.prototype instanceof Extension)) {
      throw new TypeError("Miru 扩展必须默认导出继承 Extension 的类");
    }
    return (host, signal) => {
      hg = host;
      activeSignal = signal;
      return createMiruSource(hg, ExtensionType, webSite, settings, () => callState().responseUrl, httpUrl, headers);
    };
  }

  return { adapt, Extension, fetch, md5: value => crypto.MD5(value).toString() };
}
