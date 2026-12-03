function attributeFilter(predicate, invalid) {
  const comparison = /^@([\w:-]+)(?:\s*(=|\*=)\s*("[^"]*"|'[^']*'))?$/.exec(predicate);
  if (comparison) {
    const [, name, operator, literal] = comparison;
    const value = literal?.slice(1, -1);
    return attrs => {
      if (!Object.hasOwn(attrs, name)) return false;
      if (operator === "=") return attrs[name] === value;
      if (operator === "*=") return attrs[name].includes(value);
      return true;
    };
  }
  const match = /^(contains|starts-with)\(\s*@([\w:-]+)\s*,\s*("[^"]*"|'[^']*')\s*\)$/.exec(predicate);
  if (!match) throw invalid();
  const [, operation, name, literal] = match;
  const value = literal.slice(1, -1);
  return attrs => Object.hasOwn(attrs, name)
    && (operation === "contains" ? attrs[name].includes(value) : attrs[name].startsWith(value));
}

function compileXPath(hg, expression, field, dialect = "Kazumi") {
  const invalid = () => new hg.PluginError("UNSUPPORTED", `不支持的 ${dialect} XPath：${field}`);
  const source = typeof expression === "string" ? expression.trim() : "";
  if (source === "." || source === "//") return [[]];
  if (!source || source.length > 4096) throw invalid();

  const stepPattern = /(?:(child|self|parent|following-sibling)::)?(text\(\)|@[\w:-]+|\.{1,2}|\*|[A-Za-z][\w-]*)/y;
  const predicatePattern = /\[((?:[^\]"']|"[^"]*"|'[^']*')*)\]/y;
  const groups = [];
  let offset = 0;
  while (offset < source.length) {
    if (source.startsWith("./", offset)) offset++;
    const steps = [];
    do {
      if (source[offset] !== "/") throw invalid();
      const deep = source.startsWith("//", offset);
      offset += deep ? 2 : 1;
      stepPattern.lastIndex = offset;
      const match = stepPattern.exec(source);
      if (!match) throw invalid();
      let [, axis = "child", tag] = match;
      offset = stepPattern.lastIndex;
      if (tag === "..") {
        axis = "parent";
        tag = "*";
      } else if (tag === "." || tag === "text()" || tag.startsWith("@")) {
        axis = "self";
        tag = "*";
      }
      const predicates = [];
      while (source[offset] === "[") {
        predicatePattern.lastIndex = offset;
        const result = predicatePattern.exec(source);
        if (!result) throw invalid();
        offset = predicatePattern.lastIndex;
        const predicate = result[1].trim();
        predicates.push(/^\d+$/.test(predicate) ? Number(predicate) : attributeFilter(predicate, invalid));
      }
      steps.push({ axis, tag, deep, predicates });
    } while (source[offset] === "/");
    groups.push(steps);
    while (/\s/.test(source[offset] ?? "")) offset++;
    if (offset === source.length) break;
    if (source[offset++] !== "|") throw invalid();
    while (/\s/.test(source[offset] ?? "")) offset++;
    if (offset === source.length) throw invalid();
  }
  return groups;
}

function children(node) {
  return node.children ??= node.handle.children().map((handle, index) => ({ handle, index, parent: node }));
}

function* xpathContexts(root, deep) {
  yield root;
  if (!deep) return;
  const pending = [...children(root)].reverse();
  while (pending.length) {
    const node = pending.pop();
    yield node;
    const nodes = children(node);
    for (let index = nodes.length - 1; index >= 0; index--) pending.push(nodes[index]);
  }
}

function xpathStep(node, step) {
  let candidates;
  switch (step.axis) {
    case "self": candidates = [node]; break;
    case "parent": candidates = node.parent ? [node.parent] : []; break;
    case "following-sibling": candidates = node.parent ? children(node.parent).slice(node.index + 1) : []; break;
    default: candidates = children(node);
  }
  if (step.tag !== "*") candidates = candidates.filter(candidate => (candidate.tag ??= candidate.handle.tag) === step.tag);
  for (const predicate of step.predicates) {
    candidates = typeof predicate === "number"
      ? (candidates[predicate - 1] ? [candidates[predicate - 1]] : [])
      : candidates.filter(candidate => predicate(candidate.attrs ??= candidate.handle.attrs()));
  }
  return candidates;
}

function xpath(root, groups, first = false) {
  const result = new Set();
  for (const steps of groups) {
    let matches = [root];
    for (const step of steps) {
      const found = new Set();
      for (const match of matches) {
        // Apply positional predicates to matching siblings in each context.
        for (const context of xpathContexts(match, step.deep)) {
          for (const candidate of xpathStep(context, step)) {
            if (first && step === steps[steps.length - 1]) return candidate;
            found.add(candidate);
          }
        }
      }
      matches = found;
    }
    if (first) {
      for (const match of matches) return match;
      continue;
    }
    for (const match of matches) result.add(match);
  }
  return first ? undefined : [...result];
}
