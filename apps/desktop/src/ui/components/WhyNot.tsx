/**
 * Why a button cannot be pressed yet, in words next to it (Run 4 W10.3): a grey button that says nothing leaves a person
 * guessing. Shown only while the reason holds; the button names it in its description too.
 */
export function WhyNot({ when, id, children }: { when: unknown; id: string; children: string }) {
  if (!when) return null;
  return <span className="why-not small" id={id} role="note">{children}</span>;
}
