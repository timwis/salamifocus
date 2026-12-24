import { useModal } from './modal.ts';
import { perspectives } from './navigation.ts';
import { isMac } from './platform.ts';

const alt = isMac ? 'Option' : 'Alt';
const command = isMac ? 'Cmd' : 'Ctrl';

// A summary of docs/keyboard.md, which says more about each.
const groups: { title: string; shortcuts: [keys: string[], does: string][] }[] = [
  {
    title: 'Everywhere',
    shortcuts: [
      [perspectives.map((p) => p.key), perspectives.map((p) => p.name).join(', ')],
      [['Tab', 'Shift+Tab'], 'Next or previous region: navigation, sidebar, outline'],
      [['↑', '↓'], 'Move within a region'],
      [['Home', 'End'], 'First or last row of a sidebar or the outline'],
      [['Enter'], 'In the navigation: go into the perspective'],
      [['C'], 'Capture to the Inbox'],
      [['V', 'Shift+V'], 'Show Available, Remaining or Everything'],
      [['!'], 'Conflicts: changes that met one made on another device'],
      [[','], 'Settings'],
      [['?'], 'These shortcuts'],
    ],
  },
  {
    title: 'Tasks',
    shortcuts: [
      [['Enter'], 'Edit, starting with the title'],
      [['P', 'T'], 'Edit the project or the tags'],
      [['F'], 'Flag, or take the flag away'],
      [['Space'], 'Complete, or bring back'],
      [['D'], 'Drop, or restore'],
      [['Delete'], 'Delete'],
      [['N'], 'New task after this one, in Projects and Tags'],
      [[`${alt}+↑`, `${alt}+↓`], 'Move up or down, in Projects'],
      [[']', '['], 'Indent or outdent, in Projects'],
      [['L'], 'Play or stop a voice capture’s recording'],
      [['H'], 'History: the original capture and every change'],
      [['Enter', 'Space', 'D', 'Delete', 'H'], 'On a project’s heading: edit its dates, complete, drop or delete it, or show its history'],
    ],
  },
  {
    title: 'Editing a task',
    shortcuts: [
      [['Tab', 'Shift+Tab'], 'Next or previous field, keeping the change'],
      [['Enter'], 'Add the highlighted project or tag, or save and stop'],
      [[`${command}+Enter`], 'Save and stop, from the note'],
      [['Escape'], 'Abandon this field and stop'],
      [['↑', '↓'], 'Choose a project, a tag or how it repeats'],
      [['Backspace'], 'In an empty field: remove the project or the last tag'],
    ],
  },
  {
    title: 'Sidebars',
    shortcuts: [
      [['→', '←'], 'Expand or collapse, or go in or out a level'],
      [['Space'], 'Select, or clear the selection'],
      [[`${command}+↑`, `${command}+↓`], 'Move without selecting'],
    ],
  },
  {
    title: 'Projects and Tags sidebars',
    shortcuts: [
      [['N'], 'New project or tag'],
      [['Enter', 'F2'], 'Rename'],
      [[`${alt}+↑`, `${alt}+↓`], 'Move up or down'],
      [[']', '['], 'Move into the folder or tag above, or out'],
      [['Delete'], 'Delete'],
      [['H'], 'History: every change'],
    ],
  },
  {
    title: 'Projects sidebar',
    shortcuts: [
      [['S', 'F'], 'New single-action list or folder'],
      [['Shift+↑', 'Shift+↓'], 'Select several'],
      [['P'], 'Pause or resume'],
      [['E'], 'Complete or reopen'],
      [['D'], 'Drop or restore'],
    ],
  },
];

/** What each key does. Escape, ? or Done closes it. */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const dialog = useModal();
  return (
    <dialog
      ref={dialog}
      className="shortcuts"
      aria-labelledby="shortcuts-heading"
      onClose={onClose}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === '?') dialog.current?.close();
      }}
    >
      <header>
        <h2 id="shortcuts-heading">Keyboard shortcuts</h2>
        <button type="button" onClick={() => dialog.current?.close()}>
          Done
        </button>
      </header>
      <div className="shortcut-groups">
        {groups.map(({ title, shortcuts }) => (
          <section key={title}>
            <h3>{title}</h3>
            <dl>
              {shortcuts.map(([keys, does]) => (
                <div key={does}>
                  <dt>
                    {keys.map((key) => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </dt>
                  <dd>{does}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </dialog>
  );
}
