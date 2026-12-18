// 启动 Web 应用并订阅实例事件。验证完成由发起页面重读，避免全局刷新取消重试。
import {
  StrictMode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { createRoot } from 'react-dom/client';
import { ConfirmProvider, StatusMessage, ToastHost, applySeedTheme } from '@hentai-park/design-system';
import { chapterIdentityKey, workIdentityKey } from '@hentai-park/domain-model';
import './tokens.css';
import './styles.css';
import './controls.css';
import './desktop.css';
import './refactor-ux.css';
import './park.css';
import { ParkHome } from './pages/park-home.js';
import appIcon from './app-icon.png';
import { allPages, api, request, subscribeEvents, type Session } from './api.js';
import {
  AppNavigate,
  CategoryCatalog,
  type LibraryCategory,
  KeepAliveView,
  SourceCatalog,
  SourceNames,
  currentRoute,
  navigateClick,
} from './app/app-context.js';
import { AppLockGate } from './app-lock.js';
import { clearBrowseSessions, handleBrowseSessionEvent } from './browse-session-cache.js';
import { configureCoverCache } from './cover-image.js';
import { pluginText, setLanguage, t, useLanguage } from './i18n.js';
import {
  consumeBackDismissForNavigation,
  downloadKey,
  recordInternalPush,
  resolveThemePreference,
  setThemeMode,
  sharedStateStore,
  usePageLifecycle,
  useScrollRestoration,
  useSharedState,
  useThemeMode,
} from './native.js';
import { PageHeader, errorMessage, useAsync, useServerVersion } from './page-ui.js';
import { DiscoverPage } from './pages/discover-page.js';
import { CommentLinkDestination } from './content-controls.js';
import { PreferenceSettingsContext as PreferenceContext, PreferencesProvider, usePreferences } from './preferences.js';

/* Route-level React.lazy code splitting for secondary/heavy views */
const OfflinePage = lazy(() => import('./data-controls.js').then((m) => ({ default: m.OfflinePage })));
const DownloadsPage = lazy(() => import('./pages/downloads-page.js').then((m) => ({ default: m.DownloadsPage })));
const LibraryPage = lazy(() => import('./pages/library-page.js').then((m) => ({ default: m.LibraryPage })));
const SettingsPage = lazy(() => import('./settings-page.js').then((m) => ({ default: m.SettingsPage })));
const SearchPage = lazy(() => import('./pages/search-page.js').then((m) => ({ default: m.SearchPage })));
const ReverseSearch = lazy(() => import('./pages/search-page.js').then((m) => ({ default: m.ReverseSearch })));
const SourcePage = lazy(() => import('./pages/source-page.js').then((m) => ({ default: m.SourcePage })));
const SourcesPage = lazy(() => import('./pages/source-page.js').then((m) => ({ default: m.SourcesPage })));
const WorkPage = lazy(() => import('./pages/work-page.js').then((m) => ({ default: m.WorkPage })));
const ReaderPage = lazy(() => import('./pages/reader-page.js').then((m) => ({ default: m.ReaderPage })));
const AlbumPage = lazy(() => import('./pages/album-page.js').then((m) => ({ default: m.AlbumPage })));
const RankingsPage = lazy(() => import('./rankings.js').then((m) => ({ default: m.RankingsPage })));
const SubscriptionsPage = lazy(() => import('./subscriptions-page.js').then((m) => ({ default: m.SubscriptionsPage })));
const ChannelPage = lazy(() => import('./extended-pages.js').then((m) => ({ default: m.ChannelPage })));
const GameDownloadRecovery = lazy(() => import('./extended-pages.js').then((m) => ({ default: m.GameDownloadRecovery })));
const PostPage = lazy(() => import('./extended-pages.js').then((m) => ({ default: m.PostPage })));
const TavernLibraryPage = lazy(() => import('./extended-pages.js').then((m) => ({ default: m.TavernLibraryPage })));
const LogsPage = lazy(() => import('./pages/logs-and-licenses.js').then((m) => ({ default: m.LogsPage })));
const LicensesPage = lazy(() => import('./pages/logs-and-licenses.js').then((m) => ({ default: m.LicensesPage })));

function SessionGate() {
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState('');
  const [ageConfirmed, setAgeConfirmed] = useState<boolean>();
  const [check, setCheck] = useState(0);

  useEffect(() => {
    const recheck = () => setCheck((value) => value + 1);
    window.addEventListener('hp:recheck-session', recheck);
    return () => window.removeEventListener('hp:recheck-session', recheck);
  }, []);

  useEffect(() => {
    if (!session?.authenticated) {
      setAgeConfirmed(undefined);
      return;
    }
    if (session.locked) return;
    let live = true;
    void api
      .settings()
      .then(async (value) => {
        await setLanguage(String(value.settings.language ?? ''));
        if (live) {
          setAgeConfirmed(value.settings.ageConfirmed === true);
        }
      })
      .catch((reason) => {
        if (live && session.locked !== true) setError(errorMessage(reason));
      });
    return () => {
      live = false;
    };
  }, [session?.authenticated, session?.locked, check]);

  const priorSession = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!session) return;
    if (!session.authenticated || (priorSession.current && priorSession.current !== session.sessionId)) clearBrowseSessions();
    priorSession.current = session.sessionId;
  }, [session?.sessionId, session?.authenticated]);

  const refresh = useCallback(() => {
    setError(undefined);
    void api.session
      .get()
      .then(setSession)
      .catch((reason) => setError(errorMessage(reason)));
  }, []);

  useEffect(() => {
    refresh();
    const expire = () =>
      setSession((value) => (value ? { ...value, authenticated: false } : { sessionId: '', mode: 'server', authenticated: false }));
    window.addEventListener('hp:unauthorized', expire);
    window.addEventListener('hp:retry-read', refresh);
    return () => {
      window.removeEventListener('hp:unauthorized', expire);
      window.removeEventListener('hp:retry-read', refresh);
    };
  }, [refresh]);

  const login = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const value = await api.session.login(token);
      setToken('');
      setSession(value);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  if (session?.authenticated && session.locked === true) {
    return (
      <AppLockGate initialLocked onUnlock={refresh}>
        <div style={{ minHeight: '100dvh' }} />
      </AppLockGate>
    );
  }
  if (session?.authenticated && ageConfirmed === true) {
    return (
      <PreferencesProvider key={session.sessionId}>
        <AppLockGate initialLocked={session.locked === true}>
          <App mode={session.mode} />
        </AppLockGate>
      </PreferencesProvider>
    );
  }
  if (session?.authenticated) {
    return (
      <main className="session-gate">
        <section className="session-panel">
          <div className="session-brand">
            <img src={appIcon} alt="" />
            <strong>HentaiPark</strong>
          </div>
          <h1>{ageConfirmed === false ? t('年龄与隐私确认') : t('正在读取实例设置')}</h1>
          <p>{t('本实例包含仅供成年人浏览的内容。收藏、进度与后台任务由整个单用户实例共享；图片反搜上传仅用于本次查询。')}</p>
          {ageConfirmed === false ? (
            <button
              className="primary-link"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void api
                  .updateSettings({ ageConfirmed: true })
                  .then(() => setAgeConfirmed(true))
                  .catch((reason) => setError(errorMessage(reason)))
                  .finally(() => setBusy(false));
              }}
            >
              {t('我已满18岁并继续')}
            </button>
          ) : null}
          {error ? (
            <StatusMessage tone="danger" title={t('读取或确认失败')}>
              {error}
              <button className="chip" onClick={refresh}>
                {t('重试')}
              </button>
            </StatusMessage>
          ) : null}
        </section>
      </main>
    );
  }
  return (
    <main className="session-gate">
      <section className="session-panel">
        <div className="session-brand">
          <img src={appIcon} alt="" />
          <strong>HentaiPark</strong>
        </div>
        <h1>{session ? t('登录实例') : t('正在连接实例')}</h1>
        <p>{t('当前页面地址会保留，认证后继续。')}</p>
        {!session ? <p className="session-help">{t('请确认实例已启动且当前地址可访问。')}</p> : null}
        {session ? (
          <form onSubmit={(e) => void login(e)}>
            <label>
              {t('实例访问凭据')}
              <input
                type="password"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                autoComplete="current-password"
                required={session.mode === 'server'}
              />
            </label>
            <button className="primary-link" disabled={busy} type="submit">
              {busy ? t('正在登录') : t('登录')}
            </button>
          </form>
        ) : null}
        {error ? (
          <StatusMessage tone="danger" title={t('连接或认证失败')}>
            {error}
          </StatusMessage>
        ) : null}
      </section>
    </main>
  );
}

function App({ mode: _mode }: { mode: Session['mode'] }) {
  const language = useLanguage();
  const preferences = usePreferences();
  const sourceNameVersion = useServerVersion(['plugin.installed','account.updated','sync.required']);
  const sourceNameState = useAsync(() => allPages(api.sources), [], undefined, { refreshKey: sourceNameVersion });
  const sourceNames = useMemo(
    () =>
      Object.fromEntries(
        (sourceNameState.data ?? []).map((item) => [
          item.source,
          pluginText(item.manifest ?? {}, String(item.manifest?.name ?? item.source)),
        ]),
      ),
    [sourceNameState.data, language],
  );
  const [categoryAttempt, setCategoryAttempt] = useState(0);
  const categoryVersion = useServerVersion(['collection.changed', 'backup.restored', 'sync.required']);
  const categories = useAsync(
    (signal) => request<{ items: LibraryCategory[] }>('/api/v1/categories', { signal }),
    [], undefined, { refreshKey: categoryVersion + categoryAttempt },
  );
  const retryCategories = useCallback(() => setCategoryAttempt((value) => value + 1), []);
  const categoryCatalog = useMemo(() => {
    const items = categories.data?.items ?? [];
    return {
      items,
      names: Object.fromEntries(items.map(({ id, name }) => [id, name])),
      loading: categories.loading,
      error: categories.error,
      retry: retryCategories,
    };
  }, [categories.data, categories.loading, categories.error, retryCategories]);

  const [location, setLocation] = useState(currentRoute());
  const shared = useSharedState();
  const theme = useThemeMode();
  const themePreference = useRef<unknown>(preferences.settings.theme);
  themePreference.current = preferences.settings.theme;
  const [syncError, setSyncError] = useState('');
  const [notice, setNotice] = useState('');
  const browserNotice = useRef('');

  useEffect(() => {
    if (!notice || notice === browserNotice.current || shared.incognito || !shared.notificationsEnabled) return;
    browserNotice.current = notice;
    // Never request permission from a background event.  A user who already
    // granted browser notifications receives only a generic message, so work
    // titles and source names cannot leak to a lock screen.
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try { new Notification('HentaiPark', { body: t('订阅有新内容'), tag: 'hentai-park-subscriptions' }); } catch { /* browser denied the optional API */ }
  }, [notice, shared.incognito, shared.notificationsEnabled]);

  useEffect(() => {
    const handler = (event: Event) => setSyncError(String((event as CustomEvent).detail ?? t('同步失败')));
    window.addEventListener('hp:sync-error', handler);
    return () => window.removeEventListener('hp:sync-error', handler);
  }, []);

  const currentPath = location.split('?')[0]!.split('#')[0]!;
  const isConsuming = /^\/(?:read|watch)\//.test(currentPath);
  const isKeepAliveRoot =
    currentPath === '/' ||
    currentPath === '/discover' ||
    currentPath === '/library' ||
    currentPath === '/downloads' ||
    currentPath === '/settings';

  useScrollRestoration(location, shared.incognito, !isConsuming && !isKeepAliveRoot);
  usePageLifecycle(
    useCallback((visible: boolean) => window.dispatchEvent(new CustomEvent('hp:page-visibility', { detail: { visible } })), []),
  );

  useEffect(() => {
    const onPop = () => setLocation(currentRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.themeChanging = 'true';
    root.dataset.theme = theme;
    root.dataset.coverBlur = String(shared.coverBlur);
    applySeedTheme(
      preferences.settings.seedColor as number | string | undefined,
      theme,
      isConsuming ? '#080b10' : undefined,
    );
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        delete root.dataset.themeChanging;
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      if (secondFrame) cancelAnimationFrame(secondFrame);
      delete root.dataset.themeChanging;
    };
  }, [theme, shared.coverBlur, preferences.settings.seedColor, isConsuming]);

  useEffect(() => {
    let live = true;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let pending = false;
    const openedAt = Date.now();
    const refresh = async () => {
      if (running) {
        pending = true;
        return;
      }
      running = true;
      const id = ++generation;
      try {
        const [library, history, downloads, settings] = await Promise.all([
          allPages(api.library),
          allPages(api.history),
          allPages(api.downloads),
          api.settings(),
        ]);
        if (!live || id !== generation) return;
        void setLanguage(String(settings.settings.language ?? '')).catch((error) => setSyncError(errorMessage(error)));
        configureCoverCache(Number(settings.settings.cacheLimitMb ?? 1024));
        setThemeMode(resolveThemePreference(settings.settings.theme));
        sharedStateStore.setState(
          {
            collections: Object.fromEntries(library.map((item) => [workIdentityKey({ source: item.source, id: item.workId }), item])),
            collectionsReady: true,
            downloads: Object.fromEntries(
              downloads.map((item) => {
                const key = downloadKey(item);
                return [key, { key, status: item.status, updatedAt: Date.parse(item.updatedAt ?? '') || 0 }];
              }),
            ),
            progress: (() => {
              const map: Record<string, { position: number; duration?: number; page?: number; pageCount?: number; updatedAt: number }> = {};
              for (const item of history) {
                const entry = {
                  position: item.position ?? 0,
                  duration: item.duration ?? undefined,
                  page: item.page ?? undefined,
                  pageCount: item.pageCount ?? undefined,
                  updatedAt: Date.parse(item.updatedAt ?? '') || 0,
                };
                const workKey = workIdentityKey({ source: item.source, id: item.workId });
                if (item.chapterId) {
                  map[chapterIdentityKey({ source: item.source, workId: item.workId, chapterId: item.chapterId })] = entry;
                }
                const prevWork = map[workKey];
                if (!prevWork || entry.updatedAt >= prevWork.updatedAt) {
                  map[workKey] = entry;
                }
              }
              return map;
            })(),
            incognito: settings.settings.incognito === true,
            notificationsEnabled: settings.settings.notificationsEnabled === true,
            blockedWords: Array.isArray(settings.settings.blockedWords)
              ? settings.settings.blockedWords.filter((x): x is string => typeof x === 'string')
              : [],
            coverBlur: settings.settings.coverBlur === true,
          },
          false,
        );
        setSyncError('');
      } catch (error) {
        if (live) window.dispatchEvent(new CustomEvent('hp:sync-error', { detail: errorMessage(error) }));
      } finally {
        running = false;
        if (pending && live) {
          pending = false;
          schedule();
        }
      }
    };

    const colorScheme = matchMedia('(prefers-color-scheme: dark)');
    const themeChanged = () => {
      if (themePreference.current === 'system') setThemeMode(resolveThemePreference('system'));
    };
    colorScheme.addEventListener('change', themeChanged);
    window.addEventListener('languagechange', themeChanged);

    const changedTypes = new Set<string>();
    const schedule = (event?: Event | { eventType: string }) => {
      const evtType = event && 'eventType' in event ? event.eventType : 'sync.required';
      if (evtType === 'download.telemetry') return;
      changedTypes.add(evtType);
      generation++;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const eventTypes = [...changedTypes];
        changedTypes.clear();
        window.dispatchEvent(new CustomEvent('hp:server-update', { detail: { eventTypes } }));
        void refresh();
      }, 140);
    };

    const invalidateBrowse = () => clearBrowseSessions();
    window.addEventListener('hp:invalidate', invalidateBrowse);

    const committed = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; keys?: unknown }>).detail;
      const visualSettings = ['theme', 'seedColor', 'language', 'desktopScale'];
      if (
        detail?.path === '/api/v1/settings' &&
        Array.isArray(detail.keys) &&
        detail.keys.length > 0 &&
        detail.keys.every((key) => typeof key === 'string' && visualSettings.includes(key))
      ) {
        return;
      }
      schedule();
    };

    window.addEventListener('hp:committed', committed);
    window.addEventListener('hp:invalidate', schedule);
    void refresh();
    const stop = subscribeEvents((event) => {
      // 手动验证由原页面重读失败的那一项，保留各页已有的列表、分页和其他站点结果。
      if (event.eventType === 'account.updated' && event.payload?.operation === 'sources.verify-browser') return;
      handleBrowseSessionEvent(event);
      if (
        event.eventType === 'subscription.updated' &&
        event.payload?.contentId &&
        event.payload?.notify !== false &&
        Date.parse(event.createdAt ?? '') >= openedAt &&
        sharedStateStore.getSnapshot().notificationsEnabled
      ) {
        setNotice(t('订阅有新内容'));
      }
      schedule(event);
    });

    return () => {
      live = false;
      colorScheme.removeEventListener('change', themeChanged);
      window.removeEventListener('languagechange', themeChanged);
      window.removeEventListener('hp:invalidate', invalidateBrowse);
      if (timer) clearTimeout(timer);
      stop();
      window.removeEventListener('hp:committed', committed);
      window.removeEventListener('hp:invalidate', schedule);
    };
  }, []);

  const previousPath = useRef(window.location.pathname);
  useEffect(() => {
    const path = location.split('?')[0]!.split('#')[0]!;
    if (previousPath.current !== path) {
      previousPath.current = path;
      if (!location.includes('#')) document.getElementById('page-content')?.focus({ preventScroll: true });
    }
  }, [location]);

  const navigate = useCallback((to: string, replace = false) => {
    if (to === currentRoute()) return;
    if (!window.dispatchEvent(new CustomEvent('hp:before-navigate', { cancelable: true }))) return;
    if (consumeBackDismissForNavigation(replace)) {
      // 弹层已经占了一次历史记录。进入目标后，后退应直接抵达打开弹层的页面。
      window.history.replaceState({ hpFrom: currentRoute() }, '', to);
    } else if (replace) {
      window.history.replaceState({}, '', to);
    } else {
      recordInternalPush();
      window.history.pushState({ hpFrom: currentRoute() }, '', to);
    }
    setLocation(to);
  }, []);

  const home = currentPath === '/' || currentPath === '/discover';

  return (
    <AppNavigate.Provider value={navigate}>
      <PreferenceContext.Provider value={preferences.settings}>
        <SourceCatalog.Provider value={sourceNameState}>
          <SourceNames.Provider value={sourceNames}>
            <CategoryCatalog.Provider value={categoryCatalog}>
              <main id="main-content" className={home ? 'park-home' : 'app-shell park-detail' + (isConsuming ? ' is-consuming' : '')}>
                <div id="page-content" tabIndex={-1}>
                  {!home && !isConsuming && (
                    <nav className="park-back">
                      <button onClick={() => window.history.state?.hpFrom ? window.history.back() : navigate('/discover')}>
                        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M15 18l-6-6 6-6" />
                        </svg>
                        {t('返回')}
                      </button>
                      <a href="/discover" onClick={(event) => navigateClick(event, navigate, '/discover')}>
                        <img src={appIcon} alt="" width="28" height="28" />
                        HentaiPark
                      </a>
                    </nav>
                  )}
                  {syncError && <StatusMessage tone="danger" title={t('状态同步失败')}>{syncError}</StatusMessage>}
                  <RouterSwitch location={location} navigate={navigate} incognito={shared.incognito} />
                </div>
              </main>
            </CategoryCatalog.Provider>
          </SourceNames.Provider>
        </SourceCatalog.Provider>
      </PreferenceContext.Provider>
    </AppNavigate.Provider>
  );
}

function ConnectionNotice() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) window.dispatchEvent(new Event('hp:retry-read'));
    };
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online ? null : <aside className="instance-status" role="status">
    {t('浏览器离线。已载入的页面可以查看，读取实例文件和保存更改需要重新连接。')}
  </aside>;
}

function RouterSwitch({
  location,
  navigate,
  incognito,
}: {
  location: string;
  navigate: (to: string, replace?: boolean) => void;
  incognito?: boolean;
}) {
  const [path, search] = location.split('#')[0]!.split('?');
  const params = new URLSearchParams(search?.split('#')[0]);
  const query = params.get('q') ?? '';

  const isDiscoverRoot = path === '/' || path === '/discover';
  const isLibraryRoot = path === '/library';
  const isDownloadsRoot = path === '/downloads';
  const isSettingsRoot = path === '/settings';

  const [mountedRoots, setMountedRoots] = useState(() => ({
    discover: isDiscoverRoot,
    library: isLibraryRoot,
    downloads: isDownloadsRoot,
    settings: isSettingsRoot,
  }));

  useEffect(() => {
    setMountedRoots((prev) => ({
      discover: prev.discover || isDiscoverRoot,
      library: prev.library || isLibraryRoot,
      downloads: prev.downloads || isDownloadsRoot,
      settings: prev.settings || isSettingsRoot,
    }));
  }, [isDiscoverRoot, isLibraryRoot, isDownloadsRoot, isSettingsRoot]);

  const isAnyRoot = isDiscoverRoot || isLibraryRoot || isDownloadsRoot || isSettingsRoot;

  return (
    <>
      {mountedRoots.discover ? (
        <KeepAliveView active={isDiscoverRoot} storageKey="/discover" incognito={incognito}>
          <ParkHome active={isDiscoverRoot} navigate={navigate} />
        </KeepAliveView>
      ) : null}
      {mountedRoots.library ? (
        <KeepAliveView active={isLibraryRoot} storageKey="/library" incognito={incognito}>
          <Suspense fallback={<StatusMessage title={t('正在加载')} />}>
            <LibraryPage
              navigate={navigate}
              view={params.get('view') === 'recent' ? 'recent' : 'favorites'}
              category={params.get('category') ?? ''}
            />
          </Suspense>
        </KeepAliveView>
      ) : null}
      {mountedRoots.downloads ? (
        <KeepAliveView active={isDownloadsRoot} storageKey="/downloads" incognito={incognito}>
          <Suspense fallback={<StatusMessage title={t('正在加载')} />}>
            <DownloadsPage active={isDownloadsRoot} navigate={navigate} />
          </Suspense>
        </KeepAliveView>
      ) : null}
      {mountedRoots.settings ? (
        <KeepAliveView active={isSettingsRoot} storageKey="/settings" incognito={incognito}>
          <Suspense fallback={<StatusMessage title={t('正在加载')} />}>
            <SettingsPage navigate={navigate} />
          </Suspense>
        </KeepAliveView>
      ) : null}

      {!isAnyRoot ? (
        <Suspense fallback={<StatusMessage title={t('正在加载')} />}>
          {path === '/open-comment' ? (
            <CommentLinkDestination />
          ) : path === '/game-download' ? (
            <GameDownloadRecovery />
          ) : path === '/sites' ? (
            <DiscoverPage sitesOnly navigate={navigate} />
          ) : path === '/history' ? (
            <LibraryPage view={params.get('mode') === 'continue' ? 'continue' : 'history'} category="" navigate={navigate} />
          ) : path.startsWith('/domain/') ? (
            <DiscoverPage key={path} category={decodeURIComponent(path.split('/')[2] ?? '')} navigate={navigate} />
          ) : path === '/rankings' ? (
            <RankingsPage search={search ?? ''} navigate={navigate} />
          ) : path === '/reverse-search' || (path === '/search' && params.get('mode') === 'reverse') ? (
            <ReverseSearch navigate={navigate} />
          ) : path === '/search' ? (
            <SearchPage
              selection={JSON.stringify({
                sources: params.getAll('sources'),
                mediaKind: params.get('mediaKind') ?? undefined,
                category: params.get('category') ?? undefined,
              })}
              initialKeywords={params.get('keywords') ?? ''}
              initialFilters={params.get('filters') ?? ''}
              initialQuery={query}
              initialScope={params.get('scope') ?? 'all'}
              initialSource={params.get('source') ?? ''}
              initialCursor={params.get('cursor') ?? ''}
              initialLimit={Number(params.get('limit') ?? '24')}
              initialView={
                params.get('view') === 'grouped'
                  ? 'grouped'
                  : params.get('view') === 'grid'
                    ? 'grid'
                    : params.get('view') === 'list'
                      ? 'list'
                      : 'grouped'
              }
              navigate={navigate}
            />
          ) : path.startsWith('/album/') ? (
            <AlbumPage key={path + '?' + (search ?? '')} source={decodeURIComponent(path.split('/')[2] ?? '')} search={search ?? ''} navigate={navigate} />
          ) : path === '/sources' ? (
            <SourcesPage navigate={navigate} />
          ) : path.startsWith('/source/') ? (
            <SourcePage
              key={decodeURIComponent(path.split('/')[2] ?? '')}
              source={decodeURIComponent(path.split('/')[2] ?? '')}
              navigate={navigate}
              renderEmbeddedReader={(parts, active) => (
                <ReaderPage key={JSON.stringify(parts)} active={active} embedded mode="watch" parts={parts} navigate={navigate} />
              )}
            />
          ) : path.startsWith('/work/') ? (
            <WorkPage
              key={path}
              parts={path.split('/').slice(2)}
              directory={params.get('directory') ?? undefined}
              requestedChapter={params.get('chapter') ?? undefined}
              navigate={navigate}
              renderArticleReader={(parts) => <ReaderPage key={parts.join(':')} mode="read" parts={parts} navigate={navigate} embedded />}
            />
          ) : path.startsWith('/read/') || path.startsWith('/watch/') ? (
            <ReaderPage
              key={JSON.stringify([path, params.get('page')])}
              requestedPage={Number(params.get('page'))}
              mode={path.startsWith('/watch/') ? 'watch' : 'read'}
              parts={path.split('/').slice(2)}
              navigate={navigate}
            />
          ) : path === '/subscriptions' ? (
            <SubscriptionsPage navigate={navigate} />
          ) : path.startsWith('/channel/') ? (
            <ChannelPage
              source={decodeURIComponent(path.split('/')[2] ?? '')}
              target={params.get('target') ?? undefined}
              kind={params.get('kind') ?? undefined}
              navigate={navigate}
            />
          ) : path.startsWith('/post/') ? (
            <PostPage source={decodeURIComponent(path.split('/')[2] ?? '')} workId={decodeURIComponent(path.split('/')[3] ?? '')} />
          ) : path === '/tavern' ? (
            <TavernLibraryPage />
          ) : path.startsWith('/offline/') ? (
            <OfflinePage taskId={decodeURIComponent(path.slice('/offline/'.length))} />
          ) : path === '/logs' ? (
            <LogsPage navigate={navigate} />
          ) : path === '/licenses' ? (
            <LicensesPage navigate={navigate} />
          ) : (
            <>
              <PageHeader title={t('页面不存在')} description={t('请检查链接，或返回发现继续浏览。')} />
              <a href="/discover" onClick={(event) => navigateClick(event, navigate, '/discover')}>
                {t('返回发现')}
              </a>
            </>
          )}
        </Suspense>
      ) : null}
    </>
  );
}

if (
  typeof navigator !== 'undefined' &&
  'serviceWorker' in navigator &&
  !((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV)
) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfirmProvider translate={t}>
      <ConnectionNotice />
      <SessionGate />
      <ToastHost />
    </ConfirmProvider>
  </StrictMode>,
);
