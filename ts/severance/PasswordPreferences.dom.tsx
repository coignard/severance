import type { JSX } from 'react';
import { AxoClickableItem } from '@signalapp/axo/AxoClickableItem';

import { PreferencesList } from '../components/preferences/PreferencesList.dom.tsx';

export function PasswordPreferences(): JSX.Element {
  const { config, i18n } = window.SignalContext;
  const modes = config.hasPassword
    ? (['change', 'remove'] as const)
    : (['set'] as const);
  return (
    <PreferencesList
      label={i18n('icu:Password__title')}
      footerDescription={i18n('icu:Password__settings')}
    >
      {modes.map(mode => (
        <AxoClickableItem.Root
          key={mode}
          label={i18n(`icu:Password__title--${mode}`)}
          arrow="next"
          onClick={() => window.IPC.requestPassword(mode)}
        />
      ))}
    </PreferencesList>
  );
}
