import type { Plugin } from 'imapkit';

const encodedPart = /(Content-Transfer-Encoding: base64\r\n(?:.+\r\n)*\r\n)([A-Za-z0-9+/=\r\n]*)/gi;

/**
 * Lets SEARCH TEXT look at what a message says, as real servers do. By itself the server looks at
 * the source, where the words of an encoded part are not to be found.
 */
export const searchText: Plugin = (server) => {
  server.searchHandlers.TEXT = (_connection, message, _index, words: string) => {
    const source = Buffer.from(String(message.raw), 'latin1').toString();
    const text = source.replace(
      encodedPart,
      (_all, head: string, content: string) => head + Buffer.from(content, 'base64').toString(),
    );
    // The words come as they were sent, one character for each byte.
    const wanted = Buffer.from(words, 'latin1').toString().toLowerCase();
    return text.toLowerCase().includes(wanted);
  };
};
