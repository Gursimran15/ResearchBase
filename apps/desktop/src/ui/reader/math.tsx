import type { ReactNode } from 'react';
import type { EqPart } from '@researchbase/domain/document';

/** Render a short token string (e.g. "p(o)", "t+1") as MathML tokens. */
function tokens(s: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\d+(?:\.\d+)?)|([A-Za-zα-ωΑ-Ωθηε]+)|(\S)/g;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(s))) {
    if (m[1]) out.push(<mn key={i++}>{m[1]}</mn>);
    else if (m[2]) out.push(<mi key={i++}>{m[2]}</mi>);
    else out.push(<mo key={i++}>{m[3]}</mo>);
  }
  return out;
}

function row(s: string): ReactNode {
  // Always wrap: two keyed single tokens side by side (base and subscript) would share key 0.
  return <mrow>{tokens(s)}</mrow>;
}

/** MathML rendering of a synthetic equation description; no TeX engine needed. */
export function MathEq({ parts, text }: { parts: EqPart[]; text: string }) {
  return (
    <math display="block" aria-label={text}>
      <mrow>
        {parts.map((p, i) => {
          switch (p.t) {
            case 'mi':
              return <mi key={i}>{p.v}</mi>;
            case 'mn':
              return <mn key={i}>{p.v}</mn>;
            case 'mo':
              return <mo key={i}>{p.v}</mo>;
            case 'sub':
              return (
                <msub key={i}>
                  {row(p.base)}
                  {row(p.sub)}
                </msub>
              );
            case 'sup':
              return (
                <msup key={i}>
                  {row(p.base)}
                  {row(p.sup)}
                </msup>
              );
            case 'frac':
              return (
                <mfrac key={i}>
                  {row(p.num)}
                  {row(p.den)}
                </mfrac>
              );
            case 'sum':
              return (
                <munderover key={i}>
                  <mo>∑</mo>
                  {row(p.under)}
                  {row(p.over)}
                </munderover>
              );
          }
        })}
      </mrow>
    </math>
  );
}
