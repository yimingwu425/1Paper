import { ArrowRight, Check, Download, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { MergePrint } from './MergePrint';
import { QueuePanel } from './QueuePanel';
import { LegacyHistory } from './LegacyData';
import type { PaperWorkspace } from './usePaperWorkspace';

export function DownloadsPage({ model }: { model: PaperWorkspace }) {
  const [selection, setSelection] = useState<string[]>([]);
  const {
    downloads,
    loadHistory,
    historyBusy,
    historyError,
    queueRevision,
    setQueueRevision,
    setPage,
  } = model;
  return (
    <section className="workspace downloads-page">
      <div className="page-heading">
        <h1>下载管理</h1>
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
      <QueuePanel
        revision={queueRevision}
        showRefresh={false}
        onSettled={() => void loadHistory()}
      />
      {!!downloads.length && (
        <MergePrint
          filenames={selection.filter((filename) =>
            downloads.some(
              (d) => d.filename === filename && (!d.status || d.status === 'available'),
            ),
          )}
        />
      )}
      {downloads.length ? (
        downloads.map((d) => (
          <article className="record" key={d.filename}>
            <input
              aria-label={'合卷选择 ' + d.filename}
              type="checkbox"
              disabled={d.status === 'missing' || d.status === 'changed'}
              checked={selection.includes(d.filename)}
              onChange={(e) => {
                const checked = e.target.checked;
                setSelection((old) =>
                  checked ? [...old, d.filename] : old.filter((name) => name !== d.filename),
                );
              }}
            />
            <Download size={22} />
            <div>
              <h3>{d.filename}</h3>
              <p>{d.path}</p>
              <details>
                <summary>校验信息</summary>
                <code>{d.sha256}</code>
              </details>
              <p>
                {d.status === 'missing'
                  ? '本地文件已缺失'
                  : d.status === 'changed'
                    ? '本地文件与原校验值不一致'
                    : '已保存'}
              </p>
            </div>
            <Check size={18} />
          </article>
        ))
      ) : (
        <div className="empty">
          <Download />
          <h2>
            {historyBusy
              ? '正在读取下载记录…'
              : historyError
                ? '下载记录读取失败，请刷新重试。'
                : '还没有新的下载记录。'}
          </h2>
          <button className="secondary" onClick={() => setPage('search')}>
            去找试卷
            <ArrowRight size={16} />
          </button>
        </div>
      )}
      <details className="legacy-history-section">
        <summary>旧版下载记录</summary>
        <LegacyHistory onImport={() => setPage('settings')} />
      </details>
    </section>
  );
}
