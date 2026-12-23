import {
  MIN_PASSWORD_LENGTH,
  type PasswordError,
  type PasswordProps,
} from '../../severance/password.std.ts';
import { strictAssert } from '../../util/assert.std.ts';

const { submitPassword } = window as unknown as {
  submitPassword: (
    current: string,
    next: string
  ) => Promise<PasswordError | undefined>;
};
const { mode, messages }: PasswordProps = JSON.parse(
  new URLSearchParams(window.location.search).get('props') ?? ''
);

function get<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  strictAssert(element, `Missing ${selector}`);
  return element;
}

const form = get<HTMLFormElement>('form');
const current = get<HTMLInputElement>('[name=current]');
const next = get<HTMLInputElement>('[name=next]');
const repeat = get<HTMLInputElement>('[name=repeat]');
const output = get('output');

get('h1').textContent = messages.title;
get('p').textContent = messages.description;
get('button').textContent = messages.button;
current.placeholder = messages.current;
next.placeholder = messages.next;
repeat.placeholder = messages.repeat;

const isNew = mode === 'set' || mode === 'change';
current.hidden = mode === 'set';
current.disabled = mode === 'set';
next.hidden = !isNew;
next.disabled = !isNew;
repeat.hidden = !isNew;
repeat.disabled = !isNew;
(mode === 'set' ? next : current).focus();

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (isNew && Array.from(next.value).length < MIN_PASSWORD_LENGTH) {
    output.textContent = messages.short;
    return;
  }
  if (isNew && next.value !== repeat.value) {
    output.textContent = messages.mismatch;
    return;
  }

  output.textContent = messages.busy;
  form.inert = true;
  try {
    const error = await submitPassword(current.value, next.value);
    output.textContent = error == null ? '' : messages[error];
  } catch (error) {
    output.textContent = String(error);
  }
  form.inert = false;
  current.select();
});
