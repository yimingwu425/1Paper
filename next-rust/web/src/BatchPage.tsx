import { useSessionValue } from './useSessionValue';
import { useEffect, useRef, useState } from 'react';
import { Eye, RefreshCw } from 'lucide-react';
import { request, resolveSubject, subjectLabel } from './api';
import { useCatalogue } from './useCatalogue';
import { Settings, SaveDirectory } from './Preferences';
import { DownloadPlan, Plan } from './DownloadPlan';
const seasons = [
  { id: 'Mar', label: '2–3 月' },
  { id: 'Jun', label: '5–6 月' },
  { id: 'Nov', label: '10–11 月' },
];
export function BatchPage({
  settings,
  onSettings,
  onStarted,
}: {
  settings: Settings | null;
  onSettings: (s: Settings) => void;
  onStarted: () => void;
}) {
  const catalog = useCatalogue(),
    [subject, setSubject] = useSessionValue('1paper.batch.subject', ''),
    [from, setFrom] = useSessionValue('1paper.batch.from', String(new Date().getFullYear() - 2)),
    [to, setTo] = useSessionValue('1paper.batch.to', String(new Date().getFullYear())),
    [selectedSeasons, setSelectedSeasons] = useSessionValue('1paper.batch.selectedSeasons', [
      'Mar',
      'Jun',
      'Nov',
    ]),
    [papers, setPapers] = useSessionValue('1paper.batch.papers', [1, 2, 3, 4, 5, 6]),
    [includeMs, setIncludeMs] = useSessionValue('1paper.batch.includeMs', true),
    [plan, setPlan] = useState<Plan | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [directoryDirty, setDirectoryDirty] = useState(false);
  const revision = useRef(0),
    abort = useRef<AbortController | null>(null),
    lock = useRef(false);
  function invalidate() {
    revision.current++;
    abort.current?.abort();
    lock.current = false;
    setBusy(false);
    setPlan(null);
    setError('');
    setDirectoryDirty(false);
  }
  useEffect(
    () => () => {
      revision.current++;
      abort.current?.abort();
    },
    [],
  );
  useEffect(() => {
    invalidate();
  }, [
    settings?.download_dir,
    settings?.merge_folders,
    settings?.download_concurrency,
    settings?.requests_per_second,
  ]);
  const known = resolveSubject(subject, catalog.subjects);
  const valid =
    !!known &&
    /^\d{4}$/.test(from) &&
    /^\d{4}$/.test(to) &&
    Number(from) >= 2000 &&
    Number(to) <= 2035 &&
    Number(from) <= Number(to) &&
    selectedSeasons.length > 0 &&
    papers.length > 0 &&
    !!settings &&
    !directoryDirty;
  async function preview() {
    if (!valid || lock.current) return;
    lock.current = true;
    const id = ++revision.current;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setError('');
    setPlan(null);
    try {
      const r = await request<Plan>('/api/batch/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          subject: known!.code,
          year_from: Number(from),
          year_to: Number(to),
          seasons: selectedSeasons,
          papers,
          include_ms: includeMs,
          merge_folders: settings!.merge_folders,
        }),
      });
      if (id === revision.current) setPlan(r);
    } catch (e) {
      if (id === revision.current && !controller.signal.aborted) setError((e as Error).message);
    } finally {
      if (id === revision.current) {
        lock.current = false;
        setBusy(false);
      }
    }
  }
  return (
    <section className="workspace batch-page">
      <h1>批量下载</h1>
      <form
        className="batch-form"
        onSubmit={(e) => {
          e.preventDefault();
          void preview();
        }}
      >
        <fieldset>
          <legend className="sr-only">下载范围</legend>
          <label className="wide-label">
            科目名称或代码
            <input
              aria-label="批量科目"
              list="batch-subjects"
              placeholder="例如 9709"
              value={subject}
              onChange={(e) => {
                invalidate();
                setSubject(e.target.value);
              }}
            />
            <datalist id="batch-subjects">
              {catalog.subjects.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.name}
                </option>
              ))}
            </datalist>
          </label>
          {known && <p className="chosen-subject">{subjectLabel(known)}</p>}
          {(catalog.error || catalog.warning) && (
            <p className="quiet">
              {catalog.warning || '目录暂不可用，仍可输入四位代码。'}
              <button type="button" className="text-button" onClick={catalog.reload}>
                重新读取目录
              </button>
            </p>
          )}
          <div className="year-range">
            <label>
              起始年份
              <input
                aria-label="起始年份"
                type="number"
                min="2000"
                max="2035"
                value={from}
                onChange={(e) => {
                  invalidate();
                  setFrom(e.target.value);
                }}
              />
            </label>
            <span>至</span>
            <label>
              结束年份
              <input
                aria-label="结束年份"
                type="number"
                min="2000"
                max="2035"
                value={to}
                onChange={(e) => {
                  invalidate();
                  setTo(e.target.value);
                }}
              />
            </label>
          </div>
          <div className="option-group">
            <span>考季</span>
            <div>
              {seasons.map((s) => (
                <label key={s.id}>
                  <input
                    type="checkbox"
                    checked={selectedSeasons.includes(s.id)}
                    onChange={(e) => {
                      invalidate();
                      setSelectedSeasons((v) =>
                        e.target.checked ? [...v, s.id] : v.filter((x) => x !== s.id),
                      );
                    }}
                  />
                  {s.label}
                </label>
              ))}
            </div>
          </div>
          <div className="option-group">
            <span>Paper</span>
            <div>
              {[1, 2, 3, 4, 5, 6].map((p) => (
                <label key={p}>
                  <input
                    type="checkbox"
                    checked={papers.includes(p)}
                    onChange={(e) => {
                      invalidate();
                      setPapers((v) => (e.target.checked ? [...v, p] : v.filter((x) => x !== p)));
                    }}
                  />
                  Paper {p}
                </label>
              ))}
            </div>
          </div>
          <label className="check-label">
            <input
              aria-label="包含评分标准"
              type="checkbox"
              checked={includeMs}
              onChange={(e) => {
                invalidate();
                setIncludeMs(e.target.checked);
              }}
            />
            包含评分标准
          </label>
        </fieldset>
        <button className="primary" type="submit" disabled={!valid || busy}>
          {busy ? <RefreshCw size={17} className="spin" /> : <Eye size={17} />}{' '}
          {busy ? '正在逐项查询…' : '预览批量清单'}
        </button>
      </form>
      {error && (
        <p className="precheck-error" role="alert">
          {error}
        </p>
      )}
      {plan && (
        <div className="batch-confirm">
          {!directoryDirty && <DownloadPlan key={plan.token} plan={plan} onStarted={onStarted} />}
          <details className="directory-advanced plan-directory">
            <summary>更改保存位置</summary>
            <SaveDirectory
              settings={settings}
              onSaved={onSettings}
              onDraftChange={(dirty) => {
                setDirectoryDirty(dirty);
              }}
            />
            {directoryDirty && (
              <p className="quiet">保存位置已修改，请先点击「应用保存位置」，再重新预览清单。</p>
            )}
          </details>
        </div>
      )}
    </section>
  );
}
