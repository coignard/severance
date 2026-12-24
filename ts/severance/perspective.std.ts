import type {
  ConversationType,
  MessageWithUIFieldsType,
} from '../state/ducks/conversations.preload.ts';
import type { AciString } from '../types/ServiceId.std.ts';

const incomingCopies = new WeakMap<
  MessageWithUIFieldsType,
  MessageWithUIFieldsType
>();

export function getMessageFromPerspective(
  message: MessageWithUIFieldsType,
  ourAci: AciString | undefined
): MessageWithUIFieldsType {
  if (
    message.type !== 'outgoing' ||
    message.sourceServiceId == null ||
    message.sourceServiceId === ourAci
  ) {
    return message;
  }

  let incoming = incomingCopies.get(message);
  if (incoming == null) {
    incoming = {
      ...message,
      type: 'incoming',
      sendStateByConversationId: undefined,
      deletedForEveryoneSendStatus: undefined,
    };
    incomingCopies.set(message, incoming);
  }
  return incoming;
}

export function isConversationOfSubpersonality(
  conversation: ConversationType,
  ourAci: AciString | undefined
): boolean {
  const { isMe, type, memberships = [] } = conversation;
  return (
    isMe ||
    (type === 'group' && memberships.length === 0) ||
    memberships.some(({ aci }) => aci === ourAci)
  );
}
