import { useAudioPlayer } from 'expo-audio';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import {
  BackHandler,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';
import { RTCView } from 'react-native-webrtc';

import { BlackoutOverlay } from '@/components/BlackoutOverlay';
import { PinModal } from '@/components/PinModal';
import { useDoorbellState } from '@/hooks/useDoorbellState';
import { doorbellController } from '@/services/doorbellController';

const CHIME_SOUND = require('@/assets/sounds/chime.wav');

function BellGlyph({ color = '#050505' }: { color?: string }) {
  return (
    <Svg width={42} height={42} viewBox="0 0 24 24" fill="none">
      <Path
        d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9Z"
        stroke={color}
        strokeWidth={1.85}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M13.73 21a2 2 0 0 1-3.46 0"
        stroke={color}
        strokeWidth={1.85}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export default function DoorbellKioskScreen() {
  const router = useRouter();
  const state = useDoorbellState();
  const chimePlayer = useAudioPlayer(CHIME_SOUND);
  const [pinOpen, setPinOpen] = useState(false);
  const [clockLabel, setClockLabel] = useState(() =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  );
  const pulseProgress = useSharedValue(0);

  useFocusEffect(
    useCallback(() => {
      if (!state.initialized) return;

      const shouldLock = state.settings.kioskLockEnabled;
      doorbellController.setBackButtonBlocked(shouldLock && !pinOpen);
      if (shouldLock && (state.kioskTemporarilyUnlocked || !state.kioskStatus.kioskActive)) {
        void doorbellController.engageKioskMode(state.kioskTemporarilyUnlocked);
      }

      if (Platform.OS !== 'android') return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (!shouldLock) return false;
        if (pinOpen) {
          setPinOpen(false);
          doorbellController.scheduleIdleBlackout();
        }
        return true;
      });
      return () => {
        sub.remove();
      };
    }, [
      pinOpen,
      state.initialized,
      state.kioskStatus.kioskActive,
      state.kioskTemporarilyUnlocked,
      state.settings.kioskLockEnabled,
    ]),
  );

  useEffect(() => {
    doorbellController.setChimeCallback(() => {
      try {
        void chimePlayer.seekTo(0);
        chimePlayer.play();
      } catch {
        // Ignore audio playback errors if audio session busy
      }
    });
    return () => {
      doorbellController.setChimeCallback(null);
    };
  }, [chimePlayer]);

  useEffect(() => {
    const timer = setInterval(() => {
      setClockLabel(
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      );
    }, 15_000);
    return () => clearInterval(timer);
  }, []);

  const isActiveCallOrRing =
    state.status === 'ringing' ||
    state.status === 'live_connected' ||
    state.status === 'homeowner_speaking';

  useEffect(() => {
    if (!isActiveCallOrRing) {
      pulseProgress.value = 0;
      return;
    }
    pulseProgress.value = withRepeat(
      withSequence(
        withTiming(1, {
          duration: 950,
          easing: Easing.out(Easing.quad),
        }),
        withTiming(0, {
          duration: 950,
          easing: Easing.in(Easing.quad),
        }),
      ),
      -1,
      false,
    );
  }, [isActiveCallOrRing, pulseProgress]);

  const haloAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + pulseProgress.value * 0.13 }],
    opacity: 0.45 - pulseProgress.value * 0.33,
  }));

  const handleRingPress = () => {
    void doorbellController.pressDoorbell();
  };

  const handleWake = () => {
    void doorbellController.wakeScreen('tap');
  };

  const handleOpenAdmin = () => {
    doorbellController.cancelIdleBlackout();
    setPinOpen(true);
  };

  const statusMeta = (() => {
    switch (state.status) {
      case 'homeowner_speaking':
        return {
          badge: '● SPEAKING',
          badgeColor: '#D4FF00',
          headline: 'HOMEOWNER SPEAKING',
          subline: 'Speak clearly toward the doorbell',
          buttonLabel: 'LIVE AUDIO',
        };
      case 'live_connected':
        return {
          badge: '● LIVE VIEW',
          badgeColor: '#38F28B',
          headline: 'CONNECTED',
          subline: 'Homeowner can see & hear you',
          buttonLabel: 'LIVE',
        };
      case 'ringing':
        return {
          badge: '● RINGING',
          badgeColor: '#D4FF00',
          headline: 'CALLING HOMEOWNER',
          subline:
            state.cooldownRemainingSec > 0
              ? `Alert sent · ${state.cooldownRemainingSec}s`
              : 'Waiting for answer…',
          buttonLabel: 'RINGING',
        };
      default:
        return {
          badge: state.mqttConnected ? '● READY' : '○ OFFLINE',
          badgeColor: state.mqttConnected ? '#38F28B' : '#7E8490',
          headline: 'PRESS TO RING',
          subline: 'Tap below to notify the homeowner',
          buttonLabel: 'RING',
        };
    }
  })();

  const showLivePreview =
    Boolean(state.localStreamUrl) && isActiveCallOrRing;

  return (
    <SafeAreaView style={styles.root}>
      {/* Top minimal telemetry header — long-press left badge to open PIN Admin */}
      <View style={styles.topBar}>
        <Pressable
          onLongPress={handleOpenAdmin}
          delayLongPress={1800}
          hitSlop={14}
          style={styles.brandPill}>
          <Text style={styles.brandCode}>DONG</Text>
          <Text style={styles.brandDivider}>/</Text>
          <Text style={styles.doorName} numberOfLines={1}>
            {state.settings.doorbellName.toUpperCase()}
          </Text>
        </Pressable>

        <View style={styles.statusPill}>
          <Text style={[styles.statusPillText, { color: statusMeta.badgeColor }]}>
            {statusMeta.badge}
          </Text>
        </View>
      </View>

      {/* Center tactile doorbell unit */}
      <Pressable style={styles.stage} onPress={handleWake}>
        {/* Optional compact camera viewfinder only when actively ringing/connected */}
        <View style={styles.cameraStatusRow}>
          {showLivePreview && state.localStreamUrl ? (
            <View style={styles.miniPreviewWrap}>
              <RTCView
                streamURL={state.localStreamUrl}
                style={styles.miniPreview}
                objectFit="cover"
                mirror
              />
              <View style={styles.previewTag}>
                <Text style={styles.previewTagText}>
                  {state.isRecording ? '● REC' : 'CAM ON'}
                </Text>
              </View>
            </View>
          ) : (
            <View style={styles.standbyLensPill}>
              <View
                style={[
                  styles.lensDot,
                  { backgroundColor: state.cameraActive ? '#D4FF00' : '#434752' },
                ]}
              />
              <Text style={styles.standbyLensText}>
                {state.isRecording ? '[ RECORDING ]' : '[ SMART VIDEO DOORBELL ]'}
              </Text>
            </View>
          )}
        </View>

        {/* Big hardware ring button */}
        <View style={styles.buttonAssembly}>
          {isActiveCallOrRing && (
            <Animated.View
              pointerEvents="none"
              style={[styles.pulseHalo, haloAnimatedStyle]}
            />
          )}

          <View style={styles.outerBezel}>
            <Pressable
              onPress={handleRingPress}
              disabled={state.cooldownRemainingSec > 0 && state.status === 'ringing'}
              style={({ pressed }) => [
                styles.ringButton,
                isActiveCallOrRing && styles.ringButtonActive,
                pressed && styles.ringButtonPressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel="Ring doorbell">
              <BellGlyph
                color={isActiveCallOrRing ? '#050505' : '#050505'}
              />
              <Text style={styles.ringLabel}>{statusMeta.buttonLabel}</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.promptBlock}>
          <Text style={styles.headline}>{statusMeta.headline}</Text>
          <Text style={styles.subline}>{statusMeta.subline}</Text>
        </View>
      </Pressable>

      {/* Minimal footer telemetry */}
      <View style={styles.footer}>
        <Text style={styles.footerTag}>{clockLabel}</Text>
        <Text style={styles.footerHint}>HOLD [DONG] FOR ADMIN</Text>
      </View>

      <BlackoutOverlay
        visible={state.isBlackedOut && state.status === 'standby'}
        onWake={handleWake}
      />

      <PinModal
        visible={pinOpen}
        expectedPin={state.settings.adminPin}
        onCancel={() => {
          setPinOpen(false);
          doorbellController.scheduleIdleBlackout();
        }}
        onSuccess={() => {
          setPinOpen(false);
          router.push('/admin');
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#050505',
    paddingHorizontal: 22,
    paddingVertical: 14,
    justifyContent: 'space-between',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  brandPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#0E0F13',
    borderWidth: 1,
    borderColor: '#1E2027',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
    maxWidth: '64%',
  },
  brandCode: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1.8,
  },
  brandDivider: {
    color: '#3D414D',
    fontSize: 12,
  },
  doorName: {
    color: '#9BA1AE',
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 1,
  },
  statusPill: {
    backgroundColor: '#0E0F13',
    borderWidth: 1,
    borderColor: '#1E2027',
    borderRadius: 999,
    paddingHorizontal: 13,
    paddingVertical: 8,
  },
  statusPillText: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.1,
  },
  stage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 28,
  },
  cameraStatusRow: {
    minHeight: 112,
    alignItems: 'center',
    justifyContent: 'center',
  },
  standbyLensPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: '#0C0D10',
    borderWidth: 1,
    borderColor: '#1B1D24',
  },
  lensDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  standbyLensText: {
    color: '#7C828F',
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 1.4,
  },
  miniPreviewWrap: {
    width: 152,
    height: 110,
    borderRadius: 20,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#2B2E38',
    backgroundColor: '#0E0F13',
  },
  miniPreview: {
    width: '100%',
    height: '100%',
  },
  previewTag: {
    position: 'absolute',
    bottom: 6,
    left: 6,
    backgroundColor: 'rgba(5,5,5,0.8)',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderWidth: 1,
    borderColor: '#2B2E38',
  },
  previewTagText: {
    color: '#D4FF00',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  buttonAssembly: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 244,
    height: 244,
  },
  pulseHalo: {
    position: 'absolute',
    width: 244,
    height: 244,
    borderRadius: 122,
    borderWidth: 2,
    borderColor: '#D4FF00',
    backgroundColor: 'rgba(212,255,0,0.14)',
  },
  outerBezel: {
    width: 224,
    height: 224,
    borderRadius: 112,
    padding: 14,
    backgroundColor: '#0D0E12',
    borderWidth: 1,
    borderColor: '#23262F',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringButton: {
    width: '100%',
    height: '100%',
    borderRadius: 999,
    backgroundColor: '#F3F4F6',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  ringButtonActive: {
    backgroundColor: '#D4FF00',
  },
  ringButtonPressed: {
    transform: [{ scale: 0.965 }],
    backgroundColor: '#D4FF00',
  },
  ringLabel: {
    color: '#050505',
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: 2.2,
  },
  promptBlock: {
    alignItems: 'center',
    gap: 6,
  },
  headline: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: 1.2,
  },
  subline: {
    color: '#888E9B',
    fontSize: 14,
    textAlign: 'center',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#13151B',
  },
  footerTag: {
    color: '#737986',
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.8,
  },
  footerHint: {
    color: '#343844',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.1,
  },
});
