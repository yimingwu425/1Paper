import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Square, RotateCcw } from 'lucide-react';
import { request, sourceName } from './api';
type Item = {
  id: string;
  filename: string;
  destination: string;
  status: string;
  downloaded_bytes: number;
  total_bytes?: number;
  error?: string;
  reused_existing?: boolean;
  source?: string;
  file?: { source?: string };
};
type Job = {
  id: string;
  status: string;
  items: Item[];
  completed: number;
  failed: number;
  cancelled: number;
  interrupted?: number;
  total: number;
  download_concurrency?: number;
  requests_per_second?: number;
  cooldown_until_ms?: number | null;
  waiting_reason?: string | null;
};
export const jobStatusLabel = (s: string) =>
  ({
    waiting: '等待请求额度',
    queued: '等待下载',
    pending: '等待下载',
    running: '正在下载',
    downloading: '正在下载',
    completed: '已完成',
    done: '已完成',
    failed: '失败',
    cancelled: '已取消',
    interrupted: '上次运行中断',
    cancelling: '正在取消',
  })[s] || s;
const active = (s: string) =>
  ['queued', 'pending', 'running', 'downloading', 'waiting', 'cancelling'].includes(s);
const bytes = (n: number) =>
  n >= 1048576 ? (n / 1048576).toFixed(1) + ' MiB' : Math.round(n / 1024) + ' KiB';
export function QueuePanel({
  revision = 0,
  showRefresh = true,
  onSettled,
}: {
  revision?: number;
  showRefresh?: boolean;
  onSettled?: () => void;
}) {
  const [job, setJob] = useState<Job | null | undefined>(undefined),
    [error, setError] = useState(''),
    [action, setAction] = useState('');
  const mounted = useRef(true),
    generation = useRef(0),
    actionLock = useRef(false),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const streaming = useRef(false);
  async function refresh() {
    if (!mounted.current) return;
    const id = ++generation.current;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    try {
      const r = await request<{ job: Job | null }>('/api/jobs');
      if (id !== generation.current) return;
      setJob(r.job);
      setError('');
    } catch (e) {
      if (id === generation.current) setError((e as Error).message);
    } finally {
      if (id === generation.current && mounted.current && !streaming.current) {
        timer.current = setTimeout(() => void refresh(), 2000);
      }
    }
  }
  useEffect(() => {
    mounted.current = true;
    let cleanup: (() => void) | undefined;
    if (typeof EventSource === 'undefined') {
      void refresh();
    } else {
      let connected = false;
      // An initial GET makes the panel useful even when a proxy delays the stream.
      void refresh();
      const stream = new EventSource('/api/jobs/stream');
      const snapshot = (event: MessageEvent<string>) => {
        if (!mounted.current) return;
        const update = JSON.parse(event.data) as { job: Job | null };
        generation.current++;
        if (timer.current) clearTimeout(timer.current);
        connected = true;
        streaming.current = true;
        setJob(update.job);
        setError('');
      };
      const patch = (event: MessageEvent<string>) => {
        const update = JSON.parse(event.data) as {
          id: string;
          fields: Partial<Omit<Job, 'id' | 'items'>>;
          items: { index: number; item: Item }[];
        };
        setJob((current) => {
          if (current?.id !== update.id) return current;
          const items = current.items.slice();
          update.items.forEach(({ index, item }) => {
            if (index >= 0 && index < items.length) items[index] = item;
          });
          return { ...current, ...update.fields, items };
        });
      };
      stream.onmessage = snapshot;
      stream.addEventListener('patch', patch as EventListener);
      stream.onerror = () => {
        if (!mounted.current) return;
        streaming.current = false;
        if (connected || !timer.current) void refresh();
        connected = false;
      };
      cleanup = () => stream.close();
    }
    return () => {
      mounted.current = false;
      streaming.current = false;
      generation.current++;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      cleanup?.();
    };
  }, [revision]);
  async function control(kind: 'cancel' | 'retry') {
    if (!job || actionLock.current) return;
    actionLock.current = true;
    setAction(kind);
    setError('');
    try {
      await request(`/api/jobs/${encodeURIComponent(job.id)}/${kind}`, { method: 'POST' });
      await refresh();
    } catch (e) {
      const message = (e as Error).message;
      await refresh();
      if (mounted.current) setError(message);
    } finally {
      actionLock.current = false;
      if (mounted.current) setAction('');
    }
  }
  const settled = useRef<string | undefined>(undefined);
  const settledListener = useRef(onSettled);
  settledListener.current = onSettled;
  useEffect(() => {
    if (job === undefined) return;
    if (!job || active(job.status)) {
      settled.current = '';
      return;
    }
    const key = `${job.id}:${job.status}:${job.completed}:${job.failed}`;
    if (settled.current !== key) {
      const initial = settled.current === undefined;
      settled.current = key;
      if (!initial) settledListener.current?.();
    }
  }, [job]);
  if (!job && !error) return null;
  return (
    <section className="queue-panel">
      <div className="section-heading">
        <h2>下载任务</h2>
        {showRefresh && (
          <button className="secondary" onClick={() => void refresh()}>
            <RefreshCw size={15} />
            刷新任务
          </button>
        )}
      </div>
      {error && (
        <p className="precheck-error" role="alert">
          {error} · 当前显示的任务快照可能已过期，请刷新确认。
        </p>
      )}
      {job ? (
        <>
          <div className="queue-overview">
            <div>
              <strong>{jobStatusLabel(job.status)}</strong>
              <p>
                {job.completed} / {job.total} 份成功 · {job.failed} 份失败 · {job.cancelled} 份取消
                {job.interrupted ? ` · ${job.interrupted} 份中断` : null}
              </p>
            </div>
            <div className="queue-actions">
              {active(job.status) ? (
                <button
                  className="secondary"
                  disabled={!!action || job.status === 'cancelling'}
                  onClick={() => void control('cancel')}
                >
                  <Square size={14} />
                  {action === 'cancel' ? '正在请求取消…' : '取消下载'}
                </button>
              ) : (
                job.items.some((i) => {
                  const source = i.file?.source || i.source;
                  return (
                    (!source || source === 'frankcie' || source === 'local') &&
                    ['failed', 'cancelled', 'interrupted'].includes(i.status)
                  );
                }) && (
                  <button
                    className="secondary"
                    disabled={!!action}
                    onClick={() => void control('retry')}
                  >
                    <RotateCcw size={15} />
                    {action === 'retry' ? '正在请求重试…' : '重试失败 / 中断项'}
                  </button>
                )
              )}
            </div>
          </div>
          {job.waiting_reason && active(job.status) && (
            <p className="queue-wait" role="status">
              {job.waiting_reason === '429'
                ? '上游站点限流，剩余文件正在等待冷却。失败文件不会自动重试。'
                : '正在按请求频率上限等待。'}
              {job.cooldown_until_ms && job.cooldown_until_ms > Date.now()
                ? ` 预计约 ${Math.ceil((job.cooldown_until_ms - Date.now()) / 1000)} 秒后继续。`
                : null}
            </p>
          )}
          <progress
            max={Math.max(job.total, 1)}
            value={job.completed + job.failed + job.cancelled + (job.interrupted ?? 0)}
            aria-label="下载任务已处理份数"
          />
          <div className="queue-items">
            {job.items.map((i) => (
              <article key={i.id}>
                <div>
                  <strong>{i.filename}</strong>
                  <details>
                    <summary>文件详情</summary>
                    <p>{i.destination}</p>
                    {(i.file?.source || i.source) && (
                      <p>来源：{sourceName(i.file?.source || i.source!)}</p>
                    )}
                  </details>
                  {i.error && <p className="precheck-error">{i.error}</p>}
                </div>
                <span>
                  {i.reused_existing ? '已存在（校验通过，跳过下载）' : jobStatusLabel(i.status)}
                  <small>
                    {bytes(i.downloaded_bytes || 0)}
                    {i.total_bytes ? ' / ' + bytes(i.total_bytes) : ''}
                  </small>
                </span>
              </article>
            ))}
          </div>
        </>
      ) : (
        <p className="quiet">{error ? '任务状态读取失败，请刷新重试。' : '暂无下载任务'}</p>
      )}
    </section>
  );
}
