import { useCallback, useEffect, useRef, useState } from 'react';
import { findNodeHandle, type View } from 'react-native';
import {
  KeyboardControllerNative,
  useWindowDimensions,
} from 'react-native-keyboard-controller';

/**
 * Space between the provider's bottom edge and the window's, such as a tab bar.
 * Keyboard height is measured from the window, but the tray is laid out inside
 * its provider. Native coordinates also account for modal presentation, which
 * Fabric's layout coordinates do not.
 */
export function useTrayBottomOffset(keyboardVisible: boolean) {
  const viewRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const { height: windowHeight } = useWindowDimensions();
  const [offset, setOffset] = useState(0);
  const request = useRef(0);
  const measure = useCallback(() => {
    const tag = findNodeHandle(viewRef.current);
    if (tag == null) return;
    const id = ++request.current;
    KeyboardControllerNative.viewPositionInWindow(tag).then(
      ({ y, height }) => {
        if (id !== request.current || !(height > 0)) return;
        setOffset(Math.max(0, windowHeight - y - height));
      },
      // A covered screen has no window position. Keep its last offset.
      () => {}
    );
  }, [windowHeight]);
  // The provider can move without resizing, so check again as typing starts.
  useEffect(measure, [measure, keyboardVisible]);
  useEffect(
    () => () => {
      request.current++;
    },
    []
  );
  return { viewRef, offset, measure };
}
