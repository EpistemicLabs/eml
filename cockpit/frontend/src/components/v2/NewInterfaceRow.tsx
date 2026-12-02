// Settings › Preferences › "New interface": the one switch between the old UI and the redesign
// (decision redesign-behind-a-switch). A change shows a short notice, then the page reloads so every
// pane remounts once under the other interface.
import { useState } from 'react';

import SettingsRow from '@/components/settings/view/SettingsRow';
import { Switch } from '@/shared/view/ui';
import { reloadForNewInterface, setNewInterface, useNewInterface } from '@/stores/useNewInterfaceStore';

export function NewInterfaceRow() {
  const on = useNewInterface();
  const [reloading, setReloading] = useState(false);
  return (
    <SettingsRow
      label="New interface"
      description={reloading
        ? 'Reloading the cockpit…'
        : 'Try the redesigned cockpit: light, with the new sidebar. Not on a phone. The cockpit reloads when you switch.'}
    >
      <Switch
        checked={on}
        disabled={reloading}
        ariaLabel="New interface"
        onChange={(next) => {
          setNewInterface(next);
          setReloading(true);
          reloadForNewInterface();
        }}
      />
    </SettingsRow>
  );
}
