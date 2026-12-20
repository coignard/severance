import {
  type ClientZkGroupCipher,
  ProfileKey,
} from '@signalapp/libsignal-client/zkgroup.js';
import { v4 as generateUuid } from 'uuid';

import * as Bytes from '../Bytes.std.ts';
import { SignalService as Proto } from '../protobuf/index.std.ts';
import type { AciString, ServiceIdString } from '../types/ServiceId.std.ts';
import { toServiceIdObject } from '../util/ServiceId.node.ts';
import {
  encryptServiceId,
  getClientZkGroupCipher,
} from '../util/zkgroup.node.ts';

const localGroupAvatars = new Map<string, Uint8Array<ArrayBuffer>>();

export function storeLocalGroupAvatar(
  ciphertext: Uint8Array<ArrayBuffer>
): string {
  const key = generateUuid();
  localGroupAvatars.set(key, ciphertext);
  return key;
}

export function getLocalGroupAvatar(
  key: string
): Uint8Array<ArrayBuffer> | undefined {
  return localGroupAvatars.get(key);
}

export function encryptProfileKey(
  clientZkGroupCipher: ClientZkGroupCipher,
  profileKeyBase64: string,
  serviceId: ServiceIdString
): Uint8Array<ArrayBuffer> {
  return clientZkGroupCipher
    .encryptProfileKey(
      new ProfileKey(Bytes.fromBase64(profileKeyBase64)),
      toServiceIdObject(serviceId)
    )
    .serialize();
}

export function createLocalGroupChangeResponse(
  actions: Proto.GroupChange.Actions.Params,
  secretParams: string,
  sourceAci: AciString
): Proto.GroupChangeResponse.Params {
  return {
    groupChange: {
      actions: Proto.GroupChange.Actions.encode({
        ...actions,
        sourceUserId: encryptServiceId(
          getClientZkGroupCipher(secretParams),
          sourceAci
        ),
      }),
      serverSignature: null,
      changeEpoch: null,
    },
    groupSendEndorsementsResponse: null,
  };
}
