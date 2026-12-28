/** Whether words are a person's name, judged by how names are written and by words that never are one. */

const PARTICLE = /^(?:d[aeiou]|d[eo][rsn]|del|della|dell|dalla|di|du|das|van|von|vom|v\.|zu|zur|zum|der|den|het|te|ten|ter|tho|la|le|li|lo|los|las|y|e|i|af|av|bin|ibn|ben|bint|al|el|abu|st\.?|san|santa|saint|'t|op|in|auf|of)$/iu;
const SUFFIX = /^(?:Jr|Sr|II|III|IV|2nd|3rd)\.?$/;
/** Titles and degrees, which are no part of a name. */
const DEGREE = /^(?:Ph\.?\s?D|M\.?\s?D|M\.?\s?Sc|B\.?\s?Sc|M\.?\s?S|M\.?\s?A|B\.?\s?A|M\.?\s?P\.?\s?H|M\.?\s?Phil|D\.?\s?Phil|Dr\.?\s?(?:rer|phil|med|Ing)\S*|R\.?\s?N|F\.?R\.?C\.?\S*|DVM|DrPH|MBBS|MBA|BASc|MHSc|MEd|BEd|Dipl\.?\S*|Prof|Professor|Dr|Mr|Mrs|Ms|Sir|Member|Fellow|IEEE|Student|Senior|Graduate|Life)[.,]*$/i;
/** "Ziyang Ma", "Md Hossain": degrees are written in capitals or with points. */
const PERSON = /^(?:Ma|Ba|Md)$/;
const INITIAL = /^(?:\p{Lu}\p{M}*\.?(?:-?\p{Lu}\p{M}*\.?){0,3}|\p{Lu}\p{Ll}{1,2}\.)$/u;
const WORD = /^(?:[dDlLO]['’])?(?:\p{Lu}[\p{L}\p{M}]*)(?:['’‘ʻʼ.-]\p{L}[\p{L}\p{M}]*)*['’]?$/u;
const OTHER_SCRIPT = /^[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}]+$/u;

/** Words of institutions, places and headings. One of them makes a piece no name. */
const NEVER = new RegExp(`^(?:${[
  'univ\\S*', 'istitut\\S*', 'instit\\S*', 'dep\\S*t', 'depart\\S*', 'dipart\\S*', 'laborato\\S*', 'math[eé]mati\\S*', 'labs?', 'schools?', 'facult\\S*', 'fakult\\S*', 'college', 'centers?', 'centres?', 'centro', 'centrum', 'hospitals?', 'clinics?', 'klinik\\S*',
  'research', 'researchers?', 'technolog\\S*', 'technical', 'academy', 'academi[ac]', 'corporation', 'corp', 'inc', 'ltd', 'llc', 'gmbh', 'groups?', 'teams?', 'divisions?', 'national', 'international', 'sciences?', 'scientific', 'engineering', 'informatics?', 'mathematics?', 'physics', 'chemistry', 'biology', 'biological',
  'medicine', 'medical', 'health', 'computers?', 'computing', 'computational', 'computation', 'statistics?', 'economics?', 'psychology', 'linguistics', 'education', 'management', 'business', 'abstract', 'introduction', 'keywords?', 'background', 'edited', 'editors?', 'reviewed', 'reviewers?', 'received', 'accepted', 'published', 'publishers?', 'journals?', 'conference', 'proceedings', 'workshop', 'symposium', 'volume', 'articles?',
  'open', 'access', 'copyright', 'licen[sc]e\\S*', 'creative', 'commons', 'city', 'state', 'street', 'road', 'avenue', 'campus', 'box', 'e-?mails?', 'correspond\\S*', 'authors?', 'contributed', 'contributions?', 'equal\\S*', 'equally', 'available', 'online', 'versions?', 'preprint', 'draft', 'report', 'letter', 'review', 'full', 'paper', 'papers', 'regular', 'original', 'supplement\\S*', 'table', 'figure', 'section',
  'submission\\S*', 'anonym\\S*', 'blind', 'philosophy', 'doctor', 'doctora[lt]', 'degree', 'thesis', 'dissertation', 'submitted', 'supervis\\S*', 'bachelor', 'candidate', 'students?', 'professor', 'director', 'coordinator', 'doctoral', 'postdoctoral', 'assistant', 'lecturer', 'patients?', 'partner', 'requirements?', 'fulfil\\S*', 'dedicated',
  'nations', 'society', 'association', 'foundation', 'agency', 'ministry', 'council', 'museum', 'observatory', 'program(?:me)?', 'project', 'unit', 'units', 'network', 'networks', 'systems?', 'services?', 'office', 'company', 'industr\\S*', 'studies', 'analysis', 'learning', 'intelligence', 'language', 'languages', 'processing', 'data', 'model\\S*', 'methods?', 'theory', 'applications?', 'applied', 'environment\\S*', 'energy', 'materials?', 'sector', 'district', 'province', 'region', 'republic', 'kingdom', 'states', 'federal', 'royal', 'polytechnic\\S*', 'politecnico', 'politècnica', 'école', 'ecole', 'universit\\S*', 'cnrs', 'inria', 'mit', 'cmu', 'ucla', 'ucl', 'eth', 'epfl', 'kaist', 'nasa', 'ibm', 'google', 'microsoft', 'facebook', 'meta', 'amazon', 'deepmind', 'openai', 'nvidia', 'intel', 'alibaba', 'tencent', 'baidu', 'huawei', 'bytedance', 'adobe', 'apple', 'samsung', 'salesforce', 'toyota', 'bosch', 'siemens',
  'the', 'and', 'for', 'with', 'from', 'on', 'at', 'by', 'to', 'an', 'is', 'are', 'was', 'were', 'this', 'that', 'we', 'our', 'their', 'these', 'all', 'via', 'using', 'under', 'towards?', 'between', 'through', 'into', 'both', 'each', 'other', 'et', 'al\\.',
  'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december', 'monday', 'tuesday',
  'usa', 'u\\.?s\\.?a?\\.?', 'uk', 'u\\.k\\.', 'p\\.?r\\.?', 'china', 'germany', 'deutschland', 'france', 'italy', 'italia', 'spain', 'españa', 'portugal', 'netherlands', 'belgium', 'switzerland', 'austria', 'sweden', 'norway', 'denmark', 'finland', 'iceland', 'ireland', 'scotland', 'wales', 'england', 'britain', 'poland', 'czech\\S*', 'slovakia', 'slovenia', 'hungary', 'romania', 'bulgaria', 'greece', 'turkey', 'türkiye', 'russia\\S*', 'ukraine', 'estonia', 'latvia', 'lithuania', 'croatia', 'serbia', 'cyprus', 'malta', 'luxembourg', 'israel', 'iran', 'iraq', 'egypt', 'morocco', 'tunisia', 'algeria', 'nigeria', 'ghana', 'kenya', 'ethiopia', 'uganda', 'tanzania', 'africa', 'india', 'pakistan', 'bangladesh', 'nepal', 'lanka', 'japan', 'korea', 'taiwan', 'singapore', 'malaysia', 'indonesia', 'thailand', 'vietnam', 'philippines', 'australia', 'zealand', 'canada', 'mexico', 'méxico', 'brazil', 'brasil', 'argentina', 'chile', 'colombia', 'peru', 'perú', 'ecuador', 'uruguay', 'venezuela', 'cuba', 'arabia', 'qatar', 'emirates', 'jordan', 'lebanon', 'kuwait', 'oman', 'europe', 'asia', 'america',
  'york', 'beijing', 'shanghai', 'shenzhen', 'hangzhou', 'guangzhou', 'nanjing', 'wuhan', 'hefei', 'chengdu', 'tianjin', 'kong', 'tokyo', 'kyoto', 'osaka', 'seoul', 'daejeon', 'taipei', 'bangalore', 'bengaluru', 'mumbai', 'delhi', 'hyderabad', 'chennai', 'berlin', 'munich', 'münchen', 'hamburg', 'frankfurt', 'saarbrücken', 'karlsruhe', 'darmstadt', 'tübingen', 'heidelberg', 'aachen', 'dresden', 'zurich', 'zürich', 'geneva', 'lausanne', 'vienna', 'paris', 'grenoble', 'lyon', 'toulouse', 'marseille', 'amsterdam', 'utrecht', 'rotterdam', 'leiden', 'eindhoven', 'groningen', 'brussels', 'leuven', 'ghent', 'copenhagen', 'stockholm', 'uppsala', 'gothenburg', 'oslo', 'trondheim', 'helsinki', 'espoo', 'london', 'oxford', 'cambridge', 'edinburgh', 'glasgow', 'manchester', 'bristol', 'sheffield', 'dublin', 'madrid', 'barcelona', 'valencia', 'sevilla', 'lisbon', 'lisboa', 'porto', 'rome', 'roma', 'milan', 'milano', 'turin', 'torino', 'pisa', 'bologna', 'padova', 'trento', 'napoli', 'prague', 'praha', 'warsaw', 'kraków', 'budapest', 'athens', 'istanbul', 'ankara', 'moscow', 'haifa', 'jerusalem', 'tel', 'aviv', 'boston', 'seattle', 'chicago', 'pittsburgh', 'philadelphia', 'princeton', 'baltimore', 'atlanta', 'houston', 'austin', 'dallas', 'denver', 'francisco', 'angeles', 'diego', 'jose', 'berkeley', 'stanford', 'toronto', 'montréal', 'montreal', 'vancouver', 'waterloo', 'ottawa', 'edmonton', 'sydney', 'melbourne', 'brisbane', 'canberra', 'perth', 'auckland', 'paulo', 'janeiro', 'massachusetts', 'california', 'pennsylvania', 'illinois', 'texas', 'michigan', 'ohio', 'colorado', 'maryland', 'virginia', 'carolina', 'florida', 'minnesota', 'wisconsin', 'indiana', 'arizona', 'utah', 'oregon', 'connecticut', 'jersey', 'hampshire', 'dakota', 'mellon',
].join('|')})[.,:;]*$`, 'iu');
/** Places and small words that are first or family names too: they are refused only where nothing else in the piece is a name. */
const ALSO_NAMES = /^(?:blind|paris|jose|diego|austin|sydney|jordan|chester|virginia|carolina|florence|perth|tel|york|london|milan|roma|jersey|lyon|lanka|berlin|oxford|kong|mit|meta|india|chile|box|lab|royal|read|jordan|ireland|england|holland|france|germany|wales|cuba|valencia|toledo|sevilla|torino|milano|napoli|pisa|trento|padova|bologna|brazil|brasil|march|april|june|august|francisco|angeles|paulo|porto|israel|santiago|boston|cambridge|berkeley|baltimore|dakota|bosch|siemens|street|an|to|on|we|is|marseille|geneva|vienna|moscow|athens|leiden|salesforce|stanford|princeton|waterloo|houston|dallas|denver|glasgow|bristol|sheffield|manchester|read|state|park|hall|al|do|in|e|i)[.,]*$/iu;

export interface Name { given: string; family: string }

/** Whether a piece names an institution, a place or a heading. */
export const namesNobody = (piece: string) => piece.split(/\s+/).some((w) => NEVER.test(w) && !ALSO_NAMES.test(w));

/** Removes degrees, marks and numbers around a name. */
function bare(piece: string): string[] {
  return piece
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[\d*†‡§¶#∗⋆★✉✝‖|¹²³⁴⁵⁶⁷⁸⁹⁰ªº◦•♠♣♥♦△▽◇⊕∥]+/gu, ' ')
    .replace(/\s+([.,])/g, '$1')
    .split(/\s+/)
    .map((w) => w.replace(/^[,;:.]+|[,;:]+$/g, ''))
    .filter(Boolean)
    .filter((w, i, all) => !DEGREE.test(w) || PERSON.test(w) || (all.length === 2 && (i === 0 || /^[MB]A$/.test(w))));
}

/** The words of a person's name, or null. */
export function nameWords(piece: string): string[] | null {
  if (/[@:/\\=<>{}[\]"“”?!%&+]|www\.|\d{3}/.test(piece)) return null;
  const words = bare(piece);
  if (words.length === 1) return OTHER_SCRIPT.test(words[0]!) && words[0]!.length >= 2 && words[0]!.length <= 5 ? words : null;
  if (words.length < 2 || words.length > 7) return null;
  // Two people whose names nothing divides.
  if (words.length >= 5 && !words.some((w) => PARTICLE.test(w) || INITIAL.test(w) || SUFFIX.test(w))) return null;
  let [full, places] = [0, 0];
  for (const [i, w] of words.entries()) {
    const place = NEVER.test(w);
    if (place && !ALSO_NAMES.test(w)) return null;
    // "C. RUIZ": short, in capitals and last, it is the family name.
    if (INITIAL.test(w) && !(i === words.length - 1 && /^\p{Lu}{3,4}$/u.test(w)) && !(place && w.length > 1 && !w.includes('.'))) continue;
    if (i > 0 && SUFFIX.test(w)) continue;
    if (PARTICLE.test(w) && i < words.length - 1) continue;
    if (OTHER_SCRIPT.test(w)) { full++; continue; }
    if (!WORD.test(w)) return null;
    full++;
    if (place) places++;
  }
  return full > places ? words : null;
}

const capital = (w: string) => (w.length > 2 && w === w.toLocaleUpperCase() && /\p{L}{3}/u.test(w) ? w.toLocaleLowerCase().replace(/(^|[-'’.])(\p{L})/gu, (_m, a: string, b: string) => a + b.toLocaleUpperCase()) : w);

/**
 * Given and family name. The family name is the last word with the particles before it and a suffix after it; a name all in
 * capitals is written as names are. `familyFirst`: in a list like "Smith J, Doe AB".
 */
export function splitName(words: readonly string[], familyFirst = false): Name {
  if (words.length === 1) return { given: '', family: words[0]! };
  // "Jane SMITH": the capitals mark the family name and are not how it is written.
  const some = words.filter((w) => !INITIAL.test(w) && !SUFFIX.test(w) && !PARTICLE.test(w));
  const shouted = some.length > 0 && some.every((w) => w === w.toLocaleUpperCase() && w.length > 2);
  const last = words.at(-1)!;
  const fix = (w: string) => (shouted || (w === last && w.length > 2) ? capital(w) : w);
  const at = [...words];
  // "Brachetta M.": the initial stands behind the family name.
  if (words.length === 2 && /^\p{Lu}\.$/u.test(last) && /^\p{Lu}\p{Ll}{2,}/u.test(words[0]!)) return { given: last, family: words[0]! };
  const suffix = at.length > 2 && SUFFIX.test(at.at(-1)!) ? at.pop()! : '';
  if (familyFirst) {
    const n = at.findIndex((w, i) => i > 0 && INITIAL.test(w));
    if (n > 0) return { given: at.slice(n).join(' '), family: [...at.slice(0, n).map(fix), suffix].filter(Boolean).join(' ') };
  }
  let i = at.length - 1;
  while (i > 1 && PARTICLE.test(at[i - 1]!) && /^\p{Ll}|^(?:Van|Von|De|Di|Del|Della|La|Le|Du|Da|Dos|El|Al|Ben|St\.?|Ter|Ten|Van|Der|Den)$/u.test(at[i - 1]!)) i--;
  return { given: at.slice(0, i).map((w) => (shouted ? capital(w) : w)).join(' '), family: [...at.slice(i).map(fix), suffix].filter(Boolean).join(' ') };
}

/** Letters alone, without accents: to compare names and titles from two places. */
export const plain = (s: string) => s.normalize('NFKD').replace(/[\p{M}]/gu, '').toLowerCase().replace(/ß/g, 'ss').replace(/ø/g, 'o').replace(/ł/g, 'l').replace(/đ/g, 'd').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ı/g, 'i').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
