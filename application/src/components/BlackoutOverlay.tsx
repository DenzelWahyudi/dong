import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

interface BlackoutOverlayProps {
  visible: boolean;
  onWake: () => void;
}

export function BlackoutOverlay({ visible, onWake }: BlackoutOverlayProps) {
  if (!visible) return null;

  return (
    <View style={styles.container}>
      <Pressable
        style={styles.touchSurface}
        onPress={onWake}
        accessibilityLabel="Wake doorbell screen"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#000000',
    zIndex: 50,
  },
  touchSurface: {
    flex: 1,
    backgroundColor: '#000000',
  },
});
