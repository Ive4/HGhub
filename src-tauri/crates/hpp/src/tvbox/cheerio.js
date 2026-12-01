const dom = globalThis.__hgTvBox;

export function jp(path, json) {
  const token = /(?:\.?\[(?:([0-9]+|\*)|["']([^"']+)["'])\]|(\.\.|\.)?([^.[\]]+))/y;
  let values = [json];
  let offset = path.startsWith("$") ? 1 : 0;
  while (offset < path.length) {
    token.lastIndex = offset;
    const match = token.exec(path);
    if (!match) throw new SyntaxError(`TVBox JSONPath 暂不支持此表达式：${path}`);
    const key = match[1] ?? match[2] ?? match[4];
    const next = [];
    function pick(value) {
      if (!value || typeof value !== "object") return;
      if (key === "*") next.push(...Object.values(value));
      else if (Object.hasOwn(value, key)) next.push(value[key]);
      if (match[3] === "..") Object.values(value).forEach(pick);
    }
    values.forEach(pick);
    values = next;
    offset = token.lastIndex;
  }
  return values;
}

export function jinja2(template, data) {
  return template.replace(/{{\s*([\w.]+)(?:\s+or\s+["']([^"']*)["'])?\s*}}/g,
    (_, path, fallback = "") => path.split(".").reduce((node, key) => node?.[key], data) || fallback);
}

export function load(source) {
  function selection(items) {
    return {
      length: items.length,
      find: selector => selection(items.flatMap(item => dom.select(item, selector))),
      eq: index => selection(items.at(index) ? [items.at(index)] : []),
      first: () => selection(items.slice(0, 1)),
      text: () => items.map(item => item.text()).join(""),
      html: () => items[0]?.html() ?? null,
      attr: name => items[0]?.attr(name) ?? undefined,
      each(callback) { items.forEach((item, index) => callback(index, item)); return this; },
      toArray: () => items.slice(),
    };
  }
  const root = dom.parse(source);
  const select = value => selection(typeof value === "string" ? dom.select(root, value) : [value]);
  select.root = () => selection([root]);
  select.html = (node = root) => dom.serialize(node);
  return select;
}

export default { load, jp, jinja2 };
