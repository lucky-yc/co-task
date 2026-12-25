/** Join truthy class names; tiny helper shared by UI primitives and app code. */
export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}
