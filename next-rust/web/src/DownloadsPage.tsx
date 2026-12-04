import { ArrowRight, Eye, FolderOpen, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useCatalogue } from './useCatalogue';
import { request } from './api';
import { MergePrint } from './MergePrint';
import { QueuePanel, jobStatusLabel } from './QueuePanel';
import { LegacyHistory } from './LegacyData';
import type { PaperWorkspace } from './usePaperWorkspace';

type JobSummary = { id: string; status: string; total: number; completed: number; failed: number };
const statusText = (status?: string) =>
  ({
    available: '已保存',
    missing: '本地文件已缺失',
    changed: '本地文件与原校验值不一致',
    unverified: '待核验',
  })[status || 'available'] || status;
const usable = (status?: string) => !status || ['available', 'unverified'].includes(status);
function QueueHistory({ revision }: { revision: number }) {
  const [open, setOpen] = useState(false);
  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setError('');
    setJobs(null);
    request<{ jobs: JobSummary[] }>('/api/jobs/history', { signal: controller.signal })
      .then((r) => {
        if (!Array.isArray(r.jobs)) throw new Error('队列历史响应格式不正确');
        if (!controller.signal.aborted) setJobs(r.jobs.slice(0, 20));
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [open, revision]);
  return (
    <details className="legacy-history-section" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>队列历史</summary>
      {error ? (
        <p className="precheck-error" role="alert">
          {error}
        </p>
      ) : jobs?.length ? (
        jobs.map((j) => (
          <article className="record" key={j.id}>
            <strong>{j.id}</strong>
            <span>
              {jobStatusLabel(j.status)} · 完成 {j.completed}/{j.total} · 失败 {j.failed}
            </span>
          </article>
        ))
      ) : (
        <p className="quiet">{jobs ? '暂无队列历史' : '正在读取队列历史…'}</p>
      )}
    </details>
  );
}
export function DownloadsPage({ model }: { model: PaperWorkspace }) {
  const [selection, setSelection] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [actionError, setActionError] = useState('');
  const {
    downloads,
    loadHistory,
    historyBusy,
    historyError,
    queueRevision,
    setQueueRevision,
    setPage,
  } = model;
  const { subjects } = useCatalogue();
  const subjectNames = new Map(subjects.map((s) => [s.code, s.name]));
  const filtered = downloads.filter((d) =>
    [
      d.filename,
      d.subject,
      subjectNames.get(d.filename.slice(0, 4)),
      d.status,
      statusText(d.status),
    ]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const validSelection = selection.filter((name) =>
    downloads.some((d) => d.filename === name && usable(d.status)),
  );
  const [busy, setBusy] = useState(false);
  const [folder, setFolder] = useState<{
    path: string;
    count: number;
    paired_count: number;
    warnings: string[];
  } | null>(null);
  async function exportFolder() {
    setActionError('');
    setFolder(null);
    setBusy(true);
    try {
      setFolder(
        await request('/api/exports/question-folder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filenames: validSelection }),
        }),
      );
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function reveal(path: string, isFolder = false) {
    setActionError('');
    try {
      await request(isFolder ? '/api/preferences/open-directory' : '/api/downloads/open-file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      });
    } catch (e) {
      setActionError((e as Error).message);
    }
  }
  return (
    <section className="workspace downloads-page">
      <div className="page-heading">
        <h1>下载管理</h1>
        <div className="queue-actions">
          <button
            className="secondary"
            disabled={historyBusy || !downloads.length}
            onClick={() => void loadHistory(true)}
          >
            核验完整性
          </button>
          <button
            className="secondary"
            disabled={historyBusy}
            onClick={() => {
              void loadHistory();
              setQueueRevision((v) => v + 1);
            }}
          >
            <RefreshCw size={15} />
            {historyBusy ? '正在核对…' : '刷新记录'}
          </button>
        </div>
      </div>
      <QueuePanel
        revision={queueRevision}
        showRefresh={false}
        onSettled={() => void loadHistory()}
      />
      <div className="directory-input">
        <input
          type="search"
          aria-label="筛选下载记录"
          placeholder="搜索文件名、科目或状态"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {model.historyVerified && (
        <p className="quiet" role="status">
          完整性核验完成：{downloads.length} 份记录，
          {downloads.filter((d) => d.status === 'missing' || d.status === 'changed').length}{' '}
          份异常。
        </p>
      )}
      {(historyError || actionError) && (
        <p className="precheck-error" role="alert">
          {historyError || actionError}
        </p>
      )}
      {!!downloads.length && <MergePrint filenames={validSelection} />}
      {!!validSelection.length && (
        <button className="secondary" disabled={busy} onClick={() => void exportFolder()}>
          {busy ? '正在导出…' : '导出至 1Question 文件夹'}
        </button>
      )}
      {folder && (
        <article className="record export-result" role="status">
          <div>
            <strong>
              已导出 {folder.count} 份 PDF · {folder.paired_count} 对 QP/MS
            </strong>
            <p>{folder.path}</p>
            {folder.warnings.map((w) => (
              <p className="precheck-error" key={w}>
                {w}
              </p>
            ))}
          </div>
          <button className="text-button" onClick={() => void reveal(folder.path, true)}>
            在 Finder 中打开
          </button>
        </article>
      )}
      {downloads.length ? (
        filtered.map((d) => (
          <article className="record" key={d.filename}>
            <input
              aria-label={'合卷选择 ' + d.filename}
              type="checkbox"
              disabled={!usable(d.status)}
              checked={usable(d.status) && selection.includes(d.filename)}
              onChange={(e) => {
                const checked = e.target.checked;
                setSelection((old) =>
                  checked ? [...old, d.filename] : old.filter((name) => name !== d.filename),
                );
              }}
            />
            <div className="record-body">
              <div className="record-title">
                <h3>{d.filename}</h3>
                <span className="download-status" data-status={d.status || 'available'}>
                  {statusText(d.status)}
                </span>
              </div>
              <p className="record-path" title={d.path}>
                {d.path}
              </p>
              <details className="record-hash">
                <summary>校验信息</summary>
                <code>{d.sha256}</code>
              </details>
            </div>
            <div className="queue-actions">
              <button
                className="text-button"
                disabled={!usable(d.status)}
                aria-label={'预览 ' + d.filename}
                onClick={() =>
                  model.setPreview({
                    id: d.id || d.filename,
                    filename: d.filename,
                    kind: d.kind || d.filename.split('_')[2]?.split('.')[0] || '',
                    source_url: d.source_url || '',
                  })
                }
              >
                <Eye size={14} />
                预览
              </button>
              <button
                className="text-button"
                disabled={d.status === 'missing'}
                aria-label={'在 Finder 中显示 ' + d.filename}
                onClick={() => void reveal(d.path)}
              >
                <FolderOpen size={14} />
                显示文件
              </button>
            </div>
          </article>
        ))
      ) : (
        <div className="empty">
          <h2>
            {historyBusy
              ? '正在读取下载记录…'
              : historyError
                ? '下载记录读取失败，请刷新重试。'
                : '还没有新的下载记录。'}
          </h2>
          <button className="primary" onClick={() => setPage('search')}>
            去找试卷
            <ArrowRight size={16} />
          </button>
        </div>
      )}
      {!!downloads.length && !filtered.length && <p className="empty">没有匹配的下载记录。</p>}
      <QueueHistory revision={queueRevision} />
      <details className="legacy-history-section">
        <summary>旧版下载记录</summary>
        <LegacyHistory onImport={() => setPage('settings')} />
      </details>
    </section>
  );
}
