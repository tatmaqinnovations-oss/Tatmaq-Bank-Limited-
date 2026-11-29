import * as pdfkit from 'pdfkit';
import Helvetica from 'pdfkit/standard-fonts/Helvetica';
import HelveticaBold from 'pdfkit/standard-fonts/HelveticaBold';
import HelveticaBoldOblique from 'pdfkit/standard-fonts/HelveticaBoldOblique';
import HelveticaOblique from 'pdfkit/standard-fonts/HelveticaOblique';

/**
 * The PDF library normally reads its standard font files from its own package folder, which does not exist once the server is bundled into
 * the single file that runs on Vercel. It supports being given the font data instead, so the fonts the documents use travel inside the bundle.
 * Import this module before creating a PDF document.
 */
const { registerStdFonts } = pdfkit as unknown as { registerStdFonts: (...fonts: object[]) => void };
registerStdFonts(Helvetica, HelveticaBold, HelveticaBoldOblique, HelveticaOblique);
