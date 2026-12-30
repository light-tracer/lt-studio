const dialog = document.querySelector<HTMLDialogElement>('#confirm')!;
const part = (name: string) => dialog.querySelector<HTMLElement>('#confirm-' + name)!;

// window.confirm() freezes the renderer, MCP calls included, and cannot name its buttons.
export function ask(title: string, text: string, action: string, danger = false) {
  part('title').textContent = title;
  part('text').textContent = text;
  part('ok').textContent = action;
  part('ok').className = danger ? 'danger' : 'primary';
  dialog.showModal();
  part(danger ? 'cancel' : 'ok').focus();
  // The close event arrives later and could answer the next question instead.
  return new Promise<boolean>((resolve) => {
    const answer = (event: Event, agreed: boolean) => {
      event.preventDefault();
      dialog.close();
      resolve(agreed);
    };
    dialog.querySelector('form')!.onsubmit = (e) =>
      answer(e, (e.submitter as HTMLButtonElement | null)?.value === 'ok');
    dialog.oncancel = (e) => answer(e, false);
  });
}
