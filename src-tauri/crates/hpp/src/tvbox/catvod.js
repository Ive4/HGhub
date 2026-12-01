export const { net, local, htmlQuery } = globalThis.__hgTvBox;

export function page(items, pg = 1, limit = 20, total) {
  const number = Math.max(1, Number(pg) || 1);
  const start = (number - 1) * limit;
  const count = total ?? items.length;
  return { list: total === undefined ? items.slice(start, start + limit) : items,
    page: number, pagecount: Math.max(1, Math.ceil(count / limit)), limit, total: count };
}

export class Spider {
  get net() { return net; }
  get local() { return local; }
  page(...args) { return page(...args); }
  homeContent() { return { class: [] }; }
  categoryContent() { return { list: [] }; }
  searchContent() { return { list: [] }; }
}
