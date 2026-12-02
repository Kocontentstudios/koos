import type { EndCardFit } from "./end-card-fit";

/** A stand-in for the end card's measured fit: a line fits when it has at
 *  most `chars` characters. Gate tests use it so planVideo never starts a
 *  satori render; end-card-fit.smoke.test.ts measures the real faces. */
export function fitByChars(chars = 40): EndCardFit & { asked: string[] } {
  const asked: string[] = [];
  const fit = Object.assign(
    async (text: string) => {
      asked.push(text);
      return text.trim().length <= chars;
    },
    { asked },
  );
  return fit;
}
