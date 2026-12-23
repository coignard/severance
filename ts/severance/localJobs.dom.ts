import lodash from 'lodash';

import type { ConversationQueueJobData } from '../jobs/conversationJobQueue.preload.ts';
import { getMessageById } from '../messages/getMessageById.dom.ts';
import {
  SendActionType,
  isRead,
  sendStateReducer,
} from '../messages/MessageSendState.std.ts';
import type { SendStateByConversationId } from '../messages/MessageSendState.std.ts';
import type { MessageAttributesType } from '../model-types.std.ts';
import type { ConversationModel } from '../models/conversations.preload.ts';
import * as pollVoteUtil from '../polls/util.std.ts';
import * as reactionUtil from '../reactions/util.std.ts';
import { DataReader } from '../sql/Client.dom.ts';
import { itemStorage } from '../textsecure/Storage.dom.ts';
import { BodyRange } from '../types/BodyRange.std.ts';
import { PollTerminateSendStatus } from '../types/Polls.dom.ts';
import type { AciString } from '../types/ServiceId.std.ts';

const { mapValues } = lodash;

function markDelivered(
  sendStateByConversationId: SendStateByConversationId | undefined
): SendStateByConversationId {
  const updatedAt = Date.now();
  return mapValues(sendStateByConversationId, sendState =>
    sendStateReducer(sendState, {
      type: SendActionType.GotDeliveryReceipt,
      updatedAt,
    })
  );
}

function markReadBy(
  readerId: string,
  updatedAt: number,
  sendStateByConversationId: SendStateByConversationId | undefined
): SendStateByConversationId | undefined {
  const sendState = sendStateByConversationId?.[readerId];
  if (sendState == null) {
    return sendStateByConversationId;
  }
  return {
    ...sendStateByConversationId,
    [readerId]: sendStateReducer(sendState, {
      type: SendActionType.GotReadReceipt,
      updatedAt,
    }),
  };
}

async function updateMessage(
  messageId: string,
  getChanges: (
    attributes: Readonly<MessageAttributesType>
  ) => Partial<MessageAttributesType> | undefined
): Promise<void> {
  const message = await getMessageById(messageId);
  const changes = message && getChanges(message.attributes);
  if (message == null || changes == null) {
    return;
  }
  message.set(changes);
  await window.MessageCache.saveMessage(message.attributes);
}

export async function completeJobLocally(
  conversation: ConversationModel,
  data: ConversationQueueJobData
): Promise<void> {
  const ourConversationId =
    window.ConversationController.getOurConversationIdOrThrow();

  switch (data.type) {
    case 'NormalMessage':
      await updateMessage(data.messageId, message => ({
        sendStateByConversationId: markDelivered(
          message.sendStateByConversationId
        ),
        editHistory: message.editHistory?.map(edit => ({
          ...edit,
          sendStateByConversationId: markDelivered(
            edit.sendStateByConversationId
          ),
        })),
        expirationStartTimestamp:
          message.expirationStartTimestamp ?? Date.now(),
        errors: [],
      }));
      conversation.debouncedUpdateLastMessage();
      break;
    case 'Reaction':
      await updateMessage(data.messageId, ({ reactions = [] }) => {
        const { pendingReaction } =
          reactionUtil.getNewestPendingOutgoingReaction(
            reactions,
            ourConversationId
          );
        if (pendingReaction == null) {
          return undefined;
        }
        const sentReactions = reactionUtil.markOutgoingReactionSent(
          reactions,
          pendingReaction,
          Object.keys(pendingReaction.isSentByConversationId ?? {})
        );
        return { reactions: sentReactions.length ? sentReactions : undefined };
      });
      break;
    case 'DeleteForEveryone':
      await updateMessage(data.targetMessageId, () => ({
        deletedForEveryoneSendStatus: {},
        deletedForEveryoneFailed: undefined,
      }));
      break;
    case 'PollVote':
      await updateMessage(data.pollMessageId, ({ poll }) => {
        const pendingVote = poll?.votes?.find(
          vote =>
            vote.fromConversationId === ourConversationId &&
            vote.sendStateByConversationId != null
        );
        if (poll?.votes == null || pendingVote == null) {
          return undefined;
        }
        return {
          poll: {
            ...poll,
            votes: pollVoteUtil.markOutgoingPollVoteSent(
              poll.votes,
              pendingVote,
              markDelivered(pendingVote.sendStateByConversationId)
            ),
          },
        };
      });
      break;
    case 'PollTerminate':
      await updateMessage(data.pollMessageId, ({ poll }) =>
        poll == null
          ? undefined
          : {
              poll: {
                ...poll,
                terminateSendStatus: PollTerminateSendStatus.Complete,
              },
            }
      );
      break;
    default:
      break;
  }
}

type Reader = Readonly<{ id: string; aci: AciString }>;

function getReader(): Reader {
  return {
    id: window.ConversationController.getOurConversationIdOrThrow(),
    aci: itemStorage.user.getCheckedAci(),
  };
}

async function getUnreadMessages(
  conversationId: string,
  reader: Reader
): Promise<Array<MessageAttributesType>> {
  const messages = await DataReader.getOlderMessagesByConversation({
    conversationId,
    includeStoryReplies: false,
    storyId: undefined,
  });

  const unread = new Array<MessageAttributesType>();
  for (const message of messages.toReversed()) {
    const sendState = message.sendStateByConversationId?.[reader.id];
    if (
      message.sourceServiceId === reader.aci ||
      (sendState != null && isRead(sendState.status))
    ) {
      break;
    }
    if (message.type === 'outgoing' && sendState != null) {
      unread.push(message);
    }
  }
  return unread;
}

export async function markReadLocally(
  conversation: ConversationModel,
  readMessage: Readonly<{ received_at: number }>,
  reader = getReader()
): Promise<void> {
  const unread = (await getUnreadMessages(conversation.id, reader)).filter(
    message => message.received_at <= readMessage.received_at
  );
  if (unread.length === 0) {
    return;
  }

  const updatedAt = Date.now();
  await Promise.all(
    unread.map(({ id }) =>
      updateMessage(id, message => {
        const readTimestamp = message.editMessageTimestamp ?? message.timestamp;
        return {
          sendStateByConversationId: markReadBy(
            reader.id,
            updatedAt,
            message.sendStateByConversationId
          ),
          editHistory: message.editHistory?.map(edit =>
            edit.timestamp === readTimestamp
              ? {
                  ...edit,
                  sendStateByConversationId: markReadBy(
                    reader.id,
                    updatedAt,
                    edit.sendStateByConversationId
                  ),
                }
              : edit
          ),
        };
      })
    )
  );
  conversation.debouncedUpdateLastMessage();
}

export async function countUnread(
  conversationId: string,
  reader: Reader
): Promise<[number, number]> {
  const unread = await getUnreadMessages(conversationId, reader);
  const mentions = unread.filter(message =>
    message.bodyRanges?.some(
      range => BodyRange.isMention(range) && range.mentionAci === reader.aci
    )
  );
  return [unread.length, mentions.length];
}

export async function getUnreadLocally(
  conversation: ConversationModel
): Promise<[number, number]> {
  const reader = getReader();
  const counts = await countUnread(conversation.id, reader);
  return reader.aci === itemStorage.user.getAci()
    ? counts
    : getUnreadLocally(conversation);
}
