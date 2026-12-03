import { Check, X, RefreshCw } from 'lucide-react';
import { PaperSidebar } from './PaperSidebar';
import { request, type Subject } from './api';
import { ThemeControl } from './ThemeControl';
import { BatchPage } from './BatchPage';
import { SettingsPage, FavoritesPage } from './Preferences';
import { usePaperWorkspace } from './usePaperWorkspace';
import { DownloadsPage } from './DownloadsPage';
import { SearchPage } from './SearchPage';
import { PaperDialogs } from './PaperDialogs';
import './product-design.tokens.css';
import './styles/foundation.css';
import './styles/search.css';
import './styles/tasks.css';
import './styles/dialogs.css';

export function App() {
  const model = usePaperWorkspace();
  const {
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
    setActiveSubject,
    changeFavorite,
    error,
    setError,
    notice,
    setNotice,
    preview,
    downloadPlan,
  } = model;
  return (
    <>
      <a
        className="pd-skip-link"
        href="#pd-main"
        inert={!!downloadPlan || !!preview}
        onClick={(event) => {
          event.preventDefault();
          document.getElementById('pd-main')?.focus();
        }}
      >
        跳到主要内容
      </a>
      <PaperSidebar page={page} setPage={setPage} inert={!!downloadPlan || !!preview} />
      <main
        id="pd-main"
        tabIndex={-1}
        className={page === 'search' ? 'search-workspace' : undefined}
        inert={!!downloadPlan || !!preview}
      >
        {error && (
          <div className="alert" role="alert">
            <span>{error}</span>
            <button onClick={() => setError('')} aria-label="关闭错误">
              <X size={17} />
            </button>
          </div>
        )}
        {notice && (
          <div className="notice" role="status">
            <Check size={16} />
            {notice}
            <button onClick={() => setNotice('')} aria-label="关闭通知">
              <X size={16} />
            </button>
          </div>
        )}
        {!settings && (
          <div className="startup-state">
            {settingsError ? (
              <>
                <p role="alert">{settingsError}</p>
                <button className="secondary" onClick={() => setSettingsRevision((v) => v + 1)}>
                  重新连接
                </button>
              </>
            ) : (
              <RefreshCw className="spin" aria-label="正在读取设置" />
            )}
          </div>
        )}
        {page === 'search' && settings && <SearchPage model={model} />}
        {page === 'batch' && settings && (
          <BatchPage
            settings={settings}
            onSettings={settingsSaved}
            onStarted={() => setPage('downloads')}
          />
        )}
        <div hidden={page !== 'settings'} className="settings-appearance">
          <ThemeControl storageKey="cpaper.1mdesign.theme" />
        </div>
        {page === 'settings' && (
          <SettingsPage
            settings={settings}
            onSaved={settingsSaved}
            onLegacyImported={() => {
              void request<{ favorites: Subject[] }>('/api/favorites')
                .then((r) => setFavorites(r.favorites))
                .catch((e) => setFavoritesError(e.message));
            }}
          />
        )}
        {page === 'favorites' && (
          <FavoritesPage
            onSearch={() => setPage('search')}
            onLegacy={() => setPage('settings')}
            favorites={favorites}
            busy={favoritesBusy}
            error={favoritesError}
            onRemove={(code) => {
              const subject = favorites.find((s) => s.code === code);
              if (subject) void changeFavorite(subject, true);
            }}
            onOpen={(s) => {
              setActiveSubject(s);
              setPage('search');
            }}
          />
        )}
        {page === 'downloads' && <DownloadsPage model={model} />}
      </main>
      <PaperDialogs model={model} />
    </>
  );
}
