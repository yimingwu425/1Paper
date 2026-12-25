import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCheck,
  Copy,
  Eye,
  FolderOpen,
  FolderOutput,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useCatalogue } from './useCatalogue';
import { request } from './api';
import { InfoTip } from './InfoTip';
import { MergePrint } from './MergePrint';
import { QueuePanel, jobStatusLabel } from './QueuePanel';
import type { PaperWorkspace } from './usePaperWorkspace';

type JobSummary = { id: string; status: string; total: number; completed: number; failed: number };
const MIB = 1024 * 1024;
const MAX_PDF_BYTES = 25 * MIB;
const MAX_TOTAL_BYTES = 240 * MIB;
const MAX_EXPORT_FILES = 100;
const SUPPORTED_QUESTION_SUBJECTS = new Set(['9701', '9702', '9708', '9709']);
const CAIE_PAPER = /^(\d{4})_([mws]\d{2})_(qp|ms|ci|gt|er|ir|in|sr)(?:_(\d+))?\.pdf$/;

function parsePaperFilename(filename: string) {
  const match = CAIE_PAPER.exec(filename);
  if (!match) return null;
  return {
    subject: match[1],
    session: match[2],
    kind: match[3],
    variant: match[4] || '',
  };
}

function formatMiB(bytes: number) {
  return `${(bytes / MIB).toFixed(bytes >= 10 * MIB ? 1 : 2)} MiB`;
}

function folderBasename(path: string) {
  const parts = path.split(/[/\\]+/).filter(Boolean);
  return parts[parts.length - 1] || path;
}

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
  const subjectNames = useMemo(() => new Map(subjects.map((s) => [s.code, s.name])), [subjects]);
  const needle = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      !needle
        ? downloads
        : downloads.filter((d) =>
            [
              d.filename,
              d.subject,
              subjectNames.get(d.filename.slice(0, 4)),
              d.status,
              statusText(d.status),
            ]
              .join(' ')
              .toLowerCase()
              .includes(needle),
          ),
    [downloads, subjectNames, needle],
  );
  const downloadsByName = useMemo(
    () => new Map(downloads.map((d) => [d.filename, d])),
    [downloads],
  );
  const validSelection = useMemo(
    () =>
      selection.filter((name) => {
        const d = downloadsByName.get(name);
        return !!d && usable(d.status);
      }),
    [downloadsByName, selection],
  );
  const selectionSet = useMemo(() => new Set(validSelection), [validSelection]);

  const supportedPairedFilenames = useMemo(() => {
    const groups = new Map<string, { qp?: string; ms?: string; bytes: number }>();
    for (const d of downloads) {
      if (!usable(d.status)) continue;
      const parsed = parsePaperFilename(d.filename);
      if (!parsed || !SUPPORTED_QUESTION_SUBJECTS.has(parsed.subject)) continue;
      if (parsed.kind !== 'qp' && parsed.kind !== 'ms') continue;
      if ((d.bytes ?? 0) > MAX_PDF_BYTES) continue;
      const key = `${parsed.subject}_${parsed.session}_${parsed.variant}`;
      const entry = groups.get(key) || { bytes: 0 };
      if (parsed.kind === 'qp' && !entry.qp) {
        entry.qp = d.filename;
        entry.bytes += d.bytes ?? 0;
      } else if (parsed.kind === 'ms' && !entry.ms) {
        entry.ms = d.filename;
        entry.bytes += d.bytes ?? 0;
      }
      groups.set(key, entry);
    }
    const picked: string[] = [];
    let totalBytes = 0;
    for (const entry of groups.values()) {
      if (!entry.qp || !entry.ms) continue;
      if (picked.length + 2 > MAX_EXPORT_FILES) break;
      if (totalBytes + entry.bytes > MAX_TOTAL_BYTES) continue;
      picked.push(entry.qp, entry.ms);
      totalBytes += entry.bytes;
    }
    return picked;
  }, [downloads]);

  const preflight = useMemo(() => {
    const pairs = new Map<string, { qp?: string; ms?: string }>();
    const unsupportedSubjects = new Set<string>();
    const oversizeFiles: string[] = [];
    const nonPairWarnings: string[] = [];
    let totalBytes = 0;
    let hasKnownBytes = false;
    for (const name of validSelection) {
      const record = downloadsByName.get(name);
      const size = record?.bytes ?? 0;
      if (typeof record?.bytes === 'number') hasKnownBytes = true;
      totalBytes += size;
      if (size > MAX_PDF_BYTES) oversizeFiles.push(name);
      const parsed = parsePaperFilename(name);
      if (!parsed) continue;
      if (!SUPPORTED_QUESTION_SUBJECTS.has(parsed.subject)) {
        unsupportedSubjects.add(parsed.subject);
      }
      if (parsed.kind === 'qp' || parsed.kind === 'ms') {
        const key = `${parsed.subject}_${parsed.session}_${parsed.variant}`;
        const entry = pairs.get(key) || {};
        if (parsed.kind === 'qp') entry.qp = name;
        else entry.ms = name;
        pairs.set(key, entry);
      } else {
        nonPairWarnings.push(`${name} 非 QP/MS 原卷，1Question 将跳过`);
      }
    }
    let pairedCount = 0;
    const unpairedWarnings: string[] = [];
    for (const entry of pairs.values()) {
      if (entry.qp && entry.ms) pairedCount += 1;
      else if (entry.qp) unpairedWarnings.push(`${entry.qp} 缺少对应 MS`);
      else if (entry.ms) unpairedWarnings.push(`${entry.ms} 缺少对应 QP`);
    }
    unpairedWarnings.push(...nonPairWarnings);
    const overFileLimit = validSelection.length > MAX_EXPORT_FILES;
    const overTotalLimit = totalBytes > MAX_TOTAL_BYTES;
    const blocked =
      !validSelection.length ||
      overFileLimit ||
      overTotalLimit ||
      oversizeFiles.length > 0 ||
      unsupportedSubjects.size > 0;
    return {
      totalBytes,
      hasKnownBytes,
      pairedCount,
      unsupportedSubjects: Array.from(unsupportedSubjects).sort(),
      oversizeFiles,
      unpairedWarnings,
      overFileLimit,
      overTotalLimit,
      blocked,
    };
  }, [validSelection, downloadsByName]);

  const [busy, setBusy] = useState(false);
  const [confirmUnpaired, setConfirmUnpaired] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const [folder, setFolder] = useState<{
    path: string;
    folder_name?: string;
    count: number;
    paired_count: number;
    total_bytes?: number;
    warnings: string[];
  } | null>(null);

  useEffect(() => {
    setConfirmUnpaired(false);
  }, [validSelection]);

  useEffect(
    () => () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  async function exportFolder(allowUnpaired = false) {
    if (preflight.blocked) return;
    if (preflight.unpairedWarnings.length > 0 && !allowUnpaired) {
      setConfirmUnpaired(true);
      return;
    }
    setActionError('');
    setConfirmUnpaired(false);
    setCopiedPath(false);
    setFolder(null);
    setBusy(true);
    try {
      setFolder(
        await request('/api/exports/question-folder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filenames: validSelection,
            ...(allowUnpaired ? { allow_unpaired: true } : {}),
          }),
        }),
      );
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copyFolderPath(path: string) {
    setActionError('');
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(path);
      } else {
        const input = document.createElement('textarea');
        input.value = path;
        input.setAttribute('readonly', '');
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
      }
      setCopiedPath(true);
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedPath(false), 2400);
    } catch {
      setActionError('无法自动复制路径，请手动复制。');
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
      {!!downloads.length && (
        <section className="question-export-bar" aria-label="导出至 1Question">
          <div className="question-export-actions">
            <button
              className="secondary"
              type="button"
              disabled={busy || !supportedPairedFilenames.length}
              onClick={() => setSelection(supportedPairedFilenames)}
            >
              <CheckCheck size={15} />
              一键选齐可导入配对（{supportedPairedFilenames.length / 2} 对）
            </button>
            <button
              className="secondary"
              type="button"
              disabled={busy || preflight.blocked}
              onClick={() => void exportFolder(false)}
            >
              <FolderOutput size={15} />
              {busy ? '正在导出…' : '导出至 1Question 文件夹'}
            </button>
            <InfoTip label="1Question 导出规格">
              支持 9701 / 9702 / 9708 / 9709 原卷配对 · 单份 ≤ 25 MiB · 总计 ≤ 240 MiB
            </InfoTip>
          </div>
          {(validSelection.length > 0 ||
            preflight.unsupportedSubjects.length > 0 ||
            preflight.oversizeFiles.length > 0) && (
            <div className="preflight-summary" role="status" aria-label="导出预检摘要">
              <span className="preflight-meta">
                已选 {validSelection.length} / {MAX_EXPORT_FILES} 份 · 成对 QP/MS：
                {preflight.pairedCount} 对
                {preflight.hasKnownBytes ? ` · ${formatMiB(preflight.totalBytes)} / 240 MiB` : ''}
              </span>
              {!!preflight.unsupportedSubjects.length && (
                <span className="preflight-badge error">
                  不支持科目：{preflight.unsupportedSubjects.join('、')}
                </span>
              )}
              {!!preflight.oversizeFiles.length && (
                <span className="preflight-badge error">
                  超过 25 MiB：{preflight.oversizeFiles.join('、')}
                </span>
              )}
              {preflight.overTotalLimit && (
                <span className="preflight-badge error">超出 240 MiB 总体积上限</span>
              )}
              {preflight.overFileLimit && (
                <span className="preflight-badge error">超出每次 100 份上限</span>
              )}
              {!!preflight.unpairedWarnings.length && (
                <span className="preflight-badge warn">
                  未配对：{preflight.unpairedWarnings.length} 份
                </span>
              )}
            </div>
          )}
          {confirmUnpaired && !!preflight.unpairedWarnings.length && (
            <div className="preflight-confirm" role="alert">
              <p>
                <AlertTriangle size={15} />含 {preflight.unpairedWarnings.length} 份未配对原卷（
                {preflight.unpairedWarnings.slice(0, 2).join('；')}
                {preflight.unpairedWarnings.length > 2 ? '…' : ''}
                ），1Question 扫描时将跳过。仍要导出？
              </p>
              <div className="question-export-actions">
                <button
                  className="text-button"
                  type="button"
                  onClick={() => setConfirmUnpaired(false)}
                >
                  取消
                </button>
                <button
                  className="primary"
                  type="button"
                  disabled={busy}
                  onClick={() => void exportFolder(true)}
                >
                  确认仍然导出
                </button>
              </div>
            </div>
          )}
        </section>
      )}
      {folder && (
        <article className="record export-result" role="status">
          <div>
            <strong>
              已导出 {folder.folder_name || folderBasename(folder.path)} · {folder.count} 份 PDF ·{' '}
              {folder.paired_count} 对 QP/MS
              {typeof folder.total_bytes === 'number' ? ` · ${formatMiB(folder.total_bytes)}` : ''}
            </strong>
            <p className="export-result-path" title={folder.path}>
              {folder.path}
            </p>
            {folder.warnings.map((w) => (
              <p className="precheck-error" key={w}>
                {w}
              </p>
            ))}
          </div>
          <div className="export-result-actions">
            <button
              className="text-button"
              type="button"
              onClick={() => void copyFolderPath(folder.path)}
            >
              {copiedPath ? <Check size={14} /> : <Copy size={14} />}
              {copiedPath ? '已复制路径' : '复制路径'}
            </button>
            <button
              className="text-button"
              type="button"
              onClick={() => void reveal(folder.path, true)}
            >
              <FolderOpen size={14} />在 Finder 中打开
            </button>
          </div>
        </article>
      )}
      {downloads.length ? (
        filtered.map((d) => (
          <article className="record" key={d.filename}>
            <input
              aria-label={'合卷选择 ' + d.filename}
              type="checkbox"
              disabled={!usable(d.status)}
              checked={selectionSet.has(d.filename)}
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
    </section>
  );
}
