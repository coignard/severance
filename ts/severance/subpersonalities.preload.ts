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
  type ConfigKeyType,
  restoreRemoteConfigFromStorage,
} from '../RemoteConfig.std.ts';
import { DataReader, DataWriter } from '../sql/Client.dom.ts';
import type {
  ConversationType,
  MessageWithUIFieldsType,
} from '../state/ducks/conversations.preload.ts';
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
import {
  isDirectConversation,
  isGroupV2,
  isMe,
} from '../util/whatTypeOfConversation.dom.ts';
import { countUnread, markReadLocally } from './localJobs.dom.ts';

import AccessRequired = Proto.AccessControl.AccessRequired;
import MemberRole = Proto.Member.Role;

const { mapValues, omit, pick, uniq } = lodash;

const DEVICE_ID = 1;
const MEDIA_ROOT_KEY_LENGTH = 32;

const LOCAL_REMOTE_CONFIG = {
  'desktop.pollSend1to1.prod': '1.0.0',
  'desktop.privateReply.send.prod': '1.0.0',
  'global.groupsv2.groupSizeHardLimit': '1001',
  'global.groupsv2.maxGroupSize': '151',
  'global.pinnedChatLimit': '1000',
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

const NOTES_PROPS = [
  'activeAt',
  'isPinned',
  'lastMessage',
  'lastUpdated',
  'markedUnread',
  'muteExpiresAt',
  'shouldShowDraft',
] as const satisfies ReadonlyArray<keyof ConversationType>;

export function getSubpersonalityIds(): ReadonlyArray<string> {
  return itemStorage.get('subpersonalities', []);
}

export function isSubpersonalityMember(
  conversation: ConversationModel,
  id: string
): boolean {
  const aci = window.ConversationController.get(id)?.getAci();
  return aci != null && isMember(conversation.attributes, aci);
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
  await itemStorage.put(
    'remoteConfig',
    mapValues(LOCAL_REMOTE_CONFIG, (value, name) => ({
      name: name as ConfigKeyType,
      enabled: true,
      value,
    }))
  );
  restoreRemoteConfigFromStorage({ storage: itemStorage });
  if (itemStorage.get('backupMediaRootKey') == null) {
    await itemStorage.put(
      'backupMediaRootKey',
      getRandomBytes(MEDIA_ROOT_KEY_LENGTH)
    );
  }
  if (!(await DataReader.hasAllChatsChatFolder())) {
    window.reduxActions.chatFolders.createAllChatsChatFolder();
  }
  if (itemStorage.user.getAci() != null) {
    for (const conversation of window.ConversationController.getAll()) {
      if (isDirectConversation(conversation.attributes)) {
        conversation.set({
          profileSharing: true,
          removalStage: getSubpersonalityIds().includes(conversation.id)
            ? undefined
            : 'justNotification',
        });
      }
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

const speakerQueue = new PQueue({ concurrency: 1 });

export function lockSpeaker(): Promise<() => void> {
  return new Promise(resolve => {
    drop(speakerQueue.add(() => new Promise<void>(resolve)));
  });
}

export function refreshConversations(): void {
  const conversations = window.ConversationController.getAll();
  for (const conversation of conversations) {
    conversation.oldCachedProps = conversation.cachedProps;
    conversation.cachedProps = null;
  }
  window.reduxActions.conversations.conversationsUpdated(
    conversations.map(conversation => conversation.format())
  );
}

async function switchNow(id: string): Promise<void> {
  const subpersonality = window.ConversationController.get(id);
  const aci = subpersonality?.getAci();
  strictAssert(
    subpersonality != null && aci != null,
    'switchSubpersonality: unknown subpersonality'
  );
  const chats = await Promise.all(
    window.ConversationController.getAll()
      .filter(
        conversation =>
          conversation === subpersonality || isGroupV2(conversation.attributes)
      )
      .map(async conversation => {
        const left =
          conversation !== subpersonality &&
          !isMember(conversation.attributes, aci);
        const [counts, lastMessages] = await Promise.all([
          left ? undefined : countUnread(conversation.id, subpersonality),
          conversation.get('lastMessageAuthorAci') == null
            ? DataReader.getConversationMessageStats({
                conversationId: conversation.id,
                includeStoryReplies: false,
              })
            : undefined,
        ]);
        const [unreadCount, unreadMentionsCount] = counts ?? [0, 0];
        return {
          conversation,
          lastMessages,
          changes: { left, unreadCount, unreadMentionsCount },
        };
      })
  );

  drop(itemStorage.user.setAciAndDeviceId(aci, DEVICE_ID));
  notifyUserChanged(false);
  for (const { conversation, lastMessages, changes } of chats) {
    conversation.set(
      {
        ...changes,
        ...(lastMessages?.preview &&
          conversation.getLastMessageData(
            lastMessages.preview,
            lastMessages.activity
          )),
      },
      { noTrigger: true }
    );
    drop(DataWriter.updateConversation(conversation.attributes));
  }
  refreshConversations();
  window.ConversationController.updateUnreadCount();
}

export async function switchSubpersonality(id: string): Promise<void> {
  await speakerQueue.add(() => switchNow(id));
}

function getOpenChat(): {
  conversation: ConversationModel | undefined;
  seenMessage: MessageWithUIFieldsType | undefined;
} {
  const state = window.reduxStore.getState();
  const { messagesByConversation, messagesLookup } = state.conversations;
  const conversationId = getSelectedConversationId(state) ?? '';
  const messages = messagesByConversation[conversationId];
  return {
    conversation: window.ConversationController.get(conversationId),
    seenMessage: messages?.isNearBottom
      ? messagesLookup[messages.messageIds.at(-1) ?? '']
      : undefined,
  };
}

export async function speakAs(
  getSpeakerId: () => string | undefined
): Promise<void> {
  await speakerQueue.add(async () => {
    const speaker = window.ConversationController.get(getSpeakerId());
    const { conversation, seenMessage } = getOpenChat();
    if (
      speaker == null ||
      isMe(speaker.attributes) ||
      !getSubpersonalityIds().includes(speaker.id) ||
      conversation?.get('draftEditMessage') != null
    ) {
      return;
    }

    if (
      conversation != null &&
      seenMessage != null &&
      isSubpersonalityMember(conversation, speaker.id)
    ) {
      await markReadLocally(conversation, seenMessage, speaker);
    }
    if (getSubpersonalityIds().includes(conversation?.id ?? '')) {
      await speaker.preloadNewestMessages();
    }
    await switchNow(speaker.id);

    const chat = getOpenChat();
    if (chat.conversation == null) {
      return;
    }
    if (isSubpersonalityMember(chat.conversation, speaker.id)) {
      if (chat.seenMessage != null) {
        window.reduxActions.conversations.markMessageRead(
          chat.conversation.id,
          chat.seenMessage.id
        );
      }
      window.reduxActions.composer.setComposerFocus(chat.conversation.id);
      return;
    }
    window.reduxActions.conversations.showConversation({
      conversationId:
        getSubpersonalityIds().includes(chat.conversation.id) &&
        speaker.get('active_at') != null
          ? speaker.id
          : undefined,
    });
  });
}

export async function deleteSubpersonality(id: string): Promise<void> {
  await speakerQueue.add(async () => {
    const subpersonality = window.ConversationController.get(id);
    const nextId = getSubpersonalityIds().find(other => other !== id);
    const aci = subpersonality?.getAci();
    strictAssert(
      subpersonality != null && aci != null && nextId != null,
      'deleteSubpersonality: cannot delete the last subpersonality'
    );

    if (aci === itemStorage.user.getAci()) {
      await switchNow(nextId);
    }

    await Promise.all(
      window.ConversationController.getAll()
        .filter(conversation => isMember(conversation.attributes, aci))
        .map(async conversation => {
          if (conversation.get('isDialogue')) {
            await conversation.destroyMessages({ source: 'local-delete' });
            window.ConversationController.dangerouslyRemoveById(
              conversation.id
            );
            await removeConversation(conversation.id);
            return;
          }
          const members =
            conversation.get('membersV2')?.filter(other => other.aci !== aci) ??
            [];
          const hasAdmin = members.some(
            ({ role }) => role === MemberRole.ADMINISTRATOR
          );
          conversation.set({
            membersV2: members.map((member, index) =>
              hasAdmin || index > 0
                ? member
                : { ...member, role: MemberRole.ADMINISTRATOR }
            ),
          });
          await DataWriter.updateConversation(conversation.attributes);
        })
    );
    subpersonality.set({ removalStage: 'justNotification' });
    await subpersonality.destroyMessages({ source: 'local-delete' });
    await itemStorage.put(
      'subpersonalities',
      getSubpersonalityIds().filter(other => other !== id)
    );
  });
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

  const conversation = await createGroupConversation(
    uniq([ourAci, ...memberAcis]),
    {
      name,
      active_at: Date.now(),
      timestamp: Date.now(),
      avatar: avatar && {
        ...(await writeNewAttachmentData(avatar)),
        hash: computeHash(avatar),
      },
      avatars,
      groupVerifiedNameHash: computeGroupNameHash(name),
    }
  );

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

export function getAttributesFromPerspective(
  attributes: ConversationAttributesType
): ConversationAttributesType {
  return isMe(attributes)
    ? omit(attributes, 'nicknameGivenName', 'nicknameFamilyName', 'note')
    : attributes;
}

export function getPropsFromPerspective(
  props: ConversationType
): ConversationType {
  if (props.type === 'direct' && !props.isMe) {
    return omit(props, ...NOTES_PROPS);
  }
  if (!props.isDialogue) {
    return props;
  }

  const ourAci = itemStorage.user.getAci();
  const partnerAci = props.membersV2?.find(({ aci }) => aci !== ourAci)?.aci;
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
