import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { createRoot } from 'react-dom/client';

import '../sandboxedInit.dom.ts';
import { AxoButton } from '@signalapp/axo/AxoButton';
import { AxoPasswordField } from '@signalapp/axo/AxoPasswordField';
import { tw } from '@signalapp/axo/tw';
import {
  Description,
  InputContainer,
  Title,
} from '../../components/standaloneRegistration/util/StepComponents.dom.tsx';
import { TitlebarDragArea } from '../../components/TitlebarDragArea.dom.tsx';
import { useEscapeHandling } from '../../hooks/useEscapeHandling.dom.ts';
import {
  MIN_PASSWORD_LENGTH,
  type PasswordMode,
} from '../../severance/password.std.ts';
import { strictAssert } from '../../util/assert.std.ts';
import { drop } from '../../util/drop.std.ts';
import { setDocumentLocale } from '../../util/setDocumentLocale.dom.ts';
import { AppProvider } from '../AppProvider.dom.tsx';

type FieldName = 'current' | 'next' | 'repeat';
type FieldError = Readonly<{ name: FieldName; text: string }>;

const FIELDS: Record<PasswordMode, ReadonlyArray<FieldName>> = {
  unlock: ['current'],
  set: ['next', 'repeat'],
  change: ['current', 'next', 'repeat'],
  remove: ['current'],
};

const { i18n } = window.SignalContext;
const { submitPassword } = window as unknown as {
  submitPassword: (current: string, next: string) => Promise<boolean>;
};
const mode = new URLSearchParams(window.location.search).get(
  'mode'
) as PasswordMode;

const PLACEHOLDERS: Record<FieldName, string> = {
  current: i18n(
    mode === 'unlock' ? 'icu:Password__title' : 'icu:Password__current'
  ),
  next: i18n('icu:Password__new'),
  repeat: i18n('icu:Password__repeat'),
};
const LENGTH_HINT = i18n('icu:Password__length', {
  length: MIN_PASSWORD_LENGTH,
});

function cancel() {
  window.close();
}

function PasswordWindow(): JSX.Element {
  const [values, setValues] = useState({ current: '', next: '', repeat: '' });
  const [error, setError] = useState<FieldError>();
  const [isPending, setIsPending] = useState(false);

  useEscapeHandling(mode === 'unlock' || isPending ? undefined : cancel);
  useEffect(() => {
    if (error != null) {
      document.querySelector<HTMLInputElement>(`#${error.name}`)?.select();
    }
  }, [error]);

  const isIncomplete = FIELDS[mode].some(name => values[name] === '');

  async function submit() {
    if (FIELDS[mode].includes('next')) {
      if (Array.from(values.next).length < MIN_PASSWORD_LENGTH) {
        setError({ name: 'next', text: LENGTH_HINT });
        return;
      }
      if (values.next !== values.repeat) {
        const text = i18n('icu:Password__error--mismatch');
        setError({ name: 'repeat', text });
        return;
      }
    }
    setIsPending(true);
    try {
      if (await submitPassword(values.current, values.next)) {
        return;
      }
      setError({ name: 'current', text: i18n('icu:Password__error--wrong') });
    } catch {
      const text = i18n('icu:Password__error--failed');
      setError({ name: FIELDS[mode][0] ?? 'current', text });
    }
    setIsPending(false);
  }

  return (
    <form
      className={tw(
        'flex min-h-screen flex-col items-center justify-center px-9 py-8 text-center text-balance'
      )}
      onSubmit={event => {
        event.preventDefault();
        drop(submit());
      }}
    >
      <TitlebarDragArea />
      <div className="module-splash-screen__logo module-splash-screen__logo--96" />
      <Title text={i18n(`icu:Password__title--${mode}`)} />
      <Description>{i18n(`icu:Password__description--${mode}`)}</Description>
      <div className={tw('mt-6 w-full')}>
        {FIELDS[mode].map((name, index) => (
          <InputContainer
            key={name}
            helperElement={
              <div
                role={error?.name === name ? 'alert' : undefined}
                className={tw(
                  'ms-1 mt-1 min-h-6 w-full pb-2 text-start type-body-small',
                  error?.name === name ? 'text-destructive' : 'text-secondary'
                )}
              >
                {error?.name === name
                  ? error.text
                  : name === 'next' && LENGTH_HINT}
              </div>
            }
          >
            <AxoPasswordField.Root
              id={name}
              value={values[name]}
              onValueChange={value => {
                setValues({ ...values, [name]: value });
                setError(undefined);
              }}
              maxGraphemes={1024}
              maxBytes={4096}
              disabled={isPending}
            >
              <AxoPasswordField.Input
                placeholder={PLACEHOLDERS[name]}
                autoComplete={
                  name === 'current' ? 'current-password' : 'new-password'
                }
                autoFocus={index === 0}
              />
              <AxoPasswordField.Reveal />
            </AxoPasswordField.Root>
          </InputContainer>
        ))}
      </div>
      <div className={tw('mt-2 flex w-full gap-2')}>
        {mode !== 'unlock' && (
          <AxoButton.Root
            variant="subtle-secondary"
            size="lg"
            width="grow"
            disabled={isPending}
            onClick={cancel}
          >
            {i18n('icu:cancel')}
          </AxoButton.Root>
        )}
        <AxoButton.Root
          variant={mode === 'remove' ? 'strong-destructive' : 'strong-primary'}
          size="lg"
          width="grow"
          pending={isPending}
          disabled={isIncomplete}
          onClick={submit}
        >
          {i18n(
            mode === 'unlock'
              ? 'icu:Password__unlock'
              : `icu:Password__title--${mode}`
          )}
        </AxoButton.Root>
        <input type="submit" hidden disabled={isIncomplete} />
      </div>
    </form>
  );
}

setDocumentLocale(document);

const app = document.getElementById('app');
strictAssert(app != null, 'No #app');

createRoot(app).render(
  <AppProvider>
    <PasswordWindow />
  </AppProvider>
);
