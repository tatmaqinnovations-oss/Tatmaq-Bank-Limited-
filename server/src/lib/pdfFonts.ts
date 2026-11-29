import * as pdfkit from 'pdfkit';
import Helvetica from 'pdfkit/standard-fonts/Helvetica';
import HelveticaBold from 'pdfkit/standard-fonts/HelveticaBold';
import HelveticaBoldOblique from 'pdfkit/standard-fonts/HelveticaBoldOblique';
import HelveticaOblique from 'pdfkit/standard-fonts/HelveticaOblique';
import TimesBold from 'pdfkit/standard-fonts/TimesBold';
import TimesBoldItalic from 'pdfkit/standard-fonts/TimesBoldItalic';
import TimesItalic from 'pdfkit/standard-fonts/TimesItalic';
import TimesRoman from 'pdfkit/standard-fonts/TimesRoman';

/**
 * The PDF library normally reads its standard font files from its own package folder, which does not exist once the server is bundled into
 * the single file that runs on Vercel. It supports being given the font data instead, so the fonts the documents use travel inside the bundle.
 * Import this module before creating a PDF document.
 */
const { registerStdFonts } = pdfkit as unknown as { registerStdFonts: (...fonts: object[]) => void };
registerStdFonts(Helvetica, HelveticaBold, HelveticaBoldOblique, HelveticaOblique, TimesRoman, TimesBold, TimesItalic, TimesBoldItalic);
