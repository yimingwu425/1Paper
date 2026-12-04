import { ChevronLeft, Download, RefreshCw, X } from 'lucide-react';
import { fileLabel } from './api';
import { DownloadPlan } from './DownloadPlan';
import { PaperReader } from './PaperReader';
import type { PaperWorkspace } from './usePaperWorkspace';

export function PaperDialogs({ model }: { model: PaperWorkspace }) {
  const {
    downloadPlan,
    setDownloadPlan,
    setPage,
    preview,
    setPreview,
    previewBusy,
    previewUrl,
    busy,
    prepareDownloads,
  } = model;
  return (
    <>
      {downloadPlan && (
        <div className="preview-shade">
          <section
            className="plan-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="确认下载"
            onKeyDown={(e) => {
              if (e.key === 'Escape') setDownloadPlan(null);
              if (e.key === 'Tab') {
                const nodes = e.currentTarget.querySelectorAll<HTMLElement>(
                  'button:not(:disabled),input:not(:disabled),summary',
                );
                const first = nodes[0],
                  last = nodes[nodes.length - 1];
                if (e.shiftKey && document.activeElement === first) {
                  e.preventDefault();
                  last?.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                  e.preventDefault();
                  first?.focus();
                }
              }
            }}
          >
            <button
              className="icon-button"
              autoFocus
              aria-label="关闭下载确认"
              onClick={() => setDownloadPlan(null)}
            >
              <X size={20} />
            </button>
            <DownloadPlan
              key={downloadPlan.token}
              plan={downloadPlan}
              onStarted={() => {
                setDownloadPlan(null);
                setPage('downloads');
              }}
            />
          </section>
        </div>
      )}
      {preview && (
        <div
          className="preview-shade"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setPreview(null);
          }}
        >
          <section
            className="preview-panel"
            role="dialog"
            aria-modal="true"
            aria-label={'预览 ' + preview.filename}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setPreview(null);
              if (e.key === 'Tab') {
                const nodes = e.currentTarget.querySelectorAll<HTMLElement>(
                  'button:not(:disabled),iframe',
                );
                const first = nodes[0],
                  last = nodes[nodes.length - 1];
                if (e.shiftKey && document.activeElement === first) {
                  e.preventDefault();
                  last?.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                  e.preventDefault();
                  first?.focus();
                }
              }
            }}
          >
            <div className="preview-header">
              <button className="text-button" onClick={() => setPreview(null)}>
                <ChevronLeft size={17} />
                返回结果
              </button>
              <strong>{preview.filename}</strong>
              <button
                className="icon-button"
                aria-label="关闭预览"
                onClick={() => setPreview(null)}
                autoFocus
              >
                <X size={20} />
              </button>
            </div>
            {previewBusy ? (
              <div className="empty">
                <RefreshCw className="spin" />
                <h2>正在读取原始 PDF…</h2>
              </div>
            ) : previewUrl ? (
              <PaperReader key={preview.id} file={preview} initialUrl={previewUrl} />
            ) : (
              <div className="empty">
                <h2>原卷暂未加载。</h2>
                {model.previewError && (
                  <p className="precheck-error" role="alert">
                    {model.previewError}
                  </p>
                )}
                <button className="secondary" onClick={model.retryPreview}>
                  重试预览
                </button>
              </div>
            )}
            <div className="preview-footer">
              <span>{fileLabel(preview.kind)}</span>
              <button
                className="primary"
                disabled={!!busy}
                onClick={() => void prepareDownloads([preview.id])}
              >
                {busy === preview.id ? '处理中…' : '保存原件'}
                <Download size={17} />
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
