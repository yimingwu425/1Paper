import { useEffect, useRef, useState } from 'react';
import { Settings, saveSettings } from './settings';
import { InfoTip } from './InfoTip';
// Kept only for provenance/error details, not a user-selectable source switch.
export const sourceName = (source: string) =>
  ({
    auto: '自动',
    merged: '多个题源',
    local: '本地题库',
    frankcie: 'FrankCIE',
    easypaper: 'EasyPaper',
    pastpapers: 'PastPapers',
    papacambridge: 'PapaCambridge',
  })[source] || source;
export function SourceSettings({
  settings,
  onSaved,
}: {
  settings: Settings | null;
  onSaved: (settings: Settings) => void;
}) {
  const [concurrency, setConcurrency] = useState(String(settings?.download_concurrency ?? 4)),
    [rate, setRate] = useState(String(settings?.requests_per_second ?? 5));
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState(false);
  const lock = useRef(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    setConcurrency(String(settings?.download_concurrency ?? 4));
    setRate(String(settings?.requests_per_second ?? 5));
  }, [settings?.download_concurrency, settings?.requests_per_second]);
  const valid =
    /^\d+$/.test(concurrency) &&
    Number(concurrency) >= 1 &&
    Number(concurrency) <= 16 &&
    /^\d+$/.test(rate) &&
    Number(rate) >= 1 &&
    Number(rate) <= 20;
  const dirty =
    Number(concurrency) !== (settings?.download_concurrency ?? 4) ||
    Number(rate) !== (settings?.requests_per_second ?? 5);
  function changed() {
    setSaved(false);
    setError('');
  }
  async function save() {
    if (lock.current || !settings || !valid || !dirty) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      await saveSettings(
        {
          source_mode: 'auto',
          download_concurrency: Number(concurrency),
          requests_per_second: Number(rate),
        },
        (result) => {
          onSaved(result);
          if (alive.current) setSaved(true);
        },
      );
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return (
    <section className="source-settings" aria-label="下载设置">
      <div className="field-heading">
        <h2>下载设置</h2>
        <InfoTip label="关于下载设置">
          更改仅用于新任务，已创建的任务保持原设置。请求上限不是下载带宽。
        </InfoTip>
      </div>
      <fieldset disabled={!settings || busy}>
        <div className="transfer-settings">
          <label>
            同时下载文件数
            <input
              aria-label="同时下载文件数"
              type="number"
              min="1"
              max="16"
              step="1"
              value={concurrency}
              onChange={(e) => {
                changed();
                setConcurrency(e.target.value);
              }}
            />
          </label>
          <label>
            每秒请求上限
            <input
              aria-label="每秒请求上限"
              type="number"
              min="1"
              max="20"
              step="1"
              value={rate}
              onChange={(e) => {
                changed();
                setRate(e.target.value);
              }}
            />
          </label>
        </div>
      </fieldset>
      {!valid && (
        <p className="precheck-error" role="alert">
          请输入范围内的整数：并发 1–16，请求频率 1–20 次/秒。
        </p>
      )}
      {error && (
        <p className="precheck-error" role="alert">
          保存失败：{error}。修改仍保留，可再试一次。
        </p>
      )}
      <div className="settings-save">
        <button
          className="secondary"
          disabled={!settings || busy || !valid || !dirty}
          onClick={() => void save()}
        >
          {busy ? '正在保存…' : '保存下载设置'}
        </button>
        {saved && <span role="status">已保存</span>}
      </div>
    </section>
  );
}
