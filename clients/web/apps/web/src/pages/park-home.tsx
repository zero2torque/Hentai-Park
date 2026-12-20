import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { api, type Source, type ApiWork } from '../api.js';
import { SourceCatalog, SourceNames, hrefFor, navigateClick } from '../app/app-context.js';
import { categoryInScope, computeBatchAspect, MediaPlaceholderIcon } from '../browse-ui.js';
import { browseSession } from '../browse-session-cache.js';
import { CoverImage } from '../cover-image.js';
import { getLanguage, languageNames, setLanguage, t, useLanguage } from '../i18n.js';
import { errorMessage } from '../page-ui.js';
import { usePreferences } from '../preferences.js';
import { ReadVerification } from '../source-login-controls.js';
import { ParkMenu } from './park-menu.js';
import appIcon from '../app-icon.png';
import { rankSources, recordSourceFailure, recordSourceLoad } from '../source-rank.js';

const media = [
  { id: 'video', label: '视频', icon: 'M6 4h12q4 0 4 4v8q0 4-4 4H6q-4 0-4-4V8q0-4 4-4ZM10 8.5l6 3.5-6 3.5Z' },
  { id: 'image', label: '图片', icon: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM3 17l5-5 4 4 4-5 5 5M9 8a1 1 0 1 1-2 0 1 1 0 0 1 2 0' },
  { id: 'voice', label: '音声', icon: 'M3 13v-1a9 9 0 0 1 18 0v1M3 13h4v7H5q-2 0-2-2ZM21 13h-4v7h2q2 0 2-2Z' },
  { id: 'other', label: '其他', icon: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z' },
];
const sourceOrders = [
  { id: 'frequent', label: '常用' },
  { id: 'name', label: '名称' },
  { id: 'updates', label: '更新频率' },
  { id: 'default', label: '默认顺序' },
] as const;
// 来源名称生成稳定色相，供侧栏字母标识区分站点。
function hueOf(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) % 360;
  return hash;
}
function initialOf(name: string) {
  return (name.trim().match(/[\p{L}\p{N}]/u)?.[0] ?? '·').toUpperCase();
}
type Feed = { key: string; label: string; options?: { key: string; default?: unknown }[] };
type Navigate = (to: string, replace?: boolean) => void;

function listFeeds(source: Source) {
  const manifest = source.manifest;
  if (!source.enabled || source.installed === false || !manifest || manifest.metadataOnly ||
      manifest.rankingOnly || manifest.reverseSearchOnly || !Array.isArray(manifest.feeds) ||
      !(manifest.capabilities as {feed?:boolean})?.feed) return [];
  return manifest.feeds as Feed[];
}

// 仅采用来源声明的列表。销量、评分和泛排行榜不等同于热门。
function sortOptions(source: Source) {
  const feeds = listFeeds(source);
  const base = feeds.find(f => f.key === source.manifest?.defaultFeed) ?? feeds[0]!;
  const boards = source.manifest?.rankings;
  const heatBoard = Array.isArray(boards)
    ? boards.find(board => board.feed && /站内热度|站内热门/.test(board.metric))
    : undefined;
  const hot = feeds.find(f => /^(hot|popular|trending)$/i.test(f.key) || f.label === '热门')
    ?? feeds.find(f => /热门/.test(f.label))
    ?? feeds.find(f => f.key === heatBoard?.feed);
  const latest = feeds.find(f => /^(最新|最近更新|最新上传|资源更新)$/.test(f.label))
    ?? feeds.find(f => /^(latest|recent|uploads)$/i.test(f.key))
    ?? feeds.find(f => f.key === 'new' || /最新/.test(f.label));
  const choices = [];
  if (hot) choices.push({ id: 'hot', label: '热门', feed: hot });
  if (latest && latest !== hot) choices.push({ id: 'latest', label: '最新', feed: latest });
  if (choices.length < 2 && !choices.some(choice => choice.feed === base)) {
    choices.unshift({ id: 'default', label: '来源默认', feed: base });
  }
  return choices;
}

export function ParkHome({ active, navigate }: { active: boolean; navigate: Navigate }) {
  const catalog = useContext(SourceCatalog);
  const names = useContext(SourceNames);
  const prefs = usePreferences();
  const language = useLanguage();
  const preferredLanguage = String(prefs.settings.language ?? '');
  const [languageError, setLanguageError] = useState('');
  useEffect(() => {
    if (!prefs.ready || prefs.busy) return;
    setLanguageError('');
    void setLanguage(preferredLanguage).catch(error => setLanguageError(errorMessage(error)));
  }, [preferredLanguage, prefs.ready, prefs.busy]);
  // 详情页保活期间继续使用上次的来源与排序，避免详情地址覆盖列表。
  const search = window.location.search;
  const savedSearch = useRef(search);
  useEffect(() => {
    if (active) savedSearch.current = search;
  }, [active, search]);
  const query = new URLSearchParams(active ? search : savedSearch.current);
  const kind = media.find(item => query.get('media') === item.id) ?? media[0]!;
  const sourceOrder = sourceOrders.find(option => option.id === query.get('sourceOrder'))?.id ?? 'frequent';
  // 历史记录里各来源打开过的作品数，用于来源排序；读取失败时按其余信号排序。
  const [usage, setUsage] = useState<ReadonlyMap<string, number>>();
  useEffect(() => {
    let live = true;
    api.history({ limit: 100, uniqueWorks: true }).then(result => {
      const counts = new Map<string, number>();
      for (const entry of result.items) counts.set(entry.source, (counts.get(entry.source) ?? 0) + 1);
      if (live) setUsage(counts);
    }, () => { if (live) setUsage(new Map()); });
    return () => { live = false; };
  }, []);
  const available = (catalog.data ?? []).filter(source =>
    listFeeds(source).length && categoryInScope(String(source.manifest?.category), 'all', kind.id));
  // 缓存各分类的动态排序，避免页面加载过程中侧栏跳动。
  const orders = useRef(new Map<string, string[]>());
  let sources = available;
  if (sourceOrder === 'name') {
    const compare = new Intl.Collator(getLanguage(), { numeric: true, sensitivity: 'base' }).compare;
    sources = available.toSorted((a, b) => compare(names[a.source] ?? a.source, names[b.source] ?? b.source));
  } else if (sourceOrder === 'updates' || sourceOrder === 'frequent') {
    const availableById = new Map(available.map(item => [item.source, item]));
    const key = kind.id + ':' + sourceOrder;
    let order = orders.current.get(key);
    if (sourceOrder === 'frequent' && !usage) {
      sources = [];
    } else {
      if (!order || order.length !== available.length || !order.every(id => availableById.has(id))) {
        order = rankSources(available, usage, sourceOrder).map(item => item.source);
        orders.current.set(key, order);
      }
      sources = order.map(id => availableById.get(id)!);
    }
  }
  const source = sources.find(item => item.source === query.get('source')) ?? sources[0];
  const choices = source ? sortOptions(source) : [];
  const choice = choices.find(item => item.id === query.get('sort')) ?? choices[0];
  const change = (category: string, site?: string, sort?: string, order = sourceOrder) => {
    const next = new URLSearchParams({ media: category });
    if (site) next.set('source', site);
    if (sort) next.set('sort', sort);
    if (order !== 'frequent') next.set('sourceOrder', order);
    navigate('/discover?' + next, true);
    if (order === sourceOrder) window.scrollTo(0, 0);
  };

  return <>
    <header className="park-header">
      <div className="park-bar">
        <a className="park-brand" href="/discover" onClick={event => navigateClick(event, navigate, '/discover')}>
          <img src={appIcon} alt="" width="32" height="32" />
          <span>HentaiPark</span>
        </a>
        <nav className="park-media" aria-label={t('内容范围与媒体筛选')}>
          {media.map(item => <button key={item.id} aria-pressed={item === kind}
            onClick={() => { if (item !== kind) change(item.id); }}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d={item.icon} />
            </svg><span>{t(item.label)}</span>
          </button>)}
        </nav>
        <ParkMenu label={t('界面语言')} value={preferredLanguage} disabled={!prefs.ready || prefs.busy}
          options={[{ id: '', label: t('跟随系统') }, ...Object.entries(languageNames).map(([id, label]) => ({ id, label, lang: id }))]}
          onChange={language => void prefs.save({ language })}>
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
            <circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18" />
          </svg>
          <span aria-hidden="true">{languageNames[language]}</span>
        </ParkMenu>
      </div>
    </header>
    <div className="park">
      <aside key={kind.id} aria-label={t('内容来源')}>
        <div className="park-source-heading">
          <h2>{t('内容来源')}<span>{available.length}</span></h2>
          <ParkMenu label={t('来源排序')} value={sourceOrder}
            options={sourceOrders.map(({ id, label }) => ({ id, label: t(label) }))}
            onChange={order => {
              orders.current.delete(kind.id + ':' + order);
              change(kind.id, source?.source, choice?.id, order);
            }}>
            <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <path d="M2 4h12M2 8h8M2 12h4" />
            </svg>
            <span>{t(sourceOrders.find(option => option.id === sourceOrder)!.label)}</span>
          </ParkMenu>
        </div>
        <div className="park-sources">
          {sources.map(item => {
            const name = names[item.source] ?? item.source;
            return <button key={item.source} aria-pressed={item === source}
              style={{'--hue': hueOf(name)} as CSSProperties}
              onClick={() => { if (item !== source) change(kind.id, item.source); }}>
              <span className="park-mark" aria-hidden="true">{initialOf(name)}</span>
              <span className="park-source-name">{name}</span>
            </button>;
          })}
        </div>
      </aside>
      <section className="park-results">
        {source && choice && <>
          <div className="park-tools">
            <div className="park-title">
              <p>{t(kind.label)}</p>
              <h1>{names[source.source] ?? source.source}</h1>
            </div>
            {choices.length > 1 && <div className="park-order" role="group" aria-label={t('排序')}>
              {choices.map(option => <button key={option.id}
                aria-pressed={choice === option} onClick={() => change(kind.id, source.source, option.id)}>
                {t(option.label)}
              </button>)}
            </div>}
          </div>
          {prefs.ready && <Results key={JSON.stringify([source.source,choice.feed.key])}
            source={source} feed={choice.feed} active={active} navigate={navigate} />}
        </>}
        {languageError && <p className="park-message" role="alert">{languageError}</p>}
        {catalog.error != null || prefs.error ? <div className="park-message" role="alert">
          <p>{catalog.error ? errorMessage(catalog.error) : prefs.error}</p>
          <button onClick={() => window.dispatchEvent(new Event(prefs.error ? 'hp:invalidate' : 'hp:retry-read'))}>{t('重试')}</button>
        </div> : !source && <div className="park-message"><p role="status">{t(catalog.loading || (sourceOrder === 'frequent' && !usage) ? '正在加载' : '没有结果')}</p></div>}
      </section>
    </div>
  </>;
}

function Results({source, feed, active, navigate}: {source: Source; feed: Feed; active: boolean; navigate: Navigate}) {
  const { settings } = usePreferences();
  const privateMode = settings.incognito === true;
  const [requested, setRequested] = useState(false);
  const canLoad = settings.dataSavingMode !== 'super' || requested;
  const filters = JSON.stringify(Object.fromEntries((feed.options ?? [])
    .filter(option => option.default !== undefined).map(option => [option.key, option.default])));
  const session = useMemo(() => browseSession(source, feed.key, filters, privateMode),
    [source, feed.key, filters, privateMode]);
  const {pages, error, loading, loadingMore} = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const firstPage = pages[0];
  const latest = sortOptions(source).some(option => option.id === 'latest' && option.feed.key === feed.key);
  useEffect(() => {
    if (!canLoad || privateMode) return;
    if (firstPage) {
      recordSourceLoad(source.source, latest ? firstPage.items : []);
    } else if (error != null) {
      recordSourceFailure(source.source);
    }
  }, [firstPage, latest, error, canLoad, source.source, privateMode]);
  useEffect(() => {
    if (active && canLoad) return session.retainVisibleShelf();
  }, [active, canLoad, session]);
  useEffect(() => {
    if (active && canLoad && !loading && !loadingMore && !error) void session.load();
  }, [active, canLoad, session, pages, loading, loadingMore, error]);

  // 滚动接近列表底部时自动加载下一页；离开视图或出错时停止。
  const sentinel = useRef<HTMLDivElement>(null);
  const more = pages.at(-1)?.page.nextCursor;
  useEffect(() => {
    const node = sentinel.current;
    if (!active || !canLoad || !node || !more || loading || loadingMore || error) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        void session.load(true, true);
      }
    }, { rootMargin: '0px 0px 600px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, canLoad, more, loading, loadingMore, error, session]);

  const works = useMemo(() => {
    const unique = new Map<string, ApiWork>();
    for (const page of pages) {
      for (const work of [...(page.sections?.flatMap(section => section.items) ?? []), ...page.items]) {
        if (!work.blocked && !unique.has(work.workId)) unique.set(work.workId,work);
      }
    }
    return [...unique.values()];
  }, [pages]);
  if (!canLoad) {
    return <div className="park-message">
      <button className="park-primary" onClick={() => setRequested(true)}>{t('加载站点作品')}</button>
    </div>;
  }
  const aspect = computeBatchAspect(works.slice(0, 20), String(source.manifest?.type), String(source.manifest?.category));
  return <>
    <div className="park-grid" data-wide={aspect > 1.12} aria-busy={loading || loadingMore}>
      {!pages.length && !error && Array.from({length: 8}, (_,i) =>
        <div className="park-skeleton" key={i} aria-hidden="true">
          <div style={{aspectRatio:aspect}} /><span /><span />
        </div>)}
      {works.map(work => {
        let href = hrefFor(work);
        if (work.category === 'shortvideo' && href.startsWith('/source/')) {
          href += '&' + new URLSearchParams({feed:feed.key,filters});
        }
        return <article key={work.workId}>
          <div className={'park-art' + (work.coverBlurred ? ' source-blurred' : '')} style={{aspectRatio:aspect}}>
            {work.coverAuthorization
              ? <CoverImage authorization={work.coverAuthorization} alt="" className="cover-image" scope="cards" allowUnblur />
              : <MediaPlaceholderIcon mediaKind={work.mediaKind} category={work.category} />}
          </div>
          <a href={href} onClick={event => navigateClick(event,navigate,href)}>{work.title}</a>
        </article>;
      })}
    </div>
    {error != null ? <div className="park-message" role="status">
      <p>{errorMessage(error)}</p>
      <ReadVerification source={source.source} error={error} onRetry={() => void session.retry()} />
      <button onClick={() => void session.retry()}>{t('重试')}</button>
    </div> : more ? <div className="park-more" ref={sentinel} role="status">
      {loadingMore && <><span className="park-spinner" aria-hidden="true" />{t('正在加载')}</>}
    </div> : !works.length && pages.length > 0 && <div className="park-message"><p role="status">{t('没有结果')}</p></div>}
  </>;
}
