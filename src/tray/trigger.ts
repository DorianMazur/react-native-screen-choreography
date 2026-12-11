import React, { type ReactNode } from 'react';
import {
  StyleSheet,
  type ColorValue,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

export const DEFAULT_TRIGGER_ID = 'default';

export interface TrayTriggerRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TrayTriggerSnapshot {
  id: string;
  token: symbol;
  rect: TrayTriggerRect;
  borderRadius: number;
  backgroundColor?: ColorValue;
}

export interface TrayTriggerPortalState {
  hidden: boolean;
  hostName?: string;
  reserved?: { width: number; height: number };
}

export interface RegisteredTrayTrigger {
  token: symbol;
  capture: () => TrayTriggerSnapshot | null;
}

export type TrayTriggerRegistry = ReturnType<typeof createTrayTriggerRegistry>;

const IDLE_PORTAL_STATE: TrayTriggerPortalState = { hidden: false };

export function createTrayTriggerRegistry() {
  const entries = new Map<string, RegisteredTrayTrigger[]>();
  const listeners = new Set<() => void>();
  let active: {
    token: symbol;
    state: TrayTriggerPortalState;
  } | null = null;

  function setActive(next: typeof active) {
    if (
      active?.token === next?.token &&
      active?.state.hidden === next?.state.hidden &&
      active?.state.hostName === next?.state.hostName &&
      active?.state.reserved?.width === next?.state.reserved?.width &&
      active?.state.reserved?.height === next?.state.reserved?.height
    ) {
      return;
    }
    active = next;
    listeners.forEach((listener) => listener());
  }

  return {
    register(id: string, entry: RegisteredTrayTrigger) {
      const group = entries.get(id) ?? [];
      entries.set(id, [...group, entry]);
      return () => {
        const remaining = entries.get(id)?.filter((item) => item !== entry);
        if (remaining?.length) entries.set(id, remaining);
        else entries.delete(id);
        if (active?.token === entry.token) setActive(null);
      };
    },
    isRegistered(id: string, token: symbol) {
      return !!entries.get(id)?.some((item) => item.token === token);
    },
    capture(option?: string | false, token?: symbol) {
      if (option === false) return null;
      const group = entries.get(option ?? DEFAULT_TRIGGER_ID);
      const entry = token
        ? group?.find((item) => item.token === token)
        : group?.at(-1);
      return entry?.capture() ?? null;
    },
    claim(
      id: string,
      token: symbol,
      hostName?: string,
      reserved?: { width: number; height: number }
    ) {
      if (!entries.get(id)?.some((item) => item.token === token)) {
        return undefined;
      }
      setActive({
        token,
        state: { hidden: true, hostName, reserved },
      });
      return () => {
        if (active?.token === token) setActive(null);
      };
    },
    getPortalState(token: symbol): TrayTriggerPortalState {
      return active?.token === token ? active.state : IDLE_PORTAL_STATE;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function readRadius(style: ViewStyle | null | undefined): number | undefined {
  if (!style) return undefined;
  if (typeof style.borderRadius === 'number') return style.borderRadius;
  if (typeof style.borderTopLeftRadius === 'number') {
    return style.borderTopLeftRadius;
  }
  return undefined;
}

export function resolveTriggerAppearance(
  style: StyleProp<ViewStyle> | undefined,
  children: ReactNode,
  borderRadius?: number,
  backgroundColor?: ColorValue
): { borderRadius: number; backgroundColor?: ColorValue } {
  const own = StyleSheet.flatten(style);
  let resolvedRadius = borderRadius ?? readRadius(own);
  let resolvedBg = backgroundColor ?? own?.backgroundColor;

  if (
    (resolvedRadius === undefined || resolvedBg === undefined) &&
    React.isValidElement<{ style?: unknown }>(children)
  ) {
    const childStyle = children.props?.style;
    if (childStyle && typeof childStyle !== 'function') {
      const flatChild = StyleSheet.flatten(childStyle as StyleProp<ViewStyle>);
      resolvedRadius ??= readRadius(flatChild);
      resolvedBg ??= flatChild?.backgroundColor;
    }
  }

  return {
    borderRadius: resolvedRadius ?? 0,
    backgroundColor: resolvedBg,
  };
}

export type MeasurableTriggerNode = {
  getBoundingClientRect?: () => DOMRect;
  unstable_getBoundingClientRect?: () => DOMRect;
};

export function measureTriggerNode(
  node: MeasurableTriggerNode | null
): TrayTriggerRect | null {
  if (!node) return null;
  const measure =
    typeof node.getBoundingClientRect === 'function'
      ? () => node.getBoundingClientRect!()
      : typeof node.unstable_getBoundingClientRect === 'function'
        ? () => node.unstable_getBoundingClientRect!()
        : null;
  if (!measure) return null;
  try {
    const rect = measure();
    if (
      !rect ||
      ![rect.x, rect.y, rect.width, rect.height].every(
        (value) => typeof value === 'number' && Number.isFinite(value)
      ) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      return null;
    }
    return {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    };
  } catch {
    return null;
  }
}
