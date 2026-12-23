import lodash from 'lodash';
import PQueue from 'p-queue';
import { v4 as generateUuid } from 'uuid';

import * as Bytes from '../Bytes.std.ts';
import { computeHash, getRandomBytes } from '../Crypto.node.ts';
import {
  type createGroupV2,
  deriveGroupFields,
  MASTER_KEY_LENGTH,
} from '../groups.preload.ts';
import { ReadStatus } from '../messages/MessageReadStatus.std.ts';
import { SeenStatus } from '../MessageSeenStatus.std.ts';
import type { ConversationAttributesType } from '../model-types.std.ts';
import type { ConversationModel } from '../models/conversations.preload.ts';
import { MessageModel } from '../models/messages.dom.ts';
import { SignalService as Proto } from '../protobuf/index.std.ts';
import {
  type ConfigMapType,
  restoreRemoteConfigFromStorage,
} from '../RemoteConfig.std.ts';
import { DataReader, DataWriter } from '../sql/Client.dom.ts';
import type { ConversationType } from '../state/ducks/conversations.preload.ts';
import { getSelectedConversationId } from '../state/selectors/nav.std.ts';
import { PROFILE_KEY_LENGTH } from '../textsecure/AccountManager.preload.ts';
import { itemStorage } from '../textsecure/Storage.dom.ts';
import { notifyUserChanged } from '../textsecure/storage/User.std.ts';
import { CURRENT_SCHEMA_VERSION as MAX_MESSAGE_SCHEMA } from '../types/Message2.dom.ts';
import type { AciString } from '../types/ServiceId.std.ts';
import { strictAssert } from '../util/assert.std.ts';
import {
  computeGroupNameHash,
  removeConversation,
} from '../util/Conversation.preload.ts';
import { drop } from '../util/drop.std.ts';
import { generateMessageId } from '../util/generateMessageId.node.ts';
import { getCapabilities } from '../util/getCapabilities.std.ts';
import { isMember } from '../util/groupMembershipUtils.dom.ts';
import { incrementMessageCounter } from '../util/incrementMessageCounter.dom.ts';
import { isNotNil } from '../util/isNotNil.std.ts';
import { writeNewAttachmentData } from '../util/migrations.preload.ts';
import { normalizeAci } from '../util/normalizeAci.std.ts';
import { markDone } from '../util/registration.dom.ts';
import { isGroupV2, isMe } from '../util/whatTypeOfConversation.dom.ts';
import { countUnread, markReadLocally } from './localJobs.dom.ts';

import AccessRequired = Proto.AccessControl.AccessRequired;
import MemberRole = Proto.Member.Role;

const { pick } = lodash;

const DEVICE_ID = 1;

const LOCAL_REMOTE_CONFIG: ConfigMapType = {
  'desktop.pollSend1to1.prod': {
    name: 'desktop.pollSend1to1.prod',
    enabled: true,
    value: '1.0.0',
  },
  'desktop.privateReply.send.prod': {
    name: 'desktop.privateReply.send.prod',
    enabled: true,
    value: '1.0.0',
  },
  'global.groupsv2.groupSizeHardLimit': {
    name: 'global.groupsv2.groupSizeHardLimit',
    enabled: true,
    value: '1001',
  },
  'global.groupsv2.maxGroupSize': {
    name: 'global.groupsv2.maxGroupSize',
    enabled: true,
    value: '151',
  },
};

const DIALOGUE_PARTNER_PROPS = [
  'serviceId',
  'title',
  'titleNoDefault',
  'titleNoNickname',
  'titleShortNoDefault',
  'searchableTitle',
  'firstName',
  'familyName',
  'profileName',
  'about',
  'aboutText',
  'aboutEmoji',
  'avatarUrl',
  'avatarHash',
  'rawAvatarPath',
  'profileAvatarUrl',
  'hasAvatar',
  'avatarPlaceholderGradient',
  'color',
] as const satisfies ReadonlyArray<keyof ConversationType>;

export function getSubpersonalityIds(): ReadonlyArray<string> {
  return itemStorage.get('subpersonalities', []);
}

export async function createSubpersonality(
  profileName: string
): Promise<ConversationModel> {
  const subpersonality = await window.ConversationController.getOrCreateAndWait(
    normalizeAci(generateUuid(), 'createSubpersonality'),
    'private',
    {
      capabilities: getCapabilities({
        optionalPhoneNumber: false,
        hasPin: false,
      }),
      profileName,
      profileKey: Bytes.toBase64(getRandomBytes(PROFILE_KEY_LENGTH)),
      profileSharing: true,
    }
  );
  await itemStorage.put('subpersonalities', [
    ...getSubpersonalityIds(),
    subpersonality.id,
  ]);
  return subpersonality;
}

export async function ensureLocalAccount(defaultName: string): Promise<void> {
  await itemStorage.put('remoteConfig', LOCAL_REMOTE_CONFIG);
  restoreRemoteConfigFromStorage({ storage: itemStorage });
  if (itemStorage.user.getAci() != null) {
    for (const id of getSubpersonalityIds()) {
      window.ConversationController.get(id)?.set({ profileSharing: true });
    }
    return;
  }

  const subpersonality = await createSubpersonality(defaultName);
  await itemStorage.user.setAciAndDeviceId(
    subpersonality.getCheckedAci('ensureLocalAccount'),
    DEVICE_ID
  );
  await itemStorage.put('hasStoriesDisabled', true);
  await itemStorage.put('hasCompletedUsernameOnboarding', true);
  await markDone();
  notifyUserChanged(false);
}

const switchQueue = new PQueue({ concurrency: 1 });

async function switchNow(
  id: string,
  read?: Readonly<{ conversation: ConversationModel; received_at: number }>
): Promise<void> {
  const subpersonality = window.ConversationController.get(id);
  strictAssert(subpersonality, 'switchSubpersonality: unknown subpersonality');
  const reader = {
    id: subpersonality.id,
    aci: subpersonality.getCheckedAci('switchSubpersonality'),
  };

  if (read != null) {
    await markReadLocally(read.conversation, read, reader);
  }
  const conversations = window.ConversationController.getAll();
  const groups = conversations.filter(conversation =>
    isGroupV2(conversation.attributes)
  );
  const unreadCounts = await Promise.all(
    groups.map(async conversation =>
      isMember(conversation.attributes, reader.aci)
        ? countUnread(conversation.id, reader)
        : undefined
    )
  );
  const lastMessages = await Promise.all(
    groups.map(async conversation =>
      conversation.get('lastMessageAuthorAci') == null
        ? DataReader.getConversationMessageStats({
            conversationId: conversation.id,
            includeStoryReplies: false,
          })
        : undefined
    )
  );

  drop(itemStorage.user.setAciAndDeviceId(reader.aci, DEVICE_ID));
  notifyUserChanged(false);
  groups.forEach((conversation, index) => {
    const counts = unreadCounts[index];
    const left = counts == null;
    const [unreadCount, unreadMentionsCount] = counts ?? [0, 0];
    if (
      Boolean(conversation.get('left')) !== left ||
      conversation.get('unreadCount') !== unreadCount ||
      conversation.get('unreadMentionsCount') !== unreadMentionsCount
    ) {
      conversation.set(
        { left, unreadCount, unreadMentionsCount },
        { noTrigger: true }
      );
      drop(DataWriter.updateConversation(conversation.attributes));
    }
    const { preview, activity } = lastMessages[index] ?? {};
    if (preview != null) {
      conversation.set(conversation.getLastMessageData(preview, activity), {
        noTrigger: true,
      });
      drop(DataWriter.updateConversation(conversation.attributes));
    }
  });
  for (const conversation of conversations) {
    conversation.oldCachedProps = conversation.cachedProps;
    conversation.cachedProps = null;
  }
  window.reduxActions.conversations.conversationsUpdated(
    conversations.map(conversation => conversation.format())
  );
  window.ConversationController.updateUnreadCount();
}

export async function switchSubpersonality(id: string): Promise<void> {
  await switchQueue.add(() => switchNow(id));
}

export async function speakAs(id: string): Promise<void> {
  await switchQueue.add(async () => {
    const ourConversationId =
      window.ConversationController.getOurConversationId();
    const state = window.reduxStore.getState();
    const conversationId = getSelectedConversationId(state);
    const conversation = window.ConversationController.get(conversationId);
    if (
      id === ourConversationId ||
      conversation?.get('draftEditMessage') != null
    ) {
      return;
    }

    const aci = window.ConversationController.get(id)?.getAci();
    const isSpeakerMember =
      conversation != null &&
      aci != null &&
      isMember(conversation.attributes, aci);
    const { messagesByConversation, messagesLookup } = state.conversations;
    const messages = messagesByConversation[conversationId ?? ''];
    const newestMessage = messages?.isNearBottom
      ? messagesLookup[messages.messageIds.at(-1) ?? '']
      : undefined;

    await switchNow(
      id,
      isSpeakerMember && newestMessage != null
        ? { conversation, received_at: newestMessage.received_at }
        : undefined
    );

    if (isSpeakerMember) {
      window.reduxActions.composer.setComposerFocus(conversation.id);
    } else if (conversationId != null) {
      const hasNotes =
        window.ConversationController.get(id)?.get('active_at') != null;
      window.reduxActions.conversations.showConversation({
        conversationId:
          conversationId === ourConversationId && hasNotes ? id : undefined,
      });
    }
  });
}

export async function deleteSubpersonality(id: string): Promise<void> {
  const subpersonality = window.ConversationController.get(id);
  const remainingIds = getSubpersonalityIds().filter(other => other !== id);
  const [nextId] = remainingIds;
  const aci = subpersonality?.getAci();
  strictAssert(
    subpersonality != null && aci != null && nextId != null,
    'deleteSubpersonality: cannot delete the last subpersonality'
  );

  if (aci === itemStorage.user.getAci()) {
    await switchSubpersonality(nextId);
  }

  await Promise.all(
    window.ConversationController.getAll()
      .filter(conversation => isMember(conversation.attributes, aci))
      .map(async conversation => {
        if (conversation.get('isDialogue')) {
          await conversation.destroyMessages({ source: 'local-delete' });
          window.ConversationController.dangerouslyRemoveById(conversation.id);
          await removeConversation(conversation.id);
          return;
        }
        conversation.set({
          membersV2: conversation
            .get('membersV2')
            ?.filter(member => member.aci !== aci),
        });
        await DataWriter.updateConversation(conversation.attributes);
      })
  );
  await subpersonality.destroyMessages({ source: 'local-delete' });
  await itemStorage.put('subpersonalities', remainingIds);
}

async function createGroupConversation(
  memberAcis: ReadonlyArray<AciString>,
  attributes: Partial<ConversationAttributesType>
): Promise<ConversationModel> {
  const masterKey = getRandomBytes(MASTER_KEY_LENGTH);
  const fields = deriveGroupFields(masterKey);
  const ourAci = itemStorage.user.getCheckedAci();

  return window.ConversationController.getOrCreateAndWait(
    Bytes.toBase64(fields.id),
    'group',
    {
      ...attributes,
      revision: 0,
      publicParams: Bytes.toBase64(fields.publicParams),
      secretParams: Bytes.toBase64(fields.secretParams),
      accessControl: {
        attributes: AccessRequired.MEMBER,
        members: AccessRequired.MEMBER,
        addFromInviteLink: AccessRequired.UNSATISFIABLE,
        memberLabel: AccessRequired.MEMBER,
      },
      membersV2: memberAcis.map(aci => ({
        aci,
        role:
          attributes.isDialogue || aci === ourAci
            ? MemberRole.ADMINISTRATOR
            : MemberRole.DEFAULT,
        joinedAtVersion: 0,
      })),
      pendingMembersV2: [],
      addedBy: ourAci,
      groupVersion: 2,
      masterKey: Bytes.toBase64(masterKey),
      profileSharing: true,
      timestamp: Date.now(),
    }
  );
}

export async function createLocalGroup({
  name,
  avatar,
  avatars,
  expireTimer,
  conversationIds,
}: Parameters<typeof createGroupV2>[0]): Promise<ConversationModel> {
  const ourAci = itemStorage.user.getCheckedAci();
  const memberAcis = conversationIds
    .map(id => window.ConversationController.get(id)?.getAci())
    .filter(isNotNil);

  const conversation = await createGroupConversation([ourAci, ...memberAcis], {
    name,
    active_at: Date.now(),
    avatar: avatar && {
      ...(await writeNewAttachmentData(avatar)),
      hash: computeHash(avatar),
    },
    avatars,
    groupVerifiedNameHash: computeGroupNameHash(name),
  });

  const timestamp = Date.now();
  const createdTheGroupMessage = new MessageModel({
    ...generateMessageId(incrementMessageCounter()),

    schemaVersion: MAX_MESSAGE_SCHEMA,
    type: 'group-v2-change',
    sourceServiceId: ourAci,
    conversationId: conversation.id,
    readStatus: ReadStatus.Read,
    received_at_ms: timestamp,
    timestamp,
    seenStatus: SeenStatus.Seen,
    sent_at: timestamp,
    groupV2Change: {
      from: ourAci,
      details: [{ type: 'create' }],
    },
  });
  await window.MessageCache.saveMessage(createdTheGroupMessage, {
    forceSave: true,
  });
  window.MessageCache.register(createdTheGroupMessage);
  drop(conversation.onNewMessage(createdTheGroupMessage));

  if (expireTimer) {
    await conversation.updateExpirationTimer(expireTimer, {
      reason: 'createLocalGroup',
      version: undefined,
    });
  }

  return conversation;
}

async function getOrCreateDialogue(
  partner: ConversationModel
): Promise<ConversationModel> {
  const ourAci = itemStorage.user.getCheckedAci();
  const partnerAci = partner.getCheckedAci('getOrCreateDialogue');

  return (
    window.ConversationController.getAll().find(
      conversation =>
        conversation.get('isDialogue') &&
        isMember(conversation.attributes, ourAci) &&
        isMember(conversation.attributes, partnerAci)
    ) ?? createGroupConversation([ourAci, partnerAci], { isDialogue: true })
  );
}

export async function getConversationIdForSubpersonality(
  conversationId: string,
  messageId?: string
): Promise<string> {
  const conversation = window.ConversationController.get(conversationId);
  if (conversation == null) {
    return conversationId;
  }

  if (
    getSubpersonalityIds().includes(conversation.id) &&
    !isMe(conversation.attributes)
  ) {
    if (messageId == null) {
      return (await getOrCreateDialogue(conversation)).id;
    }
    await switchSubpersonality(conversation.id);
    return conversation.id;
  }

  const firstMemberAci = conversation.get('membersV2')?.[0]?.aci;
  if (
    firstMemberAci != null &&
    !isMember(conversation.attributes, itemStorage.user.getCheckedAci())
  ) {
    await switchSubpersonality(firstMemberAci);
  }
  return conversation.id;
}

export function getDialogueProps(
  props: ConversationType,
  attributes: Pick<ConversationAttributesType, 'membersV2'>
): ConversationType {
  const ourAci = itemStorage.user.getAci();
  const partnerAci = attributes.membersV2?.find(
    ({ aci }) => aci !== ourAci
  )?.aci;
  const partner =
    partnerAci == null
      ? undefined
      : window.ConversationController.get(partnerAci)?.format();
  if (partner == null) {
    return props;
  }

  return {
    ...props,
    ...pick(partner, ...DIALOGUE_PARTNER_PROPS),
    type: 'direct',
    acknowledgedGroupNameCollisions: undefined,
    canAddNewMembers: false,
    canEditGroupInfo: false,
    groupId: undefined,
    groupLink: undefined,
    groupVersion: undefined,
    sortedGroupMembers: undefined,
    storySendMode: undefined,
  };
}
