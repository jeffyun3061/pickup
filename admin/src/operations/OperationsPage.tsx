import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, parseUtc, type Content, type Game, type IngestRun, type IngestSource } from '../api';
import { navigate } from '../router';
import { chooseReport, clearReport, currentReport, fileSize, kst, ms, parseReport, stageName } from './report';
import { openItem, openReview, openSource } from './transfer';
import { clearTraffic, useTraffic } from './traffic';
import { LocalReview } from './LocalReview';
import { ServiceMetrics } from './ServiceMetrics';
import type { OperationStats } from '../api';

export type LiveData = { contents: Content[]; games: Game[]; runs: IngestRun[]; sources: IngestSource[]; linked: boolean };
const initial: LiveData = {contents: [], games: [], runs: [], sources: [], linked: false};
const tabs = ['PC 수집', 'AI 검수', '서버 수집', '관리자 통신', '서버 통신'] as const;

function actionFor(resource: string) {
  if (resource === 'contents') return () => navigate('contents');
  if (resource === 'ingest-sources' || resource === 'ingest-runs') return () => navigate('ingest');
  if (resource === 'games') return () => navigate('games');
  if (resource === 'inquiries') return () => navigate('inquiries');
  return () => navigate('dashboard');
}

function Traffic() {
  const data = useTraffic();
  const [view, setView] = useState('slow');
  const [filter, setFilter] = useState('');
  const rows = data.filter(t => (!filter || t.label === filter) &&
    (view !== 'failed' || t.result !== '완료'));
  if (view === 'slow') rows.sort((a,b) => b.ms - a.ms);
  const durations = data.map(t => t.ms).sort((a,b) => a-b);
  const p95 = durations[Math.ceil(durations.length * 0.95)-1];
  return <section>
    <div className="ops-line">
      <h2>이 탭에서 보낸 최근 {data.length}건</h2>
      <button className="btn ghost sm" onClick={() => {clearTraffic();setFilter('');}}>이 탭 기록 비우기</button>
    </div>
    <p>요청부터 응답 읽기까지 측정합니다. 최근 100건만 메모리에 남습니다. 로그인·요청 내용·식별자는 기록하지 않습니다.</p>
    <div className="ops-line">
      <strong>실패 {data.filter(x=>x.result!=='완료' && x.result!=='취소').length}건 · 95% 응답 기준 {ms(p95)}</strong>
      <div className="ops-actions">
        <select aria-label="통신 구분" value={filter} onChange={e=>setFilter(e.target.value)}>
          <option value="">전체 기능</option>
          {[...new Set(data.map(x=>x.label))].map(name=><option key={name}>{name}</option>)}
        </select>
        <select aria-label="통신 순서" value={view} onChange={e=>setView(e.target.value)}>
          <option value="slow">오래 걸린 순</option><option value="recent">최근 순</option><option value="failed">미완료만</option>
        </select>
      </div>
    </div>
    {!rows.length && <p>조건에 맞는 통신 기록이 없습니다.</p>}
    {rows.map((t,i)=><div key={i} className="ops-line ops-entry">
      <div><strong>{t.label}</strong> <small>{t.method} · {kst(t.at)}</small>
        <p className={t.result !== '완료' ? 'ops-warn' : ''}>{t.status ? 'HTTP ' + t.status + ' · ' : ''}{t.result}</p></div>
      <div className="ops-actions"><b>{ms(t.ms)}</b>
        <button className="btn ghost sm" onClick={actionFor(t.resource)}>해당 화면</button>
      </div>
    </div>)}
  </section>;
}

import { safeError } from './safeError';
function ServerRuns({live}: {live: LiveData}) {
  const [failed, setFailed] = useState(false);
  const failedAI = live.contents.filter(row => row.summary_status === 'failed');
  const trace = live.runs.filter(r => !failed || r.status === 'failed');
  return <section>
    <div className="ops-line">
      <h2>서버 수집 이력 · 최근 {live.runs.length}건</h2>
      <div className="ops-actions">
        <button aria-pressed={failed} className="btn ghost sm" onClick={()=>setFailed(x=>!x)}>실패만 보기</button>
        <button className="btn ghost sm" onClick={()=>navigate('ingest')}>소스 관리</button>
      </div>
    </div>
    {!trace.length && <p>{failed ? '선택한 범위에 실패 기록이 없습니다.' : '서버에서 확인된 실행 이력이 없습니다. PC에서 수집했다면 PC 수집 탭에서 파일을 여세요.'}</p>}
    {trace.map(r=>{
      const source = live.sources.find(s=>s.id===r.source_id);
      const start = r.started_at ? +parseUtc(r.started_at) : NaN;
      const end = r.completed_at ? +parseUtc(r.completed_at) : NaN;
      const queued = +parseUtc(r.queued_at);
      const status = {pending:'대기 중', running:'수집 중', succeeded:'완료',failed:'실패'}[r.status];
      return <div key={r.id} className="ops-entry ops-line">
        <div><strong>{r.source_name}</strong> <small>{kst(queued)} · 시도 {r.attempt}회</small>
          <p>{status} · 대기 {ms(start>=queued ? start-queued : undefined)} · 처리 {ms(end>=start ? end-start : undefined)} · 확인 {r.items_seen}건 · 추가 {r.items_created}건</p>
          {r.status==='failed' && <p className="ops-warn">{safeError(r.error ?? '')}</p>}
        </div>
        {source && <div className="ops-actions">
          <button className="btn ghost sm" onClick={()=>openReview('game:'+source.game_id)}>게임 소식</button>
          <button className="btn sm" onClick={()=>openSource(source.id)}>소스 수정</button>
        </div>}
      </div>;
    })}
    <h2>서버 AI 요약</h2>
    <p>완료 {live.contents.filter(row=>row.summary_status==='done').length}건 · 대기 {live.contents.filter(row=>row.summary_status==='pending').length}건 · 실패 {failedAI.length}건 · 모델 사용량은 서버 통신에서 확인하세요</p>
    {failedAI.map(item=><div key={item.id} className="ops-entry ops-line">
      <strong>{item.game_name} · {item.title}</strong>
      <button className="btn sm" onClick={()=>openItem(item)}>요약 수정</button>
    </div>)}
  </section>;
}

export function OperationsPage() {
  const [tab,setTab] = useState<number>(()=>currentReport() ? 0 : 3);
  const [report,setReport] = useState(currentReport);
  const [live,setLive] = useState(initial);
  const [metrics,setMetrics] = useState<OperationStats|null>(null);
  const [warning,setWarning] = useState('');
  const [fileError,setFileError] = useState('');
  const [busy,setBusy] = useState(false);
  const fileSeq = useRef(0);
  const loader = useRef(false);
  const viewer = useRef<HTMLInputElement>(null);
  const data = useTraffic();
  const slow = report?.timings[0];
  const slowApi = data.reduce((v,r)=>Math.max(r.ms,v),0);
  const load = useCallback(async () => {
    if (loader.current) return;
    loader.current = true;
    setBusy(true);
    try {
      const [g,c,s,r,m] = await Promise.allSettled([api.games(), api.contents(), api.ingestSources(), api.ingestRuns(50),api.operations()]);
      setMetrics(m.status==='fulfilled'?m.value:null);
      const available = g.status==='fulfilled' && c.status==='fulfilled';
      setLive({ games:g.status==='fulfilled' ? g.value.filter(x=>!x.public_block_reason) : [],contents:c.status==='fulfilled'?c.value.filter(x=>!x.public_block_reason):[],
        sources:s.status==='fulfilled'?s.value:[],runs:r.status==='fulfilled'?r.value:[], linked:available });
      setWarning(available && s.status==='fulfilled' && r.status==='fulfilled' ? '' :
        '서버의 일부 목록을 읽지 못했습니다. 빈 목록으로 표시되는 항목은 관리자 통신을 확인하고 새로고침하세요.');
    } finally { setBusy(false); loader.current = false; }
  }, []);
  useEffect(()=>{void load();return ()=>{fileSeq.current++;};},[load]);

  async function loadFile(file?: File) {
    if (!file) return;
    const request = ++fileSeq.current;
    setFileError('');
    try {
      if (!file.size || file.size > fileSize) throw Error();
      const parsed = parseReport(await file.text());
      if (request !== fileSeq.current) return;
      chooseReport(parsed);
      setReport(parsed);
      setTab(0);
    } catch {
      if (request === fileSeq.current) setFileError('파일을 읽지 못했습니다. 16MB 이하의 pickup-review.json을 선택하세요.' +
        (report ? ' 기존 기록을 유지합니다.' : ''));
    }
  }
  const network = useMemo(()=>report?.timings.filter(t=>t.network).map(t=>t.network!),[report]);
  return <div className="page ops">
    <div className="page-head">
      <div><h1>처리 기록</h1><p>수집과 AI 검수, 관리자 화면의 요청을 따로 확인합니다. 시각은 한국 기준입니다.</p></div>
      <button className="btn ghost sm" disabled={busy} onClick={()=>void load()}>서버 새로고침</button>
    </div>
    {warning && <p role="alert" className="ops-warn">{warning}</p>}
    <section className="ops-import ops-line">
      <div><strong>{report ? (report.replay ? 'PC 재검증' : 'PC 수집') + ' · ' + kst(report.asOf) : '내 PC 수집 기록'}</strong>
        <p>{report ? report.names.size+'개 게임 · 최근 본문 '+report.bodies+' · 날짜만 '+report.dates+' · 근거 부족 '+report.missing :
          '회차의 pickup-review.json을 선택하세요. 파일은 이 탭에서만 읽고 서버에 올리지 않습니다.'}</p>
      </div>
      <div className="ops-actions">
        <input hidden ref={viewer} type="file" accept=".json" aria-label="PC 수집 파일" onChange={e=>{void loadFile(e.target.files?.[0]);e.target.value='';}} />
        {report && <button className="btn ghost sm" onClick={()=>{fileSeq.current++;clearReport();setReport(null);setFileError('');}}>기록 닫기</button>}
        <button className="btn sm" onClick={()=>viewer.current?.click()}>{report?'다른 기록 열기':'PC 기록 열기'}</button>
      </div>
    </section>
    {fileError && <p role="alert" className="ops-warn">{fileError}</p>}
    <div className="ops-tabs" role="group" aria-label="처리 단계">
      {tabs.map((name,i)=><button key={name} aria-pressed={i===tab} onClick={()=>setTab(i)}>
        <span>{name}</span>
        <strong>{[
          slow ? ms(slow.elapsedMs) : '파일 필요',
          report ? '신규 '+report.calls+'건' : '파일 필요',
          live.runs.filter(r=>r.status==='failed').length+'건 실패',
          data.length ? ms(slowApi) : '기록 없음',
          metrics ? metrics.requests.reduce((n,r)=>n+r.errors,0)+'건 오류' : busy?'조회 중':'조회 불가',
        ][i]}</strong>
        <small>{[
          slow ? '최장 · '+stageName(slow.stage) : '단계별 시간과 실패',
          report ? '재사용 '+report.reused+'건 · 주의 '+report.warnings+'건' : '요약과 토큰',
          '최근 '+live.runs.length+'회 기준',
          '최근 '+data.length+'건 중 최장',
          metrics ? '요청 '+metrics.requests.reduce((n,r)=>n+r.count,0)+'건 · AI '+metrics.ai.length+'건' : '앱 통신과 서버 AI',
        ][i]}</small>
      </button>)}
    </div>
    <section className="card">
      {tab<2 && !report && <div className="ops-empty"><h2>{tabs[tab]} 기록을 열어 주세요</h2>
        <p>파일을 열면 처리 시간과 문제 항목을 확인할 수 있습니다. 새로고침하거나 로그아웃하면 파일 연결이 해제됩니다.</p>
        <button type="button" className="btn ghost" onClick={()=>viewer.current?.click()}>PC 기록 선택</button></div>}
      {tab<2 && report && <>
        {!tab && <p>{network?.length ? 'HTTP '+network.reduce((n,m)=>n+m.requests,0)+'회 · 오류 응답 '+
          network.reduce((n,m)=>n+Object.entries(m.statusCounts).reduce((a,[code,v])=>a+(Number(code)>=400?v:0),0),0)+
          '회 · 연결·전송 실패 '+network.reduce((n,m)=>n+m.failures,0)+'회 · 통신을 측정한 단계 '+network.length+'/'+report.timings.length : '이 회차의 HTTP 요청 수와 통신 시간은 미기록입니다.'}</p>}
        <LocalReview key={String(tab)+report.asOf} report={report} live={live} ai={tab===1} />
      </>}
      {tab===2 && <ServerRuns live={live}/>}
      {tab===3 && <Traffic/>}
      {tab===4 && <ServiceMetrics stats={metrics}/>}
    </section>
  </div>;
}
