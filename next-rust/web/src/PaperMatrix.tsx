import { useEffect, useMemo, useRef, useState } from 'react';
import { request, type PaperFile, type SearchResult, type Subject } from './api';
type Group = SearchResult['groups'][number];
type Row = {
  year: number;
  season: string;
  status: 'available' | 'empty' | 'unknown';
  groups: Group[];
  error?: string | null;
};
const columns = ['1', '2', '3', '4', '5', '6', '附加', 'GT/ER'];
const title = (col: string) => (/^\d$/.test(col) ? 'Paper ' + col : col);
const kindsFor = (col: string) =>
  col === 'GT/ER'
    ? ['gt', 'er']
    : col === '附加'
      ? ['qp', 'ms', 'ci', 'in', 'ir', 'sr']
      : ['qp', 'ms'];
function files(groups: Group[], column: string) {
  return groups.flatMap((g) =>
    g.files.filter((f) => {
      const col = ['gt', 'er'].includes(f.kind)
        ? 'GT/ER'
        : ['qp', 'ms'].includes(f.kind) && /^[1-6][0-9]?$/.test(g.number)
          ? g.number[0]
          : '附加';
      return column === col;
    }),
  );
}
function cells(row: Row, column: string) {
  return row.groups.filter((g) => files([g], column).length);
}
export function PaperMatrix({
  subject,
  onPreview,
  onDownload,
  busy,
}: {
  subject: Subject;
  onPreview: (f: PaperFile) => void;
  onDownload: (ids: string[]) => void;
  busy: boolean;
}) {
  const current = Math.min(2099, Math.max(2000, new Date().getFullYear()));
  const [range, setRange] = useState({ from: Math.max(2000, current - 2), to: current });
  const [from, setFrom] = useState(String(range.from));
  const [to, setTo] = useState(String(range.to));
  const [retry, setRetry] = useState(0);
  const [bulk, setBulk] = useState<string | null>(null);
  const [bulkFrom, setBulkFrom] = useState(from);
  const [bulkTo, setBulkTo] = useState(to);
  const [kinds, setKinds] = useState<string[]>(['qp', 'ms']);
  const validRange =
    /^\d{4}$/.test(from) &&
    /^\d{4}$/.test(to) &&
    Number(from) >= 2000 &&
    Number(to) <= 2099 &&
    Number(from) <= Number(to) &&
    Number(to) - Number(from) < 8;
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<{ row: Row; column: string } | null>(null);
  const variants = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) variants.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [selected]);
  useEffect(() => {
    const signal = new AbortController();
    setRows(null);
    setError('');
    setSelected(null);
    setBulk(null);
    request<{ rows: Row[] }>(
      `/api/catalog/matrix?subject=${subject.code}&years=${range.from}..${range.to}`,
      {
        signal: signal.signal,
      },
    )
      .then((r) => {
        if (!signal.signal.aborted) {
          if (!Array.isArray(r.rows)) throw new Error('矩阵返回格式不正确');
          setRows(r.rows);
        }
      })
      .catch((error) => {
        if (!signal.signal.aborted) setError(error.message);
      });
    return () => signal.abort();
  }, [subject.code, range, retry]);
  const cellMap = useMemo(() => {
    const map = new Map<string, { groups: Group[]; files: PaperFile[] }>();
    if (!rows) return map;
    for (const row of rows) {
      for (const col of columns) {
        const cellGroups = cells(row, col);
        map.set(`${row.year}_${row.season}_${col}`, {
          groups: cellGroups,
          files: files(cellGroups, col),
        });
      }
    }
    return map;
  }, [rows]);
  const cellFiles = (row: Row, col: string) =>
    cellMap.get(`${row.year}_${row.season}_${col}`)?.files ?? [];
  const cellGroups = (row: Row, col: string) =>
    cellMap.get(`${row.year}_${row.season}_${col}`)?.groups ?? [];
  const columnFiles = (column: string) =>
    Array.from(new Set(rows?.flatMap((row) => cellFiles(row, column).map((f) => f.id))));
  const selectedFiles = useMemo(
    () =>
      Array.from(
        new Set(
          rows
            ?.filter((r) => r.year >= Number(bulkFrom) && r.year <= Number(bulkTo))
            .flatMap((r) =>
              bulk
                ? cellFiles(r, bulk)
                    .filter((f) => kinds.includes(f.kind))
                    .map((f) => f.id)
                : [],
            ),
        ),
      ),
    [rows, cellMap, bulk, bulkFrom, bulkTo, kinds],
  );
  return (
    <section className="results paper-matrix">
      <form
        className="matrix-range"
        onSubmit={(e) => {
          e.preventDefault();
          if (validRange) setRange({ from: Number(from), to: Number(to) });
        }}
      >
        <label>
          目录起始年{' '}
          <input
            type="number"
            min="2000"
            max="2099"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label>
          目录结束年{' '}
          <input
            type="number"
            min="2000"
            max="2099"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        <button
          className="secondary"
          type="submit"
          disabled={!validRange || (Number(from) === range.from && Number(to) === range.to)}
        >
          应用年份
        </button>
        {!validRange && <span role="status">年份须在 2000–2099，最多连续八年。</span>}
      </form>
      {!rows && !error && (
        <p role="status">
          正在汇总 {range.from}–{range.to} 年原卷目录…
        </p>
      )}
      {error && (
        <p className="precheck-error" role="alert">
          {error}。{' '}
          <button type="button" className="text-button" onClick={() => setRetry((n) => n + 1)}>
            重试矩阵
          </button>
        </p>
      )}
      {rows && (
        <>
          <div className="matrix-scroll" tabIndex={0} aria-label="试卷矩阵">
            <table>
              <thead>
                <tr>
                  <th scope="col">考季</th>
                  {columns.map((col) => (
                    <th key={col} scope="col">
                      <button
                        className="matrix-col-head"
                        aria-label={`批选 ${title(col)}`}
                        aria-expanded={bulk === col}
                        disabled={!columnFiles(col).length}
                        onClick={() => {
                          setSelected(null);
                          setBulk(bulk === col ? null : col);
                          setBulkFrom(String(range.from));
                          setBulkTo(String(range.to));
                          setKinds(kindsFor(col));
                        }}
                      >
                        {title(col)}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.year + row.season}>
                    <th scope="row" title={row.error ?? undefined}>
                      {row.year} {row.season}
                    </th>
                    {columns.map((col) => {
                      const available = cellFiles(row, col);
                      const badges = kindsFor(col)
                        .filter((kind) => available.some((file) => file.kind === kind))
                        .map((kind) => kind.toUpperCase());
                      return (
                        <td key={col}>
                          {available.length ? (
                            <button
                              className="matrix-cell"
                              aria-label={`${row.year} ${row.season} ${title(col)} ${badges.join(' ')}`}
                              aria-pressed={selected?.row === row && selected?.column === col}
                              onClick={() => {
                                setBulk(null);
                                setSelected({ row, column: col });
                              }}
                            >
                              {badges.map((b) => (
                                <span key={b}>{b}</span>
                              ))}
                            </button>
                          ) : row.status === 'unknown' || row.error ? (
                            <span className="matrix-empty">?</span>
                          ) : (
                            <span className="matrix-empty">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {bulk && (
            <fieldset className="matrix-bulk">
              <legend>{title(bulk)} · 批量选取</legend>
              <label>
                批选起始年{' '}
                <select value={bulkFrom} onChange={(e) => setBulkFrom(e.target.value)}>
                  {Array.from({ length: range.to - range.from + 1 }, (_, i) => range.from + i).map(
                    (y) => (
                      <option key={y}>{y}</option>
                    ),
                  )}
                </select>
              </label>
              <label>
                批选结束年{' '}
                <select value={bulkTo} onChange={(e) => setBulkTo(e.target.value)}>
                  {Array.from({ length: range.to - range.from + 1 }, (_, i) => range.from + i).map(
                    (y) => (
                      <option key={y}>{y}</option>
                    ),
                  )}
                </select>
              </label>
              {kindsFor(bulk).map((kind) => (
                <label className="check-label" key={kind}>
                  <input
                    type="checkbox"
                    checked={kinds.includes(kind)}
                    onChange={(e) =>
                      setKinds(
                        e.target.checked ? [...kinds, kind] : kinds.filter((k) => k !== kind),
                      )
                    }
                  />
                  {kind.toUpperCase()}
                </label>
              ))}
              <button
                className="primary"
                disabled={busy || !selectedFiles.length}
                onClick={() => onDownload(selectedFiles)}
              >
                核对 {selectedFiles.length} 份下载
              </button>
              <button type="button" className="text-button" onClick={() => setBulk(null)}>
                收起批选
              </button>
              {rows.some(
                (r) =>
                  r.year >= Number(bulkFrom) &&
                  r.year <= Number(bulkTo) &&
                  (r.status === 'unknown' || r.error),
              ) && <small>部分考季尚未核实，清单只含已找到的原件。</small>}
            </fieldset>
          )}
          {selected && (
            <div ref={variants} className="matrix-variants">
              <h3>
                {selected.row.year} {selected.row.season} · {title(selected.column)}
              </h3>
              <ul>
                {cellGroups(selected.row, selected.column).map((g) => (
                  <li key={g.id}>
                    <b>{g.number || '考季资料'}</b>
                    {files([g], selected.column).map((f) => (
                      <span key={f.id}>
                        <button className="secondary" onClick={() => onPreview(f)}>
                          {f.kind.toUpperCase()} 预览
                        </button>
                        <button
                          className="secondary"
                          disabled={busy}
                          onClick={() => onDownload([f.id])}
                          aria-label={`下载 ${f.filename}`}
                        >
                          下载
                        </button>
                      </span>
                    ))}
                  </li>
                ))}
              </ul>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  onDownload(cellFiles(selected.row, selected.column).map((f) => f.id))
                }
              >
                下载本格全部原件
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
