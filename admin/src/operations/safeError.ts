export function safeError(raw: string) {
  if (/429|rate.?limit/i.test(raw)) return '요청 한도에 도달했습니다. 수집 간격을 확인하세요.';
  if (/timeout|timed out|시간 초과/i.test(raw)) return '응답 시간 초과 · 소스 연결을 확인하세요.';
  if (/\b40[13]\b|blocked|접근 제한/i.test(raw)) return '원문 접근 제한 · 공개 출처 여부를 확인하세요.';
  if (/selector|parse|추출/i.test(raw)) return '글을 추출하지 못했습니다. 수집 규칙을 확인하세요.';
  return '실행 실패 · 수집 소스에서 주소와 설정을 확인하세요.';
}
