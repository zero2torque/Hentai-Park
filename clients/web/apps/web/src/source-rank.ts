// 首页来源排序。插件没有流量或用户数数据，因此只用本实例的真实信号：
// 1. 最近 24 小时内加载失败且之后没有成功过的来源排在最后；
// 2. 历史记录中打开次数更多的来源靠前（按数量级分档，避免一两次差距频繁换位）；
// 3. 实际浏览时记录的首屏耗时更短的来源靠前，不为测速额外发请求；
// 4. 其余保持插件索引顺序。
const STORAGE_KEY = 'hp:park-source-health';
const FAILURE_WINDOW = 24 * 60 * 60 * 1000;

type Health = { ms?: number; okAt?: number; failedAt?: number };

let cache: Record<string, Health> | undefined;

function health() {
  if (!cache) {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
      cache = saved && typeof saved === 'object' ? saved as Record<string, Health> : {};
    } catch {
      cache = {};
    }
  }
  return cache;
}

// 无痕模式只在当前页面内存中使用，不写入浏览器存储。
function save(persist: boolean) {
  if (!persist) return;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(health())); } catch { /* 存储不可用时仅保留内存结果。 */ }
}

export function recordSourceLoad(source: string, ms: number, persist: boolean) {
  const all = health();
  const previous = all[source]?.ms;
  all[source] = { ...all[source], ms: Math.round(previous ? previous * .7 + ms * .3 : ms), okAt: Date.now() };
  save(persist);
}

export function recordSourceFailure(source: string, persist: boolean) {
  const all = health();
  all[source] = { ...all[source], failedAt: Date.now() };
  save(persist);
}

function speedBucket(ms: number | undefined) {
  if (ms === undefined) return 1.5;
  return ms < 1200 ? 0 : ms < 2500 ? 1 : ms < 5000 ? 2 : 3;
}

export function rankSources<T extends { source: string }>(
  sources: readonly T[],
  usage: ReadonlyMap<string, number> | undefined,
  order: 'frequent' | 'speed',
) {
  const all = health();
  const now = Date.now();
  const failing = (source: string) => {
    const item = all[source];
    return Boolean(item?.failedAt && now - item.failedAt < FAILURE_WINDOW && !(item.okAt && item.okAt > item.failedAt));
  };
  const used = (source: string) => Math.floor(Math.log2((usage?.get(source) ?? 0) + 1));
  const speed = (source: string) => all[source]?.ms ?? Number.MAX_VALUE;
  const compare = order === 'speed'
    ? (a: string, b: string) => speed(a) - speed(b)
    : (a: string, b: string) => used(b) - used(a) || speedBucket(all[a]?.ms) - speedBucket(all[b]?.ms);
  return sources
    .map((item, index) => ({ item, index }))
    .sort((a, b) =>
      Number(failing(a.item.source)) - Number(failing(b.item.source)) ||
      compare(a.item.source, b.item.source) ||
      a.index - b.index)
    .map(({ item }) => item);
}
