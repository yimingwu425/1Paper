import { useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { request, SearchResult } from './api';
export function LocalLibrary({ onOpen }: { onOpen: (r: SearchResult) => void }) {
  const [busy, setBusy] = useState(false),
    [status, setStatus] = useState('');
  async function show() {
    try {
      onOpen(await request<SearchResult>('/api/library/local'));
    } catch (e) {
      setStatus(String(e));
    }
  }
  async function load(files: File[]) {
    setBusy(true);
    let added = 0,
      existing = 0,
      skipped = 0;
    const errors: string[] = [];
    try {
      for (const f of files) {
        if (!/^\d{4}_[mws]\d{2}_(qp|ms|ci|gt|er|ir|in|sr)(?:_\d+)?\.pdf$/i.test(f.name)) {
          skipped++;
          continue;
        }
        try {
          if (f.size > 25 * 1024 * 1024) throw Error('超过 25 MiB');
          const result = await request<{ duplicate: boolean }>(
            '/api/library/local/' + encodeURIComponent(f.name.toLowerCase()),
            { method: 'POST', body: f },
          );
          if (result.duplicate) existing++;
          else added++;
        } catch (e) {
          errors.push(f.name + '：' + String(e));
        }
      }
      setStatus(
        '新增 ' +
          added +
          ' 份，已有 ' +
          existing +
          ' 份，跳过 ' +
          skipped +
          ' 份。' +
          errors.join('；'),
      );
      await show();
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="local-library">
      <summary title="本地试卷文件夹" aria-label="本地试卷文件夹">
        <FolderOpen size={15} aria-hidden="true" />
        <span className="sr-only">本地试卷文件夹</span>
      </summary>
      <p>选择文件夹，按 CAIE 文件名整理试卷和评分标准。文件留在本机。</p>
      <label>
        导入文件夹{' '}
        <input
          type="file"
          ref={(el) => {
            el?.setAttribute('webkitdirectory', '');
          }}
          multiple
          disabled={busy}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            void load(files);
          }}
        />
      </label>
      <button type="button" className="secondary" disabled={busy} onClick={() => void show()}>
        打开本地题库
      </button>
      <p role="status">{busy ? '正在整理本地文件…' : status}</p>
    </details>
  );
}

export function RemoveLocalFile({ name, onRemoved }: { name: string; onRemoved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function remove() {
    if (!window.confirm('从本地题库移除 ' + name + '？')) return;
    setBusy(true);
    setError('');
    try {
      await request('/api/library/local/' + encodeURIComponent(name), { method: 'DELETE' });
      onRemoved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="text-button"
        disabled={busy}
        aria-label={'移除 ' + name}
        onClick={() => void remove()}
      >
        {busy ? '正在移除…' : '移除'}
      </button>
      {error && (
        <span className="precheck-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
