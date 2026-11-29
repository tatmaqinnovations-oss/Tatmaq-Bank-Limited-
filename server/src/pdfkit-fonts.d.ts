// The PDF library's standard-font data modules are plain objects; the published typings do not describe them.
declare module 'pdfkit/standard-fonts/*' {
  const data: object;
  export default data;
}
