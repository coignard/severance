import lodash from 'lodash';

import { createLogger } from '../logging/log.std.ts';
import { SendStatus, isRead } from '../messages/MessageSendState.std.ts';
import type { MessageAttributesType } from '../model-types.std.ts';
import type { ConversationModel } from '../models/conversations.preload.ts';
import { MessageModel } from '../models/messages.dom.ts';
import { DataReader } from '../sql/Client.dom.ts';
import { BodyRange } from '../types/BodyRange.std.ts';
import { getChangesForPropAtTimestamp } from '../util/editHelpers.std.ts';
import { getMessageSentTimestamp } from '../util/getMessageSentTimestamp.std.ts';
import { isMe } from '../util/whatTypeOfConversation.dom.ts';

const { takeRightWhile } = lodash;

const log = createLogger('localJobs');

export function isUnread(
  { sendStateByConversationId }: MessageAttributesType,
  readerId = window.ConversationController.getOurConversationIdOrThrow()
): boolean {
  const sendState = sendStateByConversationId?.[readerId];
  return sendState != null && !isRead(sendState.status);
}

async function getUnreadMessages(
  conversationId: string,
  reader: ConversationModel,
  limit = 10
): Promise<Array<MessageAttributesType>> {
  const messages = await DataReader.getOlderMessagesByConversation({
    conversationId,
    includeStoryReplies: false,
    limit,
    storyId: undefined,
  });
  const received = messages.filter(
    ({ type, sourceServiceId }) =>
      type === 'outgoing' && sourceServiceId !== reader.getAci()
  );
  const unread = takeRightWhile(received, message =>
    isUnread(message, reader.id)
  );
  return (unread.length === 0 && limit > 10) ||
    unread.length < received.length ||
    messages.length < limit
    ? unread
    : getUnreadMessages(conversationId, reader, limit * 10);
}

export async function markReadLocally(
  conversation: ConversationModel,
  readMessage: Readonly<{ received_at: number }>,
  reader = window.ConversationController.getOurConversationOrThrow()
): Promise<void> {
  const unread = (await getUnreadMessages(conversation.id, reader)).filter(
    message => message.received_at <= readMessage.received_at
  );
  if (unread.length === 0) {
    return;
  }

  await Promise.all(
    unread.map(async attributes => {
      const message = window.MessageCache.register(
        new MessageModel(attributes)
      );
      message.set({
        ...getChangesForPropAtTimestamp({
          log,
          message: message.attributes,
          prop: 'sendStateByConversationId',
          targetTimestamp: getMessageSentTimestamp(message.attributes, { log }),
          value: {
            ...message.get('sendStateByConversationId'),
            [reader.id]: { status: SendStatus.Read, updatedAt: Date.now() },
          },
        }),
      });
      await window.MessageCache.saveMessage(message);
    })
  );
  await conversation.updateLastMessage();
}

function isMentioned(
  { bodyRanges = [] }: MessageAttributesType,
  reader: ConversationModel
): boolean {
  return bodyRanges.some(
    range => BodyRange.isMention(range) && range.mentionAci === reader.getAci()
  );
}

export async function getOldestUnreadMention(
  conversationId: string
): Promise<MessageAttributesType | undefined> {
  const reader = window.ConversationController.getOurConversationOrThrow();
  const unread = await getUnreadMessages(conversationId, reader);
  return unread.find(message => isMentioned(message, reader));
}

export async function countUnread(
  conversationId: string,
  reader: ConversationModel
): Promise<[number, number]> {
  const unread = await getUnreadMessages(conversationId, reader);
  const mentions = unread.filter(message => isMentioned(message, reader));
  return [unread.length, mentions.length];
}

export async function getUnreadLocally(
  conversation: ConversationModel
): Promise<[number, number]> {
  const reader = window.ConversationController.getOurConversationOrThrow();
  const counts = await countUnread(conversation.id, reader);
  return isMe(reader.attributes) ? counts : getUnreadLocally(conversation);
}
