export const MIN_PASSWORD_LENGTH = 16;

export type PasswordMode = 'unlock' | 'encrypt' | 'set' | 'change';
export type PasswordError = 'wrong' | 'short';
export type PasswordProps = Readonly<{
  mode: PasswordMode;
  messages: Record<
    | 'title'
    | 'description'
    | 'current'
    | 'next'
    | 'repeat'
    | 'button'
    | 'mismatch'
    | 'busy'
    | PasswordError,
    string
  >;
}>;
