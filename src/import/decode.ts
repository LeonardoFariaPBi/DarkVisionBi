// CSV byte decoding. UTF-8 first; Brazilian Excel exports are frequently
// cp1252, whose high bytes are invalid UTF-8 and would silently decode to
// replacement characters (U+FFFD) without a fatal flag.
export function decodeCsvBytes(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}