// The card form and the template markup use fixed ids, so two template checkouts on one page would
// share them: a label or an aria reference in one checkout would point into the other. Each
// template root gets its own suffix; the original id stays in data-ff-id, where the card form and
// the CSS look for it.

const ID_LIST_ATTRIBUTES = [
  'for',
  'aria-controls',
  'aria-labelledby',
  'aria-describedby',
];
const URL_ATTRIBUTES = ['clip-path', 'mask', 'filter', 'fill'];

let instances = 0;

export function scopeIds(root: HTMLElement): void {
  instances += 1;
  const suffix = `ff-tpl-${instances}`;
  const renamed = new Map<string, string>();
  root.querySelectorAll('[id]').forEach(el => {
    const original = el.getAttribute('data-ff-id') ?? el.id;
    const scoped = `${original}--${suffix}`;
    renamed.set(el.id, scoped);
    el.setAttribute('data-ff-id', original);
    el.id = scoped;
  });
  root.querySelectorAll('*').forEach(el => {
    ID_LIST_ATTRIBUTES.forEach(name => {
      const value = el.getAttribute(name);
      if (value) {
        const ids = value.split(/\s+/).map(id => renamed.get(id) ?? id);
        el.setAttribute(name, ids.join(' '));
      }
    });
    URL_ATTRIBUTES.forEach(name => {
      const value = el.getAttribute(name);
      if (value) {
        el.setAttribute(
          name,
          value.replace(/url\(#([^)]+)\)/g, (match, id: string) =>
            renamed.has(id) ? `url(#${renamed.get(id)})` : match
          )
        );
      }
    });
  });
}
