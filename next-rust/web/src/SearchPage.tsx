import { useEffect, useRef, useState } from 'react';
import { MergePrint } from './MergePrint';
import { PaperMatrix } from './PaperMatrix';
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  Download,
  FileText,
  RefreshCw,
  Star,
} from 'lucide-react';
import { fileLabel, type Subject } from './api';
import { LocalLibrary, RemoveLocalFile } from './LocalLibrary';
import { SubjectSearch } from './SubjectSearch';
import { InfoTip } from './InfoTip';
import type { PaperWorkspace } from './usePaperWorkspace';

export function SearchPage({ model }: { model: PaperWorkspace }) {
  const {
    activeSubject,
    setActiveSubject,
    setPage,
    settings,
    favorites,
    favoritesBusy,
    favoritesError,
    changeFavorite,
    searchView,
    openLocalLibrary,
    invalidateInputs,
    search,
    loading,
    setError,
    busy,
    selected,
    setSelected,
    prepareDownloads,
    batchDownload,
    setPreview,
  } = model;
  const [precise, setPrecise] = useState(false);
  const result = searchView?.result;
  const showingLocal = searchView?.kind === 'local';
  const restoreFocus = useRef(false);
  const localHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (showingLocal) {
      localHeading.current?.focus();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      document
        .getElementById(activeSubject ? 'paper-matrix-title' : 'paper-subject-query')
        ?.focus();
    }
  }, [showingLocal, activeSubject]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        const input = document.getElementById('paper-subject-query') as HTMLInputElement | null;
        if (input) {
          event.preventDefault();
          input.focus();
          input.select();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function leaveLocalLibrary() {
    restoreFocus.current = true;
    invalidateInputs();
    setError('');
    setPrecise(false);
  }
  const [recentSubjects, setRecentSubjects] = useState<Subject[]>(() => {
    try {
      const raw = localStorage.getItem('1paper.recent.subjects');
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(
          (item): item is Subject =>
            !!item &&
            typeof item === 'object' &&
            typeof (item as Subject).code === 'string' &&
            typeof (item as Subject).name === 'string',
        )
        .slice(0, 4);
    } catch {
      return [];
    }
  });
  useEffect(() => {
    if (!activeSubject) return;
    setRecentSubjects((prev) => {
      const next = [activeSubject, ...prev.filter((s) => s.code !== activeSubject.code)].slice(
        0,
        4,
      );
      try {
        localStorage.setItem('1paper.recent.subjects', JSON.stringify(next));
      } catch {
        /* Ignore storage errors */
      }
      return next;
    });
  }, [activeSubject]);

  return (
    <>
      {recentSubjects.length > 0 && (
        <div className="paper-favorites" aria-label="最近查询科目">
          {recentSubjects.map((subject) => (
            <button
              className="secondary"
              key={subject.code}
              onClick={() => {
                invalidateInputs();
                setPrecise(false);
                setActiveSubject(subject);
              }}
            >
              {subject.code} {subject.name}
            </button>
          ))}
        </div>
      )}
      <SubjectSearch
        loading={loading}
        compact={!!result || !!activeSubject}
        precise={precise && !showingLocal}
        localOpen={showingLocal}
        onMode={(next) => {
          if (showingLocal && !next) {
            leaveLocalLibrary();
            return;
          }
          if (next === precise && !showingLocal) return;
          invalidateInputs();
          setPrecise(next);
        }}
        onSearch={(q) => void search(q)}
        onInvalidate={invalidateInputs}
        onSelected={(subject) => {
          if (!subject) setPrecise(false);
          setActiveSubject(subject);
        }}
        initialSubject={activeSubject}
      />
      {activeSubject && (
        <div className="search-utilities">
          <button
            className="text-button favorite-action"
            disabled={favoritesBusy}
            onClick={() =>
              void changeFavorite(
                activeSubject,
                favorites.some((s) => s.code === activeSubject.code),
              )
            }
          >
            <Star size={15} />
            {favorites.some((s) => s.code === activeSubject.code) ? '取消收藏' : '收藏科目'}
          </button>
          <details className="search-options">
            <summary>保存位置</summary>
            <div>
              <span className="save-path">
                保存到：{settings?.download_dir || '保存位置待读取'}
              </span>
              <button className="text-button" onClick={() => setPage('settings')}>
                修改保存位置
              </button>
            </div>
          </details>
          {favoritesError && (
            <p className="precheck-error" role="alert">
              {favoritesError}
            </p>
          )}
        </div>
      )}
      {activeSubject && !precise && (!result || showingLocal) && (
        <div hidden={showingLocal}>
          <PaperMatrix
            key={activeSubject.code}
            subject={activeSubject}
            onPreview={(file) => {
              setError('');
              setPreview(file);
            }}
            onDownload={(ids) => void prepareDownloads(ids)}
            busy={!!busy}
          />
        </div>
      )}
      {loading && (
        <section className="empty" role="status">
          <RefreshCw className="spin" />
          <h2>正在向题源查询。</h2>
        </section>
      )}
      {searchView && result && (
        <section className="results">
          <div className="section-heading">
            <div>
              <h2
                ref={showingLocal ? localHeading : undefined}
                tabIndex={showingLocal ? -1 : undefined}
              >
                {searchView.label}
              </h2>
            </div>
            <div className="result-actions">
              <span>{result.groups.length} 组</span>
              {showingLocal && (
                <button type="button" className="secondary" onClick={leaveLocalLibrary}>
                  <ChevronLeft size={17} />
                  {activeSubject ? '返回试卷矩阵' : '返回找卷'}
                </button>
              )}
            </div>
          </div>
          {result.catalogue_warning && (
            <p className="catalogue-note" role="status">
              {result.catalogue_warning}
            </p>
          )}
          <div className="batch-bar">
            <InfoTip label="关于试卷选择">
              每组左侧勾选 QP / MS 整套；文件旁可单独选择。下载前会显示文件和保存位置供确认。
            </InfoTip>
            <button
              className="primary"
              disabled={!selected.length || !!busy || selected.length > 50}
              onClick={() => void batchDownload()}
            >
              {busy === 'batch' ? '正在保存…' : `下载所选 ${selected.length} 个文件`}
              <Download size={16} />
            </button>
            {selected.length > 50 && <small>每批最多 50 个文件，请减少选择。</small>}
          </div>
          {showingLocal && (
            <MergePrint
              filenames={Array.from(
                new Set(
                  result.groups.flatMap((g) =>
                    g.files.filter((f) => selected.includes(f.id)).map((f) => f.filename),
                  ),
                ),
              )}
            />
          )}
          {result.warnings?.map((w) => (
            <p className="quiet" key={w}>
              {w}
            </p>
          ))}
          {result.groups.length === 0 ? (
            <div className="empty">
              <FileText />
              <h2>未找到试卷</h2>
            </div>
          ) : (
            result.groups.map((g) => (
              <article className="paper-row" key={g.id}>
                <label className="group-check">
                  <input
                    type="checkbox"
                    aria-label={'选择 Paper ' + g.number + ' 整套'}
                    checked={
                      g.files.filter((f) => ['qp', 'ms'].includes(f.kind.toLowerCase())).length >
                        0 &&
                      g.files
                        .filter((f) => ['qp', 'ms'].includes(f.kind.toLowerCase()))
                        .every((f) => selected.includes(f.id))
                    }
                    onChange={(e) => {
                      const checked = e.target.checked;
                      const ids = g.files
                        .filter((f) => ['qp', 'ms'].includes(f.kind.toLowerCase()))
                        .map((f) => f.id);
                      setSelected((v) =>
                        checked
                          ? [...new Set([...v, ...ids])]
                          : v.filter((id) => !ids.includes(id)),
                      );
                    }}
                  />
                  <span className="paper-number">{g.number}</span>
                </label>
                <div className="paper-info">
                  <h3>{/^\d+$/.test(g.number) ? 'Paper ' + g.number : '附加资料'}</h3>
                </div>
                <div className="paper-files">
                  {g.files.map((f) => (
                    <div key={f.id} className="file-actions">
                      <input
                        type="checkbox"
                        aria-label={'选择 ' + f.filename}
                        checked={selected.includes(f.id)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setSelected((v) =>
                            checked ? [...v, f.id] : v.filter((id) => id !== f.id),
                          );
                        }}
                      />
                      <button
                        className="secondary file-preview"
                        aria-label={'预览' + fileLabel(f.kind) + ' ' + f.filename}
                        title={f.filename}
                        onClick={() => {
                          setError('');
                          setPreview(f);
                        }}
                      >
                        <FileText size={16} />
                        {fileLabel(f.kind)}
                        <ArrowUpRight size={14} />
                      </button>
                      {showingLocal && (
                        <RemoveLocalFile
                          name={f.filename}
                          onRemoved={() => model.removeLocalResult(f)}
                        />
                      )}
                      <button
                        className="icon-button"
                        disabled={!!busy}
                        title={'下载 ' + f.filename}
                        aria-label={'下载 ' + f.filename}
                        onClick={() => void prepareDownloads([f.id])}
                      >
                        <Download size={16} />
                      </button>
                    </div>
                  ))}
                </div>
              </article>
            ))
          )}
        </section>
      )}
      <LocalLibrary onOpen={openLocalLibrary} />
    </>
  );
}
