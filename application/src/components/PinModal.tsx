import React, { useState } from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

interface PinModalProps {
  visible: boolean;
  expectedPin: string;
  onSuccess: () => void;
  onCancel: () => void;
}

const KEYPAD = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['CLR', '0', 'DEL'],
];

export function PinModal({
  visible,
  expectedPin,
  onSuccess,
  onCancel,
}: PinModalProps) {
  const [entered, setEntered] = useState('');
  const [error, setError] = useState(false);

  const handleKey = (key: string) => {
    setError(false);
    if (key === 'CLR') {
      setEntered('');
      return;
    }
    if (key === 'DEL') {
      setEntered((prev) => prev.slice(0, -1));
      return;
    }

    const next = entered + key;
    if (next.length >= expectedPin.length) {
      if (next === expectedPin) {
        setEntered('');
        setError(false);
        onSuccess();
      } else {
        setError(true);
        setEntered('');
      }
      return;
    }
    setEntered(next);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onCancel}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.tag}>[ HOMEOWNER ACCESS ]</Text>
          <Text style={styles.title}>Enter Admin PIN</Text>
          <Text style={styles.subtitle}>
            {error ? 'Incorrect PIN. Try again.' : 'Default PIN is 1234 until changed'}
          </Text>

          <View style={styles.dotsRow}>
            {Array.from({ length: Math.max(4, expectedPin.length) }).map((_, i) => (
              <View
                key={i}
                style={[
                  styles.dot,
                  i < entered.length && styles.dotFilled,
                  error && styles.dotError,
                ]}
              />
            ))}
          </View>

          <View style={styles.keypad}>
            {KEYPAD.map((row, rowIdx) => (
              <View key={rowIdx} style={styles.keyRow}>
                {row.map((key) => (
                  <Pressable
                    key={key}
                    onPress={() => handleKey(key)}
                    style={({ pressed }) => [
                      styles.keyBtn,
                      pressed && styles.keyBtnPressed,
                    ]}>
                    <Text
                      style={[
                        styles.keyText,
                        (key === 'CLR' || key === 'DEL') && styles.keyTextMuted,
                      ]}>
                      {key}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ))}
          </View>

          <Pressable
            onPress={() => {
              setEntered('');
              setError(false);
              onCancel();
            }}
            style={styles.cancelBtn}>
            <Text style={styles.cancelText}>Return to Doorbell</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.88)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: '#0E0F12',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#23252C',
    padding: 24,
    alignItems: 'center',
  },
  tag: {
    color: '#D4FF00',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    marginBottom: 8,
  },
  title: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '700',
  },
  subtitle: {
    color: '#8D929E',
    fontSize: 12,
    marginTop: 4,
    marginBottom: 18,
  },
  dotsRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 22,
  },
  dot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#3A3D46',
    backgroundColor: 'transparent',
  },
  dotFilled: {
    backgroundColor: '#D4FF00',
    borderColor: '#D4FF00',
  },
  dotError: {
    borderColor: '#FF4D4D',
    backgroundColor: '#FF4D4D',
  },
  keypad: {
    width: '100%',
    gap: 10,
  },
  keyRow: {
    flexDirection: 'row',
    gap: 10,
  },
  keyBtn: {
    flex: 1,
    height: 54,
    borderRadius: 14,
    backgroundColor: '#16181D',
    borderWidth: 1,
    borderColor: '#242730',
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyBtnPressed: {
    backgroundColor: '#22252D',
  },
  keyText: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '600',
  },
  keyTextMuted: {
    fontSize: 12,
    color: '#9BA1AE',
    letterSpacing: 0.8,
  },
  cancelBtn: {
    marginTop: 18,
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#272A33',
  },
  cancelText: {
    color: '#B6BBC6',
    fontSize: 13,
    fontWeight: '500',
  },
});
