/** A plain-English problem with the running Node.js version, or undefined when it is new enough. */
export function nodeVersionProblem(version: string, minMajor: number): string | undefined {
  const major = Number(/^v?(\d+)\./.exec(version)?.[1]);
  if (!Number.isInteger(major)) return `could not read the Node.js version (${version}).`;
  return major >= minMajor
    ? undefined
    : `this needs Node.js ${minMajor} or newer (this is ${version}).`;
}
