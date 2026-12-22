import React, { useEffect, useRef } from 'react';
import { BackHandler, Platform, StyleSheet, View } from 'react-native';
import NativeScreenChoreographyView from '../native/ScreenChoreographyViewNativeComponent';
import { OVERLAY_LAYER_Z_INDEX } from '../core/layers';

export function TrayLayer({
  children,
  presented,
  onBack,
  onAccessibilityEscape,
}: {
  children: React.ReactNode;
  /** False while the layer only holds persistent overlay controls. */
  presented: boolean;
  onBack: () => void;
  onAccessibilityEscape: () => void;
}) {
  // A covered screen stays mounted. Only its native view knows when the
  // navigator detaches it or blocks input under a translucent screen.
  const backEligible = useRef(false);
  useEffect(() => {
    if (Platform.OS !== 'android' || !presented) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!backEligible.current) return false;
      onBack();
      return true;
    });
    return () => listener.remove();
  }, [onBack, presented]);

  if (Platform.OS === 'android') {
    return (
      <NativeScreenChoreographyView
        active
        foreground
        inlinePresentation={presented}
        style={styles.layer}
        onBackEligibilityChange={({ nativeEvent }) => {
          backEligible.current = nativeEvent.eligible;
        }}
      >
        {children}
      </NativeScreenChoreographyView>
    );
  }
  return (
    <View
      style={styles.layer}
      collapsable={false}
      pointerEvents="box-none"
      accessibilityViewIsModal={presented}
      onAccessibilityEscape={presented ? onAccessibilityEscape : undefined}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { ...StyleSheet.absoluteFill, zIndex: OVERLAY_LAYER_Z_INDEX },
});
