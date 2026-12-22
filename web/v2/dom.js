export const $ = selector => document.querySelector(selector);
// Create an element with optional text and class name.
export function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}
