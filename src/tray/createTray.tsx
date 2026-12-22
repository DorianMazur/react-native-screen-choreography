import React, {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AccessibilityInfo,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import type { ColorValue, ViewStyle } from 'react-native';
import {
  BottomSheetProvider,
  ModalBottomSheet,
  type BottomSheetProps,
} from '@swmansion/react-native-bottom-sheet';
import { PortalProvider } from 'react-native-teleport';
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useEvent,
  useSharedValue,
} from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { ChoreographyActionsContext } from '../core/ChoreographyContext';
import { ScreenIdContext } from '../core/screenIdContext';
import { ChoreographyProgressProvider } from '../core/ChoreographyProgressContext';
import {
  TrayChoreography,
  useTrayGeometry,
  useTraySharedTransition,
} from './TrayChoreography';
import { readTrayDeclaration } from './declarations';
import { useTrayKeyboard } from './useTrayKeyboard';
import { useTrayBottomOffset } from './useTrayBottomOffset';
import { useTraySheetArrival } from './useTraySheetArrival';
import { TrayTriggerSheet } from './TrayTriggerSheet';
import { useTrayNativeSheet } from './useTrayNativeSheet';
import { useTrayFocusEffect } from './useTrayFocusEffect';
import { TrayLayer } from './TrayLayer';
import { TrayHeaderLayer } from './TrayHeaderLayer';
import { animateTrayValue } from './animation';
import type { ResolvedTrayAnimation } from './animation';
import type { TrayScreenMap } from './declarations';
import type { TrayAction, TrayEntry, TrayStackState } from './stack';
import { createTrayStateStore } from './state';
import { TrayDiagnosticsContext } from './diagnostics';
import {
  DEFAULT_TRIGGER_ID,
  createTrayTriggerRegistry,
  measureTriggerNode,
  resolveTriggerAppearance,
  type MeasurableTriggerNode,
  type TrayTriggerRegistry,
  type TrayTriggerSnapshot,
} from './trigger';
import type {
  TrayFocusEffectOptions,
  TrayHeaderProps,
  TrayKeyboardState,
  TrayNavigation,
  TrayNavigationOptions,
  TrayParamList,
  TrayPresentOptions,
  TrayProviderProps,
  TrayRoute,
  TrayScreenDeclarationProps,
  TrayScreenProps,
  TrayStackProps,
  TrayState,
  TrayTriggerProps,
} from './types';

const DETENTS = [0, 'content'] as const;
const DEFAULT_BACKDROP_COLOR = 'rgba(0, 0, 0, 0.35)';
const DEFAULT_HEADER_HEIGHT = 56;
const HANDLE_HEIGHT = 14;
const CONTENT_FADE_END = 0.75;
const FULL_SCREEN_SLIDE_DISTANCE = 32;

/** Call outside render to preserve the provider and screen identities. */
export function createTray<P extends TrayParamList>() {
  const Context = createContext<TrayNavigation<P> | null>(null);
  const StateContext = createContext<ReturnType<
    typeof createTrayStateStore<P>
  > | null>(null);
  const ScreenContext = createContext<string | undefined>(undefined);
  const KeyboardContext = createContext<TrayKeyboardState | null>(null);
  const TriggerContext = createContext<TrayTriggerRegistry | null>(null);

  function useTray(): TrayNavigation<P> {
    const tray = useContext(Context);
    if (!tray)
      throw new Error('useTray must be used inside its Tray.Provider.');
    return tray;
  }

  function useTrayState<T>(selector: (state: TrayState<P>) => T): T {
    const store = useContext(StateContext);
    if (!store)
      throw new Error('useTrayState must be used inside its Tray.Provider.');
    const getSnapshot = useMemo(() => {
      let snapshot: TrayState<P> | undefined;
      let selected: T;
      return () => {
        const next = store.getSnapshot();
        if (next !== snapshot) {
          selected = selector(next);
          snapshot = next;
        }
        return selected;
      };
    }, [store, selector]);
    return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
  }

  /** Run an effect while this tray screen is current. Memoize it with useCallback. */
  function useFocusEffect(
    effect: React.EffectCallback,
    options?: TrayFocusEffectOptions
  ): void {
    useTrayFocusEffect(
      useContext(StateContext),
      useContext(ScreenContext),
      effect,
      options
    );
  }

  function useKeyboard(): TrayKeyboardState {
    const keyboard = useContext(KeyboardContext);
    const key = useContext(ScreenContext);
    if (!keyboard || key === undefined)
      throw new Error(
        'useKeyboard must be used inside a screen or custom header of its Tray.Provider.'
      );
    return keyboard;
  }

  function Stack(_props: TrayStackProps<P>): React.ReactElement | null {
    throw new Error('Tray.Stack must be a direct child of its Tray.Provider.');
  }

  function Screen<N extends keyof P & string>(
    _props: TrayScreenDeclarationProps<P, N>
  ): React.ReactElement | null {
    throw new Error('Tray.Screen must be declared inside its Tray.Stack.');
  }

  function Trigger({
    id = DEFAULT_TRIGGER_ID,
    style,
    borderRadius,
    backgroundColor,
    children,
  }: TrayTriggerProps) {
    const triggers = useContext(TriggerContext);
    if (!triggers)
      throw new Error('Tray.Trigger must be used inside its Tray.Provider.');
    const viewRef = useRef<React.ComponentRef<typeof View> | null>(null);
    const [token] = useState(() => Symbol(id));
    const latest = useRef({
      id,
      style,
      borderRadius,
      backgroundColor,
      children,
    });
    latest.current = { id, style, borderRadius, backgroundColor, children };
    useLayoutEffect(() => {
      return triggers.register(id, {
        token,
        capture: () => {
          const rect = measureTriggerNode(
            viewRef.current as unknown as MeasurableTriggerNode | null
          );
          if (!rect) return null;
          const current = latest.current;
          const appearance = resolveTriggerAppearance(
            current.style,
            current.children,
            current.borderRadius,
            current.backgroundColor
          );
          return {
            id: current.id,
            token,
            rect,
            borderRadius: appearance.borderRadius,
            backgroundColor: appearance.backgroundColor,
          };
        },
      });
    }, [triggers, id, token]);
    const surface = useSyncExternalStore(
      triggers.subscribe,
      () => triggers.getSurface(token),
      () => triggers.getSurface(token)
    );
    const ownStyle = StyleSheet.flatten(style);
    const fillHeight = ownStyle?.height != null && ownStyle.height !== 'auto';
    const opacity = ownStyle?.opacity ?? 1;
    // An absolutely positioned child starts inside the trigger's border.
    const leftBorder = ownStyle?.borderLeftWidth ?? ownStyle?.borderWidth ?? 0;
    const bottomBorder =
      ownStyle?.borderBottomWidth ?? ownStyle?.borderWidth ?? 0;
    const container = useAnimatedStyle(() => {
      const frame = surface?.value;
      if (!frame) return { opacity: 0 };
      return {
        ...frame,
        left: frame.left - leftBorder,
        bottom: frame.bottom - bottomBorder,
        opacity: 1,
      };
    });
    const visibility = useAnimatedStyle(() => ({
      opacity: surface && !surface.value ? 0 : opacity,
    }));
    return (
      <Animated.View
        ref={viewRef}
        collapsable={false}
        style={[style, surface && styles.activeTrigger, visibility]}
        pointerEvents={surface ? 'none' : undefined}
        accessibilityElementsHidden={!!surface}
        importantForAccessibility={surface ? 'no-hide-descendants' : 'auto'}
      >
        {surface && (
          <Animated.View
            pointerEvents="none"
            style={[styles.triggerSurface, container]}
          />
        )}
        <View style={fillHeight ? styles.fillHeight : undefined}>
          {children}
        </View>
      </Animated.View>
    );
  }

  function Provider({ children }: TrayProviderProps) {
    const declaration = readTrayDeclaration<P>(children, Stack, Screen);
    const diagnostics = useContext(TrayDiagnosticsContext);
    const [triggers] = useState(createTrayTriggerRegistry);
    const [store] = useState(() =>
      createTrayStateStore<P>(diagnostics?.dispatch, triggers.capture)
    );
    useLayoutEffect(() => {
      store.setObserver(diagnostics?.dispatch);
      return () => store.setObserver(undefined);
    }, [store, diagnostics?.dispatch]);
    const state = useSyncExternalStore(
      store.subscribe,
      store.getStackSnapshot,
      store.getStackSnapshot
    );
    const { dispatch } = store;
    const screens = useRef(declaration.screens);
    const lifecycleScreens = useRef(declaration.screens);
    const lifecycleCallbacks = useRef(declaration.options);
    for (const entry of [
      ...state.entries,
      ...(state.transition?.retained ?? []),
      ...state.queue,
      ...(state.preparation ? [state.preparation.command] : []),
    ]) {
      if (!('name' in entry)) continue;
      const next = declaration.screens[entry.name];
      if (!next)
        throw new Error(
          `Cannot remove tray screen "${entry.name}" while it is in use. Dismiss the tray first.`
        );
      if (next.component !== screens.current[entry.name]?.component)
        throw new Error(
          `Cannot change the component for tray screen "${entry.name}" while it is in use. Define components outside render.`
        );
    }
    useLayoutEffect(() => {
      // A batched native dismissal can release a declaration before its
      // lifecycle callbacks run. Keep it only until those events are delivered.
      lifecycleScreens.current = {
        ...lifecycleScreens.current,
        ...declaration.screens,
      };
      screens.current = declaration.screens;
      lifecycleCallbacks.current = declaration.options;
    });
    const { tray, bindNavigation } = useMemo(() => {
      const validate = (name: string, options?: TrayNavigationOptions) => {
        if (!Object.prototype.hasOwnProperty.call(screens.current, name))
          throw new Error(`Unknown tray screen: ${name}`);
        if (options && (!options.groupId || !options.groupId.trim()))
          throw new Error(
            'Tray shared transitions require a non-empty groupId.'
          );
      };
      const present = (
        name: string,
        params?: unknown,
        options?: TrayPresentOptions
      ) => {
        validate(name);
        Keyboard.dismiss();
        dispatch({
          type: 'present',
          name,
          params,
          ...(options?.trigger !== undefined
            ? { trigger: options.trigger }
            : {}),
        });
      };
      const destination =
        (type: 'push' | 'replace', sourceRouteKey?: string) =>
        (name: string, params?: unknown, options?: TrayNavigationOptions) => {
          validate(name, options);
          if (type !== 'push') Keyboard.dismiss();
          const accepted = dispatch({
            type,
            name,
            params,
            ...(type === 'push' && options ? { groupId: options.groupId } : {}),
            ...(sourceRouteKey !== undefined ? { sourceRouteKey } : {}),
          });
          if (type === 'push' && accepted) Keyboard.dismiss();
        };
      const actions: TrayNavigation<P> = {
        present: present as TrayNavigation<P>['present'],
        push: destination('push'),
        replace: destination('replace'),
        back: () => {
          Keyboard.dismiss();
          dispatch({ type: 'back' });
        },
        popToRoot: () => {
          Keyboard.dismiss();
          dispatch({ type: 'popToRoot' });
        },
        dismiss: () => {
          Keyboard.dismiss();
          dispatch({ type: 'dismiss' });
        },
      };
      return {
        tray: actions,
        bindNavigation: (key: string): TrayNavigation<P> => ({
          ...actions,
          push: destination('push', key),
        }),
      };
    }, [dispatch]);
    const isPresented = state.phase !== 'closed';
    const activeTrigger = isPresented ? (state.triggerSnapshot ?? null) : null;

    useEffect(() => {
      // A child effect may have dispatched again before this effect runs.
      // Wait for that state to commit before delivering its lifecycle events.
      if (store.getStackSnapshot() !== state) return;
      const eventScreens = lifecycleScreens.current;
      lifecycleScreens.current = screens.current;
      for (const event of store.takeLifecycleEvents()) {
        if (event.type === 'onDismiss') {
          lifecycleCallbacks.current.onDismiss?.();
          continue;
        }
        const callback = lifecycleCallbacks.current[event.type];
        if (!callback) continue;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { component: _component, ...options } =
          eventScreens[event.route.name]!;
        callback({ route: event.route, options });
      }
    });

    const handleAccessibilityEscape = useCallback(() => {
      if (
        !lifecycleCallbacks.current.dismissDisabled ||
        store.getStackSnapshot().entries.length > 1
      )
        tray.back();
    }, [tray, store]);
    const handleBack = useCallback(() => {
      if (Keyboard.isVisible()) Keyboard.dismiss();
      else handleAccessibilityEscape();
    }, [handleAccessibilityEscape]);

    return (
      <PortalProvider>
        <Context.Provider value={tray}>
          <StateContext.Provider value={store}>
            <TriggerContext.Provider value={triggers}>
              <ScreenContext.Provider value={undefined}>
                <View style={styles.app} collapsable={false}>
                  <View
                    style={styles.app}
                    collapsable={false}
                    accessibilityElementsHidden={isPresented}
                    importantForAccessibility={
                      isPresented ? 'no-hide-descendants' : 'auto'
                    }
                  >
                    {declaration.content}
                  </View>
                  {(isPresented || declaration.options.overlay != null) && (
                    <TrayLayer
                      presented={isPresented}
                      onBack={handleBack}
                      onAccessibilityEscape={handleAccessibilityEscape}
                    >
                      {isPresented && (
                        <TrayChoreography key={state.session}>
                          <TrayHost
                            {...declaration.options}
                            screens={declaration.screens}
                            state={state}
                            dispatch={dispatch}
                            tray={tray}
                            trigger={activeTrigger}
                            triggers={triggers}
                            screenContext={ScreenContext}
                            keyboardContext={KeyboardContext}
                            navigationContext={Context}
                            bindNavigation={bindNavigation}
                          />
                        </TrayChoreography>
                      )}
                      {declaration.options.overlay}
                    </TrayLayer>
                  )}
                </View>
              </ScreenContext.Provider>
            </TriggerContext.Provider>
          </StateContext.Provider>
        </Context.Provider>
      </PortalProvider>
    );
  }

  return {
    Provider,
    Stack,
    Screen,
    Trigger,
    useTray,
    useTrayState,
    useFocusEffect,
    useKeyboard,
  };
}

function TrayHost<P extends TrayParamList>({
  state,
  dispatch,
  tray,
  trigger,
  triggers,
  screenContext: ScreenContext,
  keyboardContext: KeyboardContext,
  navigationContext,
  bindNavigation,
  screens,
  appearance = 'floating',
  anchor = 'bottom',
  topInset = 0,
  bottomInset = 0,
  horizontalInset = 16,
  keyboardInset = 12,
  backgroundColor = '#ffffff',
  textColor = '#18181b',
  backdropColor = DEFAULT_BACKDROP_COLOR,
  triggerProgress,
  renderHeader: stackRenderHeader,
  handleVisible: stackHandleVisible = true,
  dismissDisabled = false,
  animation,
  fullScreenTransition = 'fade',
}: Omit<TrayStackProps<P>, 'children' | 'animation'> & {
  animation: ResolvedTrayAnimation;
  screens: TrayScreenMap<P>;
  state: TrayStackState;
  dispatch: React.Dispatch<TrayAction>;
  tray: TrayNavigation<P>;
  trigger: TrayTriggerSnapshot | null;
  triggers: TrayTriggerRegistry;
  screenContext: React.Context<string | undefined>;
  keyboardContext: React.Context<TrayKeyboardState | null>;
  navigationContext: React.Context<TrayNavigation<P> | null>;
  bindNavigation: (key: string) => TrayNavigation<P>;
}) {
  const windowSize = useWindowDimensions();
  const [viewport, setViewport] = useState<{ width: number; height: number }>();
  const { height, width } = viewport ?? windowSize;
  const DiagnosticObserver = useContext(TrayDiagnosticsContext)?.Observer;
  const keyboard = useTrayKeyboard();
  const bottomOffset = useTrayBottomOffset(keyboard.isVisible);
  const nativeSheet = useTrayNativeSheet();
  const handleArrival = useCallback(
    (session: number, index: 0 | 1) => {
      dispatch({ type: 'settled', session, index });
      // Replace the cancelled opening once the screen returns.
      if (index === 1) nativeSheet.reopen();
    },
    [dispatch, nativeSheet]
  );
  const trackArrival = useTraySheetArrival(state, handleArrival);
  const handlePositionChange = useEvent<{ position: number; index: number }>(
    (event) => {
      'worklet';
      trackArrival(event.index);
    },
    ['onPositionChange']
  );
  const isBlockedSnap = (index: number) =>
    index === 0 && dismissDisabled && state.phase !== 'closing';
  const keyboardHeight = keyboard.height;
  const keyboardProgress = keyboard.progress;
  // Only the part of the keyboard above the provider's bottom edge covers it.
  const windowBottomOffset = bottomOffset.offset;
  const keyboardOverlap = useDerivedValue(() =>
    Math.max(0, keyboardHeight.value - windowBottomOffset)
  );
  const keyboardState = useMemo(
    () => ({
      height: keyboardHeight,
      progress: keyboardProgress,
      isVisible: keyboard.isVisible,
    }),
    [keyboardHeight, keyboardProgress, keyboard.isVisible]
  );
  const initialReducedMotion = useReducedMotion();
  const [reducedMotion, setReducedMotion] = useState(initialReducedMotion);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (alive) setReducedMotion(enabled);
    });
    const motion = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      setReducedMotion
    );
    return () => {
      alive = false;
      motion.remove();
    };
  }, []);
  // The native sheet reports `onSettle` only when its open animation ends.
  // With `animateIn` off it is placed at the open detent without one, so the
  // tray would stay `opening` and reject every push. Settle it here instead.
  useEffect(() => {
    if (!trigger && reducedMotion && state.phase === 'opening')
      dispatch({ type: 'settled', session: state.session, index: 1 });
  }, [trigger, reducedMotion, state.phase, state.session, dispatch]);
  const active = state.entries[state.entries.length - 1]!;
  const entries = [...state.entries, ...(state.transition?.retained ?? [])];
  const renderHeader = screens[active.name]?.renderHeader ?? stackRenderHeader;
  const headerHeights = useRef(new Map<string, number>());
  const [headerLayout, setHeaderLayout] = useState<{
    key: string;
    custom: boolean;
    height?: number;
  }>({ key: active.key, custom: !!renderHeader });
  // A returning header needs a fresh layout, including after a built-in header.
  if (headerLayout.key !== active.key || headerLayout.custom !== !!renderHeader)
    setHeaderLayout({ key: active.key, custom: !!renderHeader });
  const handleReservedFor = (entry: TrayEntry) =>
    screens[entry.name]?.handleVisible ?? stackHandleVisible;
  const headerHeightFor = (entry: TrayEntry) => {
    const options = screens[entry.name];
    const custom = options?.renderHeader ?? stackRenderHeader;
    return (
      (handleReservedFor(entry) ? HANDLE_HEIGHT : 0) +
      (custom
        ? (headerHeights.current.get(entry.key) ??
          options?.headerHeight ??
          DEFAULT_HEADER_HEIGHT)
        : DEFAULT_HEADER_HEIGHT)
    );
  };
  const headerHeight = headerHeightFor(active);
  const title = screens[active.name]?.title ?? active.name;
  const previous = entries.find(
    (entry) => entry.key === state.transition?.from
  );
  const previousTitle = previous
    ? (screens[previous.name]?.title ?? previous.name)
    : title;
  const previousRenderHeader = previous
    ? (screens[previous.name]?.renderHeader ?? stackRenderHeader)
    : undefined;
  const crossfadeHeaders =
    !!previous && !!(renderHeader || previousRenderHeader);
  const headerEntries = crossfadeHeaders ? [previous, active] : [active];
  const canGoBack = state.entries.length > 1;
  const previousDepth = state.transition
    ? entries.length - (state.transition.direction === 1 ? 1 : 0)
    : state.entries.length;
  const previousCanGoBack = previousDepth > 1;
  const fullScreen = screens[active.name]?.presentation === 'fullScreen';
  const availableHeight = Math.max(
    0,
    height - Math.max(0, keyboard.layoutHeight - windowBottomOffset)
  );
  const safeBottomInset = keyboard.layoutHeight > 0 ? 0 : bottomInset;
  const margin = appearance === 'floating' ? horizontalInset : 0;
  const floatingBottomInset = appearance === 'floating' ? bottomInset : 0;
  const keyboardGap = appearance === 'floating' ? keyboardInset : 0;
  // Below a compact card: the bottom inset, or the keyboard gap while typing.
  const compactBottomInset =
    keyboard.layoutHeight > 0 ? keyboardGap : bottomInset;
  const paddingBottom = fullScreen || appearance === 'sheet' ? bottomInset : 0;
  const maxHeightFor = (expanded: boolean, chromeHeight: number) =>
    expanded
      ? Math.max(0, availableHeight - topInset - safeBottomInset - chromeHeight)
      : Math.max(
          80,
          availableHeight - topInset - compactBottomInset - chromeHeight - 6
        );
  const { screenId, origins } = useTrayGeometry();
  const pageHeights = useRef(new Map<string, number>());
  const [layoutVersion, setLayoutVersion] = useState(0);
  const sharedFromHeight = useSharedValue(0);
  const sharedToHeight = useSharedValue(0);
  const sharedFromExpansion = useSharedValue(0);
  const progress = useSharedValue(state.transition ? 0 : 1);
  const progressTransitionId = useSharedValue<number | undefined>(undefined);
  const expansion = useSharedValue(fullScreen ? 1 : 0);
  const contentHeight = useSharedValue(-1);
  const [hasMeasured, setHasMeasured] = useState(false);
  const measuredHeight = useRef(-1);
  const intrinsic =
    hasMeasured &&
    !state.transition &&
    !fullScreen &&
    (!trigger || state.phase === 'open' || state.closeSource === 'drag');
  const destinationHeight = fullScreen
    ? height
    : (pageHeights.current.get(active.key) ?? -headerHeight - paddingBottom) +
      headerHeight +
      paddingBottom;
  const targetReady =
    pageHeights.current.has(active.key) &&
    (!renderHeader ||
      (headerLayout.key === active.key && headerLayout.height !== undefined));
  const shared = useTraySharedTransition({
    state,
    dispatch,
    animation,
    targetReady,
    onPrepare: () => {
      sharedFromHeight.value = measuredHeight.current;
      sharedFromExpansion.value = fullScreen ? 1 : 0;
    },
    onFinish: () => {
      measuredHeight.current = destinationHeight;
      contentHeight.value = destinationHeight;
      expansion.value = fullScreen ? 1 : 0;
    },
  });
  const sharedEnabled = shared.enabled;
  const sharedStarted = shared.started;
  const slide =
    fullScreenTransition === 'slide' &&
    !sharedEnabled &&
    fullScreen &&
    !!previous &&
    screens[previous.name]?.presentation === 'fullScreen';
  const sharedMotionId = shared.motionId;
  const sharedProgress = shared.progress;
  const direction = state.transition?.direction;
  const transitionId = state.transition?.id;
  const timeline = useDerivedValue(() =>
    transitionId === undefined
      ? 1
      : sharedEnabled
        ? sharedMotionId.value === transitionId
          ? Math.max(
              0,
              Math.min(
                1,
                direction === -1
                  ? 1 - sharedProgress.value
                  : sharedProgress.value
              )
            )
          : 0
        : progressTransitionId.value === transitionId
          ? Math.max(0, Math.min(1, progress.value))
          : 0
  );
  const visualExpansion = useDerivedValue(() =>
    sharedEnabled
      ? sharedFromExpansion.value +
        ((fullScreen ? 1 : 0) - sharedFromExpansion.value) * timeline.value
      : expansion.value
  );
  const visualHeight = useDerivedValue(() =>
    sharedEnabled
      ? sharedFromHeight.value +
        (sharedToHeight.value - sharedFromHeight.value) * timeline.value
      : contentHeight.value
  );
  useLayoutEffect(() => {
    if (destinationHeight > 0) sharedToHeight.value = destinationHeight;
  }, [destinationHeight, sharedToHeight, layoutVersion]);
  useLayoutEffect(() => {
    if (
      !targetReady ||
      !Number.isFinite(destinationHeight) ||
      destinationHeight <= 0
    )
      return;
    // Settlement can precede the height spring's last frame. Keep the next
    // navigation's starting geometry aligned with the intrinsic card.
    if (!state.transition && !sharedEnabled) {
      contentHeight.value = destinationHeight;
      expansion.value = fullScreen ? 1 : 0;
    }
    if (Math.abs(destinationHeight - measuredHeight.current) < 0.5) return;
    const first = measuredHeight.current < 0;
    measuredHeight.current = destinationHeight;
    if (first) setHasMeasured(true);
    if (!sharedEnabled)
      contentHeight.value =
        first || !state.transition
          ? destinationHeight
          : animateTrayValue(destinationHeight, animation);
  }, [
    targetReady,
    destinationHeight,
    state.transition,
    animation,
    contentHeight,
    expansion,
    fullScreen,
    sharedEnabled,
    layoutVersion,
  ]);
  const wasFullScreen = useRef(fullScreen);
  useLayoutEffect(() => {
    if (sharedEnabled || wasFullScreen.current === fullScreen) return;
    wasFullScreen.current = fullScreen;
    expansion.value = animateTrayValue(fullScreen ? 1 : 0, animation);
  }, [animation, expansion, fullScreen, sharedEnabled]);
  useEffect(() => {
    if (!sharedEnabled && state.transition?.groupId && destinationHeight > 0) {
      contentHeight.value = animateTrayValue(destinationHeight, animation);
    }
  }, [
    sharedEnabled,
    state.transition?.id,
    state.transition?.groupId,
    destinationHeight,
    contentHeight,
    animation,
  ]);
  const sheetPosition = useAnimatedStyle(() => ({
    bottom: keyboardOverlap.value,
  }));
  const keyboardBackground = useAnimatedStyle(() => ({
    height: keyboardOverlap.value,
    opacity: Math.max(0, Math.min(1, visualExpansion.value)),
  }));
  const cardHeight = useDerivedValue(() => {
    if (!hasMeasured) return -1;
    const expanded = Math.max(0, Math.min(1, visualExpansion.value));
    const liveGap =
      floatingBottomInset * (1 - keyboardProgress.value) +
      keyboardGap * keyboardProgress.value;
    const liveAvailableHeight = Math.max(0, height - keyboardOverlap.value);
    const keyboardCorrection =
      -keyboardOverlap.value * expanded -
      (appearance === 'sheet' ? bottomInset * keyboardProgress.value : 0) *
        (1 - expanded);
    return Math.min(
      Math.max(
        headerHeight,
        liveAvailableHeight - (topInset + liveGap + 6) * (1 - expanded)
      ),
      Math.max(headerHeight, visualHeight.value + keyboardCorrection)
    );
  });
  const contentBottom = useDerivedValue(() => {
    const expanded = Math.max(0, Math.min(1, visualExpansion.value));
    return (
      bottomInset *
      (1 - keyboardProgress.value) *
      (appearance === 'sheet' ? 1 : expanded)
    );
  });
  const contentTop = useDerivedValue(
    () =>
      headerHeight + Math.max(0, Math.min(1, visualExpansion.value)) * topInset
  );
  // Full-screen endpoints keep their own size during tray navigation, but
  // their viewport must follow keyboard frames alongside the outer card.
  const viewportSpace = useDerivedValue(
    () =>
      height -
      keyboardOverlap.value -
      topInset -
      bottomInset * (1 - keyboardProgress.value)
  );
  const compactSpace = useDerivedValue(
    () => viewportSpace.value - keyboardGap * keyboardProgress.value - 6
  );
  const cardGeometry = useAnimatedStyle(() => {
    const expanded = Math.max(0, Math.min(1, visualExpansion.value));
    const liveGap =
      floatingBottomInset * (1 - keyboardProgress.value) +
      keyboardGap * keyboardProgress.value;
    return {
      // A settled compact page owns its height through Yoga. Reflecting its
      // animated layout through onLayout and another spring clips the growing
      // content while the card trails behind (especially on keyboard close).
      height: intrinsic || cardHeight.value < 0 ? 'auto' : cardHeight.value,
      marginHorizontal: margin * (1 - expanded),
      marginBottom: liveGap * (1 - expanded),
      borderRadius: 30 * (1 - expanded),
      borderBottomLeftRadius: appearance === 'sheet' ? 0 : 30 * (1 - expanded),
      borderBottomRightRadius: appearance === 'sheet' ? 0 : 30 * (1 - expanded),
    };
  });
  // Move the header without triggering a new content measurement each frame.
  const contentPosition = useAnimatedStyle(() => ({
    transform: [
      {
        translateY: Math.max(0, Math.min(1, visualExpansion.value)) * topInset,
      },
    ],
  }));
  const headerGeometry = useAnimatedStyle(() => ({
    width:
      width -
      2 * margin * (1 - Math.max(0, Math.min(1, visualExpansion.value))),
  }));
  const backVisibility = useAnimatedStyle(() => ({
    opacity:
      Number(previousCanGoBack) +
      (Number(canGoBack) - Number(previousCanGoBack)) * timeline.value,
  }));
  const complete = useCallback(
    (session: number, id: number) => {
      dispatch({ type: 'transitionEnd', session, id });
    },
    [dispatch]
  );
  useEffect(() => {
    if (state.phase === 'open' && !state.transition)
      AccessibilityInfo.announceForAccessibility(title);
  }, [state.phase, state.transition, title]);
  useEffect(() => {
    const retained = new Set(
      [...state.entries, ...(state.transition?.retained ?? [])].map(
        (entry) => entry.key
      )
    );
    for (const key of pageHeights.current.keys()) {
      if (!retained.has(key)) {
        pageHeights.current.delete(key);
        origins.delete(screenId(key));
      }
    }
    for (const key of headerHeights.current.keys()) {
      if (!retained.has(key)) headerHeights.current.delete(key);
    }
  }, [state.entries, state.transition, origins, screenId]);

  const sheetDetents: NonNullable<BottomSheetProps['detents']> = dismissDisabled
    ? [{ value: 0, programmatic: true }, 'content']
    : [...DETENTS];
  const handleSheetIndexChange = (index: number) => {
    if (isBlockedSnap(index)) {
      nativeSheet.reopen();
      return;
    }
    Keyboard.dismiss();
    dispatch({ type: 'snapped', session: state.session, index });
  };
  const handleSheetSettle = (index: number) => {
    if (isBlockedSnap(index)) {
      nativeSheet.reopen();
      return;
    }
    dispatch({ type: 'settled', session: state.session, index });
  };

  const cardInner = (
    <>
      {DiagnosticObserver && (
        <DiagnosticObserver state={state} progress={timeline} />
      )}
      <Animated.View
        style={[styles.headers, { backgroundColor }, contentPosition]}
      >
        {headerEntries.map((entry) => {
          const isActive = entry.key === active.key;
          const entryRenderHeader =
            screens[entry.name]?.renderHeader ?? stackRenderHeader;
          const handleReserved = handleReservedFor(entry);
          const entryTitle = screens[entry.name]?.title ?? entry.name;
          const entryCanGoBack = isActive
            ? state.entries.length > 1
            : previousCanGoBack;
          const changingTitle =
            !crossfadeHeaders && previousTitle !== entryTitle;
          const expanded = screens[entry.name]?.presentation === 'fullScreen';
          return (
            <TrayHeaderLayer
              key={entryRenderHeader ? entry.key : 'default'}
              active={isActive}
              width={width - (expanded ? 0 : 2 * margin)}
              progress={timeline}
              session={state.session}
              transitionId={crossfadeHeaders ? transitionId : undefined}
            >
              {handleReserved && (
                <View
                  pointerEvents="none"
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  style={[
                    styles.handle,
                    dismissDisabled && styles.hiddenHandle,
                  ]}
                />
              )}
              {entryRenderHeader ? (
                <TrayCustomHeader
                  active={isActive}
                  key={entry.key}
                  onHeight={(next) => {
                    headerHeights.current.set(entry.key, next);
                    setHeaderLayout((current) =>
                      current.key === entry.key && current.height === next
                        ? current
                        : {
                            key: entry.key,
                            custom: true,
                            height: next,
                          }
                    );
                  }}
                >
                  <MemoTrayHeaderContent
                    screenContext={ScreenContext}
                    navigationContext={navigationContext}
                    bindNavigation={bindNavigation}
                    renderHeader={entryRenderHeader}
                    route={entry as TrayRoute<P, keyof P & string>}
                    title={entryTitle}
                    canGoBack={entryCanGoBack}
                    dismissDisabled={dismissDisabled}
                    color={textColor}
                  />
                </TrayCustomHeader>
              ) : (
                <Animated.View style={[styles.header, headerGeometry]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Back in tray"
                    disabled={!entryCanGoBack}
                    accessibilityElementsHidden={!entryCanGoBack}
                    importantForAccessibility={
                      entryCanGoBack ? 'auto' : 'no-hide-descendants'
                    }
                    onPress={tray.back}
                    style={styles.headerButton}
                  >
                    <Animated.View
                      pointerEvents="none"
                      accessibilityElementsHidden
                      importantForAccessibility="no-hide-descendants"
                      style={
                        crossfadeHeaders
                          ? { opacity: Number(entryCanGoBack) }
                          : backVisibility
                      }
                    >
                      <Text style={[styles.back, { color: textColor }]}>‹</Text>
                    </Animated.View>
                  </Pressable>
                  <View style={styles.titles}>
                    {changingTitle && previous && (
                      <TrayTitle
                        key={previous.key}
                        active={false}
                        color={textColor}
                        progress={timeline}
                        transitionId={transitionId}
                        motionId={
                          sharedEnabled ? sharedMotionId : progressTransitionId
                        }
                      >
                        {previousTitle}
                      </TrayTitle>
                    )}
                    <TrayTitle
                      key={entry.key}
                      active
                      color={textColor}
                      progress={timeline}
                      transitionId={changingTitle ? transitionId : undefined}
                      motionId={
                        sharedEnabled ? sharedMotionId : progressTransitionId
                      }
                    >
                      {entryTitle}
                    </TrayTitle>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Close tray"
                    disabled={dismissDisabled}
                    accessibilityState={{ disabled: dismissDisabled }}
                    onPress={tray.dismiss}
                    style={[
                      styles.headerButton,
                      dismissDisabled && styles.disabledButton,
                    ]}
                  >
                    <View
                      pointerEvents="none"
                      accessibilityElementsHidden
                      importantForAccessibility="no-hide-descendants"
                    >
                      <Text style={[styles.close, { color: textColor }]}>
                        ×
                      </Text>
                    </View>
                  </Pressable>
                </Animated.View>
              )}
            </TrayHeaderLayer>
          );
        })}
      </Animated.View>
      {entries.map((entry) => {
        const entryFullScreen =
          screens[entry.name]?.presentation === 'fullScreen';
        const entryHeaderHeight = headerHeightFor(entry);
        const Component = screens[entry.name]?.component as
          | React.ComponentType<TrayScreenProps<P>>
          | undefined;
        if (!Component) return null;
        return (
          <TrayPage
            key={entry.key}
            screenId={screenId(entry.key)}
            shared={sharedEnabled}
            sharedStarted={sharedStarted}
            sharedMotionId={sharedMotionId}
            direction={state.transition?.direction ?? 1}
            slide={slide}
            onPageLayout={(pageHeight) => {
              origins.set(screenId(entry.key), {
                x: entryFullScreen ? 0 : margin,
                y: entryFullScreen
                  ? topInset + entryHeaderHeight
                  : availableHeight - compactBottomInset - pageHeight,
              });
              if (pageHeights.current.get(entry.key) !== pageHeight) {
                pageHeights.current.set(entry.key, pageHeight);
                setLayoutVersion((version) => version + 1);
              }
            }}
            active={entry.key === active.key}
            from={state.transition?.from === entry.key}
            transitioning={!!state.transition}
            progress={sharedEnabled ? sharedProgress : progress}
            progressTransitionId={progressTransitionId}
            animation={animation}
            session={state.session}
            transitionId={state.transition?.id}
            onComplete={complete}
            maxHeight={maxHeightFor(entryFullScreen, entryHeaderHeight)}
            fullScreen={entryFullScreen}
            intrinsic={intrinsic && entry.key === active.key}
            viewportSpace={viewportSpace}
            compactSpace={compactSpace}
            headerHeight={entryHeaderHeight}
            anchor={screens[entry.name]?.anchor ?? anchor}
            contentTop={contentTop}
            contentBottom={contentBottom}
            width={width - (entryFullScreen ? 0 : 2 * margin)}
          >
            <MemoTrayContent
              screenContext={ScreenContext}
              navigationContext={navigationContext}
              bindNavigation={bindNavigation}
              component={Component}
              route={entry as TrayRoute<P>}
            />
          </TrayPage>
        );
      })}
    </>
  );

  const sheetProps = {
    detents: sheetDetents,
    style: sheetPosition as ViewStyle,
    wrapNativeView: nativeSheet.wrapNativeView,
    extendUnderStatusBar: true,
    animateContentHeight: false,
    onIndexChange: handleSheetIndexChange,
    onSettle: handleSheetSettle,
  };
  const backdrop = (
    <Pressable
      style={styles.fill}
      accessibilityRole="button"
      accessibilityLabel="Dismiss tray"
      disabled={dismissDisabled}
      accessibilityState={{ disabled: dismissDisabled }}
      onPress={tray.dismiss}
    />
  );

  return (
    <KeyboardContext.Provider value={keyboardState}>
      <View
        ref={bottomOffset.viewRef}
        collapsable={false}
        style={styles.fill}
        pointerEvents="box-none"
        onLayout={({ nativeEvent: { layout } }) => {
          // A detached screen may briefly have no layout. Keep the last
          // usable bounds so a retained page doesn't collapse or reset.
          if (
            layout.width > 0 &&
            layout.height > 0 &&
            (layout.width !== viewport?.width ||
              layout.height !== viewport?.height)
          ) {
            setViewport({ width: layout.width, height: layout.height });
          }
          bottomOffset.measure();
        }}
      >
        {trigger ? (
          <TrayTriggerSheet
            trigger={trigger}
            triggerProgress={triggerProgress}
            triggers={triggers}
            windowWidth={width}
            windowHeight={height}
            phase={state.phase}
            closeSource={state.closeSource}
            session={state.session}
            dispatch={dispatch}
            animation={animation}
            reducedMotion={reducedMotion}
            hasMeasured={hasMeasured}
            intrinsic={intrinsic}
            appearance={appearance}
            headerHeight={headerHeight}
            cardHeight={cardHeight}
            expansion={visualExpansion}
            margin={margin}
            floatingBottomInset={floatingBottomInset}
            keyboardGap={keyboardGap}
            keyboardProgress={keyboardProgress}
            keyboardHeight={keyboardOverlap}
            trackArrival={trackArrival}
            backgroundColor={backgroundColor}
            backdropColor={backdropColor}
            backdrop={backdrop}
            sheetProps={sheetProps}
          >
            {cardInner}
          </TrayTriggerSheet>
        ) : (
          <>
            {backdrop}
            <BottomSheetProvider>
              <ModalBottomSheet
                {...sheetProps}
                index={state.phase === 'closing' ? 0 : 1}
                animateIn={!reducedMotion}
                scrimColor={backdropColor}
                scrimOpacities={[0, 1]}
                onPositionChange={
                  Platform.OS === 'ios'
                    ? (handlePositionChange as unknown as BottomSheetProps['onPositionChange'])
                    : undefined
                }
              >
                <Animated.View
                  style={[styles.card, { backgroundColor }, cardGeometry]}
                >
                  {cardInner}
                </Animated.View>
              </ModalBottomSheet>
            </BottomSheetProvider>
          </>
        )}
        {/* Keep the full-screen surface behind translucent keyboards without
          adding the covered area to the sheet's content detent. */}
        <Animated.View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[
            styles.keyboardBackground,
            { backgroundColor },
            keyboardBackground,
          ]}
        />
      </View>
    </KeyboardContext.Provider>
  );
}

function TrayCustomHeader({
  children,
  active,
  onHeight,
}: {
  children: React.ReactNode;
  active: boolean;
  onHeight: (height: number) => void;
}) {
  const current = useRef({ active, onHeight });
  const lastHeight = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    current.current = { active, onHeight };
    // A queued Back can reactivate this same header before it ever unmounts.
    if (active && lastHeight.current !== undefined)
      onHeight(lastHeight.current);
  });
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (
    <View
      onLayout={(event) => {
        const next = event.nativeEvent.layout.height;
        if (!mounted.current || !Number.isFinite(next) || next < 0) return;
        if (current.current.active) {
          lastHeight.current = next;
          current.current.onHeight(next);
        }
      }}
    >
      {children}
    </View>
  );
}

function TrayTitle({
  children,
  active,
  color,
  progress,
  transitionId,
  motionId,
}: {
  children: string;
  active: boolean;
  color: ColorValue;
  progress: SharedValue<number>;
  transitionId: number | undefined;
  motionId: SharedValue<number | undefined>;
}) {
  const style = useAnimatedStyle(() => {
    const p =
      transitionId === undefined
        ? 1
        : motionId.value === transitionId
          ? progress.value
          : 0;
    return { opacity: active ? p : 1 - p };
  });
  return (
    <Animated.Text
      accessible={active}
      accessibilityRole={active ? 'header' : undefined}
      accessibilityElementsHidden={!active}
      importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
      numberOfLines={1}
      style={[styles.title, !active && styles.previousTitle, { color }, style]}
    >
      {children}
    </Animated.Text>
  );
}

function TrayHeaderContent<P extends TrayParamList>({
  screenContext: ScreenContext,
  navigationContext: NavigationContext,
  bindNavigation,
  renderHeader,
  ...props
}: Omit<TrayHeaderProps<P>, 'tray'> & {
  screenContext: React.Context<string | undefined>;
  navigationContext: React.Context<TrayNavigation<P> | null>;
  bindNavigation: (key: string) => TrayNavigation<P>;
  renderHeader: (props: TrayHeaderProps<P>) => React.ReactNode;
}) {
  const tray = useMemo(
    () => bindNavigation(props.route.key),
    [bindNavigation, props.route.key]
  );
  return (
    <ScreenContext.Provider value={props.route.key}>
      <NavigationContext.Provider value={tray}>
        {renderHeader({ ...props, tray })}
      </NavigationContext.Provider>
    </ScreenContext.Provider>
  );
}

const MemoTrayHeaderContent = memo(
  TrayHeaderContent
) as typeof TrayHeaderContent;

function TrayContent<P extends TrayParamList>({
  component: Component,
  screenContext: ScreenContext,
  navigationContext: NavigationContext,
  bindNavigation,
  route,
}: Omit<TrayScreenProps<P>, 'tray'> & {
  component: React.ComponentType<TrayScreenProps<P>>;
  screenContext: React.Context<string | undefined>;
  navigationContext: React.Context<TrayNavigation<P> | null>;
  bindNavigation: (key: string) => TrayNavigation<P>;
}) {
  const tray = useMemo(
    () => bindNavigation(route.key),
    [bindNavigation, route.key]
  );
  return (
    <ScreenContext.Provider value={route.key}>
      <NavigationContext.Provider value={tray}>
        <Component route={route} tray={tray} />
      </NavigationContext.Provider>
    </ScreenContext.Provider>
  );
}

const MemoTrayContent = memo(TrayContent) as typeof TrayContent;

function TrayPage({
  screenId,
  shared,
  sharedStarted,
  sharedMotionId,
  direction,
  slide,
  onPageLayout,
  active,
  from,
  transitioning,
  progress,
  progressTransitionId,
  animation,
  session,
  transitionId,
  onComplete,
  maxHeight,
  fullScreen,
  intrinsic,
  viewportSpace,
  compactSpace,
  headerHeight,
  anchor,
  contentTop,
  contentBottom,
  width,
  children,
}: {
  screenId: string;
  shared: boolean;
  sharedStarted: boolean;
  sharedMotionId: SharedValue<number | undefined>;
  direction: 1 | -1;
  /** Move sideways with the crossfade, from the leading page to the trailing one. */
  slide: boolean;
  onPageLayout: (height: number) => void;
  active: boolean;
  from: boolean;
  transitioning: boolean;
  progress: SharedValue<number>;
  progressTransitionId: SharedValue<number | undefined>;
  animation: ResolvedTrayAnimation;
  session: number;
  transitionId: number | undefined;
  onComplete: (session: number, id: number) => void;
  maxHeight: number;
  fullScreen: boolean;
  intrinsic: boolean;
  viewportSpace: SharedValue<number>;
  compactSpace: SharedValue<number>;
  headerHeight: number;
  anchor: 'top' | 'bottom';
  contentTop: SharedValue<number>;
  contentBottom: SharedValue<number>;
  width: number;
  children: React.ReactNode;
}) {
  const actions = useContext(ChoreographyActionsContext)!;
  const pageRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const lastHeight = useRef<number | undefined>(undefined);
  useEffect(
    () => actions.registerScreenPresentation(screenId, pageRef),
    [actions, screenId]
  );
  useEffect(
    () => () => {
      actions.unregisterScreen(screenId);
    },
    [actions, screenId]
  );
  useLayoutEffect(() => {
    if (lastHeight.current === undefined) return;
    if (fullScreen) lastHeight.current = maxHeight;
    onPageLayout(lastHeight.current);
  }, [active, fullScreen, maxHeight, width, onPageLayout]);
  // Wait for the portal to commit the destination before starting its transition.
  const startedTransition = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (
      shared ||
      !active ||
      transitionId === undefined ||
      startedTransition.current === transitionId
    )
      return;
    startedTransition.current = transitionId;
    progress.value = 0;
    progress.value = animateTrayValue(1, animation, (finished) => {
      'worklet';
      if (finished) scheduleOnRN(onComplete, session, transitionId);
    });
    progressTransitionId.value = transitionId;
  }, [
    shared,
    active,
    animation,
    onComplete,
    progress,
    progressTransitionId,
    session,
    transitionId,
  ]);
  const pageStyle = useAnimatedStyle(() => {
    const p = !transitioning
      ? 1
      : shared
        ? sharedMotionId.value === transitionId
          ? Math.max(
              0,
              Math.min(
                1,
                direction === -1 ? 1 - progress.value : progress.value
              )
            )
          : 0
        : progressTransitionId.value === transitionId
          ? Math.max(0, Math.min(1, progress.value))
          : 0;
    const opacity = Math.min(1, p / CONTENT_FADE_END);
    const offset = slide ? FULL_SCREEN_SLIDE_DISTANCE * direction : 0;
    return {
      opacity: active ? opacity : from ? 1 - opacity : 0,
      transform: [
        { translateX: active ? offset * (1 - p) : from ? -offset * p : 0 },
      ],
    };
  });
  const viewportSize = useAnimatedStyle(() =>
    intrinsic
      ? {
          position: 'relative',
          justifyContent: anchor === 'bottom' ? 'flex-end' : 'flex-start',
          top: undefined,
          bottom: undefined,
          height: 'auto',
          paddingTop: contentTop.value,
          paddingBottom: contentBottom.value,
        }
      : {
          position: 'absolute',
          justifyContent: anchor === 'bottom' ? 'flex-end' : 'flex-start',
          top: anchor === 'top' ? 0 : undefined,
          bottom: anchor === 'bottom' ? 0 : undefined,
          height: fullScreen
            ? Math.max(0, viewportSpace.value - headerHeight)
            : maxHeight,
          paddingTop: 0,
          paddingBottom: 0,
        }
  );
  const contentSize = useAnimatedStyle(() =>
    fullScreen
      ? { height: '100%' }
      : {
          maxHeight: intrinsic
            ? Math.max(80, compactSpace.value - headerHeight)
            : maxHeight,
        }
  );
  // Yoga sizes full-screen descendants from this viewport in the same commit
  // as the keyboard-driven card resize, including bottom-anchored pages.
  const anchorStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateY: intrinsic
          ? 0
          : anchor === 'bottom'
            ? -contentBottom.value
            : contentTop.value,
      },
    ],
  }));
  const [visibleTransition, setVisibleTransition] = useState<number>();
  const visibilityRequest = useRef<{ session: number; id: number } | undefined>(
    undefined
  );
  visibilityRequest.current =
    shared && active && transitionId !== undefined
      ? { session, id: transitionId }
      : undefined;
  const acknowledgeVisibility = useCallback((owner: number, id: number) => {
    if (
      visibilityRequest.current?.session === owner &&
      visibilityRequest.current.id === id
    )
      setVisibleTransition(id);
  }, []);
  useEffect(
    () => () => {
      visibilityRequest.current = undefined;
    },
    []
  );
  useAnimatedReaction(
    () => (shared && active ? transitionId : undefined),
    (id, previous) => {
      if (id !== undefined && id !== previous)
        scheduleOnRN(acknowledgeVisibility, session, id);
    }
  );
  const preparing = shared && visibleTransition !== transitionId;
  const blocked = !active || preparing || (shared && !sharedStarted);
  const staticOpacity = active && preparing ? 0 : 1;
  return (
    <Animated.View
      style={[
        styles.centered,
        // Layout-mode changes must travel with the animated card height. A
        // React commit that makes this absolute while the UI still has an
        // intrinsic card height would collapse the entire sheet for a frame.
        { width },
        viewportSize,
        anchorStyle,
      ]}
      pointerEvents={blocked ? 'none' : 'box-none'}
    >
      <View
        ref={pageRef}
        collapsable={false}
        onLayout={(event) => {
          const height = event.nativeEvent.layout.height;
          if (!Number.isFinite(height) || height < 0) return;
          // Full-screen sizing is already known. Intermediate keyboard layouts
          // must not feed per-frame heights back into the React stack state.
          const pageHeight = fullScreen ? maxHeight : height;
          lastHeight.current = pageHeight;
          onPageLayout(pageHeight);
          actions.setScreenReady(screenId, height > 0);
        }}
        style={[
          styles.centered,
          styles.pageContent,
          {
            ...(fullScreen ? { height: '100%' } : {}),
            width,
            opacity: staticOpacity,
          },
        ]}
        pointerEvents={blocked ? 'none' : 'auto'}
        accessibilityElementsHidden={blocked}
        importantForAccessibility={blocked ? 'no-hide-descendants' : 'auto'}
      >
        <Animated.View style={[contentSize, pageStyle]}>
          <ScreenIdContext.Provider value={screenId}>
            <ChoreographyProgressProvider>
              {children}
            </ChoreographyProgressProvider>
          </ScreenIdContext.Provider>
        </Animated.View>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  app: { flex: 1 },
  fill: { ...StyleSheet.absoluteFill },
  card: { overflow: 'hidden' },
  fillHeight: { height: '100%' },
  // Leave the original fill intact until the first animated frame paints.
  activeTrigger: { overflow: 'visible' },
  triggerSurface: { position: 'absolute', direction: 'ltr' },
  centered: { alignSelf: 'center' },
  headers: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 },
  handle: {
    width: 32,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#a1a1aa',
    opacity: 0.5,
    alignSelf: 'center',
    marginTop: 10,
  },
  hiddenHandle: { opacity: 0 },
  header: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    height: DEFAULT_HEADER_HEIGHT,
  },
  headerButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabledButton: { opacity: 0.4 },
  back: { fontSize: 36, lineHeight: 38 },
  close: { fontSize: 26 },
  titles: { flex: 1, justifyContent: 'center' },
  previousTitle: { position: 'absolute', left: 0, right: 0 },
  title: { textAlign: 'center', fontSize: 16, fontWeight: '600' },
  pageContent: { position: 'relative' },
  keyboardBackground: { position: 'absolute', left: 0, right: 0, bottom: 0 },
});
