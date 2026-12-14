import 'react-native-url-polyfill/auto';

import { DarkTheme, Stack, ThemeProvider } from 'expo-router';
import { useKeepAwake } from 'expo-keep-awake';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { PermissionsAndroid, Platform } from 'react-native';

import { doorbellController } from '@/services/doorbellController';

SplashScreen.preventAutoHideAsync();

async function ensureHardwarePermissions(): Promise<void> {
  if (Platform.OS !== 'android') return;
  try {
    await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.CAMERA,
      PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
    ]);
  } catch {
    // User may grant manually in system settings
  }
}

export default function RootLayout() {
  useKeepAwake();

  useEffect(() => {
    let mounted = true;
    (async () => {
      await ensureHardwarePermissions();
      await doorbellController.initialize();
      if (mounted) {
        await SplashScreen.hideAsync();
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  return (
    <ThemeProvider
      value={{
        ...DarkTheme,
        colors: {
          ...DarkTheme.colors,
          background: '#050505',
          card: '#0E0F12',
          border: '#202229',
          text: '#FFFFFF',
          primary: '#D4FF00',
        },
      }}>
      <StatusBar style="light" hidden />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: '#050505' },
          animation: 'fade',
        }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="admin" />
      </Stack>
    </ThemeProvider>
  );
}
