import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
} from 'react';
import { I18nManager, StyleSheet, View, type ColorValue } from 'react-native';
import {
  BottomSheet,
  type BottomSheetProps,
} from '@swmansion/react-native-bottom-sheet';
import Animated, {
  LayoutAnimationConfig,
  ReduceMotion,
  cancelAnimation,
  interpolate,
  interpolateColor,
  startMapper,
  stopMapper,
  useAnimatedStyle,
  useDerivedValue,
  useEvent,
  useSharedValue,
  withSpring,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { animateTrayValue, type ResolvedTrayAnimation } from './animation';
import type { TrayAction, TrayStackState } from './stack';
import {
  measureTriggerNode,
  type MeasurableTriggerNode,
  type TrayTriggerRegistry,
  type TrayTriggerSnapshot,
  type TrayTriggerSurface,
} from './trigger';

// Crossfade the contents while the launcher and overlay share the same fill.
// Leave the launcher in place until the overlay is completely opaque.
const FADE_START = 0.3;
const FADE_END = 0.46;

function animateMorphValue(
  to: 0 | 1,
  animation: ResolvedTrayAnimation,
  onComplete?: (finished?: boolean) => void
) {
  if (animation.type === 'spring') {
    return withSpring(
      to,
      {
        stiffness: animation.stiffness,
        damping: animation.damping,
        mass: 1,
        // Prevent invisible negative overshoot / sub-pixel tail from holding the
        // modal overlay open after the card has already returned to the trigger.
        overshootClamping: to === 0,
        energyThreshold: to === 0 ? 5e-4 : 5e-5,
        reduceMotion: ReduceMotion.System,
      },
      onComplete
    );
  }
  return animateTrayValue(to, animation, onComplete);
}

export interface TrayTriggerSheetProps {
  trigger: TrayTriggerSnapshot;
  triggerProgress?: SharedValue<number>;
  triggers: TrayTriggerRegistry;
  windowWidth: number;
  windowHeight: number;
  phase: TrayStackState['phase'];
  closeSource: TrayStackState['closeSource'];
  session: number;
  dispatch: Dispatch<TrayAction>;
  animation: ResolvedTrayAnimation;
  reducedMotion: boolean;
  hasMeasured: boolean;
  intrinsic: boolean;
  appearance: 'floating' | 'sheet';
  headerHeight: number;
  cardHeight: SharedValue<number>;
  expansion: SharedValue<number>;
  margin: number;
  floatingBottomInset: number;
  keyboardGap: number;
  keyboardProgress: SharedValue<number>;
  /** Keyboard height above the provider's bottom edge. */
  keyboardHeight: SharedValue<number>;
  trackArrival: (index: number) => void;
  backgroundColor: ColorValue;
  backdropColor: string;
  backdrop: ReactNode;
  sheetProps: Omit<BottomSheetProps, 'children' | 'index'>;
  children: ReactNode;
}

export function TrayTriggerSheet({
  trigger,
  triggerProgress,
  triggers,
  windowWidth,
  windowHeight,
  phase,
  closeSource,
  session,
  dispatch,
  animation,
  reducedMotion,
  hasMeasured,
  intrinsic,
  appearance,
  headerHeight,
  cardHeight,
  expansion,
  margin,
  floatingBottomInset,
  keyboardGap,
  keyboardProgress,
  keyboardHeight,
  trackArrival,
  backgroundColor,
  backdropColor,
  backdrop,
  sheetProps,
  children,
}: TrayTriggerSheetProps) {
  // Freeze Reduce Motion once enabled for this session so toggling it off
  // while open never strands the sheet at morph progress 0.
  const [motionDisabled, setMotionDisabled] = useState(reducedMotion);
  useLayoutEffect(() => {
    if (reducedMotion) setMotionDisabled(true);
  }, [reducedMotion]);
  const skipMorph = reducedMotion || motionDisabled;
  const registered = useSyncExternalStore(triggers.subscribe, () =>
    triggers.isRegistered(trigger.id, trigger.token)
  );
  const morphEnabled = !skipMorph && registered;
  const [reversalCount, setReversalCount] = useState(0);

  const isProgrammaticClosing = phase === 'closing' && closeSource !== 'drag';
  const isDragClosing = phase === 'closing' && closeSource === 'drag';
  const measuringTrigger = morphEnabled && !hasMeasured;

  const morphProgress = useSharedValue(morphEnabled ? 0 : 1);
  const sheetDragIndex = useSharedValue(1);
  const triggerRect = useSharedValue(trigger.rect);
  // A native drag can pick up an unfinished spring. Both factors are 1 at
  // rest, so beginning a drag or releasing back to open needs no handoff.
  const progress = useDerivedValue(() =>
    skipMorph
      ? 1
      : Math.min(1, Math.max(0, morphProgress.value)) * sheetDragIndex.value
  );
  useEffect(() => {
    if (!triggerProgress) return undefined;
    // Declare the output so Reanimated orders existing companion styles
    // after this write. A reaction would leave earlier subscribers a frame behind.
    const mapper = startMapper(
      () => {
        'worklet';
        triggerProgress.value = progress.value;
      },
      [progress],
      [triggerProgress as SharedValue<unknown>]
    );
    return () => {
      stopMapper(mapper);
      triggerProgress.value = 0;
    };
  }, [progress, triggerProgress]);
  const hostRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const hostLeft = useSharedValue(0);
  const hostWidth = useSharedValue(windowWidth);
  const hostBottom = useSharedValue(windowHeight);

  const syncBounds = useCallback(() => {
    const rect = measureTriggerNode(
      hostRef.current as unknown as MeasurableTriggerNode | null
    );
    if (rect) {
      hostLeft.value = rect.x;
      hostWidth.value = rect.width;
      hostBottom.value = rect.y + rect.height;
    } else {
      hostLeft.value = 0;
      hostWidth.value = windowWidth;
      hostBottom.value = windowHeight;
    }
    // A window resize can move the launcher before a drag begins.
    const fresh = triggers.capture(trigger.id, trigger.token);
    if (fresh) triggerRect.value = fresh.rect;
  }, [
    hostLeft,
    hostWidth,
    hostBottom,
    windowWidth,
    windowHeight,
    triggers,
    trigger.id,
    trigger.token,
    triggerRect,
  ]);

  useLayoutEffect(syncBounds, [syncBounds]);

  const morphOpId = useRef(0);
  const morphOpened = useRef(!morphEnabled);
  const activeCloseOp = useRef(0);
  const latestAnimation = useRef(animation);
  useLayoutEffect(() => {
    latestAnimation.current = animation;
  }, [animation]);

  const handleMorphEnd = useCallback(
    (ownerSession: number, opId: number, to: number) => {
      if (ownerSession !== session || opId !== morphOpId.current) return;
      dispatch({ type: 'settled', session: ownerSession, index: to });
    },
    [session, dispatch]
  );

  // Reduce Motion and a removed launcher both fall back to the native sheet.
  // Its initial placement has no native opening acknowledgement.
  useLayoutEffect(() => {
    if (morphEnabled) return;
    ++morphOpId.current;
    morphProgress.value = 1;
    if (phase === 'opening') {
      dispatch({ type: 'settled', session, index: 1 });
    }
  }, [morphEnabled, phase, session, dispatch, morphProgress]);

  // Open morph: starts immediately once initial content layout is measured.
  useLayoutEffect(() => {
    if (
      !morphEnabled ||
      !hasMeasured ||
      phase !== 'opening' ||
      morphOpened.current
    )
      return;
    morphOpened.current = true;
    syncBounds();
    sheetDragIndex.value = 1;
    const opId = ++morphOpId.current;
    const ownerSession = session;
    morphProgress.value = animateMorphValue(
      1,
      latestAnimation.current,
      (finished) => {
        'worklet';
        if (finished) scheduleOnRN(handleMorphEnd, ownerSession, opId, 1);
      }
    );
  }, [
    morphEnabled,
    hasMeasured,
    phase,
    session,
    morphProgress,
    sheetDragIndex,
    syncBounds,
    handleMorphEnd,
  ]);

  // Programmatic close morph: refreshes trigger bounds if still mounted,
  // retains last valid bounds on transient read miss, and falls back to native
  // close only if the original trigger instance unmounted.
  useLayoutEffect(() => {
    if (!morphEnabled || !isProgrammaticClosing) {
      activeCloseOp.current = 0;
      return;
    }
    if (activeCloseOp.current > 0) return;
    if (!hasMeasured) {
      activeCloseOp.current = ++morphOpId.current;
      dispatch({ type: 'settled', session, index: 0 });
      return;
    }
    syncBounds();
    const opId = ++morphOpId.current;
    activeCloseOp.current = opId;
    const ownerSession = session;
    morphProgress.value = animateMorphValue(
      0,
      latestAnimation.current,
      (finished) => {
        'worklet';
        if (finished) scheduleOnRN(handleMorphEnd, ownerSession, opId, 0);
      }
    );
  }, [
    morphEnabled,
    isProgrammaticClosing,
    hasMeasured,
    reversalCount,
    session,
    morphProgress,
    syncBounds,
    handleMorphEnd,
    dispatch,
  ]);

  const handlePositionChange = useEvent<{ position: number; index: number }>(
    (event) => {
      'worklet';
      sheetDragIndex.value = Math.max(0, Math.min(1, event.index));
      trackArrival(event.index);
    },
    ['onPositionChange']
  );

  const triggerBg = trigger.backgroundColor;
  const triggerRadius = trigger.borderRadius;
  const canInterpolateTriggerBg =
    typeof triggerBg === 'string' &&
    typeof backgroundColor === 'string' &&
    triggerBg !== backgroundColor;
  const rtl = I18nManager.isRTL;

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: measuringTrigger
      ? 0
      : skipMorph
        ? sheetDragIndex.value
        : interpolate(progress.value, [FADE_START, 1], [0, 1], 'clamp'),
  }));

  // Keep the native content detent at its full size throughout the gesture.
  // The moving sheet owns input and scrolling. Draw the surface in the
  // stationary overlay so native translation cannot move its bottom edge.
  const geometry = useDerivedValue(() => {
    const m = progress.value;
    const expanded = Math.max(0, Math.min(1, expansion.value));
    const gap =
      (floatingBottomInset * (1 - keyboardProgress.value) +
        keyboardGap * keyboardProgress.value) *
      (1 - expanded);
    const inset = margin * (1 - expanded);
    const width = Math.max(1, hostWidth.value - 2 * inset);
    const height = Math.max(headerHeight, cardHeight.value);
    const radius = 30 * (1 - expanded);
    const bottomRadius = appearance === 'sheet' ? 0 : radius;
    const morphing =
      morphEnabled &&
      hasMeasured &&
      (phase === 'opening' || isProgrammaticClosing || m < 1);
    const origin = triggerRect.value;
    const x = origin.x - hostLeft.value;
    const bottom = hostBottom.value - origin.y - origin.height;
    const frame = morphing
      ? {
          backgroundColor: canInterpolateTriggerBg
            ? interpolateColor(
                m,
                [0, FADE_START],
                [triggerBg as string, backgroundColor as string]
              )
            : m < FADE_START
              ? (triggerBg ?? backgroundColor)
              : backgroundColor,
          left: x + (inset - x) * m,
          bottom: bottom + (gap + keyboardHeight.value - bottom) * m,
          width: origin.width + (width - origin.width) * m,
          height: origin.height + (height - origin.height) * m,
          borderRadius: triggerRadius + (radius - triggerRadius) * m,
          borderBottomLeftRadius:
            triggerRadius + (bottomRadius - triggerRadius) * m,
          borderBottomRightRadius:
            triggerRadius + (bottomRadius - triggerRadius) * m,
        }
      : null;
    return {
      frame,
      x,
      bottom,
      inset,
      gap,
      width,
      height,
      radius,
      bottomRadius,
    };
  });

  // Paint behind the stationary label while it is visible. The modal uses
  // exactly the same bounds and color above it, fading out only the label.
  // Never move the live children between native parents.
  const localSurface = useDerivedValue<TrayTriggerSurface | null>(() => {
    const { frame, x, bottom } = geometry.value;
    if (!frame || progress.value > FADE_END) return null;
    return {
      ...frame,
      left: frame.left - x,
      bottom: frame.bottom - bottom,
    };
  });

  useLayoutEffect(() => {
    if (measuringTrigger) return undefined;
    return triggers.claim(trigger.id, trigger.token, localSurface);
  }, [measuringTrigger, triggers, trigger.id, trigger.token, localSurface]);

  const surfaceStyle = useAnimatedStyle(() => {
    const { frame } = geometry.value;
    if (!frame) return { opacity: 0 };
    return {
      ...frame,
      opacity: interpolate(
        progress.value,
        [FADE_START, FADE_END],
        [0, 1],
        'clamp'
      ),
    };
  });

  const slotStyle = useAnimatedStyle(() => {
    const { frame, height, gap } = geometry.value;
    return {
      width: hostWidth.value,
      height: frame ? height + gap : 'auto',
    };
  });

  const cardStyle = useAnimatedStyle(() => {
    const { frame, height, width, inset, gap, radius, bottomRadius } =
      geometry.value;
    if (frame) {
      // Only the content clip lives in sheet coordinates. Undo the translation
      // between the content detent and zero before applying the overlay frame.
      const offset = (1 - sheetDragIndex.value) * (height + gap);
      return {
        ...frame,
        position: 'absolute',
        bottom: frame.bottom - keyboardHeight.value + offset,
        marginHorizontal: 0,
        marginBottom: 0,
        backgroundColor: 'transparent',
      };
    }
    return {
      position: 'relative',
      left: 0,
      bottom: 0,
      width,
      height: intrinsic || cardHeight.value < 0 ? 'auto' : cardHeight.value,
      marginHorizontal: inset,
      marginBottom: gap,
      borderRadius: radius,
      borderBottomLeftRadius: bottomRadius,
      borderBottomRightRadius: bottomRadius,
      backgroundColor,
    };
  });

  const contentStyle = useAnimatedStyle(() => {
    const { frame, width, height } = geometry.value;
    const m = frame ? progress.value : 1;
    return {
      width: frame ? width : '100%',
      height: frame
        ? height
        : intrinsic || cardHeight.value < 0
          ? 'auto'
          : cardHeight.value,
      alignSelf: 'center',
      opacity: interpolate(m, [0.33, 0.51], [0, 1], 'clamp'),
      transformOrigin: 'top center',
      transform: [
        { scale: m * interpolate(m, [FADE_START, 0.8], [0.82, 1], 'clamp') },
      ],
    };
  });

  const sheetIndex =
    isDragClosing || (phase === 'closing' && !morphEnabled) ? 0 : 1;

  return (
    <View
      ref={hostRef}
      collapsable={false}
      onLayout={syncBounds}
      style={StyleSheet.absoluteFill}
      pointerEvents="box-none"
    >
      <Animated.View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: backdropColor },
          backdropStyle,
        ]}
      />
      {backdrop}
      <Animated.View
        pointerEvents="none"
        style={[styles.surface, surfaceStyle]}
      />
      <View
        pointerEvents="box-none"
        style={[
          StyleSheet.absoluteFill,
          measuringTrigger && styles.hiddenSheet,
        ]}
      >
        <BottomSheet
          {...sheetProps}
          index={sheetIndex}
          animateIn={false}
          onPositionChange={
            handlePositionChange as unknown as BottomSheetProps['onPositionChange']
          }
          onIndexChange={(next) => {
            if (activeCloseOp.current) {
              // Native settlement now owns the drag, even if a stale spring
              // completion is already queued on JS.
              ++morphOpId.current;
              cancelAnimation(morphProgress);
              activeCloseOp.current = 0;
              setReversalCount((count) => count + 1);
            }
            if (next === 1 && phase === 'closing' && morphEnabled) {
              morphProgress.value = animateMorphValue(
                1,
                latestAnimation.current
              );
            }
            sheetProps.onIndexChange?.(next);
          }}
        >
          <LayoutAnimationConfig skipExiting>
            <Animated.View
              pointerEvents="box-none"
              style={[styles.physicalSlot, slotStyle]}
            >
              <Animated.View style={[styles.card, cardStyle]}>
                <Animated.View
                  style={[
                    rtl ? styles.rtlContent : styles.ltrContent,
                    contentStyle,
                  ]}
                >
                  {children}
                </Animated.View>
              </Animated.View>
            </Animated.View>
          </LayoutAnimationConfig>
        </BottomSheet>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  physicalSlot: {
    direction: 'ltr',
  },
  ltrContent: {
    direction: 'ltr',
  },
  rtlContent: {
    direction: 'rtl',
  },
  card: {
    overflow: 'hidden',
  },
  surface: { position: 'absolute', direction: 'ltr' },
  hiddenSheet: {
    opacity: 0,
  },
});
