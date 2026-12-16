import type { Content } from '../api';
import { navigate } from '../router';
import { currentReport, ms } from './report';
import { openItem, needsAttention } from './transfer';
import { useTraffic } from './traffic';

export function MonitorStrip({contents, active}: {contents: Content[]; active?: number}) {
  const report = currentReport();
  const traffic = useTraffic();
  const slow = traffic.reduce((v, t) => Math.max(v, t.ms), 0);
  const issue = contents.find(row => row.status === 'draft' && needsAttention(row))
    ?? contents.find(row => row.status === 'draft') ?? contents.find(needsAttention);
  return <section className="ops ops-strip" aria-label="검수 바로가기">
    <div><strong>처리 기록</strong> <span className="ops-tag">관리자 전용</span>
      <p>{report ? 'PC 기록 ' + report.names.size + '개 게임 · AI 확인 필요 ' + report.warnings + '건' :
        active === 0 ? '서버 자동 수집은 꺼져 있습니다. PC 수집 기록을 열어 확인하세요.' : 'PC 수집 파일과 서버 이력을 구분해서 확인하세요.'}
        {traffic.length > 0 && ' · 통신 최장 ' + ms(slow)}</p>
    </div>
    <div className="ops-actions">
      <button type="button" className="btn ghost sm" onClick={() => navigate('operations')}>수집 · AI · 통신</button>
      {issue && <button type="button" className="btn sm" onClick={() => openItem(issue)}>검수 시작</button>}
    </div>
  </section>;
}
