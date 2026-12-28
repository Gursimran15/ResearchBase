// MathML elements used by math.tsx. React renders them; its typings omit them.
import 'react';

type MathProps = import('react').DetailedHTMLProps<import('react').HTMLAttributes<HTMLElement>, HTMLElement> & { display?: 'block' | 'inline' };

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      math: MathProps;
      mrow: MathProps;
      mi: MathProps;
      mn: MathProps;
      mo: MathProps;
      msub: MathProps;
      msup: MathProps;
      mfrac: MathProps;
      munderover: MathProps;
    }
  }
}
