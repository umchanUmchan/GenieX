import remarkGfm, { type Options } from "remark-gfm";

/**
 * How replies are read as Markdown. Korean writes ranges with one tilde ("5~10만 원"), and two of
 * them in a line would strike out what is between and drop the tildes. `~~text~~` still does.
 */
export const REMARK_PLUGINS: [typeof remarkGfm, Options][] = [[remarkGfm, { singleTilde: false }]];
