import { useEffect, useState } from 'react';
import type { PaperFile } from './api';
import { request } from './api';

type Mode = 'single' | 'ms' | 'gt' | 'er';
type Pair = Partial<Record<Exclude<Mode, 'single'>, PaperFile | null>> & {
  catalogue_error?: string;
};
const modes = [
  ['single', '单页预览'],
  ['ms', '并排对照 MS'],
  ['gt', '查看分数线 (GT)'],
  ['er', '查看考官报告 (ER)'],
] as const;
function CompanionFrame({ file }: { file: PaperFile }) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    let url = '';
    fetch('/api/preview/' + encodeURIComponent(file.id), { signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('原件预览读取失败');
        return response.blob();
      })
      .then((blob) => {
        if (abort.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch((error) => {
        if (!abort.signal.aborted) setError(error.message);
      });
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [file.id]);
  return src ? (
    <iframe title={file.filename} src={src} />
  ) : (
    <div className="empty" role={error ? 'alert' : 'status'}>
      {error || '正在读取 ' + file.filename + '…'}
    </div>
  );
}
export function PaperReader({ file, initialUrl }: { file: PaperFile; initialUrl: string }) {
  const [mode, setMode] = useState<Mode>('single');
  const [pairs, setPairs] = useState<Pair>({});
  const [lookingUp, setLookingUp] = useState(file.kind === 'qp');
  const [lookupError, setLookupError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (file.kind !== 'qp') return;
    const controller = new AbortController();
    const endpoint = '/api/preview/' + encodeURIComponent(file.id) + '/companions';
    setLookingUp(true);
    setLookupError('');
    async function load() {
      try {
        const local = await request<Pair>(endpoint, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setPairs(local);
        if (local.ms && local.gt && local.er) return;
        const full = await request<Pair>(endpoint + '?lookup=true', { signal: controller.signal });
        if (controller.signal.aborted) return;
        setPairs({
          ms: full.ms ?? local.ms,
          gt: full.gt ?? local.gt,
          er: full.er ?? local.er,
        });
        if (full.catalogue_error) setLookupError(full.catalogue_error);
      } catch (error) {
        if (!controller.signal.aborted) setLookupError((error as Error).message);
      } finally {
        if (!controller.signal.aborted) setLookingUp(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [file.id, file.kind, retry]);
  const companion = mode === 'single' ? null : pairs[mode];
  return (
    <>
      {file.kind === 'qp' && (
        <div className="reader-modes" role="group" aria-label="PDF 对照方式">
          {modes.map(([id, title]) => (
            <button
              type="button"
              key={id}
              aria-pressed={mode === id}
              disabled={id !== 'single' && !pairs[id]}
              onClick={() => setMode(id)}
            >
              {title}
            </button>
          ))}
        </div>
      )}
      {lookingUp && (
        <p className="reader-status" role="status">
          正在匹配同考季对照文件…
        </p>
      )}
      {lookupError && (
        <p className="reader-status">
          对照目录：{lookupError}{' '}
          <button className="text-button" onClick={() => setRetry((n) => n + 1)}>
            重试
          </button>
        </p>
      )}
      <div className={`pdf-reader ${companion ? 'pdf-reader-split' : ''}`}>
        <iframe title={file.filename} src={initialUrl} />
        {companion && <CompanionFrame key={companion.id} file={companion} />}
      </div>
    </>
  );
}
