import { useEffect, useRef, useState } from 'react';
import { request, subjectLabel, type PaperFile, type SearchResult, type Subject } from './api';
import { type SearchQuery, seasonName } from './SubjectSearch';
import type { Settings } from './Preferences';
import type { Plan } from './DownloadPlan';
import { initializeSettings } from './settings';
import { usePaperRoute } from './usePaperRoute';
type SearchView = { result: SearchResult; label: string; kind: 'season' | 'local' };
type Transfer = {
  id?: string;
  subject?: string;
  kind?: string;
  source_url?: string;
  filename: string;
  path: string;
  sha256: string;
  bytes?: number;
  status?: string;
};
export function usePaperWorkspace() {
  const [page, setPage] = usePaperRoute();
  const [settings, setSettings] = useState<Settings | null>(null),
    [favorites, setFavorites] = useState<Subject[]>([]),
    [favoritesBusy, setFavoritesBusy] = useState(false),
    [favoritesError, setFavoritesError] = useState('');
  const [settingsError, setSettingsError] = useState(''),
    [settingsRevision, setSettingsRevision] = useState(0);
  const [activeSubject, setActiveSubject] = useState<Subject | null>(null),
    [downloadPlan, setDownloadPlan] = useState<Plan | null>(null);
  const selectionLock = useRef(false),
    selectionId = useRef(0),
    selectionAbort = useRef<AbortController | null>(null),
    favoriteLock = useRef(false);
  useEffect(() => {
    let active = true;
    setSettingsError('');
    initializeSettings()
      .then((r) => {
        if (active) setSettings(r);
      })
      .catch((e) => {
        if (active) setSettingsError(e.message);
      });
    return () => {
      active = false;
    };
  }, [settingsRevision]);
  useEffect(() => {
    let active = true;
    request<{ favorites: Subject[] }>('/api/favorites')
      .then((r) => {
        if (active) setFavorites(Array.isArray(r.favorites) ? r.favorites : []);
      })
      .catch((e) => {
        if (active) setFavoritesError(e.message);
      });
    return () => {
      active = false;
    };
  }, []);

  async function changeFavorite(subject: Subject, remove = false) {
    if (favoriteLock.current) return;
    favoriteLock.current = true;
    setFavoritesBusy(true);
    setFavoritesError('');
    try {
      await request(remove ? '/api/favorites/' + subject.code : '/api/favorites', {
        method: remove ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(remove ? {} : { body: JSON.stringify(subject) }),
      });
      const r = await request<{ favorites: Subject[] }>('/api/favorites');
      setFavorites(r.favorites);
    } catch (e) {
      setFavoritesError((e as Error).message);
    } finally {
      favoriteLock.current = false;
      setFavoritesBusy(false);
    }
  }
  async function prepareDownloads(ids: string[]) {
    if (selectionLock.current) return;
    selectionLock.current = true;
    const id = ++selectionId.current;
    const abort = new AbortController();
    selectionAbort.current = abort;
    setBusy('selection');
    setError('');
    try {
      const r = await request<Plan>('/api/batch/selection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abort.signal,
        body: JSON.stringify({ ids }),
      });
      if (id === selectionId.current) {
        setPreview(null);
        setDownloadPlan(r);
      }
    } catch (e) {
      if (id === selectionId.current && !abort.signal.aborted) setError((e as Error).message);
    } finally {
      if (id === selectionId.current) {
        selectionLock.current = false;
        setBusy('');
      }
    }
  }
  function invalidateSelection() {
    selectionId.current++;
    selectionAbort.current?.abort();
    selectionLock.current = false;
    setDownloadPlan(null);
    setBusy('');
  }
  const [searchView, setSearchView] = useState<SearchView | null>(null);
  function settingsSaved(next: Settings) {
    invalidateInputs();
    setSelected([]);
    setSettings(next);
  }
  const [loading, setLoading] = useState(false),
    [error, setError] = useState('');
  const [preview, setPreview] = useState<PaperFile | null>(null),
    [previewUrl, setPreviewUrl] = useState(''),
    [previewError, setPreviewError] = useState(''),
    [previewRevision, setPreviewRevision] = useState(0),
    [previewBusy, setPreviewBusy] = useState(false);
  const [busy, setBusy] = useState(''),
    [downloads, setDownloads] = useState<Transfer[]>([]);
  const [notice, setNotice] = useState('');
  const [queueRevision, setQueueRevision] = useState(0);
  const [selected, setSelected] = useState<string[]>([]),
    [historyBusy, setHistoryBusy] = useState(false),
    [historyVerified, setHistoryVerified] = useState(false),
    [historyError, setHistoryError] = useState('');
  const historyId = useRef(0);
  async function loadHistory(verify = false) {
    const id = ++historyId.current;
    setHistoryBusy(true);
    setHistoryVerified(false);
    setHistoryError('');
    try {
      const r = await request<{ downloads: Transfer[] }>(
        verify ? '/api/downloads?verify=true' : '/api/downloads',
      );
      if (!Array.isArray(r.downloads)) throw new Error('下载记录响应格式不正确');
      if (id === historyId.current) {
        setDownloads(r.downloads);
        setHistoryVerified(verify);
      }
    } catch (e) {
      if (id === historyId.current) {
        setHistoryError((e as Error).message);
      }
    } finally {
      if (id === historyId.current) setHistoryBusy(false);
    }
  }
  useEffect(() => {
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    if (page !== 'downloads') return;
    let active = true;
    queueMicrotask(() => {
      if (active) void loadHistory();
    });
    return () => {
      active = false;
      historyId.current++;
    };
  }, [page]);
  useEffect(() => {
    invalidateSelection();
  }, [selected]);
  async function batchDownload() {
    if (selected.length) await prepareDownloads([...selected]);
  }
  const searchId = useRef(0),
    searchAbort = useRef<AbortController | null>(null);
  function invalidateSearch() {
    searchId.current++;
    searchAbort.current?.abort();
    searchAbort.current = null;
    setLoading(false);
  }

  useEffect(() => {
    invalidateSearch();
    invalidateSelection();
    setPreview(null);
    return () => {
      searchId.current++;
      searchAbort.current?.abort();
    };
  }, [page]);
  useEffect(() => {
    setPreviewError('');
    if (!preview) {
      setPreviewUrl('');
      return;
    }
    let cancelled = false;
    let url = '';
    setPreviewBusy(true);
    setPreviewUrl('');
    fetch('/api/preview/' + encodeURIComponent(preview.id))
      .then(async (r) => {
        if (!r.ok) {
          const body = await r.text();
          let detail = body;
          try {
            const data = JSON.parse(body);
            detail = data.error || data.message;
          } catch {
            /* Plain-text server error. */
          }
          throw new Error(detail || `预览加载失败（${r.status}）`);
        }
        return r.blob();
      })
      .then((b) => {
        if (cancelled) return;
        url = URL.createObjectURL(b);
        setPreviewUrl(url);
      })
      .catch((e) => {
        if (!cancelled) setPreviewError(e.message);
      })
      .finally(() => {
        if (!cancelled) setPreviewBusy(false);
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [preview, previewRevision]);
  function invalidateInputs() {
    invalidateSearch();
    invalidateSelection();
    setSelected([]);
    setSearchView(null);
    setPreview(null);
  }
  function openLocalLibrary(result: SearchResult) {
    invalidateInputs();
    setError('');
    setSearchView({ result, label: '本地题库', kind: 'local' });
  }
  async function search({ subject, year, season }: SearchQuery) {
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    const id = ++searchId.current;
    setLoading(true);
    setSelected([]);
    setError('');
    setPreview(null);
    setSearchView(null);
    const label =
      subject.code + ' ' + subjectLabel(subject) + ' · ' + year + ' · ' + seasonName(season);
    try {
      const r = await request<SearchResult>(
        `/api/search?subject=${subject.code}&year=${year}&season=${season}`,
        { signal: controller.signal },
      );
      if (id !== searchId.current) return;
      setSearchView({ result: r, label, kind: 'season' });
    } catch (e) {
      if (id === searchId.current && !controller.signal.aborted) {
        setError((e as Error).message);
      }
    } finally {
      if (id === searchId.current) setLoading(false);
    }
  }

  return {
    page,
    setPage,
    settings,
    settingsSaved,
    settingsError,
    setSettingsRevision,
    favorites,
    setFavorites,
    favoritesBusy,
    favoritesError,
    setFavoritesError,
    activeSubject,
    setActiveSubject,
    changeFavorite,
    searchView,
    openLocalLibrary,
    removeLocalResult(file: PaperFile) {
      setSearchView((current) =>
        current?.kind !== 'local'
          ? current
          : {
              ...current,
              result: {
                ...current.result,
                groups: current.result.groups
                  .map((group) => ({
                    ...group,
                    files: group.files.filter((f) => f.id !== file.id),
                  }))
                  .filter((group) => group.files.length),
              },
            },
      );
      setSelected((old) => old.filter((id) => id !== file.id));
    },
    invalidateInputs,
    search,
    loading,
    error,
    setError,
    notice,
    setNotice,
    busy,
    selected,
    setSelected,
    prepareDownloads,
    batchDownload,
    preview,
    setPreview,
    previewUrl,
    previewBusy,
    previewError,
    retryPreview: () => setPreviewRevision((n) => n + 1),
    downloadPlan,
    setDownloadPlan,
    downloads,
    loadHistory,
    historyBusy,
    historyVerified,
    historyError,
    queueRevision,
    setQueueRevision,
  };
}
export type PaperWorkspace = ReturnType<typeof usePaperWorkspace>;
