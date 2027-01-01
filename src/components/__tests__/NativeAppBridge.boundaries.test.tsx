/** @jest-environment jsdom */
import { APPROVAL_LOCK_EVENT, APPROVAL_REARM_EVENT } from '@/hooks/useArmingWindow';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { cleanup, render, waitFor } from '@testing-library/react';
import NativeAppBridge from '../NativeAppBridge';
import { dappConnectService } from '@/services/dappConnect/DAppConnectService';
import { walletMutations } from '@/utils/nativeWalletMutation';
import StorageUtil from '@/utils/storage/storage';
import { store } from '@/stores/store';
import { applyNativeLanguage, reportNativeLanguage } from '@/i18n/nativeLanguage';
import { SHELL_THEME_CACHE_KEY, resetShellThemeForTests } from '@/theme/shell';
import { THEME_CHANGED } from '@/theme/values';
import {
  recordRoute,
  registerPageBack,
  resetNativeBackForTests,
} from '@/utils/nativeBack';
import {
  confirmWalletCleared,
  logToNative,
  sendPinChanged,
  sendPinVerified,
  sendToNative,
  subscribeToNativeMessages,
  type NativeMessage,
} from '@/utils/nativeApp';

const mockNavigate =
  jest.fn<(path: string, options?: { replace: true }) => void | Promise<void>>();
const mockError = jest.fn<(message: string, ...details: unknown[]) => void>();

jest.mock('react-router', () => ({
  useNavigate: () => mockNavigate,
  useLocation: () => ({ search: '?keep=1' }),
}));
jest.mock('@/utils/nativeApp', () => ({
  isInNativeApp: () => true,
  subscribeToNativeMessages: jest.fn(),
  confirmWalletCleared: jest.fn(),
  clearNativeInjectedPin: jest.fn(),
  clearNativeInjectedPinForAppState: jest.fn(),
  setNativeInjectedPin: jest.fn(),
  nativeDeclaresAndroid: () => true,
  hasNativeInjectedPin: () => false,
  notifyWebAppReady: jest.fn(),
  logToNative: jest.fn(),
  sendPinChanged: jest.fn(),
  sendPinVerified: jest.fn(),
  sendToNative: jest.fn(),
  dispatchQRResult: () => false,
}));
jest.mock('@/utils/storage/storage', () => ({
  __esModule: true,
  default: {
    clearActiveAccount: () => Promise.resolve(),
    clearTransactionValues: () => Promise.resolve(),
    clearAllEncryptedSeeds: jest.fn(),
    clearAccountList: jest.fn(),
    clearAllTokenData: jest.fn(),
    clearAllNftData: jest.fn(),
    getActiveAccount: () => Promise.resolve(''),
    getAllEncryptedSeeds: () => Promise.resolve([]),
    getAccountList: () => Promise.resolve([]),
    getWalletSettings: jest.fn(() =>
      Promise.resolve({
        autoLockTimeout: 15,
        showTokensCard: true,
        showNftsCard: true,
      })
    ),
    setWalletSettings: jest.fn(() => Promise.resolve()),
  },
}));
jest.mock('@/i18n/nativeLanguage', () => ({
  applyNativeLanguage: jest.fn(),
  reportNativeLanguage: jest.fn(),
}));
jest.mock('@/utils/crypto', () => ({}));
jest.mock('@/utils/crypto/walletEncryption', () => ({
  WalletEncryptionUtil: { validatePin: (pin: string) => /^\d{6}$/.test(pin) },
}));
jest.mock('@/utils/crypto/pinRotation', () => ({}));
jest.mock('@/utils/crypto/deviceCredential', () => ({
  clearDeviceCredential: () => Promise.resolve(),
}));
jest.mock('@/utils/addressBook', () => ({ clearAddressBook: jest.fn() }));
jest.mock('@/stores/transactionHistoryStore', () => ({
  transactionHistoryStore: { clear: jest.fn() },
}));
jest.mock('@/utils/nativeWalletMutation', () => ({
  walletMutations: {
    captureGeneration: () => ({ generation: 0, epoch: 'legacy' }),
    enqueueWalletMutation: jest.fn(),
    enqueuePinChange: jest.fn(),
    enqueueRestore: jest.fn(),
    clear: (clear: () => Promise<void>, after: () => Promise<void>) => clear().then(after),
  },
}));
jest.mock('@/services/dappConnect/DAppConnectService', () => ({
  DAppConnectService: {},
  dappConnectService: {
    reconnectAll: jest.fn(),
    clearAllSessions: () => Promise.resolve(),
    getActiveSessions: () => [],
  },
}));
jest.mock('@/utils/mobileConnect/mobileConnection', () => ({
  disconnectMobile: () => Promise.resolve(),
  hasMobileSession: () => false,
}));
jest.mock('@/router/router', () => ({ ROUTES: { HOME: '/', TRANSFER: '/transfer' } }));
jest.mock('@/config', () => ({
  QRL_PROVIDER: { TEST_NET_V3: {} },
  isAvailableNetwork: (network: string) => network === 'TEST_NET_V3',
}));
jest.mock('@/stores/store', () => ({
  store: {
    qrlStore: {
      activeAccount: { accountAddress: '' },
      setActiveAccount: () => Promise.resolve(),
    },
    dappConnectStore: { onNativeUnlocked: jest.fn() },
  },
}));

let receive: (message: NativeMessage) => void = () => undefined;
const requestId = 'ab'.repeat(16);
const address = `Q${'a'.repeat(128)}`;

beforeEach(() => {
  jest.clearAllMocks();
  mockNavigate.mockReset();
  jest.spyOn(console, 'error').mockImplementation(mockError);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.mocked(subscribeToNativeMessages).mockImplementation((listener) => {
    receive = listener;
    return () => undefined;
  });
  window.location.hash = '';
  render(<NativeAppBridge />);
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

it('reports a failed foreground reconnect', async () => {
  const failure = new Error('reconnect failed');
  const reconnect = jest.spyOn(dappConnectService, 'reconnectAll').mockRejectedValue(failure);
  receive({ type: 'APP_STATE', payload: { state: 'active' } });
  await waitFor(() => {
    expect(logToNative).toHaveBeenCalledWith('DApp reconnection failed');
  });
  expect(reconnect).toHaveBeenCalledTimes(1);
  expect(mockError).toHaveBeenCalledWith('[Bridge] Error reconnecting dApp sessions:', failure);
});

it.each<NativeMessage>([
  { type: 'NAVIGATE', payload: { path: '/address-book' } },
  { type: 'QR_RESULT', payload: { address } },
  { type: 'NATIVE_BACK' },
])('reports rejected navigation from $type', async (message) => {
  const failure = new Error('navigation failed');
  mockNavigate.mockImplementation(() => Promise.reject(failure));
  window.location.hash = '#/address-book';
  receive(message);
  await waitFor(() => {
    expect(mockError).toHaveBeenCalledWith('[Bridge] Navigation failed:', failure);
  });
  expect(logToNative).toHaveBeenCalledWith('Navigation failed');
  if (message.type === 'NATIVE_BACK') expect(sendToNative).toHaveBeenCalledWith('BACK_HANDLED');
});

it('keeps synchronous QR navigation and its existing query parameters', () => {
  receive({ type: 'QR_RESULT', payload: { address } });
  expect(mockNavigate).toHaveBeenCalledWith(`/transfer?keep=1&to=${address}`);
});

it('awaits navigation before confirming a wallet clear', async () => {
  let finish: () => void = () => {
    throw new Error('Navigation did not start');
  };
  mockNavigate.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  receive({ type: 'CLEAR_WALLET', payload: { requestId } });
  await waitFor(() => {
    expect(mockNavigate).toHaveBeenCalledWith('/');
  });
  expect(confirmWalletCleared).not.toHaveBeenCalled();
  finish();
  await waitFor(() => {
    expect(confirmWalletCleared).toHaveBeenCalledWith(requestId, true);
  });
});

it('removes the cached shell theme with a wallet wipe', async () => {
  localStorage.setItem(SHELL_THEME_CACHE_KEY, JSON.stringify({ theme: 'light', resolved: 'light' }));
  receive({ type: 'CLEAR_WALLET', payload: { requestId } });
  await waitFor(() => {
    expect(confirmWalletCleared).toHaveBeenCalledWith(requestId, true);
  });
  expect(localStorage.getItem(SHELL_THEME_CACHE_KEY)).toBeNull();
});

it('reports a clear failure when home navigation rejects', async () => {
  mockNavigate.mockImplementation(() => Promise.reject(new Error('navigation failed')));
  receive({ type: 'CLEAR_WALLET', payload: { requestId } });
  await waitFor(() => {
    expect(confirmWalletCleared).toHaveBeenCalledWith(requestId, false, 'Web wallet clear failed');
  });
});

it('reports a PIN verification queue failure and permits a retry', async () => {
  const failure = new Error('lock unavailable');
  const enqueue = jest.spyOn(walletMutations, 'enqueueWalletMutation').mockRejectedValue(failure);
  const message: NativeMessage = { type: 'VERIFY_PIN', payload: { requestId, pin: '123456' } };
  receive(message);
  await waitFor(() => {
    expect(sendPinVerified).toHaveBeenCalledWith(requestId, false, 'Storage error');
  });
  receive(message);
  await waitFor(() => {
    expect(sendPinVerified).toHaveBeenCalledTimes(2);
  });
  expect(enqueue).toHaveBeenCalledTimes(2);
  expect(mockError).toHaveBeenCalledWith('[Bridge] Error verifying PIN:', failure);
});

it('reports a PIN change queue failure with its request ID', async () => {
  const failure = new Error('lock unavailable');
  jest.spyOn(walletMutations, 'enqueuePinChange').mockRejectedValue(failure);
  receive({ type: 'CHANGE_PIN', payload: { requestId, oldPin: '123456', newPin: '654321' } });
  await waitFor(() => {
    expect(sendPinChanged).toHaveBeenCalledWith(
      requestId,
      false,
      undefined,
      'An unexpected error occurred during PIN change.'
    );
  });
  expect(mockError).toHaveBeenCalledWith('[Bridge] Error scheduling PIN change:', failure);
});

it('reports a restore queue failure', async () => {
  const failure = new Error('lock unavailable');
  jest.spyOn(walletMutations, 'enqueueRestore').mockRejectedValue(failure);
  receive({
    type: 'RESTORE_SEED',
    payload: { address, encryptedSeed: 'ciphertext', blockchain: 'TEST_NET_V3' },
  });
  await waitFor(() => {
    expect(mockError).toHaveBeenCalledWith('[Bridge] Error scheduling seed restore:', failure);
  });
  expect(logToNative).toHaveBeenCalledWith('Error restoring seed');
});

it('merges only boolean display preferences and preserves other settings', async () => {
  const write = jest.spyOn(StorageUtil, 'setWalletSettings');
  receive({
    type: 'SET_DISPLAY_PREFS',
    payload: { showTokensCard: false, showNftsCard: 'invalid' },
  });
  await waitFor(() => {
    expect(write).toHaveBeenCalledWith({
      autoLockTimeout: 15,
      showTokensCard: false,
      showNftsCard: true,
    });
  });
});

it('reports a rejected display-preference write', async () => {
  const failure = new Error('storage denied');
  jest.spyOn(StorageUtil, 'setWalletSettings').mockRejectedValue(failure);
  receive({ type: 'SET_DISPLAY_PREFS', payload: { showTokensCard: false } });
  await waitFor(() => {
    expect(mockError).toHaveBeenCalledWith('[Bridge] Error applying SET_DISPLAY_PREFS:', failure);
  });
  expect(logToNative).toHaveBeenCalledWith('Error applying display prefs: storage denied');
});

it.each(['en', 'de', 'es', 'ru', 'zh-CN'] as const)('applies the app language %s', (language) => {
  receive({ type: 'SET_LANGUAGE', payload: { language } });
  expect(applyNativeLanguage).toHaveBeenCalledTimes(1);
  expect(applyNativeLanguage).toHaveBeenCalledWith(language);
});

it.each([undefined, 'fr', 'de-DE', 7, null])('rejects the app language %s', (language) => {
  receive({ type: 'SET_LANGUAGE', payload: { language } });
  expect(applyNativeLanguage).not.toHaveBeenCalled();
});

it('reports the wallet language when the app asks for it', () => {
  receive({ type: 'REQUEST_LANGUAGE', payload: {} });
  expect(reportNativeLanguage).toHaveBeenCalledTimes(1);
});

describe('SET_THEME', () => {
  const cacheKey = () => SHELL_THEME_CACHE_KEY;
  beforeEach(() => {
    localStorage.removeItem(cacheKey());
    resetShellThemeForTests();
  });

  it.each([
    ['dark', 'dark'],
    ['light', 'light'],
    ['system', 'light'],
    ['system', 'dark'],
  ] as const)('applies the app theme %s resolved to %s and caches it', (theme, resolved) => {
    const seen = jest.fn();
    window.addEventListener(THEME_CHANGED, seen);
    receive({ type: 'SET_THEME', payload: { theme, resolved } });
    window.removeEventListener(THEME_CHANGED, seen);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem(cacheKey()) ?? 'null')).toEqual({ theme, resolved });
  });

  it('is accepted while the wallet is locked', () => {
    receive({ type: 'APP_LOCKED', payload: {} });
    receive({ type: 'SET_THEME', payload: { theme: 'light', resolved: 'light' } });
    expect(JSON.parse(localStorage.getItem(cacheKey()) ?? 'null')).toEqual({
      theme: 'light',
      resolved: 'light',
    });
  });

  it('restores the cache when the shell states the theme again after a wipe', () => {
    receive({ type: 'SET_THEME', payload: { theme: 'system', resolved: 'light' } });
    localStorage.clear();
    expect(localStorage.getItem(cacheKey())).toBeNull();
    receive({ type: 'SET_THEME', payload: { theme: 'system', resolved: 'light' } });
    expect(JSON.parse(localStorage.getItem(cacheKey()) ?? 'null')).toEqual({
      theme: 'system',
      resolved: 'light',
    });
  });

  it.each([
    [{ theme: 'light' }],
    [{ resolved: 'light' }],
    [{ theme: 'light', resolved: 'system' }],
    [{ theme: 'purple', resolved: 'dark' }],
    [{ theme: 7, resolved: 'dark' }],
    [{ theme: null, resolved: null }],
    [{}],
  ])('ignores the invalid app theme %j', (payload) => {
    const seen = jest.fn();
    window.addEventListener(THEME_CHANGED, seen);
    receive({ type: 'SET_THEME', payload });
    window.removeEventListener(THEME_CHANGED, seen);
    expect(seen).not.toHaveBeenCalled();
    expect(localStorage.getItem(cacheKey())).toBeNull();
  });
});

describe('NATIVE_BACK goes where the page Back goes', () => {
  beforeEach(() => {
    resetNativeBackForTests();
  });
  afterEach(() => {
    resetNativeBackForTests();
  });

  it('replaces a deep-linked sub-page with its parent route', () => {
    recordRoute('/disclaimer', 'POP');
    registerPageBack({ path: '/disclaimer', fallback: '/legal', disabled: false });
    window.location.hash = '#/disclaimer';
    receive({ type: 'NATIVE_BACK' });
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('/legal', { replace: true });
    expect(sendToNative).toHaveBeenCalledWith('BACK_HANDLED');
  });

  it('returns to the previous screen, query included', () => {
    recordRoute('/', 'POP');
    recordRoute('/?collection=abc', 'PUSH');
    recordRoute('/nft/abc/1', 'PUSH');
    registerPageBack({ path: '/nft/abc/1', fallback: '/?collection=abc', disabled: false });
    window.location.hash = '#/nft/abc/1';
    receive({ type: 'NATIVE_BACK' });
    expect(mockNavigate).toHaveBeenCalledWith('/?collection=abc');
    expect(sendToNative).toHaveBeenCalledWith('BACK_HANDLED');
  });

  it('holds while the page holds its Back', () => {
    recordRoute('/', 'POP');
    recordRoute('/token-status', 'PUSH');
    registerPageBack({ path: '/token-status', fallback: '/', disabled: true });
    window.location.hash = '#/token-status';
    receive({ type: 'NATIVE_BACK' });
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(sendToNative).toHaveBeenCalledWith('BACK_HANDLED');
  });

  it('finds the page when the fragment escapes its query differently', () => {
    // The router keeps a backtick in the query; the address bar escapes it
    // in the fragment, which is where the bridge reads the route.
    const routerPath = '/token-status?name=a`b';
    recordRoute('/', 'POP');
    recordRoute(routerPath, 'PUSH');
    registerPageBack({ path: routerPath, fallback: '/', disabled: true });
    window.location.hash = `#${routerPath}`;
    expect(window.location.hash).toBe('#/token-status?name=a%60b');
    receive({ type: 'NATIVE_BACK' });
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(sendToNative).toHaveBeenCalledWith('BACK_HANDLED');
  });

  it('reports at-root on Home with nothing to close', () => {
    recordRoute('/', 'POP');
    window.location.hash = '';
    receive({ type: 'NATIVE_BACK' });
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(sendToNative).toHaveBeenCalledWith('BACK_AT_ROOT');
  });
});

describe('restarts the approval arming window under the lock cover', () => {
  const rearmed = () => {
    const heard = jest.fn();
    window.addEventListener(APPROVAL_REARM_EVENT, heard);
    return { heard, stop: () => { window.removeEventListener(APPROVAL_REARM_EVENT, heard); } };
  };

  it('only when the app reports it is active again', () => {
    jest.spyOn(dappConnectService, 'reconnectAll').mockResolvedValue(undefined);
    const { heard, stop } = rearmed();
    receive({ type: 'APP_STATE', payload: { state: 'background' } });
    receive({ type: 'APP_STATE', payload: { state: 'inactive' } });
    expect(heard).not.toHaveBeenCalled();
    receive({ type: 'APP_STATE', payload: { state: 'active' } });
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
  });

  it('when the app reports that its lock cover lifted, and for nothing else it sends while locked', () => {
    const { heard, stop } = rearmed();
    receive({ type: 'APP_LOCKED' });
    expect(heard).not.toHaveBeenCalled();
    receive({ type: 'APP_UNLOCKED' });
    expect(heard).toHaveBeenCalledTimes(1);
    receive({ type: 'APP_UNLOCKED' });
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  it('when the app hands over the PIN', () => {
    const { heard, stop } = rearmed();
    receive({ type: 'UNLOCK_WITH_PIN', payload: { pin: 'not a pin' } });
    expect(heard).not.toHaveBeenCalled();
    receive({ type: 'UNLOCK_WITH_PIN', payload: { pin: '123456' } });
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe('tells open approval dialogs that the app locked', () => {
  it('on APP_LOCKED only', () => {
    const heard = jest.fn();
    window.addEventListener(APPROVAL_LOCK_EVENT, heard);
    receive({ type: 'APP_UNLOCKED' });
    receive({ type: 'APP_STATE', payload: { state: 'background' } });
    expect(heard).not.toHaveBeenCalled();
    receive({ type: 'APP_LOCKED' });
    expect(heard).toHaveBeenCalledTimes(1);
    window.removeEventListener(APPROVAL_LOCK_EVENT, heard);
  });
});

it('hands its list of dApps to the app when the app is unlocked, and at no other time', () => {
  const unlocked = jest.spyOn(store.dappConnectStore, 'onNativeUnlocked');
  jest.spyOn(dappConnectService, 'reconnectAll').mockResolvedValue(undefined);
  receive({ type: 'APP_LOCKED' });
  receive({ type: 'APP_STATE', payload: { state: 'active' } });
  expect(unlocked).not.toHaveBeenCalled();
  receive({ type: 'APP_UNLOCKED' });
  expect(unlocked).toHaveBeenCalledTimes(1);
});

describe('takes the focus out of inputs when the phone app goes to the background or locks', () => {
  const withFocusedInput = () => {
    const input = document.createElement('input');
    input.value = '1234';
    document.body.append(input);
    input.focus();
    expect(document.activeElement).toBe(input);
    return input;
  };

  it('on APP_STATE background, keeping the typed digits', () => {
    const input = withFocusedInput();
    receive({ type: 'APP_STATE', payload: { state: 'background' } });
    expect(document.activeElement).not.toBe(input);
    expect(input.value).toBe('1234');
    input.remove();
  });

  it('on APP_LOCKED', () => {
    const input = withFocusedInput();
    receive({ type: 'APP_LOCKED' });
    expect(document.activeElement).not.toBe(input);
    input.remove();
  });

  it.each(['inactive', 'active'])('not on APP_STATE %s, and nothing takes the focus on return', (state) => {
    jest.spyOn(dappConnectService, 'reconnectAll').mockResolvedValue(undefined);
    const input = withFocusedInput();
    receive({ type: 'APP_STATE', payload: { state } });
    expect(document.activeElement).toBe(input);
    input.remove();
  });
});
