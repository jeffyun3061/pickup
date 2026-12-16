import { createRequire } from 'node:module';
import { expect, it } from 'vitest';

it('Expo Router가 사용하는 쿼리 파서는 한국어와 잘못된 인코딩을 처리한다', () => {
  const fromRouter = createRequire(createRequire(import.meta.url).resolve('expo-router/package.json'));
  const query = fromRouter('query-string');
  expect(query.parse('title=%EA%B2%8C%EC%9E%84+%2B&amp=%26')).toMatchObject({
    title: '게임 +', amp: '&',
  });
  expect(() => query.parse('title=%E0%A4%A')).not.toThrow();
});
