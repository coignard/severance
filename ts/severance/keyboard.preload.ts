import { tinykeys } from 'tinykeys';

import type { ConversationModel } from '../models/conversations.preload.ts';
import { isShowingAnyModal } from '../state/selectors/globalModals.std.ts';
import { shouldShowLightbox } from '../state/selectors/lightbox.std.ts';
import {
  getSelectedConversationId,
  getSelectedNavTab,
} from '../state/selectors/nav.std.ts';
import { NavTab } from '../types/Nav.std.ts';
import { drop } from '../util/drop.std.ts';
import { isMember } from '../util/groupMembershipUtils.dom.ts';
import { getSubpersonalityIds, speakAs } from './subpersonalities.preload.ts';

function isSwitchingBlocked(): boolean {
  const state = window.reduxStore.getState();
  return (
    getSelectedNavTab(state) !== NavTab.Chats ||
    isShowingAnyModal(state) ||
    shouldShowLightbox(state)
  );
}

function getNextSpeakerId(conversation: ConversationModel): string | undefined {
  const memberIds = getSubpersonalityIds().filter(id => {
    const aci = window.ConversationController.get(id)?.getAci();
    return aci != null && isMember(conversation.attributes, aci);
  });
  const speakerIndex = memberIds.indexOf(
    window.ConversationController.getOurConversationIdOrThrow()
  );
  return memberIds[(speakerIndex + 1) % memberIds.length];
}

function onTab(event: KeyboardEvent): void {
  const conversationId = getSelectedConversationId(
    window.reduxStore.getState()
  );
  const conversation =
    conversationId == null
      ? undefined
      : window.ConversationController.get(conversationId);
  if (
    conversation == null ||
    isSwitchingBlocked() ||
    document.querySelector('.module-composition-input__suggestions') != null
  ) {
    return;
  }

  const nextId = getNextSpeakerId(conversation);
  if (
    nextId == null ||
    nextId === window.ConversationController.getOurConversationId()
  ) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  drop(speakAs(nextId));
}

function onSubpersonalityShortcut(event: KeyboardEvent): void {
  if (isSwitchingBlocked()) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  const id = getSubpersonalityIds()[Number(event.key) - 1];
  if (id != null) {
    drop(speakAs(id));
  }
}

export function addSubpersonalityKeyboardShortcuts(): void {
  tinykeys(
    window,
    {
      Tab: onTab,
      '$mod+([1-9])': onSubpersonalityShortcut,
    },
    {
      capture: true,
      ignore: event => event.repeat || event.isComposing,
    }
  );
}
