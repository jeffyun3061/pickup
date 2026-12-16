import { useSyncExternalStore } from 'react';

const resources = new Map([
  ['contents', '소식'], ['games', '게임'], ['inquiries', '문의'], ['ingest-sources', '수집 소스'],
  ['ingest-runs', '수집 이력'], ['push', '알림'], ['stats', '이용 현황'],
  ['operations', '서버 통신 통계'], ['audit-logs', '작업 이력'], ['uploads', '이미지 등록'],
]);

type RequestSample = {
  at: number; resource: string; method: string; label: string; ms: number; status: number;
  result: '완료' | '응답 오류' | '연결 실패' | '시간 초과' | '취소' | '형식 오류';
};

let records: RequestSample[] = [];
let generation = 0;
const listeners = new Set<() => void>();
const read = () => records;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useTraffic() {
  return useSyncExternalStore(subscribe, read);
}

export function clearTraffic() {
  generation++;
  records = [];
  listeners.forEach(listener => listener());
}

// Only fixed route labels, never identifiers, query strings, bodies, headers or raw errors.
export function track(path: string, method = 'GET') {
  const key = path.split('?')[0].split('/')[4];
  const name = resources.get(key);
  const start = performance.now();
  const session = generation;
  return (status: number, result: RequestSample['result']) => {
    if (!name || session !== generation) return;
    const label = key === 'contents' && path.endsWith('/summarize') ? 'AI 재요약' : name;
    const verb = /^(GET|PUT|POST|PATCH|DELETE)$/.test(method) ? method : '기타';
    records = [{ at: Date.now(), resource: key, label, method: verb, status, result,
      ms: Math.round(performance.now() - start) }, ...records.slice(0, 99)];
    listeners.forEach(listener => listener());
  };
}
