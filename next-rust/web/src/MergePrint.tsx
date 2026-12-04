import { useState } from 'react';
import { FileStack } from 'lucide-react';

export function MergePrint({ filenames }: { filenames: string[] }) {
  const [order, setOrder] = useState('interleaved');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function merge() {
    setBusy(true);
    setError('');
    try {
      const init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filenames, order }),
      };
      let response = await fetch('/api/exports/merge-save', init);
      const legacy = response.status === 404;
      if (legacy) response = await fetch('/api/exports/merge', init);
      if (!response.ok) {
        const detail = await response.json();
        throw new Error(detail.error || '合卷失败');
      }
      const url = legacy
        ? URL.createObjectURL(await response.blob())
        : (await response.json()).download_url;
      if (
        !legacy &&
        (typeof url !== 'string' ||
          !url.startsWith('/') ||
          new URL(url, location.href).origin !== location.origin)
      ) {
        throw new Error('服务未返回有效的下载地址');
      }
      const link = document.createElement('a');
      link.href = url;
      link.download = '1Paper_Merged.pdf';
      link.click();
      if (legacy) setTimeout(() => URL.revokeObjectURL(url), 15000);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="merge-print">
      <label>
        合卷顺序
        <select value={order} onChange={(e) => setOrder(e.target.value)}>
          <option value="interleaved">按年份交叉 QP + MS</option>
          <option value="qp_first">全部 QP 在前，MS 在后</option>
        </select>
      </label>
      <button
        className="secondary"
        onClick={() => void merge()}
        disabled={busy || !filenames.length || filenames.length > 100}
      >
        <FileStack size={16} /> {busy ? '正在合卷…' : `合卷导出 PDF（${filenames.length}）`}
      </button>
      {filenames.length > 100 && <p>每次最多合并 100 份原件。</p>}
      {error && (
        <p className="precheck-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
