import { useState } from 'react';
import type { OperationStats } from '../api';
import { navigate } from '../router';
import { kst, ms } from './report';
import { openReview } from './transfer';

function destination(group:string) {
  if (group.includes('소식')) return ()=>openReview('all');
  if (group.includes('수집')) return ()=>navigate('ingest');
  if (group.includes('문의')) return ()=>navigate('inquiries');
  if (['게임 조회','인기 순위','게임 관리'].includes(group)) return ()=>navigate('games');
  return ()=>navigate('dashboard');
}

function suggestion(group:string, codes:Record<string,number>) {
  if (codes['401'] || codes['403']) return group==='푸시 기기 등록'||group==='관심 게임 동기화'
    ? '설치 인증 요청이 거부됐습니다. 앱의 등록 상태와 서버의 설치 기록을 확인하세요.'
    : '권한이 필요합니다. 관리자 세션과 접근 권한을 확인하세요.';
  if (codes['429']) return '요청이 몰렸습니다. 자동 새로고침이나 수집 간격을 확인하세요.';
  if (Object.keys(codes).some(k=>Number(k)>=500)) return '서버에서 요청을 처리하지 못했습니다. 같은 시각의 배포와 DB 상태를 확인하세요.';
  if (codes['422'] || codes['400']) return '입력값이 허용 범위를 벗어났습니다. 필수 항목과 형식을 확인하세요.';
  if (codes['404']) return '대상을 찾을 수 없습니다. 삭제되거나 변경된 자료인지 확인하세요.';
  return '같은 기능에서 오류가 반복되는지 확인하세요.';
}

export function ServiceMetrics({stats}:{stats:OperationStats|null}) {
  const [fail,setFail]=useState(false);
  if (!stats) return <p>서버의 처리 기록을 확인할 수 없습니다. 서버 새로고침으로 다시 요청하세요.</p>;
  const rows=stats.requests.filter(x=>!fail || x.errors);
  const counted=stats.ai.filter(x=>x.input_tokens!=null&&x.output_tokens!=null);
  const total=(key:'input_tokens'|'output_tokens')=>counted.reduce((s,a)=>s+(a[key]??0),0).toLocaleString('ko-KR');
  const includesRegistration=stats.requests.some(x=>x.group==='푸시 기기 등록');
  return <section>
    <div className="ops-line">
      <h2>앱과 관리자 요청 · 느린 순</h2>
      <button className="btn ghost sm" aria-pressed={fail} onClick={()=>setFail(x=>!x)}>오류가 있는 기능만</button>
    </div>
    <p>{kst(stats.since)} 서버 시작 이후 최근 500건을 집계합니다. 서버에 도착한 뒤 응답을 시작하기까지 걸린 시간입니다.</p>
    <p>95% 응답 시간은 요청 100건 중 95건이 이 시간 안에 처리됐다는 뜻입니다. 로그인·상태 점검과 이 통계 조회는 제외됩니다.</p>
    {!includesRegistration && <div className="ops-history" style={{marginTop:10}}>
      <strong>푸시 기기 등록 요청 없음</strong>
      <p>이 구간에 등록 요청이 없었습니다. 앱에서 관심 게임을 선택하고 설정 → 알림 권한 확인 후 서버를 새로고침하세요.</p>
    </div>}
    {!rows.length && <p>{fail?'해당 구간의 오류가 없습니다.':'아직 기록된 요청이 없습니다.'}</p>}
    {rows.map(r=><div key={r.group+' '+r.method} className="ops-entry ops-line">
      <div>
        <strong>{r.group}</strong> <small>{r.method} · {r.count}건 · 최근 {kst(r.last_at)}</small>
        <p>{Object.entries(r.status_counts).map(([k,v])=>'HTTP '+k+' '+v+'건').join(' · ')}</p>
        {!!r.errors && <p className="ops-warn">{suggestion(r.group,r.status_counts)}</p>}
      </div>
      <div className="ops-actions"><div><b>95% {ms(r.p95_ms)}</b><p>최장 {ms(r.max_ms)}</p></div>
        <button className="btn ghost sm" onClick={destination(r.group)}>해당 화면</button></div>
    </div>)}
    <div className="ops-sub">
      <div><h2>서버 AI 요약 · {stats.configured?stats.model:'연결 안 됨'}</h2>
        <p>서버 시작 이후 최근 {stats.ai.length}건 / 최대 100건 · 하루 제한 설정 {stats.limit}건</p></div>
      <div><strong>{counted.length?'입력 '+total('input_tokens')+' · 출력 '+total('output_tokens')+' 토큰':'측정된 토큰 없음'}</strong>
        <p>사용량 제공 {counted.length}/{stats.ai.length}건 · PC 모델은 별도 집계</p></div>
    </div>
    {stats.ai.map((r,i)=><div key={i} className="ops-entry ops-line">
      <div><b className={r.result==='완료'?'':'ops-warn'}>{r.result}</b><small>{kst(r.at)} {r.status?' · HTTP '+r.status:''}</small>
        <p>{r.input_tokens!=null && r.output_tokens!=null?'입력 '+r.input_tokens+' · 출력 '+r.output_tokens+' 토큰':'사용량 미기록'}</p></div>
      <div className="ops-actions"><b>{ms(r.ms)}</b>
        {r.result!=='완료' && <button className="btn ghost sm" onClick={()=>openReview('attention')}>검수 목록</button>}
      </div>
    </div>)}
  </section>;
}
