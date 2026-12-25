export const $ = selector => document.querySelector(selector);
// Create an element with optional text and class name.
export function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}
// The id sent with a change: clicking twice sends the same one, editing the form starts a new one.
export function requestIdFor(form) {
  let id = crypto.randomUUID();
  form.addEventListener('input', () => {
    id = crypto.randomUUID();
  });
  return () => id;
}
