import type { ReactNode } from 'react';
import { GalleryPlusTrayProvider } from './GalleryPlusTray';
import { QuickActionTrayProvider } from './QuickActionTray';
import { TrayDemoProvider } from './TrayDemo';

export {
  GalleryPlusTrayProvider,
  GalleryPlusTrayLauncher,
} from './GalleryPlusTray';
export {
  QuickActionTrayProvider,
  QuickActionTrayButton,
} from './QuickActionTray';
export { TrayDemoProvider, TrayDemoLauncher } from './TrayDemo';
export { TrayExampleObservation } from './observation';

export function DemoTraysProvider({ children }: { children: ReactNode }) {
  return (
    <TrayDemoProvider>
      <GalleryPlusTrayProvider>
        <QuickActionTrayProvider>{children}</QuickActionTrayProvider>
      </GalleryPlusTrayProvider>
    </TrayDemoProvider>
  );
}
