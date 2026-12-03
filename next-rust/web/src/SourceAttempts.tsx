import { SourceAttempt } from './api';
import { sourceName } from './SourceSettings';
export function SourceAttempts({
  attempts,
  source,
}: {
  attempts?: SourceAttempt[];
  mode?: string;
  source?: string;
}) {
  if (!attempts?.length && !source) return null;
  return (
    <details className="source-provenance">
      <summary>查询详情</summary>
      {source && <p>结果来自 {sourceName(source)}</p>}
      {attempts?.length ? (
        <ol>
          {attempts.map((a, index) => (
            <li key={a.source + index}>
              <strong>{sourceName(a.source)}</strong>
              <span className={'attempt-' + a.status}>
                {a.status === 'ok'
                  ? `找到 ${a.file_count ?? '若干'} 份文件`
                  : a.status === 'empty'
                    ? '未找到文件'
                    : '查询失败'}
              </span>
              {a.cache === 'fresh' && <small>目录缓存</small>}
              {a.cache === 'stale' && (
                <small>
                  离线目录 · 上次更新于 {Math.floor((a.age_seconds ?? 0) / 60)}{' '}
                  分钟前；未下载的文件仍需联网。
                </small>
              )}
              {!!a.retry_in_seconds && (
                <small>本次未重复请求；{a.retry_in_seconds} 秒后可重新查询该来源。</small>
              )}
              {a.error && <p>{a.error}</p>}
            </li>
          ))}
        </ol>
      ) : null}
    </details>
  );
}
