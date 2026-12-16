import {useState} from 'react';
import type {Content,Game,IngestSource,PushStats,UserStats} from '../api';
import {appCoverage,timingWarning} from './readiness';
import {parseUtc} from '../api';
import {currentReport,kst,stageName,ms} from './report';
import {openItem,openSource,openReview} from './transfer';
import {navigate} from '../router';
import './piki.css';

type Props = {catalog?:Game[]; sourcesKnown:boolean; push:PushStats|null; users:UserStats|null; sources:IngestSource[]; posts:Content[]; ready:boolean; partial:boolean};
type Topic = 'check'|'push'|'source'|'pc'|'review'|'guide'|'coverage'|'unknown';
const prompts:[Topic,string][]=[['check','지금 점검'],['coverage','앱에 소식 없는 게임'],['push','왜 알림이 안 와?'],['source','반복 장애'],['review','검수 순서'],['pc','PC 수집·AI'],['guide','화면 도움말']];
const topicFor=(q:string):Topic=>{
  if(/출시|노출|커버리지|소식.{0,6}(없|안\s*보)|앱.{0,10}(게임|몇|소식)|몇.{0,6}게임.{0,8}(공개|발행)/.test(q))return 'coverage';
  if(/푸시|알림|발송|기기|fcm|expo/i.test(q))return 'push';
  if(/병목|지연|속도|장애|실패|출처|통신|오류|느려|서버|반복/.test(q))return 'source';
  if(/요약|검수|공개|발행|초안|소식/.test(q))return 'review';
  if(/ai|토큰|qwen|pc|수집|판독|몇\s*개|일정/i.test(q))return 'pc';
  if(/도움|공유|코드|화면|수정|재시도/.test(q))return 'guide';
  if(/점검|오늘|상태|지금|현황/.test(q))return 'check';
  return 'unknown';
};
export function PikiDesk({push,users,sources,posts,ready,partial,catalog,sourcesKnown}:Props){
  const [expanded,expand]=useState(false);
  const coverage=catalog?appCoverage(catalog,posts,sources):undefined;
  const [open,show]=useState(false);
  const [topic,select]=useState<Topic>('check');
  const [text,type]=useState('');
  const [target,game]=useState('');
  const rep=currentReport();
  const attempts=sources.filter(s=>s.enabled&&s.consecutive_failures>=2)
    .sort((a,b)=>b.consecutive_failures-a.consecutive_failures);
  const due=push&&push.scheduled!=null?Math.max(push.pending-push.scheduled,0):null;
  const registered=users?.news_with_expo_token;
  const failed=push?Math.max(0,push.failed-(push.excluded??0)):null;
  const issue=posts.filter(c=>c.status==='published'&&c.link_broken);
  const review=posts.filter(c=>c.status==='draft'||c.status==='reviewed');
  const late=review.filter(c=>timingWarning(c));
  const warning=[attempts.length?'반복 실패 '+attempts.length+'곳':'',issue.length?'깨진 링크 '+issue.length+'건':'',
    late.length?'일정 재확인 '+late.length+'건':'',
    push?.provider_enabled===false?'푸시 발송 꺼짐':'',push?.scheduler_enabled===false?'예약 처리 꺼짐':'',
    registered===0?'소식 알림을 받을 등록 기기가 없어요.':'',failed?'발송 실패 '+failed+'건':''].filter(Boolean);
  const title=!ready?'운영 상태를 확인하고 있어요.':warning.length?warning.join(' · '):partial?'일부 항목을 확인하지 못했어요.':'점검한 항목에 긴급한 문제가 없어요.';
  const next=sources.filter(s=>s.enabled&&s.next_run_at&&Number.isFinite(parseUtc(s.next_run_at).getTime()))
    .sort((a,b)=>parseUtc(a.next_run_at!).getTime()-parseUtc(b.next_run_at!).getTime())[0];
  const sourceLink=(s:IngestSource)=><button key={s.id} type="button" onClick={()=>openSource(s.id)}>{s.game_name} · {s.name} · 연속 {s.consecutive_failures}회 실패 ↗</button>;
  const time=rep?.timings[0];
  const games=target?posts.filter(x=>x.game_name?.toLowerCase().includes(target.toLowerCase())).slice(0,5):[];
  function choose(value:Topic){select(value);expand(false);game('');type('');show(true)}
  return <section className="desk-piki" aria-label="피키 운영 도우미">
    <button type="button" className="desk-piki-intro" aria-expanded={open} aria-controls="desk-answer"
      onClick={()=>show(!open)}>
      <img src="/admin/piki.png" alt="" width="82" height="76" decoding="async"/>
      <span><b>피키 운영 도우미</b><strong>{title}</strong></span><span>{open?'접기 ▴':'질문하기 ▾'}</span>
    </button>
    {attempts.length>0&&<div className="desk-piki-fault" role="status">{attempts.slice(0,3).map(sourceLink)}</div>}
    <div id="desk-answer" hidden={!open}>
      <div className="desk-actions">{prompts.map(([key,name])=><button type="button" key={key} aria-pressed={topic===key} onClick={()=>choose(key)}>{name}</button>)}</div>
      <div className="desk-response" aria-live="polite">
        {partial&&<p>불러오지 못한 자료가 있어요. 새로고침한 뒤 다시 확인하세요.</p>}
        {topic==='check'&&<>
          {coverage?<><p>앱 공개 게임 {coverage.total}개 중 소식이 있는 게임 {coverage.covered}개 · 최근 7일 발행 {coverage.recent}개 게임</p>
            <p>발행된 소식 {posts.filter(x=>x.status==='published').length}건 · 검수와 발행 대기 {review.length}건 · 시간 도래 알림 {due??'미확인'}{due!=null?'건':''}</p>
            {late.length>0&&<button onClick={()=>choose('review')}>일정 다시 확인할 소식 {late.length}건</button>}
          </>:<p>게임과 소식을 모두 불러와야 공개 범위를 확인할 수 있어요.</p>}
          <p>등록 기기와 반복 장애를 먼저 확인한 다음 깨진 원문과 일정을 대조하세요.</p>
          <button onClick={()=>choose('push')}>알림 준비 확인</button><button onClick={()=>choose('source')}>출처 확인</button>
        </>}
        {topic==='coverage'&&(coverage?<div className="desk-coverage">
          <p><strong>앱 공개 게임 {coverage.total}개 중 소식이 있는 게임 {coverage.covered}개</strong> · 최근 7일 발행 {coverage.recent}개 게임</p>
          <p>공개 소식이 없는 게임 {coverage.gaps.length}개. 앱 발행 기록 기준이며 PC 수집 성공 여부는 별도입니다.</p>
          {coverage.gaps.length>0&&<p>검수 대기, 반복 실패, 관심 등록 순입니다. 게임을 누르면 해당 게임의 검수 목록이 열립니다.</p>}
          <div className="desk-gap-list">{coverage.gaps.slice(0,expanded?undefined:6).map(row=>
            <button type="button" key={row.game.id} onClick={()=>openReview('game:'+row.game.id)}>
              <strong>{row.game.name} ↗</strong>
              <span>{row.waiting?'검수·발행 대기 '+row.waiting+'건':'대기 없음'} · {!sourcesKnown?'서버 출처 미확인':row.failing?'반복 실패 '+row.failing+'곳':row.active?'서버 출처 '+row.active+'곳':'서버 자동 수집 꺼짐 또는 미등록'}</span>
            </button>)}</div>
          {coverage.gaps.length>6&&<button type="button" onClick={()=>expand(!expanded)} aria-expanded={expanded}>{expanded?'접기':'나머지 '+(coverage.gaps.length-6)+'개 게임 보기'}</button>}
          <button onClick={()=>choose('pc')}>PC 본문 수집 확인</button>
          <button onClick={()=>navigate('ingest')}>서버 출처 관리</button>
        </div>:<p>게임과 소식을 모두 불러와야 공개 범위를 확인할 수 있어요.</p>)}
        {topic==='push'&&(users&&push?<>
          <p>수신 설정 {users.notify_selected_game_news}대 · 게임 선택 {users.news_with_selection??'—'}대 · 소식 수신 준비 {registered??'—'}대</p>
          <p>{registered===0?'선택한 게임의 알림을 받을 기기 등록이 없어요. Android 앱에서 게임을 선택한 뒤 설정에서 알림 권한을 확인하세요. 앱에 Firebase 설정이 빠진 경우 해당 설정과 기존 서명이 포함된 업데이트 설치가 필요합니다.':'게임별 구독 여부와 기기 권한을 확인하세요. Expo 접수 후 실제 수신은 기기에서 확인해야 합니다.'}</p>
          <p>발송 대기 {due??'—'} · 예약 {push.scheduled??'—'} · {push.provider_enabled?'Expo 접수':'처리 완료'} {push.sent} · 실패 {failed} · 발송 제외 {push.excluded??'—'}</p>
          {push.provider_enabled===false&&<p>발송이 꺼져 있습니다. 발송을 다시 켜기 전에 대기 중인 소식과 종료 시각을 검수하세요.</p>}
          <button onClick={()=>navigate('operations')}>통신 상태 확인</button>
        </>:<p>기기 설정과 발송 통계를 모두 읽은 뒤 안내할 수 있습니다.</p>)}
        {topic==='source'&&!sourcesKnown&&<p>출처를 불러오지 못했습니다. 마지막 성공과 반복 실패 횟수는 미확인입니다.</p>}
        {topic==='source'&&sourcesKnown&&<>
          <p>서버 자동 수집 {sources.filter(s=>s.enabled).length}곳 중 2회 이상 연속 실패 {attempts.length}곳. {next?'다음 예약 '+kst(parseUtc(next.next_run_at!).getTime())+' 한국시간.':'다음 예약 기록이 없습니다.'}</p>
          {attempts.length>3&&attempts.slice(3,10).map(sourceLink)}
          <p>실패한 출처에서 최근 오류와 마지막 성공을 확인하세요. 접근 제한이 있으면 자동 재시도를 멈추세요.</p>
          <button onClick={()=>navigate('ingest')}>출처와 실행 기록</button><button onClick={()=>navigate('operations')}>통신과 소요 시간</button>
        </>}
        {topic==='review'&&!coverage&&<p>게임과 소식을 모두 불러와야 검수 항목을 확인할 수 있어요.</p>}
        {topic==='review'&&coverage&&<>
          <p>원문 연결이 끊긴 공개 소식 {issue.length}건, 검수와 발행 대기 {review.length}건. 지역, 날짜, 판본이 일치하는지 확인하세요.</p>
          {late.slice(0,4).map(x=><div key={x.id}><button onClick={()=>openItem(x)}>{x.game_name} · {x.title} ↗</button>{timingWarning(x)}</div>)}
          {[...issue,...review.filter(x=>!timingWarning(x))].slice(0,4).map(x=><button key={x.id} onClick={()=>openItem(x)}>{x.game_name} · {x.title}</button>)}
          <button onClick={()=>openReview('blocked')}>제외 사유 확인</button>
        </>}
        {topic==='pc'&&<>
          {rep?<><p>{rep.replay?'재검증':'수집'} {kst(rep.asOf)} · {rep.names.size}개 중 본문 {rep.bodies}개 · 날짜만 {rep.dates}개 · 미확인 {rep.missing}개</p>
          <p>{time?'가장 오래 걸린 단계 '+stageName(time.stage)+' '+ms(time.elapsedMs)+' · ':''}모델 요청 {rep.calls}회 · 재사용 {rep.reused}건 · 대조 필요 {rep.warnings}건</p></>:<p>이 탭에는 PC 수집 기록이 없습니다. 처리 기록에서 pickup-review.json을 선택하면 피키가 이 브라우저 안에서만 읽습니다.</p>}
          <p>PC 수집 계획은 한국 시간 08·12·16·20시입니다. 서버 자동 수집과 실행 여부를 따로 확인하세요.</p>
          <button onClick={()=>navigate('operations')}>PC 기록과 판독 근거</button>
        </>}
        {topic==='guide'&&<>
          <p>대시보드에서는 로그인한 운영자가 보고 있는 집계만 대조합니다. 채팅 입력은 서버로 보내지 않습니다.</p>
          <p>운영 PC에서 Piki.cmd를 열면 두 회차 연속 실패한 게임, 개별 재시도, 화면 한 장 분석, 코드 변경안과 테스트 결과를 확인할 수 있어요. 적용은 PC에서 각각 승인하세요.</p>
        </>}
        {topic==='unknown'&&(games.length?games.map(x=><button key={x.id} onClick={()=>openItem(x)}>{x.game_name} · {x.title}</button>):<p>게임 이름을 짧게 쓰거나 알림, 반복 장애, 검수, 수집 현황을 골라 주세요.</p>)}
      </div>
      <form onSubmit={e=>{e.preventDefault();const q=text.trim();if(q){const t=topicFor(q);choose(t);if(t==='unknown')game(q)}}}>
        <input maxLength={100} value={text} autoComplete="off" spellCheck={false} onChange={e=>type(e.target.value)} aria-label="피키에게 운영 질문" placeholder="게임 이름이나 운영 상황을 입력하세요"/>
        <button type="submit" className="btn sm" disabled={!text.trim()}>확인</button>
      </form>
    </div>
  </section>;
}
