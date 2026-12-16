/** 게임을 추가해도 고정 팔레트에서 같은 포인트 색과 이니셜을 고른다. */
export function gameMark(gameId: string, gameName: string) {
  const name = gameName.trim();
  const first = Array.from(name)[0] || 'P';
  let hash = 0;
  for (const char of gameId.trim() || name) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
  const accents = ['neonYellow', 'neonPurple', 'cyberOrange'] as const;
  return { initial: /[a-z]/.test(first) ? first.toUpperCase() : first, accent: accents[hash % accents.length] };
}
