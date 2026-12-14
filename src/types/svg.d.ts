/** SVG files are bundled as their text (esbuild's "text" loader). */
declare module '*.svg' {
  const content: string
  export default content
}
