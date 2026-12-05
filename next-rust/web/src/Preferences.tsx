import { useEffect, useRef, useState } from 'react';
import { FolderOpen, Star, Sun, Trash2, ArrowRight } from 'lucide-react';
import { request, subjectLabel, Subject } from './api';
import { InfoTip } from './InfoTip';
import { SourceSettings } from './SourceSettings';
import { ThemeControl } from './ThemeControl';
import { Settings, saveSettings, chooseDirectory } from './settings';
export type { Settings } from './settings';
export { saveSettings } from './settings';
const isAbsolutePath = (value: string) => /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(value.trim());

export function SaveDirectory({
  settings,
  onSaved,
  onDraftChange,
}: {
  settings: Settings | null;
  onSaved: (s: Settings) => void;
  onDraftChange?: (dirty: boolean) => void;
}) {
  const [path, setPath] = useState(settings?.download_dir || ''),
    [merge, setMerge] = useState(settings?.merge_folders || false),
    [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const lock = useRef(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    setPath(settings?.download_dir || '');
  }, [settings?.download_dir]);
  useEffect(() => {
    setMerge(settings?.merge_folders || false);
  }, [settings?.merge_folders]);
  async function act(kind: 'save' | 'choose' | 'open') {
    if (lock.current || !settings) return;
    lock.current = true;
    setBusy(kind);
    setError('');
    if (kind !== 'open') onDraftChange?.(true);
    try {
      if (kind === 'save') {
        await saveSettings({ download_dir: path, merge_folders: merge }, (r) => {
          onSaved(r);
          if (alive.current) onDraftChange?.(false);
        });
      } else if (kind === 'choose') {
        await chooseDirectory((r) => {
          onSaved(r.settings);
          if (alive.current) {
            if (!r.cancelled) setPath(r.settings.download_dir);
            onDraftChange?.(
              (r.cancelled ? path : r.settings.download_dir) !== r.settings.download_dir ||
                merge !== r.settings.merge_folders,
            );
          }
        });
      } else
        await request('/api/preferences/open-directory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
    } catch (e) {
      if (alive.current) {
        setError((e as Error).message);
        if (kind !== 'open')
          onDraftChange?.(path !== settings.download_dir || merge !== settings.merge_folders);
      }
    } finally {
      lock.current = false;
      if (alive.current) setBusy('');
    }
  }
  return (
    <section className="save-directory">
      <div className="field-heading">
        <FolderOpen size={18} />
        <h3>保存位置</h3>
        <InfoTip label="关于文件整理">
          默认按年份与 QP / MS 分类保存。修改位置后需重新确认下载清单。
        </InfoTip>
      </div>
      <p className="quiet">当前：{settings?.download_dir || '正在读取保存位置…'}</p>
      <div className="directory-actions">
        <button
          type="button"
          className="secondary"
          disabled={!settings || !!busy}
          onClick={() => void act('choose')}
        >
          {busy === 'choose' ? '等待选择文件夹…' : '选择文件夹…'}
        </button>
        <button
          type="button"
          className="text-button"
          disabled={!settings || !!busy}
          onClick={() => void act('open')}
        >
          {busy === 'open' ? '正在打开…' : '在访达中打开'}
        </button>
      </div>
      <details className="directory-advanced">
        <summary>手动输入路径</summary>
        <div className="directory-input">
          <label>
            文件夹绝对路径
            <input
              aria-label="保存文件夹路径"
              value={path}
              placeholder="/Users/你的用户名/Downloads/1Paper 或 C:\Users\你的用户名\Downloads\1Paper"
              disabled={!!busy}
              onChange={(e) => {
                onDraftChange?.(
                  e.target.value !== settings?.download_dir || merge !== settings?.merge_folders,
                );
                setPath(e.target.value);
              }}
            />
          </label>
        </div>
      </details>
      <label className="check-label">
        <input
          type="checkbox"
          checked={merge}
          disabled={!!busy}
          onChange={(e) => {
            onDraftChange?.(
              path !== settings?.download_dir || e.target.checked !== settings?.merge_folders,
            );
            setMerge(e.target.checked);
          }}
        />
        合并年份文件夹（平铺保存）
      </label>
      <button
        type="button"
        className="secondary"
        disabled={
          !settings ||
          !!busy ||
          !isAbsolutePath(path) ||
          (path === settings.download_dir && merge === settings.merge_folders)
        }
        onClick={() => void act('save')}
      >
        {busy === 'save' ? '正在保存…' : '应用保存位置'}
      </button>
      {error && (
        <p className="precheck-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
export function SettingsPage({
  settings,
  onSaved,
}: {
  settings: Settings | null;
  onSaved: (s: Settings) => void;
  onLegacyImported?: () => void;
}) {
  return (
    <section className="workspace settings-page">
      <h1>设置</h1>
      <section className="appearance-settings">
        <div className="field-heading">
          <Sun size={18} />
          <h2>外观</h2>
        </div>
        <ThemeControl storageKey="cpaper.1mdesign.theme" />
      </section>
      <SaveDirectory settings={settings} onSaved={onSaved} />
      <SourceSettings settings={settings} onSaved={onSaved} />
    </section>
  );
}
export function FavoritesPage({
  favorites,
  onRemove,
  onOpen,
  busy,
  error,
  onSearch,
}: {
  favorites: Subject[];
  onRemove: (code: string) => void;
  onOpen: (s: Subject) => void;
  busy: boolean;
  error: string;
  onLegacy?: () => void;
  onSearch: () => void;
}) {
  return (
    <section className="workspace favorites-page">
      <div className="page-heading">
        <h1>收藏科目</h1>
      </div>
      {error && (
        <p className="precheck-error" role="alert">
          {error}
        </p>
      )}
      {favorites.length ? (
        favorites.map((s) => (
          <article className="favorite-row" key={s.code}>
            <Star size={20} />
            <button className="favorite-open" onClick={() => onOpen(s)}>
              <strong>{subjectLabel(s)}</strong>
              <span>{s.code}</span>
              <ArrowRight size={17} />
            </button>
            <button
              className="icon-button"
              disabled={busy}
              aria-label={'移除收藏 ' + s.code}
              onClick={() => onRemove(s.code)}
            >
              <Trash2 size={17} />
            </button>
          </article>
        ))
      ) : (
        <div className="empty">
          <Star />
          <h2>还没有收藏科目</h2>
          <button className="primary" onClick={onSearch}>
            去找卷
            <ArrowRight size={16} />
          </button>
        </div>
      )}
    </section>
  );
}
