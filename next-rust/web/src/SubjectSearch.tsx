import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, RefreshCw, Search } from 'lucide-react';
import { request, resolveSubject, subjectLabel, Subject } from './api';
import { useCatalogue } from './useCatalogue';
import { SubjectFlow } from './SubjectFlow';
export type SearchQuery = { subject: Subject; year: string; season: string };
type Season = {
  season: string;
  status: 'available' | 'empty' | 'unknown';
  file_count: number;
  error?: string;
};
export const seasonName = (value: string) =>
  ({ Mar: '2–3 月', Jun: '5–6 月', Nov: '10–11 月' })[value] || value;
export function SubjectSearch({
  loading,
  compact,
  precise,
  localOpen = false,
  onMode,
  onSearch,
  onInvalidate,
  onSelected,
  initialSubject,
}: {
  loading: boolean;
  compact: boolean;
  precise: boolean;
  localOpen?: boolean;
  onMode: (precise: boolean) => void;
  onSearch: (query: SearchQuery) => void;
  onInvalidate: () => void;
  onSelected?: (s: Subject | null) => void;
  initialSubject?: Subject | null;
}) {
  const {
    subjects: catalogue,
    error: catalogueError,
    warning: catalogueWarning,
    loading: catalogueLoading,
    reload: reloadCatalogue,
  } = useCatalogue();
  const [query, setQuery] = useState(''),
    [subject, setSubject] = useState<Subject | null>(null);
  const [year, setYear] = useState(String(new Date().getFullYear())),
    [season, setSeason] = useState('');
  const [seasons, setSeasons] = useState<Season[]>([]),
    [checking, setChecking] = useState(false),
    [error, setError] = useState('');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [retry, setRetry] = useState(0),
    [manualSeason, setManualSeason] = useState(false);
  const availabilityId = useRef(0),
    controller = useRef<AbortController | null>(null);
  const yearInput = useRef<HTMLSelectElement>(null),
    focusYear = useRef(false);
  function chooseYear(value: string) {
    invalidate();
    setYear(value);
    setSeason('');
    setSeasons([]);
  }
  useEffect(() => {
    if (subject && precise && focusYear.current) {
      yearInput.current?.focus();
      focusYear.current = false;
    }
  }, [subject, precise]);
  useEffect(() => {
    if (initialSubject && initialSubject.code !== subject?.code) {
      setSubject(initialSubject);
      setQuery(initialSubject.code + ' · ' + subjectLabel(initialSubject));
    }
  }, [initialSubject]);
  useEffect(() => {
    const id = ++availabilityId.current;
    controller.current?.abort();
    setSeasons([]);
    setSeason('');
    setManualSeason(false);
    setError('');
    setChecking(false);
    if (!precise || !subject || !/^\d{4}$/.test(year) || Number(year) < 2000 || Number(year) > 2099)
      return;
    const abort = new AbortController();
    controller.current = abort;
    setChecking(true);
    request<{ seasons: Season[]; latest_available_season: string | null }>(
      `/api/catalog/availability?subject=${subject.code}&year=${year}`,
      { signal: abort.signal },
    )
      .then((r) => {
        if (id !== availabilityId.current) return;
        if (!Array.isArray(r.seasons)) throw new Error('可用考季响应格式不正确');
        setDetailsOpen(!r.seasons.some((s) => s.status === 'available'));
        setSeasons(r.seasons);
        setSeason(
          r.latest_available_season &&
            r.seasons.some(
              (s) => s.season === r.latest_available_season && s.status === 'available',
            )
            ? r.latest_available_season
            : '',
        );
      })
      .catch((e) => {
        if (id === availabilityId.current && !abort.signal.aborted) setError((e as Error).message);
      })
      .finally(() => {
        if (id === availabilityId.current) setChecking(false);
      });
    return () => {
      availabilityId.current++;
      abort.abort();
    };
  }, [precise, subject, year, retry]);
  function invalidate() {
    onInvalidate();
    availabilityId.current++;
    controller.current?.abort();
    setChecking(false);
  }
  function choose(value: string) {
    const chosen = resolveSubject(value, catalogue);
    if (!chosen) {
      setError('请输入四位科目代码，或从题源目录选择科目。');
      return;
    }
    invalidate();
    setSubject({ ...chosen });
    onSelected?.(chosen);
    setQuery(chosen.code + ' · ' + subjectLabel(chosen));
    setError('');
  }
  const normalized = query.toLowerCase().trim();
  const suggestions = catalogue.filter(
    (s) => !normalized || s.code.includes(normalized) || s.name.toLowerCase().includes(normalized),
  );
  const available = seasons.find((s) => s.season === season)?.status === 'available';
  return (
    <section className={'hero ' + (compact ? 'compact ' : '') + (subject ? 'has-subject' : '')}>
      {!compact && (
        <header className="paper-masthead">
          <span className="paper-kicker" aria-hidden="true">
            <i />
            1PAPER &nbsp; / &nbsp; PAPER INDEX
          </span>
          <h1>找卷</h1>
          <p>按科目、年份和考季查找原卷与评分标准。</p>
        </header>
      )}
      {compact && <h1>找卷</h1>}
      <div className={subject ? 'query-panel selected' : 'query-panel'}>
        <form
          className="search-hero"
          onSubmit={(e) => {
            e.preventDefault();
            choose(subject ? subject.code : query);
          }}
        >
          <Search size={21} />
          <input
            id="paper-subject-query"
            aria-label="科目名称或代码"
            placeholder="搜索题源科目名称或四位代码"
            value={query}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229))
                e.preventDefault();
            }}
            onChange={(e) => {
              invalidate();
              setQuery(e.target.value);
              setSubject(null);
              onSelected?.(null);
              setSeason('');
              setSeasons([]);
            }}
          />
          <button aria-label="确认科目" type="submit">
            {subject ? <Check size={19} /> : <ArrowRight size={21} />}
          </button>
        </form>
        {subject && (
          <div className="search-mode" role="group" aria-label="查卷方式">
            <button
              type="button"
              aria-pressed={!precise && !localOpen}
              onClick={() => onMode(false)}
            >
              试卷矩阵
            </button>
            <button
              type="button"
              aria-pressed={precise}
              onClick={() => {
                focusYear.current = true;
                onMode(true);
              }}
            >
              按单季查找
            </button>
          </div>
        )}
        {subject && precise && (
          <div className="conditions">
            <div className="year-choice">
              <span>年份</span>
              <div className="year-pills" aria-label="最近六年">
                {Array.from({ length: 6 }, (_, i) => String(new Date().getFullYear() - i)).map(
                  (value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={year === value}
                      onClick={() => chooseYear(value)}
                    >
                      {value}
                    </button>
                  ),
                )}
              </div>
              <select
                ref={yearInput}
                aria-label="年份"
                value={year}
                onChange={(e) => chooseYear(e.target.value)}
              >
                {Array.from({ length: 100 }, (_, i) => 2099 - i).map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </div>
            <label>
              考季
              <select
                aria-label="考季"
                value={season}
                disabled={checking}
                onChange={(e) => {
                  onInvalidate();
                  setSeason(e.target.value);
                }}
              >
                <option value="">
                  {checking
                    ? '正在检查这一年…'
                    : manualSeason
                      ? '请选择考季（尚未确认有卷）'
                      : '选择已确认有卷的考季'}
                </option>
                {(manualSeason
                  ? ['Mar', 'Jun', 'Nov'].map(
                      (season) =>
                        seasons.find((s) => s.season === season) ?? {
                          season,
                          status: 'unknown',
                          file_count: 0,
                        },
                    )
                  : seasons.filter((s) => s.status === 'available')
                ).map((s) => (
                  <option key={s.season} value={s.season}>
                    {seasonName(s.season)} ·{' '}
                    {s.status === 'available'
                      ? s.file_count + ' 份'
                      : s.status === 'empty'
                        ? '未找到'
                        : '未确认'}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="primary"
              disabled={loading || checking || (!available && !(manualSeason && season))}
              onClick={() => onSearch({ subject, year, season })}
            >
              {loading ? '正在查找…' : '查找试卷'}
              {loading ? <RefreshCw className="spin" size={17} /> : <ArrowRight size={17} />}
            </button>
          </div>
        )}
        {subject && precise && (
          <details
            className="query-details"
            open={detailsOpen}
            onToggle={(e) => setDetailsOpen(e.currentTarget.open)}
          >
            <summary>{checking ? '正在核对考季…' : '考季详情'}</summary>
            <div className="availability-note">
              {checking ? (
                <span role="status">正在核对 {year} 年的三个考季。</span>
              ) : (
                <>
                  <span>
                    {seasons
                      .map(
                        (s) =>
                          `${seasonName(s.season)}：${s.status === 'available' ? '有卷' : s.status === 'empty' ? '未找到' : '未确认'}`,
                      )
                      .join('；')}
                  </span>
                  <button
                    className="text-button"
                    onClick={() => {
                      invalidate();
                      setRetry((v) => v + 1);
                    }}
                  >
                    <RefreshCw size={13} />
                    重新核对
                  </button>
                </>
              )}
            </div>
            <label className="check-label">
              <input
                type="checkbox"
                checked={manualSeason}
                disabled={checking}
                onChange={(e) => {
                  onInvalidate();
                  setManualSeason(e.target.checked);
                  setSeason('');
                }}
              />
              手动选择未确认考季
            </label>
            <p className="query-scope">仅核对 {year} 年，不代表最新收录年份。</p>
          </details>
        )}
      </div>
      {!subject && (
        <>
          <SubjectFlow subjects={suggestions} filtered={!!normalized} onChoose={choose} />
          {catalogueError && (
            <p className="catalogue-note" role="alert">
              题源目录暂不可用：{catalogueError}。仍可手输四位代码。
            </p>
          )}
          {catalogueWarning && (
            <p className="catalogue-note" role="status">
              {catalogueWarning}
            </p>
          )}
          {catalogueLoading && <p role="status">正在读取科目目录…</p>}
          {(catalogueError || catalogueWarning) && (
            <button className="text-button" onClick={reloadCatalogue}>
              <RefreshCw size={13} />
              重新读取目录
            </button>
          )}
        </>
      )}
      {error && (
        <p className="precheck-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
