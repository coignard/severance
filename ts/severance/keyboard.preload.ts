import { tinykeys } from 'tinykeys';

import {
  getActivePanel,
  getSelectedConversationId,
} from '../state/selectors/nav.std.ts';
import { drop } from '../util/drop.std.ts';
import {
  getSubpersonalityIds,
  isSubpersonalityMember,
  speakAs,
} from './subpersonalities.preload.ts';

const POPUPS =
  '.module-composition-input__suggestions, .module-ReactionPickerPicker';

function isChatListReachable(): boolean {
  const chatList = document.querySelector('.module-left-pane');
  if (chatList == null) {
    return false;
  }
  const { left, top } = chatList.getBoundingClientRect();
  return chatList.contains(document.elementFromPoint(left + 1, top + 1));
}

function getNextSpeakerId(): string | undefined {
  const conversation = window.ConversationController.get(
    getSelectedConversationId(window.reduxStore.getState())
  );
  if (conversation == null) {
    return undefined;
  }
  const ourId = window.ConversationController.getOurConversationIdOrThrow();
  const speakerIds = getSubpersonalityIds().filter(id =>
    isSubpersonalityMember(conversation, id)
  );
  const nextId =
    speakerIds[(speakerIds.indexOf(ourId) + 1) % speakerIds.length];
  return nextId === ourId ? undefined : nextId;
}

function onTab(event: KeyboardEvent): void {
  if (
    !isChatListReachable() ||
    getNextSpeakerId() == null ||
    getActivePanel(window.reduxStore.getState()) != null ||
    event.target instanceof HTMLInputElement ||
    document.querySelector(POPUPS) != null
  ) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) {
    drop(speakAs(getNextSpeakerId));
  }
}

function onDigit(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat && isChatListReachable()) {
    drop(speakAs(() => getSubpersonalityIds()[Number(event.key) - 1]));
  }
}

export function addSubpersonalityKeyboardShortcuts(): void {
  tinykeys(
    window,
    {
      Tab: onTab,
      '$mod+([1-9])': onDigit,
    },
    {
      capture: true,
      ignore: event => event.isComposing,
    }
  );
}
