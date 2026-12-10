import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  createTray,
  type TrayHeaderProps,
  type TrayScreenProps,
} from 'react-native-screen-choreography/tray';
import { AppIcon } from '../AppChrome';
import { useSafeAreaInsets } from '../runtime';
import { theme } from '../theme';
import { DemoTrayButton, DemoTrayHeader, trayTheme } from './TrayChrome';

type Routes = {
  menu: undefined;
  note: undefined;
  share: undefined;
};

const Tray = createTray<Routes>();

function Header({ title, canGoBack, tray, color }: TrayHeaderProps<Routes>) {
  return (
    <DemoTrayHeader
      eyebrow="QUICK ACTIONS"
      title={title}
      color={color}
      onBack={canGoBack ? tray.back : undefined}
      onClose={tray.dismiss}
    />
  );
}

function MenuRow({
  icon,
  title,
  subtitle,
  onPress,
}: {
  icon: 'plus' | 'share' | 'cloud';
  title: string;
  subtitle: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.rowIcon}>
        <AppIcon name={icon} color={trayTheme.accent} size={20} />
      </View>
      <View style={styles.rowText}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text style={styles.rowSubtitle}>{subtitle}</Text>
      </View>
      <AppIcon name="arrow" color={trayTheme.muted} size={16} />
    </Pressable>
  );
}

function Menu({ tray }: TrayScreenProps<Routes, 'menu'>) {
  return (
    <View style={styles.body}>
      <MenuRow
        icon="plus"
        title="New field note"
        subtitle="Capture a thought before it slips away"
        onPress={() => tray.push('note')}
      />
      <MenuRow
        icon="share"
        title="Share collection"
        subtitle="Send a private link to your latest shots"
        onPress={() => tray.push('share')}
      />
      <MenuRow
        icon="cloud"
        title="Back up now"
        subtitle="Everything is synced and up to date"
        onPress={tray.dismiss}
      />
    </View>
  );
}

function Note({ tray }: TrayScreenProps<Routes, 'note'>) {
  const [note, setNote] = useState('Golden hour along the ridge');
  return (
    <View style={styles.body}>
      <Text style={styles.label}>FIELD NOTE</Text>
      <TextInput
        accessibilityLabel="Field note"
        value={note}
        onChangeText={setNote}
        placeholder="Write a quick note..."
        placeholderTextColor={trayTheme.muted}
        multiline
        style={styles.input}
      />
      <DemoTrayButton
        title="Save note"
        disabled={!note.trim()}
        onPress={tray.dismiss}
        style={styles.cta}
      />
    </View>
  );
}

function Share({ tray }: TrayScreenProps<Routes, 'share'>) {
  const [copied, setCopied] = useState(false);
  return (
    <View style={styles.body}>
      <View style={styles.linkCard}>
        <Text style={styles.label}>PRIVATE LINK</Text>
        <Text style={styles.linkText}>journal.app/s/north-ridge-2026</Text>
        <Text style={styles.rowSubtitle}>
          Anyone with this link can view your selected photos.
        </Text>
      </View>
      <DemoTrayButton
        title={copied ? 'Link copied' : 'Copy link'}
        onPress={() => {
          setCopied(true);
          tray.dismiss();
        }}
        style={styles.cta}
      />
    </View>
  );
}

export function QuickActionTrayProvider({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <Tray.Provider>
      {children}
      <Tray.Stack
        topInset={insets.top + 12}
        bottomInset={Math.max(insets.bottom, 12)}
        backgroundColor={trayTheme.background}
        textColor={trayTheme.text}
        handleVisible={false}
        renderHeader={(props) => <Header {...props} />}
        animation={{ type: 'spring', stiffness: 300, damping: 28 }}
      >
        <Tray.Screen
          name="menu"
          component={Menu}
          options={{ title: 'Quick actions' }}
        />
        <Tray.Screen
          name="note"
          component={Note}
          options={{ title: 'New field note' }}
        />
        <Tray.Screen
          name="share"
          component={Share}
          options={{ title: 'Share collection' }}
        />
      </Tray.Stack>
    </Tray.Provider>
  );
}

export function QuickActionTrayButton() {
  const tray = Tray.useTray();
  return (
    <Tray.Trigger style={styles.trigger}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Quick actions"
        onPress={() => tray.present('menu')}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <View style={styles.plusBadge}>
          <AppIcon name="plus" color={theme.ink} size={16} />
        </View>
        <Text style={styles.buttonLabel}>Quick actions</Text>
      </Pressable>
    </Tray.Trigger>
  );
}

const styles = StyleSheet.create({
  trigger: {
    height: 52,
    borderRadius: 26,
    backgroundColor: theme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.borderStrong,
    alignSelf: 'center',
  },
  button: {
    height: '100%',
    paddingLeft: 10,
    paddingRight: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  plusBadge: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: theme.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonLabel: {
    fontFamily: theme.font,
    color: theme.text,
    fontSize: 15,
    fontWeight: '600',
  },
  body: { paddingHorizontal: 22, paddingBottom: 24 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: trayTheme.border,
  },
  rowIcon: {
    width: 40,
    height: 40,
    borderRadius: 14,
    backgroundColor: trayTheme.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowText: { flex: 1, gap: 3 },
  rowTitle: {
    fontFamily: theme.font,
    color: trayTheme.text,
    fontSize: 15,
    fontWeight: '600',
  },
  rowSubtitle: {
    fontFamily: theme.font,
    color: trayTheme.muted,
    fontSize: 12,
    lineHeight: 17,
  },
  label: {
    fontFamily: theme.font,
    color: trayTheme.muted,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 1,
    marginBottom: 10,
  },
  input: {
    minHeight: 92,
    borderRadius: 16,
    backgroundColor: trayTheme.surface,
    color: trayTheme.text,
    fontFamily: theme.font,
    fontSize: 15,
    lineHeight: 22,
    padding: 16,
    textAlignVertical: 'top',
  },
  linkCard: {
    padding: 16,
    borderRadius: 16,
    backgroundColor: trayTheme.surface,
    gap: 6,
  },
  linkText: {
    fontFamily: theme.numbers,
    color: trayTheme.accent,
    fontSize: 13,
  },
  cta: { marginTop: 18 },
  pressed: { opacity: 0.6 },
});
