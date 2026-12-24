import { useEffect, useRef } from 'react';

/** For a <dialog> that opens over the rest of the app as soon as it is rendered. */
export function useModal() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  return dialog;
}
