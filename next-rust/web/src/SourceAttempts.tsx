import {SourceAttempt} from './api';
import {sourceName} from './SourceSettings';
export function SourceAttempts({attempts,source}:{attempts?:SourceAttempt[];mode?:string;source?:string}){
 if(!attempts?.length&&!source)return null;
 return <details className="source-provenance"><summary>查询详情</summary>
  {source&&<p>结果来自 {sourceName(source)}</p>}
  {attempts?.length?<ol>{attempts.map((a,index)=><li key={a.source+index}><strong>{sourceName(a.source)}</strong><span className={'attempt-'+a.status}>{a.status==='ok'?`找到 ${a.file_count??'若干'} 份文件`:a.status==='empty'?'未找到文件':'查询失败'}</span>{a.error&&<p>{a.error}</p>}</li>)}</ol>:null}
 </details>;
}
