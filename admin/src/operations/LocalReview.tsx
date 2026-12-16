import {useMemo, useState} from 'react';
import type {LiveData} from './OperationsPage';
import {fault, kst, ms, official, reason, stageName, type Report} from './report';
import {openItem, openReview, openSource} from './transfer';

type Read = Report['reviews'][number];
type Props = {report:Report;live:LiveData;ai:boolean;offline?:boolean};
const num = (n:number) => n.toLocaleString('ko-KR');
const stateOf = (r:Read) => !r.localRead?.success ? '검증 실패' :
  r.localRead.review==='flagged' ? '확인 필요' : '검수 대기';
const samePage = (a:string,b:string) => a.split('#')[0].replace(/\/$/,'') === b.split('#')[0].replace(/\/$/,'');
const matchText = (s:string,q:string)=>s.toLowerCase().includes(q.trim().toLowerCase());
const duration = (r:Read)=>r.localRead?.reused?'재사용':ms(r.localRead?.latencyMs);

function Snapshot({r}:{r:Read}) {
  return <div className="ops-paper">
    <div className="ops-line"><b>{r.region} · {reason(r.status)}</b>
      {official(r.url) && !r.conflict && <a href={r.url} target="_blank" rel="noreferrer noopener">공식 원문 ↗</a>}
    </div>
    <p>{r.method} · {r.publishedAt ? /T.*(Z|[+-]\d\d:?\d\d)$/.test(r.publishedAt) ? kst(r.publishedAt)+' 한국시간' : r.publishedAt : '날짜 정보 없음'} · {num(r.chars)}자</p>
    {r.conflict && <p className="ops-warn">게임이 일치하지 않습니다.</p>}
    {r.status==='version_only' && <p className="ops-warn">{r.region==='KR'?'한국 ':''}iOS 버전·공개일만 확인, Android 적용 및 게임 내 변경은 미확인</p>}
    {r.region!=='KR' && <p className="ops-warn">해외 자료입니다. 한국 서비스 적용 여부를 따로 확인하세요.</p>}
    {r.title && <strong>{r.title}</strong>}
    {r.body && <div className="ops-body" tabIndex={0}>{r.body}</div>}
  </div>;
}

function Inspect({report,live,slug,region,offline}:Omit<Props,'ai'>&{slug:string;region?:string}) {
  const name=report.names.get(slug);
  const matches=live.games.filter(g=>g.name.trim()===name?.trim());
  const game=matches.length===1 ? matches[0]:null;
  const rows=report.perGame.get(slug) ?? [];
  const [index,setIndex]=useState(-1);
  const chosen=rows[index] ?? rows.find(x=>x.localRead && (!region || region===x.region)) ??
    rows.find(x=>!x.conflict && (!region || region===x.region)) ?? rows[0];
  const lr=chosen?.localRead;
  const draft=lr?.draft;
  const related=game ? live.sources.filter(s=>s.game_id===game.id) : [];
  const existing=game && chosen?.status==='article' && official(chosen.url) ?
    live.contents.find(x=>x.game_id===game.id && samePage(x.official_url,chosen.url)):undefined;
  const eligible = chosen?.status==='article' && chosen.region==='KR' && !chosen.conflict &&
    lr?.success && lr.review==='pending_admin' && !lr.flags?.length && lr.scope?.coveredBodyChars===chosen.chars &&
    draft?.title.trim() && draft.points.length && draft.points.every(p=>p.trim()) && official(chosen.url);
  const [edit,setEdit]=useState<string>();
  function change(i:number) {setEdit(undefined);setIndex(i);}
  return <article className="ops-inspect">
    <div className="ops-line"><h2>{name}</h2>{lr && <span className="ops-tag">{stateOf(chosen)}</span>}</div>
    {rows.length>1 && <select aria-label="게임별 확인 자료" value={rows.indexOf(chosen)} onChange={e=>change(+e.target.value)}>
      {rows.map((r,i)=><option key={i} value={i}>{r.region} · {reason(r.status)} · {r.method}{r.localRead ? ' · AI 검수' : ''}</option>)}
    </select>}
    {region && chosen && region!==chosen.region && <p className="ops-warn">이 지역에서 읽은 글이 없어 다른 지역의 자료를 표시합니다.</p>}
    {lr && <>
      <p>읽은 범위 {lr.scope?.coveredBodyChars == null ? '미기록' : num(lr.scope.coveredBodyChars)+' / '+num(chosen.chars)+'자'}
        {' · '}{lr.reused?'이전 결과 재사용':'응답·검증 '+duration(chosen)}</p>
      {!lr.reused && <p>{lr.success && lr.inference==='responded' && lr.usage ?
        '입력 '+num(lr.usage.inputTokens)+' · 출력 '+num(lr.usage.outputTokens)+' 토큰':'토큰 미기록'}</p>}
      {!!lr.flags?.length && <p className="ops-warn">{lr.flags.map(reason).join(' · ')}</p>}
      {lr.error && <p className="ops-warn">{reason(lr.error)}</p>}
      {draft && <section className="ops-draft"><strong>{draft.title}</strong>
        <ul>{draft.points.map((s,i)=><li key={i}>{s}</li>)}</ul>
        {offline && <details><summary>개인 메모로 수정</summary>
          <textarea rows={6} aria-label="개인 수정안" value={edit ?? [draft.title,...draft.points].join('\n')}
            onChange={e=>setEdit(e.target.value)}/>
          <p>선택을 바꾸면 지워집니다. 필요한 내용은 복사해 두세요.</p></details>}
      </section>}
    </>}
    {chosen ? <Snapshot r={chosen}/> : <p>이 게임에서 읽은 본문이 없습니다.</p>}
    {game && live.linked ? <>
      <div className="ops-actions">
        {existing ? <button className="btn sm" onClick={()=>openItem(existing)}>기존 소식 수정</button> :
          eligible && draft && <button className="btn sm" onClick={()=>openReview('game:'+game.id,
            {gameId:game.id,title:draft.title,points:draft.points,url:chosen.url})}>초안 편집</button>}
        <button className="btn ghost sm" onClick={()=>openReview('game:'+game.id)}>게임 소식 관리</button>
        {related.map(s=><button className="btn ghost sm" key={s.id} onClick={()=>openSource(s.id)}>{s.name} 설정</button>)}
      </div>
      {!existing && <p>{eligible?'편집기에서 저장하기 전까지 서버에 전송되지 않습니다.':
        '전체를 읽고 경고가 없는 한국 공식 글만 초안으로 넘길 수 있습니다.'}</p>}
    </> : !offline && <p>{live.linked?'서버의 게임명과 하나로 일치하지 않아 직접 연결할 수 없습니다.':'서버 목록을 확인한 뒤 편집할 수 있습니다.'}</p>}
  </article>;
}

function Tokens({r}:{r:Report}) {
  return <div className="ops-sub">
    <div><h2>{r.model} · 검증 {ms(r.elapsed)}</h2>
      <p>신규 요청 {r.calls}건 · 재사용 {r.reused}건 · 확인 필요 {r.warnings}건</p></div>
    <div><strong>{r.covered?'입력 '+num(r.input)+' · 출력 '+num(r.output)+' 토큰':'토큰 미기록'}</strong>
      <p>신규 요청 {r.covered}/{r.calls}건 계측 · 재사용 제외</p></div>
  </div>;
}

export function LocalReview({report:r,live,ai,offline}:Props) {
  const [stage,setStage]=useState(0);
  const [scope,setScope]=useState('stage');
  const [mode,setMode]=useState('all');
  const [search,setSearch]=useState('');
  const [selected,setSelected]=useState('');
  const [limit,setLimit]=useState(35);
  const t=r.timings[stage];
  const net=t?.network;
  const problems=useMemo(()=>r.timings.map(s=>(r.attempts.get(s.stage)??[])
    .filter(a=>(!s.region || a.region===s.region) && fault(a.code)).length),[r]);
  const bySlug=useMemo(()=>{
    const map=new Map<string,string[]>();
    if(ai) return map;
    for(const [key,values] of r.attempts) for(const a of values) if(a.slug){
      const messages=map.get(a.slug)??[];
      messages.push([stageName(key),a.region,reason(a.code)].filter(Boolean).join(' · '));
      map.set(a.slug,messages);
    }
    return map;
  },[r,ai]);
  const entries=useMemo(()=>{
    if(ai) return r.reviews.map((row,i)=>({key:String(i),slug:row.slug,region:row.region,
      label:stateOf(row),detail:duration(row),alert:row.localRead?.review==='flagged'||!row.localRead?.success,
      reused:!!row.localRead?.reused,extra:[row.title,...(row.localRead?.flags??[]).map(reason)].join(' ')}));
    if(scope!=='stage') return Array.from(r.names.keys()).filter(slug=>
      scope==='catalog'||(scope==='missing'&&!r.bodyGames.has(slug)&&!r.dateGames.has(slug))||
      (scope==='dates'&&r.dateGames.has(slug))).map(slug=>({
        key:slug,slug,region:undefined,label:r.bodyGames.has(slug)?'본문 확인':r.dateGames.has(slug)?'날짜만':'근거 부족',
        detail:(bySlug.get(slug)?.length??0)+'회 확인',alert:!r.bodyGames.has(slug),reused:false,
        extra:bySlug.get(slug)?.join(' ')??''
      }));
    return (r.attempts.get(t?.stage)??[]).filter(a=>!t.region||a.region===t.region)
      .map((a,i)=>({key:String(i),slug:a.slug,region:a.region,label:reason(a.code),detail:kst(a.at),
        alert:fault(a.code),reused:false,extra:a.code})).sort((a,b)=>+b.alert-+a.alert);
  },[r,ai,t,scope,bySlug]);
  const visible=entries.filter(x=>(mode==='all'||(mode==='warn'&&x.alert)||(mode==='new'&&!x.reused)||(mode==='old'&&x.reused)) &&
    matchText([r.names.get(x.slug??''),x.label,x.region,x.extra].join(' '),search));
  const item=visible.find(x=>x.key===selected)??visible[0];
  function reset() {setSelected('');setLimit(35);}
  function change(i:number,group='stage'){setScope(group);setStage(i);setMode('all');setSearch('');reset();}
  return <>
    {ai ? <Tokens r={r}/> : t ? <>
      <div className="ops-line"><h2>{r.replay?'원수집 단계별 시간':'단계별 시간'}</h2>
        <small>오래 걸린 순 · 단계 선택 시 아래에 게임 표시</small></div>
      <div className="ops-stages">
        {r.timings.map((s,i)=><button key={i} aria-pressed={scope==='stage'&&i===stage} onClick={()=>change(i)}>
          <span>{stageName(s.stage)} {s.region}{!!problems[i] && <b className="ops-warn"> · 오류 {problems[i]}</b>}</span>
          <b>{ms(s.elapsedMs)}</b>
          <i style={{width:100*s.elapsedMs/(r.timings[0].elapsedMs||1)+'%'}}/>
        </button>)}
      </div>
      {scope==='stage' && <section className="ops-sub">
        <div><strong>{stageName(t.stage)} {t.region} · {reason(t.code)}</strong>
          <p>시도 {t.attempts} · 수집 결과 {t.rows} · 오류 {problems[stage]}건</p></div>
        <div><strong>{net?'HTTP '+net.requests+'회 · 전송 실패 '+net.failures+'회':'통신 상세 미기록'}</strong>
          {net && <p>최장 {ms(net.maxMs)} · 누적 {ms(net.totalMs)} · {Object.entries(net.statusCounts).map(([k,v])=>k+' 응답 '+v+'회').join(' · ')}</p>}</div>
      </section>}
      {scope==='stage' && net && <p>병렬 요청의 누적 시간은 단계보다 길 수 있습니다. 응답 중 끊기면 상태 코드와 전송 실패에 모두 잡힙니다.</p>}
    </> : <p>단계별 소요 시간이 기록되지 않은 파일입니다.</p>}
    {!ai && <div className="ops-actions" style={{marginTop:12}}>
      {t && <button className="btn ghost sm" aria-pressed={scope==='stage'} onClick={()=>change(stage)}>선택 단계</button>}
      <button className="btn ghost sm" aria-pressed={scope==='catalog'} onClick={()=>change(stage,'catalog')}>전체 게임 {r.names.size}</button>
      <button className="btn ghost sm" aria-pressed={scope==='dates'} onClick={()=>change(stage,'dates')}>날짜만 {r.dates}</button>
      <button className="btn ghost sm" aria-pressed={scope==='missing'} onClick={()=>change(stage,'missing')}>근거 부족 {r.missing}</button>
    </div>}
    <div className="ops-filter">
      <input type="search" aria-label="게임 또는 사유 검색" placeholder="게임명 · 지역 · 사유 검색" value={search}
        onChange={e=>{reset();setSearch(e.target.value);}}/>
      <select aria-label="검수 구분" value={mode} onChange={e=>{reset();setMode(e.target.value);}}>
        <option value="all">전체 {entries.length}건</option><option value="warn">{ai?'확인 필요·실패':scope==='stage'?'오류만':'본문 미확인'} {entries.filter(x=>x.alert).length}건</option>
        {ai && <><option value="new">재사용 제외</option><option value="old">재사용만</option></>}
      </select>
    </div>
    <div className="ops-detail">
      <div className="ops-list">
        {!visible.length && <p>조건에 맞는 항목이 없습니다.</p>}
        {visible.slice(0,limit).map(x=><button key={x.key} aria-pressed={x.key===item?.key} onClick={()=>setSelected(x.key)}>
          <strong>{r.names.get(x.slug??'')??'공통 처리'}</strong>
          <span className={x.alert?'ops-warn':''}>{x.region && x.region+' · '}{x.label} · {x.detail}</span>
        </button>)}
        {limit<visible.length && <button onClick={()=>setLimit(n=>n+35)}>더 보기 · 남은 {visible.length-limit}건</button>}
      </div>
      {item?.slug ? <div>
        {!ai && !!bySlug.get(item.slug)?.length && <details className="ops-history" open={scope==='missing'||scope==='dates'}>
          <summary>수집 경로와 결과 {bySlug.get(item.slug)?.length}건</summary>
          {bySlug.get(item.slug)?.map((s,i)=><p key={i}>{s}</p>)}
        </details>}
        <Inspect key={[stage,item.slug,item.key].join('-')} report={r} slug={item.slug} region={item.region} live={live} offline={offline}/>
      </div> :
        item && <p>{item.label} · 개별 게임을 특정할 수 없는 단계입니다.</p>}
    </div>
  </>;
}
