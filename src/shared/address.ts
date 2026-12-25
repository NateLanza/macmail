/** One mail address and nothing beside it. A mail library would read a name or a list from others. */
const pattern = /^[^\s<>(),;:"\\[\]@\p{Cc}]+@[^\s<>(),;:"\\[\]@\p{Cc}]+$/u;

export const isAddress = (text: string) => pattern.test(text);
