// The first `max` code points of a text, with an ellipsis when it was cut.
export function clip(text: string, max: number): string {
  const cps = Array.from(text)
  return cps.length > max ? `${cps.slice(0, max).join('').trimEnd()}…` : text
}
