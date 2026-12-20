import { memo, useCallback, useMemo, type JSX } from 'react';
import { useSelector } from 'react-redux';

import { SubpersonalitySwitcher } from '../../components/SubpersonalitySwitcher.dom.tsx';
import {
  createSubpersonality,
  deleteSubpersonality,
  switchSubpersonality,
} from '../../severance/subpersonalities.preload.ts';
import {
  NavTab,
  ProfileEditorPage,
  SettingsPage,
} from '../../types/Nav.std.ts';
import { drop } from '../../util/drop.std.ts';
import { isNotNil } from '../../util/isNotNil.std.ts';
import { useConversationsActions } from '../ducks/conversations.preload.ts';
import { useNavActions } from '../ducks/nav.std.ts';
import {
  getConversationLookup,
  getMe,
} from '../selectors/conversations.dom.ts';
import { getSubpersonalityIds } from '../selectors/items.dom.ts';
import { getIntl } from '../selectors/user.std.ts';

export const SmartSubpersonalitySwitcher = memo(
  function SmartSubpersonalitySwitcher(): JSX.Element {
    const i18n = useSelector(getIntl);
    const me = useSelector(getMe);
    const conversationLookup = useSelector(getConversationLookup);
    const subpersonalityIds = useSelector(getSubpersonalityIds);
    const { showConversation } = useConversationsActions();
    const { changeLocation } = useNavActions();

    const subpersonalities = useMemo(
      () =>
        subpersonalityIds.map(id => conversationLookup[id]).filter(isNotNil),
      [conversationLookup, subpersonalityIds]
    );

    const openProfileEditor = useCallback(
      (state: ProfileEditorPage) => {
        drop(
          changeLocation({
            tab: NavTab.Settings,
            details: { page: SettingsPage.Profile, state },
          })
        );
      },
      [changeLocation]
    );

    const onSelect = useCallback(
      (conversationId: string) => {
        if (conversationId === me.id) {
          return;
        }
        drop(switchSubpersonality(conversationId));
        drop(showConversation({ conversationId: undefined }));
      },
      [me.id, showConversation]
    );

    const onAdd = useCallback(() => {
      drop(
        (async () => {
          const subpersonality = await createSubpersonality(
            i18n('icu:Subpersonalities__default-name')
          );
          await switchSubpersonality(subpersonality.id);
          openProfileEditor(ProfileEditorPage.ProfileName);
        })()
      );
    }, [i18n, openProfileEditor]);

    const onEditProfile = useCallback(() => {
      openProfileEditor(ProfileEditorPage.None);
    }, [openProfileEditor]);

    const onDelete = useCallback(() => {
      drop(deleteSubpersonality(me.id));
      drop(showConversation({ conversationId: undefined }));
    }, [me.id, showConversation]);

    return (
      <SubpersonalitySwitcher
        i18n={i18n}
        me={me}
        subpersonalities={subpersonalities}
        onSelect={onSelect}
        onAdd={onAdd}
        onEditProfile={onEditProfile}
        onDelete={onDelete}
      />
    );
  }
);
