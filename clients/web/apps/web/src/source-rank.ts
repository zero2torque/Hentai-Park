// 只记录正常浏览得到的来源状态与日期，不额外请求站点。
const STORAGE_KEY = 'hp:park-source-health';
const DAY = 24 * 60 * 60 * 1000;

type Health = { days?: number[]; okAt?: number; failedAt?: number };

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

function save() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(health())); } catch { /* 存储不可用时仅保留内存结果。 */ }
}

// 只采用最新列表的明确发布日期。接口 updatedAt 是本地缓存时间，不能作为上新依据。
export function recordSourceLoad(source: string, items: readonly {workId: string; uploaded?: string; blocked?: boolean}[]) {
  const all = health();
  const now = Date.now();
  const days = new Map<string, number>();
  for (const item of items) {
    if (item.blocked || !item.uploaded) continue;
    const date = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]|$)/.exec(item.uploaded.trim());
    if (!date) continue;
    const [, year, month, day] = date.map(Number);
    const time = Date.UTC(year!, month! - 1, day!);
    if (time <= now && new Date(time).getUTCDate() === day && month! >= 1 && month! <= 12) {
      days.set(item.workId, time / DAY);
    }
  }
  all[source] = { ...all[source], okAt: now };
  if (days.size >= 2) all[source].days = [...days.values()];
  save();
}

export function recordSourceFailure(source: string) {
  const all = health();
  all[source] = { ...all[source], failedAt: Date.now() };
  save();
}

// 首屏可能只覆盖几天，按实际覆盖天数折算日均上新量，最多看近 30 天。
function updateRate(days: number[] | undefined, today: number) {
  if (!Array.isArray(days) || days.length < 2) return -1;
  const recent = days.filter(day => Number.isInteger(day) && day <= today && day > today - 30);
  if (!recent.length) return -1;
  const span = days.length > recent.length ? 30 : today - Math.min(...recent) + 1;
  return recent.length / span;
}

export function rankSources<T extends { source: string }>(
  sources: readonly T[],
  usage: ReadonlyMap<string, number> | undefined,
  order: 'frequent' | 'updates',
) {
  const all = health();
  const now = Date.now();
  if (order === 'updates') {
    const today = Math.floor(now / DAY);
    return sources.map(item => ({ item, rate: updateRate(all[item.source]?.days, today) }))
      .sort((a, b) => b.rate - a.rate)
      .map(({ item }) => item);
  }
  const failing = (source: string) => {
    const item = all[source];
    return Boolean(item?.failedAt && now - item.failedAt < DAY && !(item.okAt && item.okAt > item.failedAt));
  };
  const used = (source: string) => Math.floor(Math.log2((usage?.get(source) ?? 0) + 1));
  return sources
    .map((item, index) => ({ item, index }))
    .sort((a, b) =>
      Number(failing(a.item.source)) - Number(failing(b.item.source)) ||
      used(b.item.source) - used(a.item.source) ||
      a.index - b.index)
    .map(({ item }) => item);
}
