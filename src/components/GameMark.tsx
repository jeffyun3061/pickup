import { StyleSheet, View } from 'react-native';

import { AppText } from '@/src/components/AppText';
import { gameMark } from '@/src/domain/gameMark';
import { theme } from '@/src/theme/tokens';

type Props = { gameId: string; name: string; size?: number; banner?: boolean };

export function GameMark({ gameId, name, size = 52, banner }: Props) {
  const { accent, initial } = gameMark(gameId, name);
  const color = theme.color[accent];
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={[styles.base, banner && styles.banner]}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: color, opacity: 0.09 }]} />
      {banner ? <View style={[styles.line, { backgroundColor: color }]} /> : null}
      <View style={[styles.center, { width: size, height: size }]}>
        <View style={[styles.diamond, { borderColor: color }]} />
        <View style={[styles.frame, { borderColor: color }]} />
        <AppText allowFontScaling={false} style={{ fontFamily: theme.font.headline, color, fontSize: size * 0.39, lineHeight: size * 0.54 }}>
          {initial}
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  base: { ...StyleSheet.absoluteFill, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: theme.color.surfaceContainerLow },
  banner: { alignItems: 'flex-end', paddingRight: 20 },
  center: { alignItems: 'center', justifyContent: 'center' },
  line: { left: 16, right: 60, height: 1, position: 'absolute', bottom: 22, opacity: 0.4 },
  diamond: { position: 'absolute', width: '113%', height: '113%', borderWidth: 2, opacity: 0.18, transform: [{ rotate: '45deg' }] },
  frame: { position: 'absolute', width: '68%', height: '68%', borderWidth: 1, opacity: 0.65, borderRadius: theme.radius.md, transform: [{ rotate: '45deg' }] },
});
