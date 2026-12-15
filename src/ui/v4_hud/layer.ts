import './hudTheme.css';

/** A full-viewport HUD layer. Only its buttons take pointer input. */
export function layer(host: HTMLElement, name: string, markup: string) {
  const root = document.createElement('div');
  root.className = `rumble-hud ${name}`;
  root.hidden = true;
  root.innerHTML = markup;
  host.append(root);
  const find = <Element extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<Element>(selector)!;
  return { root, find };
}

/** Writes text only when it changes, so per-frame updates stay cheap. */
export function write(element: Element, text: string) {
  if (element.textContent !== text) element.textContent = text;
}
