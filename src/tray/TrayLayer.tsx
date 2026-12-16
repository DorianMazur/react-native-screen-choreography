import React, { useEffect, useRef } from 'react';
import { BackHandler, Platform, StyleSheet, View } from 'react-native';
import NativeScreenChoreographyView from '../native/ScreenChoreographyViewNativeComponent';
import { OVERLAY_LAYER_Z_INDEX } from '../core/layers';

export function TrayLayer({
  children,
  onBack,
}: {
  children: React.ReactNode;
  onBack: () => void;
}) {
  // A covered screen stays mounted. Only its native view knows when the
  // navigator detaches it or blocks input under a translucent screen.
  const backEligible = useRef(false);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!backEligible.current) return false;
      onBack();
      return true;
    });
    return () => listener.remove();
  }, [onBack]);

  if (Platform.OS === 'android') {
    return (
      <NativeScreenChoreographyView
        active
        foreground
        inlinePresentation
        pointerEvents="box-none"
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
      pointerEvents="box-none"
      accessibilityViewIsModal
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { ...StyleSheet.absoluteFill, zIndex: OVERLAY_LAYER_Z_INDEX },
});
