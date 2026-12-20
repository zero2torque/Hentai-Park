// 读取作品详情和章节。验证完成后按当前作品及失败阶段恢复读取，避免重复加载已成功的内容。
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { EmptyState, StatusMessage } from '@hentai-park/design-system';
import { workIdentityKey } from '@hentai-park/domain-model';
import { api, type ApiChapter } from '../api.js';
import { SourceNames, navigateClick } from '../app/app-context.js';
import { mediaLabels } from '../browse-ui.js';
import { CoverImage } from '../cover-image.js';
import { GameResources, TavernSourcePanel } from '../extended-pages.js';
import { t } from '../i18n.js';
import { StateView, errorMessage, useAsync, useServerVersion } from '../page-ui.js';
import { useOpenedSubscription } from '../subscription-navigation.js';
import {
  // 章节续页受阻时保留已读目录，只恢复该页。
  ReadVerification,
  // 确认目录失败是否具备原地验证能力。
  verificationIdOf,
} from '../source-login-controls.js';

export function WorkPage({
  parts,
  directory,
  requestedChapter,
  navigate,
  renderArticleReader,
}: {
  parts: string[];
  directory?: string;
  requestedChapter?: string;
  navigate: (to: string, replace?: boolean) => void;
  renderArticleReader: (parts: string[]) => ReactNode;
}) {
  const sourceNames = useContext(SourceNames);
  const source = decodeURIComponent(parts[0] ?? '');
  const id = decodeURIComponent(parts[1] ?? '');
  const [readRetry, retryRead] = useState<{ error: unknown }>();
  const interrupted = useRef<{
    error: unknown;
    work: Awaited<ReturnType<typeof api.work>>;
    chapters?: Awaited<ReturnType<typeof api.chapters>>;
    cursors: Set<string>;
  } | undefined>(undefined);
  const state = useAsync(
    async (signal) => {
      // 首次定位章节可能读过多页。仅当前错误触发的重试可接续，换作品或重新进入都从详情开始。
      const saved = readRetry && interrupted.current?.error === readRetry.error ? interrupted.current : undefined;
      interrupted.current = undefined;
      const work = saved?.work ?? await api.work(source, id, signal);
      let chapters = saved?.chapters;
      const cursors = saved?.cursors ?? new Set<string>();
      try {
        if (!chapters && !work.capabilities.metadataOnly && !['game', 'tavern'].includes(work.mediaKind)) {
          chapters = await api.chapters(source, id, { directoryId: directory }, signal);
        }
        while (requestedChapter && chapters && !chapters.items.some(row => row.chapterId === requestedChapter)) {
          const next = chapters.page?.nextCursor;
          if (!next || cursors.has(next)) break;
          const page = await api.chapters(source, id, { directoryId: directory, cursor: next }, signal);
          cursors.add(next);
          chapters.items = chapters.items.concat(page.items);
          chapters.page = page.page;
        }
      } catch (error) {
        if (!signal.aborted && verificationIdOf(error)) interrupted.current = { error, work, chapters, cursors };
        throw error;
      }
      return [work, chapters] as const;
    },
    [source, id, directory, requestedChapter],
    undefined,
    { cacheKey: 'work:' + JSON.stringify([source, id, directory, requestedChapter]), refreshKey: readRetry },
  );
  const historyVersion = useServerVersion();
  const resume = useAsync(() => api.history({ source, workId: id, resume: true, limit: 1 }), [source, id, historyVersion]);
  const [extra, setExtra] = useState<ApiChapter[]>([]);
  const [cursor, setCursor] = useState<string | null>();
  const [moreError, setMoreError] = useState<unknown>();
  const [loadingMore, setLoadingMore] = useState(false);
  const pageRequest = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    setExtra([]);
    setCursor(state.data?.[1]?.page?.nextCursor);
    setMoreError(undefined);
    setLoadingMore(false);
    return () => {
      pageRequest.current?.abort();
      pageRequest.current = undefined;
    };
  }, [state.data]);

  const work = state.data?.[0];
  const chapters = [...(state.data?.[1]?.items ?? []), ...extra];
  const requested = requestedChapter ? chapters.find(row => row.chapterId === requestedChapter) : undefined;
  const confirmed = Boolean(work && work.source === source && work.workId === id && !state.refreshing && !state.error);
  useOpenedSubscription(confirmed && (!requestedChapter || Boolean(requested)));
  const kind = work?.mediaKind;
  const playback = kind === 'video' || kind === 'voice';
  const webVideoOnly = playback && work?.capabilities.webVideo === true && work.capabilities.videos !== true;
  const canRead = Boolean(
    chapters.length &&
      work?.capabilities.metadataOnly !== true &&
      (playback
        ? work?.capabilities.videos || work?.capabilities.webVideo
        : kind === 'article' || work?.capabilities.chapter || work?.capabilities.textChapter),
  );
  const readable = (chapter: ApiChapter) =>
    chapter.nodeType ? ['audio', 'video', 'subtitle', 'image', 'script'].includes(chapter.nodeType) : canRead;
  const firstReadable = chapters.find(readable);
  const lastRead = resume.data?.items[0];
  const resumeChapter =
    lastRead?.chapterId &&
    work &&
    work.category !== 'live' &&
    !work.capabilities.metadataOnly &&
    !['game', 'tavern'].includes(work.mediaKind)
      ? { chapterId: lastRead.chapterId, nodeType: lastRead.nodeType ?? undefined }
      : undefined;
  const primaryChapter = resumeChapter ?? firstReadable;
  const [temporarilyVisible, setTemporarilyVisible] = useState(false);
  useEffect(() => setTemporarilyVisible(false), [source, id]);

  const chapterHref = (chapter: Pick<ApiChapter, 'chapterId' | 'nodeType'>) =>
    chapter.nodeType === 'directory'
      ? '/work/' + [source, id].map(encodeURIComponent).join('/') + '?directory=' + encodeURIComponent(chapter.chapterId)
      : (chapter.nodeType ? (['audio', 'video'].includes(chapter.nodeType) ? '/watch/' : '/read/') : playback ? '/watch/' : '/read/') +
        [source, id, chapter.chapterId].map(encodeURIComponent).join('/');
  const requestedHref = confirmed && requested && readable(requested) ? chapterHref(requested) : undefined;
  useEffect(() => {
    if (requestedHref) navigate(requestedHref, true);
  }, [requestedHref, navigate]);

  const more = async () => {
    if (!cursor || pageRequest.current) return;
    const request = pageRequest.current = new AbortController();
    setMoreError(undefined);
    setLoadingMore(true);
    try {
      const value = await api.chapters(source, id, { directoryId: directory, cursor }, request.signal);
      if (request.signal.aborted) return;
      setExtra((rows) => [...rows, ...value.items]);
      setCursor(value.page?.nextCursor);
    } catch (error) {
      if (!request.signal.aborted) setMoreError(error);
    } finally {
      if (pageRequest.current === request) {
        pageRequest.current = undefined;
        setLoadingMore(false);
      }
    }
  };
  const loadMore = cursor ? <div className="action-row">
    {moreError ? <>
      <span role="status">{errorMessage(moreError)}</span>
      <ReadVerification source={source} error={moreError} onRetry={() => void more()} />
    </> : null}
    <button className="chip" disabled={loadingMore} onClick={more}>
      {t(loadingMore ? '正在加载' : moreError ? '重试' : '加载更多章节')}
    </button>
  </div> : null;

  if (work && !temporarilyVisible && work.blocked) {
    return (
      <StatusMessage tone="warning" title={t('内容已被屏蔽')}>
        {t('该作品命中实例屏蔽词。')}
        <button className="chip" onClick={() => setTemporarilyVisible(true)}>
          {t('临时显示此作品')}
        </button>
      </StatusMessage>
    );
  }

  if (work?.mediaKind === 'article' && firstReadable && chapters.length === 1 && !cursor) {
    return renderArticleReader([source, id, firstReadable.chapterId].map(encodeURIComponent));
  }

  return (
    <StateView loading={state.loading && !work} error={state.error} empty={!work}
      read={{ source, onRetry: () => retryRead({ error: state.error }) }}>
      {work && (
        <>
          <section
            className={
              'detail-layout work-overview detail-' +
              work.mediaKind +
              (work.capabilities.metadataOnly ? ' detail-metadata detail-category-' + work.category : '') +
              (!work.coverAuthorization ? ' without-cover' : '')
            }
          >
            <div className={'detail-cover ' + (!work.coverAuthorization ? 'cover-empty' : '')}>
              {work.coverAuthorization ? (
                <CoverImage
                  authorization={work.coverAuthorization}
                  alt={work.title + t('封面')}
                  className="cover-image"
                  retryLabel={t('重试封面')}
                  eager
                  allowUnblur
                />
              ) : null}
              <span className="cover-kind">
                {t(work.capabilities.metadataOnly ? '资料' : mediaLabels[kind ?? ''] ?? kind ?? '')}
              </span>
            </div>

            <div className="work-overview-content">
              <h1>{work.title}</h1>
              <p className="chapter-state">{sourceNames[work.source] ?? work.source}</p>
              {work.summary?.trim() && <p className="lead">{work.summary}</p>}
              <div className="action-row">
                {primaryChapter ? (
                  <a
                    className="primary-link"
                    href={chapterHref(primaryChapter)}
                    onClick={(event) => navigateClick(event, navigate, chapterHref(primaryChapter))}
                  >
                    {primaryChapter.nodeType && !['audio', 'video'].includes(primaryChapter.nodeType)
                      ? t('查看附件')
                      : resumeChapter
                        ? playback
                          ? t('继续播放')
                          : t('继续阅读')
                        : webVideoOnly
                          ? t('打开网页播放器')
                          : playback
                            ? t('开始播放')
                            : t('开始阅读')}
                  </a>
                ) : null}
              </div>
              {work.capabilities.onlineGame || work.capabilities.gameResources ? (
                <GameResources key={'game:' + workIdentityKey({ source, id })} source={source} workId={id} title={work.title} online={work.capabilities.onlineGame === true} />
              ) : null}
              {work.capabilities.tavernAsset ? <TavernSourcePanel source={source} workId={id} /> : null}
            </div>
          </section>
          {!work.capabilities.metadataOnly && !webVideoOnly && work.category !== 'live' &&
            !['game', 'tavern'].includes(work.mediaKind) &&
            (chapters.length !== 1 || !firstReadable || directory || cursor) && (
              <section className="section-block">
                <ul className="chapter-list">
                  {chapters.map(chapter => (
                    <li key={chapter.chapterId}>
                      {readable(chapter) || chapter.nodeType === 'directory' ? (
                        <a href={chapterHref(chapter)} onClick={event => navigateClick(event, navigate, chapterHref(chapter))}>
                          {chapter.title}
                        </a>
                      ) : <span>{chapter.title} · {t('当前来源能力不支持站内阅读或播放')}</span>}
                    </li>
                  ))}
                </ul>
                {!chapters.length && <EmptyState title={t('暂无章节')} detail={t('服务端没有返回可阅读章节。')} />}
                {loadMore}
              </section>
            )}
        </>
      )}
    </StateView>
  );
}
