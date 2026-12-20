// Calendar day (YYYY-MM-DD) in Toronto for an instant. Shared by the server and the browser.
const day = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});
export const torontoDate = (when = new Date()) => day.format(new Date(when));
