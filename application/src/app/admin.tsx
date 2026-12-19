import { useAudioPlayer } from 'expo-audio';
import { Image } from 'expo-image';
import { useFocusEffect, useRouter } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  BackHandler,
  Keyboard,
  type KeyboardEvent,
  type LayoutChangeEvent,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  type TextInputProps,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { QrCodeSvg } from '@/components/QrCodeSvg';
import { useDoorbellState } from '@/hooks/useDoorbellState';
import { generateRandomHex } from '@/services/crypto';
import { doorbellController } from '@/services/doorbellController';
import { sendDoorbellNtfyAlert } from '@/services/ntfy';
import {
  DEFAULT_MAX_STORAGE_MB,
  RING_COOLDOWN_OPTIONS_SEC,
  STORAGE_LIMIT_OPTIONS_MB,
  getClipMp4File,
  getClipThumbnailFile,
  normalizeRingCooldownSec,
} from '@/services/storage';
import type {
  ClipMetadata,
  DoorbellSettings,
  RecordingTrigger,
} from '@/types/doorbell';

type AdminTab = 'overview' | 'settings' | 'clips';
type ClipFilter = 'all' | RecordingTrigger;

const CHIME_SOUND = require('@/assets/sounds/chime.wav');

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function formatStorageLimit(maxStorageMb: number): string {
  if (maxStorageMb >= 1024) {
    const gb = maxStorageMb / 1024;
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  }
  return `${maxStorageMb} MB`;
}

function ClipPlayerModal({
  clip,
  onClose,
}: {
  clip: ClipMetadata | null;
  onClose: () => void;
}) {
  const videoUri = clip ? getClipMp4File(clip.filename).uri : '';
  const player = useVideoPlayer(videoUri, (instance) => {
    if (videoUri) {
      instance.play();
    }
  });

  return (
    <Modal visible={Boolean(clip)} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={styles.modalCard}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTag}>
              [ {clip?.trigger.toUpperCase()} CLIP ]
            </Text>
            <Pressable onPress={onClose} style={styles.pillBtn}>
              <Text style={styles.pillBtnText}>Close</Text>
            </Pressable>
          </View>
          {clip && (
            <>
              <VideoView
                player={player}
                style={styles.videoPlayer}
                nativeControls
                contentFit="contain"
              />
              <Text style={styles.modalMeta}>
                {new Date(clip.createdAt).toLocaleString()} ·{' '}
                {formatDuration(clip.durationMs)} · {formatBytes(clip.sizeBytes)}
              </Text>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

function SettingsTextInput({ style, ...props }: TextInputProps) {
  return (
    <TextInput
      placeholderTextColor="#575D6B"
      style={[styles.input, style]}
      {...props}
    />
  );
}

export default function AdminConsoleScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const state = useDoorbellState();
  const chimePlayer = useAudioPlayer(CHIME_SOUND);

  const [tab, setTab] = useState<AdminTab>('overview');
  const [clipFilter, setClipFilter] = useState<ClipFilter>('all');
  const [activeClip, setActiveClip] = useState<ClipMetadata | null>(null);
  const [overrides, setOverrides] = useState<Partial<DoorbellSettings>>({});
  const [saving, setSaving] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [keyboardInset, setKeyboardInset] = useState(0);

  const scrollViewRef = useRef<ScrollViewInstance>(null);
  const scrollOffsetYRef = useRef(0);
  const outerBaselineHeightRef = useRef(0);
  const outerCurrentHeightRef = useRef(0);
  const rawKeyboardHeightRef = useRef(0);
  const keyboardVisibleRef = useRef(false);
  const pendingScrollRef = useRef(false);
  const fallbackScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const insetsBottomRef = useRef(insets.bottom);

  useEffect(() => {
    insetsBottomRef.current = insets.bottom;
  }, [insets.bottom]);

  const computeKeyboardInset = useCallback((rawKeyboardHeight: number) => {
    // In Android edge-to-edge / fullscreen mode, adjustResize does not shrink
    // the root view, whereas legacy non-edge-to-edge devices may resize it.
    const osResizedBy =
      Platform.OS === 'android' &&
      outerBaselineHeightRef.current > 0 &&
      outerCurrentHeightRef.current > 0
        ? Math.max(0, outerBaselineHeightRef.current - outerCurrentHeightRef.current)
        : 0;

    return Platform.OS === 'ios'
      ? Math.max(0, rawKeyboardHeight - insetsBottomRef.current)
      : Math.max(0, rawKeyboardHeight - osResizedBy);
  }, []);

  const clearFallbackScrollTimer = useCallback(() => {
    if (fallbackScrollTimerRef.current) {
      clearTimeout(fallbackScrollTimerRef.current);
      fallbackScrollTimerRef.current = null;
    }
  }, []);

  const scrollFocusedInputIntoView = useCallback(() => {
    const scrollView = scrollViewRef.current;
    const focusedInput = TextInput.State.currentlyFocusedInput();
    if (!scrollView || !focusedInput) return;

    scrollView.measureInWindow((_sx, scrollTop, _sw, scrollHeight) => {
      if (scrollHeight <= 0) return;
      focusedInput.measureInWindow((_ix, inputTop, _iw, inputHeight) => {
        if (inputHeight <= 0) return;

        const bottomMargin = scrollHeight > 80 ? 24 : 8;
        const topMargin = scrollHeight > 80 ? 16 : 4;
        const visibleBottom = scrollTop + scrollHeight - bottomMargin;
        const visibleTop = scrollTop + topMargin;
        const inputBottom = inputTop + inputHeight;

        if (inputBottom > visibleBottom) {
          scrollView.scrollTo({
            y: Math.max(0, scrollOffsetYRef.current + (inputBottom - visibleBottom)),
            animated: true,
          });
        } else if (inputTop < visibleTop) {
          scrollView.scrollTo({
            y: Math.max(0, scrollOffsetYRef.current - (visibleTop - inputTop)),
            animated: true,
          });
        }
      });
    });
  }, []);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const onKeyboardShow = (event: KeyboardEvent) => {
      keyboardVisibleRef.current = true;
      rawKeyboardHeightRef.current = event.endCoordinates.height;
      setKeyboardInset(computeKeyboardInset(event.endCoordinates.height));

      if (TextInput.State.currentlyFocusedInput()) {
        pendingScrollRef.current = true;
        clearFallbackScrollTimer();
        // Fallback in case the ScrollView height did not change (e.g., already shrunk).
        fallbackScrollTimerRef.current = setTimeout(() => {
          fallbackScrollTimerRef.current = null;
          if (pendingScrollRef.current) {
            pendingScrollRef.current = false;
            scrollFocusedInputIntoView();
          }
        }, 100);
      }
    };

    const onKeyboardHide = () => {
      keyboardVisibleRef.current = false;
      rawKeyboardHeightRef.current = 0;
      pendingScrollRef.current = false;
      clearFallbackScrollTimer();
      setKeyboardInset(0);
      if (outerCurrentHeightRef.current > 0) {
        outerBaselineHeightRef.current = outerCurrentHeightRef.current;
      }
    };

    const showSub = Keyboard.addListener(showEvent, onKeyboardShow);
    const hideSub = Keyboard.addListener(hideEvent, onKeyboardHide);

    return () => {
      showSub.remove();
      hideSub.remove();
      clearFallbackScrollTimer();
    };
  }, [clearFallbackScrollTimer, computeKeyboardInset, scrollFocusedInputIntoView]);

  const handleOuterLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const height = event.nativeEvent.layout.height;
      outerCurrentHeightRef.current = height;
      if (!keyboardVisibleRef.current) {
        outerBaselineHeightRef.current = height;
      } else if (Platform.OS === 'android') {
        setKeyboardInset(computeKeyboardInset(rawKeyboardHeightRef.current));
      }
    },
    [computeKeyboardInset],
  );

  const handleScrollLayout = useCallback(() => {
    if (!pendingScrollRef.current || !keyboardVisibleRef.current) return;
    pendingScrollRef.current = false;
    clearFallbackScrollTimer();
    requestAnimationFrame(() => {
      scrollFocusedInputIntoView();
    });
  }, [clearFallbackScrollTimer, scrollFocusedInputIntoView]);

  const handleInputFocus = useCallback(() => {
    pendingScrollRef.current = true;
    if (keyboardVisibleRef.current) {
      requestAnimationFrame(() => {
        if (pendingScrollRef.current) {
          pendingScrollRef.current = false;
          clearFallbackScrollTimer();
          scrollFocusedInputIntoView();
        }
      });
    }
  }, [clearFallbackScrollTimer, scrollFocusedInputIntoView]);

  const draft = useMemo<DoorbellSettings>(
    () => ({ ...state.settings, ...overrides }),
    [state.settings, overrides],
  );

  const setDraft = (
    updater:
      | Partial<DoorbellSettings>
      | ((prev: DoorbellSettings) => DoorbellSettings),
  ) => {
    if (typeof updater === 'function') {
      setOverrides((prevOverrides) => {
        const current = { ...state.settings, ...prevOverrides };
        return updater(current);
      });
    } else {
      setOverrides((prev) => ({ ...prev, ...updater }));
    }
  };

  useEffect(() => {
    doorbellController.setIdleBlackoutSuppressed(true);
    void doorbellController.refreshClips();
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        doorbellController.refreshKioskStatus();
      }
    });
    return () => {
      sub.remove();
      doorbellController.setIdleBlackoutSuppressed(false);
    };
  }, []);

  const handleBackToDoorbell = useCallback(() => {
    Keyboard.dismiss();
    doorbellController.scheduleIdleBlackout();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  }, [router]);

  useFocusEffect(
    useCallback(() => {
      doorbellController.setBackButtonBlocked(false);
      doorbellController.refreshKioskStatus();

      if (Platform.OS !== 'android') return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (activeClip) {
          setActiveClip(null);
          return true;
        }
        handleBackToDoorbell();
        return true;
      });
      return () => {
        sub.remove();
      };
    }, [activeClip, handleBackToDoorbell]),
  );

  const pairingUrl = useMemo(() => {
    const base = draft.websiteUrl.trim().replace(/\/$/, '') || 'https://dong-doorbell.vercel.app';
    const params = new URLSearchParams({
      d: draft.doorbellId,
      k: draft.pairingSecret,
      b: draft.brokerUrl,
      name: draft.doorbellName,
    });
    return `${base}/?${params.toString()}`;
  }, [draft.brokerUrl, draft.doorbellId, draft.doorbellName, draft.pairingSecret, draft.websiteUrl]);

  const filteredClips = useMemo(() => {
    if (clipFilter === 'all') return state.clips;
    return state.clips.filter((c) => c.trigger === clipFilter);
  }, [clipFilter, state.clips]);

  const handleSaveSettings = async () => {
    setSaving(true);
    setStatusBanner(null);
    try {
      await doorbellController.updateSettings({
        ...draft,
        ringCooldownSec: normalizeRingCooldownSec(draft.ringCooldownSec),
        ringRecordDurationSec: Math.max(10, Number(draft.ringRecordDurationSec) || 45),
        motionClipDurationSec: Math.max(10, Number(draft.motionClipDurationSec) || 20),
        maxStorageMb: Math.max(128, Number(draft.maxStorageMb) || DEFAULT_MAX_STORAGE_MB),
        idleTimeoutSec: Math.max(8, Number(draft.idleTimeoutSec) || 20),
      });
      setOverrides({});
      setStatusBanner('Settings saved and synced.');
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleTestNtfy = async () => {
    const res = await sendDoorbellNtfyAlert(draft, Date.now());
    setStatusBanner(res.ok ? 'Test ntfy alert sent.' : `ntfy failed: ${res.error}`);
  };

  const handleTestChime = () => {
    try {
      void chimePlayer.seekTo(0);
      chimePlayer.play();
      setStatusBanner('Played doorbell chime.');
    } catch {
      setStatusBanner('Unable to play chime.');
    }
  };

  const handleExitKiosk = async () => {
    await doorbellController.temporarilyUnlockKiosk();
    setStatusBanner(
      'Kiosk unlocked. You can now switch apps or use navigation buttons.',
    );
  };

  const handleLockKiosk = async () => {
    const status = await doorbellController.engageKioskMode(true);
    setStatusBanner(
      status.lockTaskMode === 'locked'
        ? 'Device Owner Kiosk Lock active.'
        : status.lockTaskMode === 'pinned'
          ? 'Screen Pinning active.'
          : 'Immersive kiosk lock active. Confirm Android pin prompt if shown.',
    );
  };

  const kioskStatusLabel = useMemo(() => {
    if (state.kioskStatus.lockTaskMode === 'locked') {
      return 'Device Owner Lock Active · Home, Recents, notifications & Back disabled';
    }
    if (state.kioskStatus.lockTaskMode === 'pinned') {
      return 'Screen Pinning Active · App switching and navigation disabled';
    }
    if (state.kioskStatus.kioskActive) {
      return 'Immersive Guard Active · Nav bar hidden & Back blocked';
    }
    return 'Unlocked · System navigation and app switching allowed';
  }, [state.kioskStatus.kioskActive, state.kioskStatus.lockTaskMode]);

  const handleSharePairing = async () => {
    await Share.share({
      title: 'DONG Doorbell Pairing Link',
      message: `DONG Pairing URL:\n${pairingUrl}\n\nDoorbell ID: ${draft.doorbellId}\nPairing Secret: ${draft.pairingSecret}\nBroker: ${draft.brokerUrl}`,
    });
  };

  const handleRegenerateSecret = () => {
    Alert.alert(
      'Rotate Pairing Secret?',
      'Existing paired browsers will need the new pairing link or secret.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Rotate',
          style: 'destructive',
          onPress: () => {
            setDraft((prev) => ({
              ...prev,
              pairingSecret: generateRandomHex(16),
            }));
          },
        },
      ],
    );
  };

  return (
    <View style={styles.root} onLayout={handleOuterLayout}>
      <SafeAreaView style={styles.safeArea}>
        {/* Top Admin Header */}
        <View style={styles.header}>
          <Pressable onPress={handleBackToDoorbell} style={styles.pillBtn}>
            <Text style={styles.pillBtnText}>← Doorbell</Text>
          </Pressable>
          <Text style={styles.headerTag}>[ DONG ADMIN ]</Text>
          <Pressable
            onPress={handleSaveSettings}
            disabled={saving}
            style={[styles.pillBtn, styles.accentPill]}>
            <Text style={styles.accentPillText}>{saving ? 'Saving…' : 'Save'}</Text>
          </Pressable>
        </View>

        {/* Navigation Tabs */}
        <View style={styles.tabsRow}>
          {(
            [
              { key: 'overview', label: 'Overview' },
              { key: 'settings', label: 'Rules & Setup' },
              { key: 'clips', label: `Clips (${state.clips.length})` },
            ] as const
          ).map((item) => (
            <Pressable
              key={item.key}
              onPress={() => {
                if (item.key !== 'settings') {
                  Keyboard.dismiss();
                }
                setTab(item.key);
              }}
              style={[styles.tabBtn, tab === item.key && styles.tabBtnActive]}>
              <Text
                style={[
                  styles.tabBtnText,
                  tab === item.key && styles.tabBtnTextActive,
                ]}>
                {item.label}
              </Text>
            </Pressable>
          ))}
        </View>

        {statusBanner && (
          <View style={styles.banner}>
            <Text style={styles.bannerText}>{statusBanner}</Text>
          </View>
        )}

        <View style={[styles.scrollWrap, { paddingBottom: keyboardInset }]}>
          <ScrollView
            ref={scrollViewRef}
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            onLayout={handleScrollLayout}
            onScroll={(e) => {
              scrollOffsetYRef.current = e.nativeEvent.contentOffset.y;
            }}
            scrollEventThrottle={16}>
        {tab === 'overview' && (
          <View style={styles.stack}>
            {/* Telemetry Grid */}
            <View style={styles.bentoGrid}>
              <View style={styles.bentoCard}>
                <Text style={styles.cardLabel}>[ SIGNALING ]</Text>
                <Text
                  style={[
                    styles.cardValue,
                    { color: state.mqttConnected ? '#38F28B' : '#FF6B6B' },
                  ]}>
                  {state.mqttConnected ? 'Online' : 'Offline'}
                </Text>
                <Text style={styles.cardMeta}>MQTT over WSS</Text>
              </View>

              <View style={styles.bentoCard}>
                <Text style={styles.cardLabel}>[ POWER ]</Text>
                <Text style={styles.cardValue}>
                  {state.telemetry.batteryLevel}%
                </Text>
                <Text style={styles.cardMeta}>
                  {state.telemetry.isCharging ? 'USB Charging' : 'On Battery'}
                </Text>
              </View>

              <View style={styles.bentoCard}>
                <Text style={styles.cardLabel}>[ LOCAL FOOTAGE ]</Text>
                <Text style={styles.cardValue}>
                  {formatBytes(state.telemetry.recordingsBytes)}
                </Text>
                <Text style={styles.cardMeta}>
                  Cap {formatStorageLimit(state.settings.maxStorageMb)} · {state.clips.length} clips
                </Text>
              </View>

              <View style={styles.bentoCard}>
                <Text style={styles.cardLabel}>[ CAMERA ]</Text>
                <Text style={styles.cardValue}>
                  {state.cameraActive ? 'Warm' : 'Sleeping'}
                </Text>
                <Text style={styles.cardMeta}>
                  {state.isRecording
                    ? `Recording (${state.recordingTrigger})`
                    : 'Ready for CCTV'}
                </Text>
              </View>
            </View>

            {/* Quick Tests */}
            <View style={styles.sectionCard}>
              <Text style={styles.cardLabel}>[ QUICK DIAGNOSTICS ]</Text>
              <View style={styles.actionRow}>
                <Pressable onPress={handleTestNtfy} style={styles.secondaryBtn}>
                  <Text style={styles.secondaryBtnText}>Send Test ntfy</Text>
                </Pressable>
                <Pressable onPress={handleTestChime} style={styles.secondaryBtn}>
                  <Text style={styles.secondaryBtnText}>Test Chime</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    if (state.isRecording) {
                      void doorbellController.stopClipRecording();
                    } else {
                      void doorbellController.startClipRecording('manual', 15_000);
                    }
                  }}
                  style={styles.secondaryBtn}>
                  <Text style={styles.secondaryBtnText}>
                    {state.isRecording ? 'Stop Rec' : '15s Test Rec'}
                  </Text>
                </Pressable>
              </View>
              {state.lastNtfyResult && (
                <Text style={styles.helperText}>
                  Last ntfy: {state.lastNtfyResult}
                </Text>
              )}
            </View>

            {/* Kiosk Lock Control */}
            <View style={styles.sectionCard}>
              <Text style={styles.cardLabel}>[ KIOSK LOCK ]</Text>
              <Text style={styles.helperText}>{kioskStatusLabel}</Text>
              <View style={styles.actionRow}>
                <Pressable onPress={handleExitKiosk} style={styles.secondaryBtn}>
                  <Text style={styles.secondaryBtnText}>Exit Kiosk Mode</Text>
                </Pressable>
                <Pressable
                  onPress={handleLockKiosk}
                  style={[styles.secondaryBtn, styles.accentPill]}>
                  <Text style={styles.accentPillText}>Lock Kiosk Now</Text>
                </Pressable>
              </View>
              {!state.kioskStatus.isDeviceOwner && (
                <Text style={styles.helperText}>
                  For silent zero-prompt lock on a dedicated Android device, run via ADB once:{'\n'}
                  adb shell dpm set-device-owner com.dong.doorbell/expo.modules.doorbellengine.DoorbellDeviceAdminReceiver
                </Text>
              )}
            </View>

            {/* Pairing QR Code */}
            <View style={styles.sectionCard}>
              <Text style={styles.cardLabel}>[ PAIR WITH VERCEL WEBSITE ]</Text>
              <Text style={styles.helperText}>
                Scan this QR code or share the pairing link to connect your Vercel dashboard directly to this doorbell.
              </Text>
              <View style={styles.qrCenter}>
                <QrCodeSvg value={pairingUrl} size={172} />
              </View>
              <View style={styles.kvBlock}>
                <Text style={styles.kvKey}>DOORBELL ID</Text>
                <Text selectable style={styles.kvVal}>
                  {draft.doorbellId}
                </Text>
              </View>
              <View style={styles.kvBlock}>
                <Text style={styles.kvKey}>PAIRING SECRET</Text>
                <Text selectable style={styles.kvVal}>
                  {draft.pairingSecret}
                </Text>
              </View>
              <View style={styles.actionRow}>
                <Pressable onPress={handleSharePairing} style={[styles.secondaryBtn, styles.accentPill]}>
                  <Text style={styles.accentPillText}>Share Pairing Link</Text>
                </Pressable>
                <Pressable onPress={handleRegenerateSecret} style={styles.secondaryBtn}>
                  <Text style={styles.secondaryBtnText}>Rotate Secret</Text>
                </Pressable>
              </View>
            </View>
          </View>
        )}

        {tab === 'settings' && (
          <View style={styles.stack}>
            <View style={styles.sectionCard}>
              <Text style={styles.cardLabel}>[ RECORDING OPTIONS ]</Text>

              <View style={styles.toggleRow}>
                <View style={styles.toggleInfo}>
                  <Text style={styles.rowTitle}>Record on Doorbell Press</Text>
                  <Text style={styles.rowSub}>
                    Mandatory · saves local MP4 whenever the button is pressed
                  </Text>
                </View>
                <Text style={styles.lockedTag}>REQUIRED</Text>
              </View>

              <Text style={styles.inputLabel}>Doorbell Clip Duration</Text>
              <View style={styles.chipRow}>
                {[20, 45, 60, 90].map((sec) => (
                  <Pressable
                    key={sec}
                    onPress={() =>
                      setDraft((p) => ({ ...p, ringRecordDurationSec: sec }))
                    }
                    style={[
                      styles.choiceChip,
                      draft.ringRecordDurationSec === sec && styles.choiceChipActive,
                    ]}>
                    <Text
                      style={[
                        styles.choiceChipText,
                        draft.ringRecordDurationSec === sec &&
                          styles.choiceChipTextActive,
                      ]}>
                      {sec}s
                    </Text>
                  </Pressable>
                ))}
              </View>

              <View style={styles.toggleRow}>
                <View style={styles.toggleInfo}>
                  <Text style={styles.rowTitle}>Motion Loop Recording</Text>
                  <Text style={styles.rowSub}>
                    Automatically save clips on camera motion with storage cleanup
                  </Text>
                </View>
                <Switch
                  value={draft.motionLoopEnabled}
                  onValueChange={(val) =>
                    setDraft((p) => ({ ...p, motionLoopEnabled: val }))
                  }
                  trackColor={{ false: '#232630', true: '#D4FF00' }}
                  thumbColor="#050505"
                />
              </View>

              <Text style={styles.inputLabel}>Motion Clip Length</Text>
              <View style={styles.chipRow}>
                {[15, 20, 30].map((sec) => (
                  <Pressable
                    key={sec}
                    onPress={() =>
                      setDraft((p) => ({ ...p, motionClipDurationSec: sec }))
                    }
                    style={[
                      styles.choiceChip,
                      draft.motionClipDurationSec === sec && styles.choiceChipActive,
                    ]}>
                    <Text
                      style={[
                        styles.choiceChipText,
                        draft.motionClipDurationSec === sec &&
                          styles.choiceChipTextActive,
                      ]}>
                      {sec}s
                    </Text>
                  </Pressable>
                ))}
              </View>

              <Text style={styles.inputLabel}>Motion Sensitivity</Text>
              <View style={styles.chipRow}>
                {[
                  { label: 'Low (35)', value: 35 },
                  { label: 'Medium (62)', value: 62 },
                  { label: 'High (82)', value: 82 },
                ].map((opt) => (
                  <Pressable
                    key={opt.value}
                    onPress={() =>
                      setDraft((p) => ({ ...p, motionSensitivity: opt.value }))
                    }
                    style={[
                      styles.choiceChip,
                      draft.motionSensitivity === opt.value && styles.choiceChipActive,
                    ]}>
                    <Text
                      style={[
                        styles.choiceChipText,
                        draft.motionSensitivity === opt.value &&
                          styles.choiceChipTextActive,
                      ]}>
                      {opt.label}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <Text style={styles.inputLabel}>Auto-Cleanup Storage Limit</Text>
              <View style={styles.chipRow}>
                {STORAGE_LIMIT_OPTIONS_MB.map((mb) => (
                  <Pressable
                    key={mb}
                    onPress={() => setDraft((p) => ({ ...p, maxStorageMb: mb }))}
                    style={[
                      styles.choiceChip,
                      draft.maxStorageMb === mb && styles.choiceChipActive,
                    ]}>
                    <Text
                      style={[
                        styles.choiceChipText,
                        draft.maxStorageMb === mb && styles.choiceChipTextActive,
                      ]}>
                      {formatStorageLimit(mb)}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <View style={styles.sectionCard}>
              <Text style={styles.cardLabel}>[ OUTDOOR KIOSK & SCREEN ]</Text>
              <View style={styles.toggleRow}>
                <View style={styles.toggleInfo}>
                  <Text style={styles.rowTitle}>Lock App in Kiosk Mode</Text>
                  <Text style={styles.rowSub}>
                    Prevent switching apps and hide/disable Android navigation buttons when opened
                  </Text>
                </View>
                <Switch
                  value={draft.kioskLockEnabled}
                  onValueChange={(val) =>
                    setDraft((p) => ({ ...p, kioskLockEnabled: val }))
                  }
                  trackColor={{ false: '#232630', true: '#D4FF00' }}
                  thumbColor="#050505"
                />
              </View>

              <Text style={styles.inputLabel}>Screen Idle Behavior</Text>
              <View style={styles.chipRow}>
                <Pressable
                  onPress={() =>
                    setDraft((p) => ({ ...p, screenIdleMode: 'blackout_motion' }))
                  }
                  style={[
                    styles.choiceChip,
                    draft.screenIdleMode === 'blackout_motion' &&
                      styles.choiceChipActive,
                  ]}>
                  <Text
                    style={[
                      styles.choiceChipText,
                      draft.screenIdleMode === 'blackout_motion' &&
                        styles.choiceChipTextActive,
                    ]}>
                    Off Unless Tap / Motion
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() =>
                    setDraft((p) => ({ ...p, screenIdleMode: 'dim_always_on' }))
                  }
                  style={[
                    styles.choiceChip,
                    draft.screenIdleMode === 'dim_always_on' &&
                      styles.choiceChipActive,
                  ]}>
                  <Text
                    style={[
                      styles.choiceChipText,
                      draft.screenIdleMode === 'dim_always_on' &&
                        styles.choiceChipTextActive,
                    ]}>
                    Dim Always-On
                  </Text>
                </Pressable>
              </View>

              <Text style={styles.inputLabel}>Idle Screen Timeout</Text>
              <View style={styles.chipRow}>
                {[12, 20, 30, 45].map((sec) => (
                  <Pressable
                    key={sec}
                    onPress={() => setDraft((p) => ({ ...p, idleTimeoutSec: sec }))}
                    style={[
                      styles.choiceChip,
                      draft.idleTimeoutSec === sec && styles.choiceChipActive,
                    ]}>
                    <Text
                      style={[
                        styles.choiceChipText,
                        draft.idleTimeoutSec === sec && styles.choiceChipTextActive,
                      ]}>
                      {sec}s
                    </Text>
                  </Pressable>
                ))}
              </View>

              <Text style={styles.inputLabel}>Ring Cooldown</Text>
              <View style={styles.chipRow}>
                {RING_COOLDOWN_OPTIONS_SEC.map((sec) => (
                  <Pressable
                    key={sec}
                    onPress={() => setDraft((p) => ({ ...p, ringCooldownSec: sec }))}
                    style={[
                      styles.choiceChip,
                      draft.ringCooldownSec === sec && styles.choiceChipActive,
                    ]}>
                    <Text
                      style={[
                        styles.choiceChipText,
                        draft.ringCooldownSec === sec && styles.choiceChipTextActive,
                      ]}>
                      {sec === 0 ? 'Off' : `${sec}s`}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <View style={styles.sectionCard}>
              <Text style={styles.cardLabel}>[ NTFY.SH & WEBSITE LINK ]</Text>
              <Text style={styles.inputLabel}>Doorbell Label</Text>
              <SettingsTextInput
                value={draft.doorbellName}
                onChangeText={(t) => setDraft((p) => ({ ...p, doorbellName: t }))}
                onFocus={handleInputFocus}
                placeholder="Front Door"
              />

              <Text style={styles.inputLabel}>Vercel Website URL</Text>
              <SettingsTextInput
                value={draft.websiteUrl}
                onChangeText={(t) => setDraft((p) => ({ ...p, websiteUrl: t }))}
                onFocus={handleInputFocus}
                autoCapitalize="none"
                placeholder="https://your-site.vercel.app"
              />

              <Text style={styles.inputLabel}>ntfy Server URL</Text>
              <SettingsTextInput
                value={draft.ntfyServerUrl}
                onChangeText={(t) => setDraft((p) => ({ ...p, ntfyServerUrl: t }))}
                onFocus={handleInputFocus}
                autoCapitalize="none"
                placeholder="https://ntfy.sh"
              />

              <Text style={styles.inputLabel}>ntfy Topic</Text>
              <SettingsTextInput
                value={draft.ntfyTopic}
                onChangeText={(t) => setDraft((p) => ({ ...p, ntfyTopic: t }))}
                onFocus={handleInputFocus}
                autoCapitalize="none"
                placeholder="dong-alerts-..."
              />

              <Text style={styles.inputLabel}>ntfy Bearer Token (Optional)</Text>
              <SettingsTextInput
                value={draft.ntfyToken}
                onChangeText={(t) => setDraft((p) => ({ ...p, ntfyToken: t }))}
                onFocus={handleInputFocus}
                autoCapitalize="none"
                secureTextEntry
                placeholder="tk_..."
              />
            </View>

            <View style={styles.sectionCard}>
              <Text style={styles.cardLabel}>[ SIGNALING, TURN & ADMIN PIN ]</Text>
              <Text style={styles.inputLabel}>MQTT WSS Broker URL</Text>
              <SettingsTextInput
                value={draft.brokerUrl}
                onChangeText={(t) => setDraft((p) => ({ ...p, brokerUrl: t }))}
                onFocus={handleInputFocus}
                autoCapitalize="none"
                placeholder="wss://broker.emqx.io:8084/mqtt"
              />

              <Text style={styles.inputLabel}>TURN Server URL (Optional)</Text>
              <SettingsTextInput
                value={draft.turnServerUrl}
                onChangeText={(t) => setDraft((p) => ({ ...p, turnServerUrl: t }))}
                onFocus={handleInputFocus}
                autoCapitalize="none"
                placeholder="turn:relay.example.com:3478"
              />

              <Text style={styles.inputLabel}>TURN Username / Credential</Text>
              <View style={styles.twoCol}>
                <SettingsTextInput
                  value={draft.turnUsername}
                  onChangeText={(t) => setDraft((p) => ({ ...p, turnUsername: t }))}
                  onFocus={handleInputFocus}
                  style={styles.flexOne}
                  autoCapitalize="none"
                  placeholder="username"
                />
                <SettingsTextInput
                  value={draft.turnCredential}
                  onChangeText={(t) => setDraft((p) => ({ ...p, turnCredential: t }))}
                  onFocus={handleInputFocus}
                  style={styles.flexOne}
                  autoCapitalize="none"
                  secureTextEntry
                  placeholder="credential"
                />
              </View>

              <Text style={styles.inputLabel}>Phone Admin PIN (4-8 digits)</Text>
              <SettingsTextInput
                value={draft.adminPin}
                onChangeText={(t) =>
                  setDraft((p) => ({
                    ...p,
                    adminPin: t.replace(/[^0-9]/g, '').slice(0, 8),
                  }))
                }
                onFocus={handleInputFocus}
                keyboardType="number-pad"
                placeholder="1234"
              />
            </View>
          </View>
        )}

        {tab === 'clips' && (
          <View style={styles.stack}>
            <View style={styles.chipRow}>
              {(['all', 'ring', 'motion', 'manual'] as const).map((filter) => (
                <Pressable
                  key={filter}
                  onPress={() => setClipFilter(filter)}
                  style={[
                    styles.choiceChip,
                    clipFilter === filter && styles.choiceChipActive,
                  ]}>
                  <Text
                    style={[
                      styles.choiceChipText,
                      clipFilter === filter && styles.choiceChipTextActive,
                    ]}>
                    {filter.toUpperCase()}
                  </Text>
                </Pressable>
              ))}
            </View>

            {filteredClips.length === 0 ? (
              <View style={styles.sectionCard}>
                <Text style={styles.helperText}>
                  No local recordings saved yet for this filter.
                </Text>
              </View>
            ) : (
              filteredClips.map((clip) => {
                const thumbFile = getClipThumbnailFile(clip.thumbnailFilename);
                return (
                  <View key={clip.id} style={styles.clipCard}>
                    <Pressable
                      onPress={() => setActiveClip(clip)}
                      style={styles.clipMain}>
                      {thumbFile.exists ? (
                        <Image
                          source={{ uri: thumbFile.uri }}
                          style={styles.clipThumb}
                          contentFit="cover"
                        />
                      ) : (
                        <View style={[styles.clipThumb, styles.clipThumbPlaceholder]}>
                          <Text style={styles.clipThumbText}>MP4</Text>
                        </View>
                      )}
                      <View style={styles.clipInfo}>
                        <Text style={styles.clipTrigger}>
                          [ {clip.trigger.toUpperCase()} ]
                        </Text>
                        <Text style={styles.clipDate}>
                          {new Date(clip.createdAt).toLocaleString()}
                        </Text>
                        <Text style={styles.clipMeta}>
                          {formatDuration(clip.durationMs)} ·{' '}
                          {formatBytes(clip.sizeBytes)}
                        </Text>
                      </View>
                    </Pressable>
                    <Pressable
                      onPress={() => void doorbellController.deleteClip(clip.id)}
                      style={styles.deleteBtn}>
                      <Text style={styles.deleteBtnText}>Delete</Text>
                    </Pressable>
                  </View>
                );
              })
            )}
          </View>
        )}
          </ScrollView>
        </View>

        <ClipPlayerModal clip={activeClip} onClose={() => setActiveClip(null)} />
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#050505',
  },
  safeArea: {
    flex: 1,
  },
  scrollWrap: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#15171D',
  },
  headerTag: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  pillBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: '#111318',
    borderWidth: 1,
    borderColor: '#22252F',
  },
  pillBtnText: {
    color: '#E5E7EB',
    fontSize: 12,
    fontWeight: '600',
  },
  accentPill: {
    backgroundColor: '#D4FF00',
    borderColor: '#D4FF00',
  },
  accentPillText: {
    color: '#050505',
    fontSize: 12,
    fontWeight: '800',
  },
  tabsRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#13151B',
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 12,
    backgroundColor: '#0D0E12',
    borderWidth: 1,
    borderColor: '#1C1E26',
    alignItems: 'center',
  },
  tabBtnActive: {
    backgroundColor: '#191C24',
    borderColor: '#D4FF00',
  },
  tabBtnText: {
    color: '#888E9B',
    fontSize: 12,
    fontWeight: '600',
  },
  tabBtnTextActive: {
    color: '#FFFFFF',
  },
  banner: {
    marginHorizontal: 16,
    marginTop: 10,
    padding: 10,
    borderRadius: 12,
    backgroundColor: '#131710',
    borderWidth: 1,
    borderColor: '#3D4D17',
  },
  bannerText: {
    color: '#D4FF00',
    fontSize: 12,
    fontWeight: '600',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 42,
  },
  stack: {
    gap: 14,
  },
  bentoGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  bentoCard: {
    width: '48.4%',
    backgroundColor: '#0E0F13',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#1E2129',
    padding: 14,
    gap: 4,
  },
  sectionCard: {
    backgroundColor: '#0E0F13',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#1E2129',
    padding: 16,
    gap: 10,
  },
  cardLabel: {
    color: '#8D93A0',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.2,
  },
  cardValue: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '700',
    marginTop: 2,
  },
  cardMeta: {
    color: '#737986',
    fontSize: 11,
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  secondaryBtn: {
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#171920',
    borderWidth: 1,
    borderColor: '#272B36',
  },
  secondaryBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
  helperText: {
    color: '#8C92A0',
    fontSize: 12,
    lineHeight: 18,
  },
  qrCenter: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  kvBlock: {
    backgroundColor: '#090A0D',
    borderWidth: 1,
    borderColor: '#1B1D24',
    borderRadius: 12,
    padding: 10,
    gap: 3,
  },
  kvKey: {
    color: '#737986',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1,
  },
  kvVal: {
    color: '#E5E7EB',
    fontSize: 12,
    fontFamily: 'monospace',
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 6,
  },
  toggleInfo: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  rowSub: {
    color: '#7C828F',
    fontSize: 11,
  },
  lockedTag: {
    color: '#D4FF00',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
    backgroundColor: '#181D0D',
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    overflow: 'hidden',
  },
  inputLabel: {
    color: '#9BA1AE',
    fontSize: 11,
    fontWeight: '600',
    marginTop: 4,
  },
  input: {
    backgroundColor: '#090A0D',
    borderWidth: 1,
    borderColor: '#22252F',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#FFFFFF',
    fontSize: 13,
  },
  twoCol: {
    flexDirection: 'row',
    gap: 8,
  },
  flexOne: {
    flex: 1,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  choiceChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: '#15171D',
    borderWidth: 1,
    borderColor: '#252833',
  },
  choiceChipActive: {
    backgroundColor: '#D4FF00',
    borderColor: '#D4FF00',
  },
  choiceChipText: {
    color: '#B6BBC6',
    fontSize: 12,
    fontWeight: '600',
  },
  choiceChipTextActive: {
    color: '#050505',
    fontWeight: '700',
  },
  clipCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#0E0F13',
    borderWidth: 1,
    borderColor: '#1E2129',
    borderRadius: 16,
    padding: 10,
    gap: 10,
  },
  clipMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  clipThumb: {
    width: 82,
    height: 60,
    borderRadius: 10,
    backgroundColor: '#16181E',
  },
  clipThumbPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  clipThumbText: {
    color: '#7C828F',
    fontSize: 11,
    fontWeight: '700',
  },
  clipInfo: {
    flex: 1,
    gap: 2,
  },
  clipTrigger: {
    color: '#D4FF00',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  clipDate: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
  clipMeta: {
    color: '#888E9B',
    fontSize: 11,
  },
  deleteBtn: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#1D1214',
    borderWidth: 1,
    borderColor: '#3B1E22',
  },
  deleteBtnText: {
    color: '#FF7B7B',
    fontSize: 11,
    fontWeight: '700',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.92)',
    justifyContent: 'center',
    padding: 16,
  },
  modalCard: {
    backgroundColor: '#0E0F13',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#23262F',
    padding: 14,
    gap: 12,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTag: {
    color: '#D4FF00',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.2,
  },
  videoPlayer: {
    width: '100%',
    height: 320,
    borderRadius: 12,
    backgroundColor: '#000000',
  },
  modalMeta: {
    color: '#9BA1AE',
    fontSize: 12,
    textAlign: 'center',
  },
});
