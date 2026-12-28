/** Der Ordner der Quellen neben website/, Vorgabe docs */
export const docsDirOf = (dir = "docs") => {
  // Er steht in Dateipfaden und Mustern: ein schlichter Ordner neben website/, kein Weg hinaus
  if (!/^[\w-][\w.-]*(\/[\w-][\w.-]*)*$/.test(dir)) throw new Error(`docsDir: „${dir}“ muss ein Ordner neben website/ sein, etwa handbuch`);
  return dir;
};
