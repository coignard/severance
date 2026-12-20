import { tinykeys } from 'tinykeys';

import type { ConversationModel } from '../models/conversations.preload.ts';
import { isShowingAnyModal } from '../state/selectors/globalModals.std.ts';
import { shouldShowLightbox } from '../state/selectors/lightbox.std.ts';
import { getSelectedConversationId } from '../state/selectors/nav.std.ts';
import { itemStorage } from '../textsecure/Storage.dom.ts';
import type { AciString } from '../types/ServiceId.std.ts';
import { drop } from '../util/drop.std.ts';
import { switchSubpersonality } from './subpersonalities.preload.ts';

function getSelectedConversation(): ConversationModel | undefined {
  const state = window.reduxStore.getState();
  const conversationId = getSelectedConversationId(state);
  if (
    conversationId == null ||
    isShowingAnyModal(state) ||
    shouldShowLightbox(state)
  ) {
    return undefined;
  }
  return window.ConversationController.get(conversationId);
}

async function speakAs(conversationId: string, aci: AciString): Promise<void> {
  await switchSubpersonality(aci);
  window.reduxActions.composer.setComposerFocus(conversationId);

  const messages =
    window.reduxStore.getState().conversations.messagesByConversation[
      conversationId
    ];
  const newestMessageId = messages?.messageIds.at(-1);
  if (messages?.isNearBottom && newestMessageId != null) {
    window.reduxActions.conversations.markMessageRead(
      conversationId,
      newestMessageId
    );
  }
}

function onTab(event: KeyboardEvent): void {
  const conversation = getSelectedConversation();
  const ourAci = itemStorage.user.getAci();
  const partnerAci = conversation
    ?.get('membersV2')
    ?.find(({ aci }) => aci !== ourAci)?.aci;
  if (
    !conversation?.get('isDialogue') ||
    partnerAci == null ||
    document.activeElement?.closest('.CompositionArea') == null ||
    document.querySelector('.module-composition-input__suggestions') != null
  ) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  drop(speakAs(conversation.id, partnerAci));
}

function onMemberShortcut(event: KeyboardEvent): void {
  const conversation = getSelectedConversation();
  if (conversation?.get('type') !== 'group') {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  const memberAci = conversation.get('membersV2')?.[Number(event.key) - 1]?.aci;
  if (memberAci != null) {
    drop(speakAs(conversation.id, memberAci));
  }
}

export function addSubpersonalityKeyboardShortcuts(): void {
  tinykeys(
    window,
    {
      Tab: onTab,
      '$mod+([1-9])': onMemberShortcut,
    },
    {
      capture: true,
      ignore: () => false,
    }
  );
}
