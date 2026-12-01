function spiderHost(hg, bridge) {
  const userAgent = "Mozilla/5.0 HGhub/0.0.1";

  function request(url, options) {
    const headers = Object.fromEntries(Object.entries(options.headers ?? {}).map(([key, value]) => [key.toLowerCase(), String(value)]));
    const method = String(options.method ?? "GET").toUpperCase();
    let body = options.body;
    if (Array.isArray(body) || body instanceof ArrayBuffer) body = new Uint8Array(body);
    if (body === undefined && options.data !== undefined && method !== "GET" && method !== "HEAD") {
      const data = options.data;
      if (typeof data !== "object" || data === null) body = String(data);
      else if (/json/i.test(headers["content-type"] ?? "")) body = { json: data };
      else body = { form: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, String(value)])) };
    }
    return {
      url: String(url), method, headers, body,
      query: (method === "GET" || method === "HEAD") && typeof options.data === "object" ? options.data : undefined,
      credentials: options.cookie === false ? "omit" : undefined,
      redirect: options.redirect === false || options.redirect === 0 ? "manual" : undefined,
      timeoutMs: options.timeout,
      charset: options.charset ?? options.encoding,
      responseType: options.buffer ? "bytes" : "text",
    };
  }

  function result(response, buffer) {
    let content = response.data;
    if (buffer === 1) content = Array.from(content);
    if (buffer === 2) content = hg.codec.base64Encode(content);
    if (buffer === 3) content = content.buffer;
    const headers = { ...response.headers };
    if (response.setCookies.length) headers["set-cookie"] = response.setCookies.join("; ");
    return { code: response.status, status: response.status, ok: response.ok, url: response.url, content, headers, error: null };
  }

  const req = (url, options = {}) => result(bridge.sync("http", request(url, options)), options.buffer);
  const net = Object.freeze({
    async req(url, options = {}) {
      try {
        return result(await hg.http.fetch(request(url, options)), options.buffer);
      } catch (error) {
        if (!(error instanceof hg.PluginError) || error.code === "CANCELLED" || error.code === "TIMEOUT") throw error;
        return { code: 0, status: 0, ok: false, url: String(url), content: "", headers: {}, error: error.message };
      }
    },
    async json(url, options) {
      const response = await this.req(url, options);
      if (!response.ok) throw new hg.PluginError("UPSTREAM_ERROR", response.error ?? `TVBox JS Spider HTTP ${response.code}`);
      return JSON.parse(response.content);
    },
    getUserAgent: () => userAgent,
    sleep: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
  });
  const http = (url, options = {}) => options.async === false ? req(url, options) : net.req(url, options);
  const local = Object.freeze({
    get(key) { return bridge.sync("get", { key }).value; },
    set(key, value) { bridge.sync("set", { key, value }); },
    delete(key) { bridge.sync("delete", { key }); },
  });
  const joinUrl = (base, value) => value ? new URL(value, base || undefined).href : base;
  const html = spiderHtml(hg, bridge, joinUrl);
  const log = (...args) => hg.log.info(...args);

  Object.assign(globalThis, {
    req, http, joinUrl, log, print: log,
    fetch: req,
    pdfh: html.pdfh, pdfa: html.pdfa, pd: html.pd,
    local: Object.freeze({
      get: (scope, key) => local.get(JSON.stringify([scope, key])) ?? "",
      set: (scope, key, value) => local.set(JSON.stringify([scope, key]), value),
      delete: (scope, key) => local.delete(JSON.stringify([scope, key])),
    }),
    __JS_SPIDER__: undefined,
  });
  const compat = Object.freeze({ ...html, http, net, local });
  Object.defineProperty(globalThis, "__hgTvBox", { value: compat });
  return compat;
}

function spiderHtml(hg, bridge, joinUrl) {
  const cache = new WeakMap();

  function nodes() {
    const scope = bridge.scope();
    if (!cache.has(scope)) cache.set(scope, new Map());
    return cache.get(scope);
  }

  function parse(source) {
    const memo = nodes();
    if (!memo.has(source)) memo.set(source, hg.html.parse(source));
    return memo.get(source);
  }

  function select(node, selector) {
    const match = selector.trim().match(/(?::(?:eq|lt|gt)\((-?\d+)\)|:(first|last))$/);
    const css = match ? selector.trim().slice(0, match.index).trim() : selector.trim();
    const all = !css || css === "body" || css.toLowerCase() === node.tag ? [node] : node.select(css);
    if (!match) return all;
    let index = match[2] ? (match[2] === "first" ? 0 : -1) : Number(match[1]);
    if (index < 0) index += all.length;
    if (match[0].startsWith(":lt")) return all.slice(0, Math.max(0, index));
    if (match[0].startsWith(":gt")) return all.slice(Math.max(0, index + 1));
    return all[index] ? [all[index]] : [];
  }

  function serialize(node) {
    const source = node.outerHtml();
    nodes().set(source, node);
    return source;
  }

  function pdfa(source, rule) {
    if (!source) return [];
    const selectors = String(rule).split("&&");
    let node = parse(source);
    for (const selector of selectors.slice(0, -1)) {
      node = select(node, selector)[0];
      if (!node) return [];
    }
    return select(node, selectors.at(-1)).map(serialize);
  }

  function pdfh(source, rule) {
    if (!source) return "";
    const selectors = String(rule).split("&&");
    let option = selectors.length > 1 ? selectors.pop() : "Text";
    if (selectors.length === 1 && /^(?:Text|Html|OuterHtml)$/i.test(selectors[0])) option = selectors.pop();
    let node = parse(source);
    for (const selector of selectors) {
      node = select(node, selector)[0];
      if (!node) return "";
    }
    if (option === "Text") return node.text();
    if (option === "Html") return node.html();
    if (option === "OuterHtml") return node.outerHtml();
    return node.attr(option) ?? "";
  }

  function pd(source, rule, base) {
    const href = pdfh(source, rule);
    if (!href) return "";
    const path = href.match(/url\(['"]?(.*?)['"]?\)/)?.[1] ?? href;
    return base ? joinUrl(base, path) : path;
  }

  function htmlQuery(source, { queries }) {
    return Object.fromEntries(Object.entries(queries).map(([key, query]) => [key, select(parse(source), query.selector).map(node =>
      Object.fromEntries(Object.entries(query.fields).map(([field, rule]) => {
        const values = (rule.selector ? select(node, rule.selector) : [node]).map(item => rule.attribute ? item.attr(rule.attribute) ?? "" : item.text());
        return [field, rule.all ? values : values[0] ?? ""];
      }))
    )]));
  }

  return { parse, select, serialize, pdfa, pdfh, pd, htmlQuery };
}
