function withPageReferer(url, page, headers) {
  if (headers.referer || (page.protocol === "https:" && url.protocol === "http:")) return headers;
  const referer = url.origin === page.origin ? page.href.split("#")[0] : page.origin + "/";
  return { ...headers, referer };
}

async function resolveKazumiPage(hg, page, headers, ctx) {
  let response;
  try {
    response = await hg.http.fetch({
      url: page.href, headers, signal: ctx.signal, timeoutMs: 5000, responseType: "text",
    });
  } catch (error) {
    // A failed HTTP probe still leaves the original page available to an installed resolver.
    if (["NETWORK", "TIMEOUT", "UPSTREAM_ERROR"].includes(error?.code)) return null;
    throw error;
  }
  if (!response.ok) return null;
  const document = hg.html.parse(response.data);
  const pageUrl = new URL(response.url);
  const candidates = new Map();
  const add = literal => {
    const url = httpUrl(text(literal), pageUrl.href);
    const format = url && mediaFormat(url);
    if (format) candidates.set(url.href, { url, format });
  };
  for (const node of document.select("video[src], video source[src]")) add(node.attr("src"));
  if (!candidates.size) {
    for (const node of document.select("script:not([src])")) {
      // Accept literal player options only. Do not evaluate expressions or open script URLs.
      for (const match of node.html().matchAll(/(?:^|[,{])\s*(?:"(?:url|source)"|'(?:url|source)'|url|source)\s*:\s*(?:"((?:\\.|[^"\\\r\n])*)"|'([^'\\\r\n]*)')\s*(?=[,}])/g)) {
        let value = match[2];
        if (match[1] !== undefined) {
          try {
            value = JSON.parse('"' + match[1] + '"');
          } catch (error) {
            if (error instanceof SyntaxError) continue;
            throw error;
          }
        }
        add(value);
      }
    }
  }
  if (candidates.size !== 1) return null;
  const { url, format } = candidates.values().next().value;
  return { kind: "media", url: url.href, format, headers: withPageReferer(url, pageUrl, headers) };
}
