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
      const response = await fetch('/api/exports/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filenames, order }),
      });
      if (!response.ok) {
        const detail = await response.json();
        throw new Error(detail.error || '合卷失败');
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = '1Paper_Merged.pdf';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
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
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
