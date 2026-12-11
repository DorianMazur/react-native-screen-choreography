import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
} from 'react';
import { I18nManager, StyleSheet, View, type ColorValue } from 'react-native';
import {
  BottomSheet,
  type BottomSheetProps,
} from '@swmansion/react-native-bottom-sheet';
import { PortalHost } from 'react-native-teleport';
import Animated, {
  ReduceMotion,
  cancelAnimation,
  interpolate,
  interpolateColor,
  useAnimatedStyle,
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
} from './trigger';

function animateMorphValue(
  to: 0 | 1,
  animation: ResolvedTrayAnimation,
  onComplete: (finished?: boolean) => void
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
  keyboardHeight: SharedValue<number>;
  backgroundColor: ColorValue;
  backdropColor: string;
  backdrop: ReactNode;
  sheetProps: Omit<BottomSheetProps, 'children' | 'index'>;
  children: ReactNode;
}

export function TrayTriggerSheet({
  trigger,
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
  backgroundColor,
  backdropColor,
  backdrop,
  sheetProps,
  children,
}: TrayTriggerSheetProps) {
  const portalScopeId = useId();
  const portalHostName = `tray-trigger:${portalScopeId}:${session}`;

  // Freeze Reduce Motion once enabled for this session so toggling it off
  // while open never strands the sheet at morph progress 0.
  const [motionDisabled, setMotionDisabled] = useState(reducedMotion);
  useLayoutEffect(() => {
    if (reducedMotion) setMotionDisabled(true);
  }, [reducedMotion]);
  const skipMorph = reducedMotion || motionDisabled;
  const morphEnabled = !skipMorph;

  const [fallbackNativeClose, setFallbackNativeClose] = useState(false);
  const [morphSettled, setMorphSettled] = useState(!morphEnabled);
  const [reversalCount, setReversalCount] = useState(0);

  const isProgrammaticClosing =
    phase === 'closing' && closeSource !== 'drag' && !fallbackNativeClose;
  const isDragClosing = phase === 'closing' && closeSource === 'drag';
  const isMorphing =
    morphEnabled &&
    hasMeasured &&
    (phase === 'opening' || isProgrammaticClosing || !morphSettled);
  const measuringTrigger = morphEnabled && !hasMeasured;

  const morphProgress = useSharedValue(morphEnabled ? 0 : 1);
  const sheetDragIndex = useSharedValue(1);
  const triggerX = useSharedValue(trigger.rect.x);
  const triggerY = useSharedValue(trigger.rect.y);
  const triggerWidth = useSharedValue(trigger.rect.width);
  const triggerHeight = useSharedValue(trigger.rect.height);
  const hostRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const hostLeft = useSharedValue(0);
  const hostWidth = useSharedValue(windowWidth);
  const hostBottom = useSharedValue(windowHeight);

  const syncHostRect = useCallback(() => {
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
  }, [hostLeft, hostWidth, hostBottom, windowWidth, windowHeight]);

  useLayoutEffect(syncHostRect, [syncHostRect]);

  const morphOpId = useRef(0);
  const morphOpened = useRef(!morphEnabled);
  const activeCloseOp = useRef(0);
  const latestAnimation = useRef(animation);
  useLayoutEffect(() => {
    latestAnimation.current = animation;
  }, [animation]);

  const cancelMorph = useCallback(() => {
    ++morphOpId.current;
    cancelAnimation(morphProgress);
  }, [morphProgress]);

  const handleMorphEnd = useCallback(
    (ownerSession: number, opId: number, to: number) => {
      if (ownerSession !== session || opId !== morphOpId.current) return;
      if (to === 1) {
        setMorphSettled(true);
        dispatch({ type: 'settled', session: ownerSession, index: 1 });
      } else {
        dispatch({ type: 'settled', session: ownerSession, index: 0 });
      }
    },
    [session, dispatch]
  );

  // Settle opening immediately when Reduce Motion skips the open morph.
  useLayoutEffect(() => {
    if (!skipMorph) return;
    setMorphSettled(true);
    morphProgress.value = 1;
    if (phase === 'opening') {
      dispatch({ type: 'settled', session, index: 1 });
    }
  }, [skipMorph, phase, session, dispatch, morphProgress]);

  // Claim the single live trigger subtree once measured and teleport it into
  // the morphing card's PortalHost while active. Release immediately on drag
  // dismiss, native fallback, or session unmount so it returns to its slot.
  const claimTrigger =
    (!morphEnabled || hasMeasured) && !isDragClosing && !fallbackNativeClose;
  const reservedWidth = trigger.rect.width;
  const reservedHeight = trigger.rect.height;
  useLayoutEffect(() => {
    if (!claimTrigger) return undefined;
    return triggers.claim(
      trigger.id,
      trigger.token,
      morphEnabled ? portalHostName : undefined,
      { width: reservedWidth, height: reservedHeight }
    );
  }, [
    claimTrigger,
    triggers,
    trigger.id,
    trigger.token,
    morphEnabled,
    portalHostName,
    reservedWidth,
    reservedHeight,
  ]);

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
    syncHostRect();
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
    syncHostRect,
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
    if (!triggers.isRegistered(trigger.id, trigger.token)) {
      setFallbackNativeClose(true);
      return;
    }
    syncHostRect();
    const fresh = triggers.capture(trigger.id, trigger.token);
    if (fresh) {
      triggerX.value = fresh.rect.x;
      triggerY.value = fresh.rect.y;
      triggerWidth.value = fresh.rect.width;
      triggerHeight.value = fresh.rect.height;
    }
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
    triggers,
    trigger.id,
    trigger.token,
    triggerX,
    triggerY,
    triggerWidth,
    triggerHeight,
    morphProgress,
    syncHostRect,
    handleMorphEnd,
    dispatch,
  ]);

  const handlePositionChange = useEvent<{ position: number; index: number }>(
    (event) => {
      'worklet';
      sheetDragIndex.value = Math.max(0, Math.min(1, event.index));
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

  const backdropStyle = useAnimatedStyle(() => {
    if (measuringTrigger) return { opacity: 0 };
    const value = isMorphing
      ? Math.max(0, Math.min(1, morphProgress.value))
      : Math.max(0, Math.min(1, sheetDragIndex.value));
    return { opacity: value };
  });

  const slotStyle = useAnimatedStyle(() => {
    const w = hostWidth.value;
    if (!isMorphing) {
      return { width: w, height: 'auto' };
    }
    const expanded = Math.max(0, Math.min(1, expansion.value));
    const liveGap =
      floatingBottomInset * (1 - keyboardProgress.value) +
      keyboardGap * keyboardProgress.value;
    const settledHeight = Math.max(headerHeight, cardHeight.value);
    return {
      width: w,
      height: settledHeight + liveGap * (1 - expanded),
    };
  });

  const cardStyle = useAnimatedStyle(() => {
    const expanded = Math.max(0, Math.min(1, expansion.value));
    const liveGap =
      floatingBottomInset * (1 - keyboardProgress.value) +
      keyboardGap * keyboardProgress.value;
    const w = hostWidth.value;
    const settledMargin = margin * (1 - expanded);
    const settledGap = liveGap * (1 - expanded);
    const settledWidth = Math.max(1, w - 2 * settledMargin);
    const toRadiusTop = 30 * (1 - expanded);
    const toRadiusBottom = appearance === 'sheet' ? 0 : toRadiusTop;

    if (isMorphing) {
      const m = morphProgress.value;
      const clamped = Math.max(0, Math.min(1, m));
      const toH = Math.max(headerHeight, cardHeight.value);
      const fromX = triggerX.value - hostLeft.value;
      const fromBottom =
        hostBottom.value -
        keyboardHeight.value -
        (triggerY.value + triggerHeight.value);
      const fromW = triggerWidth.value;
      const fromH = triggerHeight.value;
      const resolvedBg = canInterpolateTriggerBg
        ? interpolateColor(
            clamped,
            [0, 1],
            [triggerBg as string, backgroundColor as string]
          )
        : clamped < 0.5
          ? (triggerBg ?? backgroundColor)
          : backgroundColor;
      return {
        position: 'absolute',
        left: fromX + (settledMargin - fromX) * m,
        bottom: fromBottom + (settledGap - fromBottom) * m,
        width: Math.max(1, fromW + (settledWidth - fromW) * m),
        height: Math.max(1, fromH + (toH - fromH) * m),
        marginHorizontal: 0,
        marginBottom: 0,
        opacity: 1,
        borderRadius: Math.max(
          0,
          triggerRadius + (toRadiusTop - triggerRadius) * m
        ),
        borderBottomLeftRadius: Math.max(
          0,
          triggerRadius + (toRadiusBottom - triggerRadius) * m
        ),
        borderBottomRightRadius: Math.max(
          0,
          triggerRadius + (toRadiusBottom - triggerRadius) * m
        ),
        backgroundColor: resolvedBg,
      };
    }

    return {
      position: 'relative',
      left: 0,
      bottom: 0,
      width: settledWidth,
      height: intrinsic || cardHeight.value < 0 ? 'auto' : cardHeight.value,
      marginHorizontal: settledMargin,
      marginBottom: settledGap,
      opacity: 1,
      borderRadius: toRadiusTop,
      borderBottomLeftRadius: toRadiusBottom,
      borderBottomRightRadius: toRadiusBottom,
      backgroundColor,
    };
  });

  const contentStyle = useAnimatedStyle(() => {
    if (!isMorphing) {
      return {
        width: '100%',
        height: intrinsic || cardHeight.value < 0 ? 'auto' : cardHeight.value,
        opacity: 1,
        transform: [{ scale: 1 }],
      };
    }
    const expanded = Math.max(0, Math.min(1, expansion.value));
    const settledMargin = margin * (1 - expanded);
    const settledWidth = Math.max(1, hostWidth.value - 2 * settledMargin);
    const settledHeight = Math.max(headerHeight, cardHeight.value);
    const scale = interpolate(
      morphProgress.value,
      [0.25, 1],
      [0.96, 1],
      'clamp'
    );
    return {
      width: settledWidth,
      height: settledHeight,
      alignSelf: 'center',
      opacity: interpolate(morphProgress.value, [0.25, 0.85], [0, 1], 'clamp'),
      transform: [{ scale }],
    };
  });

  const triggerPortalStyle = useAnimatedStyle(() => ({
    width: triggerWidth.value,
    height: triggerHeight.value,
    opacity: isMorphing
      ? interpolate(morphProgress.value, [0, 0.25], [1, 0], 'clamp')
      : 0,
  }));

  const sheetIndex =
    isDragClosing || (phase === 'closing' && (skipMorph || fallbackNativeClose))
      ? 0
      : 1;

  return (
    <View
      ref={hostRef}
      collapsable={false}
      onLayout={syncHostRect}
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
            if (next === 1 && (isProgrammaticClosing || fallbackNativeClose)) {
              cancelMorph();
              activeCloseOp.current = 0;
              setFallbackNativeClose(false);
              setMorphSettled(true);
              morphProgress.value = 1;
              setReversalCount((count) => count + 1);
            }
            sheetProps.onIndexChange?.(next);
          }}
        >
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
              {morphEnabled && (
                <Animated.View
                  pointerEvents="none"
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  style={[styles.triggerPortalLayer, triggerPortalStyle]}
                >
                  <PortalHost
                    name={portalHostName}
                    style={StyleSheet.absoluteFill}
                  />
                </Animated.View>
              )}
            </Animated.View>
          </Animated.View>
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
  triggerPortalLayer: {
    position: 'absolute',
    bottom: 0,
    alignSelf: 'center',
  },
  hiddenSheet: {
    opacity: 0,
  },
});
