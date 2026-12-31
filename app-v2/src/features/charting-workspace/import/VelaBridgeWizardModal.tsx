import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Folder,
  KeyRound,
  Monitor,
  Plug,
  Plus,
  RefreshCw,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import { mt5DiscoveryService } from '@v2/features/mt5-discovery/mt5DiscoveryService';
import type { Mt5ChartDatasetHandoff } from '@v2/types/electron';
import type {
  Mt5AccountRecord,
  Mt5AccountUiStatus,
  Mt5ActiveChartDetectionResult,
  Mt5EnvironmentDiscoveryResult,
  Mt5TerminalInspectionResult,
  Mt5TerminalInstance,
} from '@v2/features/mt5-discovery/types';
import {
  createImportId,
  evaluateImportReadiness,
  executeImportWorkflow,
  type ImportProgressDisplay,
} from './importWizardLogic.ts';
import { validateAndPrepareVelaDataset } from '../vela/velaDatasetAdapter.ts';
import { Mt5ImportScreen } from './Mt5ImportScreen.tsx';
import { WizardStep4ConfirmationPanel } from './WizardStep4ConfirmationPanel.tsx';

interface VelaBridgeWizardModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCompleteImport?: (handoff: Mt5ChartDatasetHandoff) => boolean | void | Promise<boolean | void>;
  importContainerEl?: HTMLElement | null;
}

const STEPS = [
  { id: 1, title: 'Prerequisites' },
  { id: 2, title: 'Terminal' },
  { id: 3, title: 'Account' },
  { id: 4, title: 'Confirmation' },
] as const;

const CUSTOM_SERVER_OPTION = '__custom__';

const getAccountKey = (acc: Pick<Mt5AccountRecord, 'login' | 'server'>): string =>
  `${acc.login}::${acc.server}`;

export const VelaBridgeWizardModal: React.FC<VelaBridgeWizardModalProps> = ({
  isOpen,
  onClose,
  onCompleteImport,
  importContainerEl = null,
}) => {
  const [step, setStep] = useState<number>(1);

  // Step 1: Environment Discovery
  const [checkingEnv, setCheckingEnv] = useState(false);
  const [installingPython, setInstallingPython] = useState(false);
  const [pythonInstallError, setPythonInstallError] = useState<string | null>(null);
  const [installingMt5Lib, setInstallingMt5Lib] = useState(false);
  const [mt5LibInstallError, setMt5LibInstallError] = useState<string | null>(null);
  const [installingMt5App, setInstallingMt5App] = useState(false);
  const [mt5AppInstallError, setMt5AppInstallError] = useState<string | null>(null);
  const [runningAutoSetup, setRunningAutoSetup] = useState(false);
  const [setupProgress, setSetupProgress] = useState<{
    target: 'python' | 'library' | 'terminal';
    stage: string;
    percent: number;
    message: string;
  } | null>(null);
  const [envResult, setEnvResult] = useState<Mt5EnvironmentDiscoveryResult | null>(null);

  // Step 2: Terminal Selection
  const [selectedTerminal, setSelectedTerminal] = useState<Mt5TerminalInstance | null>(null);

  // Step 3: Terminal Verification, Account Selection, Activation & Add Account
  const [inspectingAccount, setInspectingAccount] = useState(false);
  const [inspectionResult, setInspectionResult] =
    useState<Mt5TerminalInspectionResult | null>(null);
  const [selectedAccount, setSelectedAccount] = useState<Mt5AccountRecord | null>(null);

  const [activatingAccountKey, setActivatingAccountKey] = useState<string | null>(null);
  const [failedAccountStates, setFailedAccountStates] = useState<
    Record<string, { message: string; requiresPassword: boolean }>
  >({});
  const [passwordPromptKey, setPasswordPromptKey] = useState<string | null>(null);
  const [savedPassword, setSavedPassword] = useState('');
  const [showSavedPassword, setShowSavedPassword] = useState(false);

  const [showAddAccount, setShowAddAccount] = useState(false);
  const [addLoginInput, setAddLoginInput] = useState('');
  const [addServerChoice, setAddServerChoice] = useState<string>(CUSTOM_SERVER_OPTION);
  const [addCustomServer, setAddCustomServer] = useState('');
  const [addPassword, setAddPassword] = useState('');
  const [showAddPassword, setShowAddPassword] = useState(false);
  const [addingAccount, setAddingAccount] = useState(false);
  const [addAccountError, setAddAccountError] = useState<string | null>(null);

  // Step 4: Active Chart Detection & Standalone Streaming Import Screen
  const [detectingChart, setDetectingChart] = useState(false);
  const [chartResult, setChartResult] = useState<Mt5ActiveChartDetectionResult | null>(null);
  const [showImportScreen, setShowImportScreen] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isCancellingImport, setIsCancellingImport] = useState(false);
  const [importProgress, setImportProgress] = useState<ImportProgressDisplay | null>(null);
  const [importError, setImportError] = useState<{ code: string; message: string } | null>(null);
  const [importCancelledMessage, setImportCancelledMessage] = useState<string | null>(null);

  const isImportingRef = useRef(false);
  const activeImportIdRef = useRef<string | null>(null);
  const cancelBeforeInvokeRef = useRef(false);
  const unmountedRef = useRef(false);

  const resetImportState = useCallback(() => {
    setShowImportScreen(false);
    setImportProgress(null);
    setImportError(null);
    setImportCancelledMessage(null);
    setIsCancellingImport(false);
    cancelBeforeInvokeRef.current = false;
  }, []);

  // Monotonic request tokens & active IDs to cancel/invalidate stale responses
  const envReqSeqRef = useRef(0);
  const accountReqSeqRef = useRef(0);
  const authReqSeqRef = useRef(0);
  const chartReqSeqRef = useRef(0);
  const activeReqIdsRef = useRef<{
    env?: string;
    account?: string;
    auth?: string;
    chart?: string;
  }>({});

  const clearTransientCredentials = useCallback(() => {
    setSavedPassword('');
    setShowSavedPassword(false);
    setAddPassword('');
    setShowAddPassword(false);
  }, []);

  const resetAccountActionState = useCallback(() => {
    setActivatingAccountKey(null);
    setFailedAccountStates({});
    setPasswordPromptKey(null);
    setShowAddAccount(false);
    setAddLoginInput('');
    setAddServerChoice(CUSTOM_SERVER_OPTION);
    setAddCustomServer('');
    setAddingAccount(false);
    setAddAccountError(null);
    clearTransientCredentials();
  }, [clearTransientCredentials]);

  const cancelInFlight = useCallback((kind?: 'env' | 'account' | 'auth' | 'chart') => {
    if (!kind) {
      mt5DiscoveryService.cancelDiscovery('all');
      activeReqIdsRef.current = {};
      return;
    }
    const reqId = activeReqIdsRef.current[kind];
    if (reqId) {
      mt5DiscoveryService.cancelDiscovery(reqId);
      activeReqIdsRef.current[kind] = undefined;
    }
  }, []);

  const runEnvironmentCheck = useCallback(async () => {
    cancelInFlight('env');
    const seq = ++envReqSeqRef.current;
    const reqId = mt5DiscoveryService.createRequestId('env');
    activeReqIdsRef.current.env = reqId;
    setCheckingEnv(true);

    try {
      const res = await mt5DiscoveryService.discoverEnvironment(reqId);
      if (envReqSeqRef.current !== seq || res.cancelled) return;

      activeReqIdsRef.current.env = undefined;
      setCheckingEnv(false);
      setEnvResult(res);

      // Keep previous terminal only if it still exists in fresh discovery results
      setSelectedTerminal((prev) => {
        if (!prev) return null;
        return res.terminals.find((t) => t.id === prev.id) ?? null;
      });
    } catch (err) {
      if (envReqSeqRef.current !== seq) return;
      activeReqIdsRef.current.env = undefined;
      setCheckingEnv(false);
      setEnvResult({
        success: false,
        python_installed: false,
        python_version: null,
        mt5_library_installed: false,
        mt5_library_version: null,
        installations: [],
        installations_count: 0,
        terminals: [],
        terminals_count: 0,
        error: err instanceof Error ? err.message : 'Failed to run MT5 environment discovery.',
      });
    }
  }, [cancelInFlight]);

  const handleInstallPython = useCallback(async (): Promise<boolean> => {
    setInstallingPython(true);
    setPythonInstallError(null);
    setSetupProgress({ target: 'python', stage: 'downloading', percent: 0, message: 'Starting Python download…' });
    try {
      const res = await mt5DiscoveryService.installPython();
      if (!res.success) {
        setPythonInstallError(
          res.error || 'Could not install Python automatically. Please try again.'
        );
        return false;
      }
      await runEnvironmentCheck();
      return true;
    } catch (err) {
      setPythonInstallError(err instanceof Error ? err.message : 'Failed to install Python.');
      return false;
    } finally {
      setInstallingPython(false);
    }
  }, [runEnvironmentCheck]);

  const handleInstallMt5Library = useCallback(async (): Promise<boolean> => {
    setInstallingMt5Lib(true);
    setMt5LibInstallError(null);
    setSetupProgress({
      target: 'library',
      stage: 'installing',
      percent: 50,
      message: 'Installing MetaTrader5 Python library…',
    });
    try {
      const reqId = mt5DiscoveryService.createRequestId('install_mt5');
      const res = await mt5DiscoveryService.installMt5Library(reqId);
      if (!res.success) {
        setMt5LibInstallError(
          res.error || 'Could not install the MetaTrader5 library automatically. Please try again.'
        );
        return false;
      }
      await runEnvironmentCheck();
      return true;
    } catch (err) {
      setMt5LibInstallError(
        err instanceof Error ? err.message : 'Failed to install the MetaTrader5 library.'
      );
      return false;
    } finally {
      setInstallingMt5Lib(false);
    }
  }, [runEnvironmentCheck]);

  const handleInstallMt5Terminal = useCallback(async (): Promise<boolean> => {
    setInstallingMt5App(true);
    setMt5AppInstallError(null);
    setSetupProgress({
      target: 'terminal',
      stage: 'downloading',
      percent: 0,
      message: 'Starting MetaTrader 5 download…',
    });
    try {
      const res = await mt5DiscoveryService.installMt5Terminal();
      if (!res.success) {
        setMt5AppInstallError(
          res.error || 'Could not finish installing MetaTrader 5. Please try again.'
        );
        return false;
      }
      await runEnvironmentCheck();
      return true;
    } catch (err) {
      setMt5AppInstallError(
        err instanceof Error ? err.message : 'Failed to install MetaTrader 5.'
      );
      return false;
    } finally {
      setInstallingMt5App(false);
    }
  }, [runEnvironmentCheck]);

  const handleAutoSetupAll = useCallback(async () => {
    if (runningAutoSetup || installingPython || installingMt5Lib || installingMt5App) return;
    setRunningAutoSetup(true);
    setPythonInstallError(null);
    setMt5LibInstallError(null);
    setMt5AppInstallError(null);
    try {
      if (!envResult?.python_installed) {
        const ok = await handleInstallPython();
        if (!ok) return;
      }
      if (!envResult?.mt5_library_installed) {
        const ok = await handleInstallMt5Library();
        if (!ok) return;
      }
      if (!envResult || envResult.terminals.length === 0) {
        await handleInstallMt5Terminal();
      }
    } finally {
      setRunningAutoSetup(false);
      setSetupProgress(null);
    }
  }, [
    envResult,
    handleInstallMt5Library,
    handleInstallMt5Terminal,
    handleInstallPython,
    installingMt5App,
    installingMt5Lib,
    installingPython,
    runningAutoSetup,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    return mt5DiscoveryService.onSetupProgress((payload) => {
      setSetupProgress(payload);
    });
  }, [isOpen]);

  const runTerminalInspection = useCallback(
    async (terminal: Mt5TerminalInstance) => {
      cancelInFlight('account');
      cancelInFlight('auth');
      authReqSeqRef.current += 1;
      resetAccountActionState();

      const seq = ++accountReqSeqRef.current;
      const reqId = mt5DiscoveryService.createRequestId('acct');
      activeReqIdsRef.current.account = reqId;

      setInspectingAccount(true);
      setInspectionResult(null);
      setSelectedAccount(null);

      const res = await mt5DiscoveryService.inspectTerminal(
        terminal.exe_path,
        terminal.data_path,
        reqId
      );
      if (accountReqSeqRef.current !== seq || res.cancelled) return;

      activeReqIdsRef.current.account = undefined;
      setInspectingAccount(false);
      setInspectionResult(res);

      const discoveredServers = res.known_servers ?? [];
      setAddServerChoice(
        discoveredServers.length > 0 ? discoveredServers[0] : CUSTOM_SERVER_OPTION
      );

      // Select verified live account automatically ONLY if authenticated
      if (res.active_account && res.active_account.is_authenticated) {
        setSelectedAccount(res.active_account);
      } else {
        setSelectedAccount(null);
      }
    },
    [cancelInFlight, resetAccountActionState]
  );

  const runAccountActivation = useCallback(
    async (terminal: Mt5TerminalInstance, account: Mt5AccountRecord, passwordInput?: string) => {
      cancelInFlight('auth');
      const seq = ++authReqSeqRef.current;
      const reqId = mt5DiscoveryService.createRequestId('auth');
      activeReqIdsRef.current.auth = reqId;

      const key = getAccountKey(account);
      const trimmedPassword = passwordInput?.trim() ? passwordInput : undefined;

      setActivatingAccountKey(key);
      setFailedAccountStates((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });

      try {
        const res = await mt5DiscoveryService.authenticateAccount({
          exePath: terminal.exe_path,
          dataPath: terminal.data_path,
          login: account.login,
          server: account.server,
          password: trimmedPassword,
          requestId: reqId,
        });

        if (authReqSeqRef.current !== seq || res.cancelled) return;

        activeReqIdsRef.current.auth = undefined;
        setActivatingAccountKey(null);

        const verified = res.verified_account;
        const identityMatched = Boolean(
          verified &&
            Number(verified.login) === Number(account.login) &&
            verified.server.toLowerCase() === account.server.toLowerCase() &&
            verified.is_authenticated &&
            verified.is_connected
        );

        if (res.success && verified && identityMatched) {
          setPasswordPromptKey(null);
          setInspectionResult((prev) => {
            const nextAccounts = res.accounts ?? [
              verified,
              ...(prev?.accounts ?? [])
                .filter((a) => getAccountKey(a) !== key)
                .map((a) => ({
                  ...a,
                  is_connected: false,
                  is_authenticated: false,
                })),
            ];
            return {
              success: true,
              error: null,
              terminal_verified: res.terminal_verified ?? true,
              broker_connected: res.broker_connected ?? true,
              data_path: res.data_path ?? prev?.data_path ?? terminal.data_path,
              accounts: nextAccounts,
              active_account: verified,
              known_servers: res.known_servers ?? prev?.known_servers ?? [],
            };
          });
          setSelectedAccount(verified);
          setFailedAccountStates({});
          setChartResult(null);
          return;
        }

        if (res.accounts) {
          setInspectionResult((prev) =>
            prev
              ? {
                  ...prev,
                  broker_connected: res.broker_connected ?? false,
                  accounts: res.accounts ?? prev.accounts,
                  active_account:
                    (res.accounts ?? []).find((a) => a.is_authenticated && a.is_connected) ??
                    null,
                  known_servers: res.known_servers ?? prev.known_servers,
                }
              : prev
          );
        }

        // If terminal does not hold cached credentials for this local profile, prompt inline without erroring first
        if (res.requires_password && !trimmedPassword) {
          setPasswordPromptKey(key);
          setSelectedAccount((prev) =>
            prev && getAccountKey(prev) === key
              ? { ...prev, is_connected: false, is_authenticated: false }
              : prev
          );
          return;
        }

        if (res.requires_password) {
          setPasswordPromptKey(key);
        }

        setFailedAccountStates((prev) => ({
          ...prev,
          [key]: {
            message:
              res.error_message ||
              'Account activation failed. Verify credentials and broker connectivity.',
            requiresPassword: res.requires_password,
          },
        }));

        // Reflect unauthenticated state accurately if this account failed verification
        setSelectedAccount((prev) =>
          prev && getAccountKey(prev) === key
            ? { ...prev, is_connected: false, is_authenticated: false }
            : prev
        );
      } finally {
        // Never keep password credentials in memory after authentication resolves or cancels
        setSavedPassword('');
        setShowSavedPassword(false);
        if (authReqSeqRef.current === seq) {
          activeReqIdsRef.current.auth = undefined;
          setActivatingAccountKey(null);
        }
      }
    },
    [cancelInFlight]
  );

  const handleSubmitAddAccount = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!selectedTerminal || addingAccount || activatingAccountKey !== null || inspectingAccount) {
        return;
      }

      const targetServer =
        addServerChoice === CUSTOM_SERVER_OPTION ? addCustomServer.trim() : addServerChoice.trim();
      const loginTrimmed = addLoginInput.trim();
      const loginNum = Number(loginTrimmed);

      if (!targetServer) {
        setAddAccountError('Select a discovered broker server or enter a server name.');
        return;
      }
      if (!/^\d+$/.test(loginTrimmed) || !Number.isSafeInteger(loginNum) || loginNum <= 0) {
        setAddAccountError('Enter a valid numeric MT5 Account Login ID.');
        return;
      }
      if (!addPassword) {
        setAddAccountError('Enter the MT5 trading password for this account.');
        return;
      }

      cancelInFlight('auth');
      const seq = ++authReqSeqRef.current;
      const reqId = mt5DiscoveryService.createRequestId('auth');
      activeReqIdsRef.current.auth = reqId;

      const passwordPayload = addPassword;
      setAddingAccount(true);
      setAddAccountError(null);

      try {
        const res = await mt5DiscoveryService.authenticateAccount({
          exePath: selectedTerminal.exe_path,
          dataPath: selectedTerminal.data_path,
          login: loginNum,
          server: targetServer,
          password: passwordPayload,
          requestId: reqId,
        });

        if (authReqSeqRef.current !== seq || res.cancelled) return;

        const verified = res.verified_account;
        const identityMatched = Boolean(
          verified &&
            Number(verified.login) === loginNum &&
            verified.server.toLowerCase() === targetServer.toLowerCase() &&
            verified.is_authenticated &&
            verified.is_connected
        );

        if (res.success && verified && identityMatched) {
          const verifiedKey = getAccountKey(verified);
          setInspectionResult((prev) => {
            const nextServers = Array.from(
              new Set([
                ...(res.known_servers ?? prev?.known_servers ?? []),
                verified.server,
              ])
            );
            const nextAccounts = res.accounts ?? [
              verified,
              ...(prev?.accounts ?? [])
                .filter((a) => getAccountKey(a) !== verifiedKey)
                .map((a) => ({
                  ...a,
                  is_connected: false,
                  is_authenticated: false,
                })),
            ];
            return {
              success: true,
              error: null,
              terminal_verified: res.terminal_verified ?? true,
              broker_connected: res.broker_connected ?? true,
              data_path: res.data_path ?? prev?.data_path ?? selectedTerminal.data_path,
              accounts: nextAccounts,
              active_account: verified,
              known_servers: nextServers,
            };
          });
          setSelectedAccount(verified);
          setFailedAccountStates({});
          setPasswordPromptKey(null);
          setChartResult(null);
          setShowAddAccount(false);
          setAddLoginInput('');
          setAddCustomServer('');
          setAddAccountError(null);
          return;
        }

        if (res.accounts) {
          setInspectionResult((prev) =>
            prev
              ? {
                  ...prev,
                  broker_connected: res.broker_connected ?? false,
                  accounts: res.accounts ?? prev.accounts,
                  active_account:
                    (res.accounts ?? []).find((a) => a.is_authenticated && a.is_connected) ??
                    null,
                  known_servers: res.known_servers ?? prev.known_servers,
                }
              : prev
          );
        }

        setAddAccountError(
          res.error_message || 'Unable to authenticate this MT5 account on the selected terminal.'
        );
      } finally {
        setAddPassword('');
        setShowAddPassword(false);
        if (authReqSeqRef.current === seq) {
          activeReqIdsRef.current.auth = undefined;
          setAddingAccount(false);
        }
      }
    },
    [
      activatingAccountKey,
      addCustomServer,
      addLoginInput,
      addPassword,
      addServerChoice,
      addingAccount,
      cancelInFlight,
      inspectingAccount,
      selectedTerminal,
    ]
  );

  const runActiveChartDetection = useCallback(
    async (terminal: Mt5TerminalInstance, account: Mt5AccountRecord | null) => {
      if (isImportingRef.current) return;
      cancelInFlight('chart');
      resetImportState();
      const seq = ++chartReqSeqRef.current;
      const reqId = mt5DiscoveryService.createRequestId('chart');
      activeReqIdsRef.current.chart = reqId;

      setDetectingChart(true);
      const res = await mt5DiscoveryService.detectActiveChart(
        terminal.exe_path,
        account?.login ?? null,
        account?.server ?? null,
        reqId
      );
      if (chartReqSeqRef.current !== seq || res.cancelled) return;

      activeReqIdsRef.current.chart = undefined;
      setDetectingChart(false);
      setChartResult(res);

      if (res.account_disconnected || res.status === 'disconnected') {
        const disconnectedKey = account ? getAccountKey(account) : null;
        setSelectedAccount((prev) =>
          prev
            ? { ...prev, is_connected: false, is_authenticated: false }
            : prev
        );
        if (disconnectedKey) {
          setInspectionResult((prev) =>
            prev
              ? {
                  ...prev,
                  broker_connected: false,
                  active_account: null,
                  accounts: prev.accounts.map((a) =>
                    getAccountKey(a) === disconnectedKey
                      ? { ...a, is_connected: false, is_authenticated: false }
                      : a
                  ),
                }
              : prev
          );
        }
      }
    },
    [cancelInFlight, resetImportState]
  );

  // Track unmount so in-flight imports cancel cleanly and stale events never mutate unmounted state.
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      const runningId = activeImportIdRef.current;
      if (runningId && isImportingRef.current) {
        activeImportIdRef.current = null;
        isImportingRef.current = false;
        void window.mt5DataAPI?.cancelImport(runningId).catch(() => {});
      }
    };
  }, []);

  // Trigger initial environment discovery when opened; cancel & clean up when closed
  useEffect(() => {
    if (!isOpen) return;

    const timer = window.setTimeout(() => {
      void runEnvironmentCheck();
    }, 0);

    return () => {
      window.clearTimeout(timer);
      envReqSeqRef.current += 1;
      accountReqSeqRef.current += 1;
      authReqSeqRef.current += 1;
      chartReqSeqRef.current += 1;
      cancelInFlight();
    };
  }, [isOpen, runEnvironmentCheck, cancelInFlight]);

  const handleClose = () => {
    if (isImportingRef.current) {
      const runningId = activeImportIdRef.current;
      if (runningId) {
        cancelBeforeInvokeRef.current = true;
        activeImportIdRef.current = null;
        isImportingRef.current = false;
        void window.mt5DataAPI?.cancelImport(runningId).catch(() => {});
      }
      setIsImporting(false);
    }
    envReqSeqRef.current += 1;
    accountReqSeqRef.current += 1;
    authReqSeqRef.current += 1;
    chartReqSeqRef.current += 1;
    cancelInFlight();
    resetAccountActionState();
    resetImportState();
    setStep(1);
    setSelectedTerminal(null);
    setInspectionResult(null);
    setSelectedAccount(null);
    setChartResult(null);
    onClose();
  };

  const resetAndCloseWizard = useCallback(() => {
    resetAccountActionState();
    resetImportState();
    setStep(1);
    setSelectedTerminal(null);
    setInspectionResult(null);
    setSelectedAccount(null);
    setChartResult(null);
    onClose();
  }, [onClose, resetAccountActionState, resetImportState]);

  if (!isOpen) return null;

  const isPythonReady = Boolean(envResult?.python_installed);
  const isMt5PkgReady = Boolean(envResult?.mt5_library_installed);
  const terminals = envResult?.terminals ?? [];
  const hasTerminals = terminals.length > 0;
  const allPrereqsMet = isPythonReady && isMt5PkgReady && hasTerminals;

  const isAccountBusy =
    inspectingAccount || activatingAccountKey !== null || addingAccount;

  const isVerifiedAccountReady = Boolean(
    selectedTerminal &&
      inspectionResult?.terminal_verified &&
      selectedAccount &&
      selectedAccount.is_authenticated &&
      selectedAccount.is_connected &&
      !isAccountBusy
  );

  const knownServers = inspectionResult?.known_servers ?? [];

  const handleSelectTerminal = (terminal: Mt5TerminalInstance) => {
    if (selectedTerminal?.id !== terminal.id) {
      // Cancel stale requests so results from one terminal never leak into another
      accountReqSeqRef.current += 1;
      authReqSeqRef.current += 1;
      chartReqSeqRef.current += 1;
      cancelInFlight('account');
      cancelInFlight('auth');
      cancelInFlight('chart');
      resetAccountActionState();
      setInspectionResult(null);
      setSelectedAccount(null);
      setChartResult(null);
    }
    setSelectedTerminal(terminal);
  };

  const handleSelectAccountRow = (account: Mt5AccountRecord) => {
    if (isAccountBusy) return;
    const nextKey = getAccountKey(account);
    const prevKey = selectedAccount ? getAccountKey(selectedAccount) : null;
    if (prevKey !== nextKey) {
      setSavedPassword('');
      setShowSavedPassword(false);
      setPasswordPromptKey(null);
      setChartResult(null);
    }
    setSelectedAccount(account);
  };

  const handleOpenAddAccount = () => {
    if (isAccountBusy) return;
    setAddAccountError(null);
    setAddPassword('');
    setShowAddPassword(false);
    setAddServerChoice(knownServers.length > 0 ? knownServers[0] : CUSTOM_SERVER_OPTION);
    setShowAddAccount(true);
  };

  const handleCloseAddAccount = () => {
    if (addingAccount) {
      authReqSeqRef.current += 1;
      cancelInFlight('auth');
      setAddingAccount(false);
    }
    setAddPassword('');
    setShowAddPassword(false);
    setAddAccountError(null);
    setShowAddAccount(false);
  };

  const handleContinueFromStep1 = () => {
    if (!allPrereqsMet || checkingEnv) return;
    setStep(2);
  };

  const handleContinueFromStep2 = () => {
    if (!selectedTerminal) return;
    setStep(3);
    void runTerminalInspection(selectedTerminal);
  };

  const handleContinueFromStep3 = () => {
    if (!selectedTerminal || !isVerifiedAccountReady) return;
    setStep(4);
    void runActiveChartDetection(selectedTerminal, selectedAccount);
  };

  const handleStartImport = async () => {
    if (
      isImportingRef.current ||
      isCancellingImport ||
      !selectedTerminal ||
      !selectedAccount
    ) {
      return;
    }

    const mt5DataAPI = window.mt5DataAPI;
    if (
      !mt5DataAPI ||
      typeof mt5DataAPI.importChartData !== 'function' ||
      typeof mt5DataAPI.onImportProgress !== 'function' ||
      typeof mt5DataAPI.cancelImport !== 'function'
    ) {
      setImportError({
        code: 'BRIDGE_MISSING',
        message: 'Desktop Electron MT5 data import bridge is unavailable in this environment.',
      });
      return;
    }

    const nextImportId = createImportId();
    isImportingRef.current = true;
    activeImportIdRef.current = nextImportId;
    cancelBeforeInvokeRef.current = false;
    setShowImportScreen(true);
    setIsImporting(true);
    setIsCancellingImport(false);
    setImportError(null);
    setImportCancelledMessage(null);

    const reqId = mt5DiscoveryService.createRequestId('chart_recheck');
    try {
      await executeImportWorkflow(
        {
          selectedTerminal,
          terminalVerified: Boolean(inspectionResult?.terminal_verified),
          brokerConnected: Boolean(inspectionResult?.broker_connected),
          selectedAccount,
          chartResult,
        },
        {
          mt5DataAPI,
          revalidateChart: () =>
            mt5DiscoveryService.detectActiveChart(
              selectedTerminal.exe_path,
              selectedAccount.login,
              selectedAccount.server,
              reqId
            ),
          onChartUpdated: (freshChart) => {
            if (!unmountedRef.current) {
              setChartResult(freshChart);
            }
          },
          onProgressUpdate: (progress) => {
            if (!unmountedRef.current) {
              setImportProgress(progress);
            }
          },
          onSuccessHandoff: async (handoff) => {
            if (unmountedRef.current) return;
            try {
              validateAndPrepareVelaDataset(handoff);
            } catch (prepErr) {
              setImportError({
                code: 'INVALID_HANDOFF',
                message:
                  prepErr instanceof Error
                    ? prepErr.message
                    : 'Verified historical dataset failed validation for charting.',
              });
              return;
            }
            const accepted = onCompleteImport ? await onCompleteImport(handoff) : true;
            if (accepted === false) {
              setImportError({
                code: 'INVALID_HANDOFF',
                message: 'Verified historical dataset failed workspace handoff validation.',
              });
              return;
            }
            // Task 1 Fix A: Close import screen IMMEDIATELY after verified DB handoff
            // so Vela's native loading animation appears inside the chart workspace.
            resetAndCloseWizard();
          },
          onError: (message, code) => {
            if (!unmountedRef.current) {
              setImportError({ code, message });
            }
          },
          onCancelled: (message) => {
            if (!unmountedRef.current) {
              setImportCancelledMessage(message);
            }
          },
          isDisposed: () => unmountedRef.current,
          shouldAbort: () => cancelBeforeInvokeRef.current,
        },
        { importId: nextImportId }
      );
    } finally {
      isImportingRef.current = false;
      activeImportIdRef.current = null;
      if (!unmountedRef.current) {
        setIsImporting(false);
        setIsCancellingImport(false);
      }
    }
  };

  const handleCancelImport = async () => {
    const targetId = activeImportIdRef.current;
    if (!targetId || isCancellingImport) return;
    cancelBeforeInvokeRef.current = true;
    setIsCancellingImport(true);
    try {
      await window.mt5DataAPI?.cancelImport(targetId);
    } catch {
      // Final cancellation state will still be settled via stream close/result or error.
    }
  };

  const handleStepBack = () => {
    if (isImporting) return;
    if (step === 4) {
      chartReqSeqRef.current += 1;
      cancelInFlight('chart');
      resetImportState();
      setStep(3);
    } else if (step === 3) {
      accountReqSeqRef.current += 1;
      authReqSeqRef.current += 1;
      cancelInFlight('account');
      cancelInFlight('auth');
      resetAccountActionState();
      setStep(2);
    } else if (step === 2) {
      setStep(1);
    }
  };

  const resolvedReadiness = evaluateImportReadiness({
    selectedTerminal,
    terminalVerified: Boolean(inspectionResult?.terminal_verified),
    brokerConnected: Boolean(inspectionResult?.broker_connected),
    selectedAccount,
    chartResult,
    isBusy: isAccountBusy || detectingChart,
    isImporting,
    hasCompletedImport: false,
  });

  if (showImportScreen) {
    const importView = (
      <div className="absolute inset-0 z-30 flex flex-col overflow-hidden">
        <Mt5ImportScreen
          symbol={resolvedReadiness.exactSymbol || chartResult?.chart?.symbol || 'Unknown'}
          timeframe={resolvedReadiness.canonicalTimeframe || chartResult?.chart?.timeframe || 'Unknown'}
          accountLogin={selectedAccount?.login ?? null}
          accountServer={selectedAccount?.server ?? null}
          isImporting={isImporting}
          isCancelling={isCancellingImport}
          importProgress={importProgress}
          importError={importError}
          importCancelledMessage={importCancelledMessage}
          onCancelImport={() => void handleCancelImport()}
          onRetryImport={() => void handleStartImport()}
          onBackToConfirmation={() => {
            resetImportState();
          }}
        />
      </div>
    );

    if (importContainerEl) {
      return createPortal(importView, importContainerEl);
    }
    return importView;
  }

  return (
    <div
      className="fixed top-8 inset-x-0 bottom-0 z-50 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => {
        if (!isImporting) {
          handleClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="MetaTrader 5 Setup Wizard"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl bg-surface border border-border-sub rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
      >
        {/* Header & 4-Step Stepper */}
        <div className="px-6 py-4 border-b border-border-sub bg-surface flex flex-col gap-4 shrink-0">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-accent/15 text-accent flex items-center justify-center">
                <Plug className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-txt-primary">
                  MetaTrader 5 Discovery &amp; Setup Wizard
                </h3>
                <p className="text-[11px] text-txt-muted">
                  Detect MT5 installations, verify terminal &amp; account, and inspect the active chart
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleClose}
              className="p-1.5 rounded-lg text-txt-muted hover:text-txt-primary hover:bg-surface-active cursor-pointer"
              title="Close Setup Wizard"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-4 gap-2">
            {STEPS.map((s) => {
              const active = step === s.id;
              const completed = step > s.id;
              return (
                <div
                  key={s.id}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-semibold ${
                    active
                      ? 'bg-accent/10 border-accent text-txt-primary'
                      : completed
                      ? 'bg-surface-active border-border-def text-emerald-400'
                      : 'bg-surface-elevated border-border-sub text-txt-muted'
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0 ${
                      active
                        ? 'bg-accent text-white'
                        : completed
                        ? 'bg-emerald-500/20 text-emerald-400'
                        : 'bg-surface-active text-txt-muted'
                    }`}
                  >
                    {completed ? <Check className="w-3 h-3 stroke-[3]" /> : s.id}
                  </span>
                  <span className="truncate">{s.title}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Body */}
        <div className="p-6 flex-1 min-h-0 overflow-y-auto text-xs">
          {/* ================= STEP 1: SYSTEM REQUIREMENTS ================= */}
          {step === 1 && (
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-bold text-txt-primary">System Prerequisites</h4>
                  <p className="text-xs text-txt-muted mt-0.5">
                    Verify Python runtime, MetaTrader5 package, and MT5 application detection.
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {envResult && !allPrereqsMet && (
                    <button
                      type="button"
                      onClick={() => void handleAutoSetupAll()}
                      disabled={runningAutoSetup || installingPython || installingMt5Lib || installingMt5App || checkingEnv}
                      className="text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors bg-accent text-white hover:bg-accent/90 px-3 py-1.5 rounded-lg shrink-0"
                    >
                      {runningAutoSetup ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          <span>Setting up…</span>
                        </>
                      ) : (
                        <span>Set Up Automatically</span>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void runEnvironmentCheck()}
                    disabled={checkingEnv || runningAutoSetup || installingPython || installingMt5Lib || installingMt5App}
                    className="text-xs text-accent hover:text-accent font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors bg-accent/10 hover:bg-accent/20 border border-accent/30 px-3 py-1.5 rounded-lg shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${checkingEnv ? 'animate-spin' : ''}`} />
                    <span>{checkingEnv ? 'Scanning...' : 'Re-check'}</span>
                  </button>
                </div>
              </div>

              {(runningAutoSetup || installingPython || installingMt5Lib || installingMt5App) && setupProgress && (
                <div className="bg-accent/10 border border-accent/25 rounded-xl p-3 flex flex-col gap-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-txt-primary flex items-center gap-2">
                      <RefreshCw className="w-3.5 h-3.5 text-accent animate-spin" />
                      <span>{setupProgress.message}</span>
                    </span>
                    {setupProgress.stage === 'downloading' && setupProgress.percent > 0 && (
                      <span className="font-mono text-[11px] text-accent">{setupProgress.percent}%</span>
                    )}
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-surface-active overflow-hidden">
                    <div
                      className={`h-full rounded-full bg-accent transition-all duration-200 ${
                        setupProgress.stage === 'installing' && setupProgress.percent === 100
                          ? 'animate-pulse'
                          : ''
                      }`}
                      style={{
                        width: `${Math.max(8, Math.min(100, setupProgress.percent || 15))}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {checkingEnv && !envResult ? (
                <div className="bg-surface-elevated border border-border-sub rounded-xl p-8 flex flex-col items-center justify-center gap-3">
                  <RefreshCw className="w-6 h-6 text-accent animate-spin" />
                  <span className="text-xs text-txt-muted">
                    Scanning Windows registry, program directories, and MT5 profiles...
                  </span>
                </div>
              ) : (
                <div className="bg-surface-elevated border border-border-sub rounded-xl p-4 flex flex-col gap-3.5">
                  {/* 1. Python Runtime */}
                  <div className="flex items-center justify-between text-xs py-1">
                    <div className="flex items-center gap-3">
                      <div
                        className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                          isPythonReady
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : 'bg-rose-500/15 text-rose-400'
                        }`}
                      >
                        {isPythonReady ? (
                          <Check className="w-4 h-4 stroke-[2.5]" />
                        ) : (
                          <X className="w-4 h-4 stroke-[2.5]" />
                        )}
                      </div>
                      <div>
                        <div className="text-txt-primary font-medium flex items-center gap-2">
                          <span>Python Runtime</span>
                          {isPythonReady && envResult?.python_version && (
                            <span className="font-mono text-[11px] text-txt-secondary bg-surface-active px-1.5 py-0.5 rounded">
                              {envResult.python_version}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-txt-muted mt-0.5">
                          {isPythonReady
                            ? 'Valid 64-bit Python environment is ready'
                            : installingPython
                            ? 'Downloading and installing Python 3.12 silently…'
                            : 'Click Install Python to set this up automatically'}
                        </p>
                        {!isPythonReady && pythonInstallError && (
                          <p className="text-[11px] text-rose-400 mt-1">{pythonInstallError}</p>
                        )}
                      </div>
                    </div>

                    {!isPythonReady && (
                      <button
                        type="button"
                        disabled={installingPython || runningAutoSetup}
                        onClick={() => void handleInstallPython()}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 shrink-0 ${
                          installingPython || runningAutoSetup
                            ? 'bg-surface-active border-border-sub text-txt-muted cursor-not-allowed opacity-60'
                            : 'bg-accent/15 border-accent/30 text-accent hover:bg-accent/25 cursor-pointer'
                        }`}
                      >
                        {installingPython ? (
                          <>
                            <RefreshCw className="w-3 h-3 animate-spin" />
                            <span>Installing…</span>
                          </>
                        ) : (
                          <span>Install Python</span>
                        )}
                      </button>
                    )}
                  </div>

                  <div className="h-[1px] bg-border-sub" />

                  {/* 2. MetaTrader5 Library */}
                  <div className="flex items-center justify-between text-xs py-1">
                    <div className="flex items-center gap-3">
                      <div
                        className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                          isMt5PkgReady
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : 'bg-rose-500/15 text-rose-400'
                        }`}
                      >
                        {isMt5PkgReady ? (
                          <Check className="w-4 h-4 stroke-[2.5]" />
                        ) : (
                          <X className="w-4 h-4 stroke-[2.5]" />
                        )}
                      </div>
                      <div>
                        <div className="text-txt-primary font-medium flex items-center gap-2">
                          <span>MetaTrader5 Python Package</span>
                          {isMt5PkgReady && envResult?.mt5_library_version && (
                            <span className="font-mono text-[11px] text-txt-secondary bg-surface-active px-1.5 py-0.5 rounded">
                              {envResult.mt5_library_version}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-txt-muted mt-0.5">
                          {isMt5PkgReady
                            ? 'Official MetaTrader5 library is installed and loadable'
                            : installingMt5Lib
                            ? 'Downloading and installing MetaTrader5 automatically…'
                            : isPythonReady
                            ? 'Click Install Library to set this up automatically'
                            : 'Install Python first, then click Install Library'}
                        </p>
                        {!isMt5PkgReady && mt5LibInstallError && (
                          <p className="text-[11px] text-rose-400 mt-1">{mt5LibInstallError}</p>
                        )}
                      </div>
                    </div>

                    {!isMt5PkgReady && (
                      <button
                        type="button"
                        disabled={!isPythonReady || installingMt5Lib}
                        onClick={() => void handleInstallMt5Library()}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 shrink-0 ${
                          !isPythonReady || installingMt5Lib
                            ? 'bg-surface-active border-border-sub text-txt-muted cursor-not-allowed opacity-60'
                            : 'bg-accent/15 border-accent/30 text-accent hover:bg-accent/25 cursor-pointer'
                        }`}
                      >
                        {installingMt5Lib ? (
                          <>
                            <RefreshCw className="w-3 h-3 animate-spin" />
                            <span>Installing…</span>
                          </>
                        ) : (
                          <span>Install Library</span>
                        )}
                      </button>
                    )}
                  </div>

                  <div className="h-[1px] bg-border-sub" />

                  {/* 3. MT5 Installations & Terminals */}
                  <div className="flex items-center justify-between text-xs py-1">
                    <div className="flex items-center gap-3">
                      <div
                        className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                          hasTerminals
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : 'bg-rose-500/15 text-rose-400'
                        }`}
                      >
                        {hasTerminals ? (
                          <Check className="w-4 h-4 stroke-[2.5]" />
                        ) : (
                          <X className="w-4 h-4 stroke-[2.5]" />
                        )}
                      </div>
                      <div>
                        <div className="text-txt-primary font-medium flex items-center gap-2">
                          <span>MT5 Desktop Terminal</span>
                          {hasTerminals && (
                            <span className="text-[11px] font-semibold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                              {terminals.length} Detected
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-txt-muted mt-0.5">
                          {hasTerminals
                            ? `${envResult?.installations_count ?? terminals.length} installation(s) located across Windows registry, folders, and profiles`
                            : installingMt5App
                            ? 'Downloading and installing MetaTrader 5 (approve the Windows prompt if shown)…'
                            : 'Click Install MT5 to download and install MetaTrader 5 automatically'}
                        </p>
                        {!hasTerminals && mt5AppInstallError && (
                          <p className="text-[11px] text-rose-400 mt-1">{mt5AppInstallError}</p>
                        )}
                      </div>
                    </div>

                    {!hasTerminals && (
                      <button
                        type="button"
                        disabled={installingMt5App || runningAutoSetup}
                        onClick={() => void handleInstallMt5Terminal()}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 shrink-0 ${
                          installingMt5App || runningAutoSetup
                            ? 'bg-surface-active border-border-sub text-txt-muted cursor-not-allowed opacity-60'
                            : 'bg-accent/15 border-accent/30 text-accent hover:bg-accent/25 cursor-pointer'
                        }`}
                      >
                        {installingMt5App ? (
                          <>
                            <RefreshCw className="w-3 h-3 animate-spin" />
                            <span>Installing…</span>
                          </>
                        ) : (
                          <span>Install MT5</span>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {envResult?.error && (
                <div className="border border-rose-500/25 bg-rose-500/10 rounded-xl p-3.5 flex items-start gap-3">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <div className="text-xs">
                    <h4 className="font-semibold text-rose-300">Discovery Diagnostic Notice</h4>
                    <p className="text-txt-primary mt-0.5 leading-relaxed">{envResult.error}</p>
                  </div>
                </div>
              )}

              {!checkingEnv && envResult && (
                allPrereqsMet ? (
                  <div className="border border-emerald-500/25 bg-emerald-500/10 rounded-xl p-3.5 flex items-start gap-3">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <div className="text-xs">
                      <h4 className="font-semibold text-emerald-300">All Prerequisites Satisfied</h4>
                      <p className="text-txt-secondary mt-0.5 leading-relaxed">
                        Detected {terminals.length} MT5 terminal instance(s). Click Continue to
                        choose the target installation and profile.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="border border-amber-500/25 bg-amber-500/10 rounded-xl p-3.5 flex items-start gap-3">
                    <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <div className="text-xs">
                      <h4 className="font-semibold text-amber-300">Prerequisites Incomplete</h4>
                      <p className="text-txt-secondary mt-0.5 leading-relaxed">
                        Install or start the missing components marked above, then click{' '}
                        <span className="text-amber-200 font-medium">Re-check</span>.
                      </p>
                    </div>
                  </div>
                )
              )}

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={handleClose}
                  className="px-4 py-2.5 rounded-xl border border-border-def text-txt-muted hover:text-txt-primary hover:bg-surface-active text-xs font-semibold transition-colors cursor-pointer"
                >
                  Cancel
                </button>

                <button
                  type="button"
                  disabled={!allPrereqsMet || checkingEnv}
                  onClick={handleContinueFromStep1}
                  className={`px-5 py-2.5 rounded-xl font-semibold text-xs flex items-center gap-2 transition-all ${
                    allPrereqsMet && !checkingEnv
                      ? 'bg-accent hover:bg-accent/90 text-white shadow-lg shadow-accent/20 cursor-pointer'
                      : 'bg-surface-elevated border border-border-def text-txt-muted cursor-not-allowed opacity-60'
                  }`}
                >
                  <span>Continue</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* ================= STEP 2: TERMINAL SELECTION ================= */}
          {step === 2 && (
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-bold text-txt-primary">
                    Select MetaTrader 5 Terminal
                  </h4>
                  <p className="text-xs text-txt-muted mt-0.5">
                    Choose the exact installed MT5 terminal instance to inspect.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void runEnvironmentCheck()}
                  disabled={checkingEnv}
                  className="text-xs text-accent hover:text-accent font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 bg-accent/10 hover:bg-accent/20 border border-accent/30 px-3 py-1.5 rounded-lg shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingEnv ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              <div className="border border-border-sub bg-surface-elevated rounded-xl px-3.5 py-2.5 flex items-center justify-between text-xs text-txt-muted">
                <span>Discovered MT5 installations &amp; profiles:</span>
                <span className="font-semibold text-txt-primary">
                  {terminals.length} Terminal{terminals.length === 1 ? '' : 's'} Available
                </span>
              </div>

              <div className="flex flex-col gap-2 max-h-[270px] overflow-y-auto pr-1">
                {terminals.map((term) => {
                  const isSelected = selectedTerminal?.id === term.id;
                  return (
                    <div
                      key={term.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleSelectTerminal(term)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleSelectTerminal(term);
                        }
                      }}
                      className={`p-3.5 rounded-xl border transition-all cursor-pointer flex items-center justify-between ${
                        isSelected
                          ? 'border-accent bg-accent/10 shadow-sm shadow-accent/10'
                          : 'border-border-sub bg-surface-elevated hover:border-border-def hover:bg-surface-active'
                      }`}
                    >
                      <div className="flex items-center gap-3.5 min-w-0 flex-1 mr-3">
                        <div
                          className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
                            isSelected
                              ? 'bg-accent/15 text-accent'
                              : 'bg-surface-active text-txt-muted'
                          }`}
                        >
                          <Monitor className="w-5 h-5" />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-bold text-txt-primary truncate">
                              {term.name}
                            </span>
                            <span
                              className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                                term.is_running
                                  ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/25'
                                  : 'text-txt-muted bg-surface-active border-border-def'
                              }`}
                            >
                              {term.is_running ? 'Running' : 'Not Running'}
                            </span>
                            {term.is_portable && (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/25">
                                Portable
                              </span>
                            )}
                          </div>
                          <div
                            className="flex items-center gap-1.5 text-[11px] text-txt-muted mt-1 truncate font-mono"
                            title={term.exe_path}
                          >
                            <Folder className="w-3 h-3 shrink-0" />
                            <span className="truncate">{term.exe_path}</span>
                          </div>
                          {term.data_path && (
                            <div
                              className="text-[10px] text-txt-muted mt-0.5 truncate font-mono"
                              title={term.data_path}
                            >
                              Data: {term.data_path}
                            </div>
                          )}
                        </div>
                      </div>

                      {isSelected ? (
                        <div className="w-5 h-5 rounded-full bg-accent text-white flex items-center justify-center shrink-0">
                          <Check className="w-3.5 h-3.5 stroke-[3]" />
                        </div>
                      ) : (
                        <div className="w-5 h-5 rounded-full border border-border-def shrink-0" />
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={handleStepBack}
                  className="px-4 py-2.5 rounded-xl border border-border-def text-txt-muted hover:text-txt-primary hover:bg-surface-active text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>

                <button
                  type="button"
                  disabled={!selectedTerminal}
                  onClick={handleContinueFromStep2}
                  className={`px-5 py-2.5 rounded-xl font-semibold text-xs flex items-center gap-2 transition-all ${
                    selectedTerminal
                      ? 'bg-accent hover:bg-accent/90 text-white shadow-lg shadow-accent/20 cursor-pointer'
                      : 'bg-surface-elevated border border-border-def text-txt-muted cursor-not-allowed opacity-60'
                  }`}
                >
                  <span>Verify Terminal &amp; Account</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* ================= STEP 3: ACCOUNT SELECTION, ACTIVATION & ADD ACCOUNT ================= */}
          {step === 3 && (
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-bold text-txt-primary">
                    Select &amp; Authenticate MT5 Account
                  </h4>
                  <p className="text-xs text-txt-muted mt-0.5">
                    Choose an active or local profile on{' '}
                    <span className="text-txt-primary font-semibold">{selectedTerminal?.name}</span>, or
                    log in to another account.
                  </p>
                </div>

                {selectedTerminal && (
                  <button
                    type="button"
                    disabled={isAccountBusy}
                    onClick={() => void runTerminalInspection(selectedTerminal)}
                    className="text-xs text-accent hover:text-accent font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 bg-accent/10 hover:bg-accent/20 border border-accent/30 px-3 py-1.5 rounded-lg shrink-0"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${inspectingAccount ? 'animate-spin' : ''}`}
                    />
                    <span>Refresh</span>
                  </button>
                )}
              </div>

              {inspectingAccount ? (
                <div className="border border-border-sub bg-surface-elevated rounded-xl p-8 flex flex-col items-center justify-center text-center gap-3">
                  <RefreshCw className="w-6 h-6 text-accent animate-spin" />
                  <span className="text-xs text-txt-muted">
                    Connecting to selected MT5 terminal and reading accounts...
                  </span>
                </div>
              ) : (
                <>
                  {inspectionResult?.error && !showAddAccount && (
                    <div className="border border-rose-500/30 bg-rose-500/10 rounded-xl p-3.5 flex items-start gap-3 text-xs text-rose-300">
                      <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold text-rose-200">
                          Account Inspection Warning
                        </div>
                        <p className="mt-0.5 leading-relaxed">{inspectionResult.error}</p>
                      </div>
                    </div>
                  )}

                  {showAddAccount ? (
                    <form
                      onSubmit={(e) => void handleSubmitAddAccount(e)}
                      className="border border-border-def bg-surface-elevated rounded-xl p-4 flex flex-col gap-3.5"
                    >
                      <div className="flex items-center justify-between border-b border-border-sub pb-2.5">
                        <div className="flex items-center gap-2">
                          <KeyRound className="w-4 h-4 text-accent" />
                          <h5 className="text-xs font-bold text-txt-primary">
                            Add &amp; Authenticate MT5 Account
                          </h5>
                        </div>
                        <button
                          type="button"
                          onClick={handleCloseAddAccount}
                          className="text-[11px] font-semibold text-txt-muted hover:text-txt-primary cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>

                      {addAccountError && (
                        <div className="border border-rose-500/30 bg-rose-500/10 rounded-lg p-2.5 flex items-start gap-2 text-xs text-rose-300">
                          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                          <span className="leading-relaxed">{addAccountError}</span>
                        </div>
                      )}

                      <div className="flex flex-col gap-1.5">
                        <label
                          htmlFor="mt5-add-server"
                          className="text-[11px] font-semibold text-txt-secondary"
                        >
                          Broker Server
                        </label>
                        {knownServers.length > 0 ? (
                          <select
                            id="mt5-add-server"
                            value={addServerChoice}
                            disabled={addingAccount}
                            onChange={(e) => {
                              setAddServerChoice(e.target.value);
                              setAddAccountError(null);
                            }}
                            className="w-full rounded-lg border border-border-def bg-surface-elevated px-3 py-2 text-xs text-txt-primary focus:border-accent focus:outline-none disabled:opacity-60"
                          >
                            {knownServers.map((srv) => (
                              <option key={srv} value={srv}>
                                {srv}
                              </option>
                            ))}
                            <option value={CUSTOM_SERVER_OPTION}>
                              Other / Enter Custom Server...
                            </option>
                          </select>
                        ) : null}

                        {(knownServers.length === 0 ||
                          addServerChoice === CUSTOM_SERVER_OPTION) && (
                          <input
                            id="mt5-add-custom-server"
                            type="text"
                            value={addCustomServer}
                            disabled={addingAccount}
                            onChange={(e) => {
                              setAddCustomServer(e.target.value);
                              setAddAccountError(null);
                            }}
                            placeholder="Exact MT5 broker server name (e.g. from your terminal)"
                            className="w-full rounded-lg border border-border-def bg-surface-elevated px-3 py-2 text-xs text-txt-primary placeholder-[#5b6579] focus:border-accent focus:outline-none disabled:opacity-60"
                          />
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="flex flex-col gap-1.5">
                          <label
                            htmlFor="mt5-add-login"
                            className="text-[11px] font-semibold text-txt-secondary"
                          >
                            Account Login ID
                          </label>
                          <input
                            id="mt5-add-login"
                            type="text"
                            inputMode="numeric"
                            autoComplete="off"
                            value={addLoginInput}
                            disabled={addingAccount}
                            onChange={(e) => {
                              setAddLoginInput(e.target.value);
                              setAddAccountError(null);
                            }}
                            placeholder="e.g. 50123456"
                            className="w-full rounded-lg border border-border-def bg-surface-elevated px-3 py-2 text-xs font-mono text-txt-primary placeholder-[#5b6579] focus:border-accent focus:outline-none disabled:opacity-60"
                          />
                        </div>

                        <div className="flex flex-col gap-1.5">
                          <label
                            htmlFor="mt5-add-password"
                            className="text-[11px] font-semibold text-txt-secondary"
                          >
                            Trading Password
                          </label>
                          <div className="relative">
                            <input
                              id="mt5-add-password"
                              type={showAddPassword ? 'text' : 'password'}
                              autoComplete="off"
                              value={addPassword}
                              disabled={addingAccount}
                              onChange={(e) => {
                                setAddPassword(e.target.value);
                                setAddAccountError(null);
                              }}
                              placeholder="Enter MT5 password"
                              className="w-full rounded-lg border border-border-def bg-surface-elevated pl-3 pr-9 py-2 text-xs text-txt-primary placeholder-[#5b6579] focus:border-accent focus:outline-none disabled:opacity-60"
                            />
                            <button
                              type="button"
                              disabled={addingAccount}
                              onClick={() => setShowAddPassword((v) => !v)}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-txt-muted hover:text-txt-primary cursor-pointer"
                              aria-label={showAddPassword ? 'Hide password' : 'Show password'}
                            >
                              {showAddPassword ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between pt-1">
                        <span className="text-[11px] text-txt-muted">
                          Credentials stay strictly in memory and are cleared immediately after login.
                        </span>
                        <button
                          type="submit"
                          disabled={addingAccount}
                          className="px-4 py-2 rounded-lg bg-accent hover:bg-accent/90 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
                        >
                          {addingAccount ? (
                            <>
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              <span>Authenticating...</span>
                            </>
                          ) : (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Authenticate &amp; Connect</span>
                            </>
                          )}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className="flex flex-col gap-2 max-h-[260px] overflow-y-auto pr-1">
                        {!inspectionResult || inspectionResult.accounts.length === 0 ? (
                          <div className="border border-dashed border-border-sub bg-surface-elevated rounded-xl p-6 text-center text-xs text-txt-muted">
                            No authenticated or local profile accounts discovered for{' '}
                            <span className="text-txt-primary font-medium">{selectedTerminal?.name}</span>
                            . Use <span className="text-accent font-semibold">+ Add Account</span>{' '}
                            below to log in directly, or sign in inside MT5 and click Refresh.
                          </div>
                        ) : (
                          inspectionResult.accounts.map((acc) => {
                            const accKey = getAccountKey(acc);
                            const isSelected =
                              selectedAccount?.login === acc.login &&
                              selectedAccount?.server === acc.server;
                            const isActivating = activatingAccountKey === accKey;
                            const failedInfo = failedAccountStates[accKey];
                            const isConnected = acc.is_authenticated && acc.is_connected;

                            let uiStatus: Mt5AccountUiStatus = 'disconnected';
                            if (isActivating) {
                              uiStatus = 'activating';
                            } else if (isConnected) {
                              uiStatus = 'connected';
                            } else if (failedInfo) {
                              uiStatus = 'auth_failed';
                            } else if (
                              acc.source === 'common_ini' ||
                              acc.source === 'local_metadata'
                            ) {
                              uiStatus = 'local_profile';
                            }

                            const showInlinePrompt =
                              isSelected && !isConnected && passwordPromptKey === accKey;

                            return (
                              <div
                                key={accKey}
                                role="button"
                                tabIndex={isAccountBusy ? -1 : 0}
                                aria-pressed={isSelected}
                                aria-disabled={isAccountBusy}
                                data-account-login={acc.login}
                                onClick={() => handleSelectAccountRow(acc)}
                                onKeyDown={(e) => {
                                  if (
                                    e.target === e.currentTarget &&
                                    (e.key === 'Enter' || e.key === ' ')
                                  ) {
                                    e.preventDefault();
                                    handleSelectAccountRow(acc);
                                  }
                                }}
                                className={`p-3.5 rounded-xl border transition-all flex flex-col gap-2.5 ${
                                  isAccountBusy && !isActivating
                                    ? 'opacity-60 cursor-not-allowed'
                                    : 'cursor-pointer'
                                } ${
                                  isSelected && isConnected
                                    ? 'border-emerald-500/60 bg-emerald-500/10 shadow-sm shadow-emerald-500/10'
                                    : isSelected
                                    ? 'border-accent bg-accent/10 shadow-sm shadow-accent/10'
                                    : 'border-border-sub bg-surface-elevated hover:border-border-def hover:bg-surface-active'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-3">
                                  <div className="flex items-center gap-3 min-w-0 flex-1">
                                    <div
                                      className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                                        uiStatus === 'connected'
                                          ? 'bg-emerald-500/15 text-emerald-400'
                                          : uiStatus === 'activating'
                                          ? 'bg-accent/20 text-accent'
                                          : uiStatus === 'auth_failed'
                                          ? 'bg-rose-500/15 text-rose-400'
                                          : isSelected
                                          ? 'bg-accent/15 text-accent'
                                          : 'bg-surface-active text-txt-muted'
                                      }`}
                                    >
                                      {uiStatus === 'activating' ? (
                                        <RefreshCw className="w-4 h-4 animate-spin" />
                                      ) : (
                                        <User className="w-4 h-4" />
                                      )}
                                    </div>

                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span className="font-mono font-bold text-txt-primary text-sm">
                                          {acc.login}
                                        </span>
                                        {acc.trade_mode && (
                                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-accent/15 text-accent border border-accent/30">
                                            {acc.trade_mode}
                                          </span>
                                        )}

                                        {uiStatus === 'activating' && (
                                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-accent/20 text-accent border border-accent/30">
                                            Activating...
                                          </span>
                                        )}
                                        {uiStatus === 'connected' && (
                                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/25">
                                            Connected &amp; Authenticated
                                          </span>
                                        )}
                                        {uiStatus === 'local_profile' && (
                                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-surface-active text-txt-secondary border border-border-def">
                                            Local Profile (Not Connected)
                                          </span>
                                        )}
                                        {uiStatus === 'auth_failed' && (
                                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
                                            Authentication Failed
                                          </span>
                                        )}
                                        {uiStatus === 'disconnected' && (
                                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                            Disconnected
                                          </span>
                                        )}
                                      </div>

                                      <div className="text-[11px] text-txt-secondary mt-0.5 truncate">
                                        {acc.server}
                                        {acc.company ? ` • ${acc.company}` : ''}
                                        {acc.name ? ` • ${acc.name}` : ''}
                                      </div>
                                    </div>
                                  </div>

                                  {isActivating ? (
                                    <RefreshCw className="w-4 h-4 text-accent animate-spin shrink-0" />
                                  ) : isSelected ? (
                                    <div
                                      className={`w-5 h-5 rounded-full text-txt-primary flex items-center justify-center shrink-0 ${
                                        isConnected ? 'bg-emerald-600' : 'bg-accent'
                                      }`}
                                    >
                                      <Check className="w-3.5 h-3.5 stroke-[3]" />
                                    </div>
                                  ) : (
                                    <div className="w-5 h-5 rounded-full border border-border-def shrink-0" />
                                  )}
                                </div>

                                {isSelected && !isConnected && selectedTerminal && (
                                  <div
                                    onClick={(e) => e.stopPropagation()}
                                    className="pt-2.5 border-t border-border-sub flex flex-col gap-2"
                                  >
                                    {failedInfo && (
                                      <div className="border border-rose-500/30 bg-rose-500/10 rounded-lg p-2.5 flex items-start gap-2 text-[11px] text-rose-300">
                                        <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                                        <span className="leading-relaxed">
                                          {failedInfo.message}
                                        </span>
                                      </div>
                                    )}

                                    {showInlinePrompt ? (
                                      <div className="flex flex-col gap-2 bg-surface-elevated border border-border-def rounded-lg p-2.5">
                                        <div className="text-[11px] font-semibold text-accent flex items-center justify-between">
                                          <span>
                                            Password Required for Account #{acc.login}
                                          </span>
                                          <button
                                            type="button"
                                            disabled={isActivating}
                                            onClick={() => {
                                              setPasswordPromptKey(null);
                                              setSavedPassword('');
                                              setShowSavedPassword(false);
                                            }}
                                            className="text-[10px] text-txt-muted hover:text-txt-primary cursor-pointer"
                                          >
                                            Dismiss
                                          </button>
                                        </div>
                                        <div className="flex items-center gap-2">
                                          <div className="relative flex-1">
                                            <input
                                              type={showSavedPassword ? 'text' : 'password'}
                                              autoComplete="off"
                                              value={savedPassword}
                                              disabled={isActivating}
                                              onChange={(e) => setSavedPassword(e.target.value)}
                                              onKeyDown={(e) => {
                                                if (e.key === 'Enter' && savedPassword.trim()) {
                                                  e.preventDefault();
                                                  void runAccountActivation(
                                                    selectedTerminal,
                                                    acc,
                                                    savedPassword
                                                  );
                                                }
                                              }}
                                              placeholder="Enter MT5 password"
                                              className="w-full rounded-lg border border-border-def bg-surface-elevated pl-2.5 pr-8 py-1.5 text-xs text-txt-primary placeholder-[#5b6579] focus:border-accent focus:outline-none disabled:opacity-60"
                                            />
                                            <button
                                              type="button"
                                              disabled={isActivating}
                                              onClick={() => setShowSavedPassword((v) => !v)}
                                              className="absolute right-2 top-1/2 -translate-y-1/2 text-txt-muted hover:text-txt-primary cursor-pointer"
                                              aria-label={
                                                showSavedPassword
                                                  ? 'Hide password'
                                                  : 'Show password'
                                              }
                                            >
                                              {showSavedPassword ? (
                                                <EyeOff className="w-3.5 h-3.5" />
                                              ) : (
                                                <Eye className="w-3.5 h-3.5" />
                                              )}
                                            </button>
                                          </div>

                                          <button
                                            type="button"
                                            disabled={isActivating || !savedPassword.trim()}
                                            onClick={() =>
                                              void runAccountActivation(
                                                selectedTerminal,
                                                acc,
                                                savedPassword
                                              )
                                            }
                                            className="px-3 py-1.5 rounded-lg bg-accent hover:bg-accent/90 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
                                          >
                                            {isActivating ? (
                                              <>
                                                <RefreshCw className="w-3 h-3 animate-spin" />
                                                <span>Activating...</span>
                                              </>
                                            ) : (
                                              <span>Connect &amp; Activate</span>
                                            )}
                                          </button>
                                        </div>
                                      </div>
                                    ) : (
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="text-[11px] text-txt-secondary">
                                          {isActivating
                                            ? 'Authenticating account in MT5...'
                                            : 'This profile is not connected yet. Activate to verify before proceeding.'}
                                        </span>
                                        <button
                                          type="button"
                                          disabled={isAccountBusy}
                                          onClick={() =>
                                            void runAccountActivation(selectedTerminal, acc)
                                          }
                                          className="px-3 py-1.5 rounded-lg bg-accent hover:bg-accent/90 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
                                        >
                                          {isActivating ? (
                                            <>
                                              <RefreshCw className="w-3 h-3 animate-spin" />
                                              <span>Activating...</span>
                                            </>
                                          ) : (
                                            <span>Activate Account</span>
                                          )}
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={isAccountBusy}
                        onClick={handleOpenAddAccount}
                        className="w-full py-2.5 px-3.5 rounded-xl border border-dashed border-border-def hover:border-accent/60 bg-surface-elevated hover:bg-accent/10 text-xs font-semibold text-accent hover:text-accent flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add Account</span>
                      </button>
                    </>
                  )}

                  <div className="border border-blue-500/25 bg-blue-500/10 rounded-xl p-3 flex items-start gap-2.5 text-[11px] text-blue-300">
                    <ShieldCheck className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                    <span>
                      Credentials are used strictly in memory to authenticate with the selected MT5
                      terminal and are never saved to disk or logged.
                    </span>
                  </div>
                </>
              )}

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={handleStepBack}
                  className="px-4 py-2.5 rounded-xl border border-border-def text-txt-muted hover:text-txt-primary hover:bg-surface-active text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>

                <button
                  type="button"
                  disabled={!isVerifiedAccountReady || isAccountBusy}
                  onClick={handleContinueFromStep3}
                  className={`px-5 py-2.5 rounded-xl font-semibold text-xs flex items-center gap-2 transition-all ${
                    isVerifiedAccountReady && !isAccountBusy
                      ? 'bg-accent hover:bg-accent/90 text-white shadow-lg shadow-accent/20 cursor-pointer'
                      : 'bg-surface-elevated border border-border-def text-txt-muted cursor-not-allowed opacity-60'
                  }`}
                >
                  <span>Detect Active Chart</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* ================= STEP 4: ACTIVE CHART & CONFIRMATION ================= */}
          {step === 4 && (
            <WizardStep4ConfirmationPanel
              selectedTerminal={selectedTerminal}
              terminalVerified={Boolean(inspectionResult?.terminal_verified)}
              brokerConnected={Boolean(inspectionResult?.broker_connected)}
              selectedAccount={selectedAccount}
              chartResult={chartResult}
              detectingChart={detectingChart}
              isAccountBusy={isAccountBusy}
              isImporting={isImporting}
              onRefreshDetection={() => {
                if (selectedTerminal) {
                  void runActiveChartDetection(selectedTerminal, selectedAccount);
                }
              }}
              onStepBack={handleStepBack}
              onStartImport={() => void handleStartImport()}
            />
          )}
        </div>
      </div>
    </div>
  );
};
