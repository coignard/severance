import { useState, type JSX } from 'react';
import { AxoConfirmDialog } from '@signalapp/axo/AxoConfirmDialog';
import { AxoDropdownMenu } from '@signalapp/axo/AxoDropdownMenu';
import { AxoSymbol } from '@signalapp/axo/AxoSymbol';
import { tw } from '@signalapp/axo/tw';

import { Avatar, AvatarSize } from './Avatar.dom.tsx';
import type { ConversationType } from '../state/ducks/conversations.preload.ts';
import type { LocalizerType } from '../types/Util.std.ts';

export type SubpersonalitySwitcherProps = Readonly<{
  i18n: LocalizerType;
  me: ConversationType;
  platform: string;
  subpersonalities: ReadonlyArray<ConversationType>;
  onSelect: (conversationId: string) => void;
  onAdd: () => void;
  onEditProfile: () => void;
  onDelete: () => void;
}>;

function SubpersonalityAvatar({
  i18n,
  subpersonality,
  size,
}: Readonly<{
  i18n: LocalizerType;
  subpersonality: ConversationType;
  size: AvatarSize;
}>): JSX.Element {
  return (
    <Avatar
      avatarPlaceholderGradient={subpersonality.avatarPlaceholderGradient}
      avatarUrl={subpersonality.avatarUrl}
      badge={undefined}
      color={subpersonality.color}
      conversationType="direct"
      hasAvatar={subpersonality.hasAvatar}
      i18n={i18n}
      profileName={subpersonality.profileName}
      size={size}
      title={subpersonality.title}
    />
  );
}

export function SubpersonalitySwitcher({
  i18n,
  me,
  platform,
  subpersonalities,
  onSelect,
  onAdd,
  onEditProfile,
  onDelete,
}: SubpersonalitySwitcherProps): JSX.Element {
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const shortcutModifier =
    platform === 'darwin' ? '⌘' : `${i18n('icu:Keyboard--Key--ctrl')}+`;

  return (
    <>
      <AxoDropdownMenu.Root>
        <AxoDropdownMenu.Trigger>
          <button
            type="button"
            aria-label={i18n('icu:Subpersonalities__title')}
            className={tw('rounded-full focus-visible:axo-focus-ring')}
          >
            <SubpersonalityAvatar
              i18n={i18n}
              subpersonality={me}
              size={AvatarSize.TWENTY_EIGHT}
            />
          </button>
        </AxoDropdownMenu.Trigger>
        <AxoDropdownMenu.Content>
          <AxoDropdownMenu.Header label={i18n('icu:Subpersonalities__title')} />
          {subpersonalities.map((subpersonality, index) => (
            <AxoDropdownMenu.CustomItem
              key={subpersonality.id}
              textValue={subpersonality.title}
              keyboardShortcut={
                index < 9 ? `${shortcutModifier}${index + 1}` : undefined
              }
              leading={
                <SubpersonalityAvatar
                  i18n={i18n}
                  subpersonality={subpersonality}
                  size={AvatarSize.TWENTY_FOUR}
                />
              }
              text={subpersonality.title}
              suffix={
                subpersonality.id === me.id && (
                  <AxoSymbol.Icon size={14} symbol="check" label={null} />
                )
              }
              onSelect={() => onSelect(subpersonality.id)}
            />
          ))}
          <AxoDropdownMenu.Separator />
          <AxoDropdownMenu.Item symbol="person-plus" onSelect={onAdd}>
            {i18n('icu:Subpersonalities__add')}
          </AxoDropdownMenu.Item>
          <AxoDropdownMenu.Item symbol="pencil" onSelect={onEditProfile}>
            {i18n('icu:ProfileEditorModal--profile')}
          </AxoDropdownMenu.Item>
          <AxoDropdownMenu.Item
            symbol="trash"
            variant="destructive"
            disabled={subpersonalities.length < 2}
            onSelect={() => setIsConfirmingDelete(true)}
          >
            {i18n('icu:Subpersonalities__delete')}
          </AxoDropdownMenu.Item>
        </AxoDropdownMenu.Content>
      </AxoDropdownMenu.Root>
      <AxoConfirmDialog.Root
        open={isConfirmingDelete}
        onOpenChange={setIsConfirmingDelete}
        title={i18n('icu:Subpersonalities__delete-title', { name: me.title })}
        description={i18n('icu:Subpersonalities__delete-body')}
      >
        <AxoConfirmDialog.Cancel />
        <AxoConfirmDialog.Action
          variant="strong-destructive"
          onClick={onDelete}
        >
          {i18n('icu:delete')}
        </AxoConfirmDialog.Action>
      </AxoConfirmDialog.Root>
    </>
  );
}
