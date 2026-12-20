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
import { getReadReceiptSetting } from '../util/Settings.dom.ts';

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

export async function markReadLocally(
  conversation: ConversationModel,
  readMessage: Readonly<{ received_at: number }>
): Promise<void> {
  if (!getReadReceiptSetting()) {
    return;
  }

  const readerId = window.ConversationController.getOurConversationIdOrThrow();
  const readerAci = itemStorage.user.getCheckedAci();
  const { messagesByConversation, messagesLookup } =
    window.reduxStore.getState().conversations;
  const unreadIds = (
    messagesByConversation[conversation.id]?.messageIds ?? []
  ).filter(id => {
    const message = messagesLookup[id];
    const sendState = message?.sendStateByConversationId?.[readerId];
    return (
      message != null &&
      message.received_at <= readMessage.received_at &&
      message.sourceServiceId !== readerAci &&
      sendState != null &&
      !isRead(sendState.status)
    );
  });
  if (unreadIds.length === 0) {
    return;
  }

  const updatedAt = Date.now();
  await Promise.all(
    unreadIds.map(id =>
      updateMessage(id, message => {
        const readTimestamp = message.editMessageTimestamp ?? message.timestamp;
        return {
          sendStateByConversationId: markReadBy(
            readerId,
            updatedAt,
            message.sendStateByConversationId
          ),
          editHistory: message.editHistory?.map(edit =>
            edit.timestamp === readTimestamp
              ? {
                  ...edit,
                  sendStateByConversationId: markReadBy(
                    readerId,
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

export async function getUnreadLocally(
  conversation: ConversationModel
): Promise<[number, number]> {
  if (!getReadReceiptSetting()) {
    return [0, 0];
  }

  const readerId = window.ConversationController.getOurConversationIdOrThrow();
  const readerAci = itemStorage.user.getCheckedAci();
  const messages = await DataReader.getOlderMessagesByConversation({
    conversationId: conversation.id,
    includeStoryReplies: false,
    storyId: undefined,
  });

  let unreadCount = 0;
  let unreadMentionsCount = 0;
  for (const message of messages.toReversed()) {
    const sendState = message.sendStateByConversationId?.[readerId];
    if (
      message.sourceServiceId === readerAci ||
      (sendState != null && isRead(sendState.status))
    ) {
      break;
    }
    if (message.type === 'outgoing' && sendState != null) {
      unreadCount += 1;
      if (
        message.bodyRanges?.some(
          range => BodyRange.isMention(range) && range.mentionAci === readerAci
        )
      ) {
        unreadMentionsCount += 1;
      }
    }
  }
  return [unreadCount, unreadMentionsCount];
}
